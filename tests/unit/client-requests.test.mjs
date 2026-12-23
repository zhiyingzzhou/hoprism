import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { loadWebModule as load } from "./web-module.mjs";

const { api, ApiError, qc, value } = await load("api");
const { currentSource, resetClientSessionState, useRestoredInstallation } =
  await load("backend-sources");
const { core } = await load("queries/core");
const { activateProfile, previewProfileActivation } = await load("queries/profiles");
const { updateGeoIP } = await load("queries/settings");
const { rollbackSystemUpdate, SYSTEM_UPDATE_STATUS_QUERY_KEY } =
  await load("queries/system-update");
const { clearBackendLogs } = await load("log-store");
const { isAdminUser, userBackendPermission, userCanOperateBackend } = await load("permissions");
const backend = { id: "primary", sourceVersion: "v2", kind: "mihomo", managed: true };
const ok = (data) => ({ response: new Response(), data });
afterEach(() => qc.clear());

test("API errors preserve field, conflict reason and retry metadata", async () => {
  const error = { detail: "stale", field: "version", controller: { reason: "source_changed" } };
  const response = new Response(null, { status: 409, headers: { "Retry-After": "3" } });
  await assert.rejects(value(Promise.resolve({ response, error })), (failure) => {
    assert.ok(failure instanceof ApiError);
    assert.equal(failure.status, 409);
    assert.equal(failure.retryAfter, 3);
    assert.equal(failure.field, error.field);
    assert.deepEqual(failure.controller, error.controller);
    return true;
  });
});

test("session reset clears source data and keeps setup status", () => {
  qc.setQueryData(["backends"], [backend]);
  qc.setQueryData(["auth-session"], { setupRequired: false, authenticated: true });
  assert.equal(currentSource(backend.id, "v1"), false);
  assert.equal(currentSource(backend.id, backend.sourceVersion), true);
  resetClientSessionState();
  assert.equal(qc.getQueryData(["backends"]), undefined);
  assert.deepEqual(qc.getQueryData(["auth-session"]), {
    setupRequired: false,
    authenticated: false,
  });
  qc.clear();
  resetClientSessionState();
  assert.equal(qc.getQueryData(["auth-session"]), undefined);
});

test("permission helpers enforce admin, scope, and per-backend roles", () => {
  const admin = {
    id: "u1",
    username: "admin",
    displayName: "Admin",
    role: "admin",
    backendScope: "all",
    defaultPermission: "operate",
    backendPermissions: {},
  };
  assert.equal(isAdminUser(admin), true);
  assert.equal(userBackendPermission(admin, "any"), "operate");
  assert.equal(userCanOperateBackend(admin, "any"), true);

  const selected = {
    id: "u2",
    username: "ops",
    displayName: "Ops",
    role: "user",
    backendScope: "selected",
    defaultPermission: "operate",
    backendPermissions: { b1: "operate", b2: "readonly" },
  };
  assert.equal(isAdminUser(selected), false);
  assert.equal(userBackendPermission(selected, "b1"), "operate");
  assert.equal(userCanOperateBackend(selected, "b1"), true);
  assert.equal(userBackendPermission(selected, "b2"), "readonly");
  assert.equal(userCanOperateBackend(selected, "b2"), false);
  assert.equal(userBackendPermission(selected, "b3"), null);

  const allReadonly = {
    ...selected,
    backendScope: "all",
    defaultPermission: "readonly",
    backendPermissions: {},
  };
  assert.equal(userBackendPermission(allReadonly, "b99"), "readonly");
  assert.equal(userCanOperateBackend(allReadonly, "b99"), false);
});

test("clearing the log ring requires the selected backend version", (t) => {
  const remove = t.mock.method(api, "DELETE", async () => ok());
  clearBackendLogs(backend);
  assert.deepEqual(remove.mock.calls[0].arguments, [
    "/backends/{backend}/logs",
    {
      params: {
        path: { backend: backend.id },
        header: { "X-Hoprism-Source": backend.sourceVersion },
      },
    },
  ]);
});

test("the core request validates the returned payload before exposing it", async (t) => {
  const post = t.mock.method(api, "POST", async () => ok({ delay: "15" }));
  const { signal } = new AbortController();
  await assert.rejects(core(backend, "delay", { name: "node" }, signal));
  const [, request] = post.mock.calls[0].arguments;
  assert.equal(request.signal, signal);
  assert.equal(request.params.header["X-Hoprism-Source"], backend.sourceVersion);
  post.mock.mockImplementation(async () => ok({ delay: 15 }));
  assert.deepEqual(await core(backend, "delay"), { delay: 15 });
});

test("profile preview and activation bind the same revision, chain and abort signal", async (t) => {
  const post = t.mock.method(api, "POST", async () => ok());
  const put = t.mock.method(api, "PUT", async () => ok());
  const { signal } = new AbortController();
  const state = {
    hasBaseline: true,
    version: "v3",
    profile: "a",
    group: "g",
    hops: [{ name: "hop" }],
  };
  for (const profile of ["a", "b"]) {
    await previewProfileActivation(backend, state, profile, true, signal);
    await activateProfile(backend, state, profile, true, signal);
    const [, preview] = post.mock.calls.at(-1).arguments;
    const [, write] = put.mock.calls.at(-1).arguments;
    assert.deepEqual(preview, write);
    assert.equal(write.signal, signal);
    assert.equal(write.body.expectedVersion, state.version);
    assert.deepEqual(write.body.hops, profile === state.profile ? state.hops : []);
  }
});

test("cancelled GeoIP updates and rejected rollbacks keep the last successful cache entry", async (t) => {
  const previous = { version: "v1" };
  qc.setQueryData(["geoip"], previous);
  qc.setQueryData(SYSTEM_UPDATE_STATUS_QUERY_KEY, previous);
  const signal = AbortSignal.abort();
  const post = t.mock.method(api, "POST", async (_, options) => {
    options.signal?.throwIfAborted();
    return { response: new Response(null, { status: 409 }) };
  });
  await assert.rejects(updateGeoIP(undefined, signal), { name: "AbortError" });
  await assert.rejects(rollbackSystemUpdate("v0"), { status: 409 });
  assert.deepEqual(qc.getQueryData(["geoip"]), previous);
  assert.deepEqual(qc.getQueryData(SYSTEM_UPDATE_STATUS_QUERY_KEY), previous);
  const updated = { version: "v0" };
  post.mock.mockImplementation(async () => ok(updated));
  await rollbackSystemUpdate("v0");
  assert.deepEqual(qc.getQueryData(SYSTEM_UPDATE_STATUS_QUERY_KEY), updated);
});

test("panel refresh waits for worker activation and releases cancelled waiters", async (t) => {
  const { refreshServiceWorker } = await load("service-worker");
  const worker = Object.assign(new EventTarget(), {
    state: "installing",
    postMessage: t.mock.fn(),
  });
  const registration = { installing: worker, update: t.mock.fn(async () => {}) };
  const serviceWorker = { getRegistration: async () => registration };
  Object.defineProperty(navigator, "serviceWorker", { value: serviceWorker, configurable: true });
  t.after(() => Reflect.deleteProperty(navigator, "serviceWorker"));
  for (const cancel of [false, true]) {
    worker.state = "installing";
    const attached = Promise.withResolvers();
    const listen = t.mock.method(worker, "addEventListener", function (...args) {
      EventTarget.prototype.addEventListener.call(this, ...args);
      attached.resolve();
    });
    const controller = new AbortController();
    const refresh = refreshServiceWorker(controller.signal);
    await attached.promise;
    listen.mock.restore();
    worker.state = "installed";
    worker.dispatchEvent(new Event("statechange"));
    assert.deepEqual(worker.postMessage.mock.calls.at(-1).arguments, [{ type: "SKIP_WAITING" }]);
    if (cancel) controller.abort();
    else {
      worker.state = "activated";
      worker.dispatchEvent(new Event("statechange"));
    }
    await refresh;
    const sent = worker.postMessage.mock.callCount();
    worker.state = "installed";
    worker.dispatchEvent(new Event("statechange"));
    assert.equal(worker.postMessage.mock.callCount(), sent);
  }
  await refreshServiceWorker(AbortSignal.abort());
  assert.equal(registration.update.mock.callCount(), 2);
});

test("409 GENERATION_CHANGED marks restored even when X-Hoprism-Generation header is stale", async (t) => {
  t.after(() => resetClientSessionState());
  const fetchMock = t.mock.fn(async (input) => {
    const req = input instanceof Request ? input : new Request(input);
    const url = new URL(req.url);
    if (url.pathname === "/api/backends") {
      return new Response("[]", {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-Hoprism-Generation": "gen-1",
        },
      });
    }
    return new Response(
      JSON.stringify({
        type: "about:blank",
        title: "Conflict",
        status: 409,
        code: "GENERATION_CHANGED",
        detail: "The panel was restored from a backup.",
      }),
      {
        status: 409,
        headers: {
          "Content-Type": "application/problem+json",
          "X-Hoprism-Generation": "gen-1",
        },
      },
    );
  });

  await value(api.GET("/backends", { baseUrl: "http://localhost/api", fetch: fetchMock }));
  await assert.rejects(
    value(
      api.PUT("/preferences", {
        baseUrl: "http://localhost/api",
        fetch: fetchMock,
        body: { language: "en-US" },
      }),
    ),
    (err) => err instanceof ApiError && err.status === 409,
  );
  assert.equal(fetchMock.mock.callCount(), 2);
  await assert.rejects(
    value(
      api.PUT("/preferences", {
        baseUrl: "http://localhost/api",
        fetch: fetchMock,
        body: { language: "zh-CN" },
      }),
    ),
    (err) => err instanceof ApiError && err.status === undefined,
  );
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(typeof useRestoredInstallation, "function");
});
