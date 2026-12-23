import { expect, fillFirstControllerUrl, openPage, test } from "./fixture.mjs";

async function expectInlineError(root, control, message, errorCount = 1) {
  const alerts = root.getByRole("alert");
  const error = alerts.filter({ hasText: message });
  await expect(control).toHaveAttribute("aria-invalid", "true");
  await expect(control).toHaveAccessibleDescription(message);
  await expect(alerts).toHaveCount(errorCount);
  await expect(error).toHaveText(message);
  await expect(error).toBeVisible();
  await expect(async () => {
    const [inputBox, errorBox] = await Promise.all([control.boundingBox(), error.boundingBox()]);
    expect(inputBox).not.toBeNull();
    expect(errorBox).not.toBeNull();
    expect(errorBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height - 1);
    expect(Math.abs(errorBox.x - inputBox.x)).toBeLessThanOrEqual(2);
  }).toPass({ timeout: 5000 });
}

async function expectRequiredErrors(root, labels) {
  await expect(root.getByLabel(labels[0], { exact: true })).toBeFocused();
  for (const label of labels) {
    const control = root.getByLabel(label, { exact: true });
    await expect(control).toHaveJSProperty("required", true);
    await expectInlineError(root, control, `请填写${label}`, labels.length);
  }
}

async function expectValid(control) {
  await expect(control).not.toHaveAttribute("aria-invalid", "true");
  await expect(control).toHaveAccessibleDescription("");
}

for (const skin of ["flow", "classic"]) {
  test(`inline field validation renders beneath controls and clears on fix (${skin})`, async ({
    page,
    lab,
  }) => {
    expect((await page.request.patch(`${lab.origin}/api/settings`, { data: { skin } })).ok()).toBe(
      true,
    );

    await openPage(page, lab, "/settings?tab=backends");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    await page.getByRole("button", { name: "添加后端", exact: true }).click();
    const controllerDialog = page.getByRole("dialog", { name: "添加控制器", exact: true });
    const urlInput = controllerDialog.getByRole("textbox", { name: "控制器地址", exact: true });
    const probe = controllerDialog.getByRole("button", { name: "测试连接", exact: true });
    await expect(urlInput).toHaveValue("");
    await controllerDialog.getByRole("button", { name: "保存后端", exact: true }).click();
    await expectRequiredErrors(controllerDialog, ["控制器地址"]);

    await urlInput.fill("   ");
    await probe.click();
    await expectRequiredErrors(controllerDialog, ["控制器地址"]);

    await urlInput.fill("not-a-url");
    await probe.click();
    await expect(urlInput).toBeFocused();
    await expectInlineError(
      controllerDialog,
      urlInput,
      "请输入有效的网址（需包含 http:// 或 https://）",
    );
    await urlInput.fill(lab.replay.url);
    await expectValid(urlInput);
    await expect(controllerDialog.getByRole("alert")).toHaveCount(0);

    const secretInput = controllerDialog.getByLabel("控制密钥", { exact: true });
    await secretInput.fill("wrong-secret");
    await probe.click();
    await expect(secretInput).toBeFocused();
    await expectInlineError(controllerDialog, secretInput, /内核拒绝凭据/);
    await secretInput.fill("fixed");
    await expectValid(secretInput);
    await expect(controllerDialog.getByRole("alert")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await openPage(page, lab, "/settings?tab=dns");
    const domainInput = page.getByRole("textbox", { name: "域名", exact: true });
    const dnsForm = page.locator("form").filter({ has: domainInput });
    await dnsForm.getByRole("button", { name: "查询 DNS", exact: true }).click();
    await expectRequiredErrors(dnsForm, ["域名"]);
    await domainInput.fill("example.com");
    await expectValid(domainInput);
    await expect(dnsForm.getByRole("alert")).toHaveCount(0);

    await openPage(page, lab, "/settings");
    await page.getByRole("button", { name: "备份设置", exact: true }).click();
    const backupsDialog = page.getByRole("dialog", { name: "备份设置", exact: true });
    await backupsDialog.getByRole("button", { name: "配置 WebDAV", exact: true }).click();
    const webdavDialog = page.getByRole("dialog", { name: "WebDAV 设置", exact: true });
    await webdavDialog.getByRole("button", { name: "保存", exact: true }).click();
    await expectRequiredErrors(webdavDialog, ["WebDAV 服务器地址 http(s)://", "用户名", "密码"]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    await openPage(page, lab, "/");
    await page.getByRole("button", { name: "新建测试", exact: true }).click();
    const siteDialog = page.getByRole("dialog", { name: "新建测试", exact: true });
    await siteDialog.getByRole("button", { name: "保存", exact: true }).click();
    await expectRequiredErrors(siteDialog, ["名称", "测试地址"]);
  });
}

test.describe("first-connect form validation", () => {
  test.use({ freshWorkspace: true });

  test("first-connect validates the required URL after clearing the suggested address", async ({
    page,
    lab,
  }) => {
    await page.goto(lab.origin);
    const card = page.getByRole("main");
    const urlInput = await fillFirstControllerUrl(card, "");
    await expect(urlInput).toHaveAttribute("placeholder", /^https?:\/\//);
    for (const name of ["测试连接", "连接并进入面板"]) {
      await card.getByRole("button", { name, exact: true }).click();
      await expectRequiredErrors(card, ["控制器地址"]);
    }
  });
});

test("LoginGate renders field errors inline beneath controls and non-field errors as alert", async ({
  page,
  lab,
}) => {
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ setupRequired: false, authenticated: false, user: null }),
    });
  });
  let attempt = 0;
  await page.route("**/api/auth/login", async (route) => {
    attempt += 1;
    if (attempt === 1) {
      await route.fulfill({
        status: 401,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "about:blank",
          title: "Unauthorized",
          status: 401,
          detail: "密码不正确",
          field: "password",
          code: "INVALID_CREDENTIALS",
        }),
      });
      return;
    }
    await route.fulfill({
      status: 429,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "about:blank",
        title: "Too Many Requests",
        status: 429,
        detail: "登录失败次数过多，请 15 分钟后再试",
        code: "AUTH_RATE_LIMITED",
      }),
    });
  });

  await page.goto(lab.origin);
  const card = page.getByRole("main");
  const usernameInput = card.getByLabel("用户名", { exact: true });
  const passwordInput = card.getByLabel("密码", { exact: true });
  const submitBtn = card.getByRole("button", { name: "登录控制台", exact: true });
  await submitBtn.click();
  await expectRequiredErrors(card, ["用户名", "密码"]);

  await usernameInput.fill("admin");
  await expectValid(usernameInput);
  await submitBtn.click();
  await expectRequiredErrors(card, ["密码"]);

  await passwordInput.fill("wrong-pass");
  await submitBtn.click();
  await expect(passwordInput).toBeFocused();
  await expectInlineError(card, passwordInput, "密码不正确");

  await passwordInput.fill("another-pass");
  await expectValid(passwordInput);
  await expect(card.getByRole("alert")).toHaveCount(0);

  // Rate limiting applies to the whole form, so neither field should be marked invalid.
  await submitBtn.click();
  await expect(card.getByRole("alert")).toHaveText([/登录失败次数过多/]);
  await expect(card.getByRole("alert")).toBeVisible();
  await expectValid(usernameInput);
  await expectValid(passwordInput);
});

test("GeoIP lookup and Webhook settings render field validation errors inline beneath controls", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");

  // GeoIP IP lookup: empty submit + real server INVALID_IP response
  await page.getByRole("button", { name: "离线 GeoIP 数据库", exact: true }).click();
  const geoDialog = page.getByRole("dialog", { name: "离线 GeoIP 数据库", exact: true });
  await geoDialog.getByRole("button", { name: "IP 归属地快速验证" }).click();
  const ipInput = geoDialog.getByRole("textbox", { name: "测试 IP 地址", exact: true });
  const lookupBtn = geoDialog.getByRole("button", { name: "查询", exact: true });

  await ipInput.fill("");
  await lookupBtn.click();
  await expectRequiredErrors(geoDialog, ["测试 IP 地址"]);

  await ipInput.fill("not-an-ip");
  await lookupBtn.click();
  await expect(ipInput).toBeFocused();
  await expectInlineError(geoDialog, ipInput, "请输入有效的 IPv4 或 IPv6 地址");
  await geoDialog.getByRole("button", { name: "关闭", exact: true }).click();

  // Webhook settings: enabling without URL validates inline beneath Webhook URL
  await page.getByRole("button", { name: "Webhook 通知", exact: true }).click();
  const webhookDialog = page.getByRole("dialog", { name: "Webhook 通知", exact: true });
  await webhookDialog.getByRole("switch", { name: "启用 Webhook 通知", exact: true }).click();
  await webhookDialog.getByRole("button", { name: "保存", exact: true }).click();
  const webhookUrlInput = webhookDialog.getByRole("textbox", { name: "Webhook URL", exact: true });
  await expect(webhookUrlInput).toBeFocused();
  await expect(webhookUrlInput).toHaveJSProperty("required", true);
  // The accessible description also includes the HTTPS hint.
  await expectInlineError(webhookDialog, webhookUrlInput, /请填写Webhook URL/);
});

test("local login, logout and expired requests return to a clean session", async ({
  page,
  lab,
}) => {
  let authenticated = false;
  let logins = 0;
  const sessionUser = {
    id: "usr-admin",
    username: "admin",
    displayName: "Administrator",
    role: "admin",
    backendScope: "all",
    defaultPermission: "operate",
    backendPermissions: {},
  };
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        setupRequired: false,
        authenticated,
        user: authenticated ? sessionUser : null,
      },
    }),
  );
  await page.route("**/api/auth/login", (route) => {
    authenticated = true;
    logins++;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/auth/logout*", (route) => {
    authenticated = false;
    return route.fulfill({ status: 204 });
  });
  const username = page.getByLabel(/^用户名/);
  const password = page.getByLabel(/^密码/);
  const signOutFromAccount = async () => {
    await page.getByRole("button", { name: "Administrator", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "我的账号", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "退出登录", exact: true }).click();
  };
  const signIn = async () => {
    await expect(password).toHaveValue("");
    await username.fill("admin");
    await password.fill("fixture-password");
    await page.getByRole("button", { name: "登录控制台", exact: true }).click();
    await expect(page.getByRole("button", { name: "Administrator", exact: true })).toBeVisible();
    await expect(password).toHaveCount(0);
  };
  await page.goto(lab.origin);
  await signIn();
  await signOutFromAccount();
  await signIn();
  authenticated = false;
  await page.route(
    "**/api/backends",
    (route) => route.fulfill({ status: 401, json: { status: 401, title: "Unauthorized" } }),
    { times: 1 },
  );
  await page.evaluate(() =>
    window.dispatchEvent(new StorageEvent("storage", { key: "hoprism.backends.changed" })),
  );
  await signIn();
  expect(logins).toBe(3);
});
