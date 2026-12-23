import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { readGlobePixels } from "./globe-pixels.mjs";

test("the first visible globe has land even when the texture arrives after the last connection frame", async ({
  page,
  lab,
  browser,
}, info) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      ...descriptor,
      set(value) {
        if (typeof value === "string" && value.startsWith("data:image/png;base64,")) {
          window.releaseDelayedLandTexture = () => descriptor.set.call(this, value);
        } else descriptor.set.call(this, value);
      },
    });
  });
  await openPage(page, lab, "/");
  await page.getByRole("button", { name: "拓扑 / 地球" }).click();
  const atlas = page.getByRole("region", { name: "路由地图" });
  await atlas.getByRole("button", { name: "暂停", exact: true }).click();
  await atlas.getByRole("button", { name: "地球", exact: true }).click();
  await page.waitForFunction(() => typeof window.releaseDelayedLandTexture === "function");
  await expect(atlas.getByRole("status")).toHaveAccessibleName("正在加载地球底图…");
  const canvas = atlas.locator("canvas");
  await expect(canvas).toBeHidden();
  await page.evaluate(() => window.releaseDelayedLandTexture());
  await expect(canvas).toBeVisible();
  await expect(atlas.getByRole("status")).toHaveCount(0);
  const { landEdges } = await readGlobePixels(canvas);
  await evidence(info, "globe-first-visible", {
    browser: browser.version(),
    landEdges,
  });
  expect(
    landEdges,
    "native land texture, excluding route overlays and the globe rim",
  ).toBeGreaterThan(100);
  if (process.env.HOPRISM_EVIDENCE_DIR) {
    await mkdir(process.env.HOPRISM_EVIDENCE_DIR, { recursive: true });
    await atlas.screenshot({
      path: join(process.env.HOPRISM_EVIDENCE_DIR, `${info.project.name}-globe-first-visible.png`),
    });
  }
});

test("a stopped globe repaints its canvas when appearance changes", async ({ page, lab }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openPage(page, lab, "/");
  await page.getByRole("button", { name: "拓扑 / 地球" }).click();
  const atlas = page.getByRole("region", { name: "路由地图" });
  await atlas.getByRole("button", { name: "暂停", exact: true }).click();
  await atlas.getByRole("button", { name: "地球", exact: true }).click();
  const canvas = atlas.locator("canvas");
  await expect(canvas).toBeVisible();
  const light = await readGlobePixels(canvas);

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(async () => (await readGlobePixels(canvas)).centerLightness)
    .toBeLessThan(light.centerLightness - 35);
  const dark = await readGlobePixels(canvas);

  const coloring = atlas.getByLabel("地球着色");
  await pick(coloring, "浅色地球");
  await expect
    .poll(async () => (await readGlobePixels(canvas)).centerLightness)
    .toBeGreaterThan(dark.centerLightness + 35);
});
