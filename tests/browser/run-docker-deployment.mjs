import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  deploymentLabel,
  deploymentResources,
  docker,
  removeDeployment,
} from "./docker-deployment.mjs";

const project = fileURLToPath(new URL("../..", import.meta.url));
const playwright = createRequire(import.meta.url).resolve("@playwright/test/cli");
const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h" },
    compat: { type: "boolean" },
    output: { type: "string" },
    "current-image": { type: "string" },
    "alternate-image": { type: "string" },
    "mihomo-image": { type: "string" },
    "repeat-each": { type: "string", default: "1" },
    "round-trips": { type: "string", default: "1" },
  },
});

function run(file, args, signal, env = process.env) {
  signal.throwIfAborted();
  return new Promise((resolveRun, reject) => {
    const child = spawn(file, args, { signal, cwd: project, env, stdio: "inherit" });
    child.on("error", (error) => {
      if (!signal.aborted) reject(error);
    });
    child.once("close", (code, killedBy) => {
      if (code === 0 && !signal.aborted) resolveRun();
      else reject(new Error(`${file} exited with ${killedBy ?? code}`));
    });
  });
}

async function imageID(reference) {
  return docker("image", "inspect", "--format", "{{.Id}}", "--", reference);
}

async function extractWeb(directory, scope, image) {
  await mkdir(directory);
  const container = await docker(
    "create",
    "--label",
    `${deploymentLabel}=${scope}`,
    "--read-only",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/data:uid=65532,gid=65532,mode=0700",
    "--publish",
    "127.0.0.1::9280",
    image,
  );
  try {
    await docker("start", container);
    const portLine = await docker("port", container, "9280/tcp");
    const origin = `http://${portLine.split(/\r?\n/)[0].trim()}`;
    const deadline = Date.now() + 15_000;
    while (true) {
      const state = await docker(
        "inspect",
        "--format",
        "{{.State.Running}} {{.State.ExitCode}}",
        container,
      ).catch(() => "");
      if (state.startsWith("false ")) {
        const logs = await docker("logs", container).catch(() => "");
        throw new Error(`Panel container for ${image} exited early (${state}):\n${logs}`);
      }
      try {
        const health = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1_000) });
        if (health.ok) break;
      } catch {}
      if (Date.now() >= deadline) {
        const logs = await docker("logs", container).catch(() => "");
        throw new Error(`Panel container for ${image} did not become ready:\n${logs}`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const [indexRes, swRes, offlineRes] = await Promise.all([
      fetch(`${origin}/`, { signal: AbortSignal.timeout(2_000) }),
      fetch(`${origin}/sw.js`, { signal: AbortSignal.timeout(2_000) }),
      fetch(`${origin}/offline.html`, { signal: AbortSignal.timeout(2_000) }),
    ]);
    if (!indexRes.ok || !swRes.ok || !offlineRes.ok) {
      throw new Error(
        `Failed to fetch embedded shell from ${image}: /=${indexRes.status} /sw.js=${swRes.status} /offline.html=${offlineRes.status}`,
      );
    }
    const [indexBuf, swBuf] = await Promise.all([
      Buffer.from(await indexRes.arrayBuffer()),
      Buffer.from(await swRes.arrayBuffer()),
    ]);
    await Promise.all([
      writeFile(join(directory, "index.html"), indexBuf),
      writeFile(join(directory, "sw.js"), swBuf),
      writeFile(join(directory, "offline.html"), await offlineRes.text()),
    ]);
    const digests = ["index.html", "sw.js"].map((_file, idx) =>
      createHash("sha256")
        .update(idx === 0 ? indexBuf : swBuf)
        .digest("hex"),
    );
    return { directory, indexSHA256: digests[0], workerSHA256: digests[1] };
  } finally {
    await docker("rm", "--force", "--volumes", container).catch(() => {});
  }
}

async function removeRun(scope, scratch, built) {
  const errors = [];
  try {
    await removeDeployment(`${deploymentLabel}=${scope}`, deploymentResources);
  } catch (error) {
    errors.push(error);
  }
  const steps = [
    rm(scratch, { recursive: true, force: true }),
    ...built.map(async (tag) => {
      if (await imageID(tag).catch(() => "")) await docker("image", "rm", "--", tag);
    }),
  ];
  const results = await Promise.allSettled(steps);
  errors.push(
    ...results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
  );
  if (errors.length) throw new AggregateError(errors, "Docker deployment cleanup failed");
}

async function main() {
  if (values.help) {
    console.log(`Usage: pnpm test:pwa-docker [--current-image IMAGE --alternate-image IMAGE]
      [--mihomo-image IMAGE] [--compat] [--repeat-each N] [--round-trips N] [--output DIR]

With no panel images, build both from this checkout. Use --compat for desktop
Chromium, Firefox and WebKit. The default runs desktop and Pixel 7 Chromium.`);
    return;
  }
  if (Boolean(values["current-image"]) !== Boolean(values["alternate-image"])) {
    throw new Error(
      "Specify both --current-image and --alternate-image, or build both from this checkout",
    );
  }
  for (const count of ["repeat-each", "round-trips"]) {
    if (!/^[1-9]\d*$/.test(values[count]) || !Number.isSafeInteger(Number(values[count]))) {
      throw new Error(`--${count} must be a positive integer`);
    }
  }

  const scope = `hoprism-pwa-${randomUUID().slice(0, 13)}`;
  const output = resolve(values.output ?? join(project, ".artifacts", "pwa-docker", scope));
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  const scratch = await mkdtemp(join(tmpdir(), "hoprism-pwa-docker-"));
  const signal = new AbortController();
  const interrupt = () => signal.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const built = [];
  try {
    const references = { current: values["current-image"], alternate: values["alternate-image"] };
    if (!references.current) {
      for (const variant of Object.keys(references)) {
        const image = `${scope}:${variant}`;
        built.push(image);
        const alternate =
          variant === "alternate" ? ["--build-arg", "HOPRISM_WEB_ASSETS_DIR=assets/alternate"] : [];
        await run(
          "docker",
          ["buildx", "build", "--load", "--tag", image, ...alternate, "."],
          signal.signal,
        );
        references[variant] = image;
      }
    }
    const [currentId, alternateId] = await Promise.all([
      imageID(references.current),
      imageID(references.alternate),
    ]);
    if (currentId === alternateId) throw new Error("Expected two different Docker panel images");
    const currentWeb = await extractWeb(join(scratch, "current"), scope, currentId);
    const alternateWeb = await extractWeb(join(scratch, "alternate"), scope, alternateId);
    if (currentWeb.indexSHA256 === alternateWeb.indexSHA256)
      throw new Error("The images serve identical index.html files");
    const images = {
      current: { id: currentId, reference: references.current, ...currentWeb },
      alternate: { id: alternateId, reference: references.alternate, ...alternateWeb },
    };

    const pinned = JSON.parse(await readFile(join(project, "tools/upstreams.json"), "utf8")).mihomo
      .image;
    const mihomo = values["mihomo-image"] ?? pinned;
    const coreId = await imageID(mihomo).catch(async (error) => {
      if (values["mihomo-image"]) throw error;
      await run("docker", ["pull", mihomo], signal.signal);
      return imageID(mihomo);
    });
    signal.signal.throwIfAborted();
    await docker("network", "create", "--label", `${deploymentLabel}=${scope}`, scope);
    const secret = randomBytes(24).toString("hex");
    const config = join(scratch, "mihomo.json");
    await writeFile(
      config,
      JSON.stringify({
        "external-controller": "0.0.0.0:9191",
        secret,
        mode: "rule",
        proxies: [],
        "proxy-groups": [{ name: "LAB", type: "select", proxies: ["DIRECT"] }],
        rules: ["MATCH,LAB"],
      }),
      { mode: 0o644 },
    );
    const core = await docker(
      "create",
      "--label",
      `${deploymentLabel}=${scope}`,
      "--network",
      scope,
      "--network-alias",
      "test-core",
      "--cap-drop",
      "ALL",
      coreId,
      "-d",
      "/root/.config/mihomo",
      "-f",
      "/hoprism-lab.json",
    );
    await docker("cp", config, `${core}:/hoprism-lab.json`);
    await docker("start", core);

    const manifest = join(scratch, "fixture.json");
    await writeFile(manifest, JSON.stringify({ scope, images, secret }), { mode: 0o600 });
    const spec = join(project, "tests/browser/pwa-deployment.spec.mjs");
    const specSHA256 = createHash("sha256")
      .update(await readFile(spec))
      .digest("hex");
    await writeFile(
      join(output, "environment.json"),
      `${JSON.stringify(
        {
          dockerLabel: `${deploymentLabel}=${scope}`,
          images: Object.fromEntries(
            Object.entries(images).map(
              ([variant, { id, reference, indexSHA256, workerSHA256 }]) => [
                variant,
                { id, reference, indexSHA256, workerSHA256 },
              ],
            ),
          ),
          mihomo: { id: coreId, reference: mihomo },
          specSHA256,
        },
        null,
        2,
      )}\n`,
    );
    console.log(`Docker deployment evidence: ${output}`);
    const configFile = values.compat
      ? "compatibility.playwright.config.ts"
      : "playwright.config.ts";
    await run(
      process.execPath,
      [
        playwright,
        "test",
        "pwa-deployment.spec.mjs",
        "--config",
        configFile,
        "--repeat-each",
        values["repeat-each"],
        "--retries",
        "0",
        "--reporter",
        "list,json",
      ],
      signal.signal,
      {
        ...process.env,
        HOPRISM_PWA_DOCKER_FIXTURE: manifest,
        HOPRISM_WEB_DIST: currentWeb.directory,
        HOPRISM_ALTERNATE_WEB_DIST: alternateWeb.directory,
        HOPRISM_PWA_ROUND_TRIPS: values["round-trips"],
        HOPRISM_EVIDENCE_DIR: output,
        HOPRISM_PLAYWRIGHT_OUTPUT: join(output, "results"),
        PLAYWRIGHT_JSON_OUTPUT_FILE: join(output, "report.json"),
      },
    );
  } finally {
    try {
      await removeRun(scope, scratch, built);
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
