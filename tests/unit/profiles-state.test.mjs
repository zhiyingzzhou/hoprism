import assert from "node:assert/strict";
import test from "node:test";
import {
  areAllSelected,
  currentProfileId,
  newProfile,
  sequenceSections,
  toggleSelectedId,
} from "../../apps/web/src/views/profiles/profiles-state.ts";

test("newProfile keeps explicit defaults without auto-publish flags", () => {
  const draft = newProfile();
  assert.equal(draft.name, "");
  assert.equal(draft.url, "");
  assert.equal(draft.interval, 0);
  assert.equal(draft.option?.allow_auto_update, true);
});

test("toggleSelectedId and areAllSelected track batch selection accurately", () => {
  const docs = [{ id: "a" }, { id: "b" }];
  let selected = toggleSelectedId([], "a");
  assert.deepEqual(selected, ["a"]);
  assert.equal(areAllSelected(docs, selected), false);

  selected = toggleSelectedId(selected, "b");
  assert.equal(areAllSelected(docs, selected), true);

  selected = toggleSelectedId(selected, "a");
  assert.deepEqual(selected, ["b"]);
  assert.equal(areAllSelected([], selected), false);
});

test("currentProfileId only returns profile id when core sync is in-sync", () => {
  assert.equal(
    currentProfileId({
      syncStatus: "in-sync",
      profile: "p1",
      group: "",
      hops: [],
      version: "1",
      hasBaseline: true,
      pendingChanges: false,
    }),
    "p1",
  );
  assert.equal(
    currentProfileId({
      syncStatus: "pending",
      profile: "p1",
      group: "",
      hops: [],
      version: "1",
      hasBaseline: false,
      pendingChanges: false,
    }),
    undefined,
  );
  assert.equal(sequenceSections.editRules, "rules");
  assert.equal(sequenceSections.editProxies, "proxies");
  assert.equal(sequenceSections.editGroups, "proxy-groups");
});
