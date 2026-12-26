import assert from "node:assert/strict";
import test from "node:test";
import {
  providerAction,
  providerQuota,
  providerUpdatedAt,
  providerUsage,
  quotaFallback,
  resolveLeafNode,
  runtimeInventory,
} from "../../apps/web/src/views/proxies/sources.ts";

const leaf = { name: "edge", type: "Shadowsocks" };
const file = { vehicleType: "File", proxies: [leaf] };
const labelled = {
  ...file,
  proxies: [
    leaf,
    { name: "sample_Traffic: 1.25 GB | 200 GB" },
    { name: "sample_Expire: 2030-10-10" },
  ],
};

test("file labels stay separate from measured counters and preserve precision and calendar dates", () => {
  assert.deepEqual(providerQuota(labelled).notes, {
    amount: "1.25 GB | 200 GB",
    expires: "2030-10-10",
  });
  const cn = { proxies: [{ name: "剩余流量：12.3 GB" }, { name: "到期时间: 2028-02-29" }] };
  assert.deepEqual(providerQuota(cn).notes, { amount: "剩余流量：12.3 GB", expires: "2028-02-29" });
});

test("empty counters allow labels, and each measured field takes priority independently", () => {
  const quota = (subscriptionInfo) => providerQuota({ ...labelled, subscriptionInfo });
  const empty = { Upload: 0, Download: 0, Total: 0, Expire: 0 };
  assert.equal(providerUsage(empty), undefined);
  assert.deepEqual(quota(empty), providerQuota(labelled));
  const expiry = 1893456000;
  for (const info of [{ Expire: expiry }, { ...empty, Expire: expiry }]) {
    const { notes, usage } = quota(info);
    assert.deepEqual(usage, { expire: expiry });
    assert.equal(notes.amount, "1.25 GB | 200 GB");
    assert.equal(notes.expires, undefined);
  }
  const measured = { Upload: 0, Download: 20, Total: 40 };
  assert.deepEqual(quota(measured).usage, { upload: 0, download: 20, total: 40 });
  assert.equal(quota(measured).notes.amount, undefined);
  assert.equal(quota(measured).notes.expires, "2030-10-10");
  assert.equal(quota({ ...measured, Expire: expiry }).notes, undefined);
  assert.equal(quota({ ...empty, Total: 40 }).usage.download, 0);
});

test("missing, ambiguous and invalid node labels never fabricate a quota", () => {
  assert.equal(
    providerQuota({ proxies: [{ name: "HK 1 GB" }, { name: "Expire: 2026-02-29" }] }).notes,
    undefined,
  );
  assert.equal(
    providerQuota({
      proxies: [
        ...labelled.proxies,
        { name: "Traffic: 1 GB | 200 GB" },
        { name: "Expire: 2027-06-01" },
      ],
    }).notes,
    undefined,
  );
  const runtime = runtimeInventory({ local: labelled, another: file }, {}, "edge");
  assert.equal(runtime.selected, undefined);
  assert.equal(runtime.sources[1].notes, undefined);
});
const providers = {
  default: { vehicleType: "Compatible" },
  system: { vehicleType: "Compatible" },
  local: file,
  remote: { vehicleType: "HTTP", proxies: [leaf] },
};
const nodes = {
  GLOBAL: { name: "GLOBAL", all: ["auto"], now: "auto" },
  auto: { name: "auto", all: ["edge"], now: "edge" },
  edge: { ...leaf, "provider-name": "remote" },
};

test("nested groups resolve the controller's source, never a cycle, direct route or ambiguous match", () => {
  const active = resolveLeafNode("GLOBAL", nodes);
  assert.equal(active, "edge");
  const inventory = runtimeInventory(providers, nodes, active);
  assert.deepEqual(
    inventory.sources.map((s) => s.name),
    ["local", "remote"],
  );
  assert.equal(inventory.selected.name, "remote");
  assert.equal(
    resolveLeafNode("GLOBAL", { ...nodes, auto: { all: ["GLOBAL"], now: "GLOBAL" } }),
    undefined,
  );
  assert.equal(resolveLeafNode("auto", { auto: { all: ["edge"] } }), undefined);
  assert.equal(runtimeInventory(providers, {}, active).selected, undefined);
  assert.equal(runtimeInventory({ local: file }, {}, active).selected.name, "local");
  assert.equal(runtimeInventory({ local: file }, nodes, active).selected, undefined);
  assert.equal(runtimeInventory(providers, nodes, "DIRECT").selected, undefined);
  assert.equal(runtimeInventory(providers, nodes).selected, undefined);
});

test("standalone nodes exclude groups, synthetic nodes and known provider members", () => {
  const standalone = {
    ...nodes,
    edge: leaf,
    DIRECT: { name: "DIRECT", type: "Direct" },
    REJECT: { name: "REJECT", type: "Reject" },
    system: { name: "system", type: "DNS" },
  };
  assert.deepEqual(runtimeInventory({}, standalone).standalone, [leaf]);
  assert.deepEqual(runtimeInventory({}, nodes).standalone, []);
  assert.deepEqual(runtimeInventory(providers, standalone).standalone, []);
});

test("provider actions and optional metadata respect their transport and missing counters", () => {
  assert.equal(providerAction(file), "reload");
  assert.equal(providerAction(providers.remote), "update");
  for (const vehicleType of ["inline", "other", undefined])
    assert.equal(providerAction({ vehicleType }), undefined);
  assert.equal(providerUpdatedAt({ updatedAt: "0001-01-01T00:00:00Z" }), undefined);
  assert.equal(providerUpdatedAt({ updatedAt: "broken" }), undefined);
  assert.equal(providerUsage({ Expire: 0, Total: 0, Download: -1 }), undefined);
  assert.deepEqual(providerUsage({ Upload: 0, Total: 500 }), { upload: 0, total: 500 });
});

test("quota uses the selected provider alone and preserves measured zero", () => {
  const runtime = {
    ...runtimeInventory(
      {
        ...providers,
        remote: { ...providers.remote, subscriptionInfo: { Upload: 0, Download: 0, Total: 900 } },
      },
      nodes,
      "edge",
    ),
    mode: "rule",
    offline: false,
  };
  assert.equal(quotaFallback(runtime), undefined);
  assert.equal(quotaFallback({ ...runtime, mode: "direct" }), "sources.direct");
  assert.equal(quotaFallback({ ...runtime, offline: true }), "visual.insights.providersOffline");
  assert.equal(quotaFallback({ ...runtime, selected: undefined }), "sources.unresolved");
  assert.equal(
    quotaFallback({ ...runtime, selected: { usage: { upload: 0 } } }),
    "sources.noQuota",
  );
});
