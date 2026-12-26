import assert from "node:assert/strict";
import test from "node:test";
import { getCurrentLanguage, setCurrentLanguage } from "../../apps/web/src/i18n/messages.ts";
import {
  compareByDelay,
  failureDetails,
  historyLatency,
  latencyFailure,
  latencyLabel,
  latencyTextClass,
  latencyTone,
  latestLatency,
  settledLatency,
  testing,
  testingLatency,
  untested,
} from "../../apps/web/src/lib/delay.ts";
import {
  applyDelaySnapshot,
  createDelaySnapshot,
  isDelayOrderStale,
} from "../../apps/web/src/views/proxies/delay-order.ts";
import {
  canSelect,
  columnsFor,
  defaultHead,
  orderedGroups,
  sortedMembers,
  validTestURL,
} from "../../apps/web/src/views/proxies/group-model.ts";
import { groupRows } from "../../apps/web/src/views/proxies/group-rows.ts";
import { delayTarget, directNodeName } from "../../apps/web/src/views/proxies/members.ts";
import { nodeMatcher } from "../../apps/web/src/views/proxies/search.ts";

test("runtime order, missing groups and mode are independent of object enumeration", () => {
  const nodes = Object.fromEntries(
    ["Alpha", "Extra", "Zulu", "GLOBAL", "DIRECT", "Beta"].map((name) => [
      name,
      name === "DIRECT" ? { name, type: "Direct" } : { name, type: "Selector", all: [] },
    ]),
  );
  nodes.GLOBAL.all = ["Beta", "GLOBAL", "DIRECT", "Alpha", "Beta", "missing"];
  const provider = {
    name: "default",
    vehicleType: "Compatible",
    proxies: ["missing", "Zulu", "DIRECT", "Alpha", "Zulu", "GLOBAL"].map((name) => ({ name })),
  };
  const names = (source, mode) => orderedGroups(nodes, source, mode).map((group) => group.name);
  assert.deepEqual(names(provider, "rule"), ["Zulu", "Alpha", "Beta", "Extra"]);
  assert.deepEqual(names(provider, "global"), ["GLOBAL", "Zulu", "Alpha", "Beta", "Extra"]);
  assert.deepEqual(names(provider, "direct"), []);
  assert.deepEqual(names(undefined, "rule"), ["Beta", "Alpha", "Extra", "Zulu"]);
  assert.deepEqual(names({ ...provider, vehicleType: "HTTP" }, "rule"), names(undefined, "rule"));
  delete nodes.GLOBAL;
  assert.deepEqual(names(undefined, "global"), ["Alpha", "Beta", "Extra", "Zulu"]);
});
test("available lane width determines automatic columns without overriding explicit preferences or write capabilities", () => {
  assert.deepEqual(
    [479, 480, 659, 660, 1449, 1450, 1919, 1920].map((width) => columnsFor(width, 6)),
    [1, 2, 2, 3, 3, 4, 4, 5],
  );
  assert.equal(columnsFor(600, 4), 4);
  assert.deepEqual(
    [320, 375, 479, 480].map((width) => columnsFor(width, 3)),
    [1, 1, 1, 3],
  );
  assert.deepEqual(
    ["Selector", "URLTest", "Fallback", "LoadBalance", "Smart", "Relay"].map((type) =>
      canSelect({ type }),
    ),
    [true, true, true, false, false, false],
  );
  const delays = { A: 50, B: 22, C: undefined };
  assert.deepEqual(
    sortedMembers(["A", "C", "B"], "delay", (key) => historyLatency(delays[key])),
    ["B", "A", "C"],
  );
  for (const [address, valid] of [
    ["", true],
    ["http://127.0.0.1/check", true],
    ["https://example.org", true],
    ["file:///tmp/", false],
    ["not a link", false],
    ["https://me:secret@example.org", false],
  ])
    assert.equal(validTestURL(address), valid);
});
test("missing history, zero and slow positive measurements are distinct", () => {
  assert.equal(historyLatency().state, "untested");
  assert.equal(historyLatency(0).state, "error");
  assert.equal(latencyLabel(historyLatency(15000), true), "15000 ms");
  const previous = getCurrentLanguage();
  try {
    for (const [lang, label] of [
      ["zh-CN", "超时"],
      ["en-US", "Timeout"],
    ]) {
      setCurrentLanguage(lang);
      assert.equal(latencyLabel({ state: "timeout", message: "Timeout" }), label);
    }
  } finally {
    setCurrentLanguage(previous);
  }
});

test("Honk exposes native selectors and measures a GLOBAL member through its real delay endpoint", () => {
  const nodes = {
    GLOBAL: { name: "GLOBAL", type: "selector", now: "Lab" },
    Lab: { name: "Lab", type: "selector", now: "edge" },
    edge: { name: "edge", type: "Socks5" },
    direct: { name: "direct", type: "Direct" },
    block: { name: "block", type: "Reject" },
  };
  assert.deepEqual(
    ["selector", "url_test", "load_balance", "fallback"].map((type) => canSelect({ type }, "honk")),
    [true, false, false, false],
  );
  assert.equal(delayTarget("honk", "GLOBAL", nodes), "Lab");
  assert.equal(delayTarget("honk", directNodeName("honk"), nodes), "direct");
  assert.equal(delayTarget("honk", "edge", nodes), "edge");
  for (const name of ["block", "missing", undefined])
    assert.equal(delayTarget("honk", name, nodes), undefined);
  assert.equal(
    delayTarget("honk", "GLOBAL", { ...nodes, GLOBAL: { ...nodes.GLOBAL, now: "block" } }),
    undefined,
  );
  assert.equal(delayTarget("mihomo", "GLOBAL", nodes), "GLOBAL");
  assert.equal(directNodeName("mihomo"), "DIRECT");
  assert.equal(latencyLabel(historyLatency(0, "honk"), true), "0 ms");
  assert.equal(historyLatency(undefined, "honk").state, "untested");
  assert.equal(historyLatency(0, "mihomo").state, "error");
});

test("latencyTone, latencyTextClass and latencyFailure map thresholds and errors consistently", () => {
  for (const ms of [0, 144, 249]) {
    assert.equal(latencyTone({ state: "measured", ms }), "success");
    assert.equal(latencyTextClass({ state: "measured", ms }), "text-success-text");
  }
  for (const ms of [250, 395, 399]) {
    assert.equal(latencyTone({ state: "measured", ms }), "primary");
    assert.equal(latencyTextClass({ state: "measured", ms }), "text-primary-text");
  }
  for (const ms of [400, 1500]) {
    assert.equal(latencyTone({ state: "measured", ms }), "warning");
    assert.equal(latencyTextClass({ state: "measured", ms }), "text-warning-foreground");
  }
  for (const item of [
    { state: "timeout", message: "Timeout" },
    { state: "error", message: "Failed" },
  ]) {
    assert.equal(latencyTone(item), "danger");
    assert.equal(latencyTextClass(item), "text-destructive-text");
  }
  for (const item of [testing, untested]) {
    assert.equal(latencyTone(item), "muted");
    assert.equal(latencyTextClass(item), "text-muted-foreground");
  }

  const probeTimeout = Object.assign(new Error("timeout"), {
    controller: { reason: "probe_timeout" },
  });
  assert.deepEqual(latencyFailure(probeTimeout), { state: "timeout", message: "timeout" });
  assert.deepEqual(latencyFailure(new Error("boom")), { state: "error", message: "boom" });
  assert.deepEqual(latencyFailure("unknown"), {
    state: "error",
    message: "测速请求未完成。",
  });
});

test("testingLatency and settledLatency preserve prior rank without breaking bare testing", () => {
  const fast = historyLatency(60);
  const slow = historyLatency(120);
  const timeout = { state: "timeout", message: "timeout" };
  const err = { state: "error", message: "error" };

  const testingFast = testingLatency(fast);
  assert.deepEqual(testingFast, { state: "testing", previous: fast });
  assert.deepEqual(testingLatency(testingFast), testingFast);
  assert.deepEqual(testingLatency(), testing);
  assert.deepEqual(testingLatency(testing), testing);

  assert.deepEqual(settledLatency(testingFast), fast);
  assert.deepEqual(settledLatency(testing), untested);
  assert.deepEqual(settledLatency(slow), slow);

  assert.ok(compareByDelay(testingFast, slow) < 0);
  assert.ok(compareByDelay(slow, testingFast) > 0);
  assert.ok(compareByDelay(testingLatency(timeout), err) < 0);
  assert.ok(compareByDelay(testingLatency(err), testing) < 0);
  assert.ok(compareByDelay(testing, testingLatency(untested)) < 0);
  assert.equal(compareByDelay(testingFast, fast), 0);
});

test("delay snapshots freeze order, handle additions/removals/duplicates, and detect true staleness", () => {
  const delays = new Map([
    ["A", historyLatency(60)],
    ["B", historyLatency(80)],
    ["C", historyLatency(80)],
    ["D", historyLatency(110)],
  ]);
  const delayOf = (name) => delays.get(name) ?? untested;
  const snapshot = createDelaySnapshot(["D", "B", "C", "A"], delayOf, 0);
  assert.deepEqual(snapshot.order, ["A", "B", "C", "D"]);

  // Probing A preserves its prior 60ms position and does not mark order stale.
  delays.set("A", testingLatency(historyLatency(60)));
  assert.deepEqual(applyDelaySnapshot(["D", "B", "C", "A"], snapshot, delayOf), [
    "A",
    "B",
    "C",
    "D",
  ]);
  assert.equal(isDelayOrderStale(snapshot.order, delayOf), false);

  // Within-rank jitter (A: 60 -> 75) keeps order valid and non-stale.
  delays.set("A", historyLatency(75));
  assert.equal(isDelayOrderStale(snapshot.order, delayOf), false);

  // Ties remain non-stale.
  delays.set("A", historyLatency(80));
  assert.equal(isDelayOrderStale(snapshot.order, delayOf), false);

  // Inversion (A: 80 -> 150) keeps frozen order until refreshed, and marks stale.
  delays.set("A", historyLatency(150));
  assert.deepEqual(applyDelaySnapshot(["D", "B", "C", "A"], snapshot, delayOf), [
    "A",
    "B",
    "C",
    "D",
  ]);
  assert.equal(isDelayOrderStale(snapshot.order, delayOf), true);

  // Removed members drop cleanly, newly added members append sorted by delay, duplicates stay contiguous.
  delays.set("E", historyLatency(50));
  delays.set("F", historyLatency(20));
  assert.deepEqual(applyDelaySnapshot(["D", "E", "B", "F", "B"], snapshot, delayOf), [
    "B",
    "B",
    "D",
    "F",
    "E",
  ]);

  // Refreshed snapshot puts nodes in latest delay order.
  const refreshed = createDelaySnapshot(["D", "B", "C", "A"], delayOf, 1);
  assert.deepEqual(refreshed.order, ["B", "C", "D", "A"]);
  assert.equal(isDelayOrderStale(refreshed.order, delayOf), false);
});

test("groupRows respects delay snapshots, provider grouping, hideUnavailable and testing state", () => {
  const nodes = {
    A: { name: "A", type: "Direct", "provider-name": "P1", alive: true },
    B: { name: "B", type: "Direct", "provider-name": "P1", alive: true },
    C: { name: "C", type: "Direct", "provider-name": "P2", alive: true },
    D: { name: "D", type: "Direct", "provider-name": "P2", alive: true },
  };
  const delays = new Map([
    ["A", historyLatency(60)],
    ["B", historyLatency(90)],
    ["C", historyLatency(70)],
    ["D", historyLatency(100)],
  ]);
  const delayOf = (name) => delays.get(name) ?? untested;
  const group = { name: "G", type: "Selector", all: ["A", "B", "C", "D"] };
  const snapshot = createDelaySnapshot(group.all, delayOf, 0);

  // Cross-provider swap (A: 60 -> 150) IS stale within P1 (A before B).
  delays.set("A", historyLatency(150));
  const opts = (overrides = {}) => ({
    head: () => ({ ...defaultHead, open: true, sort: "delay" }),
    member: (name) => ({ node: nodes[name], source: nodes[name]?.["provider-name"] }),
    delay: (name) => delayOf(name),
    delaySnapshot: () => snapshot,
    isGroupTesting: () => false,
    columns: 2,
    forceOpen: false,
    groupByProvider: true,
    hideUnavailable: false,
    ...overrides,
  });

  const rowsStale = groupRows([group], opts());
  assert.equal(rowsStale[0].orderStale, true);
  assert.deepEqual(
    rowsStale.filter((row) => row.kind === "members").flatMap((row) => row.names),
    ["A", "B", "C", "D"],
  );

  // While group test is running, orderStale is suppressed.
  const rowsTesting = groupRows([group], opts({ isGroupTesting: () => true }));
  assert.equal(rowsTesting[0].orderStale, false);

  // When P1 is still monotonic (A: 80 <= B: 90) even though A > C (70), provider-grouped view is NOT stale.
  delays.set("A", historyLatency(80));
  const rowsProviderSorted = groupRows([group], opts());
  assert.equal(rowsProviderSorted[0].orderStale, false);

  // Flat view IS stale when A (80) appears before C (70).
  const rowsFlat = groupRows([group], opts({ groupByProvider: false }));
  assert.equal(rowsFlat[0].orderStale, true);

  // hideUnavailable keeps a node with prior measured latency visible while probing.
  delays.set("A", testingLatency(historyLatency(80)));
  const rowsHide = groupRows([group], opts({ hideUnavailable: true }));
  assert.ok(
    rowsHide
      .filter((row) => row.kind === "members")
      .flatMap((row) => row.names)
      .includes("A"),
  );
  delays.set("A", testingLatency({ state: "error", message: "boom" }));
  const rowsHideErr = groupRows([group], opts({ hideUnavailable: true }));
  assert.equal(
    rowsHideErr
      .filter((row) => row.kind === "members")
      .flatMap((row) => row.names)
      .includes("A"),
    false,
  );
});

test("nodeMatcher delay threshold filter keeps prior measured nodes visible while testing", () => {
  const matcher = nodeMatcher(
    "delay<100",
    {},
    () => "Shadowsocks",
    (name) => (name === "Fast" ? testingLatency(historyLatency(63)) : historyLatency(140)),
  );
  assert.equal(matcher.valid, true);
  assert.equal(matcher.test("Fast"), true);
  assert.equal(matcher.test("Slow"), false);
});

test("only newer valid samples can replace a finished probe", () => {
  const checkedAt = Date.parse("2026-12-26T10:00:00Z");
  const local = { state: "timeout", message: "HTTP 504", checkedAt };
  const sample = { delay: 32, time: new Date(checkedAt + 1).toISOString() };
  for (const time of [
    undefined,
    "invalid",
    new Date(checkedAt - 1).toISOString(),
    new Date(checkedAt).toISOString(),
  ])
    assert.equal(latestLatency(local, { ...sample, time }, "mihomo"), local);
  assert.equal(latestLatency(local, { ...sample, delay: -1 }, "mihomo"), local);
  const running = testingLatency(local);
  assert.equal(latestLatency(running, sample, "mihomo"), running);
  const success = latestLatency(local, sample, "mihomo");
  assert.equal(success.ms, 32);
  const zero = { time: new Date(checkedAt + 2).toISOString(), delay: 0 };
  assert.equal(latestLatency(success, zero, "mihomo").state, "error");
  assert.equal(latestLatency(success, zero, "honk").ms, 0);
  const details = failureDetails({
    ...local,
    target: "https://user:pass@probe.example/private?token=x#frag",
  });
  assert.match(details, /HTTP 504 · https:\/\/probe.example · /);
  assert.doesNotMatch(details, /user|pass|private|token|frag/);
});
