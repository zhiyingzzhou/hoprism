import { readFile } from "node:fs/promises";
import { palettes } from "../../apps/web/src/lib/theme.ts";
import { answer, pick, setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const settingsPath = "/api/settings";
const skinPicker = (page) => page.getByRole("combobox", { name: "界面风格" });
const root = (page) => page.locator("html");
const settings = async (page, lab) => {
  const response = await page.request.get(lab.origin + settingsPath);
  expect(response.ok()).toBe(true);
  return response.json();
};
const write = async (page, lab, data) => {
  const response = await page.request.put(lab.origin + settingsPath, { data });
  expect(response.ok()).toBe(true);
};
const getColor = (locator, token) =>
  locator.evaluate((element, name) => {
    const style = getComputedStyle(element);
    const context = document.createElement("canvas").getContext("2d");
    context.fillStyle = name ? style.getPropertyValue(name).trim() : style.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, token);

test("legacy settings default to Classic, then the settings picker saves and updates both open tabs", async ({
  page,
  context,
  lab,
}, info) => {
  await write(page, lab, { theme: "system", logLimit: 122 });
  expect(await settings(page, lab)).not.toHaveProperty("skin");
  await page.emulateMedia({ colorScheme: "light" });
  await openPage(page, lab, "/settings");
  const picker = skinPicker(page);
  await expect(picker).toHaveText("经典蓝");
  await expect(root(page)).toHaveAttribute("data-skin", "classic");

  const rulesPage = await context.newPage();
  await rulesPage.emulateMedia({ colorScheme: "light" });
  await openPage(rulesPage, lab, "/rules");
  const firstRule = rulesPage.locator("[data-rule-index]").first();
  await expect(firstRule).toBeVisible();
  await firstRule.evaluate((element) => {
    element.dataset.themeTest = "retained";
  });
  const nav = rulesPage.getByRole("navigation", { name: "主导航" });
  const mobile = info.project.name === "mobile";
  const expand = rulesPage.getByRole("button", { name: "展开导航栏" });
  if (!mobile) {
    await expect(nav.getByRole("link", { name: "规则", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await rulesPage.getByRole("button", { name: "收起导航栏", exact: true }).click();
    await expect(expand).toBeVisible();
  }

  await pick(picker, "冷灰青绿");
  await expect(root(page)).toHaveAttribute("data-skin", "flow");
  await expect(picker).toHaveText("冷灰青绿");
  await expect.poll(async () => (await settings(page, lab)).skin).toBe("flow");
  await expect(root(rulesPage)).toHaveAttribute("data-skin", "flow");
  await expect(firstRule).toHaveAttribute("data-theme-test", "retained");
  await expect(rulesPage).toHaveURL(/\/rules$/);
  if (mobile) await rulesPage.getByRole("button", { name: "打开导航", exact: true }).click();
  else await expect(expand).toBeVisible();
  const activeNav = nav.getByRole("link", { name: "规则", exact: true });
  await expect(activeNav).toHaveAttribute("aria-current", "page");

  expect(await getColor(root(page), "--highlight")).toEqual([7, 155, 139]);
  await page.reload();
  await expect(skinPicker(page)).toHaveText("冷灰青绿");
  await expect(root(page)).toHaveAttribute("data-skin", "flow");
  await pick(skinPicker(page), "经典蓝");
  await expect(root(page)).toHaveAttribute("data-skin", "classic");
  await expect(root(rulesPage)).toHaveAttribute("data-skin", "classic");
  const classicPrimary = await getColor(root(page), "--primary");
  expect(classicPrimary[2]).toBeGreaterThan(classicPrimary[0] + 50);
  await expect.poll(() => getColor(activeNav)).toEqual(classicPrimary);
  await expect
    .poll(() => settings(page, lab))
    .toMatchObject({ skin: "classic", theme: "system", logLimit: 122 });
});

test("both skins keep the same appearance before and after hydration with a custom accent", async ({
  page,
  lab,
}, info) => {
  await write(page, lab, { skin: "classic", theme: "system", accent: "#13579B" });
  await page.emulateMedia({ colorScheme: "light" });
  await openPage(page, lab, "/settings");
  await expect(root(page)).toHaveAttribute("data-skin", "classic");
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("heading", { name: "设置", level: 1 })).toBeVisible();
  await expect.poll(() => getColor(root(page), "--primary")).toEqual([19, 87, 155]);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("hoprism.shellSkin")))
    .toBe("classic");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => getColor(root(page), "--primary")).toEqual([19, 87, 155]);
  const picker = skinPicker(page);
  await pick(picker, "冷灰青绿");
  await expect(root(page)).toHaveAttribute("data-skin", "flow");
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => getColor(root(page), "--primary")).toEqual([19, 87, 155]);
  await pick(picker, "经典蓝");
  await expect(root(page)).toHaveAttribute("data-skin", "classic");

  const mode = page.getByRole("group", { name: "主题模式" });
  await mode.getByRole("button", { name: "浅色", exact: true }).click();
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  await mode.getByRole("button", { name: "深色", exact: true }).click();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("hoprism.shellTheme")))
    .toBe("dark");

  const outlines = {};
  for (const [skin, label] of [
    ["classic", "经典蓝"],
    ["flow", "冷灰青绿"],
  ]) {
    await openPage(page, lab, "/settings");
    await pick(skinPicker(page), label);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("hoprism.shellSkin")))
      .toBe(skin);
    const script = Promise.withResolvers();
    const entry = /\/assets\/index-[\w-]+\.js$/;
    const gate = async (route) => {
      await script.promise;
      await route.continue();
    };
    await page.route(entry, gate);
    try {
      await page.goto(`${lab.origin}/rules`, { waitUntil: "commit" });
      const outline = page.getByRole("status", { name: "正在启动面板…" });
      const title = outline.locator(".outline-title");
      await expect(title).toBeVisible();
      outlines[skin] = {
        title: await title.boundingBox(),
        rail: await outline.locator(".workspace-rail").boundingBox(),
      };
      await expect(root(page)).toHaveAttribute("data-skin", skin);
      await expect(root(page)).toHaveAttribute("data-theme", "dark");
      await expect.poll(() => getColor(root(page), "--primary")).toEqual([19, 87, 155]);
      const chrome = skin === "classic" ? "#0b0c0f" : "#0b0d11";
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", chrome);
      script.resolve();
      await expect(page.locator("[data-rule-index]").first()).toBeVisible();
      await expect(root(page)).toHaveAttribute("data-skin", skin);
      await expect.poll(() => getColor(root(page), "--primary")).toEqual([19, 87, 155]);
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", chrome);
    } finally {
      script.resolve();
      await page.unroute(entry, gate);
    }
  }
  expect(outlines.flow).toEqual(outlines.classic);
  await evidence(info, "initial-theme-outline", { outlines });
});

test("system mode resolves the correct accent before startup without rewriting other tabs", async ({
  page,
  context,
  lab,
}) => {
  await write(page, lab, {
    skin: "classic",
    theme: "system",
    accent: "#777777",
    secondary_color: "#ffffff",
  });
  const cache = () => page.evaluate(() => localStorage.getItem("hoprism.shellPersonalization"));
  await page.emulateMedia({ colorScheme: "light" });
  await openPage(page, lab, "/settings");
  await expect(skinPicker(page)).toBeVisible();
  await expect.poll(cache).toContain("#777777");
  const stored = await cache();
  const light = await getColor(root(page), "--primary-text");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  const dark = await getColor(root(page), "--primary-text");
  expect(dark).not.toEqual(light);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root(page)).toHaveAttribute("data-theme", "light");
  const other = await context.newPage();
  const gate = Promise.withResolvers();
  try {
    await other.emulateMedia({ colorScheme: "dark" });
    await other.route(/\/assets\/index-[\w-]+\.js$/, async (route) => {
      await gate.promise;
      await route.continue();
    });
    await other.goto(`${lab.origin}/settings`, { waitUntil: "commit" });
    await expect(other.locator(".boot-placeholder")).toBeVisible();
    await expect(root(other)).toHaveAttribute("data-theme", "dark");
    expect(await getColor(root(other), "--primary-text")).toEqual(dark);
    expect(await getColor(root(other), "--primary-foreground")).toEqual([0, 0, 0]);
    gate.resolve();
    await expect(skinPicker(other)).toBeVisible();
    expect(await getColor(root(other), "--primary-text")).toEqual(dark);
    expect(await getColor(root(page), "--primary-text")).toEqual(light);
    expect(await cache()).toBe(stored);
    await write(page, lab, { skin: "classic", theme: "system" });
    await other.reload();
    await expect.poll(cache).toBeNull();
    await expect.poll(() => getColor(root(page), "--primary")).toEqual([0, 93, 218]);
    for (const tab of [page, other]) {
      const inline = await root(tab).evaluate((element) =>
        [...element.style].filter((key) => /^--(primary|highlight)/.test(key)),
      );
      expect(inline).toEqual([]);
    }
  } finally {
    gate.resolve();
    await other.close();
  }
});

test("invalid saved skin falls back and a valid skin survives the preferences file round trip", async ({
  page,
  lab,
}) => {
  await write(page, lab, { skin: "unknown-legacy-skin", theme: "dark", logLimit: 122 });
  await openPage(page, lab, "/settings?tab=preferences");
  const picker = skinPicker(page);
  await expect(picker).toHaveText("经典蓝");
  await expect(root(page)).toHaveAttribute("data-skin", "classic");

  await pick(picker, "冷灰青绿");
  await expect(root(page)).toHaveAttribute("data-skin", "classic");
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(root(page)).toHaveAttribute("data-skin", "flow");

  const exported = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出设置", exact: true }).click();
  const download = await exported;
  expect(download.suggestedFilename()).toBe("hoprism-settings.json");
  const path = await download.path();
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
    skin: "flow",
    theme: "dark",
    logLimit: 122,
  });

  await write(page, lab, { skin: "classic", theme: "light" });
  await page.reload();
  await expect(picker).toHaveText("经典蓝");
  await page.locator("input[type=file]").setInputFiles(path);
  await answer(page, true);
  await expect(picker).toHaveText("冷灰青绿");
  await expect(root(page)).toHaveAttribute("data-skin", "flow");
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
  expect(await settings(page, lab)).toMatchObject({
    skin: "flow",
    theme: "dark",
    logLimit: 122,
  });
});

test("theme colors and a local font save, survive a cold entry, and reset individually", async ({
  page,
  browser,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const search = page.getByRole("searchbox", { name: "搜索设置" });
  const theme = page.getByRole("button", { name: "主题设置", exact: true });
  for (const term of ["本机字体", "辅助色", "错误色"]) {
    await search.fill(term);
    await expect(theme).toBeVisible();
  }
  await theme.click();
  const dialog = page.getByRole("dialog", { name: "主题设置", exact: true });
  const font = dialog.getByRole("combobox", { name: "界面字体", exact: true });
  await expect(font).toBeVisible();
  for (const name of [
    "强调色",
    "辅助色",
    "主要文字色",
    "次要文字色",
    "信息色",
    "警告色",
    "错误色",
    "成功色",
  ]) {
    await expect(dialog.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await pick(font, "自定义");
  await dialog.getByRole("textbox", { name: "本机字体" }).fill("Georgia, serif");
  const info = dialog.getByRole("button", { name: "信息色", exact: true });
  await info.click();
  const editor = page.getByRole("dialog", { name: "信息色" });
  await editor.getByLabel("十六进制颜色").fill("#285a94");
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(info).toBeFocused();
  expect(await settings(page, lab)).not.toHaveProperty("info_color");
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => settings(page, lab))
    .toMatchObject({ info_color: "#285a94", font: "custom", font_family: "Georgia, serif" });
  await expect.poll(() => getColor(root(page), "--info")).toEqual([40, 90, 148]);

  const coldContext = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  const entry = /\/assets\/index-[\w-]+\.js$/;
  const gate = Promise.withResolvers();
  let entryBlocked = false;
  try {
    await coldContext.route(entry, async (route) => {
      entryBlocked = true;
      await gate.promise;
      await route.continue();
    });
    const coldPage = await coldContext.newPage();
    await coldPage.goto(`${lab.origin}/settings`, { waitUntil: "commit" });
    await expect.poll(() => entryBlocked, { message: "The cold entry script is held" }).toBe(true);
    await expect(coldPage.getByRole("status", { name: "正在启动面板…" })).toBeVisible();
    await expect.poll(() => getColor(root(coldPage), "--info")).toEqual([40, 90, 148]);
    await expect(root(coldPage)).toHaveCSS("font-family", /Georgia/);
    gate.resolve();
    await coldPage.getByRole("button", { name: "主题设置", exact: true }).click();
    const coldDialog = coldPage.getByRole("dialog", { name: "主题设置", exact: true });
    const coldInfo = coldDialog.getByRole("button", { name: "信息色", exact: true });
    await expect(coldInfo).toContainText("#285A94");
    await coldInfo.click();
    await coldPage
      .getByRole("dialog", { name: "信息色" })
      .getByRole("button", { name: "使用主题默认值" })
      .click();
    await coldDialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(() => settings(coldPage, lab)).not.toHaveProperty("info_color");
    await expect(root(coldPage)).toHaveCSS("font-family", /Georgia/);
    await expect
      .poll(() => root(coldPage).evaluate((element) => element.style.getPropertyValue("--info")))
      .toBe("");
  } finally {
    gate.resolve();
    await coldContext.unrouteAll({ behavior: "wait" });
    await coldContext.close();
  }
});

test("traffic canvas draws each skin’s upload and download colors in light and dark", async ({
  page,
  lab,
}, info) => {
  const palettes = {};
  for (const skin of ["classic", "flow"]) {
    for (const theme of ["light", "dark"]) {
      await write(page, lab, { skin, theme });
      await openPage(page, lab, "/");
      await expect(root(page)).toHaveAttribute("data-skin", skin);
      await expect(root(page)).toHaveAttribute("data-theme", theme);
      const chart = page.locator(".home-traffic-chart");
      const canvas = chart.getByRole("img", { name: /最近 .* 次流量采样/ });
      await expect(canvas).toBeVisible();
      const upload = await getColor(canvas, "--upload");
      const download = await getColor(canvas, "--download");
      expect(download).not.toEqual(upload);
      await expect
        .poll(() =>
          canvas.evaluate(
            (element, colors) => {
              const bitmap = element
                .getContext("2d")
                .getImageData(0, 0, element.width, element.height).data;
              return colors.map(([red, green, blue]) => {
                for (let index = 0; index < bitmap.length; index += 4) {
                  if (
                    bitmap[index + 3] > 230 &&
                    Math.abs(bitmap[index] - red) <= 3 &&
                    Math.abs(bitmap[index + 1] - green) <= 3 &&
                    Math.abs(bitmap[index + 2] - blue) <= 3
                  )
                    return true;
                }
                return false;
              });
            },
            [upload, download],
          ),
        )
        .toEqual([true, true]);
      palettes[`${skin}-${theme}`] = { upload, download };
    }
  }
  expect(palettes).toEqual({
    "classic-light": { upload: [236, 123, 56], download: [24, 124, 244] },
    "classic-dark": { upload: [248, 154, 86], download: [75, 163, 247] },
    "flow-light": { upload: [130, 162, 195], download: [7, 155, 139] },
    "flow-dark": { upload: [146, 177, 211], download: [75, 193, 173] },
  });
  await evidence(info, "traffic-series-palettes", { palettes });
});

async function measureContrast(locator, { gradient = false, thumb = false } = {}) {
  const screenshot = gradient
    ? await locator.screenshot({
        scale: "css",
        animations: "disabled",
        style: ".home-node-banner * { -webkit-text-fill-color: transparent !important; }",
      })
    : null;
  const measure = async (element, { image, thumb }) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const fill = (color) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    };
    const pixel = () => [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const luminance = (rgb) =>
      rgb
        .map((component) => component / 255)
        .map((component) =>
          component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4,
        )
        .reduce((sum, component, index) => sum + component * [0.2126, 0.7152, 0.0722][index], 0);
    const style = getComputedStyle(element);
    const sample = () => {
      const background = pixel();
      context.globalAlpha = Number(style.opacity);
      fill(thumb ? style.backgroundColor : style.color);
      context.globalAlpha = 1;
      const foreground = pixel();
      const light = Math.max(luminance(foreground), luminance(background));
      const dark = Math.min(luminance(foreground), luminance(background));
      return { foreground, background, ratio: (light + 0.05) / (dark + 0.05) };
    };
    if (image) {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(image)]));
      const inset = Math.min(Math.floor(bitmap.width / 4), Math.ceil(bitmap.height / 2));
      let worst;
      for (let column = inset; column < bitmap.width - inset; column += 2) {
        context.drawImage(bitmap, -column, -Math.floor(bitmap.height / 2));
        const result = sample();
        if (!worst || result.ratio < worst.ratio) worst = result;
      }
      bitmap.close();
      return worst;
    }
    const layers = [];
    for (let node = thumb ? element.parentElement : element; node; node = node.parentElement) {
      layers.unshift(getComputedStyle(node).backgroundColor);
    }
    fill("white");
    layers.forEach(fill);
    return sample();
  };
  return locator.evaluate(measure, { image: screenshot ? [...screenshot] : null, thumb });
}

test("settings glyphs, highlight text, connection labels and keyboard focus across skins", async ({
  page,
  lab,
  isMobile,
}) => {
  lab.replay.replaceConnections(0, 6);
  for (const skin of ["classic", "flow"]) {
    for (const theme of ["light", "dark"]) {
      await write(page, lab, { skin, theme });
      await openPage(page, lab, "/settings");
      await expect(skinPicker(page)).toBeVisible();
      await expect(root(page)).toHaveAttribute("data-theme", theme);
      const row = page.locator(".setting-group li > button:has(.setting-glyph)").first();
      await page.keyboard.press("Tab");
      await row.focus();
      await expect(row).toBeFocused();
      await expect(row).toHaveCSS("outline-style", "solid");
      await expect(row).toHaveCSS("outline-offset", /^-/);
      await expect(row).toHaveCSS("box-shadow", "none");
      if (!isMobile) {
        const trigger = page.locator(".traffic-heading");
        await trigger.focus();
        await expect(trigger).toBeFocused();
        await expect(trigger).not.toHaveCSS("box-shadow", "none");
      }
      if (skin === "classic") {
        const glyphs = page.locator(".setting-glyph");
        expect(await glyphs.count()).toBeGreaterThan(4);
        for (const glyph of await glyphs.all()) {
          const { ratio } = await measureContrast(glyph);
          expect(ratio, `${skin} ${theme} glyph`).toBeGreaterThanOrEqual(3);
        }
      } else {
        await page.evaluate(() => {
          const sample = document.createElement("span");
          sample.id = "highlight-sample";
          sample.style.cssText = "color:var(--highlight-text);background:var(--card)";
          document.body.append(sample);
        });
        const { ratio } = await measureContrast(page.locator("#highlight-sample"));
        expect(ratio, `${skin} ${theme} highlight`).toBeGreaterThanOrEqual(4.5);
      }
      await openPage(page, lab, "/connections");
      await page.locator('[data-connection-id="conn-00000"]').click();
      // The skeleton renders the same metrics, then replaces those nodes when the detail chunk resolves.
      await expect(page.getByRole("dialog").getByRole("tab").first()).toBeEnabled();
      const labels = page.locator(".inspector-metric > div");
      await expect(labels).toHaveCount(2);
      for (const label of await labels.all()) {
        const { ratio } = await measureContrast(label);
        expect(ratio, `${skin} ${theme} metric`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

async function bannerContrast(page) {
  const banner = page.locator(".home-node-banner");
  await expect(banner).toHaveCSS("background-image", /gradient\(/);
  await expect(banner.locator(".home-node-name")).toBeVisible();
  await expect(banner.locator('[data-slot="tag"]').first()).toBeVisible();
  const items = banner.locator('.home-node-name, .home-node-meta, [data-slot="tag"]');
  const samples = [];
  for (const item of await items.all()) {
    const sample = await measureContrast(item, { gradient: true });
    const label = await item.textContent();
    expect.soft(Math.min(...sample.foreground), label).toBeGreaterThanOrEqual(240);
    expect.soft(sample.ratio, `banner ${label}`).toBeGreaterThanOrEqual(4.5);
    samples.push(sample);
  }
  return samples;
}

async function selectedProxyContrast(page, lab, primary) {
  await openPage(page, lab, "/proxies");
  await setExpanded(page.getByRole("button", { name: "LAB", exact: true }));
  const card = page.locator('[data-group="LAB"] [data-selected="true"]');
  const member = card.locator("[data-member]");
  await expect(member).toHaveAttribute("aria-pressed", "true");
  expect(await getColor(card)).toEqual(primary.background);
  const samples = {
    name: await measureContrast(member),
    protocol: await measureContrast(member.locator("small").first()),
    delay: await measureContrast(card.locator(".the-check")),
  };
  for (const [label, sample] of Object.entries(samples)) {
    expect.soft(sample.foreground, `selected proxy ${label}`).toEqual(primary.foreground);
    expect.soft(sample.ratio, `selected proxy ${label}`).toBeGreaterThanOrEqual(4.5);
  }
  return samples;
}

test("primary action maintains white text and AA contrast in normal, hover, checkbox, banner, and selected proxy states", async ({
  page,
  lab,
}, info) => {
  const measurements = {};
  const skins = ["classic", "flow"];
  const expectWhiteForeground = (rgb, label) => {
    for (const channel of rgb) {
      expect
        .soft(channel, `${label} foreground channel (${rgb.join(",")})`)
        .toBeGreaterThanOrEqual(240);
    }
  };
  for (const skin of skins) {
    for (const theme of ["light", "dark"]) {
      await write(page, lab, { skin, theme });
      await openPage(page, lab, "/settings?tab=preferences");
      await expect(root(page)).toHaveAttribute("data-skin", skin);
      await expect(root(page)).toHaveAttribute("data-theme", theme);
      const save = page.getByRole("button", { name: "保存设置", exact: true });
      await expect(save).toBeEnabled();
      const palette = palettes[skin][theme];
      for (const [field, token] of Object.entries({
        primary: "--primary",
        primaryForeground: "--primary-foreground",
        secondary: "--highlight",
        foreground: "--foreground",
        muted: "--muted-foreground",
        error: "--destructive",
        success: "--success",
        warning: "--warning",
        paper: "--card",
        background: "--background",
      })) {
        const rgb = await getColor(root(page), token);
        const expected = Buffer.from(palette[field].slice(1), "hex");
        const delta = rgb.map((channel, index) => Math.abs(channel - expected[index]));
        expect(Math.max(...delta), `${skin} ${theme} ${token}`).toBeLessThanOrEqual(1);
      }
      const normal = await measureContrast(save);
      const state = { normal };
      measurements[`${skin}-${theme}`] = state;
      expect.soft(normal.ratio, `${skin} ${theme} default`).toBeGreaterThanOrEqual(4.5);
      expectWhiteForeground(normal.foreground, `${skin} ${theme} primary button`);
      if (info.project.name === "desktop") {
        await save.hover();
        await expect
          .poll(async () => (await measureContrast(save)).background)
          .not.toEqual(normal.background);
        // CSS transitions resolve before sampling the final hover state.
        await save.evaluate((element) =>
          Promise.all(element.getAnimations().map((animation) => animation.finished)),
        );
        state.hover = await measureContrast(save);
        expect.soft(state.hover.ratio, `${skin} ${theme} hover`).toBeGreaterThanOrEqual(4.5);
        expectWhiteForeground(state.hover.foreground, `${skin} ${theme} primary button hover`);
        await page.mouse.move(0, 0);
      }

      const firstCheckbox = page.locator('[data-slot="checkbox"]').first();
      await expect(firstCheckbox).toBeVisible();
      if ((await firstCheckbox.getAttribute("data-state")) !== "checked") {
        await firstCheckbox.click();
      }
      await expect(firstCheckbox).toHaveAttribute("data-state", "checked");
      const checkbox = await measureContrast(firstCheckbox);
      state.checkbox = checkbox;
      expect.soft(checkbox.ratio, `${skin} ${theme} checkbox`).toBeGreaterThanOrEqual(4.5);
      expectWhiteForeground(checkbox.foreground, `${skin} ${theme} checkbox`);

      await openPage(page, lab, "/");
      state.banner = await bannerContrast(page);
      state.proxy = await selectedProxyContrast(page, lab, normal);
    }
  }
  await evidence(info, "primary-contrast", { measurements });
});

test("custom colors preserve control, banner and latency contrast", async ({ page, lab }, info) => {
  const readings = {};
  for (const skin of ["classic", "flow"]) {
    for (const theme of ["light", "dark"]) {
      const accent = theme === "light" ? "#ffffff" : "#777777";
      const key = `${skin}-${theme}`;
      const state = {};
      readings[key] = state;
      await write(page, lab, { skin, theme, accent, secondary_color: "#ffffff" });
      await openPage(page, lab, "/settings?tab=preferences");
      const save = page.getByRole("button", { name: "保存设置", exact: true });
      await expect(save).toBeEnabled();
      state.normal = await measureContrast(save);
      expect(state.normal.background).toEqual([...Buffer.from(accent.slice(1), "hex")]);
      expect.soft(state.normal.ratio, key).toBeGreaterThanOrEqual(4.5);
      if (info.project.name === "desktop") {
        await save.hover();
        await expect
          .poll(async () => (await measureContrast(save)).background)
          .not.toEqual(state.normal.background);
        await save.evaluate((element) =>
          Promise.all(element.getAnimations().map((animation) => animation.finished)),
        );
        state.hover = await measureContrast(save);
        expect.soft(state.hover.ratio, `${key} hover`).toBeGreaterThanOrEqual(4.5);
        await page.mouse.move(0, 0);
      }
      await openPage(page, lab, "/settings");
      await page.getByRole("button", { name: "界面设置", exact: true }).click();
      const toggle = page.getByRole("switch", { name: "内核占用" });
      if (!(await toggle.isChecked())) await toggle.click();
      await expect(toggle).toBeChecked();
      state.thumb = await measureContrast(toggle.locator('[data-slot="switch-thumb"]'), {
        thumb: true,
      });
      expect.soft(state.thumb.ratio, `${key} switch`).toBeGreaterThanOrEqual(4.5);

      lab.replay.proxies["Replay A"].history = [{ delay: 300 }];
      lab.replay.proxies["Replay B"].history = [{ delay: 45 }];
      await openPage(page, lab, "/");
      state.banner = await bannerContrast(page);
      await page.getByRole("combobox", { name: /^节点/ }).click();
      const menu = page.getByRole("listbox");
      for (const tone of ["primary", "success"]) {
        const tag = menu.locator(`[data-tone="${tone}"]`);
        await expect(tag).toBeVisible();
        state[tone] = await measureContrast(tag);
        expect.soft(state[tone].ratio, `${key} ${tone}`).toBeGreaterThanOrEqual(4.5);
      }
      state.proxy = await selectedProxyContrast(page, lab, state.normal);
    }
  }
  await write(page, lab, { skin: "flow", theme: "dark", accent: "#00ff00" });
  await openPage(page, lab, "/");
  readings.saturated = await bannerContrast(page);
  await evidence(info, "custom-contrast", { readings });
});

test("notice tones maintain readable contrast across all skins and themes", async ({
  page,
  lab,
}, info) => {
  const measurements = {};
  const skins = ["classic", "flow"];
  let scenario = {
    hasUpdate: false,
    checkSucceeded: false,
    updateSupported: false,
    warningCode: "CHECK_RATE_LIMITED",
    warning: "访问 GitHub Release 受限，请稍后重试",
    warningEn: "GitHub Release access was rate-limited or unauthorized; retry later.",
    unsupportedReasonCode: "DEV_BUILD_UPDATE_DISABLED",
    unsupportedReason: "当前为开发构建（dev），请使用正式发布版本以启用应用内自更新",
    unsupportedReasonEn:
      "Running a development build; switch to an official release to enable self-update.",
    operation: null,
  };
  await page.route(/\/api\/system\/update(?:\/status)?(?:\?|$)/, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/status")) {
      return route.fulfill({
        json: {
          ...(scenario.operation ? { operation: scenario.operation } : {}),
          rollbackVersions: [],
        },
      });
    }
    return route.fulfill({
      json: {
        currentVersion: "v0.1.0",
        latestVersion: "v0.1.0",
        channel: "stable",
        hasUpdate: scenario.hasUpdate,
        checkSucceeded: scenario.checkSucceeded,
        deployment: "container",
        updateMode: "in-app-binary",
        restartMode: "automatic",
        updateSupported: scenario.updateSupported,
        cached: true,
        lastCheckedAt: "2026-12-14T10:00:00Z",
        ...(scenario.warningCode
          ? {
              warning: scenario.warning,
              warningCode: scenario.warningCode,
              warningEn: scenario.warningEn,
            }
          : {}),
        ...(!scenario.updateSupported
          ? {
              unsupportedReason: scenario.unsupportedReason,
              unsupportedReasonCode: scenario.unsupportedReasonCode,
              unsupportedReasonEn: scenario.unsupportedReasonEn,
            }
          : {}),
        build: {
          version: "v0.1.0",
          commit: "1234567",
          buildTime: "2026-12-14T00:00:00Z",
          buildType: "release",
          platform: "linux",
          arch: "amd64",
        },
      },
    });
  });

  const measureDialogNotices = (dialogName = "版本与更新") =>
    page.getByRole("dialog", { name: dialogName }).evaluate((dlg) => {
      const card = document.querySelector(".card-surface") || document.body;
      const sampleEl = (el, baseLayers) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const layers = baseLayers ? [...baseLayers] : [];
        if (!baseLayers) {
          for (let node = el; node; node = node.parentElement) {
            layers.unshift(getComputedStyle(node).backgroundColor);
          }
        }
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 1, 1);
        for (const c of layers) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 1, 1);
        }
        const bg = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
        const style = getComputedStyle(el);
        const opacity = Number(style.opacity || 1);
        ctx.globalAlpha = opacity;
        ctx.fillStyle = style.color;
        ctx.fillRect(0, 0, 1, 1);
        ctx.globalAlpha = 1;
        const fg = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
        const lum = (rgb) =>
          rgb
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
        return {
          text: (el.textContent || "").trim(),
          fg: `rgb(${fg.join(",")})`,
          bg: `rgb(${bg.join(",")})`,
          opacity,
          ratio: (l1 + 0.05) / (l2 + 0.05),
        };
      };
      const cardLayers = [];
      for (let node = card; node; node = node.parentElement) {
        cardLayers.unshift(getComputedStyle(node).backgroundColor);
      }
      const readings = {};
      for (const noticeEl of dlg.querySelectorAll('[data-slot="notice"]')) {
        const tone = noticeEl.getAttribute("data-tone") || "unknown";
        const msg = noticeEl.querySelector('[data-slot="notice-message"]') || noticeEl;
        const titleEl = msg.querySelector('[data-slot="notice-title"]') || msg;
        const detailEl = msg.querySelector('[data-slot="notice-detail"]');
        const noticeBg = getComputedStyle(noticeEl).backgroundColor;
        const cardCompositeLayers = [...cardLayers, noticeBg];
        readings[tone] = {
          dialogPrimary: sampleEl(titleEl),
          cardPrimary: sampleEl(titleEl, cardCompositeLayers),
          ...(detailEl
            ? {
                dialogSecondary: sampleEl(detailEl),
                cardSecondary: sampleEl(detailEl, cardCompositeLayers),
              }
            : {}),
        };
      }
      return readings;
    });

  for (const skin of skins) {
    for (const theme of ["light", "dark"]) {
      // Set Pass 1 scenario BEFORE navigating so desktop sidebar's initial /api/system/update query matches.
      scenario = {
        ...scenario,
        hasUpdate: false,
        checkSucceeded: false,
        updateSupported: false,
        warningCode: "CHECK_RATE_LIMITED",
        operation: null,
      };
      await write(page, lab, { skin, theme });
      await openPage(page, lab, "/settings");
      await expect(root(page)).toHaveAttribute("data-skin", skin);
      await expect(root(page)).toHaveAttribute("data-theme", theme);

      const skinReadings = {};

      // Pass 1: warning (top checkFailed banner) + neutral (unsupported slot)
      await page.locator("main").getByRole("button", { name: "版本与更新" }).click();
      const dialog = page.getByRole("dialog", { name: "版本与更新" });
      await expect(dialog.locator('[data-slot="notice"][data-tone="warning"]')).toBeVisible();
      await expect(dialog.locator('[data-slot="notice"][data-tone="neutral"]')).toBeVisible();
      Object.assign(skinReadings, await measureDialogNotices());
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);

      // Pass 2: error (failed operation)
      scenario = {
        ...scenario,
        checkSucceeded: true,
        updateSupported: true,
        warningCode: "",
        operation: {
          id: "op-err",
          action: "update",
          status: "failed",
          stage: "verifying",
          currentVersion: "v0.1.0",
          targetVersion: "v0.2.0",
          startedAt: "2026-12-14T10:00:00Z",
          updatedAt: "2026-12-14T10:00:01Z",
          finishedAt: "2026-12-14T10:00:01Z",
          needsRestart: false,
          error: {
            code: "UPDATE_CHECKSUM_MISMATCH",
            message: "安装包 hoprism.tar.gz 校验和不匹配",
            params: { asset: "hoprism.tar.gz" },
          },
        },
      };
      await openPage(page, lab, "/settings");
      await page.locator("main").getByRole("button", { name: "版本与更新" }).click();
      await expect(dialog.locator('[data-slot="notice"][data-tone="error"]')).toBeVisible();
      Object.assign(skinReadings, await measureDialogNotices());
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);

      // Pass 3: success (up-to-date)
      scenario = {
        ...scenario,
        hasUpdate: false,
        checkSucceeded: true,
        updateSupported: true,
        warningCode: "",
        operation: null,
      };
      await openPage(page, lab, "/settings");
      await page.locator("main").getByRole("button", { name: "版本与更新" }).click();
      await expect(dialog.locator('[data-slot="notice"][data-tone="success"]')).toBeVisible();
      Object.assign(skinReadings, await measureDialogNotices());
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);

      // Pass 4: info (real Notice inside DNS Override dialog on the same settings page)
      const dnsBtn = page
        .locator("main")
        .getByRole("button", { name: "编辑 DNS 覆写", exact: true });
      await dnsBtn.scrollIntoViewIfNeeded();
      await dnsBtn.click();
      const dnsDialog = page.getByRole("dialog", { name: "DNS 覆写" });
      await expect(dnsDialog.locator('[data-slot="notice"][data-tone="info"]')).toBeVisible();
      const dnsReadings = await measureDialogNotices("DNS 覆写");
      skinReadings.info = dnsReadings.info;
      skinReadings.dnsWarning = dnsReadings.warning;
      await page.keyboard.press("Escape");
      await expect(dnsDialog).toHaveCount(0);

      measurements[`${skin}-${theme}`] = skinReadings;
      for (const tone of ["info", "success", "warning", "dnsWarning", "error", "neutral"]) {
        const entry = skinReadings[tone];
        expect(entry, `${skin} ${theme} measured real ${tone} Notice`).toBeDefined();
        if (["warning", "neutral", "success"].includes(tone)) {
          expect(
            entry.dialogSecondary,
            `${skin} ${theme} ${tone} Notice missing secondary detail measurement`,
          ).toBeDefined();
          expect(
            entry.cardSecondary,
            `${skin} ${theme} ${tone} Notice missing card secondary detail measurement`,
          ).toBeDefined();
        }
        for (const key of ["dialogPrimary", "cardPrimary", "dialogSecondary", "cardSecondary"]) {
          if (!entry[key]) continue;
          expect
            .soft(
              entry[key].ratio,
              `${skin} ${theme} ${tone} ${key} (${entry[key].text}): ${entry[key].ratio.toFixed(4)}`,
            )
            .toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  }
  await evidence(info, "notice-contrast", { measurements });
});

test("unified self-hosted Twemoji font loads lazily on emoji text across all font presets", async ({
  page,
  lab,
}) => {
  // Exercise the bundled fallback even when the host has a native emoji font.
  const session = await page.context().newCDPSession(page);
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  await session.send("CSS.setLocalFontsEnabled", { enabled: false });
  const emojiFontStatuses = [];
  page.on("response", (response) => {
    if (/\/assets\/twemoji-[^/]+\.woff2/i.test(response.url())) {
      emojiFontStatuses.push(response.status());
    }
  });

  await openPage(page, lab, "/");
  await expect(root(page)).not.toHaveAttribute("data-flag-fallback");
  await expect
    .poll(() => root(page).evaluate((element) => getComputedStyle(element).fontFamily))
    .toMatch(/^"?Inter"?,.*Twemoji/);

  const monoFamily = await page.evaluate(async () => {
    const plain = document.createElement("span");
    plain.className = "font-mono";
    plain.textContent = "0123456789 # * © ® ™ → ↑ ↓ ⌘";
    document.body.appendChild(plain);
    await document.fonts.ready;
    const computed = getComputedStyle(plain).fontFamily;
    plain.remove();
    return computed;
  });
  expect(monoFamily).toMatch(/JetBrains Mono.*Twemoji/);
  expect(emojiFontStatuses).toEqual([]);

  for (const preset of ["sans", "serif", "mono"]) {
    await write(page, lab, { font: preset });
    await openPage(page, lab, "/");
    await expect(root(page)).toHaveAttribute("data-font", preset);
    await expect
      .poll(() => root(page).evaluate((element) => getComputedStyle(element).fontFamily))
      .toContain("Twemoji");
  }

  await write(page, lab, { font: "custom", font_family: "Georgia, serif" });
  await openPage(page, lab, "/");
  await expect(root(page)).toHaveAttribute("data-font", "custom");
  await expect
    .poll(() => root(page).evaluate((element) => getComputedStyle(element).fontFamily))
    .toMatch(/Twemoji.*Georgia/);

  const loadedFace = await page.evaluate(async () => {
    const probe = document.createElement("span");
    probe.textContent = "🇭🇰 DMIT VLESS REALITY-dmit-vision-mac-mini|📊91.57GB|⏳26D";
    document.body.appendChild(probe);
    await document.fonts.ready;
    const loaded = Array.from(document.fonts).some(
      (face) => face.family.includes("Twemoji") && face.status === "loaded",
    );
    probe.remove();
    return loaded;
  });
  expect(loadedFace).toBe(true);
  expect(emojiFontStatuses).toContain(200);

  const metrics = await page.evaluate(async () => {
    await document.fonts.ready;
    function inkHeight(font, text) {
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 80;
      const ctx = canvas.getContext("2d");
      ctx.font = font;
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#000";
      ctx.fillText(text, 16, 56);
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let minY = height;
      let maxY = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (data[(y * width + x) * 4 + 3] > 10) {
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      return maxY >= minY ? maxY - minY + 1 : 0;
    }

    const lineHeight = (text) => {
      const box = document.createElement("div");
      box.style.cssText =
        'font-size:14px; line-height:normal; font-family:Inter, "Noto Sans SC", "Twemoji", sans-serif;';
      box.textContent = text;
      document.body.appendChild(box);
      const h = box.getBoundingClientRect().height;
      box.remove();
      return h;
    };

    return {
      interH: inkHeight("14px Inter", "H"),
      flagHK: inkHeight("14px Twemoji", "🇭🇰"),
      asciiLine: lineHeight("DMIT VLESS"),
      emojiLine: lineHeight("🇭🇰 DMIT|📊91.57GB|⏳26D"),
    };
  });
  expect(metrics.flagHK).toBeGreaterThanOrEqual(12);
  expect(metrics.flagHK).toBeGreaterThanOrEqual(metrics.interH);
  expect(metrics.emojiLine).toBe(metrics.asciiLine);
});
