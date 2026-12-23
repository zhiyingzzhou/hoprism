import { geoDistance, geoEquirectangular, geoInterpolate, geoOrthographic, geoPath } from "d3-geo";
import type { GeoLink, Region } from "./atlas-model.ts";
import { atlasPins } from "./atlas-regions.ts";

type Position = [number, number];
export type Camera = { phi: number; theta: number };
export const maxGlobeLinks = 24;
export const globeScale = 1.06;
export const globeSize = 360;
const degrees = 180 / Math.PI;

function coordinates(code: string): Position | undefined {
  const pin = atlasPins.get(code);
  return pin && [pin[1], pin[0]];
}

export function mapGeometry(regions: Region[], links: GeoLink[], flat: boolean) {
  const points = new Map<
    string,
    {
      code: string;
      position: Position;
      source: boolean;
      relay: boolean;
      destination: boolean;
      count: number;
    }
  >();
  const arcs = [] as {
    from: string;
    to: string;
    count: number;
    relay?: boolean;
    line: { type: "LineString"; coordinates: [Position, Position] };
  }[];
  const relayFroms = new Set<string>();
  const relayTos = new Set<string>();
  for (const link of links) {
    if (link.relay) {
      relayFroms.add(link.from);
      relayTos.add(link.to);
    }
  }
  const register = (
    code: string,
    position: Position,
    role: "source" | "relay" | "destination",
    count: number,
  ) => {
    const point = points.get(code);
    if (point) {
      if (role === "source") point.source = true;
      else if (role === "relay") point.relay = true;
      else point.destination = true;
      point.count = Math.max(point.count, count);
    } else {
      points.set(code, {
        code,
        position,
        source: role === "source",
        relay: role === "relay",
        destination: role === "destination",
        count,
      });
    }
  };
  for (const { code, count } of flat ? regions : regions.slice(0, 24)) {
    const position = coordinates(code);
    if (position) register(code, position, "destination", count);
  }
  for (const link of links) {
    const from = coordinates(link.from),
      to = coordinates(link.to);
    if (!from || !to || geoDistance(from, to) < 1e-8) continue;
    if (link.relay) {
      const fromIsMidpoint = relayTos.has(link.from);
      const toIsMidpoint = relayFroms.has(link.to);
      register(link.from, from, fromIsMidpoint ? "relay" : "source", link.count);
      register(link.to, to, toIsMidpoint ? "relay" : "destination", link.count);
    } else {
      register(link.from, from, "source", link.count);
      register(link.to, to, "destination", link.count);
    }
    arcs.push({
      ...link,
      line: { type: "LineString", coordinates: [from, to] },
    });
    if (arcs.length === maxGlobeLinks) break;
  }
  return { points: [...points.values()], arcs };
}
export type MapGeometry = ReturnType<typeof mapGeometry>;

function cameraForPosition(center?: Position): Camera | null {
  return center ? { phi: -Math.PI / 2 - center[0] / degrees, theta: center[1] / degrees } : null;
}

export function cameraForCode(code: string): Camera | null {
  return cameraForPosition(coordinates(code.trim().toUpperCase()));
}

export function initialCamera(data: MapGeometry): Camera | null {
  const ends = data.arcs[0]?.line.coordinates;
  const center = ends ? geoInterpolate(...ends)(0.5) : data.points[0]?.position;
  return cameraForPosition(center);
}

export function hasVisiblePoint(data: MapGeometry, camera: Camera): boolean {
  const center: Position = [-90 - camera.phi * degrees, camera.theta * degrees];
  return data.points.some((point) => geoDistance(center, point.position) < Math.PI / 2);
}

export function createGlobeProjector() {
  const projection = geoOrthographic()
    .clipAngle(90)
    .translate([globeSize / 2, globeSize / 2])
    .scale(globeSize * 0.4 * globeScale)
    .precision(0.55);
  const path = geoPath(projection);
  const center: Position = [0, 0];
  return {
    update(camera: Camera) {
      center[0] = -90 - camera.phi * degrees;
      center[1] = camera.theta * degrees;
      projection.rotate([-center[0], -center[1]]);
    },
    path: (object: Parameters<typeof path>[0]) => path(object),
    point: (position: Position) =>
      geoDistance(center, position) < Math.PI / 2 ? projection(position) : null,
  };
}

export function mapProjection(camera?: Camera) {
  const center: Position = camera ? [-90 - camera.phi * degrees, camera.theta * degrees] : [0, 0];
  const projection = camera
    ? geoOrthographic()
        .rotate([-center[0], -center[1]])
        .clipAngle(90)
        .translate([globeSize / 2, globeSize / 2])
        .scale(globeSize * 0.4 * globeScale)
    : geoEquirectangular()
        .translate([360, 180])
        .scale(360 / Math.PI);
  return {
    path: geoPath(projection.precision(0.55)),
    point: (position: Position) =>
      !camera || geoDistance(center, position) < Math.PI / 2 ? projection(position) : null,
  };
}
