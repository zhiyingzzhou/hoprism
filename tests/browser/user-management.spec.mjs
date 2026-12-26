import { pick } from "./controls.mjs";
import { expect, fillFirstControllerUrl, openPage, test } from "./fixture.mjs";

async function signIn(page, username, password) {
  const card = page.locator('[data-slot="gate-card"]');
  await expect(card.getByRole("heading", { name: "Hoprism 登录", exact: true })).toBeVisible();
  await card.getByLabel(/^用户名/).fill(username);
  await card.getByLabel(/^密码/).fill(password);
  await card.getByRole("button", { name: "登录控制台", exact: true }).click();
  await expect(page.getByLabel("当前后端")).toBeVisible();
}

async function signOut(page, accountLabel) {
  await page.getByRole("button", { name: accountLabel, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "我的账号", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Hoprism 登录", exact: true })).toBeVisible();
}

test.describe("first-run admin setup", () => {
  test.use({ uninitialized: true, freshWorkspace: true });

  test("uninitialized panel boots to SetupGate, creates admin, and connects first backend", async ({
    page,
    lab,
  }) => {
    await page.goto(lab.origin, { waitUntil: "commit" });
    await expect(page.locator("html")).toHaveAttribute("data-boot-surface", "auth-setup");

    const card = page.locator('[data-slot="gate-card"]');
    await expect(card.getByRole("heading", { name: "创建管理员账号", exact: true })).toBeVisible();

    await card.getByLabel(/^用户名/).fill("rootadmin");
    await card.getByLabel(/^密码/).fill("InitialAdmin123!");
    await card.getByLabel(/^确认密码/).fill("InitialAdmin123!");
    await card.getByRole("button", { name: "创建管理员并进入", exact: true }).click();

    await expect(card.getByRole("heading", { name: "连接第一个内核", exact: true })).toBeVisible();
    await fillFirstControllerUrl(card, lab.setup.url);
    await card.getByLabel(/^控制密钥/).fill(lab.setup.secret);
    await card.getByRole("button", { name: "连接并进入面板", exact: true }).click();

    await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "rootadmin", exact: true })).toBeVisible();
  });
});

test("admin creates scoped user, enforces per-backend RBAC, self-service account, and 0-backend empty gate", async ({
  page,
  lab,
  isMobile,
}) => {
  const coreB = await lab.newReplayBackend();
  const coreC = await lab.newReplayBackend();

  for (const item of [
    { name: "Core B", url: coreB.core.url, secret: coreB.credential },
    { name: "Core C", url: coreC.core.url, secret: coreC.credential },
  ]) {
    const res = await page.request.post(`${lab.origin}/api/backends`, {
      data: { name: item.name, kind: "mihomo", url: item.url, secret: item.secret },
    });
    expect(res.status(), await res.text()).toBe(204);
  }

  // Admin navigates to Settings -> Users and creates user "ops"
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "用户管理", exact: true }).click();
  await expect(page.getByRole("heading", { name: "用户与控制器权限", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "添加用户", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "添加用户", exact: true });
  await expect(createDialog).toBeVisible();

  // Verify stacked field hint renders below the input and 2-column controls align on desktop
  const usernameField = createDialog.locator('[data-slot="field"][data-field-name="username"]');
  const usernameInput = usernameField.locator("input");
  const usernameHint = usernameField.locator('[data-slot="field-hint"]');
  const displayNameInput = createDialog.locator(
    '[data-slot="field"][data-field-name="displayName"] input',
  );
  const usernameBox = await usernameInput.boundingBox();
  const hintBox = await usernameHint.boundingBox();
  const displayBox = await displayNameInput.boundingBox();
  expect(usernameBox && hintBox && displayBox).toBeTruthy();
  expect(hintBox.y).toBeGreaterThanOrEqual(usernameBox.y + usernameBox.height - 1);
  if (!isMobile) {
    expect(Math.abs(usernameBox.y - displayBox.y)).toBeLessThanOrEqual(1);
  }

  // Verify dialog body scrolls internally with footer pinned inside bounds on shorter viewports
  const prevViewport = page.viewportSize();
  await page.setViewportSize({ width: prevViewport?.width ?? 1280, height: 520 });
  const scrollInfo = await createDialog.evaluate((dialog) => {
    const viewport = dialog.querySelector('[data-slot="scroll-area-viewport"]');
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    const dRect = dialog.getBoundingClientRect();
    const fRect = footer?.getBoundingClientRect();
    if (!viewport || !fRect) return null;
    viewport.scrollTop = viewport.scrollHeight;
    return {
      overflows: viewport.scrollHeight > viewport.clientHeight,
      scrolled: viewport.scrollTop > 0,
      footerInside: fRect.bottom <= dRect.bottom + 1,
    };
  });
  expect(scrollInfo).toEqual({ overflows: true, scrolled: true, footerInside: true });
  if (prevViewport) await page.setViewportSize(prevViewport);

  await createDialog.getByLabel(/^用户名/).fill("ops");
  await createDialog.getByLabel("显示名称", { exact: true }).fill("Ops User");
  await createDialog.getByLabel(/^初始密码/).fill("OpsPass123!");

  await createDialog
    .getByRole("group", { name: "Replay laboratory 权限", exact: true })
    .getByRole("button", { name: "可操作", exact: true })
    .click();
  await createDialog
    .getByRole("group", { name: "Core B 权限", exact: true })
    .getByRole("button", { name: "仅查看", exact: true })
    .click();
  // Core C stays hidden

  await createDialog.getByRole("button", { name: "创建用户", exact: true }).click();
  await expect(createDialog).toHaveCount(0);
  const opsRow = page.getByRole("listitem").filter({ hasText: "@ops" });
  await expect(opsRow).toBeVisible();
  await expect(opsRow).toContainText("Ops User");
  await expect(opsRow.locator("xpath=ancestor::div[contains(@class,'entity-list')]")).toHaveCount(
    1,
  );
  await expect(opsRow.getByRole("button", { name: "删除", exact: true })).toHaveAttribute(
    "data-variant",
    "ghost",
  );

  // Sign out as admin and sign in as "ops"
  await signOut(page, "Administrator");
  await signIn(page, "ops", "OpsPass123!");

  // Backend selector exposes only assigned controllers and hides admin management option
  const backendSelect = page.getByLabel("当前后端");
  await backendSelect.click();
  const listbox = page.getByRole("listbox");
  await expect(
    listbox.getByRole("option", { name: "Replay laboratory", exact: true }),
  ).toBeVisible();
  await expect(listbox.getByRole("option", { name: "Core B", exact: true })).toBeVisible();
  await expect(listbox.getByRole("option", { name: "Core C", exact: true })).toHaveCount(0);
  await expect(listbox.getByRole("option", { name: "管理后端…" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Settings hides admin-only tabs from restricted users
  await openPage(page, lab, "/settings");
  await expect(page.getByRole("button", { name: "用户管理", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "审计日志", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "面板完整备份", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "后端管理", exact: true })).toHaveCount(0);

  // Profiles shows operate controls on Replay laboratory, hides write actions on readonly Core B
  await openPage(page, lab, "/profiles");
  await expect(page.getByRole("button", { name: "新建", exact: true })).toBeVisible();
  const runtime = page.locator('[data-runtime-source="Replay provider"]');
  await expect(runtime.getByRole("button", { name: "更新订阅", exact: true })).toBeVisible();
  await pick(page.getByLabel("当前后端"), "Core B");
  await expect(page.getByRole("button", { name: "新建", exact: true })).toHaveCount(0);

  await expect(runtime).toBeVisible();
  await expect(runtime.getByRole("button", { name: "更新订阅", exact: true })).toHaveCount(0);
  await runtime.getByRole("button", { name: /查看.*节点/ }).click();
  const details = page.getByRole("dialog", { name: "代理集合" });
  await expect(details.getByRole("button", { name: /Replay A/ })).toBeDisabled();
  await expect(details.getByRole("button", { name: "健康检查" })).toHaveCount(0);
  await details.getByRole("button", { name: "关闭", exact: true }).click();

  // Account self-service: update display name and change password, then verify re-login
  await page.getByRole("button", { name: "Ops User", exact: true }).click();
  const accountDialog = page.getByRole("dialog", { name: "我的账号", exact: true });
  await expect(accountDialog).toBeVisible();
  await accountDialog.getByLabel("显示名称", { exact: true }).fill("Ops Updated");
  await accountDialog.getByRole("button", { name: "保存资料", exact: true }).click();
  await expect(accountDialog).toContainText("Ops Updated");

  await accountDialog.getByLabel(/^当前密码/).fill("OpsPass123!");
  await accountDialog.getByLabel(/^新密码/).fill("OpsNewPass456!");
  await accountDialog.getByLabel(/^确认密码/).fill("OpsNewPass456!");
  const accountFooter = accountDialog.locator('[data-slot="dialog-footer"]');
  await expect(accountFooter.getByRole("button", { name: "关闭", exact: true })).toBeVisible();
  const updatePasswordBtn = accountDialog.getByRole("button", { name: "更新密码", exact: true });
  await expect(updatePasswordBtn).toHaveAttribute("data-variant", "default");
  await updatePasswordBtn.click();
  await expect(accountDialog.getByLabel(/^当前密码/)).toHaveValue("");
  await accountDialog.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Hoprism 登录", exact: true })).toBeVisible();

  await signIn(page, "ops", "OpsNewPass456!");
  await expect(page.getByRole("button", { name: "Ops Updated", exact: true })).toBeVisible();

  // Sign back in as admin, revoke all backend permissions from ops, and verify 0-backend empty gate
  await signOut(page, "Ops Updated");
  await signIn(page, lab.adminCredentials.username, lab.adminCredentials.password);
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "用户管理", exact: true }).click();
  const updatedOpsRow = page.getByRole("listitem").filter({ hasText: "@ops" });
  await updatedOpsRow.getByRole("button", { name: "编辑", exact: true }).click();

  const editDialog = page.getByRole("dialog", { name: "编辑用户 · ops", exact: true });
  await expect(editDialog).toBeVisible();
  await editDialog.getByRole("button", { name: "全部清空", exact: true }).click();
  await editDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editDialog).toHaveCount(0);

  await signOut(page, "Administrator");
  const card = page.locator('[data-slot="gate-card"]');
  await card.getByLabel(/^用户名/).fill("ops");
  await card.getByLabel(/^密码/).fill("OpsNewPass456!");
  await card.getByRole("button", { name: "登录控制台", exact: true }).click();

  await expect(page.getByRole("heading", { name: "暂无可用控制器", exact: true })).toBeVisible();
  await expect(page.getByText("等待管理员分配权限", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Hoprism 登录", exact: true })).toBeVisible();
});
