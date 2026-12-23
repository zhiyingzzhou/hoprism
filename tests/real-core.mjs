import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import dgram from "node:dgram";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const local = "127.0.0.1";
const panelRequestTimeoutMs = 40_000;
const fixtureOnly = process.argv.includes("--fixtures-only");
const evidence = {
  suite: fixtureOnly ? "fixture-self-check" : "real-mihomo",
  ok: false,
  checks: [],
  routes: [],
};
const origin = (port) => `http://${local}:${port}`;
const token = () => randomBytes(24).toString("hex");
const secret = token(),
  wrongSecret = token();
const children = new Set(),
  resources = [],
  sockets = new Set();
const portNames = new Map(),
  trace = [];
let root,
  stage = "initialize",
  controlPort,
  apiControlPort,
  mixedPort,
  apiPort,
  apiProc,
  coreProc;
let binary, apiBinary, configFile, coreDir, dataDir;
let holdNextReload, instanceID, sourceVersion;
let sessionCookie = "";
let remoteRequests = 0,
  remoteWrites = 0,
  remoteReloads = 0;

async function step(name, fn) {
  stage = name;
  const start = performance.now();
  await fn();
  evidence.checks.push({ name, ms: Math.round(performance.now() - start) });
}
async function listen(server, label) {
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.listen(0, local);
  await once(server, "listening");
  const port = server.address().port;
  if (label) portNames.set(port, label);
  resources.push(() => new Promise((end) => server.close(end)));
  return port;
}
async function sink(label) {
  return listen(
    http.createServer((request, response) => {
      if (!request.url?.startsWith("/probe/")) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { "Content-Type": "text/plain", Connection: "close" })
        .end(request.url);
    }),
    label,
  );
}
async function controllerRelay() {
  return listen(
    http.createServer((request, reply) => {
      remoteRequests++;
      const isReload = request.method === "PUT" && request.url.split("?")[0] === "/configs";
      if (isReload) remoteReloads++;
      if (!["GET", "HEAD"].includes(request.method)) remoteWrites++;
      const accepted = isReload && holdNextReload,
        chunks = [];
      if (accepted) request.on("data", (chunk) => chunks.push(chunk));
      const upstream = http.request(
        {
          host: local,
          port: controlPort,
          method: request.method,
          path: request.url,
          headers: request.headers,
          agent: false,
        },
        (response) => {
          if (accepted && response.statusCode === 204) {
            holdNextReload = undefined;
            response.resume();
            accepted({
              payload: JSON.parse(Buffer.concat(chunks).toString()).payload,
              status: response.statusCode,
            });
            return;
          }
          reply.writeHead(response.statusCode, response.headers);
          response.pipe(reply);
        },
      );
      upstream.on("error", () => reply.destroy());
      reply.on("close", () => upstream.destroy());
      request.pipe(upstream);
    }),
  );
}
async function proxy(label) {
  const server = http.createServer((_request, response) => response.writeHead(405).end());
  server.on("connect", (request, from, head) => {
    const match = /^127\.0\.0\.1:(\d+)$/.exec(request.url ?? "");
    const port = Number(match?.[1]),
      target = portNames.get(port);
    if (!target || target === label) {
      from.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    trace.push(`${label}>${target}`);
    const to = net.connect({ host: local, port });
    from.on("error", () => to.destroy());
    to.on("error", () => from.destroy());
    from.on("close", () => to.destroy());
    to.on("close", () => from.destroy());
    to.once("connect", () => {
      from.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) to.write(head);
      from.pipe(to).pipe(from);
    });
  });
  return listen(server, label);
}
async function dnsServer(ipSuffix, answerIP = `198.51.100.${ipSuffix}`) {
  const socket = dgram.createSocket("udp4");
  let queries = 0;
  socket.on("message", (packet, sender) => {
    if (packet.length < 17 || packet.readUInt16BE(4) !== 1) return;
    let cursor = 12;
    while (cursor < packet.length && packet[cursor] > 0 && packet[cursor] <= 63)
      cursor += packet[cursor] + 1;
    if (cursor + 5 > packet.length || packet[cursor] !== 0) return;
    const type = packet.readUInt16BE(cursor + 1);
    const header = Buffer.alloc(12);
    packet.copy(header, 0, 0, 2);
    header.writeUInt16BE(0x8180, 2);
    header.writeUInt16BE(1, 4);
    const answer = Buffer.from([
      0xc0,
      12,
      0,
      1,
      0,
      1,
      0,
      0,
      0,
      1,
      0,
      4,
      ...answerIP.split(".").map(Number),
    ]);
    if (type === 1) header.writeUInt16BE(1, 6);
    const question = packet.subarray(12, cursor + 5);
    socket.send(
      Buffer.concat(type === 1 ? [header, question, answer] : [header, question]),
      sender.port,
      sender.address,
    );
    queries++;
  });
  socket.bind(0, local);
  await once(socket, "listening");
  resources.push(() => new Promise((end) => socket.close(end)));
  const upstream = `udp://${local}:${socket.address().port}`;
  return {
    config: {
      enable: true,
      "enhanced-mode": "redir-host",
      "use-hosts": false,
      "use-system-hosts": false,
      "default-nameserver": [upstream],
      nameserver: [upstream],
      "fallback-filter": { geoip: false },
    },
    answer: answerIP,
    count: () => queries,
  };
}
async function availablePorts(count) {
  const reservations = Array.from({ length: count }, () => net.createServer());
  const numbers = await Promise.all(
    reservations.map(async (server) => {
      server.listen(0, local);
      await once(server, "listening");
      return server.address().port;
    }),
  );
  await Promise.all(reservations.map((server) => new Promise((end) => server.close(end))));
  return numbers;
}
function textRequest(
  url,
  { method = "GET", headers = {}, body, proxyPort, timeoutMs = 20_000 } = {},
) {
  const target = new URL(url);
  return new Promise((done, fail) => {
    const req = http.request(
      {
        method,
        host: local,
        port: proxyPort ?? target.port,
        path: proxyPort ? target.href : target.pathname + target.search,
        agent: false,
        headers: { Host: target.host, Connection: "close", ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("error", fail);
        res.on("end", () => done({ status: res.statusCode, headers: res.headers, text }));
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}
async function jsonRequest(url, opts = {}, expected = 200) {
  const reply = await textRequest(url, {
    ...opts,
    headers: { "Content-Type": "application/json", ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  if (reply.status !== expected) {
    const message = (() => {
      try {
        const parsed = JSON.parse(reply.text);
        return parsed?.detail || parsed?.message;
      } catch {
        return "";
      }
    })();
    throw Error(
      `${opts.method ?? "GET"} ${new URL(url).pathname}: HTTP ${reply.status}, expected ${expected}${message ? ` (${message})` : ""}`,
    );
  }
  return { ...reply, data: reply.text ? JSON.parse(reply.text) : undefined };
}
const core = async (path) =>
  (
    await jsonRequest(origin(controlPort) + path, {
      headers: { Authorization: `Bearer ${secret}` },
    })
  ).data;
function extractSessionCookie(headers) {
  const raw = headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const entry of list) {
    const match = /(?:^|;\s*)(hoprism_session=[^;]+)/.exec(entry);
    if (match) return match[1];
  }
  return "";
}
const api = (path, method = "GET", body, expected = 200, headers = {}) =>
  jsonRequest(
    `${origin(apiPort)}/api${path}`,
    {
      method,
      body,
      headers: {
        Origin: origin(apiPort),
        ...(sessionCookie ? { Cookie: sessionCookie } : {}),
        ...headers,
      },
      timeoutMs: panelRequestTimeoutMs,
    },
    expected,
  );
async function authenticateApi() {
  sessionCookie = "";
  const creds = {
    username: "admin",
    password: "TestAdminPassword123!",
    displayName: "Administrator",
  };
  let reply = await textRequest(`${origin(apiPort)}/api/auth/setup`, {
    method: "POST",
    headers: {
      Origin: origin(apiPort),
      "Content-Type": "application/json",
      "X-Hoprism-Request": "1",
    },
    body: JSON.stringify(creds),
    timeoutMs: panelRequestTimeoutMs,
  });
  if (reply.status === 409) {
    reply = await textRequest(`${origin(apiPort)}/api/auth/login`, {
      method: "POST",
      headers: {
        Origin: origin(apiPort),
        "Content-Type": "application/json",
        "X-Hoprism-Request": "1",
      },
      body: JSON.stringify({ username: creds.username, password: creds.password }),
      timeoutMs: panelRequestTimeoutMs,
    });
  }
  assert.equal(reply.status, 204, `API auth failed with HTTP ${reply.status}: ${reply.text}`);
  sessionCookie = extractSessionCookie(reply.headers);
  assert.ok(sessionCookie, "Expected hoprism_session cookie after authentication");
}
const instance = (path, method = "GET", body, expected = 200, headers = {}) =>
  api(`/backends/${encodeURIComponent(instanceID)}${path}`, method, body, expected, {
    "X-Hoprism-Source": sourceVersion,
    ...headers,
  });
const action = async (op, args = {}) => (await instance("/core", "POST", { op, ...args })).data;
const state = () => instance("/state").then((reply) => reply.data);
const activate = async (profile, group = "", hops = [], expected = 200) =>
  (
    await instance(
      "/state",
      "PUT",
      { profile, group, hops, expectedVersion: (await state()).version },
      expected,
    )
  ).data;
const baseline = async (content) =>
  instance("/baseline", "PUT", { content }, 204, { "X-Hoprism-Revision": (await state()).version });
const imported = (name, content) => ({
  name,
  content: typeof content === "string" ? content : JSON.stringify(content),
  url: "",
  interval: 0,
  override: "",
});

function start(executable, args, environment) {
  const proc = spawn(executable, args, {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, ...environment },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.tail = "";
  for (const stream of [proc.stdout, proc.stderr])
    stream.on("data", (data) => {
      proc.tail = (proc.tail + data.toString()).slice(-3000);
    });
  proc.on("error", (error) => {
    proc.launchError = error;
  });
  proc.once("close", () => children.delete(proc));
  children.add(proc);
  return proc;
}
async function stop(proc) {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode) return;
  const stopped = once(proc, "exit");
  proc.kill("SIGTERM");
  const watchdog = setTimeout(() => proc.kill("SIGKILL"), 1800);
  watchdog.unref();
  try {
    await stopped;
  } finally {
    clearTimeout(watchdog);
  }
}
async function ready(proc, check) {
  for (let attempt = 0; attempt < 140; attempt++) {
    if (proc.launchError || proc.exitCode !== null || proc.signalCode)
      throw Error(
        `Fixture process exited: ${proc.launchError?.code ?? proc.exitCode ?? proc.signalCode} ${proc.tail}`,
      );
    try {
      await check();
      return;
    } catch {
      await wait(80);
    }
  }
  throw Error(`Fixture readiness timed out: ${proc.tail}`);
}
async function startCore() {
  coreProc = start(binary, ["-d", coreDir, "-f", configFile], {});
  await ready(coreProc, () => core("/version"));
  evidence.coreVersion = (await core("/version")).version;
}
async function startApi(expectEmpty = false) {
  apiProc = start(apiBinary, [], {
    HOPRISM_LISTEN: `${local}:${apiPort}`,
    HOPRISM_DATA: dataDir,
    HOPRISM_BACKUPS: join(root, "backups"),
    HOPRISM_BACKGROUND_LOGS: "false",
    HOPRISM_METRICS_ROLLUP_ENABLED: "false",
  });
  await ready(apiProc, () => api("/health"));
  await authenticateApi();
  let backends = (await api("/backends")).data;
  if (expectEmpty) {
    assert.deepEqual(backends, []);
    return;
  }
  if (!instanceID) {
    assert.deepEqual(backends, []);
    await api(
      "/backends",
      "POST",
      { name: "native fixture", kind: "mihomo", url: origin(apiControlPort), secret },
      204,
    );
    await api("/workspace", "PUT", { trustedSourceHosts: [local] }, 204);
    backends = (await api("/backends")).data;
    assert.equal(backends.length, 1);
    instanceID = backends[0].id;
  }
  sourceVersion = backends.find((backend) => backend.id === instanceID)?.sourceVersion;
  assert.ok(sourceVersion);
  assert.ok(!JSON.stringify(backends).includes(secret));
}
async function route(label, dest, expected) {
  trace.length = 0;
  const marker = `/probe/${token()}`;
  const result = await textRequest(origin(dest) + marker, { proxyPort: mixedPort });
  assert.equal(result.status, 200, `${label}: proxy returned ${result.status}`);
  assert.equal(result.text, marker, `${label}: destination did not echo unique request`);
  assert.deepEqual(trace, expected, `${label}: unexpected physical hops`);
  evidence.routes.push({ label, physical: expected });
}
async function checkDns(fixture) {
  const before = fixture.count();
  const query = await core(`/dns/query?name=${token()}.hoprism.test&type=A`);
  assert.equal(query.Status, 0);
  assert.ok(query.Answer?.some((record) => record.data === fixture.answer));
  assert.ok(fixture.count() > before, "selected DNS upstream did not receive the query");
}
async function checkRules(profile) {
  const { rules } = await core("/rules");
  const markers = rules.filter((rule) =>
    ["work-only.hoprism.test", "travel-only.hoprism.test"].includes(rule.payload),
  );
  assert.deepEqual(
    markers.map((rule) => rule.payload),
    [`${profile}-only.hoprism.test`],
  );
  assert.ok(rules.some((rule) => rule.proxy === "Main"));
}
async function checkProtected() {
  const config = await core("/configs");
  assert.equal(config["mixed-port"], mixedPort);
  await jsonRequest(`${origin(controlPort)}/version`, {}, 401);
  await jsonRequest(
    `${origin(controlPort)}/version`,
    { headers: { Authorization: `Bearer ${wrongSecret}` } },
    401,
  );
}
async function clean() {
  await Promise.all([...children].map(stop));
  for (const socket of sockets) socket.destroy();
  await Promise.all(resources.splice(0).map((close) => close()));
  if (root) await rm(root, { recursive: true, force: true });
}

async function run() {
  if (!process.env.MIHOMO_BIN || (!fixtureOnly && !process.env.HOPRISM_API_BIN))
    throw Error(
      "Set MIHOMO_BIN and HOPRISM_API_BIN to executable paths; --fixtures-only only needs MIHOMO_BIN",
    );
  binary = resolve(process.env.MIHOMO_BIN);
  await access(binary);
  if (!fixtureOnly) {
    apiBinary = resolve(process.env.HOPRISM_API_BIN);
    await access(apiBinary);
  }
  root = await mkdtemp(join(tmpdir(), "hoprism-accept-"));
  coreDir = join(root, "core");
  dataDir = join(root, "api");
  configFile = join(coreDir, "config.yaml");
  await mkdir(coreDir, { mode: 0o700 });
  await mkdir(dataDir, { mode: 0o700 });
  const target = await sink("dest"),
    other = await sink("other"),
    portA = await proxy("A"),
    portB = await proxy("B");
  const workDNS = await dnsServer(11),
    travelDNS = await dnsServer(22);
  [controlPort, mixedPort, apiPort] = await availablePorts(3);
  const node = (name, port) => ({ name, type: "http", server: local, port });
  const protectedFields = {
    "external-controller": `${local}:${controlPort}`,
    secret,
    "mixed-port": mixedPort,
    "allow-lan": false,
  };
  const base = {
    ...protectedFields,
    mode: "rule",
    "log-level": "warning",
    "find-process-mode": "off",
    profile: { "store-selected": true },
    rules: ["MATCH,DIRECT"],
  };
  if (fixtureOnly)
    Object.assign(base, {
      proxies: [node("A", portA), { ...node("B", portB), "dialer-proxy": "A" }],
      "proxy-groups": [{ name: "Main", type: "select", proxies: ["B"] }],
      dns: workDNS.config,
      rules: ["MATCH,Main"],
    });
  await writeFile(configFile, JSON.stringify(base), { mode: 0o600 });
  await step("start isolated core", startCore);
  if (fixtureOnly) {
    await step("exercise nested CONNECT fixtures and local DNS", async () => {
      await route("fixture A→B", target, ["A>B", "B>dest"]);
      await checkDns(workDNS);
    });
    return;
  }
  apiControlPort = await controllerRelay();
  await step("connect to isolated API with initial admin setup", startApi);
  const bootYAML = await readFile(configFile, "utf8");
  await step("supply the confirmed boot baseline without touching Mihomo", async () => {
    assert.equal((await state()).syncStatus, "never-applied");
    assert.equal(remoteWrites, 0);
    await baseline(bootYAML);
    assert.equal(remoteWrites, 0);
  });
  const full = (label, port, dns) => ({
    mode: "rule",
    "mixed-port": 0,
    secret: wrongSecret,
    "external-controller": `${local}:0`,
    proxies: [node("Edge", port), node("RD·existing", port)],
    "proxy-groups": [
      ...["Main", "Other"].map((name) => ({ name, type: "select", proxies: ["DIRECT", "Edge"] })),
      {
        name: "AutoSiblings",
        type: "select",
        "include-all-proxies": true,
        "exclude-filter": "^absent$",
      },
    ],
    dns: dns.config,
    rules: [`DOMAIN,${label}-only.hoprism.test,DIRECT`, `DST-PORT,${other},Other`, "MATCH,Main"],
  });
  const path = `/fixture/${token()}`;
  await step(
    "subscription referring to its own DNS listener still resolves and forwards in Docker-style config",
    async () => {
      const resolver = await dnsServer(1, local),
        [port] = await availablePorts(1),
        listener = `${local}:${port}`;
      const document = full("self-dns", portA, resolver);
      document.dns = {
        ...resolver.config,
        listen: listener,
        "proxy-server-nameserver": [`udp://${listener}`],
      };
      document.proxies[0].server = "fixture-node.hoprism.test";
      const profile = (await instance("/profiles", "POST", imported("self-dns", document), 201))
        .data;
      await activate(profile.id);
      await action("select", { name: "Main", body: { name: "Edge" } });
      const before = resolver.count();
      await route("resolved proxy through subscription DNS", target, ["A>dest"]);
      assert.ok(resolver.count() > before);
      evidence.selfDNSForwarded = true;
    },
  );
  let downloads = 0,
    workSourceLabel = "work";
  const sourcePort = await listen(
    http.createServer((request, response) => {
      if (request.url !== path || request.method !== "GET") return response.writeHead(404).end();
      downloads++;
      response
        .writeHead(200, { "Content-Type": "application/yaml" })
        .end(JSON.stringify(full(workSourceLabel, portA, workDNS)));
    }),
  );
  let workID, travelID;
  await step("import two complete profiles with identical node names", async () => {
    const previousWrites = remoteWrites;
    const first = (
      await instance(
        "/profiles",
        "POST",
        { ...imported("work", ""), url: origin(sourcePort) + path },
        201,
      )
    ).data;
    const second = (
      await instance("/profiles", "POST", imported("travel", full("travel", portB, travelDNS)), 201)
    ).data;
    assert.ok(first.id && second.id && first.id !== second.id);
    assert.ok(first.remote && !second.remote);
    assert.equal(downloads, 1);
    await instance(`/profiles/${first.id}/refresh`, "POST", undefined, 204);
    assert.equal(downloads, 2);
    assert.equal(remoteWrites, previousWrites);
    assert.ok(first.nodes.includes("Edge") && second.nodes.includes("Edge"));
    workID = first.id;
    travelID = second.id;
  });
  const hop = (profile) => ({ profile, node: "Edge" });
  const choose = (name, member) => action("select", { name, body: { name: member } });
  await step("activate work, verify rules, DNS and server-owned fields", async () => {
    await activate(workID);
    await checkRules("work");
    await checkDns(workDNS);
    await checkProtected();
    await choose("Main", "Edge");
    await choose("Other", "Edge");
    await route("work prior choice", target, ["A>dest"]);
  });
  await step(
    "interrupt an explicit publish after actual acceptance; restart never retries or rolls back",
    async () => {
      const source = `/profiles/${workID}`;
      const history = (await instance("/revisions")).data,
        previousState = await state(),
        beforeWrites = remoteWrites;
      workSourceLabel = "interrupted";
      await instance(`${source}/refresh`, "POST", undefined, 204);
      assert.equal(remoteWrites, beforeWrites);
      assert.equal((await state()).pendingChanges, true);
      await checkRules("work");
      const loaded = Promise.withResolvers();
      holdNextReload = loaded.resolve;
      const interrupted = activate(workID).then(
        () => null,
        (error) => error,
      );
      const deadline = setTimeout(
        () => loaded.reject(Error("Mihomo did not acknowledge the candidate reload")),
        10_000,
      );
      let loadedYAML;
      try {
        loadedYAML = (await loaded.promise).payload;
        assert.ok(loadedYAML);
        assert.ok(
          (await core("/rules")).rules.some(
            (rule) => rule.payload === "interrupted-only.hoprism.test",
          ),
        );
        const exited = once(apiProc, "exit");
        apiProc.kill("SIGKILL");
        await exited;
        assert.equal((await interrupted)?.code, "ECONNRESET");
      } finally {
        clearTimeout(deadline);
        holdNextReload = undefined;
        workSourceLabel = "work";
      }
      await startApi();
      const ambiguous = await state();
      assert.equal(ambiguous.syncStatus, "unknown");
      assert.equal(ambiguous.applied, previousState.applied);
      assert.deepEqual((await instance("/revisions")).data, history);
      await activate(workID, "", [], 409);
      assert.equal(
        remoteWrites,
        beforeWrites + 1,
        "restart or ambiguous retry wrote to the controller",
      );
      assert.equal(await readFile(configFile, "utf8"), bootYAML);
      assert.ok(
        (await core("/rules")).rules.some(
          (rule) => rule.payload === "interrupted-only.hoprism.test",
        ),
      );
      await baseline(loadedYAML);
      await instance(`${source}/refresh`, "POST", undefined, 204);
      assert.equal(
        remoteWrites,
        beforeWrites + 1,
        "baseline confirmation or refresh wrote to the controller",
      );
      await activate(workID);
      await choose("Main", "Edge");
      await choose("Other", "Edge");
      await checkRules("work");
      await route("after operator-confirmed recovery", target, ["A>dest"]);
      evidence.interruptedExplicitApply = {
        candidateObservedOnCore: true,
        apiKilledBeforeCommit: true,
        bootFileUnchanged: true,
        automaticWrites: 0,
        explicitRecoverySucceeded: true,
      };
    },
  );
  await step(
    "withhold an accepted publish until the panel times out; only operator recovery writes again",
    async () => {
      const previous = await state(),
        history = (await instance("/revisions")).data;
      assert.equal(previous.syncStatus, "in-sync");
      assert.equal(previous.profile, workID);
      await checkRules("work");
      const beforeWrites = remoteWrites,
        beforeReloads = remoteReloads;
      let accepted, failure;
      holdNextReload = (acknowledgement) => {
        accepted = acknowledgement;
      };
      const start = performance.now();
      try {
        failure = await instance(
          "/state",
          "PUT",
          { profile: travelID, group: "", hops: [], expectedVersion: previous.version },
          502,
        );
      } finally {
        holdNextReload = undefined;
      }
      const elapsedMs = Math.round(performance.now() - start);
      assert.equal(accepted?.status, 204, "Mihomo did not accept the withheld PUT");
      assert.ok(
        elapsedMs >= 24_500,
        `panel returned before its 25s controller timeout: ${elapsedMs}ms`,
      );
      assert.match(failure.data.detail, /远端应用未能确认/);
      const ambiguous = await state();
      assert.equal(ambiguous.syncStatus, "unknown");
      assert.equal(ambiguous.applied, previous.applied);
      assert.equal(ambiguous.profile, workID);
      assert.deepEqual((await instance("/revisions")).data, history);
      const retry = await instance(
        "/state",
        "PUT",
        { profile: travelID, group: "", hops: [], expectedVersion: ambiguous.version },
        409,
      );
      assert.match(retry.data.detail, /重新提交.*基线/);
      await checkRules("travel");
      assert.equal(await readFile(configFile, "utf8"), bootYAML);
      await baseline(accepted.payload);
      const configPuts = remoteReloads - beforeReloads,
        automaticWrites = remoteWrites - beforeWrites - 1;
      assert.equal(configPuts, 1, "panel repeated or rolled back the accepted PUT");
      assert.equal(
        automaticWrites,
        0,
        "unknown state, blocked retry or baseline confirmation wrote to Mihomo",
      );
      const recoveryStart = remoteReloads;
      await activate(workID);
      const recoveryConfigPuts = remoteReloads - recoveryStart,
        recovered = await state();
      assert.equal(recoveryConfigPuts, 1);
      assert.equal(recovered.syncStatus, "in-sync");
      assert.equal(recovered.profile, workID);
      await choose("Main", "Edge");
      await choose("Other", "Edge");
      await checkRules("work");
      await route("after operator-confirmed timeout recovery", target, ["A>dest"]);
      evidence.timedOutExplicitApply = {
        mihomoStatus: accepted.status,
        panelStatus: failure.status,
        elapsedMs,
        testClientTimeoutMs: panelRequestTimeoutMs,
        syncStatus: ambiguous.syncStatus,
        retryStatus: retry.status,
        configPuts,
        automaticWrites,
        candidateObservedOnCore: true,
        revisionsUnchanged: true,
        bootFileUnchanged: true,
        recoveryConfigPuts,
        recoveredStatus: recovered.syncStatus,
      };
    },
  );
  await step("cross-profile chain affects only the selected group", async () => {
    const originalMembers = (await core("/proxies/AutoSiblings")).all;
    await activate(workID, "Main", [hop(workID), hop(travelID)]);
    assert.deepEqual((await core("/proxies/AutoSiblings")).all, originalMembers);
    assert.ok(originalMembers.includes("RD·existing"));
    evidence.includeAllPeerUnchanged = true;
    await route("work A→B", target, ["A>B", "B>dest"]);
    await route("other still uses original A", other, ["A>other"]);
  });
  await step("reject a direct exit before writing to the controller", async () => {
    const localDraft = (
      await instance(
        "/profiles",
        "POST",
        imported("direct exit fixture", { proxies: [{ name: "Local", type: "direct" }] }),
        201,
      )
    ).data;
    const previous = await state(),
      beforeWrites = remoteWrites;
    const failure = await activate(
      workID,
      "Main",
      [hop(workID), { profile: localDraft.id, node: "Local" }],
      422,
    );
    assert.match(failure.detail, /第 2 跳「Local」.*不支持 dialer-proxy/);
    assert.equal(remoteWrites, beforeWrites);
    assert.deepEqual(await state(), previous);
    await route("rejected direct exit preserves A→B", target, ["A>B", "B>dest"]);
  });
  await step("swap physical entry and exit; exercise core mode", async () => {
    await activate(workID, "Main", [hop(travelID), hop(workID)]);
    await route("work B→A", target, ["B>A", "A>dest"]);
    await action("patch", { body: { mode: "direct" } });
    assert.equal((await core("/configs")).mode.toLowerCase(), "direct");
    await route("direct mode bypasses both", target, []);
    await action("patch", { body: { mode: "rule" } });
    await route("rule mode restores both", target, ["B>A", "A>dest"]);
  });
  await step("disconnect restores pre-chain choice", async () => {
    await activate(workID, "Main", []);
    assert.equal((await core("/proxies/Main")).now, "Edge");
    await route("disconnect restores A", target, ["A>dest"]);
  });
  await step("switch full profile and verify distinct live DNS / rules", async () => {
    await activate(travelID);
    await checkRules("travel");
    await checkDns(travelDNS);
    await checkProtected();
    await activate(travelID, "Main", [hop(travelID), hop(workID)]);
    await route("travel B→A", target, ["B>A", "A>dest"]);
  });
  await step(
    "distinguish panel restart from a standalone restart off the untouched boot file",
    async () => {
      const beforeWrites = remoteWrites;
      await stop(apiProc);
      await startApi();
      const active = await state();
      assert.equal(active.syncStatus, "in-sync");
      assert.equal(active.profile, travelID);
      assert.deepEqual(active.hops, [hop(travelID), hop(workID)]);
      await route("after panel-only restart", target, ["B>A", "A>dest"]);
      await stop(coreProc);
      await startCore();
      assert.equal(await readFile(configFile, "utf8"), bootYAML);
      assert.equal((await state()).syncStatus, "drifted");
      await route("independent core restart uses original boot rule", target, []);
      await activate(travelID, "", [], 409);
      await baseline(bootYAML);
      assert.equal(remoteWrites, beforeWrites);
      await activate(travelID, "Main", [hop(travelID), hop(workID)]);
      await checkProtected();
      await checkRules("travel");
      await checkDns(travelDNS);
      await route("after explicit reapply", target, ["B>A", "A>dest"]);
    },
  );
  await step("invalid configuration leaves state and traffic intact", async () => {
    const before = await state(),
      revisions = (await instance("/revisions")).data;
    const invalid = full("work", portA, workDNS);
    invalid.rules = ["MATCH,missing-profile-member"];
    const candidate = await instance("/profiles", "POST", imported("broken fixture", invalid), 201);
    const beforeReloads = remoteReloads;
    const rejected = await activate(candidate.data.id, "", [], 422);
    assert.equal(rejected.code, "CORE_REJECTED_CONFIG");
    assert.ok(rejected.detail.trim());
    assert.equal(remoteReloads, beforeReloads + 1);
    evidence.invalidRejectedAt = "activate";
    const after = await state();
    assert.equal(after.applied, before.applied);
    assert.equal(after.profile, before.profile);
    assert.equal(after.syncStatus, "in-sync");
    assert.deepEqual((await instance("/revisions")).data, revisions);
    assert.equal(await readFile(configFile, "utf8"), bootYAML);
    await checkRules("travel");
    await route("after rejected candidate", target, ["B>A", "A>dest"]);
  });
  await step(
    "restore pinned and automatic Fallback groups from a saved revision after API restart",
    async () => {
      const members = ["Local-A", "Local-B"];
      const groups = ["Failover", "Automatic"];
      const profile = (
        await instance(
          "/profiles",
          "POST",
          imported("fallback revision", {
            proxies: members.map((name) => ({ name, type: "direct" })),
            "proxy-groups": groups.map((name) => ({
              name,
              type: "fallback",
              proxies: members,
              url: `${origin(target)}/probe/health`,
              interval: 3600,
            })),
            rules: ["MATCH,Automatic"],
          }),
          201,
        )
      ).data;
      await activate(profile.id);
      const readPins = async () => {
        const replies = await Promise.all(groups.map((name) => core(`/proxies/${name}`)));
        for (const group of replies) {
          assert.equal(group.type, "Fallback");
          assert.ok(members.includes(group.now), "Fallback has no active member");
        }
        return replies.map((group) => group.fixed);
      };
      await choose("Failover", "Local-B");
      await action("unfix", { name: "Automatic" });
      const saved = await readPins();
      assert.deepEqual(saved, ["Local-B", ""]);
      await activate(workID);
      const [revision] = (await instance("/revisions")).data;
      assert.equal(revision.profile, profile.id);
      await activate(profile.id);
      await action("unfix", { name: "Failover" });
      await choose("Automatic", "Local-A");
      const changed = await readPins();
      assert.deepEqual(changed, ["", "Local-A"]);
      await stop(apiProc);
      await startApi();
      await instance(`/revisions/${revision.id}`, "POST", undefined, 204, {
        "X-Hoprism-Revision": (await state()).version,
      });
      const restored = await readPins();
      assert.deepEqual(restored, saved);
      evidence.fallbackRevision = { saved, changed, restored, apiRestarted: true };
    },
  );
  await step(
    "both in-place and empty-volume SQLite restores send zero requests to the real controller",
    async () => {
      const generation = async () => ({
        "X-Hoprism-Generation": (await api("/backends")).headers["x-hoprism-generation"],
      });
      const savedProfiles = (await instance("/profiles")).data;
      const liveRules = (await core("/rules")).rules;
      const livePin = (await core("/proxies/Failover")).fixed;
      const created = await textRequest(`${origin(apiPort)}/api/panel-snapshots`, {
        method: "POST",
        headers: {
          Origin: origin(apiPort),
          ...(sessionCookie ? { Cookie: sessionCookie } : {}),
          ...(await generation()),
        },
      });
      assert.equal(created.status, 201);
      const snapshot = JSON.parse(created.text).id;
      await instance(
        "/profiles",
        "POST",
        imported("draft outside the snapshot", { rules: ["MATCH,DIRECT"] }),
        201,
      );
      const restore = async (target, empty) => {
        const initialRequests = remoteRequests,
          initialWrites = remoteWrites;
        if (empty) {
          await stop(apiProc);
          dataDir = join(root, "empty-panel-data");
          await startApi(true);
        }
        const oldGeneration = await generation();
        await api(`/panel-snapshots/${snapshot}/restore`, "POST", undefined, 204, oldGeneration);
        await authenticateApi();
        const registry = await api("/backends");
        assert.notEqual(
          registry.headers["x-hoprism-generation"],
          oldGeneration["X-Hoprism-Generation"],
        );
        const [backend] = registry.data;
        assert.equal(backend.id, instanceID);
        assert.notEqual(backend.sourceVersion, sourceVersion);
        sourceVersion = backend.sourceVersion;
        assert.deepEqual((await instance("/profiles")).data, savedProfiles);
        assert.deepEqual((await core("/rules")).rules, liveRules);
        assert.equal((await core("/proxies/Failover")).fixed, livePin);
        const counts = {
          target,
          controllerRequests: remoteRequests - initialRequests,
          controllerWrites: remoteWrites - initialWrites,
        };
        assert.deepEqual(counts, { target, controllerRequests: 0, controllerWrites: 0 });
        return counts;
      };
      evidence.snapshotRestore = [
        await restore("existing-data", false),
        await restore("empty-data", true),
      ];
    },
  );
}

let interrupted = false;
const onInterrupt = () => {
  if (interrupted) return;
  interrupted = true;
  void clean().finally(() => process.exit(130));
};
process.once("SIGINT", onInterrupt);
process.once("SIGTERM", onInterrupt);
try {
  await run();
  evidence.ok = true;
} catch (error) {
  evidence.failedStage = stage;
  let message = String(error.message);
  for (const value of [secret, wrongSecret, root].filter(Boolean))
    message = message.replaceAll(value, "[fixture]");
  console.error(`Real-core acceptance failed at ${stage}: ${message}`);
  process.exitCode = 1;
} finally {
  if (!interrupted) await clean();
  process.removeListener("SIGINT", onInterrupt);
  process.removeListener("SIGTERM", onInterrupt);
}
if (process.env.HOPRISM_REAL_EVIDENCE) {
  const file = resolve(process.env.HOPRISM_REAL_EVIDENCE);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
}
console.log(
  JSON.stringify({
    suite: evidence.suite,
    passed: evidence.checks.length,
    ok: evidence.ok,
    version: evidence.coreVersion,
    failedStage: evidence.failedStage,
  }),
);
