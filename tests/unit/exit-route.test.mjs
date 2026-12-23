import assert from "node:assert/strict";
import test from "node:test";
import {
  clearExitIpState,
  noteExitIpBaselineRoute,
  noteExitIpFetchStart,
  shouldRefetchExitIpForRoute,
} from "../../apps/web/src/lib/exit-ip-state.ts";
import { exitRouteSignature, patchAffectsExitIp } from "../../apps/web/src/lib/exit-route.ts";

test("patchAffectsExitIp detects only exit-route-affecting runtime config keys", () => {
  assert.equal(patchAffectsExitIp({ mode: "global" }), true);
  assert.equal(patchAffectsExitIp({ port: 7890 }), true);
  assert.equal(patchAffectsExitIp({ "mixed-port": 7890 }), true);
  assert.equal(patchAffectsExitIp({ ipv6: true }), true);

  assert.equal(patchAffectsExitIp({}), false);
  assert.equal(patchAffectsExitIp({ "log-level": "debug", sniffing: true }), false);
  assert.equal(patchAffectsExitIp({ "allow-lan": true }), false);

  const inherited = Object.assign(Object.create({ mode: "rule" }), { "log-level": "info" });
  assert.equal(patchAffectsExitIp(inherited), false);
});

test("exitRouteSignature handles direct, global chains, cycles, __proto__, and rule mode", () => {
  assert.equal(exitRouteSignature(undefined, undefined), null);
  assert.equal(exitRouteSignature({}, {}), null);
  assert.equal(exitRouteSignature({ mode: "rule" }, undefined), null);
  assert.equal(exitRouteSignature({ mode: "global" }, undefined), null);

  assert.equal(exitRouteSignature({ mode: "direct" }, undefined), JSON.stringify(["direct"]));
  assert.equal(
    exitRouteSignature({ mode: "Direct", "mode-list": ["Rule", "Direct"] }, {}),
    JSON.stringify(["direct"]),
  );

  // Global mode follows nested groups and changes when nested selection changes
  const globalA = exitRouteSignature(
    { mode: "global" },
    {
      GLOBAL: { all: ["Proxies", "DIRECT"], now: "Proxies" },
      Proxies: { all: ["HK-1", "JP-1"], now: "HK-1" },
      "HK-1": { name: "HK-1" },
      Other: { all: ["A", "B"], now: "A" },
    },
  );
  const globalB = exitRouteSignature(
    { mode: "global" },
    {
      GLOBAL: { all: ["Proxies", "DIRECT"], now: "Proxies" },
      Proxies: { all: ["HK-1", "JP-1"], now: "JP-1" },
      "JP-1": { name: "JP-1" },
      Other: { all: ["A", "B"], now: "A" },
    },
  );
  const globalOtherChanged = exitRouteSignature(
    { mode: "global" },
    {
      GLOBAL: { all: ["Proxies", "DIRECT"], now: "Proxies" },
      Proxies: { all: ["HK-1", "JP-1"], now: "HK-1" },
      Other: { all: ["A", "B"], now: "B" },
    },
  );
  assert.ok(globalA);
  assert.notEqual(globalA, globalB);
  assert.equal(globalA, globalOtherChanged);

  // Global mode guards cycles and prototype keys
  const cyclic = exitRouteSignature(
    { mode: "global" },
    {
      GLOBAL: { all: ["A"], now: "A" },
      A: { all: ["GLOBAL"], now: "GLOBAL" },
    },
  );
  assert.equal(
    cyclic,
    JSON.stringify([
      "global",
      [
        ["GLOBAL", "A"],
        ["A", "GLOBAL"],
      ],
    ]),
  );
  const protoTarget = exitRouteSignature(
    { mode: "global" },
    {
      GLOBAL: { all: ["toString"], now: "toString" },
    },
  );
  assert.equal(protoTarget, JSON.stringify(["global", [["GLOBAL", "toString"]]]));

  // Rule mode sorts groups deterministically and handles unicode/emoji names
  const rule1 = exitRouteSignature(
    { mode: "rule" },
    {
      GLOBAL: { all: ["🚀 节点选择"], now: "🚀 节点选择" },
      "🇭🇰 香港": { all: ["HK-1"], now: "HK-1" },
      "🚀 节点选择": { all: ["🇭🇰 香港", "🇯🇵 日本"], now: "🇭🇰 香港" },
      "HK-1": { name: "HK-1" },
    },
  );
  const rule2 = exitRouteSignature(
    { mode: "rule" },
    {
      "🚀 节点选择": { all: ["🇭🇰 香港", "🇯🇵 日本"], now: "🇭🇰 香港" },
      GLOBAL: { all: ["🚀 节点选择"], now: "DIRECT" },
      "🇭🇰 香港": { all: ["HK-1"], now: "HK-1" },
    },
  );
  const rule3 = exitRouteSignature(
    { mode: "rule" },
    {
      "🚀 节点选择": { all: ["🇭🇰 香港", "🇯🇵 日本"], now: "🇯🇵 日本" },
      GLOBAL: { all: ["🚀 节点选择"], now: "🚀 节点选择" },
      "🇭🇰 香港": { all: ["HK-1"], now: "HK-1" },
    },
  );
  assert.equal(rule1, rule2);
  assert.notEqual(rule1, rule3);
});

test("exit-ip-state tracks baseline, attempted routes, route changes, and cleanup cleanly", () => {
  const b1 = { id: "primary", sourceVersion: "v1" };
  const b2 = { id: "primary", sourceVersion: "v2" };
  clearExitIpState("primary", "v1");
  clearExitIpState("primary", "v2");

  // Baseline establishes attempted route without triggering a duplicate refetch
  noteExitIpBaselineRoute(b1, "route-hk");
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-hk"), false);
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-jp"), true);

  // Starting a fetch for route-jp updates attemptedRoute so errors on route-jp don't loop
  noteExitIpFetchStart(b1, "route-jp");
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-jp"), false);

  // Baseline call does not clobber existing attemptedRoute
  noteExitIpBaselineRoute(b1, "route-hk");
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-jp"), false);
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-hk"), true);

  noteExitIpFetchStart(b1, "route-sg");
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-sg"), false);
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-jp"), true);

  // Separate sourceVersion is isolated and clearExitIpState only clears its target
  noteExitIpBaselineRoute(b2, "route-us");
  clearExitIpState("primary", "v1");
  assert.equal(shouldRefetchExitIpForRoute(b1, "route-jp"), false);
  assert.equal(shouldRefetchExitIpForRoute(b2, "route-jp"), true);
  clearExitIpState("primary", "v2");
});
