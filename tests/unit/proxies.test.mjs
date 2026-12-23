import assert from "node:assert/strict";
import test from "node:test";
import { providerIndex, resolveMember } from "../../apps/web/src/views/proxies/members.ts";

test("look up a provider-only member by its actual namespace; never guess between duplicate names", () => {
  const member = (name) => ({ name, type: "Direct" }),
    provider = (...names) => ({
      name: "source",
      vehicleType: "Http",
      proxies: names.map(member),
    });
  const index = providerIndex({
    default: provider("unique"),
    A: provider("unique", "duplicate"),
    B: provider("duplicate"),
  });
  assert.equal(resolveMember("unique", {}, index).provider, "A");
  assert.equal(resolveMember("duplicate", {}, index).ambiguous, true);
  const direct = member("duplicate");
  assert.deepEqual(resolveMember("duplicate", { duplicate: direct }, index), {
    node: direct,
    ambiguous: false,
  });
});

test("provider headings use explicit ownership or one unique inventory match, not a guessed delay namespace", () => {
  const shadows = { name: "dupe", type: "Direct" };
  const unique = { name: "one", type: "Direct" };
  const preset = { name: "DIRECT", type: "Direct" };
  const group = { name: "selector", type: "Selector", all: ["one"] };
  const inventory = providerIndex({
    west: { vehicleType: "Inline", proxies: [shadows, unique, preset, group] },
    east: { vehicleType: "Http", proxies: [shadows] },
  });
  const explicit = { ...shadows, "provider-name": "east" };
  const nodes = {
    dupe: explicit,
    one: unique,
    DIRECT: preset,
    selector: group,
  };
  assert.deepEqual(resolveMember("dupe", nodes, inventory), {
    node: explicit,
    source: "east",
    ambiguous: false,
  });
  assert.deepEqual(resolveMember("one", nodes, inventory), {
    node: unique,
    source: "west",
    ambiguous: false,
  });
  for (const name of ["DIRECT", "selector"])
    assert.equal(resolveMember(name, nodes, inventory).source, undefined);
  assert.equal(resolveMember("dupe", {}, inventory).source, undefined);
});
