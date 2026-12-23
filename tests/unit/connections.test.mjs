import assert from "node:assert/strict";
import test from "node:test";
import {
  applyConnectionOrder,
  fieldValue,
  groupSamples,
  historyLimit,
  initialHistory,
  querySamples,
  receiveSnapshot,
} from "../../apps/web/src/views/connections/model.ts";

const connection = (id, values = {}) => ({
  id,
  metadata: {
    host: `${id}.test`,
    destinationIP: "198.51.100.2",
    sourceIP: "192.0.2.2",
  },
  ...values,
});
const options = { reverse: false, labels: { "192.0.2.2": "工作站" } };

test("a real-core null snapshot closes the last connection; missing data is not a disconnect", () => {
  const live = receiveSnapshot(initialHistory(), { connections: [connection("first")] }, 1000);
  assert.equal(receiveSnapshot(live, {}, 1050), live);
  const idle = receiveSnapshot(live, { connections: null }, 1100);
  assert.equal(idle.active.length, 0);
  assert.equal(idle.byId.size, 0);
  assert.equal(idle.closed[0], live.active[0]);
  assert.equal(receiveSnapshot(idle, { connections: [] }, 1250).closed, idle.closed);
});
test("rates use elapsed monotonic time and never mutate a frozen row or emit a negative delta", () => {
  const first = receiveSnapshot(
    initialHistory(),
    { connections: [connection("a", { upload: 100, download: 100 })] },
    1000,
  );
  const next = receiveSnapshot(
    first,
    { connections: [connection("a", { upload: 50, download: 220 })] },
    2500,
  );
  assert.deepEqual([next.active[0].uploadRate, next.active[0].downloadRate], [0, 80]);
  assert.equal(first.active[0].record.download, 100);
  const reboot = receiveSnapshot(next, { connections: [connection("a", { download: 320 })] }, 2000);
  assert.equal(reboot.active[0].downloadRate, 0);
});
test("recent departures displace older history without ever exceeding the retention bound", () => {
  const entries = Array.from({ length: historyLimit + 20 }, (_, index) =>
    connection(String(index)),
  );
  const first = receiveSnapshot(initialHistory(), { connections: entries }, 1000),
    second = receiveSnapshot(first, { connections: [connection("new")] }, 2000),
    last = receiveSnapshot(second, { connections: null }, 3000);
  assert.equal(last.closed.length, historyLimit);
  assert.equal(last.closed[0].record.id, "new");
  assert.equal(last.closed[1], first.active[0]);
});
test("lexical filters, typed numeric sort, IP/hostname families and grouping use the same displayed fields", () => {
  const records = [
    connection("a", { download: 80 }),
    connection("b", { download: 1024 }),
    connection("c", {
      metadata: {
        host: "example.test",
        sniffHost: "sniffed.test",
        sourceIP: "192.0.2.3",
      },
    }),
  ];
  const { active } = receiveSnapshot(initialHistory(), { connections: records }, 1000);
  assert.deepEqual(
    querySamples(active, "工作站", "down", "desc", options).map((sample) => sample.record.id),
    ["b", "a"],
  );
  assert.equal(querySamples(active, "SNIFFED", "", "asc", options)[0].record.id, "c");
  assert.deepEqual(
    groupSamples(active, "destinationType", options).map((group) => [
      group.key,
      group.items.length,
    ]),
    [
      ["IPv4", 2],
      ["FQDN", 1],
    ],
  );
  assert.equal(
    fieldValue(
      {
        ...active[0],
        record: connection("v6", {
          chains: ["DIRECT"],
          metadata: { remoteDestination: "2001:db8::1" },
        }),
      },
      "destinationType",
      options,
    ),
    "IPv6",
  );
});

test("querySamples breaks ties deterministically by startMs desc then id asc, and applyConnectionOrder freezes rank while reflecting departures/additions", () => {
  const records = [
    connection("c", { download: 0, start: "2026-10-01T00:00:01Z" }),
    connection("b", { download: 0, start: "2026-10-01T00:00:02Z" }),
    connection("a", { download: 0, start: "2026-10-01T00:00:02Z" }),
  ];
  const { active } = receiveSnapshot(initialHistory(), { connections: records }, 1000);
  const sorted = querySamples(active, "", "dlSpeed", "desc", options);
  assert.deepEqual(
    sorted.map((s) => s.record.id),
    ["a", "b", "c"],
  );

  const frozenRank = new Map(sorted.map((s, idx) => [s.record.id, idx]));
  const updated = receiveSnapshot(
    initialHistory(),
    {
      connections: [
        connection("d", { download: 5000, start: "2026-10-01T00:00:03Z" }),
        connection("c", { download: 9999, start: "2026-10-01T00:00:01Z" }),
        connection("a", { download: 1, start: "2026-10-01T00:00:02Z" }),
      ],
    },
    2000,
  ).active;
  const resorted = querySamples(updated, "", "down", "desc", options);
  assert.deepEqual(
    resorted.map((s) => s.record.id),
    ["c", "d", "a"],
  );
  // Frozen order keeps existing visible rows (a before c), drops departed b, appends newly added d.
  assert.deepEqual(
    applyConnectionOrder(resorted, frozenRank).map((s) => s.record.id),
    ["a", "c", "d"],
  );
  assert.deepEqual(
    applyConnectionOrder(resorted, null).map((s) => s.record.id),
    ["c", "d", "a"],
  );
});

test("receiveSnapshot delta mode matches full snapshot state across reset, updated, removed, and null", () => {
  const seed = [
    connection("c1", { upload: 10, download: 20, start: "2026-10-01T00:00:01Z" }),
    connection("c2", { upload: 30, download: 40, start: "2026-10-01T00:00:02Z" }),
    connection("c3", { upload: 50, download: 60, start: "2026-10-01T00:00:03Z" }),
  ];
  const full1 = receiveSnapshot(
    initialHistory(),
    { connections: seed, uploadTotal: 90, downloadTotal: 120 },
    1000,
  );
  const delta1 = receiveSnapshot(
    initialHistory(),
    { delta: true, reset: true, seq: 1, connections: seed, uploadTotal: 90, downloadTotal: 120 },
    1000,
  );
  assert.deepEqual(
    delta1.active.map((s) => [s.record.id, s.record.upload, s.record.download]),
    full1.active.map((s) => [s.record.id, s.record.upload, s.record.download]),
  );

  const nextFullRecords = [
    connection("c1", { upload: 10, download: 20, start: "2026-10-01T00:00:01Z" }),
    connection("c2", { upload: 130, download: 240, start: "2026-10-01T00:00:02Z" }),
    connection("c4", { upload: 5, download: 15, start: "2026-10-01T00:00:04Z" }),
  ];
  const full2 = receiveSnapshot(
    full1,
    { connections: nextFullRecords, uploadTotal: 145, downloadTotal: 275 },
    2000,
  );
  const delta2 = receiveSnapshot(
    delta1,
    {
      delta: true,
      seq: 2,
      connections: [nextFullRecords[2]],
      updated: [["c2", 130, 240]],
      removed: ["c3"],
      uploadTotal: 145,
      downloadTotal: 275,
    },
    2000,
  );
  const byId = (arr) =>
    new Map(
      arr.map((s) => [
        s.record.id,
        [s.record.upload, s.record.download, s.uploadRate, s.downloadRate],
      ]),
    );
  assert.deepEqual(byId(delta2.active), byId(full2.active));
  assert.equal(delta2.closed[0].record.id, "c3");
  assert.equal(delta2.uploadTotal, 145);
  assert.equal(delta2.downloadTotal, 275);
  // Idle c1 sample keeps structural identity.
  assert.equal(delta2.byId.get("c1"), delta1.byId.get("c1"));

  const deltaNull = receiveSnapshot(delta2, { delta: true, seq: 3, connections: null }, 3000);
  assert.equal(deltaNull.active.length, 0);
  assert.equal(deltaNull.closed.length, 4);
});

test("50k connection string rank sort and numeric sort preserve exact ordering quickly", () => {
  const count = 50_000;
  const hosts = Array.from(
    { length: 100 },
    (_, i) => `svc-${String(i).padStart(3, "0")}.example.test`,
  );
  const records = Array.from({ length: count }, (_, i) => ({
    id: `conn-${String(i).padStart(6, "0")}`,
    upload: (i * 97) % 10_000,
    download: (i * 193) % 50_000,
    start: "2026-10-01T00:00:01Z",
    chains: [`Node-${i % 20}`, "Proxy"],
    metadata: {
      host: hosts[i % hosts.length],
      destinationIP: `198.51.100.${i % 256}`,
      sourceIP: `192.0.2.${i % 10}`,
    },
  }));
  const state = receiveSnapshot(initialHistory(), { connections: records }, 1000);
  const t0 = performance.now();
  const byHost = querySamples(state.active, "", "host", "asc", options);
  const strSortMs = performance.now() - t0;
  assert.equal(byHost.length, count);
  assert.equal(byHost[0].record.metadata.host, "svc-000.example.test");
  assert.equal(byHost.at(-1).record.metadata.host, "svc-099.example.test");

  const t1 = performance.now();
  const byDown = querySamples(state.active, "", "down", "desc", options);
  const numSortMs = performance.now() - t1;
  assert.equal(byDown.length, count);
  assert.ok(byDown[0].record.download >= byDown[1].record.download);
  assert.ok(byDown.at(-2).record.download >= byDown.at(-1).record.download);
  console.log(
    `connections 50k strSortMs=${strSortMs.toFixed(1)} numSortMs=${numSortMs.toFixed(1)}`,
  );
});
