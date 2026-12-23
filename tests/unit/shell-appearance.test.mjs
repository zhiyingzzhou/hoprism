import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { loadWebModule } from "./web-module.mjs";

const bootScript = readFileSync(
  fileURLToPath(new URL("../../apps/web/public/shell-appearance.js", import.meta.url)),
  "utf8",
);

function runBoot({ storage = {}, dark = false } = {}) {
  const properties = new Map();
  const root = {
    dataset: {},
    style: {
      setProperty(name, value) {
        if (value === "") properties.delete(name);
        else properties.set(name, String(value));
      },
      getPropertyValue(name) {
        return properties.get(name) ?? "";
      },
    },
  };
  const themeMeta = { content: "" };
  const store = new Map(Object.entries(storage));

  const sandbox = {
    document: {
      documentElement: root,
      adoptedStyleSheets: [],
      querySelector(selector) {
        return selector === 'meta[name="theme-color"]' ? themeMeta : null;
      },
    },
    location: { search: "" },
    URLSearchParams,
    CSS: { supports: () => true },
    CSSStyleSheet: class {
      replaceSync() {}
    },
    matchMedia: () => ({ matches: dark }),
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    window: null,
  };
  sandbox.window = {
    ...sandbox,
    addEventListener() {},
  };

  vm.runInNewContext(bootScript, sandbox);
  return { root, properties, themeMeta, deviceCss: sandbox.window.hoprismDeviceCss };
}

test("persisted custom font writes --font-sans-custom without overriding --font-sans", () => {
  const { root, properties } = runBoot({
    storage: {
      "hoprism.shellTheme": "dark",
      "hoprism.shellSkin": "flow",
      "hoprism.shellPersonalization": JSON.stringify({
        font: "custom",
        family: '"Microsoft YaHei", sans-serif',
      }),
    },
  });
  assert.equal(root.dataset.skin, "flow");
  assert.equal(root.dataset.theme, "dark");
  assert.equal(root.dataset.font, "custom");
  assert.equal(root.dataset.flagFallback, undefined);
  assert.equal(properties.get("--font-sans-custom"), '"Microsoft YaHei", sans-serif');
  assert.equal(properties.get("--font-sans"), undefined);
});

test("boot script resolves system appearance without setting flag fallback attributes", () => {
  const { root, properties, themeMeta } = runBoot({ dark: true });
  assert.equal(root.dataset.skin, "classic");
  assert.equal(root.dataset.theme, "dark");
  assert.equal(root.dataset.font, undefined);
  assert.equal(root.dataset.flagFallback, undefined);
  assert.equal(properties.get("--font-sans-custom"), undefined);
  assert.equal(themeMeta.content, "#0b0c0f");
});

test("the boot palette follows the current system mode and ignores obsolete text colors", () => {
  const variables = { "--primary": "#777777", "--primary-foreground": "#000" };
  const byTheme = {
    light: { "--primary-text": "#606060" },
    dark: { "--primary-text": "#bbbbbb" },
  };
  const storage = { "hoprism.shellPersonalization": JSON.stringify({ variables, byTheme }) };
  for (const dark of [false, true]) {
    const { properties } = runBoot({ storage, dark });
    assert.equal(properties.get("--primary"), "#777777");
    assert.equal(properties.get("--primary-foreground"), "#000");
    assert.equal(properties.get("--primary-text"), dark ? "#bbbbbb" : "#606060");
  }
  const legacy = { variables: { ...variables, "--primary-text": "#606060" } };
  storage["hoprism.shellPersonalization"] = JSON.stringify(legacy);
  const { properties } = runBoot({ storage, dark: true });
  assert.equal(properties.get("--primary"), "#777777");
  assert.equal(properties.has("--primary-text"), false);
});

test("hoprismDeviceCss.write reports stable codes in every language", () => {
  const { root, deviceCss } = runBoot();
  root.lang = "en-US";
  assert.throws(() => deviceCss.write({ text: "a".repeat(65537), enabled: true }), /tooLong/);
  root.lang = "zh-CN";
  assert.throws(() => deviceCss.write({ text: "a".repeat(65537), enabled: true }), /tooLong/);
});

test("initialShellAppearance preserves system mode and stored personalization colors", async () => {
  const previousDocument = globalThis.document;
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    const { initialShellAppearance } = await loadWebModule("usePanelAppearance");
    const store = new Map();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: (key) => store.delete(key),
      },
    });
    const styleProps = new Map();
    globalThis.document = {
      documentElement: {
        dataset: { theme: "dark", skin: "classic" },
        style: {
          getPropertyValue: (name) => styleProps.get(name) ?? "",
        },
      },
    };

    const systemPrefs = initialShellAppearance();
    assert.equal(systemPrefs.theme, "system");
    assert.equal(systemPrefs.skin, "classic");

    store.set("hoprism.shellTheme", "dark");
    store.set("hoprism.shellSkin", "flow");
    store.set(
      "hoprism.shellPersonalization",
      JSON.stringify({
        font: "custom",
        family: '"Inter", sans-serif',
        variables: {
          "--primary": "#224466",
          "--highlight": "#1188aa",
          "--foreground": "#101010",
          "--muted-foreground": "#666666",
          "--info": "#3366cc",
        },
      }),
    );
    const customPrefs = initialShellAppearance();
    assert.equal(customPrefs.theme, "dark");
    assert.equal(customPrefs.skin, "flow");
    assert.equal(customPrefs.font, "custom");
    assert.equal(customPrefs.font_family, '"Inter", sans-serif');
    assert.equal(customPrefs.accent, "#224466");
    assert.equal(customPrefs.secondary_color, "#1188aa");
    assert.equal(customPrefs.primary_text, "#101010");
    assert.equal(customPrefs.secondary_text, "#666666");
    assert.equal(customPrefs.info_color, "#3366cc");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, "localStorage", previousStorage);
  }
});
