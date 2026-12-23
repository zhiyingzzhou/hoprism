import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires an isolated Mihomo process");
const button = (root, name) => root.getByRole("button", { name, exact: true });
const read = async (page, address, headers) =>
  (await page.request.get(address, { headers })).json();
const documentPath = "/api/backends/primary/documents/global/merge";
const sourceText = "rules: ['DOMAIN,unmodified.fixture.invalid,DIRECT', 'MATCH,DIRECT']";
const screenshot = async (page, info, name) => {
  const dest = process.env.HOPRISM_EVIDENCE_DIR;
  if (dest) {
    await mkdir(dest, { recursive: true });
    await page.screenshot({
      path: join(dest, `${info.project.name}-${name}.png`),
      animations: "disabled",
    });
  }
};
async function addLibrary(page, lab) {
  const names = ["参考订阅.yaml", "本地订阅 B", "本地订阅 A"];
  const documents = [];
  for (const [index, name] of names.entries()) {
    const source = lab.publishSource(
      sourceText,
      200,
      index
        ? {}
        : {
            "Subscription-Userinfo":
              "upload=3221225472; download=80530636800; total=161061273600; expire=1810000000",
          },
    );
    const response = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
      data: { name, url: source.url, content: "", interval: 0, override: "" },
    });
    expect(response.status()).toBe(201);
    documents.push(await response.json());
    expect(source.requests).toBe(1);
  }
  expect(
    (
      await page.request.put(`${lab.origin}/api/backends/primary/profiles/order`, {
        headers: lab.sourceHeaders,
        data: documents.map((row) => row.id),
      })
    ).ok(),
  ).toBe(true);
  expect((await lab.publish({ profile: documents[0].id, group: "", hops: [] })).ok()).toBe(true);
  return documents;
}

const openMerge = (page, mobile) =>
  mobile ? button(page, "全局扩展覆写配置").tap() : button(page, "全局扩展覆写配置").dblclick();

async function delayRequest(page, pattern, matches = () => true) {
  const gate = Promise.withResolvers();
  const routeHandler = async (route) => {
    if (matches(route.request())) await gate.promise;
    await route.continue();
  };
  await page.route(pattern, routeHandler);
  return () => gate.resolve();
}

test("reference forms: live three-card library, action menu, merge editor, settings and customization", async ({
  page,
  lab,
}, info) => {
  const mobile = info.project.name === "mobile";
  if (!mobile) await page.setViewportSize({ width: 1448, height: 1086 });
  const model = await addLibrary(page, lab);
  await openPage(page, lab, "/profile");
  const cards = page.locator("[data-profile-id]"),
    enhancements = page.locator(".enhancement-card"),
    dialog = page.getByRole("dialog");
  await expect(cards).toHaveCount(3);
  if (!mobile) await expect(page.locator(".traffic-reading").first().locator("b")).toBeVisible();
  await expect(cards.first()).toHaveAttribute("aria-current", "true");
  await expect(cards.first().locator("dt")).toHaveText(["已用", "总量"]);
  await expect(cards.first().locator("dd")).toHaveText([/^78\s*GB$/, /^150\s*GB$/]);
  await expect(cards.first().getByText("52.0%", { exact: true })).toBeVisible();
  const quota = cards.first().getByRole("progressbar", { name: "订阅流量用量" });
  await expect(quota).toHaveAttribute("aria-valuenow", "52");
  await expect(quota).toBeVisible();
  const boxes = await Promise.all((await cards.all()).map((card) => card.boundingBox()));
  const enhancementsBoxes = await Promise.all(
    (await enhancements.all()).map((card) => card.boundingBox()),
  );
  const sectionGap = await enhancements
    .first()
    .evaluate((node) =>
      Number.parseFloat(getComputedStyle(node).getPropertyValue("--page-grid-gap")),
    );
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  expect(enhancementsBoxes[0].y - bottom).toBeCloseTo(sectionGap, 0);
  if (!mobile) {
    expect(boxes[0].y).toBe(boxes[2].y);
    expect(enhancementsBoxes[0].y).toBe(enhancementsBoxes[1].y);
    await cards.first().click({ button: "right" });
  } else await button(page, `${model[0].name} 菜单`).tap();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "使用",
    "预览发布变更",
    "分享二维码",
    "编辑信息",
    "编辑文件",
    "编辑规则",
    "编辑节点",
    "编辑代理组",
    "扩展覆写配置",
    "扩展脚本",
    "更新",
    "更新（代理）",
    "删除",
  ]);
  await expect(menu.getByRole("menuitem", { name: "删除" })).toBeInViewport({ ratio: 1 });
  const menuBox = await menu.boundingBox();
  await screenshot(page, info, "03-library-menu");
  await page.keyboard.press("Escape");
  await openMerge(page, mobile);
  await expect(dialog.locator(".monaco-editor")).toBeVisible();
  await expect(dialog.getByRole("note")).toContainText("控制器地址、密钥和监听端口由服务器管理");
  await expect(dialog.locator(".view-lines")).toContainText("{}");
  await expect(button(dialog, "保存")).toBeDisabled();
  const editorBox = await dialog.boundingBox();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(button(dialog, "保存")).toBeInViewport({ ratio: 1 });
  await screenshot(page, info, "04-merge-editor");
  await button(dialog, "取消").click();
  await openPage(page, lab, "/settings");
  const groups = page.locator(".settings-grid"),
    search = page.locator(".settings-search-row");
  await expect(groups.getByRole("heading", { level: 2 })).toHaveCount(4);
  const searchBox = await search.boundingBox(),
    groupBox = await groups.boundingBox();
  expect(groupBox.y).toBeGreaterThan(searchBox.y + searchBox.height);
  await button(page, "自定义设置页").click();
  await expect(dialog.getByRole("checkbox", { name: "IPv6", exact: true })).toBeVisible();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  const customizeBox = await dialog.boundingBox();
  if (!mobile) {
    await expect(dialog.getByRole("checkbox", { name: "系统设置", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expect(
      dialog.getByRole("checkbox", { name: "Hoprism 基础设置", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    const backendOpt = dialog.getByRole("checkbox", { name: "后端管理", exact: true });
    await backendOpt.scrollIntoViewIfNeeded();
    await expect(backendOpt).toBeInViewport();
  }
  await screenshot(page, info, "08-settings-custom");
  await button(dialog, "精简显示").click();
  await expect
    .poll(async () => (await read(page, `${lab.origin}/api/settings`)).hiddenSettingsItems)
    .toEqual(["advanced", "hotkeys"]);
  await button(dialog, "全部显示").click();
  await expect
    .poll(async () => (await read(page, `${lab.origin}/api/settings`)).hiddenSettingsItems)
    .toEqual([]);
  await evidence(info, "reference-forms", {
    engine: (await lab.engine("/version")).version,
    viewport: page.viewportSize(),
    boxes,
    enhancementsBoxes,
    menuBox,
    editorBox,
    searchBox,
    groupBox,
    customizeBox,
  });
});

test("document loading, retry, local mapping validation and rejected saves preserve last good rules", async ({
  page,
  lab,
}, info) => {
  const mobile = info.project.name === "mobile";
  const gate = Promise.withResolvers(),
    getGate = Promise.withResolvers();
  const documents = await addLibrary(page, lab);
  await page.route("**/api/backends/primary/profiles", async (route) => {
    await gate.promise;
    await route.continue();
  });
  await openPage(page, lab, "/profile");
  try {
    await expect(page.getByRole("status", { name: "正在读取订阅列表…" })).toBeVisible();
  } finally {
    gate.resolve();
  }
  await expect(button(page, documents[0].name)).toBeVisible();
  await expect(page.locator(".profile-library [data-loading-kind]")).toHaveCount(0);
  await page.unroute("**/api/backends/primary/profiles");

  const endpoint = lab.origin + documentPath,
    before = await read(page, endpoint, lab.sourceHeaders),
    writes = [];
  const firstRules = (await lab.engine("/rules")).rules;
  let firstRead = true;
  await page.route(`**${documentPath}`, async (route) => {
    if (route.request().method() === "PUT") writes.push(route.request().postDataJSON());
    else if (firstRead) {
      firstRead = false;
      await getGate.promise;
      return route.fulfill({ status: 503, json: { message: "测试暂不可读" } });
    }
    return route.continue();
  });
  const dialog = page.getByRole("dialog");
  await openMerge(page, mobile);
  try {
    await expect(dialog.locator('[data-loading-kind="editor"]')).toBeVisible();
    await expect(button(dialog, "保存")).toHaveCount(0);
    await screenshot(page, info, "editor-initial-loading");
  } finally {
    getGate.resolve();
  }
  await expect(dialog.getByRole("alert")).toHaveText("测试暂不可读");
  await expect(dialog.locator("[data-loading-kind]")).toHaveCount(0);
  await button(dialog, "重新读取").click();
  const save = button(dialog, "保存"),
    input = dialog.getByRole("textbox");
  const replace = async (value) => {
    await pressEditorShortcut(input, "a");
    await page.keyboard.insertText(value);
  };
  await expect(dialog.locator(".monaco-editor")).toBeVisible();
  await expect(save).toBeDisabled();
  await replace("     ");
  await expect(save).toBeDisabled();
  await replace("- not-a-map");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("YAML 映射");
  expect(writes).toHaveLength(0);
  await replace("proxies: [{name: MissingType}]");
  const rejection = page.waitForResponse(
    (reply) => reply.url() === endpoint && reply.request().method() === "PUT",
  );
  await save.click();
  expect((await rejection).status()).toBe(422);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.locator(".view-lines")).toContainText("MissingType");
  expect(await read(page, endpoint, lab.sourceHeaders)).toEqual(before);
  expect((await lab.engine("/rules")).rules).toEqual(firstRules);
  const next = "rules: ['DOMAIN,passed.fixture.invalid,DIRECT', 'MATCH,DIRECT']";
  await replace(next);
  const background = Promise.withResolvers(),
    observed = Promise.withResolvers();
  await page.route("**/api/backends/primary/profiles", async (route) => {
    observed.resolve();
    await background.promise;
    await route.continue();
  });
  await save.click();
  try {
    await observed.promise;
    await expect(page.locator("[data-profile-id]")).toHaveCount(3);
    await expect(page.locator(".profile-library [data-loading-kind]")).toHaveCount(0);
  } finally {
    background.resolve();
  }
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes.every((document) => document.revision === before.revision)).toBe(true);
  expect((await read(page, endpoint, lab.sourceHeaders)).text).toBe(next);
  expect((await lab.engine("/rules")).rules).toEqual(firstRules);
  expect((await lab.publish({ profile: documents[0].id, group: "", hops: [] })).ok()).toBe(true);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("passed.fixture.invalid");
  await evidence(info, "document-loading-integrity", {
    core: (await lab.engine("/version")).version,
    errorRetried: true,
    writesForEmptyOrMalformed: 0,
    settingsCommitted: 1,
    rejectedStatus: 422,
    backgroundKeptCards: true,
    realRule: "passed.fixture.invalid",
  });
});

test("slow new, import, settings and backup reads expose skeletons, not placeholder records or writable drafts", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/profile");
  const dialog = page.getByRole("dialog");
  const loaded = button(page, "新建");
  await expect(loaded).toBeVisible();
  let release = await delayRequest(page, /\/assets\/profile-viewer-[^/]+\.js$/);
  try {
    await loaded.click();
    await expect(dialog.getByRole("status", { name: "正在读取新建配置…" })).toBeVisible();
    await expect(button(dialog, "保存")).toHaveCount(0);
  } finally {
    await release();
  }
  await expect(dialog.getByLabel("名称", { exact: true })).toBeEditable();
  await button(dialog, "取消").click();

  const source = lab.publishSource(sourceText);
  release = await delayRequest(
    page,
    /\/api\/backends\/primary\/profiles\?via=configured$/,
    (request) => request.method() === "POST",
  );
  try {
    await page.getByLabel("订阅文件链接").fill(source.url);
    await button(page, "导入").click();
    await expect(page.getByRole("status", { name: "正在导入订阅…" })).toBeVisible();
    await expect(page.locator("[data-profile-id]")).toHaveCount(0);
  } finally {
    await release();
  }
  await expect(page.locator("[data-profile-id]")).toHaveCount(1);
  expect(
    (await lab.engine("/rules")).rules.some(
      (rule) => rule.payload === "unmodified.fixture.invalid",
    ),
  ).toBe(false);
  await page
    .locator("[data-profile-id]")
    .getByRole("button", { name: "127.0.0.1", exact: true })
    .click();
  await expect
    .poll(async () => (await lab.engine("/rules")).rules[0].payload)
    .toBe("unmodified.fixture.invalid");
  expect(source.requests).toBe(1);

  await openPage(page, lab, "/settings");
  release = await delayRequest(page, /\/assets\/Preferences-[^/]+\.js$/);
  try {
    await button(page, "面板偏好").click();
    await expect(page.getByRole("status", { name: "正在读取设置…" })).toBeVisible();
    await expect(button(page, "保存设置")).toHaveCount(0);
  } finally {
    await release();
  }
  await expect(page.getByLabel("日志保留条数")).toBeEditable();
  await button(page, "返回设置").click();

  release = await delayRequest(page, /\/assets\/Backups-[^/]+\.js$/);
  try {
    await button(page, "备份设置").click();
    await expect(dialog.getByRole("status", { name: "正在读取备份设置…" })).toBeVisible();
  } finally {
    await release();
  }
  const local = dialog.getByRole("region", { name: "本地备份" });
  await expect(local).toBeVisible();
  const serverRecords = await read(
    page,
    `${lab.origin}/api/backends/primary/backups`,
    lab.sourceHeaders,
  );
  release = await delayRequest(
    page,
    /\/api\/backends\/primary\/backups$/,
    (request) => request.method() === "GET",
  );
  try {
    await button(local, "查看记录").click();
    await expect(dialog.getByRole("status", { name: "正在读取备份记录…" })).toBeVisible();
    await expect(dialog.getByText("暂无备份记录")).toHaveCount(0);
    await screenshot(page, info, "backup-initial-loading");
  } finally {
    await release();
  }
  await expect(dialog.getByRole("status", { name: "正在读取备份记录…" })).toHaveCount(0);
  if (serverRecords.length)
    await expect(dialog.getByRole("button", { name: "导出备份", exact: true })).toHaveCount(
      serverRecords.length,
    );
  else await expect(dialog.getByText("暂无备份记录")).toBeVisible();
  await evidence(info, "form-loading-boundaries", {
    engine: (await lab.engine("/version")).version,
    newFormProtected: true,
    quickImportReachedLoopbackFeeds: source.requests,
    settingsChunk: true,
    backupChunk: true,
    loadedRecordCount: serverRecords.length,
  });
});
