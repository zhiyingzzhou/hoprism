import assert from "node:assert/strict";
import test from "node:test";
import { formatRelativePast, formatUptime } from "../../apps/web/src/lib/format.ts";
import {
  normalizeLogLevel,
  summarizeListeners,
  summarizeProxies,
  syncStatusBadge,
} from "../../apps/web/src/views/overview/home-info-helpers.ts";

test("formatUptime handles missing, invalid, and future timestamps", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  assert.equal(formatUptime(undefined, now), "—");
  assert.equal(formatUptime("", now), "—");
  assert.equal(formatUptime("not-a-date", now), "—");
  assert.equal(formatUptime("2026-12-11T12:05:00Z", now), "不到 1 分钟");
});

test("formatUptime formats minutes, hours, and days cleanly", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const ago = (minutes) => new Date(now - minutes * 60_000).toISOString();

  assert.equal(formatUptime(ago(0), now), "不到 1 分钟");
  assert.equal(formatUptime(ago(1), now), "1 分钟");
  assert.equal(formatUptime(ago(42), now), "42 分钟");
  assert.equal(formatUptime(ago(60), now), "1 小时");
  assert.equal(formatUptime(ago(195), now), "3 小时 15 分钟");
  assert.equal(formatUptime(ago(24 * 60), now), "1 天");
  assert.equal(formatUptime(ago(2 * 24 * 60 + 4 * 60 + 18), now), "2 天 4 小时");
  assert.equal(formatUptime(ago(0), now, "en-US"), "< 1 min");
  assert.equal(formatUptime(ago(195), now, "en-US"), "3h 15m");
  assert.equal(formatUptime(ago(2 * 24 * 60 + 4 * 60), now, "en-US"), "2d 4h");
});

test("formatRelativePast formats missing, recent, hourly, and daily timestamps", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const ago = (minutes) => new Date(now - minutes * 60_000).toISOString();

  assert.equal(formatRelativePast(undefined, now), "—");
  assert.equal(formatRelativePast("bad", now), "—");
  assert.equal(formatRelativePast(ago(0), now), "刚刚");
  assert.equal(formatRelativePast(ago(12), now), "12 分钟前");
  assert.equal(formatRelativePast(ago(5 * 60 + 20), now), "5 小时前");
  assert.equal(formatRelativePast(ago(3 * 24 * 60), now), "3 天前");
  assert.equal(formatRelativePast(ago(0), now, "en-US"), "just now");
  assert.equal(formatRelativePast(ago(12), now, "en-US"), "12m ago");
  assert.equal(formatRelativePast(ago(5 * 60 + 20), now, "en-US"), "5h ago");
  assert.equal(formatRelativePast(ago(3 * 24 * 60), now, "en-US"), "3d ago");
});

test("summarizeListeners summarizes active ports and disabled states", () => {
  assert.equal(summarizeListeners(undefined), "—");
  assert.equal(summarizeListeners({ mode: "rule" }), "—");
  assert.equal(summarizeListeners({ "mixed-port": 0, port: 0, "socks-port": 0 }), "未开启");
  assert.equal(
    summarizeListeners({ "mixed-port": 7890, port: 0, "socks-port": 7891 }),
    "混合 7890 · SOCKS 7891",
  );
});

test("summarizeProxies excludes GLOBAL and built-in actions from counts", () => {
  const summary = summarizeProxies({
    GLOBAL: { type: "Selector", all: ["Proxy", "DIRECT"] },
    Proxy: { type: "Selector", all: ["HK-1", "JP-1"] },
    Auto: { type: "URLTest", all: ["HK-1", "JP-1"] },
    "HK-1": { type: "Shadowsocks" },
    "JP-1": { type: "Trojan" },
    DIRECT: { type: "Direct" },
    REJECT: { type: "Reject" },
    "REJECT-DROP": { type: "RejectDrop" },
    PASS: { type: "Pass" },
    COMPATIBLE: { type: "Compatible" },
  });
  assert.deepEqual(summary, { groups: 2, nodes: 2 });
  assert.deepEqual(summarizeProxies(undefined), { groups: 0, nodes: 0 });
});

test("normalizeLogLevel and syncStatusBadge map runtime states cleanly", () => {
  assert.deepEqual(normalizeLogLevel("debug"), { label: "DEBUG", tone: "warning" });
  assert.deepEqual(normalizeLogLevel("warning"), { label: "WARN", tone: "muted" });
  assert.deepEqual(normalizeLogLevel("error"), { label: "ERROR", tone: "danger" });
  assert.equal(normalizeLogLevel("unknown"), null);

  assert.deepEqual(syncStatusBadge(false, "drifted"), {
    label: "运行托管",
    tone: "muted",
    actionable: false,
  });
  assert.deepEqual(syncStatusBadge(true, "in-sync"), {
    label: "已同步",
    tone: "success",
    actionable: false,
  });
  assert.deepEqual(syncStatusBadge(true, "drifted"), {
    label: "配置漂移",
    tone: "warning",
    actionable: true,
  });
  assert.deepEqual(syncStatusBadge(true, "drifted", true), {
    label: "已回退基线",
    tone: "warning",
    actionable: true,
  });
  assert.deepEqual(syncStatusBadge(true, "pending"), {
    label: "待核对",
    tone: "warning",
    actionable: true,
  });
  assert.deepEqual(syncStatusBadge(true, "never-applied"), {
    label: "未发布",
    tone: "muted",
    actionable: true,
  });
});
