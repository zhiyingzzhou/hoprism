import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { controllers, panel } from "./controllers.mjs";

const kinds = process.argv.slice(2);
if (kinds.length === 0) kinds.push(...Object.keys(controllers));
for (const kind of kinds) assert.ok(Object.hasOwn(controllers, kind), `Unknown backend ${kind}`);

for (const kind of kinds) {
  const { name, url, version } = controllers[kind];
  const listing = await fetch(`${panel}/api/backends`);
  assert.ok(listing.ok, `List controllers: HTTP ${listing.status}`);
  const generation = listing.headers.get("x-hoprism-generation");
  assert.ok(generation, "The panel did not return its generation");
  const headers = {
    "X-Hoprism-Request": "1",
    "Content-Type": "application/json",
    "X-Hoprism-Generation": generation,
  };
  const records = await listing.json();
  const saved = records.filter((record) => record.kind === kind);
  assert.ok(saved.length <= 1, `Multiple ${kind} controllers are already registered`);
  let query = "";
  if (saved.length) {
    headers["X-Hoprism-Source"] = saved[0].sourceVersion;
    const details = await fetch(`${panel}/api/backends/${saved[0].id}`, { headers });
    assert.ok(details.ok);
    assert.equal((await details.json()).url, url, `${kind} already points to a different address`);
    query = `?id=${encodeURIComponent(saved[0].id)}`;
  }
  const draft = saved.length
    ? undefined
    : {
        kind,
        name,
        url,
        secret: await readFile(new URL(`./${kind}/.data/secret`, import.meta.url), "utf8"),
      };
  const probe = await fetch(`${panel}/api/backends/probe${query}`, {
    method: "POST",
    headers,
    body: JSON.stringify(draft),
  });
  assert.ok(probe.ok, `Test ${kind} from Hoprism: HTTP ${probe.status}`);
  assert.equal((await probe.json()).version, version, `Unexpected ${kind} build`);
  if (draft) {
    const create = await fetch(`${panel}/api/backends`, {
      method: "POST",
      headers,
      body: JSON.stringify(draft),
    });
    assert.equal(create.status, 204, `Register ${kind}`);
  }
  console.log(`${name} · ${version}`);
}
