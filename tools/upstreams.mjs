import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { devNull } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import upstreams from "./upstreams.json" with { type: "json" };

const project = fileURLToPath(new URL("../", import.meta.url));

export function verifyFile(bytes, expected, path) {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected)
    throw Error(`${path}: expected sha256:${expected}, got sha256:${actual}`);
}

export function auditUpstream(pin, checkout, candidate, root = project) {
  const git = (...args) =>
    execFileSync("git", ["--no-replace-objects", "-C", checkout, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" },
    });
  const commitOf = (ref) =>
    git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).toString().trim();
  const base = commitOf(`refs/tags/${pin.tag}`);
  if (base !== pin.commit) throw Error(`${pin.tag}: expected ${pin.commit}, got ${base}`);
  for (const [source, { sha256, copies }] of Object.entries(pin.files)) {
    verifyFile(git("cat-file", "blob", `${base}:${source}`), sha256, source);
    for (const copy of copies) verifyFile(readFileSync(resolve(root, copy)), sha256, copy);
  }
  const report = {
    repository: pin.repository,
    tag: pin.tag,
    base,
    verifiedSources: Object.keys(pin.files),
  };
  if (!candidate) return report;
  const head = commitOf(candidate);
  const fields = git(
    "diff",
    `-O${devNull}`,
    "--no-renames",
    "--no-relative",
    "--ignore-submodules=none",
    "--name-status",
    "-z",
    "--no-ext-diff",
    "--no-textconv",
    base,
    head,
    "--",
  )
    .toString()
    .split("\0");
  const changes = [];
  for (let index = 0; index < fields.length - 1; index += 2) {
    const [status, path] = fields.slice(index, index + 2);
    const copies = pin.files[path]?.copies;
    changes.push(copies ? { status, path, copies } : { status, path });
  }
  return { ...report, candidate, head, changes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, checkout, candidate, ...extra] = process.argv.slice(2);
  const usage = `node tools/upstreams.mjs <${Object.keys(upstreams).join("|")}> <checkout> [candidate-ref]`;
  if (name === "--help") {
    console.log(usage);
  } else if (!Object.hasOwn(upstreams, name) || !checkout || extra.length) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    try {
      const report = auditUpstream(upstreams[name], checkout, candidate);
      console.log(JSON.stringify(report, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
