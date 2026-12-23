import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import upstreams from "../../tools/upstreams.json" with { type: "json" };
import { auditUpstream, verifyFile } from "../../tools/upstreams.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");

test("verbatim copies, converter version and Mihomo image agree with upstreams.json", () => {
  for (const { files } of Object.values(upstreams))
    for (const { sha256, copies } of Object.values(files))
      for (const copy of copies) verifyFile(readFileSync(join(root, copy)), sha256, copy);

  const { tag, image } = upstreams.mihomo;
  assert.equal(image.split("@")[0], `metacubex/mihomo:${tag}`);
  assert.match(image.split("@")[1], /^sha256:[\da-f]{64}$/);
  const converter = read("apps/api/go.mod").match(/^\s*github\.com\/metacubex\/mihomo\s+(\S+)$/m);
  assert.equal(converter?.[1], tag);
});

test("compares arbitrary refs, preserves files and reports unmapped changes", (context) => {
  const checkout = mkdtempSync(join(tmpdir(), "hoprism-upstream-"));
  context.after(() => rmSync(checkout, { recursive: true, force: true }));
  const settings = [
    "user.name=Fixture",
    "user.email=fixture@example.invalid",
    "commit.gpgSign=false",
    "tag.gpgSign=false",
    `core.hooksPath=${join(checkout, "unused-hooks")}`,
  ].flatMap((setting) => ["-c", setting]);
  const git = (...args) =>
    execFileSync("git", ["-C", checkout, ...settings, ...args], {
      encoding: "utf8",
    }).trim();
  // This git fixture has both a local copy and an audit-only upstream file.
  // Production manifests may legitimately migrate any visual component to either group.
  const tracked = "render.tsx",
    referenceOnly = "theme.ts";
  const copies = ["vendored/render.tsx"];
  const source = "export const render = () => null;\n";
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  const sha256 = digest(source);
  const originalTheme = "export const size = 12;\n";
  git("init", "--quiet", "--template=");
  const local = mkdtempSync(join(tmpdir(), "hoprism-local-copy-"));
  context.after(() => rmSync(local, { recursive: true, force: true }));
  mkdirSync(join(local, "vendored"));
  writeFileSync(join(local, copies[0]), source);
  writeFileSync(join(checkout, referenceOnly), originalTheme);
  writeFileSync(join(checkout, tracked), source);
  writeFileSync(join(checkout, "prior"), "old");
  git("add", "--all");
  git("commit", "--quiet", "-m", "baseline");
  git("tag", "v1");
  const base = git("rev-parse", "HEAD");
  const pin = {
    tag: "v1",
    commit: base,
    files: {
      [tracked]: { sha256, copies },
      [referenceOnly]: { sha256: digest(originalTheme), copies: [] },
    },
  };
  renameSync(join(checkout, "prior"), join(checkout, "new path"));
  writeFileSync(join(checkout, tracked), `${source}\n`);
  writeFileSync(join(checkout, referenceOnly), originalTheme.replace("12", "16"));
  writeFileSync(join(checkout, "上海"), "one");
  writeFileSync(join(checkout, "北京"), "two");
  git("add", "--all");
  git("commit", "--quiet", "-m", "candidate");
  git("tag", "-a", "v2", "-m", "annotated candidate");
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(checkout, tracked), "local work");
  const expected = [
    { status: "A", path: "new path" },
    { status: "D", path: "prior" },
    { status: "M", path: tracked, copies },
    { status: "M", path: referenceOnly, copies: [] },
    { status: "A", path: "上海" },
    { status: "A", path: "北京" },
  ];
  const orderFile = join(checkout, ".git", "diff-order");
  writeFileSync(orderFile, `北京\n上海\n${tracked}\n`);
  git("config", "--local", "diff.orderFile", orderFile);
  assert.equal(git("diff", "--name-only", "-z", base, head).split("\0")[0], "北京");
  for (const ref of ["v2", "HEAD", head]) {
    const result = auditUpstream(pin, checkout, ref, local);
    assert.equal(result.base, base);
    assert.equal(result.head, head);
    assert.deepEqual(result.changes, expected);
  }
  assert.deepEqual(auditUpstream(pin, checkout, "v1", local).changes, []);
  assert.throws(() => auditUpstream(pin, checkout, "missing-tag", local));
  assert.throws(() => auditUpstream(pin, checkout, "--help", local));
  const drift = { ...pin, files: { [tracked]: { sha256, copies: [tracked] } } };
  assert.throws(() => auditUpstream(drift, checkout, "v2", checkout), /expected sha256:/);
  git("tag", "-f", "v1", head);
  assert.throws(() => auditUpstream(pin, checkout, "v2", local), /expected .* got/);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(readFileSync(join(checkout, tracked), "utf8"), "local work");
});
