import { evidence, expect, test } from "./fixture.mjs";

const routes = [
  ["Overview", "/", "首页", '[aria-label="首页设置"]'],
  ["Proxies", "/proxies", "代理组", '[aria-label="显示选项"]'],
  ["Profiles", "/profile", "订阅", 'input[placeholder="订阅文件链接"]'],
  ["Connections", "/connections?view=closed&q=fixture", "连接", 'input[placeholder="过滤条件"]'],
  ["Rules", "/rules", "规则", '[aria-label="刷新规则"]'],
  ["Logs", "/logs", "日志", 'input[placeholder="过滤条件"]'],
  ["Unlock", "/unlock", "解锁测试", 'button:enabled:has-text("测试全部")'],
  ["Settings", "/settings", "设置", 'input[placeholder="搜索设置"]'],
];

for (const [chunk, path, title, control] of routes) {
  test(`delaying the ${chunk} chunk preserves its page frame`, async ({ page, lab }, info) => {
    const gate = Promise.withResolvers(),
      requested = Promise.withResolvers();
    await page.route(new RegExp(`/assets/${chunk}-[\\w-]+\\.js$`), async (route) => {
      requested.resolve();
      await gate.promise;
      await route.continue();
    });
    const heading = page.locator("main h1"),
      ready = page.locator("main").locator(control);
    const frame = () =>
      heading.evaluate((element) => {
        function box(node) {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        }
        return {
          heading: box(element),
          header: box(element.closest("header")),
          page: box(element.closest("section")),
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
    try {
      await page.goto(`${lab.origin}${path}`, { waitUntil: "domcontentloaded" });
      await requested.promise;
      await expect(heading).toContainText(title);
      await expect(ready).toHaveCount(0);
      await expect(page.getByRole("button", { name: "开源许可与第三方致谢" })).toHaveCount(0);
      const status = page.locator('main [aria-busy="true"]').first();
      await expect(status).toBeVisible();
      await expect(status.locator(".skeleton-block").first()).toHaveCSS("animation-name", "none");
      const before = await frame();
      gate.resolve();
      await expect(ready).toBeVisible();
      const after = await frame();
      for (const area of ["heading", "header", "page"])
        for (const key of ["x", "y", "width", "height"]) {
          // Simplified RouteSkeleton omits route-specific mobile header action bars, so allow vertical slack there.
          const slack =
            info.project.name === "mobile" &&
            ((area === "heading" && key === "y") || (area === "header" && key === "height"))
              ? 100
              : 1;
          expect(
            Math.abs(before[area][key] - after[area][key]),
            `${area}.${key}: ${before[area][key]} → ${after[area][key]}`,
          ).toBeLessThanOrEqual(slack);
        }
      expect(before.overflow).toBeLessThanOrEqual(1);
      expect(after.overflow).toBeLessThanOrEqual(1);
      await evidence(info, `skeleton-route-${chunk}`, { before, after });
    } finally {
      gate.resolve();
    }
  });
}
