import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { address, container, inspect, labController, run } from "../client.mjs";

const { core } = await labController("dae");
const daemon = container("dae");

async function eventually(read, predicate, label, timeout = 5_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (predicate(value)) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${label}`);
}

function request(path) {
  return run(
    "docker",
    [
      "exec",
      daemon,
      "nsenter",
      "--net=/run/lab-netns",
      "wget",
      "-T",
      "6",
      "-qO-",
      `http://origin:8000/${path}`,
    ],
    { timeout: 10_000 },
  );
}

async function probe(marker, expectedIP) {
  const { stdout } = await request(`probe/${marker}`);
  assert.deepEqual(JSON.parse(stdout), { marker, peer: expectedIP });
}

const [originIP, egressIP, daeIP] = await Promise.all(["origin", "egress", "dae"].map(address));
assert.equal(new Set([originIP, egressIP, daeIP]).size, 3);

const { engine } = await core("version");
assert.deepEqual(engine, { name: "dae", version: "v2.1.3" });
const unauthorized = await fetch("http://127.0.0.1:19402/api/v1/version");
assert.equal(unauthorized.status, 401);
const { resources } = await core("capabilities");
assert.equal(resources.config.writable, true);
assert.equal(resources.config.create, false);
assert.equal(resources.geodata.can_update, false);
assert.equal(resources.providers.can_manage, false);
await core("runtimeSettings", {}, 409);
await core("updateGeo", {}, 409);
const secret = (await readFile(new URL(".data/secret", import.meta.url), "utf8")).trim();
const native = await fetch("http://127.0.0.1:19402/api/v1/runtime", {
  headers: { Authorization: `Bearer ${secret}` },
});
assert.equal(native.status, 200);
const runtime = await core("runtime");
assert.equal(runtime.instance_id, (await native.json()).instance_id);
assert.equal(runtime.lifecycle.state, "running");
const datapath = await core("datapath");
assert.equal(datapath.ebpf.backend, "real");
assert.equal(datapath.ebpf.programs, "loaded");
assert.equal(datapath.ebpf.hooks, "attached");
assert.equal(datapath.ebpf.health, "healthy");
console.log(`PASS ${engine.version} · bearer token · real eBPF hooks · advertised capabilities`);

const dns = await core("dns", { body: { domain: "origin", type: ["A"], cache_mode: "bypass" } });
assert(dns.results[0].answers.some((answer) => answer.data === originIP));
const cachedQuery = { body: { domain: "origin", type: ["A"], cache_mode: "normal" } };
await core("dns", cachedQuery);
const {
  results: [cached],
} = await core("dns", cachedQuery);
assert.equal(cached.cached, true);
assert((await core("dnsCache")).entries.some((entry) => entry.entry_id === cached.cache_entry_id));
await core("deleteDNS", { name: cached.cache_entry_id });
assert(!(await core("dnsCache")).entries.some((entry) => entry.entry_id === cached.cache_entry_id));
const trace = await core("trace", {
  body: {
    input: { network: "tcp", domain: "origin", dst_ip: originIP, dst_port: 8000 },
    resolve: "none",
  },
});
assert.equal(trace.evaluations[0].outbound, "lab");
assert((await core("rules")).rules.some((rule) => rule.outbound === "lab"));
assert((await core("dnsRules")).request.some((rule) => rule.upstream === "docker"));
assert((await core("providers")).providers.some((provider) => provider.kind === "inline"));
assert((await core("memory")).process);
assert(Array.isArray((await core("trafficHistory")).samples));
assert(Array.isArray((await core("memoryHistory")).samples));
console.log(
  "PASS Docker DNS · native route trace · rules · inline provider · memory and traffic history",
);

const { id: groupID } = (await core("groups")).find((group) => group.name === "lab");
const group = () => core("group", { name: groupID });
const detail = await group();
const selection = (member, network) =>
  core("select", { name: groupID, body: { member_id: member, network } });
const original = detail.runtime.selection;
const nodes = (await core("nodes")).nodes;
const selectedNode = (name) => nodes.find((node) => node.name === name).id;
try {
  for (const [name, marker] of [
    ["lab-http", "dae-http"],
    ["lab-socks", "dae-socks"],
  ]) {
    const member = selectedNode(name);
    const result = await core("probe", {
      body: {
        target: { type: "node", node_id: member },
        kind: "tcp_connect",
        transport: ["tcp"],
        ip_version: "ipv4",
        warmth: "cold",
      },
    });
    assert.equal(result.result.results[0].state, "healthy");
    await selection(member, "both");
    const chosen = (await group()).runtime.selection;
    assert.equal(chosen.tcp.member_id, member);
    assert.equal(chosen.udp.member_id, member);
    const previous = new Set((await core("flows")).flows.map((flow) => flow.id));
    await probe(marker, egressIP);
    const { flows } = await core("flows");
    assert(
      flows.some(
        (flow) =>
          !previous.has(flow.id) &&
          flow.input.dst === `${originIP}:8000` &&
          flow.chain?.includes(member),
      ),
    );
    console.log(
      `PASS ${name} · TCP probe · group selection · ${marker} from ${egressIP} · recorded node`,
    );
  }

  const before = new Set((await core("connections")).tcp.map((connection) => connection.id));
  const held = request("hold/dae-targeted-close").then(
    ({ stdout }) => stdout,
    () => "",
  );
  const connections = await eventually(
    () => core("connections"),
    (result) =>
      result.tcp.some(
        (connection) => !before.has(connection.id) && connection.dst === `${originIP}:8000`,
      ),
    "held TCP connection",
    2_500,
  );
  const connection = connections.tcp.find(
    (item) => !before.has(item.id) && item.dst === `${originIP}:8000`,
  );
  await core("close", { name: connection.id });
  assert.equal(await held, "", "The interrupted request received origin's payload");
  assert(!(await core("connections")).tcp.some((item) => item.id === connection.id));
  console.log("PASS observed a held proxied TCP connection and interrupted that request by ID");

  const sources = (await core("config")).sources;
  assert(sources.every((file) => file.path !== "api.dae"));
  assert.equal(sources.find((file) => file.path === "config.dae").writable, false);
  const routing = sources.find((file) => file.path === "config.d/routing.dae");
  const readSource = () => core("source", { name: routing.id });
  const saveSource = (text, revision, http = 200) =>
    core(
      "saveSource",
      {
        name: routing.id,
        revision,
        body: { content: text },
      },
      http,
    );
  const baseline = await readSource();
  const candidate = `${baseline.content}\n# hoprism-lab verify ${Date.now()}\n`;
  const validation = await core("validate", {
    body: { mode: "syntax", sources: [{ id: routing.id, path: routing.path, content: candidate }] },
  });
  assert.equal(validation.valid, true);
  try {
    await saveSource(candidate, baseline.content_sha256);
    const after = await readSource();
    assert.equal(after.content, candidate);
    assert.notEqual(after.content_sha256, baseline.content_sha256);
    await saveSource(baseline.content, baseline.content_sha256, 412);
    assert.equal((await readSource()).content, candidate);
  } finally {
    const current = await readSource();
    if (current.content === candidate) await saveSource(baseline.content, current.content_sha256);
  }
  assert.equal((await readSource()).content_sha256, baseline.content_sha256);
  console.log(
    `PASS ${sources.length} visible files · syntax validation · write · stale revision rejected · source fully restored`,
  );

  try {
    assert.equal((await core("suspend")).status, "succeeded");
    assert.equal((await core("runtime")).lifecycle.state, "suspended");
    await probe("dae-suspended", daeIP);
  } finally {
    if ((await core("runtime")).lifecycle.state === "suspended") {
      assert.equal((await core("resume")).status, "succeeded");
    }
  }
  assert.equal((await core("runtime")).lifecycle.state, "running");
  await probe("dae-resumed", egressIP);
  assert.equal((await core("reload")).status, "succeeded");
  await probe("dae-reloaded", egressIP);
  console.log(`PASS suspend → direct ${daeIP} · resume/reload → egress ${egressIP}`);

  if (process.argv.includes("--restart")) {
    const identity = await inspect(daemon, "{{.Id}}");
    await run("docker", ["restart", daemon], { timeout: 60_000 });
    await eventually(
      () => inspect(daemon, "{{.State.Health.Status}}"),
      (state) => state === "healthy",
      "healthy dae container",
      60_000,
    );
    assert.equal(await inspect(daemon, "{{.Id}}"), identity);
    assert.equal((await readSource()).content_sha256, baseline.content_sha256);
    assert.equal((await core("datapath")).ebpf.hooks, "attached");
    await probe("dae-restarted", egressIP);
    console.log(
      "PASS restart · same container · persisted config · reattached hooks · actual egress",
    );
  }
} finally {
  const current = (await group()).runtime.selection;
  for (const protocol of ["tcp", "udp"]) {
    if (current[protocol].member_id !== original[protocol].member_id) {
      await selection(original[protocol].member_id, protocol);
    }
  }
}
