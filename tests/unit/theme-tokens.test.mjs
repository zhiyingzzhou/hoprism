import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  accentForeground,
  accentHover,
  accentText,
  palettes,
} from "../../apps/web/src/lib/theme.ts";

const repoRoot = resolve(import.meta.dirname, "../..");

function hexToRgb(hex) {
  const clean = hex.trim().replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : clean;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const l1 = luminance(hexToRgb(a));
  const l2 = luminance(hexToRgb(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("all skin palettes pair primary surfaces with white-range text and pass AA contrast", () => {
  for (const skin of ["flow", "classic"]) {
    for (const mode of ["light", "dark"]) {
      const palette = palettes[skin][mode];
      assert.equal(
        accentForeground(palette.primary),
        "#fff",
        `${skin}.${mode}.primary (${palette.primary}) must prefer white foreground`,
      );
      for (const ch of hexToRgb(palette.primaryForeground)) {
        assert.ok(
          ch >= 240,
          `${skin}.${mode}.primaryForeground (${palette.primaryForeground}) must be white/near-white`,
        );
      }
      assert.ok(
        contrast(palette.primary, palette.primaryForeground) >= 4.5,
        `${skin}.${mode} primary vs primaryForeground contrast must be >= 4.5`,
      );
      assert.ok(
        contrast(palette.secondary, palette.paper) >= 3.0,
        `${skin}.${mode} secondary highlight (${palette.secondary}) vs paper (${palette.paper}) must be >= 3.0`,
      );
      assert.ok(
        contrast(accentText(palette.primary, mode), palette.paper) >= 4.5,
        `${skin}.${mode} derived primaryText vs paper (${palette.paper}) must be >= 4.5`,
      );
    }
  }
});

test("custom accents stay readable on solid, hovered and tinted surfaces", () => {
  const channel = (value) => value.toString(16).padStart(2, "0");
  const colors = new Set();
  for (let gray = 0; gray < 256; gray++) colors.add(`#${channel(gray).repeat(3)}`);
  for (let red = 0; red <= 255; red += 17)
    for (let green = 0; green <= 255; green += 17)
      for (let blue = 0; blue <= 255; blue += 17)
        colors.add(`#${channel(red)}${channel(green)}${channel(blue)}`);

  for (const accent of colors) {
    const foreground = accentForeground(accent);
    const hover = accentHover(accent);
    assert.notEqual(hover, accent);
    assert.ok(contrast(foreground, accent) >= 4.5, `${foreground} on ${accent}`);
    assert.ok(contrast(foreground, hover) >= 4.5, `${foreground} on ${accent} hover ${hover}`);
    assert.ok(contrast(accentText(accent, "light"), "#e1f0ff") >= 4.5, `light ${accent}`);
    assert.ok(contrast(accentText(accent, "dark"), "#053631") >= 4.5, `dark ${accent}`);
  }
});

test("accentText preserves readable accents and adapts low-contrast custom colors", () => {
  assert.equal(accentText("#69b1ff", "dark"), "#69b1ff");
  assert.equal(accentText("#005dda", "light"), "#005dda");

  const adaptedDark = accentText("#13579B", "dark");
  assert.match(adaptedDark, /^#[\da-f]{6}$/);
  assert.ok(
    contrast(adaptedDark, "#15171b") >= 5.5,
    `adapted dark accent ${adaptedDark} must have >= 5.5 contrast on dark card`,
  );

  const adaptedLight = accentText("#78b4ff", "light");
  assert.match(adaptedLight, /^#[\da-f]{6}$/);
  assert.ok(
    contrast(adaptedLight, "#ffffff") >= 4.5,
    `adapted light accent ${adaptedLight} must have >= 4.5 contrast on white card`,
  );
});

test("CSS theme sheets define --primary, --primary-foreground, and --primary-text for all skins and modes", () => {
  const tokensCss = readFileSync(resolve(repoRoot, "apps/web/src/styles/tokens.css"), "utf8");
  assert.match(tokensCss, /--color-primary-text:\s*var\(--primary-text\);/);

  for (const file of [
    "apps/web/src/styles/themes/classic.css",
    "apps/web/src/styles/themes/flow.css",
  ]) {
    const css = readFileSync(resolve(repoRoot, file), "utf8");
    const blocks = [...css.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    assert.equal(blocks.length, 2, `${file} must have light and dark root blocks`);
    for (const block of blocks) {
      assert.match(block, /--primary:/, `${file} block missing --primary`);
      assert.match(block, /--primary-foreground:/, `${file} block missing --primary-foreground`);
      assert.match(block, /--primary-text:/, `${file} block missing --primary-text`);
    }
  }

  const classicCss = readFileSync(
    resolve(repoRoot, "apps/web/src/styles/themes/classic.css"),
    "utf8",
  );
  const classicBlocks = [...classicCss.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  for (const block of classicBlocks) {
    assert.match(block, /--accent:\s*oklch\(from var\(--primary\)/);
    assert.match(block, /--accent-foreground:\s*oklch\(from var\(--primary\)/);
    assert.match(block, /--shadow-pop:[^;]*oklch\(from var\(--primary\)/);
  }

  const flowCss = readFileSync(resolve(repoRoot, "apps/web/src/styles/themes/flow.css"), "utf8");
  const flowBlocks = [...flowCss.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  for (const block of flowBlocks) {
    assert.match(block, /--highlight-soft:\s*oklch\(from var\(--primary\)/);
  }

  const bootScript = readFileSync(resolve(repoRoot, "apps/web/public/shell-appearance.js"), "utf8");
  const chromeMatch =
    /const chrome = skin === "classic" \? \["([^"]+)", "([^"]+)"\] : \["([^"]+)", "([^"]+)"\];/.exec(
      bootScript,
    );
  assert.ok(chromeMatch, "shell-appearance.js must declare chrome colors for classic and flow");
  assert.equal(chromeMatch[1], palettes.classic.light.background);
  assert.equal(chromeMatch[2], palettes.classic.dark.background);
  assert.equal(chromeMatch[3], palettes.flow.light.background);
  assert.equal(chromeMatch[4], palettes.flow.dark.background);
});
