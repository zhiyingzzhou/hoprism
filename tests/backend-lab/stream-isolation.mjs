import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import { address, container, labController, labInventory, panelFor } from "./client.mjs";
import { controllers } from "./controllers.mjs";

const { values } = parseArgs({
  options: { "lab-port": { type: "string" } },
});
const labPort = values["lab-port"];
const panel = panelFor({ labPort });
const reportDirectory = labPort === undefined ? "backend-lab" : `backend-lab-${labPort}`;
const filename = "stream-isolation.json";
const group = "Lab Route";
const clash = ["mihomo", "smart", "refind"];
const kinds = [...clash, "honk", "dae"];
const runMarker = `stream-${randomUUID()}`;
const firstPort = randomInt(22_000, 30_000 - kinds.length);
const nameByIP = new Map(
  await Promise.all(
    ["origin", "egress", ...kinds].map(async (kind) => [await address(kind), kind]),
  ),
);
const ipByName = Object.fromEntries(Array.from(nameByIP, ([ip, kind]) => [kind, ip]));
const inventory = await labInventory({ labPort });
const trials = await Promise.all(
  kinds.map(async (kind, index) => {
    const client = clash.includes(kind) ? "origin" : kind;
    const port = firstPort + index;
    const controller = await labController(kind, { labPort, inventory });
    const [reported, shared] = await Promise.all([
      controller.core("version"),
      clash.includes(kind) ? controller.core("group", { name: group }) : null,
    ]);
    if (shared) assert.equal(shared.name, group);
    const version = reported.engine?.version ?? reported.version;
    if (labPort !== undefined) assert.equal(version, controllers[kind].version, `${kind} version`);
    return {
      kind,
      client,
      port,
      source: `${ipByName[client]}:${port}`,
      marker: `${runMarker}-${kind}`,
      version,
      sharedGroup: shared?.name,
      ...controller,
    };
  }),
);

async function waitFor(check, label) {
  const until = Date.now() + 6_000;
  do {
    const result = await check();
    if (result) return result;
    await delay(100);
  } while (Date.now() < until);
  assert.fail(`Timed out waiting for ${label}`);
}

function subscribe(trial, topic) {
  const url = new URL(`${trial.base}/stream/${topic}`);
  url.protocol = "ws:";
  url.searchParams.set("sourceVersion", trial.backend.sourceVersion);
  const socket = new WebSocket(url);
  const stream = { kind: trial.kind, topic, socket, frames: [] };
  socket.on("message", (data) => {
    try {
      stream.frames.push(JSON.parse(data.toString()));
    } catch (error) {
      stream.error = error;
    }
  });
  socket.on("error", (error) => {
    stream.error = error;
  });
  socket.on("close", (code) => {
    stream.closeCode = code;
  });
  return stream;
}

async function sendProbe({ kind, client, port, marker }) {
  const explicitProxy = client === "origin";
  const server = explicitProxy ? [kind, "7890"] : ["origin", "8000"];
  const namespace = kind === "dae" ? ["nsenter", "--net=/run/lab-netns"] : [];
  const child = spawn(
    "docker",
    [
      "exec",
      "-i",
      container(client),
      ...namespace,
      "timeout",
      "7",
      "nc",
      "-w",
      "6",
      "-p",
      String(port),
      ...server,
    ],
    { stdio: ["pipe", "pipe", "ignore"], timeout: 9_000 },
  );
  const done = once(child, "close");
  const path = `${explicitProxy ? "http://origin:8000" : ""}/hold/${marker}`;
  let response = "";
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8").on("data", (text) => {
    response += text;
    if (/\r\n\r\n\{[^}]*\}/u.test(response) && !child.stdin.writableEnded) child.stdin.end();
  });
  child.stdin.write(`GET ${path} HTTP/1.1\r\nHost: origin:8000\r\nConnection: close\r\n\r\n`);
  await done;
  const [headers, body] = response.split("\r\n\r\n");
  assert.match(headers, /^HTTP\/1\.[01] 200 /u, `${kind} did not reach the fixture`);
  const reply = JSON.parse(body);
  assert.equal(reply.marker, marker);
  const peer = nameByIP.get(reply.peer);
  assert.ok(peer === kind || peer === "egress", `${kind} returned an unexpected fixture peer`);
  return { status: 200, marker: reply.marker, peer };
}

function fromProbe(row, probe) {
  if (!row.metadata) return row.src === probe.source && row.dst === `${ipByName.origin}:8000`;
  const meta = row.metadata;
  return (
    `${meta.sourceIP}:${meta.sourcePort}` === probe.source &&
    Number(meta.destinationPort) === 8000 &&
    (meta.host === "origin" || meta.destinationIP === ipByName.origin)
  );
}

const hash = (id) => id && createHash("sha256").update(id).digest("hex").slice(0, 16);
const streams = trials.flatMap((trial) =>
  (trial.kind === "dae" ? ["logs", "events"] : ["logs", "connections"]).map((topic) =>
    subscribe(trial, topic),
  ),
);
const stream = (kind, topic) => streams.find((item) => item.kind === kind && item.topic === topic);
const dae = trials.find((trial) => trial.kind === "dae");
const daePath = new URL(`${dae.base}/stream/connections`);
daePath.searchParams.set("sourceVersion", dae.backend.sourceVersion);

try {
  const [daeConnectionsStatus] = await Promise.all([
    fetch(daePath, { redirect: "error", signal: AbortSignal.timeout(6_000) }).then(
      async (response) => {
        await response.arrayBuffer();
        return response.status;
      },
    ),
    ...streams.map(({ socket }) => once(socket, "open", { signal: AbortSignal.timeout(8_000) })),
  ]);
  await waitFor(
    () =>
      streams.every(({ kind, topic, frames }) =>
        topic === "connections"
          ? frames.length
          : kind !== "dae" || frames.some((frame) => frame.event === "stream.ready"),
      ),
    "connection snapshots and dae readiness",
  );

  const startedAt = Date.now();
  const nativeSnapshots = [];
  async function sampleDae() {
    do {
      nativeSnapshots.push(await dae.core("connections"));
      await delay(125);
    } while (Date.now() - startedAt < 5_000);
  }
  const [replies] = await Promise.all([Promise.all(trials.map(sendProbe)), sampleDae()]);

  const rowsByKind = Object.fromEntries(
    kinds.map((kind) => [
      kind,
      kind === "dae"
        ? nativeSnapshots.flatMap((snapshot) => snapshot.tcp)
        : stream(kind, "connections").frames.flatMap((frame) => frame.connections ?? []),
    ]),
  );
  const matched = Object.fromEntries(
    trials.map((trial) => {
      const rows = rowsByKind[trial.kind].filter((row) => row.id && fromProbe(row, trial));
      return [trial.kind, new Map(rows.map((row) => [row.id, row]))];
    }),
  );
  const observedFlow = await waitFor(async () => {
    const result = await dae.core("flows");
    const flow = result.flows.find(
      (item) =>
        item.state === "closed" &&
        matched.dae.has(item.connection_id) &&
        item.input?.src === dae.source &&
        item.input?.dst === `${ipByName.origin}:8000`,
    );
    if (flow) return { flow, instance: result.instance_id };
  }, "dae completed flow");
  function logMatches(kind, topic) {
    const frames = stream(kind, topic).frames.map((frame) => JSON.stringify(frame));
    return Object.fromEntries(
      trials.map((trial) => [
        trial.kind,
        frames.filter(
          (frame) =>
            frame.includes(trial.source) ||
            frame.includes(trial.marker) ||
            [...matched[trial.kind].keys()].some((id) => id && frame.includes(id)),
        ).length,
      ]),
    );
  }

  const results = trials.map((trial, index) => {
    const { kind } = trial;
    const connection = matched[kind].values().next().value;
    const rows = rowsByKind[kind];
    return {
      backend: kind,
      version: trial.version,
      sharedGroup: trial.sharedGroup,
      bindingId: trial.backend.id,
      name: trial.backend.name,
      controller: trial.controllerURL,
      sourceVersionHash: hash(trial.backend.sourceVersion),
      probe: {
        client: trial.client,
        sourcePort: trial.port,
        source: trial.source,
        destination: "origin:8000",
        reply: replies[index],
      },
      connections: {
        transport:
          kind === "dae" ? "core/connections (TCP polling)" : "stream/connections (WebSocket)",
        snapshots:
          kind === "dae" ? nativeSnapshots.length : stream(kind, "connections").frames.length,
        idHashes: [...matched[kind].keys()].map(hash),
        route: connection?.chains ?? connection?.outbound,
        sourceTuplesFrom: trials
          .filter((probe) => rows.some((row) => fromProbe(row, probe)))
          .map((probe) => probe.kind),
        connectionIdsFrom: kinds.filter((peer) => rows.some((row) => matched[peer].has(row.id))),
      },
      logs: {
        frames: stream(kind, "logs").frames.length,
        matchingFramesByProbe: logMatches(kind, "logs"),
      },
    };
  });
  const daeInstance = nativeSnapshots[0].instance_id;
  const daeSignals = {
    compatibilityConnectionsStatus: daeConnectionsStatus,
    logAndEventReadyMatchConnectionInstance: ["logs", "events"].every((topic) =>
      stream("dae", topic).frames.some(
        (frame) =>
          frame.event === "stream.ready" && daeInstance && frame.data.instance_id === daeInstance,
      ),
    ),
    events: {
      frames: stream("dae", "events").frames.length,
      matchingFramesByProbe: logMatches("dae", "events"),
    },
    flow: {
      idHash: hash(observedFlow.flow.id),
      connectionIdHash: hash(observedFlow.flow.connection_id),
      instanceIdHash: hash(observedFlow.instance),
      instanceMatches: Boolean(daeInstance) && observedFlow.instance === daeInstance,
      state: observedFlow.flow.state,
      outbound: observedFlow.flow.outbound,
    },
  };
  const streamFailures = streams
    .filter((item) => item.error || item.closeCode !== undefined)
    .map(({ kind, topic, closeCode, error }) => ({
      kind,
      topic,
      closeCode,
      error: error?.code ?? error?.name,
    }));
  const foreignProbeMatches = results.flatMap(({ backend, connections, logs }) =>
    kinds
      .filter(
        (probe) =>
          probe !== backend &&
          (connections.sourceTuplesFrom.includes(probe) ||
            connections.connectionIdsFrom.includes(probe) ||
            logs.matchingFramesByProbe[probe] > 0 ||
            (backend === "dae" && daeSignals.events.matchingFramesByProbe[probe] > 0)),
      )
      .map((probe) => ({ observedBy: backend, probe })),
  );
  const allStreamsVerified =
    streamFailures.length === 0 &&
    daeSignals.logAndEventReadyMatchConnectionInstance &&
    results.every(
      ({ backend, connections, logs }) =>
        backend === "dae" ||
        (connections.idHashes.length > 0 && logs.matchingFramesByProbe[backend] > 0),
    );
  const isolationPassed =
    allStreamsVerified &&
    foreignProbeMatches.length === 0 &&
    results.every(
      ({ backend, connections }) =>
        connections.idHashes.length === 1 &&
        connections.sourceTuplesFrom.join() === backend &&
        connections.connectionIdsFrom.join() === backend,
    ) &&
    daeSignals.compatibilityConnectionsStatus === 404 &&
    daeSignals.flow.instanceMatches;

  const reportPath = `.artifacts/${reportDirectory}/${filename}`;
  const file = new URL(`../../${reportPath}`, import.meta.url);
  await mkdir(new URL(".", file), { recursive: true });
  await writeFile(
    file,
    `${JSON.stringify(
      {
        panel,
        runMarker,
        startedAt: new Date(startedAt).toISOString(),
        observedAt: new Date().toISOString(),
        measurementMilliseconds: Date.now() - startedAt,
        isolationPassed,
        allStreamsVerified,
        crossBackendPairs: results.length * (kinds.length - 1),
        foreignProbeMatches,
        streamFailures,
        results,
        dae: daeSignals,
      },
      null,
      2,
    )}\n`,
  );
  assert.ok(
    allStreamsVerified,
    "Expected connection and log streams failed; see the JSON evidence",
  );
  assert.ok(isolationPassed, "Real backend stream isolation failed; see the JSON evidence");
  console.log(
    `PASS ${panel} · ${kinds.length} backends · ${streams.length} WebSockets · ${reportPath}`,
  );
} finally {
  for (const { socket } of streams) socket.close();
}
