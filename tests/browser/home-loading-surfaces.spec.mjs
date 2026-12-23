import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, test } from "./fixture.mjs";

const appearance = (locator) =>
  locator.evaluate((element) => {
    const colorProbe = document.createElement("span");
    colorProbe.style.backgroundColor = "var(--surface)";
    element.append(colorProbe);
    const surfaceColor = getComputedStyle(colorProbe).backgroundColor;
    colorProbe.remove();
    const style = getComputedStyle(element);
    return {
      color: style.backgroundColor,
      surfaceColor,
      image: style.backgroundImage,
      shadow: style.boxShadow,
      decoration: getComputedStyle(element, "::before").content,
    };
  });

for (const theme of ["light", "dark"]) {
  test(`classic ${theme} home placeholders stay neutral until the node and mode are ready`, async ({
    page,
    lab,
  }, info) => {
    const chunk = Promise.withResolvers(),
      config = Promise.withResolvers();
    const directory = process.env.HOPRISM_EVIDENCE_DIR;
    const shot = async (state) => {
      if (!directory) return;
      await mkdir(directory, { recursive: true });
      const filename = `${info.project.name}-classic-${theme}-home-${state}`;
      const screenshot = { scale: "css", animations: "disabled" };
      await page.locator("main .page-scroll").evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.screenshot({ ...screenshot, path: join(directory, `${filename}.png`) });
      if (info.project.name === "mobile" && state !== "route-pending") {
        await banner.screenshot({ ...screenshot, path: join(directory, `${filename}-node.png`) });
        await mode.screenshot({ ...screenshot, path: join(directory, `${filename}-mode.png`) });
      }
    };
    expect(
      (
        await page.request.patch(`${lab.origin}/api/settings`, { data: { skin: "classic", theme } })
      ).ok(),
    ).toBe(true);
    await page.addInitScript(
      ({ theme }) => {
        localStorage.setItem("hoprism.shellSkin", "classic");
        localStorage.setItem("hoprism.shellTheme", theme);
      },
      { theme },
    );
    await page.route(/\/assets\/Overview-[\w-]+\.js$/, async (route) => {
      await chunk.promise;
      await route.continue();
    });
    await page.route("**/api/backends/primary/core", async (route) => {
      if (route.request().postDataJSON()?.op === "config") await config.promise;
      await route.continue();
    });

    const banner = page.locator(".home-node-summary");
    const mode = page.locator(".home-mode-card p");
    const root = page.locator("html");
    const headingSymbol = (title) =>
      page
        .locator('[data-slot="panel"]')
        .filter({ has: page.getByRole("heading", { name: title, exact: true }) })
        .locator('[data-slot="panel-symbol"]');
    const verifyNeutral = async (locator) => {
      await expect(locator).toBeVisible();
      const value = await appearance(locator);
      expect(value.color).toBe(value.surfaceColor);
      return value;
    };
    const verifyPending = async (stage, symbolsArePending) => {
      const node = await verifyNeutral(banner);
      expect(node).toMatchObject({ image: "none", shadow: "none", decoration: "none" });
      const description = await verifyNeutral(mode);
      await expect(mode.locator(".skeleton-block")).toBeVisible();
      await expect(mode.locator("svg")).toHaveCount(0);
      const icons = {};
      for (const title of ["当前节点", "代理模式"]) {
        const symbol = headingSymbol(title);
        if (symbolsArePending) {
          await expect(symbol.locator(".skeleton-block")).toBeVisible();
          icons[title] = await verifyNeutral(symbol);
        } else {
          await expect(symbol.locator("svg")).toBeVisible();
        }
      }
      await shot(stage);
      return { node, description, icons };
    };

    try {
      await page.goto(lab.origin, { waitUntil: "domcontentloaded" });
      await expect(root).toHaveAttribute("data-skin", "classic");
      await expect(root).toHaveAttribute("data-theme", theme);
      const routeStatus = page.locator('main [aria-busy="true"]').first();
      await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
      await expect(routeStatus).toBeVisible();
      await expect(routeStatus.locator("button, input, a[href]")).toHaveCount(0);
      await expect(routeStatus.locator(".skeleton-block").first()).toBeVisible();
      await expect(banner).toHaveCount(0);
      await expect(mode).toHaveCount(0);
      await shot("route-pending");

      chunk.resolve();
      await expect(
        page.getByRole("status", { name: "正在读取代理组和节点", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("status", { name: "正在读取代理模式", exact: true }),
      ).toBeVisible();
      const data = await verifyPending("cards-pending", false);

      config.resolve();
      await expect(page.getByRole("combobox", { name: /^代理组/ })).toBeVisible();
      await expect(mode).toContainText("按配置规则顺序匹配");
      await expect(mode.locator("svg")).toBeVisible();
      const readyNode = await appearance(banner),
        readyMode = await appearance(mode);
      expect(readyNode.image).toContain("gradient(");
      expect(readyNode.shadow).not.toBe("none");
      expect(readyNode.decoration).not.toBe("none");
      expect(readyMode.color).not.toBe(readyMode.surfaceColor);
      await shot("ready");
      await evidence(info, `classic-${theme}-home-loading-surfaces`, {
        data,
        readyNode,
        readyMode,
      });
    } finally {
      chunk.resolve();
      config.resolve();
    }
  });
}
