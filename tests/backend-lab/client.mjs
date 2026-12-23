import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { controllers, panel } from "./controllers.mjs";

export const run = promisify(execFile);
export const container = (service) => `hoprism-backend-lab-${service}-1`;
export async function inspect(name, format) {
  const { stdout } = await run("docker", ["inspect", "--format", format, name]);
  return stdout.trim();
}
export const address = (service) =>
  inspect(
    container(service),
    '{{(index .NetworkSettings.Networks "hoprism-backend-lab").IPAddress}}',
  );

export function panelFor({ labPort } = {}) {
  if (labPort === undefined) return panel;
  assert.ok(
    typeof labPort === "string" && /^[1-9]\d{0,4}$/.test(labPort) && Number(labPort) <= 65535,
    "Expected an isolated lab port",
  );
  return `http://127.0.0.1:${labPort}`;
}

export async function labInventory({ labPort } = {}) {
  const listing = await fetch(`${panelFor({ labPort })}/api/backends`, {
    redirect: "error",
    signal: AbortSignal.timeout(7_000),
  });
  assert.equal(listing.status, 200, "Could not read the panel controller registry");
  return { records: await listing.json(), generation: listing.headers.get("x-hoprism-generation") };
}

export async function labController(kind, { labPort, inventory } = {}) {
  const expected = controllers[kind];
  const target = panelFor({ labPort });
  const { records, generation } = inventory ?? (await labInventory({ labPort }));
  const matches = records.filter((record) => record.kind === kind);
  const [backend] = matches;
  if (labPort !== undefined) {
    assert.ok(
      matches.length === 1 && backend.name === expected.name,
      `Unexpected ${kind} test binding`,
    );
  }
  assert.ok(backend?.sourceVersion, `Missing ${kind} lab backend registration`);
  const base = `${target}/api/backends/${encodeURIComponent(backend.id)}`;
  const headers = {
    "X-Hoprism-Request": "1",
    "Content-Type": "application/json",
    "X-Hoprism-Source": backend.sourceVersion,
  };
  if (generation) headers["X-Hoprism-Generation"] = generation;
  const details = await fetch(base, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(7_000),
  });
  assert.equal(details.status, 200, `Could not read the ${kind} test binding`);
  const detail = await details.json();
  const controllerURL = expected.url;
  assert.ok(detail.url === controllerURL, `Unexpected ${kind} test binding`);
  assert.ok(!Object.hasOwn(detail, "secret"), `The ${kind} binding exposed its credential`);
  async function core(op, fields = {}, expectedStatus = 200) {
    const response = await fetch(`${base}/core`, {
      method: "POST",
      headers,
      body: JSON.stringify({ op, ...fields }),
      redirect: "error",
      signal: AbortSignal.timeout(65000),
    });
    const reply = await response.json();
    assert.equal(
      response.status,
      expectedStatus,
      `${kind}/${op}: ${response.status} ${reply.message ?? ""}`,
    );
    return reply;
  }
  return { backend, base, core, controllerURL };
}
