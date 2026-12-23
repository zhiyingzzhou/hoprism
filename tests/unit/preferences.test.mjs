import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultPaths,
  logEntryLimit,
  noticePosition,
  preferenceLanguage,
  shortcutPaths,
  startPage,
  tileKeys,
  tileOrder,
} from "../../apps/web/src/lib/preferences.ts";
import { matchesProxyMode, standardProxyMode } from "../../apps/web/src/lib/proxy-mode.ts";
import { readPreferences } from "../../apps/web/src/views/preference-import.ts";

test("preferences sanitize notice positions, log bounds, and start pages", () => {
  assert.equal(noticePosition("bottom-left"), "bottom-left");
  assert.equal(noticePosition("invalid"), "top-right");

  assert.equal(logEntryLimit(5), 20);
  assert.equal(logEntryLimit(999999), 5000);
  assert.equal(logEntryLimit("nan"), 1000);

  assert.equal(startPage("/rules"), "/rules");
  assert.equal(startPage("/unknown"), "/");
});

test("tileOrder and shortcutPaths deduplicate invalid or missing entries and preserve defaults", () => {
  assert.deepEqual(tileOrder(["DOWNLOAD", "INVALID", "DOWNLOAD"]).slice(0, 1), ["DOWNLOAD"]);
  assert.equal(tileOrder([]).length, tileKeys.length);

  const paths = shortcutPaths(["/settings", "/settings", "/nope"]);
  assert.equal(paths[0], "/settings");
  assert.equal(paths.length, defaultPaths.length);
});

test("proxyMode handles advertised case-insensitive modes consistently", () => {
  assert.equal(
    standardProxyMode({ mode: "Rule", "mode-list": ["Rule", "Global", "Direct"] }),
    "rule",
  );
  assert.equal(matchesProxyMode({ mode: "Rule", "mode-list": ["Rule", "Global"] }, "rule"), true);
  assert.equal(
    matchesProxyMode({ mode: "Global", "mode-list": ["Rule", "Global"] }, "rule"),
    false,
  );
});

test("readPreferences accepts valid language and rejects invalid language", () => {
  const parsed = readPreferences({ language: "zh-CN", theme: "light", skin: "classic" });
  assert.equal(parsed.language, "zh-CN");
  assert.equal(readPreferences({ language: "en-US" }).language, "en-US");
  assert.throws(() => readPreferences({ language: "fr-FR" }));
});

test("preferenceLanguage follows active browser locale when unset", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, "language");
  t.after(() => {
    if (original) Object.defineProperty(globalThis.navigator, "language", original);
  });
  Object.defineProperty(globalThis.navigator, "language", { value: "en-US", configurable: true });
  assert.equal(preferenceLanguage(undefined), "en-US");
  assert.equal(preferenceLanguage("zh-CN"), "zh-CN");
  Object.defineProperty(globalThis.navigator, "language", { value: "zh-CN", configurable: true });
  assert.equal(preferenceLanguage(undefined), "zh-CN");
  assert.equal(preferenceLanguage("en-US"), "en-US");
});
