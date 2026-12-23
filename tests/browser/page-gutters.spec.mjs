import { evidence, expect, openPage, test } from "./fixture.mjs";

const routes = [
  ["/proxies", ".proxy-lanes, .proxy-card-grid", ".proxy-header"],
  ["/profile", ".profile-import-row", '[aria-label="订阅文件链接"]'],
  ["/", ".home-grid", '[aria-label="首页设置"]'],
  ["/connections", ".connection-results", 'input[placeholder="过滤条件"]'],
  ["/rules", ".rule-sheet", '[aria-label="刷新规则"]'],
  ["/logs", ".log-results", 'input[placeholder="过滤条件"]'],
  ["/unlock", ".unlock-grid", 'button:enabled:has-text("测试全部")'],
  ["/settings", ".settings-search-row", '[aria-label="搜索设置"]'],
  ...["preferences", "core", "backends", "dns"].map((tab) => [
    `/settings?tab=${tab}`,
    '.settings-detail-page [data-slot="panel"]',
    tab === "backends" ? 'button:has-text("添加后端")' : ".settings-detail-page input",
  ]),
];

const loadedView = {
  "/": "[data-traffic-metric]",
  "/proxies": "[data-proxy-header]",
  "/connections": "[data-connection-id]",
  "/rules": "[data-rule-index]",
  "/logs": "[data-log-id]",
};

test("all workspace layouts share the classic geometry in light and dark", async ({
  page,
  lab,
}, info) => {
  const width = info.project.name === "mobile" ? 320 : 1920;
  await page.setViewportSize({ width, height: width === 320 ? 760 : 990 });
  const measurements = {};
  const skins = ["classic", "flow"];
  for (const skin of skins) {
    for (const theme of ["light", "dark"]) {
      expect(
        (await page.request.put(`${lab.origin}/api/settings`, { data: { skin, theme } })).ok(),
      ).toBe(true);
      const key = `${skin}-${theme}`;
      const views = {};
      measurements[key] = views;
      for (const [path, selector, ready] of routes) {
        await openPage(page, lab, path);
        const control = page.locator("main").locator(ready).first();
        await expect(control).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        if (loadedView[path]) await expect(page.locator(loadedView[path]).first()).toBeVisible();
        const content = page.locator(selector).first();
        await expect(content).toBeVisible();
        const bounds = await content.evaluate(async (node) => {
          await document.fonts.ready;
          const section = node.closest(".page-shell");
          const header = section.querySelector(".page-head");
          const title = header.querySelector("h1");
          const titleStyle = getComputedStyle(title);
          const box = node.getBoundingClientRect();
          const frame = section.getBoundingClientRect();
          const scroll = node.closest(".page-scroll, .proxy-list-scroll");
          const scrollbar = scroll ? scroll.offsetWidth - scroll.clientWidth : 0;
          const measure = (element) => {
            if (!element) return null;
            const { x, y, width, height } = element.getBoundingClientRect();
            return [x, y, width, height].map((value) => Math.round(value));
          };
          return {
            gutter: parseFloat(getComputedStyle(section).getPropertyValue("--page-gutter")),
            left: Math.round(box.left - frame.left),
            right: Math.round(frame.right - box.right - scrollbar),
            top: Math.round(box.top - frame.top),
            heading: Math.round(title.getBoundingClientRect().left - frame.left),
            overflow: Math.max(
              section.scrollWidth - section.clientWidth,
              document.documentElement.scrollWidth - innerWidth,
            ),
            frame: measure(section),
            header: measure(header),
            title: {
              fontFamily: titleStyle.fontFamily,
              fontSize: titleStyle.fontSize,
              fontWeight: titleStyle.fontWeight,
              lineHeight: titleStyle.lineHeight,
            },
            rail: measure(document.querySelector(".rail-surface")),
          };
        });
        const controlBox = await control.boundingBox();
        bounds.control = Object.values(controlBox).map((value) => Math.round(value));
        views[path] = bounds;
        expect.soft(bounds.left, `${path} left`).toBe(bounds.gutter);
        expect.soft(bounds.heading, `${path} heading`).toBe(bounds.gutter);
        if (path === "/proxies") {
          // The proxy list also reserves space for the group navigator.
          expect.soft(bounds.right, `${path} right`).toBeGreaterThan(bounds.gutter);
        } else expect.soft(bounds.right, `${path} right`).toBe(bounds.gutter);
        expect.soft(bounds.overflow, `${path} horizontal overflow`).toBeLessThanOrEqual(1);
        if (key !== "classic-light")
          expect.soft(bounds, `${key} ${path}`).toEqual(measurements["classic-light"][path]);
        if (path === "/") {
          const fonts = await page.locator("html").evaluate((element) => {
            const style = getComputedStyle(element);
            return { body: style.fontFamily, mono: style.getPropertyValue("--font-mono") };
          });
          expect.soft(fonts.body, `${key} body font`).toMatch(/^Inter,/);
          expect.soft(fonts.mono, `${key} monospace font`).toContain("JetBrains Mono");
        }
      }
    }
  }
  await evidence(info, "theme-layouts", { width, measurements });
});
