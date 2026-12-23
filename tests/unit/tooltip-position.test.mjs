import assert from "node:assert/strict";
import test from "node:test";
import {
  computeTooltipPosition,
  parseTooltipSide,
  TOOLTIP_GAP,
  VIEWPORT_PADDING,
} from "../../apps/web/src/lib/tooltip-position.ts";

test("parseTooltipSide defaults unknown values to top", () => {
  assert.equal(parseTooltipSide(null), "top");
  assert.equal(parseTooltipSide(""), "top");
  assert.equal(parseTooltipSide("invalid"), "top");
  assert.equal(parseTooltipSide("right"), "right");
  assert.equal(parseTooltipSide("left"), "left");
  assert.equal(parseTooltipSide("bottom"), "bottom");
});

test("computeTooltipPosition places collapsed-rail tooltip to the right and vertically centered", () => {
  const anchor = { top: 120, right: 56, bottom: 156, left: 16, width: 40, height: 36 };
  const tip = { width: 64, height: 28 };
  const placement = computeTooltipPosition(anchor, tip, { width: 1280, height: 760 }, "right");

  assert.equal(placement.side, "right");
  assert.equal(placement.left, anchor.right + TOOLTIP_GAP);
  assert.equal(placement.top, anchor.top + anchor.height / 2 - tip.height / 2);
});

test("computeTooltipPosition flips right to left when overflowing the right viewport edge", () => {
  const anchor = { top: 120, right: 990, bottom: 156, left: 950, width: 40, height: 36 };
  const tip = { width: 120, height: 28 };
  const placement = computeTooltipPosition(anchor, tip, { width: 1000, height: 760 }, "right");

  assert.equal(placement.side, "left");
  assert.equal(placement.left, anchor.left - tip.width - TOOLTIP_GAP);
  assert.ok(placement.left + tip.width <= anchor.left - TOOLTIP_GAP);
});

test("computeTooltipPosition flips left to right when overflowing the left viewport edge", () => {
  const anchor = { top: 120, right: 52, bottom: 156, left: 12, width: 40, height: 36 };
  const tip = { width: 120, height: 28 };
  const placement = computeTooltipPosition(anchor, tip, { width: 1000, height: 760 }, "left");

  assert.equal(placement.side, "right");
  assert.equal(placement.left, anchor.right + TOOLTIP_GAP);
  assert.ok(placement.left >= anchor.right + TOOLTIP_GAP);
});

test("computeTooltipPosition handles top/bottom defaults, flips, and clamps inside narrow viewports", () => {
  const nearTop = { top: 10, right: 220, bottom: 42, left: 180, width: 40, height: 32 };
  const tip = { width: 140, height: 32 };
  const flippedDown = computeTooltipPosition(nearTop, tip, { width: 1000, height: 760 }, "top");
  assert.equal(flippedDown.side, "bottom");
  assert.equal(flippedDown.top, nearTop.bottom + TOOLTIP_GAP);

  const nearBottom = { top: 720, right: 220, bottom: 752, left: 180, width: 40, height: 32 };
  const flippedUp = computeTooltipPosition(nearBottom, tip, { width: 1000, height: 760 }, "bottom");
  assert.equal(flippedUp.side, "top");
  assert.equal(flippedUp.top, nearBottom.top - tip.height - TOOLTIP_GAP);

  const narrowViewport = { width: 160, height: 120 };
  const cornerAnchor = { top: 4, right: 44, bottom: 36, left: 4, width: 40, height: 32 };
  const clamped = computeTooltipPosition(
    cornerAnchor,
    { width: 140, height: 40 },
    narrowViewport,
    "right",
  );
  assert.ok(clamped.left >= VIEWPORT_PADDING);
  assert.ok(clamped.left + 140 <= narrowViewport.width - VIEWPORT_PADDING);
  assert.ok(clamped.top >= VIEWPORT_PADDING);
  assert.ok(clamped.top + 40 <= narrowViewport.height - VIEWPORT_PADDING);
});
