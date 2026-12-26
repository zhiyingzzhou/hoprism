import { pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { swipeTouch } from "./touch.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires an isolated managed core");
const layer = (name) => `rules: ['DOMAIN,${name.toLowerCase()}.example,DIRECT', 'MATCH,DIRECT']`;
const path = "/api/backends/primary/state";
const library = "/api/backends/primary/profiles";
async function create(page, lab, name, remote = false) {
  const source =
    remote &&
    lab.publishSource(layer(name), 200, {
      "Subscription-Userinfo": "upload=10; download=20; total=100",
    });
  const res = await page.request.post(lab.origin + library, {
    headers: lab.sourceHeaders,
    data: {
      name,
      url: source ? source.url : "",
      content: source ? "" : layer(name),
      override: "",
      interval: 0,
    },
  });
  expect(res.status()).toBe(201);
  return res.json();
}
const read = async (page, url) => (await page.request.get(url)).json();
const title = (page, name) => page.getByRole("button", { name, exact: true });

test("dragging a subscription handle saves its order and keeps the running profile", async ({
  page,
  lab,
  browserName,
}, info) => {
  await create(page, lab, "Alpha");
  const active = await create(page, lab, "Beta");
  await openPage(page, lab, "/profile");
  await title(page, active.name).click();
  await expect(title(page, active.name)).toHaveAttribute("aria-pressed", "true");

  const inventory = async () =>
    (await read(page, lab.origin + library)).map((profile) => profile.id);
  const before = await inventory();
  const cards = page.locator("[data-profile-id]");
  const handles = cards.getByRole("button", { name: /^拖动 / });
  await expect(handles).toHaveCount(2);
  await handles.nth(1).scrollIntoViewIfNeeded();
  const start = await handles.first().boundingBox();
  const end = await handles.nth(1).boundingBox();
  const touch = browserName === "chromium" && info.project.use.hasTouch;
  if (touch) {
    const session = await page.context().newCDPSession(page);
    try {
      await swipeTouch(session, handles.first(), end.x - start.x, end.y - start.y);
    } finally {
      await session.detach();
    }
  } else {
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 16 });
    await page.mouse.up();
  }
  await expect.poll(inventory).toEqual(before.toReversed());
  await page.reload();
  await expect(cards.first()).toHaveAttribute("data-profile-id", before[1]);
  await expect(title(page, active.name)).toHaveAttribute("aria-pressed", "true");
  expect((await lab.engine("/rules")).rules[0].payload).toBe("beta.example");
  await evidence(info, "subscription-handle-order", {
    gesture: touch ? "touch" : "mouse",
    persisted: true,
    activeRulesPreserved: true,
  });
});

test("marking, activation, batch and ordinary deletion are distinct", async ({
  page,
  lab,
}, info) => {
  const [_first, second, _third] = await Promise.all(
    ["First", "Second", "Third"].map((name) => create(page, lab, name)),
  );
  await openPage(page, lab, "/profile");
  const writes = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "GET") return;
    if (
      path === "/api/backends/primary/core" &&
      req.method() === "POST" &&
      ["config", "providers", "proxies"].includes(req.postDataJSON().op)
    )
      return;
    writes.push([req.method(), path]);
  });
  await title(page, "批量操作").click();
  await title(page, "选择 First").click();
  await expect(page.getByText("已选 1 项")).toBeVisible();
  expect(writes).toEqual([]);
  await title(page, "Second").click();
  await expect(page.getByText("已选 2 项")).toBeVisible();
  expect(writes).toEqual([]);
  await expect(title(page, "删除选中订阅")).toBeEnabled();
  await title(page, "选择 Second").click();
  await expect(page.getByText("已选 1 项")).toBeVisible();
  await title(page, "完成").click();
  await title(page, "Second").click();
  await expect.poll(async () => (await read(page, lab.origin + path)).profile).toBe(second.id);
  if (info.project.name === "mobile") await title(page, "Third 菜单").tap();
  else await title(page, "Third").click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await title(page, "取消").click();
  expect(writes.filter(([method]) => method === "DELETE")).toEqual([]);
  await title(page, "批量操作").click();
  await title(page, "选择 First").click();
  await title(page, "选择 Third").click();
  await title(page, "删除选中订阅").click();
  const confirmation = page.getByRole("dialog", { name: "确认删除", exact: true });
  const selected = confirmation.getByRole("listitem");
  await expect(selected).toHaveCount(2);
  expect((await selected.allTextContents()).sort()).toEqual(["First", "Third"]);
  expect(writes.filter(([, url]) => url === `${library}/delete`)).toEqual([]);
  await confirmation.getByRole("button", { name: "确认", exact: true }).click();
  await expect(title(page, "批量操作")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await read(page, lab.origin + library)).map((item) => item.id)).toEqual([second.id]);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("second.example");
  expect(writes.filter(([, url]) => url === `${library}/delete`)).toEqual([
    ["POST", `${library}/delete`],
  ]);
  await evidence(info, "profile-batch", {
    markDoesNotActivate: true,
    cardStillActivates: true,
    activeProfilePreserved: true,
    cancelDoesNotWrite: true,
    batchDeletesOnlyMarked: true,
  });
});

test("menu dismissal, keyboard and touch entry, QR and read-only runtime viewer", async ({
  page,
  lab,
}, info) => {
  const remote = await create(page, lab, "Remote", true);
  await openPage(page, lab, "/profile");
  const btn = title(page, "Remote"),
    modal = page.getByRole("dialog"),
    menu = page.getByRole("menu"),
    merge = title(page, "全局扩展覆写配置");
  await btn.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(btn).toBeFocused();
  if (info.project.name === "desktop") {
    await merge.click({ button: "right" });
    await expect(menu.getByRole("menuitem")).toHaveText(["编辑文件"]);
    await menu.click({ button: "right" });
    await expect(menu).toHaveCount(0);
    await btn.click({ button: "right" });
  } else {
    await title(page, "Merge 菜单").tap();
    await expect(menu.getByRole("menuitem")).toHaveText(["编辑文件"]);
    await page.keyboard.press("Escape");
    await title(page, "Remote 菜单").tap();
  }
  const qrRead = Promise.withResolvers();
  await page.route(
    `**${library}/${remote.id}`,
    async (route) => {
      await qrRead.promise;
      await route.continue();
    },
    { times: 1 },
  );
  let pendingQr;
  try {
    await menu.getByRole("menuitem", { name: "分享二维码" }).click();
    await expect(modal).toHaveAccessibleName("订阅二维码");
    await expect(modal.getByRole("status")).toBeVisible();
    pendingQr = await modal.boundingBox();
  } finally {
    qrRead.resolve();
  }
  const svg = modal.locator("svg:has(title)");
  await expect(svg).toBeInViewport({ ratio: 1 });
  expect(await modal.boundingBox()).toEqual(pendingQr);
  const qr = await svg.boundingBox();
  expect(qr.width).toBe(qr.height);
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  expect((await read(page, lab.origin + path)).profile).not.toBe(remote.id);
  await btn.click();
  await expect.poll(async () => (await read(page, lab.origin + path)).profile).toBe(remote.id);
  await title(page, "当前配置").click();
  await expect(modal.getByText("只读", { exact: true })).toBeVisible();
  await expect(modal.getByRole("textbox")).not.toBeEditable();
  await expect(modal.getByRole("button", { name: "保存", exact: true })).toHaveCount(0);
  await title(page, "关闭").click();
  await merge.focus();
  await page.keyboard.press("Enter");
  await expect(modal).toBeVisible();
  await expect(modal.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
  await expect(modal.getByRole("button", { name: "重置为默认值" })).toHaveCount(0);
  await evidence(info, "profile-menus", {
    escapeRestoresFocus: true,
    globalAndRegularMenus: true,
    qrSize: qr.width,
    openingMenuDoesNotActivate: true,
    readOnlyRuntime: true,
    cleanEditorSaveDisabled: true,
  });
});

test("switches show progress without marking an unconfirmed profile active; only the latest queued intent runs", async ({
  page,
  lab,
}, info) => {
  const docs = await Promise.all(["Alpha", "Beta", "Gamma"].map((name) => create(page, lab, name)));
  await openPage(page, lab, "/profile");
  const started = [],
    gate = Promise.withResolvers();
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() === "PUT") {
      started.push(route.request().postDataJSON().profile);
      if (started.length === 1) await gate.promise;
    }
    await route.continue();
  });
  try {
    await title(page, "Alpha").click();
    const alpha = page.locator(`[data-profile-id="${docs[0].id}"]`);
    expect(await alpha.getAttribute("aria-current")).toBe("false");
    expect(await alpha.locator('[class~="motion-safe:animate-spin"]').count()).toBe(0);
    const spinner = alpha.locator('[class~="motion-safe:animate-spin"]');
    await expect(spinner).toBeVisible();
    await expect(spinner).toHaveCSS("animation-name", "none");
    await title(page, "Beta").click();
    await title(page, "Gamma").click();
    await title(page, "Gamma").click();
    expect(started).toEqual([docs[0].id]);
    await expect(title(page, "Gamma")).toHaveAttribute("aria-pressed", "false");
  } finally {
    gate.resolve();
  }
  await expect.poll(async () => (await read(page, lab.origin + path)).profile).toBe(docs[2].id);
  expect(started).toEqual([docs[0].id, docs[2].id]);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("gamma.example");
  await evidence(info, "profile-switch", {
    noPrematureSelection: true,
    delayedSpinner: true,
    onlyFinalPendingIntentApplied: true,
    calls: started.length,
  });
});

test("refresh workers do not block editing and never fetch the same profile twice", async ({
  page,
  lab,
}, info) => {
  const profiles = await Promise.all(
    Array.from({ length: 10 }, (_, index) => create(page, lab, `Fixture-${index}`, true)),
  );
  const gate = Promise.withResolvers(),
    calls = [],
    pending = new Set();
  let peak = 0;
  await openPage(page, lab, "/profile");
  await page.route("**/api/backends/primary/profiles/*/refresh?*", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2);
    calls.push(id);
    pending.add(id);
    peak = Math.max(peak, pending.size);
    await gate.promise;
    const response = await route.fetch();
    pending.delete(id);
    await route.fulfill({ response });
  });
  try {
    await title(page, "更新所有订阅").click();
    await expect.poll(() => calls.length).toBe(8);
    await expect(
      page.getByRole("button", { name: /^刷新 Fixture-/ }).and(page.locator(":disabled")),
    ).toHaveCount(10);
    await title(page, "新建").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await title(page, "取消").click();
    await title(page, "批量操作").click();
    await title(page, "选择 Fixture-2").click();
    await title(page, "完成").click();
  } finally {
    gate.resolve();
  }
  await expect(title(page, "刷新 Fixture-9")).toBeEnabled();
  await expect(
    page.getByRole("button", { name: /^刷新 Fixture-/ }).and(page.locator(":disabled")),
  ).toHaveCount(0);
  expect(calls.toSorted()).toEqual(profiles.map((item) => item.id).toSorted());
  expect(peak).toBe(8);
  await evidence(info, "profile-refresh", {
    remoteCount: 10,
    uniqueUpdates: new Set(calls).size,
    maxInFlight: peak,
    formAndBatchAvailable: true,
  });
});

test("rule edits preserve order after filtering and switching editor modes", async ({
  page,
  lab,
}, info) => {
  const profile = await create(page, lab, "Rules");
  await openPage(page, lab, "/profile");
  await title(page, "Rules").click();
  await expect.poll(async () => (await read(page, lab.origin + path)).profile).toBe(profile.id);
  if (info.project.name === "mobile") await title(page, "Rules 菜单").tap();
  else await title(page, "Rules").click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑规则" }).click();
  const modal = page.getByRole("dialog"),
    condition = modal.getByLabel("规则内容"),
    list = modal.getByRole("list", { name: "配置条目" });
  for (const domain of ["one.example", "two.example", "two.example"]) {
    await condition.fill(domain);
    await title(page, "添加前置规则").click();
  }
  const names = () =>
    list
      .getByRole("button", { name: /^拖动 / })
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("aria-label").split(",")[1]),
      );
  await expect.poll(names).toEqual(["two.example", "one.example"]);
  const firstRow = list.getByRole("listitem").first();
  await expect(firstRow.getByText("two.example", { exact: true })).toBeVisible();
  await expect(firstRow.getByText("DOMAIN", { exact: true })).toBeVisible();
  await expect(firstRow.getByText("DIRECT", { exact: true })).toBeVisible();
  await modal.getByRole("textbox", { name: "过滤条件" }).fill("two\\.example");
  await title(page, "使用正则表达式").click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await title(page, "移到后置").click();
  await title(page, "清空过滤条件").click();
  await title(page, "高级").click();
  await expect(modal.locator(".monaco-editor")).toBeVisible();
  await title(page, "可视化").click();
  await list.getByRole("button", { name: "删除 DOMAIN,rules.example,DIRECT" }).click();
  await expect(
    list.getByRole("button", { name: "恢复 DOMAIN,rules.example,DIRECT" }),
  ).toBeVisible();
  await title(page, "保存").click();
  await expect(modal).toHaveCount(0);
  const saved = (await read(page, `${lab.origin}${library}/${profile.id}`)).sequences.rules;
  expect(saved).toEqual({
    prepend: ["DOMAIN,one.example,DIRECT"],
    append: ["DOMAIN,two.example,DIRECT"],
    delete: ["DOMAIN,rules.example,DIRECT"],
  });
  expect((await lab.engine("/rules")).rules[0].payload).toBe("rules.example");
  await lab.publish({ profile: profile.id, group: "", hops: [] });
  const applied = (await lab.engine("/rules")).rules;
  expect(applied[0].payload).toBe("one.example");
  expect(applied.some((item) => item.payload === "rules.example")).toBe(false);
  await evidence(info, "profile-sequence", {
    newestPrependedFirst: true,
    duplicateRuleIgnored: true,
    filteredTransfer: true,
    conditionTypeAndPolicyShownSeparately: true,
    advancedRoundTrip: true,
    deletedRuleAbsentFromCore: true,
  });
});

test("an unavailable code editor preserves edits through the plain text field", async ({
  page,
  lab,
}, info) => {
  await create(page, lab, "Fallback");
  await page.route(/\/ConfigCode-[^/]+\.js$/, (route) => route.fulfill({ status: 404 }));
  await openPage(page, lab, "/profile");
  const merge = title(page, "全局扩展覆写配置");
  if (info.project.name === "mobile") await merge.tap();
  else await merge.dblclick();
  const dialog = page.getByRole("dialog");
  const text = "ipv6: false";
  await dialog.locator('textarea[data-slot="textarea"]').fill(text);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  const saved = await read(page, `${lab.origin}/api/backends/primary/enhancements`);
  expect(saved.merge.trim()).toBe(text);
});

test("editor pastes into a selection and one undo restores the document", async ({
  page,
  lab,
}, info) => {
  await create(page, lab, "Clipboard");
  await openPage(page, lab, "/profile");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => "replacement" },
    }),
  );
  const merge = title(page, "全局扩展覆写配置");
  if (info.project.name === "mobile") await merge.tap();
  else await merge.dblclick();
  const modal = page.getByRole("dialog"),
    input = modal.getByRole("textbox");
  await pressEditorShortcut(input, "a");
  await page.keyboard.insertText("# kept old");
  await page.keyboard.press("End");
  for (let index = 0; index < 3; index++) await page.keyboard.press("Shift+ArrowLeft");
  await modal.getByRole("button", { name: "粘贴", exact: true }).click();
  await expect(modal.locator(".view-lines")).toContainText(/kept\s+replacement/);
  await expect(input).toBeFocused();
  await pressEditorShortcut(input, "z");
  await expect(modal.locator(".view-lines")).toContainText(/kept\s+old/);
  await title(page, "取消").click();
  expect((await read(page, `${lab.origin}/api/backends/primary/enhancements`)).merge).not.toContain(
    "kept",
  );
  await evidence(info, "profile-clipboard", {
    isolatedClipboardAdapter: true,
    replacedOnlySelection: true,
    oneUndo: true,
    cancelKeptServerFile: true,
  });
});
