import assert from "node:assert/strict";
import test from "node:test";
import { atlasPins } from "../../apps/web/src/visual/atlas-regions.ts";
import {
  cameraForCode,
  hasVisiblePoint,
  initialCamera,
  mapGeometry,
  mapProjection,
  maxGlobeLinks,
} from "../../apps/web/src/visual/globe-geometry.ts";

test("off shows destinations only; on adds distinct observed pairs, never a guessed endpoint", () => {
  const regions = [
    { code: "JP", count: 2 },
    { code: "DE", count: 1 },
  ];
  const off = mapGeometry(regions, [], true);
  assert.equal(off.arcs.length, 0);
  assert.ok(off.points.every((point) => point.destination && !point.source));
  const on = mapGeometry(
    regions,
    [
      { from: "DE", to: "JP", count: 2 },
      { from: "CA", to: "DE", count: 1 },
      { from: "??", to: "JP", count: 1 },
      { from: "JP", to: "JP", count: 1 },
    ],
    true,
  );
  assert.deepEqual(
    on.arcs.map((pair) => [pair.from, pair.to]),
    [
      ["DE", "JP"],
      ["CA", "DE"],
    ],
  );
  assert.deepEqual(
    on.points.map(({ code, source, destination }) => [code, source, destination]),
    [
      ["JP", false, true],
      ["DE", true, true],
      ["CA", true, false],
    ],
  );
  assert.deepEqual(off.points[0].position, [139.74, 35.65]);
});

test("flat great-circle paths are split at the antimeridian without a cross-map straight line", () => {
  const path = mapProjection().path({
    type: "LineString",
    coordinates: [
      [175, 35],
      [-175, 25],
    ],
  });
  assert.match(path, /^M710,110L720,[\d.]+M0,[\d.]+L10,130$/);
});

test("orthographic arcs rotate with markers, terminate on the rim and disappear on the far side", () => {
  const projection = mapProjection({ phi: -Math.PI / 2, theta: 0 });
  const line = (coordinates) => projection.path({ type: "LineString", coordinates });
  assert.deepEqual(projection.point([0, 0]), [180, 180]);
  assert.equal(projection.point([170, 0]), null);
  assert.equal(
    line([
      [120, 0],
      [160, 0],
    ]),
    null,
  );
  assert.match(
    line([
      [45, 0],
      [135, 0],
    ]),
    /L332\.64,180$/,
  );
  const frame = mapGeometry([], [{ from: "DE", to: "JP", count: 2 }], false);
  const fitted = mapProjection(initialCamera(frame));
  assert.ok(frame.arcs[0].line.coordinates.every((position) => fitted.point(position)));
});

test("limits expensive geodesics before rendering and retains both endpoints of the selected pairs", () => {
  const codes = [...atlasPins.keys()].filter((code) => code !== "JP").slice(0, 31);
  const frame = mapGeometry(
    [],
    codes.map((from, index) => ({ from, to: "JP", count: 100 - index })),
    false,
  );
  assert.equal(frame.arcs.length, maxGlobeLinks);
  assert.deepEqual(
    frame.arcs.map((pair) => pair.from),
    codes.slice(0, maxGlobeLinks),
  );
  assert.equal(frame.points.length, maxGlobeLinks + 1);
});

test("cameraForCode and hasVisiblePoint detect front vs back hemisphere accurately", () => {
  const jp = mapGeometry([{ code: "JP", count: 3 }], [], false);
  const americasCamera = { phi: 0, theta: 0.25 };
  assert.equal(hasVisiblePoint(jp, americasCamera), false);

  const jpCamera = cameraForCode("jp");
  assert.ok(jpCamera);
  assert.equal(hasVisiblePoint(jp, jpCamera), true);
  assert.equal(cameraForCode("ZZ"), null);
});

test("mapGeometry marks relay midpoint distinctly from source and destination", () => {
  const frame = mapGeometry(
    [{ code: "US", count: 1 }],
    [
      { from: "CN", to: "JP", count: 1, relay: true },
      { from: "JP", to: "US", count: 1, relay: true },
    ],
    true,
  );
  const byCode = Object.fromEntries(
    frame.points.map((p) => [
      p.code,
      { source: p.source, relay: p.relay, destination: p.destination },
    ]),
  );
  assert.deepEqual(byCode.CN, { source: true, relay: false, destination: false });
  assert.deepEqual(byCode.JP, { source: false, relay: true, destination: false });
  assert.deepEqual(byCode.US, { source: false, relay: false, destination: true });
});
