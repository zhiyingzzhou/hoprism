import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const requireFromWeb = createRequire(join(root, "apps/web/package.json"));
const yaml = requireFromWeb("yaml");

const read = (rel) => readFileSync(resolve(root, rel), "utf8");

function composeEnvironmentKeys(composeContent) {
  const doc = yaml.parse(composeContent);
  const env = doc?.services?.api?.environment;
  if (!env) return [];
  if (Array.isArray(env)) {
    return env.map((entry) => String(entry).split("=", 1)[0].trim()).sort();
  }
  if (typeof env === "object") {
    return Object.keys(env).sort();
  }
  return [];
}

function interpolatedKeys(content) {
  return new Set(
    Array.from(content.matchAll(/\$\{(HOPRISM_[A-Z0-9_]+)(?::[-?][^}]*)?\}/g), (m) => m[1]),
  );
}

function envFileKeys(envContent) {
  const keys = new Set();
  for (const rawLine of envContent.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^#\s*/, "");
    const match = /^(HOPRISM_[A-Z0-9_]+)=/.exec(line);
    if (match) keys.add(match[1]);
  }
  return keys;
}

test("Compose files expose only minimal required runtime keys and pair automatic restart", () => {
  const expectedKeys = [
    "HOPRISM_AUTH_TRUSTED_PROXY_CIDRS",
    "HOPRISM_PUBLIC_ORIGIN",
    "HOPRISM_SUPERVISED",
  ];
  for (const file of ["compose.yaml", "deploy/docker-compose.yml"]) {
    const content = read(file);
    assert.deepEqual(composeEnvironmentKeys(content), expectedKeys, file);
    const { api } = yaml.parse(content).services;
    assert.equal(api.restart, "unless-stopped", file);
    assert.equal(api.environment.HOPRISM_SUPERVISED, "true", file);
    assert.equal(api.ports.length, 1, file);
    assert.match(
      api.ports[0],
      /^\$\{HOPRISM_BIND:-0\.0\.0\.0\}:\$\{HOPRISM_PORT:-9280\}:9280$/,
      file,
    );
  }
});

test("env examples contain only real Compose variables and cover base Compose interpolations", () => {
  const rootCompose = read("compose.yaml");
  const deployCompose = read("deploy/docker-compose.yml");
  const mihomoCompose = read("deploy/docker-compose.mihomo.yml");

  const allComposeVars = new Set([
    ...interpolatedKeys(rootCompose),
    ...interpolatedKeys(deployCompose),
    ...interpolatedKeys(mihomoCompose),
  ]);

  const rootEnvKeys = envFileKeys(read(".env.example"));
  const deployEnvKeys = envFileKeys(read("deploy/env.example"));

  for (const [file, keys, baseCompose] of [
    [".env.example", rootEnvKeys, `${rootCompose}\n${mihomoCompose}`],
    ["deploy/env.example", deployEnvKeys, `${deployCompose}\n${mihomoCompose}`],
  ]) {
    for (const key of keys) {
      assert.ok(allComposeVars.has(key), `${file} lists unused or non-Compose variable ${key}`);
    }
    for (const key of interpolatedKeys(baseCompose)) {
      assert.ok(keys.has(key), `${file} is missing interpolated Compose variable ${key}`);
    }
  }
});

test("all config.go HOPRISM_* variables are documented and internal keys stay out of entry files", () => {
  const configGo = read("apps/api/internal/config/config.go");
  const deploymentGuide = read("docs/guide/deployment.md");
  const configKeys = new Set(Array.from(configGo.matchAll(/"(HOPRISM_[A-Z0-9_]+)"/g), (m) => m[1]));
  const internalOnlyKeys = new Set(["HOPRISM_IMAGE_VERSION"]);

  for (const key of configKeys) {
    if (internalOnlyKeys.has(key)) continue;
    assert.ok(deploymentGuide.includes(`\`${key}\``), `docs/guide/deployment.md is missing ${key}`);
  }

  for (const file of [
    ".env.example",
    "deploy/env.example",
    "compose.yaml",
    "deploy/docker-compose.yml",
  ]) {
    const content = read(file);
    for (const key of internalOnlyKeys) {
      assert.ok(!content.includes(key), `${file} must not expose internal variable ${key}`);
    }
  }
});
