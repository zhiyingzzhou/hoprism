import assert from "node:assert/strict";
import test from "node:test";
import { translate } from "../../apps/web/src/i18n/messages.ts";
import { validCoreResponse } from "../../apps/web/src/lib/core-response.ts";
import { LogCursor } from "../../apps/web/src/lib/log-cursor.ts";
import { dispatchStream } from "../../apps/web/src/lib/stream-network.ts";
import trafficValue from "../../apps/web/src/lib/traffic-value.ts";

test("traffic format handles missing data, invalid deltas and fractional rates", () => {
  for (const value of [undefined, NaN, Infinity, -1])
    assert.deepEqual(trafficValue(value), ["—", ""]);
  assert.deepEqual(trafficValue(1e-10), ["<0.001", "B"]);
  assert.deepEqual(trafficValue(0), ["0.00", "B"]);
  assert.deepEqual(trafficValue(1024), ["1.00", "KB"]);
});

test("core responses distinguish native lists, empty commands, and malformed data", () => {
  for (const [op, payload] of [
    ["proxies", { proxies: { a: null } }],
    ["providers", { providers: [] }],
    ["delay", { delay: "42" }],
    ["rules", { rules: [null] }],
    ["config", undefined],
    ["connections", {}],
    ["closeBatch", undefined],
    ["closeBatch", { closed: 1 }],
    ["closeBatch", { closed: 1, missing: -1, failed: 0 }],
    ["groupDelay", { a: Infinity }],
    ["dns", { Answer: [1] }],
  ]) {
    assert.equal(validCoreResponse("mihomo", op, payload), false, op);
  }
  assert.equal(validCoreResponse("mihomo", "close", undefined), true);
  assert.equal(
    validCoreResponse("mihomo", "closeBatch", { closed: 1, missing: 2, failed: 0 }),
    true,
  );
  assert.equal(validCoreResponse("mihomo", "connections", { connections: null }), true);
  assert.equal(validCoreResponse("mihomo", "proxies", { proxies: { a: { name: "a" } } }), true);
  assert.equal(validCoreResponse("dae", "flows", []), true);
  assert.equal(validCoreResponse("dae", "flows", "invalid"), false);
});

test("log replay resumes at the last entry and accepts a restarted ring", () => {
  const cursor = new LogCursor();
  const url = () => new URL(cursor.replayUrl(new URL("ws://localhost/logs")));
  const entry = { ringId: "first", seq: 7 };
  assert.equal(cursor.next(entry), 7);
  assert.equal(url().searchParams.get("since"), "7");
  assert.equal(url().searchParams.get("ringId"), "first");
  assert.equal(cursor.next(entry), undefined);
  assert.equal(cursor.next({ event: "hoprism.disconnected" }), 0);
  assert.equal(cursor.next({ ringId: "second", seq: 1 }), 1);
  assert.equal(url().searchParams.get("since"), "1");
});

test("log replay preserves explicit replay=false before any numbered entry arrives", () => {
  const cursor = new LogCursor();
  const initial = new URL(cursor.replayUrl(new URL("ws://localhost/logs?replay=false")));
  assert.equal(initial.searchParams.get("replay"), "false");
  assert.equal(initial.searchParams.has("limit"), false);
});

test("a failing stream subscriber cannot block the next subscriber", (t) => {
  const report = t.mock.method(console, "error", () => {});
  const delivered = [];
  dispatchStream(new Set([1, 2, 3]), (listener) => {
    if (listener === 2) throw Error("subscriber failed");
    delivered.push(listener);
  });
  assert.deepEqual(delivered, [1, 3]);
  assert.equal(report.mock.callCount(), 1);
});

test("each interpolated count selects its own noun form", () => {
  const key = "home.clash.proxiesSummary";
  assert.equal(translate("en-US", key, { groups: 1, nodes: 0 }), "1 group · 0 proxies");
  assert.equal(translate("en-US", key, { groups: 2, nodes: 1 }), "2 groups · 1 proxy");
  assert.equal(translate("zh-CN", "chain.nodeCount", { count: 1 }), "1 个节点");
});
