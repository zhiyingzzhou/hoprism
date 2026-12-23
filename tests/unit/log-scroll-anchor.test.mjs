import assert from "node:assert/strict";
import test from "node:test";
import {
  captureScrollAnchor,
  captureVisibleAnchor,
  isAtScrollEdge,
  resolveScrollAnchorIndex,
  SCROLL_EDGE_THRESHOLD,
} from "../../apps/web/src/lib/scroll-anchor.ts";

const makeRows = (ids) => ids.map((id) => ({ id }));

test("isAtScrollEdge checks ascending and descending log edge thresholds", () => {
  assert.equal(
    isAtScrollEdge({ scrollTop: 576, scrollHeight: 1000, clientHeight: 400 }, true),
    true,
  );
  assert.equal(
    isAtScrollEdge({ scrollTop: 575, scrollHeight: 1000, clientHeight: 400 }, true),
    false,
  );
  assert.equal(
    isAtScrollEdge(
      { scrollTop: SCROLL_EDGE_THRESHOLD, scrollHeight: 1000, clientHeight: 400 },
      false,
    ),
    true,
  );
  assert.equal(
    isAtScrollEdge(
      { scrollTop: SCROLL_EDGE_THRESHOLD + 1, scrollHeight: 1000, clientHeight: 400 },
      false,
    ),
    false,
  );
});

test("captureScrollAnchor handles empty rows and ascending tail-follow cases", () => {
  const noopSlot = () => undefined;
  const capture = ({ metrics, ascending, followingTail, rows, itemAtOffset }) =>
    captureScrollAnchor({
      metrics,
      endEdge: ascending,
      followingEnd: followingTail,
      count: rows.length,
      getId: (index) => rows[index]?.id,
      itemAtOffset,
    });

  assert.equal(
    capture({
      metrics: { scrollTop: 0, scrollHeight: 400, clientHeight: 400 },
      ascending: true,
      followingTail: true,
      rows: [],
      itemAtOffset: noopSlot,
    }),
    null,
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 39600, scrollHeight: 40000, clientHeight: 400 },
      ascending: true,
      followingTail: true,
      rows: makeRows([1, 2, 3]),
      itemAtOffset: noopSlot,
    }),
    { kind: "end" },
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 0, scrollHeight: 120, clientHeight: 400 },
      ascending: true,
      followingTail: true,
      rows: makeRows([1, 2, 3]),
      itemAtOffset: noopSlot,
    }),
    { kind: "end" },
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 0, scrollHeight: 40000, clientHeight: 400 },
      ascending: true,
      followingTail: false,
      rows: makeRows([10, 20, 30]),
      itemAtOffset: noopSlot,
    }),
    { kind: "start" },
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 39585, scrollHeight: 40000, clientHeight: 400 },
      ascending: true,
      followingTail: false,
      rows: makeRows([10, 20, 30]),
      itemAtOffset: noopSlot,
    }),
    { kind: "end" },
  );

  const rows = makeRows([101, 102, 103, 104]);

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 1015, scrollHeight: 4000, clientHeight: 400 },
      ascending: true,
      followingTail: false,
      rows,
      itemAtOffset: () => ({ index: 1, start: 1000, size: 40 }),
    }),
    { kind: "item", id: 102, fallbackIndex: 1 },
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 1025, scrollHeight: 4000, clientHeight: 400 },
      ascending: true,
      followingTail: false,
      rows,
      itemAtOffset: () => ({ index: 1, start: 1000, size: 40 }),
    }),
    { kind: "item", id: 103, fallbackIndex: 2 },
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 10, scrollHeight: 4000, clientHeight: 400 },
      ascending: false,
      followingTail: true,
      rows,
      itemAtOffset: () => ({ index: 0, start: 0, size: 40 }),
    }),
    { kind: "start" },
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 3590, scrollHeight: 4000, clientHeight: 400 },
      ascending: false,
      followingTail: false,
      rows,
      itemAtOffset: () => ({ index: 3, start: 3960, size: 40 }),
    }),
    { kind: "end" },
  );

  assert.deepEqual(
    capture({
      metrics: { scrollTop: 2010, scrollHeight: 4000, clientHeight: 400 },
      ascending: false,
      followingTail: false,
      rows,
      itemAtOffset: () => ({ index: 2, start: 2000, size: 40 }),
    }),
    { kind: "item", id: 103, fallbackIndex: 2 },
  );
});

test("resolveScrollAnchorIndex finds shifted numeric IDs and clamps fallbacks", () => {
  const shiftedRows = makeRows([103, 104, 105, 106]);
  const resolve = (anchor, list) =>
    resolveScrollAnchorIndex(anchor, list.length, (id) =>
      list.findIndex((entry) => entry.id === id),
    );

  assert.equal(resolve({ kind: "item", id: 105, fallbackIndex: 4 }, shiftedRows), 2);
  assert.equal(resolve({ kind: "item", id: 99, fallbackIndex: 10 }, shiftedRows), 3);
  assert.equal(resolve({ kind: "item", id: 99, fallbackIndex: -3 }, shiftedRows), 0);
  assert.equal(resolve({ kind: "item", id: 99, fallbackIndex: 1 }, []), -1);
});

test("captureVisibleAnchor preserves the exact top visible row ID and intra-row pixel offset", () => {
  const rows = makeRows([10, 20, 30, 40]);
  assert.deepEqual(
    captureVisibleAnchor({
      scrollTop: 95,
      getId: (index) => rows[index]?.id,
      itemAtOffset: () => ({ index: 2, start: 80, size: 40 }),
    }),
    { id: 30, offsetInItem: 15 },
  );
  assert.deepEqual(
    captureVisibleAnchor({
      scrollTop: 75,
      getId: (index) => rows[index]?.id,
      itemAtOffset: () => ({ index: 2, start: 80, size: 40 }),
    }),
    { id: 30, offsetInItem: 0 },
  );
  assert.equal(
    captureVisibleAnchor({
      scrollTop: 0,
      getId: () => undefined,
      itemAtOffset: () => ({ index: 0, start: 0, size: 40 }),
    }),
    null,
  );
  assert.equal(
    captureVisibleAnchor({
      scrollTop: 0,
      getId: (index) => rows[index]?.id,
      itemAtOffset: () => undefined,
    }),
    null,
  );
});
