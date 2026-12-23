import assert from "node:assert/strict";
import test from "node:test";
import {
  disabledState,
  indexRules,
  matchKey,
  resolveSelection,
  unambiguousMatches,
} from "../../apps/web/src/views/rules/model.ts";

const [first, second, third] = indexRules([
  {
    type: "Domain",
    payload: "local.test",
    proxy: "A",
    extra: { disabled: false },
  },
  {
    type: "Domain",
    payload: "local.test",
    proxy: "B",
    extra: { disabled: false },
  },
  { type: "Match", proxy: "A", extra: { disabled: false } },
]);
test("stale positions after switching configuration never authorize a write", () => {
  assert.throws(() => resolveSelection([first], [{ ...first, payload: "other.test" }], "mihomo"));
  assert.throws(() => resolveSelection([first], [{ ...first, extra: undefined }], "mihomo"));
  assert.equal(resolveSelection([third], [third], "mihomo")[0], third);
  assert.equal(disabledState(first, "mihomo"), false);
});
test("reF1nd omits disabled for enabled rules with a UUID", () => {
  const rule = {
    type: "default",
    payload: "domain=origin",
    proxy: "route(Lab Route)",
    uuid: "lab-rule",
  };
  const [enabled, disabled, readOnly] = indexRules([
    rule,
    { ...rule, disabled: true },
    { ...rule, uuid: "", disabled: false },
  ]);
  assert.equal(disabledState(enabled, "refind"), false);
  assert.equal(disabledState(disabled, "refind"), true);
  assert.equal(disabledState(readOnly, "refind"), undefined);
  assert.equal(disabledState(rule, "honk"), undefined);
  assert.deepEqual(resolveSelection([disabled], [enabled], "refind"), [enabled]);
});
test("ambiguous match metadata cannot disconnect another rule’s traffic", () => {
  assert.equal(unambiguousMatches([first], [first, second, third], "mihomo").size, 0);
  assert.deepEqual(
    [...unambiguousMatches([first, second], [first, second, third], "mihomo")],
    [matchKey("Domain", "local.test")],
  );
  assert.deepEqual(
    [...unambiguousMatches([third], [first, second, third], "mihomo")],
    [matchKey("Match", "")],
  );
});
test("reF1nd reports the matched payload and action together on a connection", () => {
  const [one, otherAction, duplicate] = indexRules([
    { type: "default", payload: "domain=origin", proxy: "route(Lab Route)", uuid: "one" },
    { type: "default", payload: "domain=origin", proxy: "route(Lab Direct)", uuid: "two" },
    { type: "default", payload: "domain=origin", proxy: "route(Lab Route)", uuid: "three" },
  ]);
  const target = matchKey("domain=origin => route(Lab Route)", "");
  assert.ok(unambiguousMatches([one], [one, otherAction], "refind").has(target));
  assert.ok(!unambiguousMatches([one], [one, duplicate], "refind").has(target));
});
