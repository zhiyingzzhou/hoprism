import type { Connection } from "@/lib/queries/core";
import { tr } from "../i18n/messages.ts";
import { atlasPins } from "./atlas-regions.ts";

export { atlasPins } from "./atlas-regions.ts";

export type AtlasConnection = Pick<Connection, "metadata" | "chains">;
export type Region = { code: string; count: number };
export type GeoLink = { from: string; to: string; count: number; relay?: boolean };
export type GeoContext = { exitRegion?: string; exitNode?: string };
export type GeoCoverage = {
  total: number;
  sources: number;
  destinations: number;
  sameRegion: number;
};
export type Route = {
  key: string;
  source: string;
  chain: string[];
  target: string;
  count: number;
};

function reportedRegion(value: unknown): string | undefined {
  const codes = typeof value === "string" ? [value] : value;
  if (!Array.isArray(codes)) return;
  for (const entry of codes) {
    if (typeof entry !== "string") continue;
    const code = entry.trim().toUpperCase();
    if (atlasPins.has(code)) return code;
  }
}

const directOrRejectChains = new Set(["", "DIRECT", "REJECT", "REJECT-DROP", "PASS"]);

function isProxiedConnection(chains?: readonly string[] | null): boolean {
  const first = chains?.[0];
  if (!first) return false;
  return !directOrRejectChains.has(first.trim().toUpperCase());
}

export function summarizeGlobe(
  connections: readonly AtlasConnection[],
  includeLinks: boolean,
  context?: GeoContext,
) {
  const counts = new Map<string, number>();
  const pairs = new Map<string, GeoLink>();
  const exitRegion = reportedRegion(context?.exitRegion);
  const exitNode = context?.exitNode?.trim();
  const coverage: GeoCoverage = {
    total: connections.length,
    sources: 0,
    destinations: 0,
    sameRegion: 0,
  };
  const addPair = (from: string, to: string, relay: boolean) => {
    const key = `${from}:${to}`;
    const existing = pairs.get(key);
    if (existing) {
      existing.count++;
      if (relay && existing.relay === undefined) existing.relay = true;
      else if (!relay && existing.relay) delete existing.relay;
    } else {
      pairs.set(key, relay ? { from, to, count: 1, relay: true } : { from, to, count: 1 });
    }
  };
  let unmapped = 0;
  for (const { metadata, chains } of connections) {
    const destination = reportedRegion(metadata?.destinationGeoIP);
    const marker = destination ?? reportedRegion(metadata?.geoip);
    if (marker) counts.set(marker, 1 + (counts.get(marker) ?? 0));
    else unmapped++;
    if (!includeLinks) continue;
    const source = reportedRegion(metadata?.sourceGeoIP);
    if (source) coverage.sources++;
    if (destination) coverage.destinations++;
    if (!destination) continue;

    let relay: string | undefined;
    if (isProxiedConnection(chains)) {
      if (exitRegion && (!exitNode || chains?.[0]?.trim() === exitNode)) {
        relay = exitRegion;
      } else {
        relay = reportedRegion(metadata?.relayGeoIP);
      }
    }

    if (source) {
      if (relay && relay !== source && relay !== destination) {
        addPair(source, relay, true);
        addPair(relay, destination, true);
      } else if (source === destination) {
        coverage.sameRegion++;
      } else {
        addPair(source, destination, Boolean(relay));
      }
    } else if (relay) {
      if (relay === destination) {
        coverage.sameRegion++;
      } else {
        addPair(relay, destination, true);
      }
    }
  }
  return {
    regions: Array.from(counts, ([code, count]) => ({ code, count })).sort(
      (first, second) => second.count - first.count || first.code.localeCompare(second.code),
    ),
    links: [...pairs.values()].sort(
      (first, second) =>
        second.count - first.count ||
        first.from.localeCompare(second.from) ||
        first.to.localeCompare(second.to),
    ),
    unmapped,
    coverage: includeLinks ? coverage : undefined,
  };
}

export function explainMissingLinks({
  total,
  sources,
  destinations,
  sameRegion,
}: GeoCoverage): string {
  if (!total) return tr("visual.atlas.missingNoActive");
  if (!sources && !destinations) return tr("visual.atlas.missingNoGeo", { total });
  if (!sources) return tr("visual.atlas.missingNoSource", { destinations });
  if (!destinations) return tr("visual.atlas.missingNoDest", { sources });
  if (sameRegion === total) return tr("visual.atlas.missingAllSameRegion", { total });
  return sameRegion
    ? tr("visual.atlas.missingPartialSameRegion", { sources, total, destinations, sameRegion })
    : tr("visual.atlas.missingPartial", { sources, total, destinations });
}

export function summarizePaths(connections: readonly AtlasConnection[]) {
  const paths = new Map<string, Route>();
  for (const { metadata, chains } of connections) {
    const source = metadata?.sourceIP || "";
    const target = metadata?.host || metadata?.destinationIP || "";
    if (!target && !source && !chains?.length) continue;
    const key = `${source}\0${chains ? chains.join("\x1f") : ""}\0${target}`;
    const existing = paths.get(key);
    if (existing) existing.count++;
    else
      paths.set(key, {
        key,
        source,
        target,
        chain: chains?.slice().reverse() ?? [],
        count: 1,
      });
  }
  return [...paths.values()].sort((first, second) => second.count - first.count);
}
