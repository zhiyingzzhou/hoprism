import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeShortcut,
  shortcutForEvent,
  workspaceShortcutIndex,
} from "../../apps/web/src/lib/shortcuts.ts";

test("the literal plus key survives recording and normalization with its reported modifiers", () => {
  const event = { key: "+", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  for (const [pressed, expected] of [
    [{}, "+"],
    [{ shiftKey: true }, "Shift++"],
    [{ ctrlKey: true, altKey: true }, "Ctrl+Alt++"],
    [{ metaKey: true, shiftKey: true }, "Meta+Shift++"],
  ]) {
    const recorded = shortcutForEvent({ ...event, ...pressed });
    assert.equal(recorded, expected);
    assert.equal(normalizeShortcut(recorded), expected);
  }
});

test("saved shortcuts keep their format, modifier order and empty bindings", () => {
  for (const [saved, expected] of [
    ["Shift + Ctrl + + ", "Ctrl+Shift++"],
    ["Shift + Meta + y", "Meta+Shift+Y"],
    ["Alt+Space", "Alt+Space"],
    ["3", "3"],
    ["Ctrl+", ""],
    ["++", ""],
    ["", ""],
  ])
    assert.equal(normalizeShortcut(saved), expected, saved);
});

test("macOS Option+digit resolves physical Digit1-Digit8 keys while preserving non-Alt characters", () => {
  assert.equal(
    shortcutForEvent({
      key: "¡",
      code: "Digit1",
      ctrlKey: false,
      metaKey: false,
      altKey: true,
      shiftKey: false,
    }),
    "Alt+1",
  );
  assert.equal(
    workspaceShortcutIndex({
      key: "¡",
      code: "Digit1",
      altKey: true,
      ctrlKey: false,
      metaKey: false,
    }),
    0,
  );
  assert.equal(
    workspaceShortcutIndex({
      key: "•",
      code: "Digit8",
      altKey: true,
      ctrlKey: false,
      metaKey: false,
    }),
    7,
  );
  assert.equal(
    workspaceShortcutIndex({
      key: "1",
      code: "Digit1",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    }),
    null,
  );
});
