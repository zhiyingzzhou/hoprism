import { once } from "node:events";
import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";

export const idOf = (index) => `conn-${String(index).padStart(5, "0")}`;
export const hostOf = (index) =>
  `host-${String(index).padStart(5, "0")}.lane-${index % 10}.fixture.invalid`;
const topics = ["traffic", "memory", "connections", "logs"];

const connection = (index) => ({
  id: idOf(index),
  metadata: {
    network: index % 3 ? "tcp" : "udp",
    type: "HTTP",
    host: hostOf(index),
    sourceIP: `192.0.2.${1 + (index % 200)}`,
    destinationIP: `198.51.100.${1 + (index % 200)}`,
    sourcePort: String(20_000 + index),
    destinationPort: "443",
    process: "replay",
    dnsMode: "normal",
    destinationGeoIP: [index % 2 ? "JP" : "DE"],
  },
  start: "2026-01-10T12:00:00Z",
  rule: "Match",
  rulePayload: "",
  chains: [index % 2 ? "Replay A" : "Replay B", "LAB"],
  upload: 100 + index,
  download: 1_000 + 10 * index,
});
const connectionRange = (first, count) =>
  Array.from({ length: count }, (_, offset) => connection(first + offset));

export async function openReplay(secret, { modeList } = {}) {
  let records = connectionRange(0, 10_000);
  const stats = Object.fromEntries(
    topics.map((topic) => [topic, { active: 0, peak: 0, opened: 0, sent: 0 }]),
  );
  const requests = new Map();
  const probes = new Map();
  const failures = new Map();
  const peers = Object.fromEntries(topics.map((topic) => [topic, new Set()]));
  const connectionObservers = new Set();
  const proxy = (name, type, extra = {}) => ({
    name,
    type,
    udp: true,
    alive: true,
    history: [],
    ...extra,
  });
  const proxies = {
    "Replay A": proxy("Replay A", "Shadowsocks"),
    "Replay B": proxy("Replay B", "Shadowsocks", { tfo: true, smux: true }),
    DIRECT: proxy("DIRECT", "Direct"),
    REJECT: proxy("REJECT", "Reject"),
    LAB: proxy("LAB", "Selector", { all: ["Replay A", "Replay B", "DIRECT"], now: "Replay A" }),
    GLOBAL: proxy("GLOBAL", "Selector", { all: ["LAB", "DIRECT"], now: "LAB" }),
  };
  const config = {
    mode: "rule",
    port: 0,
    "socks-port": 0,
    "mixed-port": 7890,
    "allow-lan": false,
    ipv6: false,
    "log-level": "info",
    tun: { enable: false },
  };
  if (modeList)
    Object.assign(config, {
      mode: modeList[0],
      "mode-list": modeList,
      "mixed-port": 0,
      "bind-address": "",
      tun: null,
    });
  const provider = {
    name: "Replay provider",
    type: "Proxy",
    vehicleType: "HTTP",
    proxies: [proxies["Replay A"], proxies["Replay B"]],
    updatedAt: "2026-01-10T12:00:00Z",
  };
  const ruleProvider = {
    name: "Replay rules",
    type: "Rule",
    vehicleType: "HTTP",
    ruleCount: 2,
    updatedAt: provider.updatedAt,
    behavior: "Domain",
  };
  const rules = [
    {
      type: "DomainSuffix",
      payload: "fixture.invalid",
      proxy: "LAB",
      size: 1,
      extra: { disabled: false, hitCount: 17 },
    },
    { type: "Match", payload: "", proxy: "LAB", size: 1, extra: { disabled: false, hitCount: 25 } },
  ];
  let seconds = 0,
    logIndex = 0;
  const snapshot = () => ({
    uploadTotal: 1_000_000 + seconds * 24_000,
    downloadTotal: 5_000_000 + seconds * 98_000,
    connections: records.length ? records : null,
  });
  const samples = (topic) =>
    topic === "connections"
      ? snapshot()
      : topic === "traffic"
        ? { up: 24_000 + seconds, down: 98_000 + seconds }
        : { inuse: 32 * 1024 * 1024 + seconds, oslimit: 0 };
  const authorized = (req, parsed) =>
    req.headers.authorization === `Bearer ${secret}` || parsed.searchParams.get("token") === secret;
  const reply = (res, status, value) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(value === undefined ? undefined : JSON.stringify(value));
  };
  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url, "http://localhost"),
        path = decodeURIComponent(parsed.pathname);
      if (!authorized(req, parsed))
        return reply(res, 401, { message: "unauthorized replay controller" });
      const key = `${req.method} ${path}`;
      requests.set(key, (requests.get(key) || 0) + 1);
      if (failures.has(key)) return reply(res, failures.get(key));
      if (key === "GET /version")
        return reply(res, 200, {
          meta: true,
          version: modeList ? "sing-box 1.14.7-reF1nd" : "v1.19.33",
        });
      if (key === "GET /configs") return reply(res, 200, config);
      if (key === "GET /connections") return reply(res, 200, snapshot());
      if (key === "GET /proxies") return reply(res, 200, { proxies });
      if (key === "GET /providers/proxies")
        return reply(res, 200, { providers: { "Replay provider": provider } });
      if (key === "GET /providers/rules")
        return reply(res, 200, { providers: { "Replay rules": ruleProvider } });
      if (key === "GET /rules") return reply(res, 200, { rules });
      if (key === "GET /dns/query")
        return reply(res, 200, {
          Status: 0,
          Answer: [{ name: "fixture.invalid.", type: 1, TTL: 60, data: "198.51.100.9" }],
        });
      if (key === "GET /storage/zashboard") return reply(res, 200, {});
      const segments = path.split("/").filter(Boolean);
      if (req.method === "GET" && segments[0] === "proxies" && segments[2] === "delay")
        return reply(res, ...(probes.get(segments[1]) ?? [200, { delay: 27 }]));
      if (req.method === "GET" && segments[0] === "group" && segments[2] === "delay")
        return reply(res, 200, { "Replay A": 27, "Replay B": 35 });
      if (req.method === "GET" && segments[0] === "proxies" && proxies[segments[1]])
        return reply(res, 200, proxies[segments[1]]);
      if (req.method === "GET" && segments[0] === "providers" && segments.at(-1) === "healthcheck")
        return reply(
          res,
          segments.length === 5 ? 200 : 204,
          segments.length === 5 ? { delay: 31 } : undefined,
        );
      if (req.method === "PUT" && segments[0] === "providers" && segments[2])
        return reply(res, 204);
      if (req.method === "PUT" && segments[0] === "proxies" && proxies[segments[1]]) {
        const { name } = await readBody(req),
          group = proxies[segments[1]];
        if (!group.all?.includes(name))
          return reply(res, 400, { message: "unknown replay member" });
        group.now = name;
        return reply(res, 204);
      }
      if (req.method === "DELETE" && segments[0] === "connections") {
        if (segments[1]) {
          const index = records.findIndex((row) => row.id === segments[1]);
          if (index >= 0) records.splice(index, 1);
        } else records.length = 0;
        return reply(res, 204);
      }
      if (key === "PATCH /configs") {
        const changes = await readBody(req);
        if (modeList) {
          const { mode } = changes;
          if (Object.keys(changes).length !== 1 || typeof mode !== "string")
            return reply(res, 422, { message: "only mode is writable" });
          const nativeMode = modeList.includes(mode)
            ? mode
            : modeList.find((name) => name.toLowerCase() === mode.toLowerCase());
          if (nativeMode !== undefined) config.mode = nativeMode;
        } else {
          Object.assign(config, changes);
        }
        return reply(res, 204);
      }
      if (key === "PATCH /rules/disable") {
        const payload = await readBody(req);
        for (const [index, value] of Object.entries(payload)) {
          if (rules[index]) rules[index].extra.disabled = value;
        }
        return reply(res, 204);
      }
      return reply(res, 404, { message: "not implemented in replay core" });
    } catch {
      if (!res.headersSent) reply(res, 400, { message: "invalid replay request" });
      else res.end();
    }
  });
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  function emit(topic, frame, targets = peers[topic]) {
    const json = JSON.stringify(frame);
    for (const socket of targets) {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount >= 12 * 1024 * 1024)
        continue;
      socket.send(json);
      stats[topic].sent++;
      if (topic === "connections") {
        for (const observe of connectionObservers) observe(frame.uploadTotal, performance.now());
      }
    }
  }
  server.on("upgrade", (req, socket, head) => {
    const parsed = new URL(req.url, "http://localhost"),
      topic = parsed.pathname.slice(1);
    if (!topics.includes(topic) || !authorized(req, parsed)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      peers[topic].add(ws);
      const metric = stats[topic];
      metric.opened++;
      metric.active++;
      metric.peak = Math.max(metric.peak, metric.active);
      ws.once("close", () => {
        peers[topic].delete(ws);
        metric.active--;
      });
      ws.on("error", () => {});
      if (topic !== "logs") emit(topic, samples(topic), [ws]);
    });
  });
  const tick = setInterval(() => {
    seconds++;
    for (const topic of ["connections", "traffic", "memory"]) {
      if (!peers[topic].size) continue;
      if (topic === "connections")
        for (const row of records) {
          row.download += 43;
          row.upload += 7;
        }
      emit(topic, samples(topic));
    }
  }, 1_000);
  const logTick = setInterval(() => {
    if (!peers.logs.size) return;
    for (let record = 0; record < 4; record++) {
      logIndex++;
      emit("logs", {
        type: logIndex % 10 === 0 ? "warning" : "info",
        payload: `REPLAYLOG-${String(logIndex).padStart(9, "0")} ${logIndex % 2 ? "route-A" : "route-B"}`,
      });
    }
  }, 25);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stats,
    requests,
    provider,
    proxies,
    probes,
    failures,
    observeConnectionSends(observer) {
      connectionObservers.add(observer);
      return () => connectionObservers.delete(observer);
    },
    get size() {
      return records.length;
    },
    get emittedLogs() {
      return logIndex;
    },
    replaceConnections(first, count, customize = (record) => record) {
      records = connectionRange(first, count).map(customize);
    },
    stopAutomaticLogs() {
      clearInterval(logTick);
    },
    sendLog(payload) {
      emit("logs", { type: "info", payload });
    },
    interruptStream(topic) {
      for (const peer of peers[topic]) peer.close(1012, "replay controller restarting");
    },
    async stop() {
      clearInterval(tick);
      clearInterval(logTick);
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1 << 20) throw new Error("oversize replay input");
  }
  return JSON.parse(raw || "{}");
}
