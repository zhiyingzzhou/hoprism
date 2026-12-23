import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { address, container, labController, run } from "../client.mjs";

const { backend, base, core } = await labController("mihomo");
const [direct, egress, origin] = await Promise.all(["mihomo", "egress", "origin"].map(address));
assert.equal((await core("config")).mode, "rule", "请先在实验面板切回规则模式");
const group = "Lab Route";
const saved = (await core("group", { name: group })).now;
async function select(name) {
  await core("select", { name: group, body: { name } });
  assert.equal((await core("group", { name: group })).now, name);
}
const logs = new WebSocket(
  `${base.replace("http:", "ws:")}/stream/logs?sourceVersion=${backend.sourceVersion}`,
);
const messages = [];
logs.on("message", (raw) => messages.push(JSON.parse(raw).payload));
try {
  await once(logs, "open", { signal: AbortSignal.timeout(8000) });
  const expected = [
    ["DIRECT", direct],
    ["Lab Egress", egress],
  ];
  for (const [name, peer] of expected) {
    await select(name);
    const marker = `mihomo-${name.replaceAll(" ", "-")}-${Date.now()}`;
    const { stdout } = await run("curl", [
      "--noproxy",
      "",
      "-fsS",
      "--max-time",
      "6",
      "--proxy",
      "http://127.0.0.1:19901",
      `http://origin:8000/probe/${marker}`,
    ]);
    assert.deepEqual(JSON.parse(stdout), { marker, peer });
    console.log(`${name} → ${peer}`);
  }
  const rule = (await core("rules")).rules.find((rule) => rule.payload === "origin");
  assert.equal(rule.proxy, group);
  assert.ok(
    (await core("providers")).providers["Lab Nodes"].proxies.some(
      (proxy) => proxy.name === "Lab Egress",
    ),
  );
  const { delay: latency } = await core("providerDelay", {
    name: "Lab Nodes",
    member: "Lab Egress",
    query: { url: "http://origin:8000/probe/latency", timeout: "3500" },
  });
  assert.ok(Number.isFinite(latency) && latency > 0);

  const client = spawn(
    "docker",
    [
      "exec",
      container("origin"),
      "python",
      "-c",
      `
import http.client
connection = http.client.HTTPConnection("mihomo", 7890, timeout=6)
connection.connect()
print(connection.sock.getsockname()[1], flush=True)
connection.request("GET", "http://origin:8000/hold/mihomo-close", headers={"Host": "origin:8000"})
try:
    response = connection.getresponse()
    response.read()
except http.client.RemoteDisconnected:
    print("client EOF", flush=True)
else:
    if response.status != 502:
        raise SystemExit(f"expected interruption, got HTTP {response.status}")
    print("client HTTP 502", flush=True)
`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const exit = once(client, "exit");
  const lines = createInterface({ input: client.stdout });
  const [port] = await once(lines, "line", { signal: AbortSignal.timeout(6000) });
  let connection;
  for (let attempt = 0; attempt < 35 && !connection; attempt++) {
    const { connections } = await core("connections");
    connection = connections?.find(
      (item) =>
        item.metadata.sourceIP === origin &&
        item.metadata.sourcePort === port &&
        item.metadata.host === "origin",
    );
    if (!connection) await delay(40);
  }
  assert.ok(connection, "实验客户端的活动连接未出现");
  assert.deepEqual(connection.chains, ["Lab Egress", group]);
  assert.equal(connection.rule, "Domain");
  assert.equal(connection.rulePayload, "origin");
  await core("close", { name: connection.id });
  assert.equal((await exit)[0], 0, "目标连接没有中断");
  assert.ok(!(await core("connections")).connections?.some((item) => item.id === connection.id));
  assert.ok(
    messages.some((message) => message?.includes("origin:8000") && message.includes(group)),
    "未收到该规则命中的实时日志",
  );
  console.log(
    `命中 ${connection.rule}(${connection.rulePayload}) → ${group} → Lab Egress；单条连接已断开；收到匹配日志；提供者测速 ${latency} ms`,
  );
} finally {
  logs.terminate();
  await select(saved);
}
