import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires an isolated Mihomo process");

test("subscription reactivation shortcut preserves the confirmed chain and rejects stale or drifted publications", async ({
  browser,
  page,
  lab,
}, info) => {
  const base = `${lab.origin}/api/backends/primary`;
  const stateURL = `${base}/state`;
  const requests = [];
  const isPublication = (request) => request.url() === stateURL && request.method() === "PUT";
  page.on("request", (request) => {
    if (isPublication(request)) requests.push(request.postDataJSON());
  });
  const readState = async () => (await page.request.get(stateURL)).json();
  const readRevisions = async () => (await page.request.get(`${base}/revisions`)).json();
  const notice = (role, text) => page.getByRole(role).filter({ hasText: text });
  const shortcut = "Shift+w";
  const openLogs = async () => {
    await openPage(page, lab, "/logs");
    await page.getByRole("heading", { name: "日志", exact: true }).click();
  };

  await openPage(page, lab, "/settings?tab=preferences&section=hotkeys");
  await page.getByRole("button", { name: "自定义快捷键" }).click();
  const binding = page.getByLabel("重新激活订阅快捷键", { exact: true });
  await expect(binding).toHaveValue("");
  await page.getByRole("heading", { name: "面板偏好", exact: true }).click();
  await page.keyboard.press(shortcut);
  await expect(notice("alert", "当前实例没有已确认的活动订阅")).toHaveCount(0);
  expect(requests).toHaveLength(0);

  await binding.press(shortcut);
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json()).keyboardShortcuts,
    )
    .toMatchObject({ "profiles:reactivate": "Shift+W" });
  await openLogs();
  await page.keyboard.press(shortcut);
  await expect(notice("alert", "当前实例没有已确认的活动订阅")).toBeVisible();
  expect(requests).toHaveLength(0);

  const fixtureEndpoint = new URL(lab.publishSource("", 204).url);
  const proxy = (name) => ({
    name,
    type: "http",
    server: fixtureEndpoint.hostname,
    port: Number(fixtureEndpoint.port),
  });
  const input = (name, document) => ({
    name,
    url: "",
    interval: 0,
    override: "",
    content: JSON.stringify(document),
  });
  const firstProfile = (hostname) =>
    input("快捷键订阅", {
      proxies: [proxy("Fixture entry")],
      "proxy-groups": [{ name: "LAB", type: "select", proxies: ["DIRECT", "Fixture entry"] }],
      rules: [`DOMAIN,${hostname},LAB`, "MATCH,LAB"],
    });
  const saveProfile = async (draft, profile) => {
    const response = profile
      ? await page.request.put(`${base}/profiles/${profile}`, {
          headers: lab.sourceHeaders,
          data: draft,
        })
      : await page.request.post(`${base}/profiles`, { headers: lab.sourceHeaders, data: draft });
    expect(response.status(), await response.text()).toBe(profile ? 204 : 201);
    if (!profile) return response.json();
  };
  const { id: profile } = await saveProfile(firstProfile("initial.fixture.invalid"));
  const { id: provider } = await saveProfile(
    input("第二份订阅", { proxies: [proxy("Fixture exit")], rules: ["MATCH,DIRECT"] }),
  );
  const selection = {
    profile,
    group: "LAB",
    hops: [
      { profile, node: "Fixture entry" },
      { profile: provider, node: "Fixture exit" },
    ],
  };
  const applied = await lab.publish(selection);
  expect(applied.ok(), await applied.text()).toBe(true);
  expect(await readState()).toMatchObject({ ...selection, syncStatus: "in-sync" });

  await openPage(page, lab, "/profile");
  const url = page.getByRole("textbox", { name: "订阅文件链接", exact: true });
  await url.press(shortcut);
  await expect(url).toHaveValue(/^w$/i);
  expect(requests).toHaveLength(0);

  async function verifyPublication(trigger, hostname) {
    const before = await readState();
    expect(before).toMatchObject({ ...selection, pendingChanges: true });
    const published = page.waitForResponse((response) => isPublication(response.request()));
    await trigger();
    const result = await published;
    expect(result.ok(), await result.text()).toBe(true);
    expect(requests.at(-1)).toEqual({ ...selection, expectedVersion: before.version });
    await expect(notice("status", "订阅已激活")).toBeVisible();
    expect(await readState()).toMatchObject({
      ...selection,
      pendingChanges: false,
      syncStatus: "in-sync",
    });
    expect((await lab.engine("/proxies/LAB")).now).toContain("Fixture exit");
    expect((await lab.engine("/rules")).rules).toEqual(
      expect.arrayContaining([expect.objectContaining({ payload: hostname, proxy: "LAB" })]),
    );
  }
  await saveProfile(firstProfile("shortcut.fixture.invalid"), profile);
  await openLogs();
  await verifyPublication(() => page.keyboard.press(shortcut), "shortcut.fixture.invalid");

  await saveProfile(firstProfile("button.fixture.invalid"), profile);
  await openPage(page, lab, "/profile");
  await verifyPublication(
    () => page.getByRole("button", { name: "重新激活订阅", exact: true }).click(),
    "button.fixture.invalid",
  );
  expect(requests).toHaveLength(2);

  const revisions = await readRevisions();
  const changeDuringPublication = async (route) => {
    if (!isPublication(route.request())) return route.continue();
    await saveProfile(firstProfile("concurrent.fixture.invalid"), profile);
    await route.continue();
  };
  await openLogs();
  await page.route(stateURL, changeDuringPublication);
  const conflict = page.waitForResponse((response) => isPublication(response.request()));
  await page.keyboard.press(shortcut);
  expect((await conflict).status()).toBe(409);
  await page.unroute(stateURL, changeDuringPublication);
  await expect(notice("alert", "配置草稿、运行态或实例版本已改变")).toBeVisible();
  expect(await readRevisions()).toEqual(revisions);
  expect((await lab.engine("/rules")).rules).toEqual(
    expect.arrayContaining([expect.objectContaining({ payload: "button.fixture.invalid" })]),
  );
  expect(requests).toHaveLength(3);

  await lab.reloadEngine({ rules: ["DOMAIN,external.fixture.invalid,DIRECT", "MATCH,DIRECT"] });
  expect((await readState()).syncStatus).toBe("drifted");
  await page.keyboard.press(shortcut);
  await expect(notice("alert", "当前内核配置与面板记录不一致")).toBeVisible();
  expect(await readRevisions()).toEqual(revisions);
  expect(requests).toHaveLength(3);

  await openPage(page, lab, "/profile");
  const message = notice("status", "当前内核配置与面板记录不一致");
  await expect(message).toBeVisible();
  for (const width of [320, 761, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    await expect
      .poll(
        () =>
          message.evaluate((label) => {
            const panel = label.closest(".profiles-page");
            const input = panel.querySelector(".profile-import-row");
            return label.getBoundingClientRect().left - input.getBoundingClientRect().left;
          }),
        { message: `订阅导入栏和状态提示在 ${width}px 宽度下与正文对齐` },
      )
      .toBeCloseTo(0, 0);
  }
  const [checked] = await Promise.all([
    page.waitForResponse(
      (response) => response.url() === stateURL && response.request().method() === "GET",
    ),
    page.getByRole("button", { name: "重新核对", exact: true }).click(),
  ]);
  expect((await checked.json()).syncStatus).toBe("drifted");
  expect(requests).toHaveLength(3);
  await openLogs();

  const unmanaged = await lab.newReplayBackend();
  const registered = await page.request.post(`${lab.origin}/api/backends`, {
    data: {
      name: "未管理测试内核",
      url: unmanaged.core.url,
      secret: unmanaged.credential,
      kind: "refind",
    },
  });
  expect(registered.ok()).toBe(true);
  await page.reload();
  const controllers = page.getByRole("combobox", { name: "当前后端" });
  await controllers.click();
  await page.getByRole("option", { name: "未管理测试内核", exact: true }).click();
  await expect(controllers).toHaveText("未管理测试内核");
  await page.getByRole("heading", { name: "日志", exact: true }).click();
  await page.keyboard.press(shortcut);
  await expect(notice("alert", "此类型的内核不支持发布 Mihomo 配置")).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(unmanaged.core.requests.get("PUT /configs")).toBeUndefined();
  await evidence(info, "reactivate-subscription-shortcut", {
    browser: browser.version(),
    mihomo: (await lab.engine("/version")).version,
    unboundByDefault: true,
    ignoredTextEntry: true,
    preservedGroupAndCrossSubscriptionHops: true,
    publishedByShortcutAndButton: true,
    staleWriteStatus: 409,
    refusedDriftedUnmanagedAndEmpty: true,
    rejectedWritesLeftRevisionsIntact: true,
  });
});
