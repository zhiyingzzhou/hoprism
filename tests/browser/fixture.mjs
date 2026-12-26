import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import { heldTraffic } from "./held-traffic.mjs";
import { openReplay } from "./replay-core.mjs";
import { tunContainer } from "./tun-container.mjs";

if ((process.env.CI || process.env.GITHUB_ACTIONS) && !process.env.MIHOMO_BIN?.trim())
  throw Error("MIHOMO_BIN is required for browser acceptance in CI");

export const projectDir = fileURLToPath(new URL("../..", import.meta.url));
const webDir = join(projectDir, "apps/web");
const random = () => randomBytes(24).toString("hex");

export async function freePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port,
    closed = once(server, "close");
  server.close();
  await closed;
  return port;
}

async function managedProcess(file, args, cwd, injected, url, expected, headers = {}) {
  const cleanEnv = Object.fromEntries(
    ["PATH", "LANG", "LC_ALL", "TMPDIR", "SystemRoot"].flatMap((k) =>
      process.env[k] ? [[k, process.env[k]]] : [],
    ),
  );
  const child = spawn(file, args, {
    cwd,
    env: { ...cleanEnv, ...injected },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    exited = false;
  const exit = new Promise((resolveExit) => {
    child.once("error", (error) => {
      output = String(error);
      exited = true;
      resolveExit();
    });
    child.once("exit", () => {
      exited = true;
      resolveExit();
    });
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (bytes) => {
      output = (output + bytes).slice(-3000);
    });
  const stop = async () => {
    if (exited) return;
    child.kill("SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 3000);
    timeout.unref();
    await exit;
    clearTimeout(timeout);
  };
  try {
    const deadline = AbortSignal.timeout(12_000);
    while (!deadline.aborted) {
      if (exited) throw new Error(`Process exited before becoming ready. ${output}`);
      try {
        const response = await fetch(url, { headers, signal: deadline });
        if (response.ok && (await response.text()).includes(expected)) return stop;
      } catch {}
      if (!deadline.aborted) await delay(120);
    }
    throw new Error(`Isolated service did not become ready at ${url} within 12s: ${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
}

// Exercise individual reads without the bundled response winning the race.
export function useBootstrapFallback(page) {
  return page.route("**/api/bootstrap", (route) => route.fulfill({ status: 503 }));
}

export const test = base.extend({
  launchOptions: async ({ browserName, launchOptions }, use) => {
    if (browserName !== "firefox" || process.platform !== "darwin") return use(launchOptions);
    const appData = await mkdtemp(join(tmpdir(), "hoprism-firefox-"));
    try {
      for (const folder of [
        "Documents",
        "Downloads",
        "Library/Application Support",
        "Library/Caches",
      ]) {
        await mkdir(join(appData, folder), { recursive: true });
      }
      await use({
        ...launchOptions,
        env: { ...process.env, ...launchOptions.env, CFFIXED_USER_HOME: appData },
      });
    } finally {
      await rm(appData, { recursive: true, force: true });
    }
  },
  nativeDialogGuard: [
    async ({ context }, use) => {
      const native = [];
      const dismiss = async (dialog) => {
        native.push(dialog.type());
        await dialog.dismiss();
      };
      context.on("dialog", dismiss);
      try {
        await use();
      } finally {
        context.off("dialog", dismiss);
        expect(native, "Unexpected browser-native dialog").toEqual([]);
      }
    },
    { auto: true },
  ],
  realEngine: [false, { option: true }],
  providerEngine: [false, { option: true }],
  groupEngine: [false, { option: true }],
  trackedEngine: [false, { option: true }],
  dockerTun: [false, { option: true }],
  fakeIPFixture: [false, { option: true }],
  freshWorkspace: [false, { option: true }],
  uninitialized: [false, { option: true }],
  productionWeb: [true, { option: true }],
  webDirectory: [resolve(process.env.HOPRISM_WEB_DIST || join(webDir, "dist")), { option: true }],
  coreHasSecret: [true, { option: true }],
  lab: async (
    {
      context,
      request,
      realEngine,
      providerEngine,
      groupEngine,
      trackedEngine,
      dockerTun,
      fakeIPFixture,
      freshWorkspace,
      uninitialized,
      productionWeb,
      coreHasSecret,
      webDirectory,
    },
    use,
    testInfo,
  ) => {
    if (process.env.HOPRISM_PWA_DOCKER_FIXTURE) {
      const { dockerDeployment } = await import("./docker-deployment.mjs");
      return dockerDeployment(
        process.env.HOPRISM_PWA_DOCKER_FIXTURE,
        webDirectory,
        use,
        freePort,
        context,
      );
    }
    if (realEngine && !process.env.MIHOMO_BIN) {
      if (process.env.CI || process.env.GITHUB_ACTIONS)
        throw new Error("Set MIHOMO_BIN for isolated real-core browser acceptance");
      testInfo.skip(true, "Set MIHOMO_BIN for isolated real-core browser acceptance");
    }
    const binary = fakeIPFixture
      ? resolve(
          process.env.HOPRISM_SOURCE_TEST_BIN || join(projectDir, "apps/api/hoprism-source.test"),
        )
      : resolve(process.env.HOPRISM_API_BIN || join(projectDir, "apps/api/hoprism"));
    const builtIndex = join(webDirectory, "index.html");
    for (const path of [binary, builtIndex])
      await access(path).catch(() => {
        throw new Error(`Build the real API and production web first: missing ${path}`);
      });
    const directory = await mkdtemp(join(tmpdir(), "hoprism-pw-")),
      secret = realEngine && !coreHasSecret ? "" : random();
    const cleanups = [() => rm(directory, { recursive: true, force: true })];
    const failures = [];
    try {
      let replay,
        engine,
        stopEngine,
        reloadEngine,
        url,
        publishSource,
        providerLab,
        tracked,
        tun,
        bootDocument,
        trustedLocalSource = false;
      if (realEngine) {
        const mihomo = process.env.MIHOMO_BIN;
        if (!mihomo) throw new Error("Set MIHOMO_BIN for isolated real-core browser acceptance");
        const home = join(directory, "core"),
          config = join(home, "config.yaml");
        const feeds = new Map();
        const sourceHost = http.createServer((req, res) => {
          const item = feeds.get(req.url);
          if (!["GET", "HEAD"].includes(req.method) || !item) {
            res.writeHead(404);
            res.end();
            return;
          }
          item.requests++;
          res.writeHead(item.status, {
            "Content-Type": "application/yaml",
            "Cache-Control": "no-store",
            ...item.headers,
          });
          res.end(item.document);
        });
        sourceHost.listen(0, "127.0.0.1");
        await once(sourceHost, "listening");
        cleanups.unshift(async () => {
          const closed = once(sourceHost, "close");
          sourceHost.close();
          sourceHost.closeAllConnections();
          await closed;
        });
        publishSource = (document, status = 200, headers = {}) => {
          const path = `/subscription/${random()}`,
            record = { document, status, headers, requests: 0 };
          feeds.set(path, record);
          return {
            url: `http://127.0.0.1:${sourceHost.address().port}${path}`,
            get requests() {
              return record.requests;
            },
            replace(nextDocument) {
              record.document = nextDocument;
            },
          };
        };
        // Bind the fixture servers first so they cannot take a port intended for Mihomo.
        const traffic = trackedEngine ? await heldTraffic() : null;
        if (traffic) cleanups.unshift(traffic.stop);
        const [controllerPort, mixedPort] = await Promise.all([
          freePort(),
          trackedEngine || fakeIPFixture ? freePort() : undefined,
        ]);
        url = `http://127.0.0.1:${controllerPort}`;
        const coreConfig = {
          "external-controller": `127.0.0.1:${controllerPort}`,
          secret,
          mode: "rule",
          "allow-lan": false,
          ipv6: false,
          dns: { enable: false },
          "proxy-groups": [{ name: "LAB", type: "select", proxies: ["DIRECT"] }],
          rules: ["MATCH,LAB"],
        };
        if (mixedPort) coreConfig["mixed-port"] = mixedPort;
        if (traffic) {
          tracked = { ports: traffic.ports, open: (index) => traffic.open(index, mixedPort) };
          coreConfig.rules = [`DST-PORT,${traffic.ports[0]},DIRECT`, "MATCH,LAB"];
        }
        if (groupEngine) {
          const names = ["香港 · 测试节点", "日本 · 测试节点", "美国 · 测试节点"];
          const target = publishSource("", 204);
          coreConfig.proxies = names.map((name) => ({ name, type: "direct" }));
          coreConfig["proxy-groups"] = [
            ["节点选择", "select"],
            ["自动选择", "url-test"],
            ["故障转移", "fallback"],
            ["负载均衡", "load-balance"],
            ["视频服务", "select"],
          ].map(([name, type]) => ({
            name,
            type,
            proxies: names,
            ...(type === "select" ? {} : { url: target.url, interval: 86400 }),
          }));
          coreConfig.rules = ["MATCH,节点选择"];
          providerLab = { testEndpoint: target };
        }
        if (providerEngine) {
          const testEndpoint = publishSource("", 204),
            nodeSource = publishSource(
              JSON.stringify({ proxies: [{ name: "Local direct A", type: "direct" }] }),
            ),
            ruleSource = publishSource("payload:\n  - 'initial.fixture.invalid'\n");
          coreConfig["proxy-providers"] = {
            "Fixture nodes": {
              type: "http",
              url: nodeSource.url,
              path: "fixture-nodes.yaml",
              interval: 86400,
              "health-check": { enable: true, url: testEndpoint.url, interval: 86400, lazy: false },
            },
          };
          coreConfig["rule-providers"] = {
            "Fixture rules": {
              type: "http",
              behavior: "domain",
              format: "yaml",
              url: ruleSource.url,
              path: "fixture-rules.yaml",
              interval: 86400,
            },
          };
          coreConfig["proxy-groups"][0].use = ["Fixture nodes"];
          coreConfig.rules = ["RULE-SET,Fixture rules,LAB", "MATCH,LAB"];
          providerLab = { testEndpoint, nodeSource, ruleSource };
        }
        if (dockerTun) {
          coreConfig["external-controller"] = `0.0.0.0:${controllerPort}`;
          coreConfig.tun = {
            enable: false,
            device: "hptest0",
            stack: "system",
            "auto-route": false,
            "auto-redirect": false,
            "auto-detect-interface": false,
            "inet4-address": ["198.18.0.1/30"],
          };
        }
        await mkdir(home, { mode: 0o700 });
        await writeFile(config, JSON.stringify(coreConfig), { mode: 0o600 });
        const coreHeaders = secret ? { Authorization: `Bearer ${secret}` } : {};
        if (dockerTun) {
          tun = tunContainer(home, controllerPort, coreHeaders);
          cleanups.unshift(tun.stop);
          await tun.replace(true, true);
        } else {
          stopEngine = await managedProcess(
            resolve(mihomo),
            ["-d", home, "-f", config],
            directory,
            { HOME: directory },
            `${url}/version`,
            "version",
            coreHeaders,
          );
          cleanups.unshift(stopEngine);
        }
        engine = async (path) => {
          const response = await fetch(url + path, { headers: coreHeaders });
          expect(response.ok).toBe(true);
          return response.json();
        };
        reloadEngine = async (document) => {
          const response = await fetch(`${url}/configs?force=true`, {
            method: "PUT",
            headers: { ...coreHeaders, "Content-Type": "application/json" },
            body: JSON.stringify({
              payload:
                typeof document === "string"
                  ? document
                  : JSON.stringify({ ...coreConfig, ...document }),
            }),
          });
          expect(response.status, await response.text()).toBe(204);
        };
        bootDocument = JSON.stringify(coreConfig);
        trustedLocalSource = true;
      } else {
        replay = await openReplay(secret);
        url = replay.url;
        cleanups.unshift(() => replay.stop());
      }
      const apiPort = await freePort(),
        api = `http://127.0.0.1:${apiPort}`;
      const startApi = () =>
        managedProcess(
          binary,
          fakeIPFixture ? ["-test.run=^TestBrowserSubscriptionFixture$"] : [],
          directory,
          {
            ...(fakeIPFixture ? { HOPRISM_BROWSER_FIXTURE_LISTEN: `127.0.0.1:${apiPort}` } : {}),
            ...(productionWeb ? { HOPRISM_WEB_DIR: webDirectory } : {}),
            HOME: directory,
            HOPRISM_LISTEN: `127.0.0.1:${apiPort}`,
            HOPRISM_DATA: join(directory, "db"),
          },
          `${api}/api/health`,
          "ok",
        );
      let stopApi = await startApi();
      cleanups.unshift(() => stopApi());
      const adminCredentials = {
        username: "admin",
        password: "TestAdminPassword123!",
        displayName: "Administrator",
      };
      let adminCookies = [];
      if (!uninitialized) {
        const setupRes = await request.post(`${api}/api/auth/setup`, {
          data: adminCredentials,
        });
        expect(setupRes.status(), await setupRes.text()).toBe(204);
        const storage = await request.storageState();
        adminCookies = storage.cookies.filter((c) => c.name === "hoprism_session");
        expect(adminCookies.length).toBeGreaterThan(0);
      }
      const sourceHeaders = {};
      if (!freshWorkspace && !uninitialized) {
        const created = await request.post(`${api}/api/backends`, {
          data: { name: "Replay laboratory", kind: "mihomo", url, secret },
        });
        expect(created.status(), await created.text()).toBe(204);
        if (trustedLocalSource) {
          const trusted = await request.put(`${api}/api/workspace`, {
            data: { trustedSourceHosts: ["127.0.0.1"] },
          });
          expect(trusted.status(), await trusted.text()).toBe(204);
        }
        const [primary] = await (await request.get(`${api}/api/backends`)).json();
        sourceHeaders["X-Hoprism-Source"] = primary.sourceVersion;
      }
      const backendURL = `${api}/api/backends/primary`;
      const currentVersion = async () =>
        (await (await request.get(`${backendURL}/state`, { headers: sourceHeaders })).json())
          .version;
      if (bootDocument && !freshWorkspace && !uninitialized) {
        const response = await request.put(`${backendURL}/baseline`, {
          headers: { ...sourceHeaders, "X-Hoprism-Revision": await currentVersion() },
          data: { content: bootDocument },
        });
        expect(response.status(), await response.text()).toBe(204);
      }
      const publish = async (body) =>
        request.put(`${backendURL}/state`, {
          headers: sourceHeaders,
          data: { expectedVersion: await currentVersion(), ...body },
        });
      const restartApi = async () => {
        await stopApi();
        stopApi = await startApi();
      };
      let origin = api;
      if (!productionWeb) {
        const webPort = await freePort();
        origin = `http://127.0.0.1:${webPort}`;
        cleanups.unshift(
          await managedProcess(
            process.execPath,
            [
              join(webDir, "node_modules/vite/bin/vite.js"),
              "preview",
              "--outDir",
              webDirectory,
              "--bypass-lock",
              "--host",
              "127.0.0.1",
              "--port",
              String(webPort),
              "--strictPort",
            ],
            webDir,
            { HOME: directory, HOPRISM_DEV_API: api },
            origin,
            '<div id="root">',
          ),
        );
      }
      const indexResponse = await request.get(origin);
      expect(indexResponse.status()).toBe(200);
      const distIndex = await indexResponse.text();
      let expectedIndex = await readFile(builtIndex, "utf8");
      if (productionWeb) {
        const surface = uninitialized
          ? "auth-setup"
          : freshWorkspace
            ? "first-connect"
            : "workspace";
        const manifest = JSON.parse(
          await readFile(join(webDirectory, "boot-surfaces.json"), "utf8"),
        );
        expectedIndex = expectedIndex
          .replace('data-boot-surface="pending"', `data-boot-surface="${surface}"`)
          .replace(
            /<!--boot-outline:start-->[\s\S]*?<!--boot-outline:end-->/,
            manifest["zh-CN"][surface],
          );
      }
      expect(distIndex, "Served HTML must match the selected web build").toBe(expectedIndex);
      if (!uninitialized && adminCookies.length > 0) {
        const urls = origin === api ? [origin] : [origin, api];
        await context.addCookies(
          urls.flatMap((targetUrl) =>
            adminCookies.map((c) => ({
              name: c.name,
              value: c.value,
              url: targetUrl,
              httpOnly: true,
              sameSite: "Strict",
            })),
          ),
        );
      }
      const newReplayBackend = async (options) => {
        const credential = random(),
          secondary = await openReplay(credential, options);
        cleanups.unshift(() => secondary.stop());
        return { credential, core: secondary };
      };
      await use({
        replay,
        engine,
        stopEngine,
        reloadEngine,
        origin,
        api,
        adminCredentials,
        providerLab,
        tracked,
        tun,
        publishSource,
        publish,
        sourceHeaders,
        newReplayBackend,
        stopApi: () => stopApi(),
        restartApi,
        sourceRequests: async () => (await fetch(`${api}/fixture/source-requests`)).json(),
        setup: freshWorkspace ? { url, secret, bootDocument } : undefined,
        distIndex,
      });
    } catch (error) {
      failures.push(error);
    }
    for (const stop of cleanups) {
      try {
        await stop();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Browser fixture failed");
  },
});
export { expect };

export async function openPage(page, lab, path) {
  await page.goto(`${lab.origin}${path}`);
}

export async function fillFirstControllerUrl(root, url) {
  const input = root.getByRole("textbox", { name: "控制器地址", exact: true });
  // The workspace response prefills this field after the first-connect form mounts.
  await expect(input).toBeVisible();
  await expect(input).toHaveValue(/^https?:\/\//);
  await input.fill(url);
  await expect(input).toHaveValue(url);
  return input;
}

// A closed navigation drawer has no traffic or memory subscription. Use it to
// isolate source changes detected by the page itself or by its next write.
export async function useClosedNavigationDrawer(page) {
  const viewport = page.viewportSize();
  if (viewport.width > 760) await page.setViewportSize({ ...viewport, width: 760 });
}

export async function evidence(info, name, value) {
  const json = JSON.stringify({ project: info.project.name, ...value }, null, 2);
  await info.attach(`${name}.json`, { body: Buffer.from(json), contentType: "application/json" });
  if (process.env.HOPRISM_EVIDENCE_DIR) {
    const spec = basename(info.file, extname(info.file)).replace(/\.(spec|compat)$/, "");
    const sequence = info.attachments.filter((item) => item.name === `${name}.json`).length;
    const path = resolve(
      process.env.HOPRISM_EVIDENCE_DIR,
      `${info.project.name}-${spec}-${info.testId}`,
      `run-${info.repeatEachIndex + 1}-retry-${info.retry}`,
      `${name}-${sequence}.json`,
    );
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, json, { mode: 0o600 });
  }
}
