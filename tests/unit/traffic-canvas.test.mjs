import assert from "node:assert/strict";
import test from "node:test";
import {
  computeChartTooltipPosition,
  graphPadding,
  sampleCoordinatesY,
} from "../../apps/web/src/lib/traffic-canvas.ts";

test("computeChartTooltipPosition places tooltip to the right when room is available", () => {
  const placement = computeChartTooltipPosition({
    x: 160,
    y: 120,
    plotWidth: 640,
    plotHeight: 240,
    tooltipWidth: 164,
    tooltipHeight: 84,
  });
  assert.equal(placement.side, "right");
  assert.equal(placement.left, 172);
  assert.equal(placement.top, 78);
});

test("computeChartTooltipPosition flips cleanly to the left near the right edge without overlapping x", () => {
  const x = 628;
  const offset = 12;
  const tooltipWidth = 164;
  const placement = computeChartTooltipPosition({
    x,
    y: 120,
    plotWidth: 640,
    plotHeight: 240,
    tooltipWidth,
    tooltipHeight: 84,
    offset,
  });
  assert.equal(placement.side, "left");
  assert.equal(placement.left, x - offset - tooltipWidth);
  assert.ok(placement.left + tooltipWidth <= x - offset);
});

test("computeChartTooltipPosition clamps within horizontal and vertical plot bounds", () => {
  const narrow = computeChartTooltipPosition({
    x: 100,
    y: 230,
    plotWidth: 200,
    plotHeight: 240,
    tooltipWidth: 164,
    tooltipHeight: 84,
  });
  assert.ok(narrow.left >= 8);
  assert.ok(narrow.left + 164 <= 200 - 8);
  assert.ok(narrow.top >= graphPadding.top);
  assert.ok(narrow.top + 84 <= 240 - graphPadding.bottom - 4);

  const topEdge = computeChartTooltipPosition({
    x: 80,
    y: 0,
    plotWidth: 640,
    plotHeight: 240,
    tooltipWidth: 164,
    tooltipHeight: 84,
  });
  assert.equal(topEdge.top, graphPadding.top);
});

test("sampleCoordinatesY returns higher-rate points closer to the top edge", () => {
  const coords = sampleCoordinatesY(
    [
      { timestamp: 1000, up: 256, down: 1024 },
      { timestamp: 2000, up: 512, down: 0 },
    ],
    0,
    240,
  );
  assert.ok(coords.down < coords.up);
  assert.equal(coords.down, graphPadding.top);
});
