import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "../..");
const webSrc = join(repoRoot, "apps/web/src");
const stylesIndexPath = join(webSrc, "styles/index.css");
const canonicalLayerOrder = ["properties", "theme", "base", "components", "app", "utilities"];
const layerOrderLine = `@layer ${canonicalLayerOrder.join(", ")};`;

function registeredLayers(css) {
  const seen = new Set();
  const ordered = [];
  for (const match of css.matchAll(/@layer\s+([^;{]+)[;{]/g)) {
    const capture = match[1];
    if (!capture) continue;
    for (const part of capture.split(",")) {
      const name = part.trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        ordered.push(name);
      }
    }
  }
  return ordered;
}

function collectCssFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectCssFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".css")) {
      results.push(full);
    }
  }
  return results.sort();
}

function resolveIndexImports(indexCssText) {
  const imported = new Set([stylesIndexPath]);
  const indexDir = dirname(stylesIndexPath);
  for (const match of indexCssText.matchAll(/@import\s+["'](\.[^"']+)["']\s*;/g)) {
    const relTarget = match[1];
    if (relTarget) {
      imported.add(resolve(indexDir, relTarget));
    }
  }
  return imported;
}

test("styles/index.css declares the 6-layer cascade order before Tailwind", () => {
  const indexCss = readFileSync(stylesIndexPath, "utf8");
  const layerIdx = indexCss.indexOf(layerOrderLine);
  const tailwindIdx = indexCss.indexOf('@import "tailwindcss";');
  assert.notEqual(layerIdx, -1, "styles/index.css must declare the canonical @layer order");
  assert.notEqual(tailwindIdx, -1, 'styles/index.css must import "tailwindcss"');
  assert.ok(
    layerIdx < tailwindIdx,
    'styles/index.css must declare @layer order before @import "tailwindcss"',
  );
});

test("standalone layered CSS files declare canonical layer order first", () => {
  const indexCss = readFileSync(stylesIndexPath, "utf8");
  const indexImported = resolveIndexImports(indexCss);
  const cssFiles = collectCssFiles(webSrc);

  for (const file of cssFiles) {
    const rel = relative(repoRoot, file);
    if (indexImported.has(file)) continue;
    const text = readFileSync(file, "utf8");
    if (!/@layer\s+(components|app)\b/.test(text)) continue;

    assert.ok(
      text.trimStart().startsWith(layerOrderLine),
      `${rel} must begin with "${layerOrderLine}" so code-split chunks never invert CSS cascade layers`,
    );
  }
});

test("built dist/index.html loads entry CSS first and built chunks preserve layer order", () => {
  const distIndexPath = join(repoRoot, "apps/web/dist/index.html");
  const distAssetsDir = join(repoRoot, "apps/web/dist/assets");
  assert.ok(
    existsSync(distIndexPath) && existsSync(distAssetsDir),
    "Build the web application before testing the generated stylesheets",
  );

  const html = readFileSync(distIndexPath, "utf8");
  const stylesheetHrefs = [
    ...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi),
  ].map((match) => match[1]);

  if (stylesheetHrefs.length > 1) {
    assert.match(
      stylesheetHrefs[0] ?? "",
      /\/index-[^/]+\.css$/,
      `Expected entry index-*.css first in dist/index.html, got order: ${stylesheetHrefs.join(", ")}`,
    );
  }

  for (const name of readdirSync(distAssetsDir)) {
    if (!name.endsWith(".css")) continue;
    const css = readFileSync(join(distAssetsDir, name), "utf8");
    const layers = registeredLayers(css);
    if (!layers.includes("components") && !layers.includes("app")) continue;
    assert.deepEqual(
      layers,
      canonicalLayerOrder,
      `Built stylesheet ${name} registered layers in wrong order: ${layers.join(", ")}`,
    );
  }
});

test("no verge directory or legacy verge-* CSS classes exist in web source", () => {
  assert.equal(
    existsSync(join(webSrc, "verge")),
    false,
    "apps/web/src/verge directory must not exist",
  );
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.(css|ts|tsx)$/.test(entry.name)) files.push(full);
    }
  };
  walk(webSrc);
  for (const file of files) {
    const text = readFileSync(file, "utf8")
      .replaceAll("verge-profiles.zip", "")
      .replaceAll("LICENSE-Clash-Verge-Rev.txt", "");
    const match = text.match(/\bverge-[a-z0-9-]+/i);
    assert.equal(
      match,
      null,
      `Found legacy verge-* class/token ${match?.[0]} in ${relative(repoRoot, file)}`,
    );
  }
});
