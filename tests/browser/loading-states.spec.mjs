import { evidence, expect, openPage, test, useBootstrapFallback } from "./fixture.mjs";

for (const compact of [false, true])
  test(`cold HTML, discovery and mounted page share the ${compact ? "saved compact" : "default"} frame`, async ({
    page,
    lab,
  }, info) => {
    await useBootstrapFallback(page);
    const script = Promise.withResolvers(),
      discovery = Promise.withResolvers(),
      preferences = Promise.withResolvers();
    if (compact) {
      await page.request.patch(`${lab.origin}/api/settings`, {
        data: { collapse_navbar: true, theme: "dark" },
      });
      await openPage(page, lab, "/rules");
      await expect
        .poll(() =>
          page.evaluate(() => [
            localStorage.getItem("hoprism.shellRail"),
            localStorage.getItem("hoprism.shellTheme"),
          ]),
        )
        .toEqual(["true", "dark"]);
    }
    await page.route(/\/assets\/index-[\w-]+\.js$/, async (route) => {
      await script.promise;
      await route.continue();
    });
    await page.route("**/api/backends", async (route) => {
      await discovery.promise;
      await route.continue();
    });
    await page.route("**/api/settings", async (route) => {
      await preferences.promise;
      await route.continue();
    });
    const frame = () =>
      page.locator(".shell .content").evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      });
    const railSlots = () =>
      page.locator(".shell").evaluate((shell) =>
        Object.fromEntries(
          [
            ".the-logo",
            ".sidebar-search",
            ".the-menu",
            ".topbar",
            ".mobile-brand .logo-mark",
            ".backend-select",
          ].map((selector) => {
            const box = shell.querySelector(selector)?.getBoundingClientRect();
            return [selector, box?.width ? [box.x, box.y, box.height] : []];
          }),
        ),
      );
    try {
      await page.goto(`${lab.origin}/rules`, { waitUntil: "commit" });
      const html = page.getByRole("status", { name: "正在启动面板…" });
      await expect(html.locator(".outline-title")).toBeVisible();
      if (compact) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      const beforeScript = await frame();
      const initialRail = await railSlots();
      script.resolve();
      const waiting = page.getByRole("status", { name: "连接管理服务…" });
      await expect(waiting).toBeVisible();
      const beforeBackend = await frame();
      expect(beforeBackend).toEqual(beforeScript);
      expect(await railSlots()).toEqual(initialRail);
      await expect(waiting.locator("button, input, a[href]")).toHaveCount(0);
      discovery.resolve();
      await expect(page.getByRole("button", { name: "刷新规则" })).toBeVisible();
      expect(await frame()).toEqual(beforeScript);
      const settingsRead = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/settings",
      );
      preferences.resolve();
      await settingsRead;
      if (compact) await expect(page.locator(".shell")).toHaveClass(/rail-small/);
      const after = await frame();
      const readyRail = await railSlots();
      for (const [selector, initial] of Object.entries(initialRail)) {
        expect(readyRail[selector], selector).toHaveLength(initial.length);
        for (let i = 0; i < initial.length; i++) {
          expect(Math.abs(initial[i] - readyRail[selector][i]), selector).toBeLessThanOrEqual(1);
        }
      }
      for (const key of Object.keys(after))
        expect(Math.abs(after[key] - beforeScript[key])).toBeLessThanOrEqual(1);
      await expect(page.locator(".boot-placeholder")).toHaveCount(0);
      await evidence(info, `skeleton-app-shell${compact ? "-compact" : ""}`, {
        beforeScript,
        beforeBackend,
        after,
      });
    } finally {
      script.resolve();
      discovery.resolve();
      preferences.resolve();
    }
  });

test("first connection frame is distinct from connected, empty and offline", async ({
  page,
  lab,
}) => {
  let socket;
  await page.routeWebSocket(/\/stream\/connections(?:\?|$)/, (candidate) => {
    socket = candidate;
  });
  await openPage(page, lab, "/connections");
  const placeholder = page.getByRole("status", { name: "正在读取连接快照…" });
  await expect(placeholder).toBeVisible();
  await expect(placeholder.locator(".skeleton-block").first()).toHaveCSS("animation-name", "none");
  await expect(page.getByText("暂无连接", { exact: true })).toHaveCount(0);
  await expect.poll(() => Boolean(socket)).toBe(true);
  socket.send(JSON.stringify({ uploadTotal: 0, downloadTotal: 0, connections: null }));
  await expect(page.getByText("暂无连接", { exact: true })).toBeVisible();
  await expect(placeholder).toHaveCount(0);
  socket.close({ code: 1013, reason: "fixture-offline" });
  await expect(page.getByText("数据流已断开，正在重连", { exact: false }).first()).toBeVisible();
});

test("rules retain painted rows during refetch; initial failures do not spin or say empty", async ({
  page,
  lab,
}) => {
  let release,
    reject = false;
  const routePattern = "**/api/backends/*/core";
  async function intercept(route) {
    if (route.request().postDataJSON()?.op !== "rules") return route.continue();
    if (reject) return route.fulfill({ status: 502, json: { message: "测试：无法读取规则" } });
    await new Promise((resolve) => {
      release = resolve;
    });
    await route.continue();
  }
  await page.route(routePattern, intercept);
  await openPage(page, lab, "/rules");
  const waiting = page.getByRole("status", { name: "正在读取规则", exact: true }),
    first = page.locator("[data-rule-index]").first();
  await expect(waiting).toBeVisible();
  await expect(page.getByText("暂无规则", { exact: true })).toHaveCount(0);
  await expect.poll(() => typeof release).toBe("function");
  release();
  await expect(first).toBeVisible();
  await expect(waiting).toHaveCount(0);
  release = null;
  await page.getByRole("button", { name: "刷新规则" }).click();
  await expect.poll(() => typeof release).toBe("function");
  await expect(first).toBeVisible();
  await expect(waiting).toHaveCount(0);
  release();
  await expect(page.getByRole("button", { name: "刷新规则" })).toBeEnabled();
  reject = true;
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "无法读取规则" })).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByText("暂无规则", { exact: true })).toHaveCount(0);
});

test.describe("first-connect gate skeleton", () => {
  test.use({ freshWorkspace: true });

  test("fresh workspace cold HTML, discovery and form mount stay on the centered first-connect card without flashing sidebar", async ({
    page,
    lab,
  }, info) => {
    await useBootstrapFallback(page);
    const script = Promise.withResolvers(),
      session = Promise.withResolvers(),
      discovery = Promise.withResolvers(),
      formChunk = Promise.withResolvers();
    await page.route(/\/assets\/index-[\w-]+\.js$/, async (route) => {
      await script.promise;
      await route.continue();
    });
    await page.route("**/api/auth/session", async (route) => {
      await session.promise;
      await route.continue();
    });
    await page.route("**/api/backends", async (route) => {
      await discovery.promise;
      await route.continue();
    });
    await page.route(/\/assets\/ControllerForm-[\w-]+\.js$/, async (route) => {
      await formChunk.promise;
      await route.continue();
    });
    try {
      await page.goto(lab.origin, { waitUntil: "commit" });
      await expect(page.locator("html")).toHaveAttribute("data-boot-surface", "first-connect");
      const coldCard = page.locator('[data-slot="gate-card"]');
      await expect(coldCard).toBeVisible();
      await expect(coldCard.getByRole("heading", { name: "连接第一个内核" })).toBeVisible();
      await expect(coldCard.getByRole("status", { name: "正在启动面板…" })).toBeVisible();
      await expect(page.locator(".boot-placeholder")).toHaveCount(0);
      await expect(page.locator(".sidebar")).toHaveCount(0);
      await expect(page.getByText("实时状态")).toHaveCount(0);
      await expect(coldCard.locator("button,input,select,a[href]")).toHaveCount(0);
      const coldBox = await coldCard.boundingBox();

      script.resolve();
      const connectingStatus = page.getByRole("status", { name: "连接管理服务…" });
      await expect(connectingStatus).toBeVisible();
      await expect(page.locator(".boot-placeholder")).toHaveCount(0);
      await expect(page.locator(".sidebar")).toHaveCount(0);
      await expect(page.getByText("实时状态")).toHaveCount(0);
      await expect(coldCard.locator("button,input,select,a[href]")).toHaveCount(0);
      const sessionBox = await coldCard.boundingBox();
      expect(Math.abs(sessionBox.x - coldBox.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(sessionBox.width - coldBox.width)).toBeLessThanOrEqual(1);

      session.resolve();
      await expect(connectingStatus).toBeVisible();
      await expect(page.locator(".boot-placeholder")).toHaveCount(0);
      await expect(coldCard.locator("button,input,select,a[href]")).toHaveCount(0);

      discovery.resolve();
      await expect(coldCard.getByRole("status", { name: "正在加载内核连接表单…" })).toBeVisible();
      await expect(page.locator(".boot-placeholder")).toHaveCount(0);

      formChunk.resolve();
      await expect(page.getByLabel("控制器地址")).toBeVisible();
      await expect(page.getByRole("button", { name: "测试连接" })).toBeVisible();
      await expect(page.getByRole("button", { name: "连接并进入面板" })).toBeVisible();
      await expect(page.getByRole("button", { name: "恢复面板备份" })).toBeVisible();
      await expect(page.locator(".boot-placeholder")).toHaveCount(0);
      const mountedBox = await coldCard.boundingBox();
      expect(Math.abs(mountedBox.x - coldBox.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(mountedBox.width - coldBox.width)).toBeLessThanOrEqual(1);

      await evidence(info, "skeleton-first-connect-cold-boot", {
        bootSurface: "first-connect",
        coldBox,
        sessionBox,
        mountedBox,
      });
    } finally {
      script.resolve();
      session.resolve();
      discovery.resolve();
      formChunk.resolve();
    }
  });

  test("first-connect gate renders a form skeleton inside GateFrame while ControllerForm loads", async ({
    page,
    lab,
  }, info) => {
    const chunk = Promise.withResolvers();
    await page.route(/\/assets\/ControllerForm-[\w-]+\.js$/, async (route) => {
      await chunk.promise;
      await route.continue();
    });
    try {
      await page.goto(lab.origin);
      await expect(page.getByRole("heading", { name: "连接第一个内核" })).toBeVisible();
      const card = page.locator('[data-slot="gate-card"]');
      await expect(card).toBeVisible();
      await expect(page.locator(".boot-placeholder")).toHaveCount(0);
      const skeleton = card.getByRole("status", { name: "正在加载内核连接表单…" });
      await expect(skeleton).toBeVisible();
      await expect(skeleton.locator("button,input,select,[tabindex]")).toHaveCount(0);
      const cardNode = await card.elementHandle();
      chunk.resolve();
      await expect(page.getByLabel("控制器地址")).toBeVisible();
      await expect(page.getByRole("button", { name: "测试连接" })).toBeVisible();
      await expect(page.getByRole("button", { name: "连接并进入面板" })).toBeVisible();
      await expect(page.getByRole("button", { name: "恢复面板备份" })).toBeVisible();
      await expect(skeleton).toHaveCount(0);
      expect(await cardNode.evaluate((node) => node.isConnected)).toBe(true);
      await evidence(info, "skeleton-first-connect", {
        stayedInsideGateCard: true,
        noWorkspaceBootFallback: true,
      });
    } finally {
      chunk.resolve();
    }
  });

  test("first-connect restore backup opens restore-mode dialog", async ({ page, lab }) => {
    await page.goto(lab.origin);
    await expect(page.getByRole("heading", { name: "连接第一个内核" })).toBeVisible();
    const trigger = page.getByRole("button", { name: "恢复面板备份", exact: true });
    await expect(trigger).toBeVisible();
    await trigger.click();

    const dialog = page.getByRole("dialog", { name: "恢复面板备份", exact: true });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("dialog", { name: "面板完整备份", exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "创建完整备份" })).toHaveCount(0);

    const importBtn = dialog.getByRole("button", { name: "导入备份文件", exact: true });
    await expect(importBtn).toBeVisible();
    await expect(importBtn).toHaveAttribute("data-variant", "default");
    await expect(dialog.getByLabel("解密口令（加密备份填写）")).toBeVisible();
    await expect(dialog.getByText("未检测到可用备份", { exact: true })).toBeVisible();

    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "连接第一个内核" })).toBeVisible();
  });
});
