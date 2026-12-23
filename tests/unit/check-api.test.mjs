import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { GOLANGCI_LINT_VERSION, resolveGoToolEnv } from "../../tools/check-api.mjs";

const lintZipSegments = [
  "github.com",
  "golangci",
  "golangci-lint",
  "v2",
  "@v",
  `${GOLANGCI_LINT_VERSION}.zip`,
];

test("resolveGoToolEnv chains local cache before default proxy without clobbering caller GOPROXY", () => {
  const modCache = mkdtempSync(join(tmpdir(), "hoprism-gomodcache-"));
  try {
    // 1. No cached zip -> leaves env untouched
    assert.equal(
      resolveGoToolEnv({}, modCache, "https://proxy.golang.org,direct", lintZipSegments).GOPROXY,
      undefined,
    );

    // Populate partial cache (only main module zip, missing transitive deps)
    const downloadDir = join(modCache, "cache", "download");
    const zipDir = join(downloadDir, "github.com", "golangci", "golangci-lint", "v2", "@v");
    mkdirSync(zipDir, { recursive: true });
    writeFileSync(join(zipDir, `${GOLANGCI_LINT_VERSION}.zip`), "");

    // 2. Partial/complete cache with unset caller GOPROXY -> prepends file:// with fallback
    const chained = resolveGoToolEnv(
      {},
      modCache,
      "https://proxy.golang.org,direct",
      lintZipSegments,
    );
    assert.equal(
      chained.GOPROXY,
      `${pathToFileURL(downloadDir).href},https://proxy.golang.org,direct`,
    );

    // 3. Explicit caller GOPROXY (offline or custom mirror) -> preserved verbatim
    assert.equal(
      resolveGoToolEnv(
        { GOPROXY: "off" },
        modCache,
        "https://proxy.golang.org,direct",
        lintZipSegments,
      ).GOPROXY,
      "off",
    );
    assert.equal(
      resolveGoToolEnv(
        { GOPROXY: "https://goproxy.cn,direct" },
        modCache,
        "https://proxy.golang.org,direct",
        lintZipSegments,
      ).GOPROXY,
      "https://goproxy.cn,direct",
    );
  } finally {
    rmSync(modCache, { recursive: true, force: true });
  }
});
