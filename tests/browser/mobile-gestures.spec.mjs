import { evidence, expect, openPage, test } from "./fixture.mjs";
import { swipeTouch } from "./touch.mjs";

test("mobile page gestures respect real controls, vertical scrolling, secondary tabs, disabled settings and dialogs", async ({
  page,
  lab,
}, info) => {
  test.skip(info.project.name !== "mobile", "Touch navigation is only available on narrow screens");
  const session = await page.context().newCDPSession(page);
  const swipe = (target, dx, dy) => swipeTouch(session, target, dx, dy);
  try {
    await openPage(page, lab, "/profile");
    const title = page.getByRole("heading", { name: "订阅", exact: true });
    const create = page.getByRole("button", { name: "新建", exact: true });
    await expect(create).toBeEnabled();
    await expect(title).toBeVisible();
    await swipe(title, 2, 130);
    await expect(page).toHaveURL(/\/profile$/);
    await create.tap();
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await swipe(modal.getByRole("heading").first(), 130);
    await expect(modal).toBeVisible();
    await expect(page).toHaveURL(/\/profile$/);
    await modal.getByRole("button", { name: "取消" }).tap();
    await swipe(title, 177);
    await expect(page).toHaveURL(/\/proxies$/);
    await page.goto(`${lab.origin}/settings?tab=preferences`);
    await page.getByText("个性化与快捷键", { exact: true }).tap();
    const pages = page.getByLabel("滑动切换页面", { exact: true }),
      tabs = page.getByLabel(/滑动切换页面二级标签/);
    await tabs.check();
    await page.getByRole("button", { name: "保存设置" }).tap();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`${lab.origin}/api/settings`)).json()).swipeInTabs,
      )
      .toBe(true);
    const heading = page.getByRole("heading", { name: "设置", exact: true });
    await heading.scrollIntoViewIfNeeded();
    await swipe(heading, 175);
    await expect(page).toHaveURL(/\/settings$/);
    await page.goto(`${lab.origin}/connections?q=replay`);
    const connections = page.getByRole("heading", {
      name: "连接",
      exact: true,
    });
    const closed = page.getByRole("button", { name: "已关闭", exact: true });
    await closed.tap();
    await expect(closed).toHaveAttribute("aria-pressed", "true");
    await swipe(connections, 185);
    await expect(page.getByRole("button", { name: "活跃", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByLabel("筛选连接")).toHaveValue("replay");
    await page.goto(`${lab.origin}/settings?tab=preferences`);
    await page.getByText("个性化与快捷键", { exact: true }).tap();
    await pages.uncheck();
    await page.getByRole("button", { name: "保存设置" }).tap();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`${lab.origin}/api/settings`)).json()).swipeInPages,
      )
      .toBe(false);
    await heading.scrollIntoViewIfNeeded();
    await swipe(heading, 175);
    await expect(page).toHaveURL(/tab=preferences$/);
    await evidence(info, "touch-navigation", {
      realTouchEvents: true,
      verticalDidNotNavigate: true,
      modalAndControlsNotHijacked: true,
      pageSwipe: true,
      settingsBack: true,
      connectionTabsPreservedQuery: true,
      disabledHonored: true,
    });
  } finally {
    await session.detach();
  }
});
