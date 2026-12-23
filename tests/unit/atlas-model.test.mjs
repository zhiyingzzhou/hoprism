import assert from "node:assert/strict";
import { test } from "node:test";
import {
  explainMissingLinks,
  summarizeGlobe,
  summarizePaths,
} from "../../apps/web/src/visual/atlas-model.ts";

const connection = (sourceGeoIP, destinationGeoIP, other = {}) => ({
  metadata: { sourceGeoIP, destinationGeoIP, ...other },
  chains: ["JP-named-exit", "DE-named-entry"],
});

test("default globe stays point-only, including legacy destination-only controllers", () => {
  const rows = [
    connection(["DE"], ["JP"]),
    connection(["MX"], null, { geoip: "GB" }),
    connection(null, []),
  ];
  assert.deepEqual(summarizeGlobe(rows, false), {
    regions: [
      { code: "GB", count: 1 },
      { code: "JP", count: 1 },
    ],
    links: [],
    unmapped: 1,
    coverage: undefined,
  });
});

test("overlay aggregates ordered pairs from the same connection, never names or unrelated endpoints", () => {
  const rows = [
    connection(["private", "jp"], [" US "]),
    connection("JP", ["US"]),
    connection(["US"], "JP"),
    connection(["JP"], []),
    connection(null, ["DE"]),
    connection(["MX"], null, { geoip: "GB" }),
    connection(["DE"], ["DE"]),
    connection(null, null),
    { metadata: null, chains: ["London", "Tokyo"] },
  ];
  const active = summarizeGlobe(rows, true);
  assert.deepEqual(active.links, [
    { from: "JP", to: "US", count: 2 },
    { from: "US", to: "JP", count: 1 },
  ]);
  assert.deepEqual(active.regions, summarizeGlobe(rows, false).regions);
  assert.equal(active.unmapped, 3);
  assert.deepEqual(active.coverage, { total: 9, sources: 6, destinations: 5, sameRegion: 1 });
  assert.deepEqual(summarizeGlobe([], true), {
    regions: [],
    links: [],
    unmapped: 0,
    coverage: { total: 0, sources: 0, destinations: 0, sameRegion: 0 },
  });
});

test("explains missing geographic arcs using only metadata from this snapshot", () => {
  for (const [rows, explanation] of [
    [[], /没有活跃连接/],
    [[connection(null, null)], /没有上报/],
    [[connection(null, ["DE"])], /没有连接上报来源/],
    [[connection(["DE"], [])], /没有连接上报.*目的/],
    [[connection("DE", "DE")], /同一地区/],
    [[connection("JP", null), connection(null, "US")], /1\/2.*没有同一连接/],
  ])
    assert.match(explainMissingLinks(summarizeGlobe(rows, true).coverage), explanation);
});

test("source → proxy chain → target remains a separate topology independent of GeoIP", () => {
  const row = connection(null, null, { sourceIP: "192.0.2.1", host: "example.org" });
  const other = { metadata: { sourceIP: "192.0.2.1", destinationIP: "198.51.100.2" }, chains: [] };
  const paths = summarizePaths([row, other, row, { metadata: {}, chains: [] }]);
  assert.equal(paths.length, 2);
  assert.deepEqual(
    {
      count: paths[0].count,
      source: paths[0].source,
      chain: paths[0].chain,
      target: paths[0].target,
    },
    {
      count: 2,
      source: "192.0.2.1",
      chain: ["DE-named-entry", "JP-named-exit"],
      target: "example.org",
    },
  );
  assert.equal(paths[1].target, "198.51.100.2");
  assert.deepEqual(row.chains, ["JP-named-exit", "DE-named-entry"]);
});

test("multi-hop relay links split origin → relay → destination and bypass DIRECT", () => {
  const proxiedMatchingExit = {
    metadata: { sourceGeoIP: ["CN"], destinationGeoIP: ["US"], relayGeoIP: ["GB"] },
    chains: ["JP Node", "Proxies"],
  };
  const proxiedOtherGroup = {
    metadata: { sourceGeoIP: ["CN"], destinationGeoIP: ["US"], relayGeoIP: ["SG"] },
    chains: ["SG Node", "Stream"],
  };
  const direct = {
    metadata: { sourceGeoIP: ["CN"], destinationGeoIP: ["US"], relayGeoIP: ["GB"] },
    chains: ["DIRECT"],
  };
  const sameRelayAndDest = {
    metadata: { sourceGeoIP: ["CN"], destinationGeoIP: ["JP"] },
    chains: ["JP Node", "Proxies"],
  };
  const relayOnlyFallback = {
    metadata: { sourceGeoIP: null, destinationGeoIP: ["US"], relayGeoIP: ["DE"] },
    chains: ["DE Node"],
  };

  const out = summarizeGlobe(
    [proxiedMatchingExit, proxiedOtherGroup, direct, sameRelayAndDest, relayOnlyFallback],
    true,
    { exitRegion: "JP", exitNode: "JP Node" },
  );
  assert.deepEqual(out.links, [
    { from: "CN", to: "JP", count: 2, relay: true },
    { from: "CN", to: "SG", count: 1, relay: true },
    { from: "CN", to: "US", count: 1 },
    { from: "DE", to: "US", count: 1, relay: true },
    { from: "JP", to: "US", count: 1, relay: true },
    { from: "SG", to: "US", count: 1, relay: true },
  ]);
});
