import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
export const deploymentLabel = "io.hoprism.pwa-deployment";

export async function docker(...args) {
  const { stdout } = await execute("docker", args, { timeout: 30_000 });
  return stdout.trim();
}

export async function removeDeployment(label, resources) {
  const errors = [];
  for (const [kind, list, remove] of resources) {
    try {
      const owned = await docker(kind, ...list, "--filter", `label=${label}`);
      if (owned) await docker(kind, ...remove, ...owned.split(/\s+/));
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, `Docker cleanup failed for ${label}`);
}

export const deploymentResources = [
  ["container", ["ls", "-aq"], ["rm", "--force", "--volumes"]],
  ["volume", ["ls", "-q"], ["rm"]],
  ["network", ["ls", "-q"], ["rm"]],
];

async function waitFor(description, check) {
  const deadline = Date.now() + 15_000;
  let cause;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      cause = error;
    }
    await delay(100);
  }
  throw new Error(`${description} did not become ready`, { cause });
}

export async function dockerDeployment(manifest, webDirectory, use, freePort, context) {
  const { scope, images, secret } = JSON.parse(await readFile(manifest, "utf8"));
  const caseName = `${scope}-${randomUUID().slice(0, 8)}`;
  const volume = `${caseName}-data`;
  const address = `127.0.0.1:${await freePort()}`;
  const origin = `http://${address}`;
  const caseLabel = `io.hoprism.pwa-deployment-case=${caseName}`;
  const labels = ["--label", `${deploymentLabel}=${scope}`, "--label", caseLabel];
  const selectedImage = new Map(
    await Promise.all(
      Object.values(images).map(async (image) => [
        await realpath(image.directory),
        { ...image, html: await readFile(join(image.directory, "index.html"), "utf8") },
      ]),
    ),
  );
  let active;
  const containers = new Map();
  const request = (path, options) =>
    fetch(`${origin}${path}`, {
      redirect: "error",
      signal: AbortSignal.timeout(1_500),
      ...options,
    });

  async function stopApi() {
    if (!active) return;
    await docker("stop", "--time", "6", active.container);
    const exitCode = await docker("inspect", "--format", "{{.State.ExitCode}}", active.container);
    if (exitCode !== "0") throw new Error(`Panel exited with ${exitCode} before image replacement`);
    active = undefined;
  }

  async function restartApi() {
    const image = selectedImage.get(await realpath(webDirectory));
    if (!image || image.id === active?.image)
      throw new Error("Expected the other Docker panel image");
    await stopApi();
    let container = containers.get(image.id);
    if (!container) {
      container = await docker(
        "create",
        ...labels,
        "--network",
        scope,
        "--mount",
        `type=volume,src=${volume},dst=/data`,
        "--publish",
        `${address}:9280`,
        image.id,
      );
      containers.set(image.id, container);
    }
    await docker("start", container);
    active = { image: image.id, container };
    const publishedAddress = await docker("port", container, "9280/tcp");
    if (publishedAddress !== address)
      throw new Error("Panel origin changed during image replacement");
    await waitFor(`Panel ${image.id}`, async () => {
      const response = await request("/profile");
      if (!response.ok) throw new Error(`Panel returned HTTP ${response.status}`);
      const servedHead = (await response.text()).match(/<head>[\s\S]*?<\/head>/)?.[0];
      const expectedHead = image.html.match(/<head>[\s\S]*?<\/head>/)?.[0];
      if (!servedHead || servedHead !== expectedHead)
        throw new Error("Panel served different HTML from the selected image");
      return true;
    });
  }

  try {
    await docker("volume", "create", ...labels, volume);
    await restartApi();
    const setupRes = await request("/api/auth/setup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "X-Hoprism-Request": "1",
      },
      body: JSON.stringify({
        username: "admin",
        password: "TestAdminPassword123!",
        displayName: "Administrator",
      }),
    });
    if (setupRes.status !== 204)
      throw new Error(`Initial admin setup returned HTTP ${setupRes.status}`);
    const sessionValue = (setupRes.headers.getSetCookie?.() ?? [])
      .map((entry) => /(?:^|;\s*)hoprism_session=([^;]+)/.exec(entry)?.[1])
      .find(Boolean);
    if (!sessionValue) throw new Error("Initial admin setup did not return a session cookie");
    await context.addCookies([
      {
        name: "hoprism_session",
        value: sessionValue,
        url: origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const binding = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: `hoprism_session=${sessionValue}`,
      },
      body: JSON.stringify({
        name: "Mihomo",
        kind: "mihomo",
        url: "http://test-core:9191",
        secret,
      }),
    };
    await waitFor("Isolated Mihomo controller", async () => {
      const response = await request("/api/backends/probe", binding);
      if (!response.ok) throw new Error(`Mihomo probe returned HTTP ${response.status}`);
      return (await response.json()).version;
    });
    const response = await request("/api/backends", binding);
    if (!response.ok)
      throw new Error(`Saving the isolated Mihomo binding returned HTTP ${response.status}`);
    await use({ origin, stopApi, restartApi });
  } finally {
    await removeDeployment(caseLabel, deploymentResources.slice(0, 2));
  }
}
