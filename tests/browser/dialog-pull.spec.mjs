import { evidence, expect, openPage, test } from "./fixture.mjs";
import { swipeTouch } from "./touch.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
test("read-only dialogs dismiss by deliberate pull but ignore scroll, controls, cancellation and drafts", async ({
  page,
  lab,
}, info) => {
  test.skip(
    info.project.name !== "mobile",
    "Uses actual Chromium touch input on a narrow viewport",
  );
  const session = await page.context().newCDPSession(page),
    modal = page.getByRole("dialog");
  const pull = (target, dx = 0, dy = 136, cancel = false) =>
    swipeTouch(session, target, dx, dy, cancel);
  const dismiss = async (title) => {
    await pull(modal.getByRole("heading", { name: title, exact: true }));
    await expect(modal).toHaveCount(0);
  };
  try {
    await page.route("**/api/backends/primary/core", async (route) => {
      if (route.request().postDataJSON().op !== "ruleProviders") return route.continue();
      const providers = Object.fromEntries(
        Array.from({ length: 64 }, (_, index) => {
          const name = `Fixture ${String(index).padStart(3, "0")}`;
          return [name, { name, vehicleType: "HTTP", behavior: "Domain", ruleCount: 4 }];
        }),
      );
      return route.fulfill({ json: { providers } });
    });
    await openPage(page, lab, "/rules");
    const rules = button(page, "规则集合");
    await rules.tap();
    const title = modal.getByRole("heading", { name: "规则集合", exact: true });
    await expect(title).toBeVisible();
    await pull(title, 0, 26);
    await expect(modal).toBeVisible();
    await pull(title, 95, 9);
    await expect(modal).toBeVisible();
    await pull(title, 0, 140, true);
    await expect(modal).toBeVisible();
    const list = modal.getByRole("region", { name: "规则集合列表" });
    await list.evaluate((element) => {
      element.scrollTop = 390;
    });
    const item = modal.locator('[data-tooltip-content="Fixture 010"]');
    await item.scrollIntoViewIfNeeded();
    const before = await list.evaluate((element) => element.scrollTop);
    expect(before).toBeGreaterThan(220);
    await pull(item, 0, 64);
    await expect(modal).toBeVisible();
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeLessThan(before);
    await list.evaluate((element) => {
      element.scrollTop = 0;
    });
    const search = button(modal, "筛选规则集合");
    await search.tap();
    const field = modal.getByRole("textbox", { name: "筛选规则集合" });
    await field.fill("Fixture");
    await pull(field);
    await expect(modal).toBeVisible();
    await expect(field).toHaveValue("Fixture");
    await dismiss("规则集合");
    await expect(rules).toBeFocused();
    await openPage(page, lab, "/proxies");
    const providers = button(page, "代理集合");
    await providers.tap();
    await dismiss("代理集合");
    await expect(providers).toBeFocused();
    await openPage(page, lab, "/logs");
    await expect.poll(() => lab.replay.stats.logs.active).toBe(1);
    const logMessage = "mobile drawer pull fixture";
    await page.getByTestId("log-filter").fill(logMessage);
    lab.replay.sendLog(logMessage);
    const logRow = page.locator("[data-log-id]").filter({ hasText: logMessage });
    await expect(logRow).toBeVisible();
    await button(page, "暂停").tap();
    await logRow.tap();
    await dismiss("日志详情");
    await expect(logRow).toBeFocused();
    lab.replay.replaceConnections(0, 3);
    await openPage(page, lab, "/connections");
    const connectionRow = page.locator('[data-connection-id="conn-00000"] td button[tabindex="0"]');
    await connectionRow.tap();
    await dismiss("连接详情");
    await expect(connectionRow).toBeFocused();
    await openPage(page, lab, "/");
    await button(page, "拓扑 / 地球").tap();
    await button(page, "展开路由地图").tap();
    await dismiss("路由地图");
    await openPage(page, lab, "/profile");
    await button(page, "新建").tap();
    const name = modal.getByLabel("名称", { exact: true });
    await name.fill("Keep draft");
    await pull(modal.getByRole("heading").first());
    await expect(name).toHaveValue("Keep draft");
    await button(modal, "取消").tap();
    expect(
      [...lab.replay.requests.keys()].filter((key) => /^(PUT|DELETE|PATCH) /.test(key)),
    ).toEqual([]);
    await evidence(info, "mobile-dialog-pull", {
      source: "CDP touch events on Pixel 7 emulation",
      readOnlyDialogs: [
        "rule providers",
        "proxy providers",
        "log detail",
        "connection detail",
        "route map",
      ],
      shortSwipeRetained: true,
      horizontalRetained: true,
      cancelRetained: true,
      scrolledContentRetained: true,
      formControlRetained: true,
      focusRestored: true,
      unsavedProfilePreserved: true,
      controllerWrites: 0,
    });
  } finally {
    await session.detach();
  }
});
