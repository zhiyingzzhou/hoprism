import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGeoIPArgs } from "../../tools/build-geoip-db.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("resolveGeoIPArgs resolves relative --from-dir, --out, and --manifest against caller cwd", () => {
  const caller = join(root, "subdir");
  assert.deepEqual(
    resolveGeoIPArgs(
      ["--from-dir", "../csv", "--out=./out/country.bin.gz", "-manifest", "out/MANIFEST.json"],
      caller,
    ),
    [
      "--from-dir",
      resolve(caller, "../csv"),
      `--out=${resolve(caller, "./out/country.bin.gz")}`,
      "-manifest",
      resolve(caller, "out/MANIFEST.json"),
    ],
  );
});

test("tools/build-geoip-db.mjs compiles identical databases from relative and absolute paths", () => {
  const work = mkdtempSync(join(tmpdir(), "hoprism-geoip-cli-"));
  try {
    const csvDir = join(work, "csv");
    const subDir = join(work, "nested", "sub");
    const outRelDir = join(work, "out-rel");
    const outAbsDir = join(work, "out-abs");
    mkdirSync(csvDir, { recursive: true });
    mkdirSync(subDir, { recursive: true });
    mkdirSync(outRelDir, { recursive: true });
    mkdirSync(outAbsDir, { recursive: true });

    writeFileSync(join(csvDir, "geo-whois-asn-country-ipv4.csv"), "1.1.1.0,1.1.1.255,AU\n");
    writeFileSync(
      join(csvDir, "geo-whois-asn-country-ipv6.csv"),
      "2606:4700::,2606:4700::ffff,US\n",
    );

    const script = join(root, "tools/build-geoip-db.mjs");
    execFileSync(
      process.execPath,
      [
        script,
        "--from-dir",
        relative(subDir, csvDir),
        "--out",
        relative(subDir, join(outRelDir, "country.bin.gz")),
        "--manifest",
        relative(subDir, join(outRelDir, "MANIFEST.json")),
      ],
      { cwd: subDir, stdio: "pipe" },
    );

    execFileSync(
      process.execPath,
      [
        script,
        "--from-dir",
        csvDir,
        "--out",
        join(outAbsDir, "country.bin.gz"),
        "--manifest",
        join(outAbsDir, "MANIFEST.json"),
      ],
      { cwd: root, stdio: "pipe" },
    );

    const binRel = readFileSync(join(outRelDir, "country.bin.gz"));
    const binAbs = readFileSync(join(outAbsDir, "country.bin.gz"));
    assert.deepEqual(binRel, binAbs);

    const manifestRel = JSON.parse(readFileSync(join(outRelDir, "MANIFEST.json"), "utf8"));
    const manifestAbs = JSON.parse(readFileSync(join(outAbsDir, "MANIFEST.json"), "utf8"));
    const actualSha = createHash("sha256").update(binRel).digest("hex");
    assert.equal(manifestRel.outputSha256, actualSha);
    assert.equal(manifestAbs.outputSha256, actualSha);
    assert.equal(manifestRel.countries, 2);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
