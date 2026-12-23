import assert from "node:assert/strict";
import { on } from "node:events";

const [origin, instanceID, expectedID, phase] = process.argv.slice(2);
const sessionCookie = process.env.HOPRISM_SESSION_COOKIE || "";
assert.ok(
  origin && instanceID && expectedID && phase,
  "Expected origin, backend ID, held Mihomo connection ID and phase",
);

async function readJSON(path, options) {
  try {
    const response = await fetch(`${origin}${path}`, {
      ...options,
      headers: {
        ...(sessionCookie ? { Cookie: sessionCookie } : {}),
        ...options?.headers,
      },
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 200);
    return await response.json();
  } catch (error) {
    throw new Error(`${phase}: ${options?.method ?? "GET"} ${path} failed`, { cause: error });
  }
}

async function waitForHeldConnection(socket) {
  let close;
  socket.addEventListener(
    "close",
    (event) => {
      close = event;
    },
    { once: true },
  );
  try {
    for await (const [event] of on(socket, "message", {
      signal: AbortSignal.timeout(15_000),
      close: ["close"],
    })) {
      const held = JSON.parse(event.data).connections?.find((entry) => entry.id === expectedID);
      if (held) return held;
    }
  } catch (error) {
    throw new Error(`${phase}: WebSocket did not deliver the held Mihomo connection`, {
      cause: error,
    });
  }
  assert.fail(
    `${phase}: WebSocket closed before delivering the held Mihomo connection (${close?.code} ${close?.reason})`,
  );
}

const backend = (await readJSON("/api/backends")).find((entry) => entry.id === instanceID);
assert.ok(backend?.sourceVersion, `${phase}: no source version for the selected backend`);
const base = `/api/backends/${encodeURIComponent(instanceID)}`;
const stream = new URL(`${base}/stream/connections`, origin);
stream.protocol = "ws:";
stream.searchParams.set("sourceVersion", backend.sourceVersion);
const socket = new WebSocket(stream, {
  headers: { Origin: origin, ...(sessionCookie ? { Cookie: sessionCookie } : {}) },
});
try {
  const held = await waitForHeldConnection(socket);
  assert.equal(held.metadata.destinationPort, "9191", `${phase}: WebSocket destination port`);
  const snapshot = await readJSON(`${base}/core`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-Hoprism-Source": backend.sourceVersion,
    },
    body: JSON.stringify({ op: "connections" }),
  });
  const found = snapshot.connections?.find((entry) => entry.id === expectedID);
  assert.ok(found, `${phase}: the held connection was absent from the REST snapshot`);
  assert.deepEqual(found.metadata, held.metadata);
  assert.equal(found.start, held.start);
  assert.deepEqual(found.chains, held.chains);
} finally {
  socket.close();
}
