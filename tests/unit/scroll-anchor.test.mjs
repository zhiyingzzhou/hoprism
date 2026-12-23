import assert from "node:assert/strict";
import test from "node:test";
import {
  captureScrollAnchor,
  isAtScrollEdge,
  resolveScrollAnchorIndex,
  SCROLL_EDGE_THRESHOLD,
} from "../../apps/web/src/lib/scroll-anchor.ts";

test("isAtScrollEdge checks start and end edges uniformly", () => {
  assert.equal(
    isAtScrollEdge(
      { scrollTop: SCROLL_EDGE_THRESHOLD, scrollHeight: 2000, clientHeight: 500 },
      false,
    ),
    true,
  );
  assert.equal(
    isAtScrollEdge(
      { scrollTop: SCROLL_EDGE_THRESHOLD + 1, scrollHeight: 2000, clientHeight: 500 },
      false,
    ),
    false,
  );
  assert.equal(
    isAtScrollEdge(
      { scrollTop: 1500 - SCROLL_EDGE_THRESHOLD, scrollHeight: 2000, clientHeight: 500 },
      true,
    ),
    true,
  );
  assert.equal(
    isAtScrollEdge(
      { scrollTop: 1500 - SCROLL_EDGE_THRESHOLD - 1, scrollHeight: 2000, clientHeight: 500 },
      true,
    ),
    false,
  );
});

test("captureScrollAnchor and resolveScrollAnchorIndex preserve string IDs across reordered and grouped rows", () => {
  const tableSamples = Array.from({ length: 10 }, (_, index) => ({
    id: `conn-${String(index).padStart(5, "0")}`,
  }));

  const anchor = captureScrollAnchor({
    metrics: { scrollTop: 48 * 4 + 10, scrollHeight: 480, clientHeight: 240 },
    count: tableSamples.length,
    getId: (index) => tableSamples[index]?.id,
    itemAtOffset: () => ({ index: 4, start: 48 * 4, size: 48 }),
  });
  assert.deepEqual(anchor, { kind: "item", id: "conn-00004", fallbackIndex: 4 });

  // Reordered array (e.g. different sort between Table and List/Cards)
  const reordered = [...tableSamples].reverse();
  assert.equal(
    resolveScrollAnchorIndex(anchor, reordered.length, (id) =>
      reordered.findIndex((item) => item.id === id),
    ),
    5,
  );

  // Grouped card fallback: match group containing anchored connection ID
  const groups = [
    { kind: "group", items: ["conn-00000", "conn-00001"] },
    { kind: "group", items: ["conn-00002", "conn-00003", "conn-00004"] },
    { kind: "group", items: ["conn-00005"] },
  ];
  assert.equal(
    resolveScrollAnchorIndex(anchor, groups.length, (id) =>
      groups.findIndex((group) => group.items.includes(id)),
    ),
    1,
  );
});
