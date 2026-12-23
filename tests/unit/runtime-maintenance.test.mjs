import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUpgradeQuery,
  detectCoreTrack,
  filterCoreLogs,
  formatCoreLogsForCopy,
  isTransientCoreDisconnect,
} from "../../apps/web/src/views/settings/core-upgrade-helpers.ts";

test("detectCoreTrack identifies release, alpha, smart, and unknown variants", () => {
  assert.deepEqual(detectCoreTrack("v1.19.33", "mihomo"), {
    track: "release",
    label: "Mihomo",
    badge: "正式版",
  });
  assert.deepEqual(detectCoreTrack("alpha-c0e43eb", "mihomo"), {
    track: "alpha",
    label: "Mihomo Alpha",
    badge: "预览版",
  });
  assert.deepEqual(detectCoreTrack("alpha-smart-91a2b3", "mihomo"), {
    track: "smart",
    label: "Mihomo Smart",
    badge: "Smart",
  });
  assert.deepEqual(detectCoreTrack("v1.19.0", "smart"), {
    track: "smart",
    label: "Mihomo Smart",
    badge: "Smart",
  });
  assert.deepEqual(detectCoreTrack("", "mihomo"), {
    track: "unknown",
    label: "Mihomo",
    badge: "未知",
  });
});

test("buildUpgradeQuery omits auto channel and sets force only when enabled", () => {
  assert.deepEqual(buildUpgradeQuery("auto"), {});
  assert.deepEqual(buildUpgradeQuery("auto", false), {});
  assert.deepEqual(buildUpgradeQuery("auto", true), { force: "true" });
  assert.deepEqual(buildUpgradeQuery("release"), { channel: "release" });
  assert.deepEqual(buildUpgradeQuery("alpha", true), { channel: "alpha", force: "true" });
});

test("isTransientCoreDisconnect matches network drops and 502/504 unreachable errors only", () => {
  assert.equal(isTransientCoreDisconnect(new TypeError("Failed to fetch")), true);
  assert.equal(
    isTransientCoreDisconnect({ status: 502, controller: { reason: "unreachable" } }),
    true,
  );
  assert.equal(isTransientCoreDisconnect({ status: 504 }), true);
  assert.equal(isTransientCoreDisconnect({ status: 500, controller: { reason: "http" } }), false);
  assert.equal(isTransientCoreDisconnect({ status: 400 }), false);
  assert.equal(isTransientCoreDisconnect(new Error("boom")), false);
});

test("filterCoreLogs hides debug/trace by default unless only verbose entries exist", () => {
  const logs = [
    { id: 1, time: "16:10:35", type: "debug", payload: "[Rule] use default rules" },
    { id: 2, time: "16:10:35", type: "trace", payload: "socket trace" },
    { id: 3, time: "16:10:36", type: "info", payload: "start update" },
    {
      id: 4,
      time: "16:10:37",
      type: "error",
      payload: "mkdir /meta-update: read-only file system",
    },
  ];
  assert.deepEqual(
    filterCoreLogs(logs, false).map((item) => item.id),
    [3, 4],
  );
  assert.deepEqual(
    filterCoreLogs(logs, true).map((item) => item.id),
    [1, 2, 3, 4],
  );
  const onlyDebug = logs.slice(0, 2);
  assert.deepEqual(
    filterCoreLogs(onlyDebug, false).map((item) => item.id),
    [1, 2],
  );
});

test("formatCoreLogsForCopy formats timestamped level and payload lines", () => {
  const formatted = formatCoreLogsForCopy([
    { id: 1, time: "16:10:35", type: "info", payload: "start update" },
    { id: 2, time: "16:10:36", type: "error", payload: "read-only file system" },
  ]);
  assert.equal(
    formatted,
    "[16:10:35] [INFO] start update\n[16:10:36] [ERROR] read-only file system",
  );
});
