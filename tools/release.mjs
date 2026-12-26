#!/usr/bin/env node
/**
 * Release management helper for Hoprism.
 *
 * Used by maintainer-release.yml, release-publish.yml, and local release verification.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryOwner = "zhiyingzzhou";
const repositoryName = "hoprism";
const githubRepository = `${repositoryOwner}/${repositoryName}`;
const githubBaseUrl = `https://github.com/${githubRepository}`;
const dockerHubImage = `${repositoryOwner}/${repositoryName}`;
const ghcrImage = `ghcr.io/${githubRepository}`;
const firstStableVersion = "0.1.0";
const latestTag = "latest";
const rcTag = "rc";
const defaultDockerHubImage = `${dockerHubImage}:${latestTag}`;
const defaultGhcrImage = `${ghcrImage}:${latestTag}`;
const versionPattern = /^v?(?<version>\d+\.\d+\.\d+(?:-rc\.(?<rc>[1-9]\d*))?)$/;
const stablePattern = /^v?\d+\.\d+\.\d+$/;
const packagePaths = ["package.json"];
const readmeDockerImagePaths = ["README.md", "README.zh-CN.md"];
const readmeDockerImages = [dockerHubImage, ghcrImage];

function usage() {
  console.log(`Usage:
  node tools/release.mjs validate-version <version>
  node tools/release.mjs validate-package-versions <version>
  node tools/release.mjs validate-next-version <version>
  node tools/release.mjs validate-notes <version>
  node tools/release.mjs sync-version <version>
  node tools/release.mjs prepare-embed-web [--gzip]
  node tools/release.mjs notes --version <version> [--previous <tag>]
  node tools/release.mjs promote-body --version <version> --rc <rc> --branch <branch>
  node tools/release.mjs docker-tags <version> [--existing-tags <csv> | --existing-tags-file <path>]
  node tools/release.mjs third-party --version <version> [--output-dir <directory>]
  node tools/release.mjs package-docker <version>
  node tools/release.mjs release-body --version <version> [--previous <tag>]
  node tools/release.mjs verify-ci --commit <sha> [--repository <owner/repo>] [--workflow <file>] [--wait-seconds <n>]`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value.startsWith("--")) {
      const key = value.slice(2);
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        index += 1;
      }
    } else {
      args._.push(value);
    }
  }
  return args;
}

function normalizeVersion(rawVersion) {
  const match = versionPattern.exec(rawVersion ?? "");
  if (!match?.groups?.version) {
    fail(
      `Invalid version "${rawVersion}". Expected ${firstStableVersion} or v${firstStableVersion}, with optional -rc.N (N >= 1).`,
    );
  }
  return match.groups.version;
}

function isStableVersion(version) {
  return stablePattern.test(version);
}

function majorMinor(version) {
  const [major, minor] = version.split(".");
  return `${major}.${minor}`;
}

function versionParts(version) {
  const [major, minor, patch] = version.split(".").map((part) => Number.parseInt(part, 10));
  return { major, minor, patch };
}

function runGit(args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function escapedRegExp(source) {
  return source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readmeDockerTagPattern(image) {
  return new RegExp(
    `(?<![A-Za-z0-9./_-])${escapedRegExp(image)}:(?<version>\\d+\\.\\d+\\.\\d+)`,
    "g",
  );
}

function latestStableTag() {
  const output = runGit(["tag", "--list", "v[0-9]*.[0-9]*.[0-9]*", "--sort=-v:refname"]);
  return output
    .split(/\r?\n/)
    .map((tag) => tag.trim())
    .find((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
}

export function allowedNextVersions(previousVersion) {
  const { major, minor, patch } = versionParts(previousVersion);
  return [`${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`];
}

function validateNextVersion(rawVersion) {
  const version = normalizeVersion(rawVersion);
  if (!isStableVersion(version)) {
    fail(
      "Release prepare only accepts stable versions. Create RC tags from an existing release branch instead.",
    );
  }

  const latestTag = latestStableTag();
  if (!latestTag) {
    if (version !== firstStableVersion) {
      fail(`First stable release must be ${firstStableVersion}; got ${version}.`);
    }
    console.log(version);
    return version;
  }

  const previousVersion = normalizeVersion(latestTag);
  const allowed = allowedNextVersions(previousVersion);
  if (!allowed.includes(version)) {
    fail(
      `Invalid next release ${version}. Latest stable is ${latestTag}; allowed next versions: ${allowed.join(", ")}.`,
    );
  }

  console.log(version);
  return version;
}

function syncVersion(rawVersion) {
  const version = normalizeVersion(rawVersion);
  if (!isStableVersion(version)) {
    fail(
      "Package versions must stay on the stable SemVer value. Do not sync an RC suffix into package.json.",
    );
  }

  for (const relativePath of packagePaths) {
    const path = join(repoRoot, relativePath);
    const packageJson = readJson(path);
    packageJson.version = version;
    writeFileSync(path, `${JSON.stringify(packageJson, null, 2)}\n`);
  }

  syncReadmeDockerImageVersions(version);
  syncReadmeReleaseRefs(version);
  syncBuildVersions(version);

  console.log(`Synced workspace versions, build metadata, and README references to ${version}.`);
}

function syncReadmeReleaseRefs(version) {
  const index = join(repoRoot, "docs/README.md");
  writeFileSync(
    index,
    readFileSync(index, "utf8").replace(/^.*\]\(release-notes\/v.*$/gm, (line) =>
      line.replace(/v\d+\.\d+\.\d+/g, `v${version}`),
    ),
  );
  for (const relativePath of readmeDockerImagePaths) {
    const path = join(repoRoot, relativePath);
    let content = readFileSync(path, "utf8");
    content = content
      .replace(/hoprism-docker-v\d+\.\d+\.\d+\.zip/g, `hoprism-docker-v${version}.zip`)
      .replace(/hoprism-docker-v\d+\.\d+\.\d+(?![.\w])/g, `hoprism-docker-v${version}`)
      .replace(
        /(\[`v)\d+\.\d+\.\d+(`[^\]]*\]\(docs\/release-notes\/v)\d+\.\d+\.\d+-(en|zh)\.md\)/g,
        `$1${version}$2${version}-$3.md)`,
      )
      .replace(
        /docs\/release-notes\/v\d+\.\d+\.\d+-(en|zh)\.md/g,
        `docs/release-notes/v${version}-$1.md`,
      );
    writeFileSync(path, content);
  }
}

function syncBuildVersions(version) {
  const versionUpdates = [
    {
      path: "Dockerfile",
      pattern: /^(ARG HOPRISM_VERSION=)v?\d+\.\d+\.\d+$/gm,
      replacement: `$1v${version}`,
    },
    {
      path: "apps/api/cmd/hoprism-init/main.go",
      pattern: /^(var ImageVersion = )"v?\d+\.\d+\.\d+"$/m,
      replacement: `$1"v${version}"`,
    },
    {
      path: "apps/api/internal/sysinfo/sysinfo.go",
      pattern: /^(\s*defaultVersion\s*=\s*)"v?\d+\.\d+\.\d+"$/m,
      replacement: `$1"v${version}"`,
    },
    {
      path: "packages/api-contract/openapi.yaml",
      pattern: /^(\s*version:\s*)\d+\.\d+\.\d+$/m,
      replacement: `$1${version}`,
    },
  ];
  for (const item of versionUpdates) {
    const fullPath = join(repoRoot, item.path);
    const content = readFileSync(fullPath, "utf8");
    if (!item.pattern.test(content)) {
      fail(`${item.path} must include a version declaration matching ${item.pattern}`);
    }
    writeFileSync(fullPath, content.replace(item.pattern, item.replacement));
  }
}

function syncReadmeDockerImageVersions(version) {
  for (const relativePath of readmeDockerImagePaths) {
    const path = join(repoRoot, relativePath);
    let content = readFileSync(path, "utf8");

    for (const image of readmeDockerImages) {
      const pattern = readmeDockerTagPattern(image);
      const matches = [...content.matchAll(pattern)];
      if (matches.length === 0) {
        fail(`${relativePath} must include a pinned ${image}:x.y.z Docker image example.`);
      }
      content = content.replace(pattern, `${image}:${version}`);
    }

    writeFileSync(path, content);
  }
}

function validatePackageVersions(rawVersion) {
  const version = normalizeVersion(rawVersion);
  const packageVersion = version.replace(/-rc\.\d+$/, "");
  const mismatches = [];

  for (const relativePath of packagePaths) {
    const path = join(repoRoot, relativePath);
    const actual = readJson(path).version;
    if (actual !== packageVersion) {
      mismatches.push(`${relativePath}: expected ${packageVersion}, got ${actual}`);
    }
  }
  mismatches.push(...validateReadmeDockerImageVersions(packageVersion));
  mismatches.push(...validateReadmeReleaseRefs(packageVersion));
  mismatches.push(...validateBuildVersions(packageVersion));

  if (mismatches.length > 0) {
    fail(
      `Workspace versions and release references must match the release tag:\n${mismatches.join("\n")}`,
    );
  }

  console.log(packageVersion);
  return packageVersion;
}

function validateReadmeReleaseRefs(version) {
  const mismatches = [];
  for (const relativePath of [...readmeDockerImagePaths, "docs/README.md"]) {
    const content = readFileSync(join(repoRoot, relativePath), "utf8");
    for (const m of content.matchAll(/hoprism-docker-v(\d+\.\d+\.\d+)/g)) {
      if (m[1] !== version) {
        mismatches.push(`${relativePath}: archive ref expected ${version}, got ${m[1]}`);
      }
    }
    const noteMatches = [
      ...content.matchAll(/(?:docs\/)?release-notes\/v(\d+\.\d+\.\d+)-(?:en|zh)\.md/g),
    ];
    if (noteMatches.length === 0) {
      mismatches.push(`${relativePath}: release-notes ref expected ${version}, got none`);
    }
    for (const m of noteMatches) {
      if (m[1] !== version) {
        mismatches.push(`${relativePath}: release-notes ref expected ${version}, got ${m[1]}`);
      }
    }
  }
  return mismatches;
}

function validateBuildVersions(version) {
  const mismatches = [];
  const checks = [
    { path: "Dockerfile", pattern: /^ARG HOPRISM_VERSION=v?(\d+\.\d+\.\d+)$/gm, expected: version },
    {
      path: "apps/api/cmd/hoprism-init/main.go",
      pattern: /^var ImageVersion = "v?(\d+\.\d+\.\d+)"$/gm,
      expected: version,
    },
    {
      path: "apps/api/internal/sysinfo/sysinfo.go",
      pattern: /^\s*defaultVersion\s*=\s*"v?(\d+\.\d+\.\d+)"$/gm,
      expected: version,
    },
    {
      path: "packages/api-contract/openapi.yaml",
      pattern: /^\s*version:\s*(\d+\.\d+\.\d+)$/gm,
      expected: version,
    },
  ];
  for (const check of checks) {
    const fullPath = join(repoRoot, check.path);
    if (!existsSync(fullPath)) {
      mismatches.push(`${check.path}: missing file`);
      continue;
    }
    const content = readFileSync(fullPath, "utf8");
    const matches = [...content.matchAll(check.pattern)];
    if (matches.length === 0) {
      mismatches.push(`${check.path}: missing version declaration`);
      continue;
    }
    for (const match of matches) {
      if (match[1] !== check.expected) {
        mismatches.push(`${check.path}: expected ${check.expected}, got ${match[1]}`);
      }
    }
  }
  return mismatches;
}

function validateReadmeDockerImageVersions(version) {
  const mismatches = [];

  for (const relativePath of readmeDockerImagePaths) {
    const content = readFileSync(join(repoRoot, relativePath), "utf8");

    for (const image of readmeDockerImages) {
      const matches = [...content.matchAll(readmeDockerTagPattern(image))];
      if (matches.length === 0) {
        mismatches.push(`${relativePath}: missing pinned ${image}:x.y.z Docker image example`);
        continue;
      }

      for (const match of matches) {
        const actual = match.groups?.version;
        if (actual !== version) {
          mismatches.push(`${relativePath}: ${image} expected ${version}, got ${actual}`);
        }
      }
    }
  }

  return mismatches;
}

export function compareLink(previous, version) {
  const tag = `v${normalizeVersion(version)}`;
  let baseline = typeof previous === "string" ? previous.trim() : "";
  if (!baseline) {
    try {
      baseline = runGit([
        "describe",
        "--tags",
        "--abbrev=0",
        "--match",
        "v[0-9]*.[0-9]*.[0-9]*",
        "--exclude",
        "*-rc.*",
        "HEAD^",
      ]);
    } catch {
      return "";
    }
  }
  if (!baseline || /-rc\./.test(baseline) || baseline === tag || baseline === tag.slice(1))
    return "";
  return `${githubBaseUrl}/compare/${baseline}...${tag}`;
}

function changelogSection(previous, version, level) {
  const link = compareLink(previous, version);
  return link ? [`${level} Full Changelog`, "", `- ${link}`, ""] : [];
}

function releaseNotesSection(rawVersion, locale) {
  const version = normalizeVersion(rawVersion);
  const stableVersion = version.replace(/-rc\.\d+$/, "");
  const notesPath = join(repoRoot, "docs", "release-notes", `v${stableVersion}-${locale}.md`);
  if (!existsSync(notesPath)) {
    return "";
  }

  const content = readFileSync(notesPath, "utf8").trim();
  const body = content
    .replaceAll(`hoprism-docker-v${stableVersion}.zip`, `hoprism-docker-v${version}.zip`)
    .replace(/^# [^\r\n]+(?:\r?\n+|$)/, "")
    .replace(
      /^\[(?:English|中文) ->\]\(\.\/v[0-9]+\.[0-9]+\.[0-9]+-(?:en|zh)\.md\)(?:\r?\n+|$)/m,
      "",
    )
    .trim();
  return body.replace(/^#{1,6}\s+.*$/gm, "").trim() ? body : "";
}

function markdownNotes(rawVersion, previous, options = {}) {
  const version = normalizeVersion(rawVersion);
  const stableVersion = version.replace(/-rc\.\d+$/, "");
  const notes = releaseNotesSection(version, "en");
  const includeFullChangelog = options.includeFullChangelog ?? true;
  const lines = [];

  if (!notes) {
    fail(`Missing or empty release notes: docs/release-notes/v${stableVersion}-en.md`);
  }

  if (releaseNotesSection(version, "zh")) {
    // Pin the Chinese notes link to the release tag so RC and historical releases resolve cleanly.
    lines.push(
      `[简体中文](${githubBaseUrl}/blob/v${version}/docs/release-notes/v${stableVersion}-zh.md)`,
      "",
    );
  }
  if (version !== stableVersion) {
    lines.push(`> **Pre-release v${version}**`, "");
  }
  lines.push(notes, "");

  if (includeFullChangelog) {
    lines.push(...changelogSection(previous, version, "###"));
  }
  return lines.join("\n");
}

function parseSemver(rawVersion) {
  const match = versionPattern.exec(rawVersion ?? "");
  if (!match?.groups?.version) return null;
  const normalized = match.groups.version;
  const [core, pre] = normalized.split("-");
  const [major, minor, patch] = core.split(".").map((part) => Number.parseInt(part, 10));
  const rc = pre ? Number.parseInt(pre.slice(3), 10) : 0;
  return { version: normalized, major, minor, patch, rc };
}

export function compareSemver(leftRaw, rightRaw) {
  const left = parseSemver(leftRaw);
  const right = parseSemver(rightRaw);
  if (!left || !right) {
    throw new Error(`Invalid SemVer comparison: "${leftRaw}" vs "${rightRaw}"`);
  }
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  if (left.rc === 0 && right.rc === 0) return 0;
  if (left.rc === 0) return 1;
  if (right.rc === 0) return -1;
  return left.rc - right.rc;
}

function parseExistingTags(options = {}) {
  const rawList = [];
  if (Array.isArray(options.existingTags)) {
    rawList.push(...options.existingTags);
  }
  if (typeof options.existingTagsCsv === "string") {
    rawList.push(...options.existingTagsCsv.split(/[\s,]+/));
  }
  if (typeof options.existingTagsFile === "string") {
    rawList.push(...readFileSync(options.existingTagsFile, "utf8").split(/\r?\n/));
  }
  return rawList
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => parseSemver(item))
    .filter(Boolean);
}

export function dockerTags(rawVersion, options = {}) {
  const version = normalizeVersion(rawVersion);
  const current = parseSemver(version);
  const existing = parseExistingTags(options);
  const tags = [];

  if (isStableVersion(version)) {
    const hasNewerStable = existing.some(
      (tag) => tag.rc === 0 && compareSemver(tag.version, current.version) > 0,
    );
    const hasNewerInMinor = existing.some(
      (tag) =>
        tag.rc === 0 &&
        tag.major === current.major &&
        tag.minor === current.minor &&
        compareSemver(tag.version, current.version) > 0,
    );
    tags.push(`${dockerHubImage}:${version}`);
    if (!hasNewerInMinor) tags.push(`${dockerHubImage}:${majorMinor(version)}`);
    if (!hasNewerStable) tags.push(`${dockerHubImage}:${latestTag}`);
    tags.push(`${ghcrImage}:${version}`);
    if (!hasNewerInMinor) tags.push(`${ghcrImage}:${majorMinor(version)}`);
    if (!hasNewerStable) tags.push(`${ghcrImage}:${latestTag}`);
  } else {
    const hasNewerRelease = existing.some((tag) => compareSemver(tag.version, current.version) > 0);
    tags.push(`${dockerHubImage}:${version}`);
    if (!hasNewerRelease) tags.push(`${dockerHubImage}:${rcTag}`);
    tags.push(`${ghcrImage}:${version}`);
    if (!hasNewerRelease) tags.push(`${ghcrImage}:${rcTag}`);
  }

  return tags;
}

export function promoteBody({ version: rawVersion, rc: rawRc, branch }) {
  const version = normalizeVersion(rawVersion);
  if (!isStableVersion(version)) {
    fail(`Promote version must be stable SemVer; got ${version}`);
  }
  const rcNumber = String(rawRc ?? "").trim();
  if (!/^[1-9]\d*$/.test(rcNumber)) {
    fail(`Promote requires a positive RC number; got "${rawRc}"`);
  }
  const releaseBranch = String(branch ?? "").trim() || `release/v${version}`;
  const rcTagName = `v${version}-rc.${rcNumber}`;
  return [
    `## Release v${version}`,
    "",
    `This PR promotes \`${releaseBranch}\` to \`main\` after RC validation.`,
    "",
    "Validated RC:",
    `- \`${rcTagName}\``,
    "",
    "Checklist:",
    `- [ ] The \`${releaseBranch}\` -> \`main\` PR CI and Security Scan checks are green`,
    `- [ ] \`${rcTagName}\` Docker Hub and GHCR multi-arch images have been tested`,
    `- [ ] \`hoprism-docker-${rcTagName}.zip\` deployment package has been checked`,
    "- [ ] In-app self-update binaries and `checksums.txt` have been verified",
    "",
  ].join("\n");
}

export function hasDocumentTarget(root, path) {
  if (!existsSync(path)) return false;
  if (!statSync(path).isDirectory()) return true;
  if (existsSync(join(root, ".git")))
    return execFileSync("git", ["ls-files", "-z", "--", relative(root, path)], {
      cwd: root,
      encoding: "utf8",
    })
      .split("\0")
      .some((name) => name && existsSync(join(root, name)));
  return readdirSync(path, { withFileTypes: true }).some(
    (entry) =>
      entry.isFile() || (entry.isDirectory() && hasDocumentTarget(root, join(path, entry.name))),
  );
}

export function renderReleaseThirdParty(rawVersion, rootDir = repoRoot) {
  const version = normalizeVersion(rawVersion);
  const tag = `v${version}`;

  const source = readFileSync(join(rootDir, "docs", "THIRD-PARTY.md"), "utf8");
  return source.replace(/\]\(([^)#\s]+)(#[^)\s]*)?\)/g, (full, target, hash = "") => {
    if (/^(?:https?:|mailto:)/i.test(target)) return full;
    if (
      existsSync(join(rootDir, ".git")) &&
      !hasDocumentTarget(rootDir, resolve(rootDir, "docs", target))
    )
      throw Error(`Missing third-party reference ${target}`);
    if (target === "../LICENSE" || target === "../NOTICE") return `](${target.slice(3)}${hash})`;
    if (target.startsWith("licenses/")) return full;
    if (target.startsWith("../apps/web/public/")) {
      const asset = target.slice("../apps/web/public/".length);
      if (asset.startsWith("licenses/") || asset.startsWith("LICENSE-"))
        return `](licenses/${asset.replace(/^licenses\//, "")}${hash})`;
    }
    const blobBase = `${githubBaseUrl}/${target.endsWith("/") ? "tree" : "blob"}/${tag}`;
    if (target.startsWith("../")) {
      const repoPath = target.slice(3);
      return `](${blobBase}/${repoPath}${hash})`;
    }
    return `](${blobBase}/docs/${target}${hash})`;
  });
}

function gzipAssetsRecursively(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      gzipAssetsRecursively(fullPath);
    } else if (entry.isFile() && /\.(?:js|css|svg)$/i.test(entry.name)) {
      const compressed = gzipSync(readFileSync(fullPath), { level: 9 });
      writeFileSync(`${fullPath}.gz`, compressed);
      rmSync(fullPath);
    }
  }
}

export function prepareEmbedWeb(options = {}) {
  const rootDir = options.rootDir ?? repoRoot;
  const assetsDir = options.assetsDir || "assets";
  const webDist = join(rootDir, "apps", "web", "dist");
  const embedDist = join(rootDir, "apps", "api", "internal", "webui", "dist");
  const indexPath = join(webDist, "index.html");
  const swPath = join(webDist, "sw.js");
  if (!existsSync(indexPath)) {
    fail(`Missing built web index at ${indexPath}. Run \`pnpm build\` first.`);
  }
  if (!existsSync(swPath)) {
    fail(`Missing built Service Worker at ${swPath}. Run \`pnpm build\` first.`);
  }
  const indexHtml = readFileSync(indexPath, "utf8");
  const moduleMatches = [...indexHtml.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)].map(
    (m) => m[1],
  );
  if (moduleMatches.length === 0) {
    fail(`Built ${indexPath} does not reference any module entry script.`);
  }
  for (const scriptSrc of moduleMatches) {
    const cleanRel = scriptSrc.replace(/^\/+/, "");
    const assetPath = join(webDist, cleanRel);
    if (!existsSync(assetPath)) {
      fail(`Built web asset referenced by index.html is missing: ${assetPath}`);
    }
  }

  rmSync(embedDist, { recursive: true, force: true });
  mkdirSync(embedDist, { recursive: true });
  cpSync(webDist, embedDist, { recursive: true });
  if (options.gzip) {
    gzipAssetsRecursively(join(embedDist, assetsDir));
  }
  console.log(`Prepared embedded web assets at ${embedDist}${options.gzip ? " (gzipped)" : ""}.`);
}

export function releaseBody(rawVersion, previous) {
  const version = normalizeVersion(rawVersion);
  const notes = markdownNotes(version, previous, { includeFullChangelog: false }).trimEnd();

  return [
    notes,
    "",
    "## Docker Images",
    "",
    ...(notes.includes(`hoprism-docker-v${version}.zip`)
      ? []
      : [
          `[Download Docker Compose files](${githubBaseUrl}/releases/download/v${version}/hoprism-docker-v${version}.zip)`,
          "",
        ]),
    "- Docker Hub",
    `  - \`${dockerHubImage}:${version}\``,
    "- GitHub Container Registry",
    `  - \`${ghcrImage}:${version}\``,
    "",
    ...changelogSection(previous, version, "##"),
  ].join("\n");
}

function pinnedMihomoImage(rootDir = repoRoot) {
  const upstreamsPath = join(rootDir, "tools", "upstreams.json");
  if (!existsSync(upstreamsPath)) return null;
  const data = JSON.parse(readFileSync(upstreamsPath, "utf8"));
  const tag = typeof data?.mihomo?.tag === "string" ? data.mihomo.tag.trim() : "";
  return tag ? `metacubex/mihomo:${tag}` : null;
}

function patchDockerImage(content, version, mihomoImage = null) {
  let patched = content
    .replace(new RegExp(escapedRegExp(defaultDockerHubImage), "g"), `${dockerHubImage}:${version}`)
    .replace(new RegExp(escapedRegExp(defaultGhcrImage), "g"), `${ghcrImage}:${version}`);
  if (mihomoImage) {
    patched = patched.replace(/metacubex\/mihomo:latest/g, mihomoImage);
  }
  return patched;
}

function writeReleaseLicenses(version, directory) {
  const markdown = renderReleaseThirdParty(version);
  mkdirSync(directory, { recursive: true });
  for (const file of ["LICENSE", "NOTICE"]) cpSync(join(repoRoot, file), join(directory, file));
  const licenses = join(directory, "licenses");
  const publicDir = join(repoRoot, "apps/web/public");
  cpSync(join(repoRoot, "docs/licenses"), licenses, { recursive: true });
  cpSync(join(publicDir, "licenses"), licenses, { recursive: true });
  for (const file of ["LICENSE-Clash-Verge-Rev.txt", "LICENSE-zashboard.txt"]) {
    cpSync(join(publicDir, file), join(licenses, file));
  }
  writeFileSync(join(directory, "THIRD-PARTY.md"), markdown);
}

function packageDocker(rawVersion) {
  const version = normalizeVersion(rawVersion);
  const tempDir = mkdtempSync(join(tmpdir(), "hoprism-release-"));
  const packageDir = join(tempDir, `hoprism-docker-v${version}`);
  const outputDir = join(repoRoot, "tmp", "release");
  const zipPath = join(outputDir, `hoprism-docker-v${version}.zip`);

  mkdirSync(packageDir, { recursive: true });
  mkdirSync(outputDir, { recursive: true });

  const mihomoImage = pinnedMihomoImage(repoRoot);
  for (const file of ["docker-compose.yml", "docker-compose.mihomo.yml", "env.example"]) {
    const content = readFileSync(join(repoRoot, "deploy", file), "utf8");
    writeFileSync(join(packageDir, file), patchDockerImage(content, version, mihomoImage));
  }
  writeReleaseLicenses(version, packageDir);
  writeFileSync(
    join(packageDir, "README.md"),
    [
      `# Hoprism Docker Bundle (v${version})`,
      "",
      "## 1. Quick Start (Existing Mihomo / Smart / sing-box reF1nd / Honk / dae)",
      "",
      "```sh",
      "docker compose up -d",
      "```",
      "",
      "Open `http://<server-ip>:9280` (or `http://127.0.0.1:9280` locally; override `HOPRISM_BIND` / `HOPRISM_PORT` in `.env` after copying `cp env.example .env`).",
      "",
      "| Where is your proxy core running? | Controller URL in Hoprism | Notes |",
      "| --- | --- | --- |",
      "| Another Docker container | `http://<container-name>:9090` | Run `docker network connect <network> hoprism` |",
      "| Linux host (`127.0.0.1:9090`) | `http://127.0.0.1:9090` | Use host networking with `-e HOPRISM_LISTEN=127.0.0.1:9280` |",
      "| macOS / Windows host or LAN | `http://host.docker.internal:9090` | Or `http://<lan-ip>:9090`; require a controller secret |",
      "",
      "## 2. Quick Start (Bundled Hoprism + Mihomo Sidecar)",
      "",
      "```sh",
      "docker compose -f docker-compose.mihomo.yml up -d",
      "docker compose -f docker-compose.mihomo.yml logs mihomo",
      "```",
      "",
      "On first boot, `mihomo` generates a minimal `config.yaml` and a random controller secret.",
      "",
      "In Hoprism onboarding, enter `http://mihomo:9090` and the secret printed in the logs.",
      "",
      "## 3. Upgrade & Licensing",
      "",
      "- Upgrade: update `HOPRISM_IMAGE` in `.env` (or use **Settings → Version & Updates** in-app), then run `docker compose pull && docker compose up -d` (data and backups live in `hoprism-data` / `hoprism-backups`).",
      "- Licensing & attributions: see `LICENSE`, `NOTICE`, and `THIRD-PARTY.md`.",
      "",
    ].join("\n"),
  );

  try {
    if (existsSync(zipPath)) {
      rmSync(zipPath);
    }
    execFileSync("zip", ["-qr", zipPath, basename(packageDir)], {
      cwd: tempDir,
      stdio: "inherit",
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  console.log(zipPath);
}

export async function verifyCiAcceptance({
  repository = process.env.GITHUB_REPOSITORY || githubRepository,
  commit,
  workflow = "ci.yml",
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "",
  waitSeconds = 0,
  pollIntervalMs = 15_000,
  apiBaseUrl = process.env.GITHUB_API_URL || "https://api.github.com",
  requiredJobs = workflow === "security-scan.yml"
    ? ["govulncheck", "pnpm-audit", "image-scan"]
    : ["quality", "acceptance", "deployment"],
  fetchImpl = fetch,
  sleep = delay,
} = {}) {
  if (!commit || !/^[0-9a-f]{7,64}$/i.test(commit)) {
    throw new Error(`Invalid commit SHA for CI verification: ${commit || "(empty)"}`);
  }
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "hoprism-release-verifier",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const apiGet = async (path) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(`${apiBaseUrl}${path}`, {
        headers,
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return res.json();
      if (attempt >= 2 || (res.status !== 429 && res.status < 500)) {
        throw new Error(`GitHub API ${path} returned HTTP ${res.status}`);
      }
      await res.body?.cancel();
      const retryAfter = Number(res.headers?.get("retry-after"));
      await sleep(1000 * Math.min(60, retryAfter > 0 ? retryAfter : 2 ** attempt));
    }
  };

  const deadline = Date.now() + Math.max(0, Number(waitSeconds) || 0) * 1000;
  for (;;) {
    const runsPayload = await apiGet(
      `/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs?head_sha=${encodeURIComponent(commit)}&per_page=100`,
    );
    const runs = Array.isArray(runsPayload?.workflow_runs) ? runsPayload.workflow_runs : [];
    const sorted = runs
      .filter(
        (run) =>
          run.event !== "schedule" &&
          run.event !== "workflow_dispatch" &&
          run.conclusion !== "cancelled",
      )
      .sort((a, b) => (a.run_number ?? 0) - (b.run_number ?? 0));
    const latest = sorted.at(-1);

    if (!latest) {
      if (Date.now() < deadline) {
        await sleep(pollIntervalMs);
        continue;
      }
      throw new Error(
        `Commit ${commit} has no ${workflow} workflow run in ${repository}. Wait for CI to run on this exact commit first.`,
      );
    }

    if (latest.status !== "completed") {
      if (Date.now() < deadline) {
        await sleep(pollIntervalMs);
        continue;
      }
      throw new Error(
        `Commit ${commit} ${workflow} run #${latest.run_number ?? latest.id} (${latest.html_url ?? ""}) is still ${latest.status}.`,
      );
    }

    if (latest.conclusion !== "success") {
      throw new Error(
        `Commit ${commit} latest ${workflow} run #${latest.run_number ?? latest.id} (${latest.html_url ?? ""}) concluded ${latest.conclusion ?? "unknown"}.`,
      );
    }

    const jobsPayload = await apiGet(
      `/repos/${repository}/actions/runs/${latest.id}/jobs?per_page=100`,
    );
    const jobs = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs : [];
    // The jobs endpoint can lag behind a completed workflow run.
    let jobsPending = false;
    for (const requiredJob of requiredJobs) {
      const matched = jobs.find((job) => job.name === requiredJob);
      if (
        (matched?.status === "queued" || matched?.status === "in_progress") &&
        !matched.conclusion &&
        Date.now() < deadline
      ) {
        jobsPending = true;
        continue;
      }
      if (matched?.status !== "completed" || matched.conclusion !== "success") {
        throw new Error(
          `Commit ${commit} ${workflow} run #${latest.run_number ?? latest.id} missing passing "${requiredJob}" job (status=${matched?.status ?? "missing"}, conclusion=${matched?.conclusion ?? "missing"}).`,
        );
      }
    }
    if (!jobsPending) return latest;
    await sleep(pollIntervalMs);
  }
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const command = args._[0];

  switch (command) {
    case "validate-version": {
      const version = normalizeVersion(args._[1]);
      console.log(version);
      break;
    }
    case "validate-package-versions":
      validatePackageVersions(args._[1]);
      break;
    case "validate-next-version":
      validateNextVersion(args._[1]);
      break;
    case "validate-notes": {
      const version = normalizeVersion(args._[1]).replace(/-rc\.\d+$/, "");
      for (const locale of ["en", "zh"]) {
        if (!releaseNotesSection(version, locale))
          fail(`Missing or empty release notes: docs/release-notes/v${version}-${locale}.md`);
      }
      break;
    }
    case "sync-version":
      syncVersion(args._[1]);
      break;
    case "prepare-embed-web":
      prepareEmbedWeb({ gzip: Boolean(args.gzip) });
      break;
    case "notes":
      process.stdout.write(markdownNotes(args.version, args.previous));
      break;
    case "promote-body":
      process.stdout.write(
        promoteBody({ version: args.version, rc: args.rc, branch: args.branch }),
      );
      break;
    case "docker-tags":
      process.stdout.write(
        `${dockerTags(args._[1], {
          existingTagsCsv:
            typeof args["existing-tags"] === "string" ? args["existing-tags"] : undefined,
          existingTagsFile:
            typeof args["existing-tags-file"] === "string" ? args["existing-tags-file"] : undefined,
        }).join("\n")}\n`,
      );
      break;
    case "third-party":
      if (args["output-dir"]) writeReleaseLicenses(args.version, args["output-dir"]);
      else process.stdout.write(renderReleaseThirdParty(args.version));
      break;
    case "package-docker":
      packageDocker(args._[1]);
      break;
    case "release-body":
      process.stdout.write(releaseBody(args.version, args.previous));
      break;
    case "verify-ci": {
      const waitSeconds = args["wait-seconds"]
        ? Number.parseInt(String(args["wait-seconds"]), 10)
        : 0;
      const run = await verifyCiAcceptance({
        repository: typeof args.repository === "string" ? args.repository : undefined,
        commit: typeof args.commit === "string" ? args.commit : "",
        workflow: typeof args.workflow === "string" ? args.workflow : "ci.yml",
        waitSeconds: Number.isFinite(waitSeconds) ? waitSeconds : 0,
      });
      console.log(`Verified ${run.html_url || `run ${run.id}`} passed for commit ${args.commit}.`);
      break;
    }
    default:
      usage();
      process.exit(command ? 1 : 0);
  }
}

function isEntrypoint() {
  const scriptPath = process.argv[1];
  return Boolean(scriptPath) && import.meta.url === pathToFileURL(resolve(scriptPath)).href;
}

if (isEntrypoint()) {
  try {
    await main();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
