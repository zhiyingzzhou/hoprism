import assert from "node:assert/strict";
import test from "node:test";
import {
  sourceKey,
  sourceQueryKey,
  sourceRequest,
} from "../../apps/web/src/lib/source-identity.ts";

test("source identity separates instances and generations cleanly", () => {
  const a1 = { id: "edge-1", sourceVersion: "v1" };
  const a2 = { id: "edge-1", sourceVersion: "v2" };
  assert.notEqual(sourceKey(a1), sourceKey(a2));
  assert.deepEqual(sourceQueryKey("profiles", a1, "extra"), ["profiles", "edge-1", "v1", "extra"]);
  assert.deepEqual(sourceRequest(a1, { id: "prof-1" }), {
    params: { path: { id: "prof-1", backend: "edge-1" }, header: { "X-Hoprism-Source": "v1" } },
  });
});
