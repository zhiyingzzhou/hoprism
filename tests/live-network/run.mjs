import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, rmSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import WebSocket from "ws";
import upstreams from "../../tools/upstreams.json" with { type: "json" };
import { readGlobePixels } from "../browser/globe-pixels.mjs";
import { testGeoData } from "./geodata.mjs";

const fixture = fileURLToPath(new URL(".", import.meta.url));
const project = resolve(fixture, "../..");
const suffix = randomBytes(5).toString("hex");
const output = join(project, "test-results", `live-network-${suffix}`);
async function freePorts(count) {
  const servers = Array.from({ length: count }, () => net.createServer());
  const ports = await Promise.all(
    servers.map(async (server) => {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return server.address().port;
    }),
  );
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}
const [apiPort, webPort, bridgePort] = await freePorts(3);
const origin = (port) => `http://127.0.0.1:${port}`;
const browserURL = origin(webPort);
const bridgeURL = origin(bridgePort);
const wsOf = (endpoint, path) => endpoint.replace("http:", "ws:") + path;
const secret = randomBytes(24).toString("hex");
const imageName = upstreams.mihomo.image.replace(/:[^:@]+(?=@sha256:)/, "");
const fixtureLabel = `io.hoprism.fixture=${suffix}`;
const dockerEnv = { ...process.env };
delete dockerEnv.DOCKER_CONTEXT;
const base = join(project, ".artifacts");
let runtime, coreInput, container, cidfile, dockerHost;
const docker = (...args) =>
  execFileSync("docker", ["--host", dockerHost, ...args], {
    env: dockerEnv,
    timeout: 15_000,
    encoding: "utf8",
  }).trim();
const startFixture = (generation) => {
  cidfile = join(runtime, `container-${generation}`);
  container = docker(
    "run",
    "-d",
    "--rm",
    "--pull",
    "never",
    "--network",
    "none",
    "--label",
    fixtureLabel,
    "--cidfile",
    cidfile,
    "--read-only",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,noexec",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    "200",
    "--mount",
    `type=bind,source=${coreInput},target=/test-input,readonly`,
    "--entrypoint",
    "/bin/sh",
    imageName,
    "-c",
    "mkdir -p /tmp/test-home && cp /test-input/GeoIP.dat /tmp/test-home && { /test-input/fixture-helper sink & exec /mihomo -d /tmp/test-home -f /test-input/config.yaml; }",
  );
};
function stopFixture(force = false) {
  let id = container;
  if (!id && cidfile) {
    try {
      id = readFileSync(cidfile, "utf8").trim();
    } catch {
      return;
    }
  }
  if (!/^[0-9a-f]{64}$/.test(id ?? "")) return;
  try {
    docker(...(force ? ["rm", "-f", id] : ["stop", "-t", "1", id]));
  } catch (problem) {
    if (!/No such container|No such object/i.test(String(problem.stderr))) throw problem;
  }
  container = cidfile = undefined;
}
const coreHeaders = { Authorization: `Bearer ${secret}` };
const evidence = { passed: false, checks: [], core: {}, logs: {}, geodata: {}, browser: {} };
let bridge, vite, api, browser, native, relay, liveHold, stage;
const cleanup = new Set();
const record = (check) => {
  evidence.checks.push(check);
  console.log(check);
};

function start(file, args, cwd, overrides) {
  const proc = spawn(file, args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: runtime, TMPDIR: runtime, ...overrides },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [proc.stdout, proc.stderr]) stream.resume();
  proc.on("error", (error) => {
    console.error(error.message);
  });
  return proc;
}
async function stop(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    return;
  }
  await Promise.race([
    once(proc, "exit"),
    delay(3000, undefined, { ref: false }).then(() => {
      try {
        process.kill(-proc.pid, "SIGKILL");
      } catch {}
    }),
  ]);
}
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));
process.once("exit", () => {
  try {
    stopFixture(true);
  } catch (problem) {
    console.error("Could not clean isolated fixture:", problem.message);
  }
  for (const proc of [vite, api]) {
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      try {
        process.kill(-proc.pid, "SIGKILL");
      } catch {}
    }
  }
  if (runtime) rmSync(runtime, { recursive: true, force: true });
});
async function http(url, { method = "GET", headers, body } = {}) {
  const response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(4000) });
  return { status: response.status, json: await response.json() };
}
const core = async (path) => (await http(bridgeURL + path, { headers: coreHeaders })).json;
async function eventually(fn, description) {
  let last;
  for (let times = 0; times < 90; times++) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (problem) {
      last = problem;
    }
    await delay(90);
  }
  throw new Error(`Timed out waiting for ${description}${last ? `: ${last}` : ""}`);
}
const getLog = (logs, marker, level = "info") =>
  logs.find(
    ({ payload, type }) =>
      type === level && typeof payload === "string" && payload.includes(marker),
  );
async function connect(address, headers) {
  const messages = [];
  const ws = new WebSocket(address, { headers, handshakeTimeout: 5000 });
  ws.on("message", (data) => {
    const raw = data.toString().trim();
    if (!raw) return;
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim()) messages.push(JSON.parse(line));
    }
  });
  cleanup.add(() => ws.terminate());
  await once(ws, "open");
  return { ws, messages };
}
const probe = (protocol, suffix, destination, path) =>
  docker(
    "exec",
    container,
    "/test-input/fixture-helper",
    protocol,
    `127.8.21.${suffix}`,
    destination,
    path,
  );
async function hold(protocol, source, destination) {
  const proc = spawn(
    "docker",
    [
      "--host",
      dockerHost,
      "exec",
      "-i",
      container,
      "/test-input/fixture-helper",
      protocol,
      `127.8.21.${source}`,
      `127.8.21.${destination}:19010`,
      "hold",
    ],
    { env: dockerEnv, stdio: ["pipe", "pipe", "pipe"] },
  );
  let body = "";
  proc.stdout.on("data", (chunk) => {
    body += chunk.toString();
  });
  const close = () => {
    if (!proc.stdin.destroyed) proc.stdin.end("\n");
  };
  cleanup.add(close);
  await eventually(() => body.includes("200\nfixture-hold"), `held ${protocol} response`);
  return { close };
}
function observableMeta({ id, metadata, rule, rulePayload, chains }) {
  return {
    id,
    metadata: Object.fromEntries(
      ["type", "sourceIP", "destinationIP", "sourceGeoIP", "destinationGeoIP"].map((field) => [
        field,
        metadata[field],
      ]),
    ),
    rule,
    rulePayload,
    chains,
  };
}

await mkdir(output, { recursive: true });
try {
  stage = "offline prerequisites";
  assert.ok(
    ["darwin", "linux"].includes(process.platform),
    "A local Linux or macOS host is required",
  );
  dockerHost =
    process.env.DOCKER_HOST ||
    execFileSync(
      "docker",
      [
        "context",
        "inspect",
        ...(process.env.DOCKER_CONTEXT ? [process.env.DOCKER_CONTEXT] : []),
        "--format",
        '{{(index .Endpoints "docker").Host}}',
      ],
      { timeout: 4000, encoding: "utf8" },
    ).trim();
  assert.ok(dockerHost.startsWith("unix:///"), "Use a local Docker Unix-socket context");
  let image;
  try {
    image = JSON.parse(docker("image", "inspect", imageName, "--format", "{{json .}}"));
  } catch {
    throw new Error(`Preload ${imageName}; this test does not pull it`);
  }
  assert.equal(image.Os, "linux");
  assert.ok(
    ["amd64", "arm64"].includes(image.Architecture),
    "Unsupported fixture image architecture",
  );
  assert.equal(image.Config.Labels["org.opencontainers.image.revision"], upstreams.mihomo.commit);
  evidence.core.image = image.Id;
  evidence.core.reference = imageName;
  evidence.core.revision = upstreams.mihomo.commit;
  await mkdir(base, { recursive: true });
  runtime = await mkdtemp(join(base, "live-network-"));
  coreInput = join(runtime, "core-input");
  await mkdir(coreInput);
  await writeFile(join(coreInput, "GeoIP.dat"), testGeoData());
  const config = await readFile(join(fixture, "config.yaml"), "utf8");
  await writeFile(join(coreInput, "config.yaml"), config.replace("__FIXTURE_SECRET__", secret));
  await copyFile(join(fixture, "helper.go"), join(runtime, "helper.go"));
  const offline = {
    ...process.env,
    GOENV: "off",
    GOPROXY: "off",
    GONOPROXY: "none",
    GOSUMDB: "off",
    GOTOOLCHAIN: "local",
    GOVCS: "*:off",
    GOWORK: "off",
    GOFLAGS: "",
    CGO_ENABLED: "0",
  };
  execFileSync("go", ["build", "-trimpath", "-o", join(coreInput, "fixture-helper"), "helper.go"], {
    cwd: runtime,
    env: { ...offline, GOOS: "linux", GOARCH: image.Architecture },
    stdio: "inherit",
    timeout: 120_000,
  });
  const binary = join(runtime, "hoprism-api");
  execFileSync("go", ["build", "-mod=readonly", "-o", binary, "./cmd/hoprism"], {
    cwd: join(project, "apps/api"),
    env: { ...offline, GOOS: "", GOARCH: "" },
    stdio: "inherit",
    timeout: 180_000,
  });

  stage = "fixture readiness";
  startFixture(1);
  evidence.core.binary = docker("exec", container, "sha256sum", "/mihomo").split(/\s/)[0];
  evidence.core.build = docker("exec", container, "/mihomo", "-v");
  evidence.core.networkMode = docker(
    "inspect",
    container,
    "--format",
    "{{.HostConfig.NetworkMode}}",
  );
  assert.equal(evidence.core.networkMode, "none");
  assert.ok(
    evidence.core.build.startsWith(
      `Mihomo Meta ${upstreams.mihomo.tag} linux ${image.Architecture} `,
    ),
  );
  bridge = net.createServer((socket) => {
    if (!container) {
      socket.destroy();
      return;
    }
    const child = spawn(
      "docker",
      ["--host", dockerHost, "exec", "-i", container, "/test-input/fixture-helper", "bridge"],
      { env: dockerEnv },
    );
    socket.on("error", () => child.kill());
    child.stdin.on("error", () => socket.destroy());
    socket.on("close", () => child.kill());
    child.on("exit", () => socket.destroy());
    child.stderr.resume();
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  bridge.listen(bridgePort, "127.0.0.1");
  await once(bridge, "listening");
  await eventually(
    async () => (await core("/version")).version === upstreams.mihomo.tag,
    "native core",
  );
  assert.equal((await core("/configs"))["log-level"], "info");
  const backgroundLogsEnabled = process.env.HOPRISM_BACKGROUND_LOGS !== "false";
  api = start(binary, [], runtime, {
    HOPRISM_LISTEN: `127.0.0.1:${apiPort}`,
    HOPRISM_DATA: join(runtime, "api-data"),
    ...(backgroundLogsEnabled ? {} : { HOPRISM_BACKGROUND_LOGS: "false" }),
  });
  await eventually(
    async () => (await http(`${origin(apiPort)}/api/health`)).status === 200,
    "Go API",
  );
  const setupRes = await fetch(`${origin(apiPort)}/api/auth/setup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin(apiPort),
      "X-Hoprism-Request": "1",
    },
    body: JSON.stringify({
      username: "admin",
      password: "TestAdminPassword123!",
      displayName: "Administrator",
    }),
  });
  assert.equal(setupRes.status, 204);
  const sessionMatch = (setupRes.headers.getSetCookie?.() ?? [])
    .map((entry) => /(?:^|;\s*)hoprism_session=([^;]+)/.exec(entry)?.[1])
    .find(Boolean);
  assert.ok(sessionMatch, "Expected hoprism_session cookie from auth setup");
  const sessionCookie = `hoprism_session=${sessionMatch}`;
  const seed = await fetch(`${origin(apiPort)}/api/backends`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin(apiPort),
      Cookie: sessionCookie,
    },
    body: JSON.stringify({
      name: "本地测试 · Mihomo",
      kind: "mihomo",
      url: bridgeURL,
      secret,
    }),
  });
  assert.equal(seed.status, 204);
  const web = join(project, "apps/web");
  vite = start(
    process.execPath,
    [join(web, "node_modules/vite/bin/vite.js"), "--port", String(webPort), "--strictPort"],
    web,
    {
      HOPRISM_DEV_API: origin(apiPort),
    },
  );
  await eventually(async () => (await fetch(`${browserURL}/logs`)).status === 200, "Vite");
  const backend = (await http(`${browserURL}/api/backends`, { headers: { Cookie: sessionCookie } }))
    .json[0];
  const streams = (topic) =>
    `/api/backends/primary/stream/${topic}?sourceVersion=${backend.sourceVersion}`;
  record(
    `Mihomo ${upstreams.mihomo.tag} Linux ${image.Architecture} (Docker network none), fresh Go API and Vite`,
  );

  const assertRawLogFrameMatches = (frame, expectedType, expectedPattern) => {
    assert.ok(frame, "expected log frame on wire");
    assert.equal(frame.type, expectedType);
    if (expectedPattern instanceof RegExp) {
      assert.match(frame.payload, expectedPattern);
    } else {
      assert.equal(frame.payload, expectedPattern);
    }
  };

  const assertEnrichedLogFrameMatches = (frame, expectedType, expectedPattern) => {
    assertRawLogFrameMatches(frame, expectedType, expectedPattern);
    assert.ok(
      Number.isInteger(frame.seq) && frame.seq > 0,
      `expected positive integer seq on frame, got ${JSON.stringify(frame)}`,
    );
    assert.ok(
      typeof frame.time === "string" && !Number.isNaN(Date.parse(frame.time)),
      `expected RFC3339 time on frame, got ${JSON.stringify(frame)}`,
    );
  };

  stage = "quiet, history replay, and real log forwarding";
  assert.equal(
    probe("http", 3, "127.8.21.10:19010", "BeforeSubscribe"),
    "200\nfixture-BeforeSubscribe",
  );
  native = await connect(wsOf(bridgeURL, "/logs?level=debug"), coreHeaders);
  relay = await connect(wsOf(origin(apiPort), streams("logs")), { Cookie: sessionCookie });
  browser = await chromium.launch({
    channel: process.env.CHROMIUM_PATH ? undefined : "chromium",
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
    ],
  });
  const page = await browser.newPage({
    serviceWorkers: "block",
    viewport: { width: 1448, height: 1086 },
    locale: "zh-CN",
    colorScheme: "light",
  });
  evidence.browser.version = browser.version();
  const pageErrors = [],
    external = [],
    browserLogs = [],
    browserConnections = [],
    logClosures = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.route(
    (url) => ["http:", "https:"].includes(url.protocol) && url.origin !== browserURL,
    (route) => {
      external.push(new URL(route.request().url()).hostname);
      return route.abort();
    },
  );
  await page.routeWebSocket(
    (url) => url.host !== new URL(browserURL).host,
    (socket) => {
      external.push(new URL(socket.url()).hostname);
      void socket.close();
    },
  );
  const replayBatches = [];
  const stageTiming = {
    startedAt: performance.now(),
    gotoDoneMs: null,
    wsCreatedMs: null,
    wsFirstFrameMs: null,
    uiConnectedMs: null,
    wsEvents: [],
    consoleErrors: [],
    failedRequests: [],
  };
  const elapsedMs = () => Math.round((performance.now() - stageTiming.startedAt) * 10) / 10;
  page.on("console", (msg) => {
    if (msg.type() === "error") stageTiming.consoleErrors.push(`${elapsedMs()}ms:${msg.text()}`);
  });
  page.on("requestfailed", (req) => {
    stageTiming.failedRequests.push(
      `${elapsedMs()}ms:${req.url()}:${req.failure()?.errorText ?? "failed"}`,
    );
  });
  page.on("websocket", (socket) => {
    const path = new URL(socket.url()).pathname;
    if (path.endsWith("/stream/logs")) {
      if (stageTiming.wsCreatedMs === null) stageTiming.wsCreatedMs = elapsedMs();
      stageTiming.wsEvents.push(`open@${elapsedMs()}ms`);
      socket.on("framereceived", ({ payload }) => {
        if (stageTiming.wsFirstFrameMs === null) stageTiming.wsFirstFrameMs = elapsedMs();
        const msg = JSON.parse(payload.toString());
        if (msg?.replay === true && Array.isArray(msg.entries)) {
          replayBatches.push(msg.entries);
          browserLogs.push(...msg.entries);
          return;
        }
        browserLogs.push(msg);
      });
      socket.on("close", () => {
        stageTiming.wsEvents.push(`close@${elapsedMs()}ms`);
        logClosures.push("closed");
      });
    } else if (path.endsWith("/stream/connections")) {
      socket.on("framereceived", ({ payload }) =>
        browserConnections.push(JSON.parse(payload.toString())),
      );
    }
  });
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const count = page.getByTestId("log-count");
  const rows = page.locator("[data-log-id]");
  const chooseLevel = async (level) => {
    await page.getByRole("combobox", { name: "日志级别" }).click();
    await page.getByRole("option", { name: level, exact: true }).click();
  };
  const status = (text) => page.locator(".logs-page .stream-info").getByText(text, { exact: true });
  const matchCount = (matches) =>
    page
      .locator(".logs-page .stream-info")
      .getByText(new RegExp(`^${matches} 条匹配 / 共 [\\d,]+ 条$`));
  const search = page.getByTestId("log-filter");
  await page.context().addCookies([
    {
      name: "hoprism_session",
      value: sessionMatch,
      url: browserURL,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  await page.goto(`${browserURL}/logs`);
  stageTiming.gotoDoneMs = elapsedMs();
  try {
    await expect(status("实时流已连接")).toBeVisible();
    stageTiming.uiConnectedMs = elapsedMs();
  } catch (err) {
    const streamInfoText = await page
      .locator(".logs-page .stream-info")
      .textContent()
      .catch(() => "<missing>");
    throw new Error(
      `Timed out waiting for live log stream status (info=${JSON.stringify(streamInfoText)}, stages=${JSON.stringify({ ...stageTiming, pageErrors })})`,
      { cause: err },
    );
  }
  console.log(
    `[live-network] /logs stream stages: goto=${stageTiming.gotoDoneMs}ms ws=${stageTiming.wsCreatedMs}ms frame=${stageTiming.wsFirstFrameMs}ms ui=${stageTiming.uiConnectedMs}ms`,
  );
  await expect(page.locator("[data-loading-kind]")).toHaveCount(0);
  if (backgroundLogsEnabled) {
    // Background log collector is enabled by default: the pre-subscribe probe is buffered and replayed on connect.
    await expect(rows.filter({ hasText: "127.8.21.10:19010" })).toBeVisible();
    assert.ok(replayBatches.length >= 1, "expected at least one replay batch envelope");
    assert.ok(browserLogs.length >= 1, "expected replayed log entries");
    await expect(count).toHaveAttribute("data-count", String(browserLogs.length));
    const replayedProbe = getLog(browserLogs, "127.8.21.10:19010", "info");
    assertEnrichedLogFrameMatches(replayedProbe, "info", /127\.8\.21\.10:19010/);
  } else {
    // Explicit no-history control: nothing sent before subscription appears in /logs.
    await expect(page.getByText("暂无日志", { exact: true })).toBeVisible();
    await expect(count).toHaveAttribute("data-count", "0");
    assert.equal(browserLogs.length, 0);
  }
  assert.equal(native.messages.length, 0);
  assert.equal(relay.messages.length, 0);
  const baselineRowCount = await rows.count();
  await button(page, "隐藏规则").click();
  const verifySearchRow = async (target) => {
    const geometry = await target.locator(".log-search").evaluate((controls) => {
      const input = controls.querySelector('[data-testid="log-filter"]').getBoundingClientRect();
      const field = controls.querySelector(".panel-filter").getBoundingClientRect();
      const select = controls.querySelector('[role="combobox"]').getBoundingClientRect();
      const center = (rect) => rect.y + rect.height / 2;
      return {
        selectHeight: select.height,
        fieldHeight: field.height,
        fieldTopOffset: Math.abs(field.top - select.top),
        fieldCenterOffset: Math.abs(center(field) - center(select)),
        inputHeight: input.height,
        inputWidth: input.width,
        inputInsetTop: input.top - field.top,
        inputCenterOffset: Math.abs(center(input) - center(field)),
      };
    });
    const dimensions = JSON.stringify(geometry);
    assert.ok(geometry.fieldTopOffset < 1, dimensions);
    assert.ok(geometry.fieldCenterOffset < 1, dimensions);
    assert.ok(geometry.inputCenterOffset < 1, dimensions);
    assert.ok(geometry.inputWidth > 72, dimensions);
    return geometry;
  };
  evidence.browser.desktopSearchRow = await verifySearchRow(page);
  await page.screenshot({ path: join(output, "logs-quiet-expanded.png"), animations: "disabled" });
  const mobile = await browser.newPage({
    serviceWorkers: "block",
    viewport: { width: 320, height: 740 },
    locale: "zh-CN",
    colorScheme: "light",
  });
  try {
    await mobile.route(
      (url) => ["http:", "https:"].includes(url.protocol) && url.origin !== browserURL,
      (route) => route.abort(),
    );
    await mobile.routeWebSocket(
      (url) => url.host !== new URL(browserURL).host,
      (socket) => void socket.close(),
    );
    await mobile.context().addCookies([
      {
        name: "hoprism_session",
        value: sessionMatch,
        url: browserURL,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await mobile.goto(`${browserURL}/logs`);
    await button(mobile, "隐藏规则").click();
    await expect(mobile.getByLabel("隐藏日志正则")).toBeInViewport();
    await expect(mobile.getByTestId("log-filter")).toBeInViewport();
    await mobile.getByTestId("log-filter").fill("fixture-filter");
    assert.equal(
      await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    evidence.browser.narrowSearchRow = await verifySearchRow(mobile);
    await mobile.screenshot({ path: join(output, "logs-quiet-320.png"), animations: "disabled" });
    evidence.browser.narrowWidth = 320;
  } finally {
    await mobile.close();
  }
  await chooseLevel("INFO");
  const baselineInfoRowCount = await rows.count();
  assert.equal(probe("http", 3, "127.8.21.11:19010", "HttpLog"), "200\nfixture-HttpLog");
  await expect(rows.filter({ hasText: "127.8.21.11:19010" })).toBeVisible();
  assert.equal(probe("socks5", 3, "127.8.21.12:19010", "SocksLog"), "200\nfixture-SocksLog");
  await expect(rows.filter({ hasText: "127.8.21.12:19010" })).toBeVisible();
  await expect(rows).toHaveCount(baselineInfoRowCount + 2);
  evidence.logs.initial = {
    backgroundLogsEnabled,
    nativeFrames: 0,
    relayFrames: 0,
    replayedCount: baselineRowCount,
    replayedInfoCount: baselineInfoRowCount,
  };
  for (const marker of ["127.8.21.11:19010", "127.8.21.12:19010"]) {
    const original = getLog(native.messages, marker);
    assert.equal(original?.type, "info");
    assertRawLogFrameMatches(getLog(relay.messages, marker), original.type, original.payload);
    assertEnrichedLogFrameMatches(getLog(browserLogs, marker), original.type, original.payload);
  }
  for (let i = 1; i < browserLogs.length; i += 1) {
    assert.ok(
      browserLogs[i].seq > browserLogs[i - 1].seq,
      `expected monotonic browser log seq (${browserLogs[i - 1].seq} -> ${browserLogs[i].seq})`,
    );
  }
  evidence.logs.forwarded = native.messages.slice();
  record(
    backgroundLogsEnabled
      ? "Replayed buffered pre-subscribe log; HTTP and SOCKS each generate matching native -> Go -> browser INFO frames with seq and time"
      : "No history at confirmed quiet; HTTP and SOCKS each generate matching native -> Go -> browser INFO frames with seq and time",
  );

  stage = "search, hide expression, detail, order, cards and export";
  await search.fill("127.8.21.11");
  await expect(matchCount(1)).toBeVisible();
  await expect(rows.locator("mark")).toContainText("127.8.21.11");
  await rows.first().click();
  await expect(page.getByRole("dialog", { name: "日志详情" })).toContainText("127.8.21.11:19010");
  await button(page.getByRole("dialog", { name: "日志详情" }), "关闭详情").click();
  const downloadEvent = page.waitForEvent("download");
  await button(page, "导出当前结果").click();
  const downloaded = await downloadEvent;
  assert.equal(downloaded.suggestedFilename(), "logs.json");
  const exported = JSON.parse(await readFile(await downloaded.path(), "utf8"));
  assert.equal(exported.length, 1);
  assert.equal(exported[0].payload, getLog(native.messages, "127.8.21.11:19010").payload);
  await search.fill("");
  const rule = page.getByLabel("隐藏日志正则");
  await rule.fill("TCP.*127\\.8\\.21\\.11:19010");
  await button(page, "应用隐藏规则").click();
  await expect(rows).toHaveCount(baselineInfoRowCount + 1);
  await expect(rows.filter({ hasText: "127.8.21.12:19010" })).toBeVisible();
  await expect(rows.filter({ hasText: "127.8.21.11:19010" })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "隐藏匹配日志" }).click();
  await expect(rows).toHaveCount(baselineInfoRowCount + 2);
  await button(page, "按时间倒序").click();
  await expect(rows.first()).toContainText("127.8.21.12:19010");
  await button(page, "切换到卡片").click();
  await expect(rows.first()).toHaveClass(/log-card/);
  await button(page, "切换到列表").click();
  await button(page, "按时间正序").click();
  await chooseLevel("全部");
  record(
    "Rendered text/highlight, row detail, filtered JSON export, RE2 hide and checkbox, order and cards verified",
  );

  stage = "pause, resume, warning filter";
  await button(page, "暂停").click();
  await expect(status("显示已暂停")).toBeVisible();
  const frozen = Number(await count.getAttribute("data-count"));
  try {
    probe("http", 3, "127.8.21.13:19011", "ConnectionRefused");
  } catch (problem) {
    assert.match(String(problem.stderr), /EOF|refused|connection reset/);
  }
  const warningMarker = "127.8.21.13:19011";
  const warning = await eventually(
    () => getLog(native.messages, warningMarker, "warning"),
    "native failed-dial warning",
  );
  assert.equal(warning.type, "warning");
  assertEnrichedLogFrameMatches(
    await eventually(
      () => getLog(browserLogs, warningMarker, "warning"),
      "browser warning while paused",
    ),
    warning.type,
    warning.payload,
  );
  await delay(240);
  await expect(count).toHaveAttribute("data-count", String(frozen));
  await expect(rows.filter({ hasText: warningMarker })).toHaveCount(0);
  await button(page, "继续").click();
  await expect(
    rows.filter({ hasText: warningMarker }).filter({ hasText: "warning" }).last(),
  ).toBeVisible();
  const unfrozen = Number(await count.getAttribute("data-count"));
  assert.ok(unfrozen > frozen);
  await chooseLevel("WARN");
  const warningCount = browserLogs.filter(({ type }) => type === "warning").length;
  await expect(matchCount(warningCount)).toBeVisible();
  await expect(rows.filter({ hasText: warningMarker }).first()).toBeVisible();
  assert.ok(
    (await rows.locator(".log-type").allTextContents()).every((type) => type === "warning"),
  );
  await chooseLevel("全部");
  await page.screenshot({ path: join(output, "logs-live.png"), animations: "disabled" });
  evidence.logs.pauseAndWarning = {
    renderedWhilePaused: frozen,
    wireStillReceiving: true,
    renderedAfterResume: unfrozen,
    warning,
  };
  record("Pause freezes display but still receives a real warning; resume and WARN filter work");

  stage = "real core stop, offline retry, restart and clear";
  const closeCode = once(relay.ws, "close");
  stopFixture();
  await expect(status("数据流已断开，正在重连")).toBeVisible({ timeout: 7000 });
  assert.equal((await closeCode)[0], 1013);
  const handshake = await new Promise((resolve, reject) => {
    const socket = new WebSocket(wsOf(origin(apiPort), streams("logs")), {
      headers: { Cookie: sessionCookie },
    });
    socket.on("open", () => {
      socket.close();
      reject(new Error("Open reported during upstream outage"));
    });
    socket.on("unexpected-response", (_, response) => {
      response.resume();
      resolve(response.statusCode);
    });
    socket.on("error", reject);
  });
  assert.equal(handshake, 503);
  startFixture(2);
  await eventually(
    async () => (await core("/version")).version === upstreams.mihomo.tag,
    "restarted native core",
  );
  await expect(status("实时流已连接")).toBeVisible({ timeout: 15_000 });
  await chooseLevel("INFO");
  const restartProbe = "127.8.21.14:19010";
  assert.equal(probe("socks5", 3, restartProbe, "AfterRestart"), "200\nfixture-AfterRestart");
  await expect(rows.filter({ hasText: restartProbe })).toBeVisible();
  await chooseLevel("全部");
  await button(page, "清除").click();
  await expect(count).toHaveAttribute("data-count", "0");
  await expect(page.getByText("暂无日志", { exact: true })).toBeVisible();
  evidence.logs.reconnect = {
    actualCoreRestart: true,
    oldCloseCode: 1013,
    rejectedNewUpgrade: handshake,
    browserClosures: logClosures.length,
    recoveredPayload: getLog(browserLogs, restartProbe),
    clearCount: 0,
  };
  record(
    "Native stop closes downstream 1013; new outage upgrade returns 503; restart reconnects and receives fresh SOCKS log; clear retains the stream",
  );

  stage = "real GeoIP absent and present";
  liveHold = await hold("http", 3, 2);
  const negative = await eventually(async () => {
    const { connections } = await core("/connections");
    return connections?.find(({ metadata }) => metadata.sourceIP === "127.8.21.3");
  }, "native negative held connection");
  assert.equal(negative.metadata.sourceGeoIP, null);
  assert.equal(negative.metadata.destinationGeoIP, null);
  await page.goto(browserURL);
  await button(page, "拓扑 / 地球").click();
  const atlas = page.getByRole("region", { name: "路由地图", exact: true });
  await button(atlas, "地球").click();
  await button(atlas, "2D").click();
  const toggle = atlas.getByRole("switch", { name: "显示链路" });
  if (!(await toggle.isChecked())) await toggle.click();
  const arc2 = atlas.locator('path[data-atlas-arc="2d"]');
  const arc3 = atlas.locator('path[data-atlas-arc="3d"]');
  await eventually(
    () =>
      browserConnections.some(({ connections }) =>
        connections?.some(({ id }) => id === negative.id),
      ),
    "negative snapshot on browser wire",
  );
  await expect(atlas).toContainText("目的地区 · 0");
  await expect(atlas).toContainText("未定位 1 条");
  await expect(arc2).toHaveCount(0);
  await atlas.screenshot({ path: join(output, "globe-no-geodata.png"), animations: "disabled" });
  evidence.geodata.negative = { native: observableMeta(negative), renderedArcs: 0 };
  liveHold.close();
  await eventually(
    async () => !(await core("/connections")).connections?.some(({ id }) => id === negative.id),
    "negative connection closed",
  );

  liveHold = await hold("socks5", 1, 2);
  const positive = await eventually(async () => {
    const { connections } = await core("/connections");
    return connections?.find(({ metadata }) => metadata.sourceIP === "127.8.21.1");
  }, "native positive held connection");
  assert.deepEqual(positive.metadata.sourceGeoIP, ["cn"]);
  assert.deepEqual(positive.metadata.destinationGeoIP, ["jp"]);
  await expect(atlas).toContainText("目的地区 · 1");
  await expect(atlas).toContainText("共 1 对");
  await expect(arc2).toHaveCount(1);
  await expect(arc2).toHaveAttribute("data-from", "CN");
  await expect(arc2).toHaveAttribute("data-to", "JP");
  const geometry = async (path) =>
    path.evaluate((element) => ({
      length: element.getTotalLength(),
      stroke: getComputedStyle(element).stroke,
    }));
  const twoD = await geometry(arc2);
  assert.ok(twoD.length > 5 && twoD.stroke !== "none");
  const browserPositive = browserConnections
    .flatMap((snapshot) => snapshot.connections ?? [])
    .find(({ id }) => id === positive.id);
  assert.deepEqual(observableMeta(browserPositive), observableMeta(positive));
  await atlas.screenshot({
    path: join(output, "globe-test-geodata-2d.png"),
    animations: "disabled",
  });
  await button(atlas, "3D").click();
  await button(atlas, "复位").click();
  await expect(atlas.locator("canvas")).toBeVisible();
  await expect(atlas.locator("[data-loading-kind]")).toHaveCount(0);
  await expect(arc3).toHaveCount(1);
  await expect(arc3).toHaveAttribute("data-from", "CN");
  await expect(arc3).toHaveAttribute("data-to", "JP");
  const threeD = await geometry(arc3);
  assert.ok(threeD.length > 5 && threeD.stroke !== "none");
  const { landEdges } = await readGlobePixels(atlas.locator("canvas"));
  assert.ok(
    landEdges > 100,
    `Expected land texture under the 3D route, found ${landEdges} interior edges`,
  );
  await atlas.screenshot({
    path: join(output, "globe-test-geodata-3d.png"),
    animations: "disabled",
  });
  evidence.geodata.positive = {
    native: observableMeta(positive),
    browserSnapshotMatches: true,
    rendered: { twoD, threeD: { ...threeD, landEdges } },
  };
  evidence.geodata.note =
    "32-byte locally generated test GeoIP.dat; codes on 127/8 are test assignments and not public geolocation. No mocked HTTP or WS responses.";
  liveHold.close();
  await expect(arc3).toHaveCount(0, { timeout: 6000 });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(external, []);
  record(
    "Real HTTP negative snapshot (both GeoIP null) draws no arcs; real SOCKS positive (test CN → JP) draws stroked paths in 2D and 3D, then clears",
  );
  evidence.browser.uncaughtErrors = pageErrors;
  evidence.browser.externalRequestAttempts = external;
  evidence.passed = true;
} catch (problem) {
  evidence.failure = { stage };
  console.error(stage, problem);
  process.exitCode = 1;
} finally {
  for (const dispose of cleanup) dispose();
  if (browser) await browser.close();
  if (bridge) bridge.close();
  await Promise.all([stop(vite), stop(api)]);
  stopFixture(true);
  await writeFile(join(output, "result.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`Evidence: ${output}`);
}
