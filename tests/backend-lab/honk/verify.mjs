import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { address, container, labController, run } from "../client.mjs";

const { core } = await labController("honk");
function probe(path) {
  return run(
    "docker",
    [
      "exec",
      container("honk"),
      "wget",
      "-Y",
      "off",
      "-T",
      "6",
      "-qO-",
      `http://origin:8000/${path}`,
    ],
    { timeout: 9000 },
  ).then(({ stdout }) => JSON.parse(stdout));
}
async function outbound() {
  return (
    (await core("stats")).outbounds.find((item) => item.name === "Lab") ?? {
      activeConns: 0,
      totalConns: 0,
      upload: 0,
      download: 0,
    }
  );
}
async function newConnection(previous) {
  for (let attempt = 0; attempt < 25; attempt++) {
    const row = (await core("connections")).connections.find(
      (item) =>
        !previous.has(item.id) &&
        item.metadata.destinationIP === origin &&
        item.metadata.destinationPort === "8000" &&
        item.metadata.process === "wget",
    );
    if (row) return row;
    await sleep(60);
  }
  assert.fail("No connection appeared during the three-second request");
}
const [origin, egress, honk, panelAddress] = await Promise.all(
  ["origin", "egress", "honk", "panel"].map(address),
);
const secret = (await readFile(new URL("./.data/secret", import.meta.url), "utf8")).trim();
const authStatuses = [];
for (const token of ["", "invalid-test-token", secret]) {
  const response = await fetch("http://127.0.0.1:19403/version", {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  authStatuses.push(response.status);
  await response.arrayBuffer();
}
assert.deepEqual(authStatuses, [401, 401, 200]);
const { version } = await core("version");
const rules = (await core("rules")).rules;
assert.ok(rules.some((row) => row.proxy === "Lab"));
const proxies = (await core("proxies")).proxies;
assert.equal(proxies.Lab.now, "lab-socks");
const config = await core("config");
const originalMode = config.mode;
assert.equal(originalMode, "Rule", "Select Rule mode before running the lab test");
assert.deepEqual(config["mode-list"], ["Rule", "Global", "Direct"]);
assert.ok(!("tun" in config) && !("mixed-port" in config));
await core("patch", { body: { mode: "Direct", ipv6: true } }, 422);
assert.equal((await core("patch", { body: { mode: "rule" } })).config.mode, originalMode);
const prior = await outbound();
const existing = new Set((await core("connections")).connections.map((row) => row.id));
const held = probe("hold/honk-live");
const live = await newConnection(existing);
assert.deepEqual(live.chains, ["lab-socks", "Lab"]);
assert.ok((await outbound()).activeConns > 0);
assert.equal((await held).peer, egress);
const after = await outbound();
for (const counter of ["totalConns", "upload", "download"])
  assert.ok(after[counter] > prior[counter], counter);
const beforeClose = new Set((await core("connections")).connections.map((row) => row.id));
const interrupted = probe("hold/honk-close").then(
  () => false,
  () => true,
);
const closing = await newConnection(beforeClose);
await core("close", { name: closing.id });
assert.ok(await interrupted, "The closed request completed successfully");
assert.ok(!(await core("connections")).connections.some((row) => row.id === closing.id));
let direct;
const globalPeers = {};
try {
  assert.equal((await core("patch", { body: { mode: "direct" } })).config.mode, "Direct");
  assert.equal((await core("config")).mode, "Direct");
  direct = await probe("probe/honk-direct");
  assert.equal(direct.peer, honk);
  assert.equal((await core("patch", { body: { mode: "global" } })).config.mode, "Global");
  for (const [name, expected] of [
    ["lab-socks", egress],
    ["direct", honk],
  ]) {
    await core("select", { name: "GLOBAL", body: { name } });
    assert.equal((await core("group", { name: "GLOBAL" })).now, name);
    globalPeers[name] = (await probe(`probe/honk-global-${name}`)).peer;
    assert.equal(globalPeers[name], expected);
  }
} finally {
  try {
    await core("select", { name: "GLOBAL", body: { name: proxies.GLOBAL.now } });
  } finally {
    await core("patch", { body: { mode: originalMode } });
  }
}
assert.equal((await core("config")).mode, originalMode);
assert.equal((await probe("probe/honk-restored")).peer, egress);
const query = { url: `http://${panelAddress}:9280/`, timeout: "3000" };
const single = await core("delay", { name: "lab-socks", query });
const group = await core("groupDelay", { name: "Lab", query });
assert.ok(Number.isInteger(single.delay) && single.delay >= 0);
assert.ok(Number.isInteger(group["lab-socks"]) && group["lab-socks"] >= 0);
for (const name of ["direct", "Lab"]) {
  const { delay } = await core("delay", { name, query });
  assert.ok(Number.isInteger(delay) && delay >= 0);
}
await core("delay", { name: "GLOBAL", query }, 404);
await core("delay", { name: "block", query }, 503);
console.log(
  JSON.stringify(
    {
      observedAt: new Date().toISOString(),
      version,
      authentication: authStatuses,
      rule: live.rule,
      chains: live.chains,
      origin,
      rulePeer: egress,
      directPeer: direct.peer,
      globalPeers,
      modes: config["mode-list"],
      modeRestored: originalMode,
      targetedCloseInterruptedRequest: true,
      outboundIncrease: Object.fromEntries(
        ["totalConns", "upload", "download"].map((key) => [key, after[key] - prior[key]]),
      ),
      delayMilliseconds: { single: single.delay, group: group["lab-socks"] },
    },
    null,
    2,
  ),
);
