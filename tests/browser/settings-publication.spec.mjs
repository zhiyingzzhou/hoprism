import { expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });

test("settings save locally, then publish and export real DNS and unified delay", async ({
  page,
  lab,
}) => {
  const base = `${lab.origin}/api/backends/primary`;
  const headers = lab.sourceHeaders;
  const boot = await lab.engine("/configs");
  const expected = !boot["unified-delay"];
  const source = {
    name: "设置验证",
    url: "",
    override: "",
    interval: 0,
    content: 'rules: ["MATCH,DIRECT"]',
  };
  const imported = await page.request.post(`${base}/profiles`, { headers, data: source });
  expect(imported.status(), await imported.text()).toBe(201);
  const { id } = await imported.json();
  const apply = async () => {
    const response = await lab.publish({ profile: id, group: "", hops: [] });
    expect(response.status(), await response.text()).toBe(200);
  };
  await apply();
  const state = async () => (await page.request.get(`${base}/state`, { headers })).json();
  const read = async () => (await page.request.get(`${base}/profile-settings`, { headers })).json();
  const first = await read();
  await openPage(page, lab, "/settings");
  const toggle = page.getByRole("switch", { name: "统一延迟" });
  await toggle.click();
  await expect.poll(async () => (await read()).unifiedDelay).toBe(expected);
  expect((await lab.engine("/configs"))["unified-delay"]).toBe(boot["unified-delay"]);
  const changed = await read();
  const dns = { enabled: true, content: "hosts:\n  hoprism-settings.test: 127.0.0.1\n" };
  const patch = (version) =>
    page.request.patch(`${base}/profile-settings`, { headers, data: { version, dns } });
  expect((await patch(first.version)).status()).toBe(409);
  const saved = await patch(changed.version);
  expect(saved.status(), await saved.text()).toBe(200);
  expect((await state()).pendingChanges).toBe(true);
  const exported = async () => {
    const file = await page.request.get(`${base}/export/config.yaml`, { headers });
    expect(file.status(), await file.text()).toBe(200);
    return file.text();
  };
  expect(await exported()).not.toContain("hoprism-settings.test");
  await apply();
  expect((await lab.engine("/configs"))["unified-delay"]).toBe(expected);
  expect((await state()).pendingChanges).toBe(false);
  const file = await exported();
  expect(file).toContain(`unified-delay: ${expected}`);
  expect(file).toContain("hoprism-settings.test: 127.0.0.1");
  const endpoint = lab.publishSource("", 204);
  const url = new URL(endpoint.url);
  url.hostname = "hoprism-settings.test";
  const delay = await lab.engine(
    `/proxies/DIRECT/delay?${new URLSearchParams({ url: url.href, timeout: "3000" })}`,
  );
  expect(delay.delay).toBeGreaterThanOrEqual(0);
  await lab.restartApi();
  expect((await read()).dns).toEqual(dns);
  expect(await exported()).toEqual(file);
});

test("inheriting unified delay stays pending across reload until explicitly applied", async ({
  page,
  lab,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  const base = `${lab.origin}/api/backends/primary`;
  const headers = lab.sourceHeaders;
  const imported = await page.request.post(`${base}/profiles`, {
    headers,
    data: {
      name: "统一延迟继承",
      url: "",
      override: "",
      interval: 0,
      content: 'unified-delay: true\nrules: ["MATCH,DIRECT"]',
    },
  });
  expect(imported.status(), await imported.text()).toBe(201);
  const { id } = await imported.json();
  const applied = await lab.publish({ profile: id, group: "", hops: [] });
  expect(applied.status(), await applied.text()).toBe(200);

  const state = async () => (await page.request.get(`${base}/state`, { headers })).json();
  const draft = async () =>
    (await page.request.get(`${base}/profile-settings`, { headers })).json();
  const row = page
    .getByRole("list", { name: "Clash 设置", exact: true })
    .getByRole("listitem")
    .filter({ hasText: "统一延迟" });
  const toggle = row.getByRole("switch", { name: "统一延迟" });
  const follow = row.getByRole("combobox", { name: "统一延迟", exact: true });
  const pending = row.getByRole("button", { name: "待应用", exact: true });
  const reset = row.getByRole("button", { name: "恢复跟随订阅的统一延迟设置" });
  const observed = row.getByText(/内核当前：|内核未报告/);
  async function reapply() {
    await pending.click();
    await page.getByRole("button", { name: "重新激活订阅" }).click();
    await expect(page.getByText("订阅已激活", { exact: true })).toBeVisible();
    await openPage(page, lab, "/settings");
  }

  await openPage(page, lab, "/settings");
  await expect(toggle).toBeChecked();
  await expect(reset).toHaveCount(0);
  await expect(observed).toHaveCount(0);
  await expect(row.getByText(/上次发布/)).toHaveCount(0);
  await expect(pending).toHaveCount(0);
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(observed).toHaveText("内核当前：开启");
  await expect(pending).toBeVisible();
  await reapply();
  await expect(toggle).not.toBeChecked();
  await expect(observed).toHaveCount(0);
  await expect(pending).toHaveCount(0);

  await reset.click();
  await expect(reset).toHaveCount(0);
  await expect(pending).toBeVisible();
  await pending.scrollIntoViewIfNeeded();
  await expect(pending).toBeInViewport();
  expect(
    await row.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1);
  expect(await draft()).not.toHaveProperty("unifiedDelay");
  expect(await state()).toMatchObject({ publishedUnifiedDelay: "disabled", pendingChanges: true });
  expect((await lab.engine("/configs"))["unified-delay"]).toBe(false);

  await lab.restartApi();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(reset).toHaveCount(0);
  await expect(pending).toBeVisible();
  await reapply();
  await expect(toggle).toBeChecked();
  await expect(observed).toHaveCount(0);
  await expect(pending).toHaveCount(0);
  expect(await state()).toMatchObject({ publishedUnifiedDelay: "inherit", pendingChanges: false });
  expect((await lab.engine("/configs"))["unified-delay"]).toBe(true);

  const dns = { enabled: true, content: "hosts:\n  unrelated.hoprism.test: 192.0.2.123\n" };
  const changeDraft = async (changes) => {
    const { version } = await draft();
    const saved = await page.request.patch(`${base}/profile-settings`, {
      headers,
      data: { version, ...changes },
    });
    expect(saved.status(), await saved.text()).toBe(200);
    await page.reload();
  };
  await changeDraft({ dns });
  expect(await state()).toMatchObject({ publishedUnifiedDelay: "inherit", pendingChanges: true });
  await expect(toggle).toBeChecked();
  await expect(reset).toHaveCount(0);
  await expect(pending).toHaveCount(0);

  await changeDraft({ unifiedDelay: "enabled" });
  await expect(toggle).toBeChecked();
  await expect(reset).toBeVisible();
  await expect(observed).toHaveCount(0);
  await expect(pending).toBeVisible();

  const [previous] = await (await page.request.get(`${base}/revisions`, { headers })).json();
  const restored = await page.request.post(`${base}/revisions/${previous.id}`, {
    headers: { ...headers, "X-Hoprism-Revision": (await state()).version },
  });
  expect(restored.status(), await restored.text()).toBe(204);
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(observed).toHaveText("内核当前：关闭");
  await expect(pending).toBeVisible();

  await page.route(`${base}/core`, async (route) => {
    if (route.request().postDataJSON()?.op !== "config") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const observed = await response.json();
    delete observed["unified-delay"];
    await route.fulfill({ response, json: observed });
  });
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(observed).toHaveText("内核未报告");
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(observed).toHaveText("内核未报告");
  await expect(pending).toHaveCount(0);
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expect(follow).toHaveText("跟随订阅");
  await expect(follow).toBeEnabled();
  await expect(observed).toHaveText("内核未报告");
  await expect(pending).toBeVisible();
  expect(await draft()).not.toHaveProperty("unifiedDelay");
});
