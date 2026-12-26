import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  allowedNextVersions,
  compareLink,
  dockerTags,
  hasDocumentTarget,
  prepareEmbedWeb,
  promoteBody,
  releaseBody,
  verifyCiAcceptance,
} from "../../tools/release.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const requireFromWeb = createRequire(join(repoRoot, "apps/web/package.json"));
const yaml = requireFromWeb("yaml");

const englishNotes =
  "# Hoprism v0.1.0\n\nEnglish release description.\n\n[中文 ->](./v0.1.0-zh.md)\n\n---\n\n## Key Capabilities\n\n- Isolated multi-backend control.\n\nDownload `hoprism-docker-v0.1.0.zip`.\n";
const chineseNotes =
  "# Hoprism v0.1.0\n\n中文发布说明。\n\n[English ->](./v0.1.0-en.md)\n\n## 核心特性\n\n- 多后端隔离控制。\n";

function releaseNotesFixture(t, overrides = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hoprism-release-notes-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tools"));
  mkdirSync(join(root, "docs", "release-notes"), { recursive: true });
  cpSync(new URL("../../tools/release.mjs", import.meta.url), join(root, "tools", "release.mjs"));
  for (const [locale, content] of Object.entries({
    en: englishNotes,
    zh: chineseNotes,
    ...overrides,
  })) {
    if (content !== undefined) {
      writeFileSync(join(root, "docs", "release-notes", `v0.1.0-${locale}.md`), content);
    }
  }
  return (command, version = "0.1.0", previous = "v0.0.9") =>
    spawnSync(
      process.execPath,
      [
        join(root, "tools", "release.mjs"),
        command,
        "--version",
        version,
        ...(previous ? ["--previous", previous] : []),
      ],
      { cwd: root, encoding: "utf8", timeout: 10_000 },
    );
}

function versionSyncFixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hoprism-release-sync-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tools"));
  mkdirSync(join(root, "docs"));
  writeFileSync(
    join(root, "docs/README.md"),
    "[v0.1.0](release-notes/v0.1.0-en.md)\n[v0.1.0](release-notes/v0.1.0-zh.md)\n",
  );
  mkdirSync(join(root, "apps/api/cmd/hoprism-init"), { recursive: true });
  mkdirSync(join(root, "apps/api/internal/sysinfo"), { recursive: true });
  mkdirSync(join(root, "packages/api-contract"), { recursive: true });
  cpSync(new URL("../../tools/release.mjs", import.meta.url), join(root, "tools", "release.mjs"));
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "hoprism", private: true, version: "0.1.0" }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, "README.md"),
    "HOPRISM_IMAGE=zhiyingzzhou/hoprism:0.1.0\n# HOPRISM_IMAGE=ghcr.io/zhiyingzzhou/hoprism:0.1.0\nhoprism-docker-v0.1.0.zip\ndocs/release-notes/v0.1.0-en.md\n",
  );
  writeFileSync(
    join(root, "README.zh-CN.md"),
    "HOPRISM_IMAGE=zhiyingzzhou/hoprism:0.1.0\n# HOPRISM_IMAGE=ghcr.io/zhiyingzzhou/hoprism:0.1.0\nhoprism-docker-v0.1.0.zip\ndocs/release-notes/v0.1.0-zh.md\n",
  );
  writeFileSync(
    join(root, "Dockerfile"),
    "ARG HOPRISM_VERSION=v0.1.0\nARG HOPRISM_VERSION=v0.1.0\nARG HOPRISM_VERSION=v0.1.0\n",
  );
  writeFileSync(
    join(root, "apps/api/cmd/hoprism-init/main.go"),
    'package main\nvar ImageVersion = "v0.1.0"\n',
  );
  writeFileSync(
    join(root, "apps/api/internal/sysinfo/sysinfo.go"),
    'package sysinfo\nconst (\n\tdefaultVersion = "v0.1.0"\n)\n',
  );
  writeFileSync(
    join(root, "packages/api-contract/openapi.yaml"),
    "openapi: 3.0.3\ninfo:\n  title: Hoprism\n  version: 0.1.0\n",
  );
  return {
    root,
    run: (...args) =>
      spawnSync(process.execPath, [join(root, "tools", "release.mjs"), ...args], {
        cwd: root,
        encoding: "utf8",
        timeout: 10_000,
      }),
  };
}

for (const version of ["0.1.0", "v0.1.0", "0.1.0-rc.1", "v0.1.0-rc.2"]) {
  test(`generates English release notes and a tag-pinned Chinese link for ${version}`, (t) => {
    const run = releaseNotesFixture(t);
    const normalized = version.replace(/^v/, "");

    for (const command of ["notes", "release-body"]) {
      const result = run(command, version);
      assert.equal(result.status, 0, result.stderr || String(result.error));
      assert.equal(result.stderr, "");
      assert.ok(
        result.stdout.startsWith(
          `[简体中文](https://github.com/zhiyingzzhou/hoprism/blob/v${normalized}/docs/release-notes/v0.1.0-zh.md)\n\n`,
        ),
      );
      assert.match(result.stdout, /English release description\./);
      assert.ok(result.stdout.includes(`hoprism-docker-v${normalized}.zip`));
      assert.match(result.stdout, /## Key Capabilities\n\n- Isolated multi-backend control\./);
      assert.doesNotMatch(
        result.stdout,
        /中文发布说明|多后端隔离控制|^# Hoprism|\]\(\.\/|blob\/main\/|Docker 镜像/m,
      );
      assert.equal(result.stdout.match(/Full Changelog/g)?.length, 1);
      assert.ok(
        result.stdout.includes(
          `https://github.com/zhiyingzzhou/hoprism/compare/v0.0.9...v${normalized}`,
        ),
      );

      if (command === "release-body") {
        assert.match(result.stdout, /## Docker Images\n/);
        assert.deepEqual(
          [...result.stdout.matchAll(/^ {2}- `(.+)`$/gm)].map((match) => match[1]),
          [`zhiyingzzhou/hoprism:${normalized}`, `ghcr.io/zhiyingzzhou/hoprism:${normalized}`],
        );
      } else {
        assert.doesNotMatch(result.stdout, /Docker Images|ghcr\.io/);
      }
    }
  });
}

for (const [label, content] of [
  ["missing", undefined],
  ["empty", ""],
  ["whitespace", " \n\t\r\n"],
  ["title only", "# Hoprism v0.1.0\n"],
  ["headings only", "# Hoprism v0.1.0\n\n## Changes\n"],
  ["title and language link only", "# Hoprism v0.1.0\n\n[中文 ->](./v0.1.0-zh.md)"],
]) {
  test(`rejects ${label} English notes even when Chinese notes exist`, (t) => {
    const run = releaseNotesFixture(t, { en: content });
    for (const command of ["notes", "release-body"]) {
      const result = run(command);
      assert.equal(result.status, 1, result.stderr || String(result.error));
      assert.equal(result.stdout, "");
      assert.match(
        result.stderr,
        /Missing or empty release notes: docs\/release-notes\/v0\.1\.0-en\.md/,
      );
    }
  });
}

test("omits the Chinese link when no Chinese body is available", (t) => {
  for (const zh of [undefined, "", "# Hoprism v0.1.0\n"]) {
    const run = releaseNotesFixture(t, { zh });
    for (const command of ["notes", "release-body"]) {
      const result = run(command);
      assert.equal(result.status, 0, result.stderr || String(result.error));
      assert.ok(result.stdout.startsWith("English release description."));
      assert.doesNotMatch(result.stdout, /简体中文|\[中文|v0\.1\.0-zh\.md/);
    }
  }
});

test("handles CRLF notes and a language link at end of file", (t) => {
  const run = releaseNotesFixture(t, {
    en: "# Hoprism v0.1.0\r\n\r\nEnglish release description.\r\n\r\n[中文 ->](./v0.1.0-zh.md)",
  });
  const result = run("release-body");
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.match(result.stdout, /English release description\./);
  assert.doesNotMatch(result.stdout, /^# Hoprism|\]\(\.\//m);
});

test("allowedNextVersions supports standard patch, minor, and major transitions", () => {
  assert.deepEqual(allowedNextVersions("0.2.9"), ["0.2.10", "0.3.0", "1.0.0"]);
  assert.deepEqual(allowedNextVersions("0.2.10"), ["0.2.11", "0.3.0", "1.0.0"]);
  assert.deepEqual(allowedNextVersions("0.1.0"), ["0.1.1", "0.2.0", "1.0.0"]);
});

test("validate-version rejects malformed or zero RC versions", () => {
  for (const invalid of ["", "0.1", "0.1.0-rc.0", "0.1.0-alpha.1", "0.1.0-rc.01"]) {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, "tools/release.mjs"), "validate-version", invalid],
      { cwd: repoRoot, encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(result.status, 1, `Expected validate-version to reject "${invalid}"`);
  }
});

test("sync-version updates package.json, build files, and README references and detects drift", (t) => {
  const { root, run } = versionSyncFixture(t);

  const syncRes = run("sync-version", "0.1.1");
  assert.equal(syncRes.status, 0, syncRes.stderr);
  assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, "0.1.1");
  assert.equal(
    readFileSync(join(root, "docs/README.md"), "utf8"),
    "[v0.1.1](release-notes/v0.1.1-en.md)\n[v0.1.1](release-notes/v0.1.1-zh.md)\n",
  );
  assert.match(readFileSync(join(root, "README.md"), "utf8"), /zhiyingzzhou\/hoprism:0\.1\.1/);
  assert.match(readFileSync(join(root, "README.md"), "utf8"), /hoprism-docker-v0\.1\.1\.zip/);
  assert.match(
    readFileSync(join(root, "README.zh-CN.md"), "utf8"),
    /ghcr\.io\/zhiyingzzhou\/hoprism:0\.1\.1/,
  );
  assert.match(readFileSync(join(root, "Dockerfile"), "utf8"), /ARG HOPRISM_VERSION=v0\.1\.1/);
  assert.match(
    readFileSync(join(root, "apps/api/cmd/hoprism-init/main.go"), "utf8"),
    /ImageVersion = "v0\.1\.1"/,
  );
  assert.match(
    readFileSync(join(root, "apps/api/internal/sysinfo/sysinfo.go"), "utf8"),
    /defaultVersion\s*=\s*"v0\.1\.1"/,
  );
  assert.match(
    readFileSync(join(root, "packages/api-contract/openapi.yaml"), "utf8"),
    /version: 0\.1\.1/,
  );

  assert.equal(run("validate-package-versions", "0.1.1").status, 0);
  assert.equal(run("validate-package-versions", "0.1.1-rc.2").status, 0);
  assert.equal(run("sync-version", "0.1.1-rc.1").status, 1);

  writeFileSync(join(root, "README.md"), "HOPRISM_IMAGE=zhiyingzzhou/hoprism:0.1.0\n");
  const driftRes = run("validate-package-versions", "0.1.1");
  assert.equal(driftRes.status, 1);
  assert.match(driftRes.stderr, /README\.md/);
});

test("package-docker produces a version-pinned archive with deploy overlays", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hoprism-release-pkg-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tools"));
  mkdirSync(join(root, "deploy"));
  mkdirSync(join(root, "docs"));
  cpSync(new URL("../../tools/release.mjs", import.meta.url), join(root, "tools", "release.mjs"));
  cpSync(join(repoRoot, "tools", "upstreams.json"), join(root, "tools", "upstreams.json"));
  cpSync(join(repoRoot, "LICENSE"), join(root, "LICENSE"));
  cpSync(join(repoRoot, "NOTICE"), join(root, "NOTICE"));
  for (const path of [
    "docs/licenses",
    "apps/web/public/licenses",
    "apps/web/public/LICENSE-Clash-Verge-Rev.txt",
    "apps/web/public/LICENSE-zashboard.txt",
  ]) {
    cpSync(join(repoRoot, path), join(root, path), { recursive: true });
  }
  cpSync(join(repoRoot, "docs", "THIRD-PARTY.md"), join(root, "docs", "THIRD-PARTY.md"));
  for (const file of ["docker-compose.yml", "docker-compose.mihomo.yml", "env.example"]) {
    cpSync(join(repoRoot, "deploy", file), join(root, "deploy", file));
  }

  const pkgRes = spawnSync(
    process.execPath,
    [join(root, "tools/release.mjs"), "package-docker", "0.1.0-rc.1"],
    { cwd: root, encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(pkgRes.status, 0, pkgRes.stderr);

  const zipPath = join(root, "tmp/release/hoprism-docker-v0.1.0-rc.1.zip");
  assert.ok(existsSync(zipPath), "Expected packaged docker zip to exist");

  const listRes = spawnSync("unzip", ["-Z1", zipPath], { encoding: "utf8" });
  assert.equal(listRes.status, 0, listRes.stderr);
  const entries = listRes.stdout.trim().split(/\r?\n/);
  assert.ok(
    entries.every((entry) => entry.startsWith("hoprism-docker-v0.1.0-rc.1/")),
    `Expected single top-level directory, got: ${entries.join(", ")}`,
  );
  for (const expected of [
    "hoprism-docker-v0.1.0-rc.1/README.md",
    "hoprism-docker-v0.1.0-rc.1/docker-compose.yml",
    "hoprism-docker-v0.1.0-rc.1/docker-compose.mihomo.yml",
    "hoprism-docker-v0.1.0-rc.1/env.example",
    "hoprism-docker-v0.1.0-rc.1/LICENSE",
    "hoprism-docker-v0.1.0-rc.1/NOTICE",
    "hoprism-docker-v0.1.0-rc.1/THIRD-PARTY.md",
  ]) {
    assert.ok(entries.includes(expected), `Missing zip entry: ${expected}`);
  }
  assert.ok(
    entries.every((entry) => !entry.startsWith("hoprism-docker-v0.1.0-rc.1/deploy/")),
    `Expected no redundant deploy/ entries, got: ${entries.join(", ")}`,
  );
  const thirdPartyText = spawnSync(
    "unzip",
    ["-p", zipPath, "hoprism-docker-v0.1.0-rc.1/THIRD-PARTY.md"],
    { encoding: "utf8" },
  ).stdout;
  assert.match(thirdPartyText, /\]\(LICENSE\)/);
  assert.doesNotMatch(thirdPartyText, /\]\(\.\.\//);
  for (const [, target] of thirdPartyText.matchAll(/\]\((licenses\/[^)]+)\)/g)) {
    assert.ok(entries.includes(`hoprism-docker-v0.1.0-rc.1/${target}`), `Missing ${target}`);
  }

  const composeText = spawnSync(
    "unzip",
    ["-p", zipPath, "hoprism-docker-v0.1.0-rc.1/docker-compose.yml"],
    { encoding: "utf8" },
  ).stdout;
  const envText = spawnSync("unzip", ["-p", zipPath, "hoprism-docker-v0.1.0-rc.1/env.example"], {
    encoding: "utf8",
  }).stdout;
  const mihomoComposeText = spawnSync(
    "unzip",
    ["-p", zipPath, "hoprism-docker-v0.1.0-rc.1/docker-compose.mihomo.yml"],
    { encoding: "utf8" },
  ).stdout;
  const expectedMihomoTag = JSON.parse(readFileSync(join(repoRoot, "tools/upstreams.json"), "utf8"))
    .mihomo.tag;
  assert.match(composeText, /zhiyingzzhou\/hoprism:0\.1\.0-rc\.1/);
  assert.doesNotMatch(composeText, /:latest/);
  assert.match(envText, /zhiyingzzhou\/hoprism:0\.1\.0-rc\.1/);
  assert.match(envText, /ghcr\.io\/zhiyingzzhou\/hoprism:0\.1\.0-rc\.1/);
  assert.doesNotMatch(envText, /hoprism:latest/);
  assert.ok(mihomoComposeText.includes(`metacubex/mihomo:${expectedMihomoTag}`));
  assert.doesNotMatch(mihomoComposeText, /metacubex\/mihomo:latest/);
  assert.ok(envText.includes(`metacubex/mihomo:${expectedMihomoTag}`));
  assert.doesNotMatch(envText, /metacubex\/mihomo:latest/);
});

test("repository live version, release notes, workflows, and self-update contracts stay aligned", () => {
  const pkgVersion = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;
  const validateRes = spawnSync(
    process.execPath,
    [join(repoRoot, "tools/release.mjs"), "validate-package-versions", pkgVersion],
    { cwd: repoRoot, encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(validateRes.status, 0, validateRes.stderr);

  const bodyRes = spawnSync(
    process.execPath,
    [join(repoRoot, "tools/release.mjs"), "release-body", "--version", pkgVersion],
    { cwd: repoRoot, encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(bodyRes.status, 0, bodyRes.stderr);
  assert.match(bodyRes.stdout, /## Docker Images/);

  const releasePublish = readFileSync(
    join(repoRoot, ".github/workflows/release-publish.yml"),
    "utf8",
  );
  for (const snippet of [
    "Validate stable tag source",
    'git merge-base --is-ancestor "$TAG_SHA" "$MAIN_SHA"',
    "node tools/release.mjs prepare-embed-web --gzip",
    "go build -C apps/api -tags embedweb",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts literal shell variable in release-publish.yml
    'sha256sum "hoprism_${VERSION}_"*.tar.gz "hoprism-docker-v${VERSION}.zip" > checksums.txt && sha256sum -c checksums.txt',
    "fail_on_unmatched_files: true",
    "ghcr.io",
    "secrets.DOCKERHUB_USERNAME",
  ]) {
    assert.ok(releasePublish.includes(snippet), `release-publish.yml missing snippet: ${snippet}`);
  }
  assert.match(releasePublish, /uses:\s*softprops\/action-gh-release@[0-9a-f]{40}/);

  const dockerfile = readFileSync(join(repoRoot, "Dockerfile"), "utf8");
  for (const snippet of [
    "FROM --platform=$BUILDPLATFORM",
    'ENTRYPOINT ["/usr/local/bin/hoprism-init"]',
    "HOPRISM_SELF_UPDATE_ENABLED=true",
    "USER 65532:65532",
  ]) {
    assert.ok(dockerfile.includes(snippet), `Dockerfile missing contract snippet: ${snippet}`);
  }
  assert.equal(
    dockerfile.includes("/usr/share/hoprism/web/"),
    false,
    "Dockerfile must not duplicate web assets alongside embedded assets",
  );
});

test("promotion body identifies the release and its candidate", () => {
  const body = promoteBody({ version: "0.2.0", rc: "1", branch: "release/v0.2.0" });
  assert.match(body, /## Release v0\.2\.0/);
  assert.match(body, /`v0\.2\.0-rc\.1`/);
});

test("dockerTags enforces monotonic channel tags across older and newer releases", () => {
  assert.deepEqual(dockerTags("0.1.0", { existingTags: ["v0.1.0", "v0.2.0"] }), [
    "zhiyingzzhou/hoprism:0.1.0",
    "zhiyingzzhou/hoprism:0.1",
    "ghcr.io/zhiyingzzhou/hoprism:0.1.0",
    "ghcr.io/zhiyingzzhou/hoprism:0.1",
  ]);
  assert.deepEqual(dockerTags("0.1.0", { existingTags: ["v0.1.0", "v0.1.1"] }), [
    "zhiyingzzhou/hoprism:0.1.0",
    "ghcr.io/zhiyingzzhou/hoprism:0.1.0",
  ]);
  assert.deepEqual(dockerTags("0.2.0-rc.1", { existingTags: ["v0.2.0-rc.1", "v0.2.0-rc.2"] }), [
    "zhiyingzzhou/hoprism:0.2.0-rc.1",
    "ghcr.io/zhiyingzzhou/hoprism:0.2.0-rc.1",
  ]);
  assert.deepEqual(dockerTags("0.2.0-rc.1", { existingTags: ["v0.2.0-rc.1", "v0.2.0"] }), [
    "zhiyingzzhou/hoprism:0.2.0-rc.1",
    "ghcr.io/zhiyingzzhou/hoprism:0.2.0-rc.1",
  ]);
});

test("prepareEmbedWeb validates required assets and supports gzip precompression", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hoprism-embed-web-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "apps/web/dist/assets"), { recursive: true });
  writeFileSync(
    join(root, "apps/web/dist/index.html"),
    '<!doctype html><html><script type="module" src="/assets/index-abc.js"></script></html>',
  );
  writeFileSync(join(root, "apps/web/dist/sw.js"), "self.addEventListener('fetch', () => {});");
  writeFileSync(join(root, "apps/web/dist/assets/index-abc.js"), "console.log('hoprism');");

  prepareEmbedWeb({ rootDir: root, gzip: true });
  const embedDir = join(root, "apps/api/internal/webui/dist");
  assert.ok(existsSync(join(embedDir, "index.html")));
  assert.ok(existsSync(join(embedDir, "sw.js")));
  assert.ok(existsSync(join(embedDir, "assets/index-abc.js.gz")));
  assert.equal(existsSync(join(embedDir, "assets/index-abc.js")), false);
});

test("all relative Markdown file links resolve cleanly in-repo", () => {
  const mdFiles = [
    join(repoRoot, "README.md"),
    join(repoRoot, "README.zh-CN.md"),
    join(repoRoot, "CONTRIBUTING.md"),
  ];
  const walkDocs = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walkDocs(full);
      else if (entry.name.endsWith(".md")) mdFiles.push(full);
    }
  };
  walkDocs(join(repoRoot, "docs"));

  const missing = [];
  for (const file of mdFiles) {
    const content = readFileSync(file, "utf8");
    for (const match of content.matchAll(/\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
      const target = match[1];
      if (/^(?:https?:|mailto:|data:)/i.test(target) || target.startsWith("<")) continue;
      const resolved = resolve(dirname(file), target);
      if (!hasDocumentTarget(repoRoot, resolved)) {
        missing.push(`${file.slice(repoRoot.length + 1)} -> ${target}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("Playwright lists point to existing suites and keep timing tests out of smoke runs", () => {
  const browser = join(repoRoot, "tests/browser");
  const specs = new Set();
  for (const list of ["smoke.txt", "performance.txt"]) {
    const files = readFileSync(join(browser, list), "utf8").trim().split(/\s+/);
    for (const file of files) {
      assert.match(file, /\.(spec|compat)\.mjs$/);
      assert.ok(existsSync(join(browser, file)), `${list} references missing ${file}`);
      assert.ok(!specs.has(file), `Repeated browser suite: ${file}`);
      specs.add(file);
    }
  }
});

test("GitHub workflows gate releases on the exact commit and full acceptance", () => {
  const workflow = (file) =>
    yaml.parse(readFileSync(join(repoRoot, ".github/workflows", file), "utf8"));
  const ci = workflow("ci.yml");
  for (const [file, requiredJobs] of Object.entries({
    "ci.yml": ["quality", "deployment", "acceptance"],
    "security-scan.yml": ["govulncheck", "pnpm-audit", "image-scan"],
  })) {
    const doc = file === "ci.yml" ? ci : workflow(file);
    for (const event of ["pull_request", "push"]) {
      const branches = doc.on[event]?.branches ?? [];
      for (const branch of ["main", "release/**"]) {
        assert.ok(branches.includes(branch), `${file} ${event} must cover ${branch}`);
      }
    }
    for (const id of requiredJobs) assert.ok(doc.jobs[id], `${file} missing job ${id}`);
  }

  const publish = workflow("release-publish.yml").jobs;
  assert.ok(Object.hasOwn(ci.on, "workflow_call"));
  assert.equal(publish.quality?.uses, "./.github/workflows/ci.yml");
  assert.ok(publish["build-artifacts"].needs.includes("quality"));
  assert.deepEqual(
    new Set(Object.keys(publish.metadata.outputs)),
    new Set(["version", "is-stable", "commit", "build-time"]),
  );
  const commands = (job) => job.steps.map((step) => step.run).join("\n");
  const maintainer = commands(workflow("maintainer-release.yml").jobs.release);
  assert.match(commands(publish.metadata), /tools\/release\.mjs verify-ci .*--commit "\$TAG_SHA"/);
  assert.match(maintainer, /tools\/release\.mjs verify-ci .*--commit "\$HEAD_SHA"/);
  assert.match(maintainer, /RC_SHA="\$\(git rev-parse "\$\{RC_TAG\}\^\{commit\}"\)"/);
  assert.match(maintainer, /node tools\/release\.mjs promote-body/);
  assert.match(maintainer, /bash tools\/verify-rc\.sh/);
  assert.match(commands(publish.metadata), /validate-notes/);
  assert.match(commands(publish.metadata), /sign-release\.mjs --check/);
  assert.match(commands(publish.metadata), /bash tools\/verify-rc\.sh/);
  assert.match(commands(publish.docker), /imagetools inspect/);
});

test("verifyCiAcceptance binds to ci.yml latest run and handles missing, running, failed, and rerun-passed states", async () => {
  const sha = "5ebef28aefa2459d02fb6cecc2579365f550656f";
  const makeFetch =
    (runs, jobsByRun = {}) =>
    async (url) => {
      if (url.includes("/actions/workflows/ci.yml/runs")) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { workflow_runs: runs };
          },
        };
      }
      const match = /\/actions\/runs\/(\d+)\/jobs/.exec(url);
      if (match) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { jobs: jobsByRun[match[1]] ?? [] };
          },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

  // 1. Missing run (no CI triggered yet for new sync-version commit)
  await assert.rejects(
    verifyCiAcceptance({ commit: sha, fetchImpl: makeFetch([]) }),
    /no ci\.yml workflow run/i,
  );

  // 2. Latest run still in progress
  await assert.rejects(
    verifyCiAcceptance({
      commit: sha,
      fetchImpl: makeFetch([
        {
          id: 10,
          run_number: 1,
          status: "in_progress",
          conclusion: null,
          html_url: "https://example.invalid/10",
        },
      ]),
    }),
    /still in_progress/i,
  );

  // 3. Latest rerun failed even though earlier run succeeded
  await assert.rejects(
    verifyCiAcceptance({
      commit: sha,
      fetchImpl: makeFetch([
        {
          id: 10,
          run_number: 1,
          status: "completed",
          conclusion: "success",
          html_url: "https://example.invalid/10",
        },
        {
          id: 11,
          run_number: 2,
          status: "completed",
          conclusion: "failure",
          html_url: "https://example.invalid/11",
        },
      ]),
    }),
    /run #2.*concluded failure/i,
  );

  // 4. Completed success but missing acceptance job
  await assert.rejects(
    verifyCiAcceptance({
      commit: sha,
      fetchImpl: makeFetch(
        [
          {
            id: 12,
            run_number: 3,
            status: "completed",
            conclusion: "success",
            html_url: "https://example.invalid/12",
          },
        ],
        { 12: [{ name: "quality", status: "completed", conclusion: "success" }] },
      ),
    }),
    /missing passing "acceptance" job/i,
  );

  // 5. Polls from running to passed rerun when waitSeconds > 0
  let polls = 0;
  const run = await verifyCiAcceptance({
    commit: sha,
    waitSeconds: 5,
    pollIntervalMs: 1,
    sleep: async () => {},
    fetchImpl: async (url) => {
      polls += 1;
      if (polls === 1) {
        return makeFetch([{ id: 13, run_number: 4, status: "queued", conclusion: null }])(url);
      }
      return makeFetch(
        [
          { id: 15, run_number: 6, status: "completed", conclusion: "cancelled" },
          {
            id: 14,
            run_number: 5,
            status: "completed",
            conclusion: "failure",
            event: "workflow_dispatch",
          },
          { id: 12, run_number: 3, status: "completed", conclusion: "failure" },
          {
            id: 13,
            run_number: 4,
            status: "completed",
            conclusion: "success",
            html_url: "https://example.invalid/13",
          },
        ],
        {
          13: [
            { name: "quality", status: "completed", conclusion: "success" },
            { name: "acceptance", status: "completed", conclusion: "success" },
            { name: "deployment", status: "completed", conclusion: "success" },
          ],
        },
      )(url);
    },
  });
  assert.equal(run.id, 13);
});

test("initial release notes omit the changelog when there is no comparison", (t) => {
  const run = releaseNotesFixture(t);
  for (const command of ["notes", "release-body"]) {
    for (const previous of ["", "0.1.0", "v0.1.0"]) {
      const result = run(command, "0.1.0", previous);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /English release description/);
      assert.doesNotMatch(result.stdout, /Full Changelog|\/compare\/|\/releases\/tag\//);
    }
  }
});

test("release notes only advertise immutable version tags", () => {
  const body = releaseBody("0.1.0", "v0.1.0");
  assert.deepEqual(
    [...body.matchAll(/^ {2}- `(.+)`$/gm)].map((match) => match[1]),
    ["zhiyingzzhou/hoprism:0.1.0", "ghcr.io/zhiyingzzhou/hoprism:0.1.0"],
  );
  assert.equal(compareLink("v0.1.0", "0.1.0"), "");
});

test("v0.1.1 candidate and stable notes use the exact ZIP, language link and image tags", () => {
  for (const version of ["0.1.1-rc.1", "0.1.1"]) {
    const body = releaseBody(version, "v0.1.0");
    assert.ok(body.includes(`/blob/v${version}/docs/release-notes/v0.1.1-zh.md`));
    assert.ok(body.includes(`/releases/download/v${version}/hoprism-docker-v${version}.zip`));
    assert.deepEqual(body.match(/hoprism-docker-v[\w.-]+\.zip/g), [
      `hoprism-docker-v${version}.zip`,
    ]);
    assert.deepEqual(body.match(/(?:ghcr\.io\/)?zhiyingzzhou\/hoprism:[\w.-]+/g), [
      `zhiyingzzhou/hoprism:${version}`,
      `ghcr.io/zhiyingzzhou/hoprism:${version}`,
    ]);
    assert.equal(body.includes("Pre-release"), version.includes("-rc."));
  }
  for (const lang of ["zh", "en"]) {
    const notes = readFileSync(join(repoRoot, `docs/release-notes/v0.1.1-${lang}.md`), "utf8");
    assert.doesNotMatch(notes, /hoprism:0\.1\.1|hoprism-docker-v0\.1\.1\.zip/);
  }
});

test("security scan acceptance requires every scan for the tagged commit", async () => {
  const commit = "1234567890abcdef";
  const jobs = ["govulncheck", "pnpm-audit", "image-scan"].map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
  }));
  const fetchImpl = async (url) => {
    if (url.endsWith("/runs/21/jobs?per_page=100")) return Response.json({ jobs });
    assert.match(url, /security-scan\.yml\/runs/);
    assert.equal(new URL(url).searchParams.get("head_sha"), commit);
    return Response.json({
      workflow_runs: [{ id: 21, status: "completed", conclusion: "success", event: "push" }],
    });
  };
  const verify = (options = {}) =>
    verifyCiAcceptance({ commit, workflow: "security-scan.yml", fetchImpl, ...options });
  assert.equal((await verify()).id, 21);

  const imageScan = jobs.at(-1);
  for (const status of ["queued", "in_progress"]) {
    Object.assign(imageScan, { status, conclusion: null });
    await assert.rejects(verify(), /missing passing "image-scan"/);
    const run = await verify({
      waitSeconds: 5,
      sleep: async () => Object.assign(imageScan, { status: "completed", conclusion: "success" }),
    });
    assert.equal(run.id, 21);
  }
  const noRetry = { waitSeconds: 5, sleep: async () => assert.fail("unexpected retry") };
  imageScan.conclusion = "failure";
  await assert.rejects(verify(noRetry), /missing passing "image-scan"/);
  jobs.pop();
  await assert.rejects(verify(noRetry), /missing passing "image-scan"/);
});

test("release signing validates key pairs and detects tampered public downloads", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hoprism-sign-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pair = generateKeyPairSync("ed25519");
  const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
  const publicKey = Buffer.from(pair.publicKey.export({ format: "jwk" }).x, "base64url").toString(
    "base64",
  );
  const run = (args, privateKey) =>
    spawnSync(process.execPath, [join(repoRoot, "tools/sign-release.mjs"), ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { HOPRISM_RELEASE_PUBLIC_KEY: publicKey, HOPRISM_RELEASE_PRIVATE_KEY: privateKey },
    });
  assert.match(run([]).stderr, /Usage/);
  assert.match(run(["--verify"]).stderr, /Usage/);
  assert.match(run(["--check", "extra"]).stderr, /Usage/);
  assert.match(run(["--check"]).stderr, /PRIVATE_KEY/);
  const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
  assert.match(run(["--check"], other).stderr, /key mismatch/);
  assert.equal(run(["--check"], pem).status, 0);
  assert.deepEqual(readdirSync(dir), []);
  const manifest = join(dir, "checksums.txt");
  writeFileSync(manifest, `${"a".repeat(64)}  hoprism-docker-v0.1.0.zip\n`);
  assert.equal(run([manifest], pem).status, 0);
  assert.equal(readFileSync(`${manifest}.sig`).length, 64);
  assert.equal(run(["--verify", manifest]).status, 0);
  writeFileSync(manifest, "changed");
  assert.match(run(["--verify", manifest]).stderr, /Invalid release signature/);
});
