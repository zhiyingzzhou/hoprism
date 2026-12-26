import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const exactButton = (root, name) => root.getByRole("button", { name, exact: true });
const preferenceDialog = (page, name) => page.getByRole("dialog", { name, exact: true });
const fontPicker = (dialog) => dialog.getByRole("combobox", { name: "界面字体", exact: true });
const keyboardToggle = (dialog) =>
  dialog.getByRole("checkbox", { name: "启用键盘快捷键", exact: true });
const profileShortcut = (dialog) =>
  dialog.getByRole("textbox", { name: "订阅快捷键", exact: true });
const accentButton = (dialog) => exactButton(dialog, "强调色");

test("shortcut fields align across labels and stay usable in narrow dialogs in both skins", async ({
  page,
  lab,
}, info) => {
  const layouts = [];
  for (const skin of ["classic", "flow"]) {
    expect((await page.request.patch(`${lab.origin}/api/settings`, { data: { skin } })).ok()).toBe(
      true,
    );
    await openPage(page, lab, "/settings");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    await exactButton(page, "热键设置").click();
    const dialog = preferenceDialog(page, "热键设置");
    await expect(profileShortcut(dialog)).toBeVisible();
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 840 });
      const fields = await dialog.evaluate((element) => {
        const resetButtons = new Map(
          Array.from(element.querySelectorAll("button[aria-label]"), (button) => [
            button.ariaLabel,
            button,
          ]),
        );
        return Array.from(element.querySelectorAll("input[readonly]"), (input) => {
          const text = input.labels[0].firstChild;
          const label = text.textContent.trim();
          const range = document.createRange();
          range.selectNodeContents(text);
          const lines = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
          const field = input.getBoundingClientRect();
          const reset = resetButtons.get(`重置${label}快捷键`).getBoundingClientRect();
          return {
            label,
            lines: new Set(lines.map((line) => Math.round(line.top))).size,
            labelRight: lines[0].right,
            labelBottom: lines[0].bottom,
            left: field.x,
            top: field.y,
            width: field.width,
            clipped: input.scrollWidth > input.clientWidth + 1,
            rightGap: reset.left - field.right,
            resetCenterOffset: reset.top + reset.height / 2 - field.top - field.height / 2,
            resetRight: reset.right,
            viewport: document.documentElement.clientWidth,
          };
        });
      });
      expect(fields.length).toBeGreaterThan(0);
      const lefts = fields.map((field) => field.left);
      expect(
        Math.max(...lefts) - Math.min(...lefts),
        `${skin} ${width}px input alignment`,
      ).toBeLessThanOrEqual(1);
      for (const field of fields) {
        expect(field.lines, `${skin} ${width}px ${field.label}`).toBe(1);
        expect(field.clipped, field.label).toBe(false);
        expect(field.rightGap).toBeGreaterThan(0);
        expect(Math.abs(field.resetCenterOffset)).toBeLessThanOrEqual(1);
        expect(field.resetRight).toBeLessThan(field.viewport);
        if (width === 1440) expect(field.labelRight).toBeLessThan(field.left);
        else expect(field.labelBottom).toBeLessThanOrEqual(field.top);
      }
      layouts.push({
        skin,
        viewport: width,
        fields: fields.length,
        alignedLeft: fields[0].left,
        inputWidth: fields[0].width,
      });
    }
    await exactButton(dialog, "取消").click();
  }
  await evidence(info, "shortcut-field-layout", { layouts });
});

const dialogCases = [
  {
    name: "主题设置",
    search: "辅助色",
    initial: { font: "system", accent: "#285a94" },
    saved: { font: "mono", accent: "#13579b" },
    firstControl: fontPicker,
    async readField(dialog) {
      await expect(fontPicker(dialog)).toHaveText("系统默认");
      await expect(accentButton(dialog)).toContainText("#285A94");
    },
    async draftField(dialog) {
      await expect(fontPicker(dialog)).toHaveText("等宽");
      await expect(accentButton(dialog)).toContainText("#13579B");
    },
    async change(dialog) {
      await pick(fontPicker(dialog), "等宽");
      await expect(fontPicker(dialog)).toBeFocused();
      const color = accentButton(dialog);
      const picker = preferenceDialog(dialog.page(), "强调色");
      // WebKit on macOS doesn't focus buttons on click. Open from the keyboard to test focus return.
      await color.press("Enter");
      await expect(picker).toBeVisible();
      await picker.getByLabel("十六进制颜色", { exact: true }).fill("#13579b");
      await dialog.page().keyboard.press("Escape");
      await expect(picker).toBeHidden();
      await expect(dialog).toBeVisible();
      await expect(color).toBeFocused();
      await expect(color).toContainText("#13579B");
    },
    async scope(dialog) {
      await expect(exactButton(dialog, "辅助色")).toBeVisible();
      await expect(dialog.getByRole("switch", { name: "启用本机自定义 CSS" })).toBeVisible();
      await expect(keyboardToggle(dialog)).toHaveCount(0);
    },
  },
  {
    name: "热键设置",
    search: "快捷键",
    initial: { shortcuts: true },
    saved: { shortcuts: false },
    firstControl: keyboardToggle,
    readField: (dialog) => expect(keyboardToggle(dialog)).toBeChecked(),
    draftField: (dialog) => expect(keyboardToggle(dialog)).not.toBeChecked(),
    change: (dialog) => keyboardToggle(dialog).uncheck(),
    escape: (dialog) => profileShortcut(dialog).press("Escape"),
    async scope(dialog) {
      await expect(profileShortcut(dialog)).toBeVisible();
      await expect(dialog.getByRole("combobox", { name: "Alt + 1", exact: true })).toBeVisible();
      await expect(dialog.getByRole("checkbox", { name: "滑动切换页面", exact: true })).toHaveCount(
        0,
      );
      await expect(fontPicker(dialog)).toHaveCount(0);
    },
  },
];

for (const entry of dialogCases) {
  test(`${entry.name} keeps its home and search dialog scoped, and retries a retained draft`, async ({
    page,
    lab,
  }, info) => {
    const settings = `${lab.origin}/api/settings`;
    const read = async () => (await page.request.get(settings)).json();
    expect((await page.request.patch(settings, { data: entry.initial })).ok()).toBe(true);
    const initial = await read();
    const writes = [];
    await page.route(settings, (route) => {
      const method = route.request().method();
      if (method !== "PATCH" && method !== "PUT") return route.fallback();
      writes.push(method);
      return writes.length === 1
        ? route.fulfill({ status: 503, json: { message: "测试：设置暂未保存" } })
        : route.continue();
    });

    await openPage(page, lab, "/settings");
    const homeButton = exactButton(page, entry.name);
    const dialog = preferenceDialog(page, entry.name);
    const cancel = exactButton(dialog, "取消");
    const save = exactButton(dialog, "保存");
    await homeButton.click();
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(`${lab.origin}/settings`);
    await entry.scope(dialog);
    await expect(dialog.getByLabel("日志保留条数", { exact: true })).toHaveCount(0);
    await expect(exactButton(dialog, "导入设置")).toHaveCount(0);
    await entry.readField(dialog);
    await entry.change(dialog);
    await cancel.click();
    await expect(dialog).toBeHidden();
    await expect(homeButton).toBeFocused();

    await homeButton.click();
    await entry.readField(dialog);
    await entry.change(dialog);
    if (entry.escape) await entry.escape(dialog);
    else await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(homeButton).toBeFocused();
    expect(writes).toEqual([]);
    expect(await read()).toEqual(initial);

    const search = page.getByRole("searchbox", { name: "搜索设置" });
    await search.fill(entry.search);
    const result = exactButton(page.getByRole("list", { name: "设置搜索结果" }), entry.name);
    await result.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(`${lab.origin}/settings`);
    await entry.readField(dialog);
    await entry.change(dialog);
    await save.click();
    await expect(page.getByText("测试：设置暂未保存", { exact: true })).toBeVisible();
    await expect(dialog).toBeVisible();
    await entry.draftField(dialog);
    expect(await read()).toEqual(initial);
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(result).toBeFocused();
    await expect(search).toHaveValue(entry.search);
    expect(writes).toEqual(["PATCH", "PATCH"]);
    await expect.poll(read).toMatchObject(entry.saved);

    await result.click();
    await entry.draftField(dialog);
    await expect(entry.firstControl(dialog)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(result).toBeFocused();
    await evidence(
      info,
      entry.name === "主题设置" ? "theme-settings-dialog" : "hotkey-settings-dialog",
      {
        homeAndSearch: true,
        cancelAndEscapeDiscarded: true,
        saveFailureRetainedDraft: true,
        saved: entry.saved,
        focusRestored: true,
      },
    );
  });
}

test("plus shortcuts save, reload and invoke distinct actions with and without Shift", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const hotkeysButton = exactButton(page, "热键设置");
  const dialog = preferenceDialog(page, "热键设置");
  const profile = profileShortcut(dialog);
  const rules = dialog.getByRole("textbox", { name: "规则快捷键", exact: true });
  await hotkeysButton.click();
  await profile.press("Shift+Equal");
  await expect(profile).toHaveValue("Shift++");
  await rules.press("NumpadAdd");
  await expect(rules).toHaveValue("+");
  await exactButton(dialog, "保存").click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json()).keyboardShortcuts,
    )
    .toMatchObject({ "page:3": "Shift++", "page:5": "+" });

  await page.reload();
  await hotkeysButton.click();
  await expect(profile).toHaveValue("Shift++");
  await expect(rules).toHaveValue("+");
  await profile.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Shift+Equal");
  await expect(page).toHaveURL(`${lab.origin}/profile`);
  await page.keyboard.press("NumpadAdd");
  await expect(page).toHaveURL(`${lab.origin}/rules`);
});

test("settings categories and individual rows can be hidden, reordered and restored across browsers", async ({
  page,
  browser,
  lab,
}, info) => {
  await openPage(page, lab, "/settings");
  const configure = page.getByRole("button", { name: "自定义设置页" }),
    dialog = page.getByRole("dialog"),
    sectionTitles = page.locator(".settings-grid .setting-group h2");
  await expect(sectionTitles).toHaveText([
    "系统设置",
    "Clash 设置",
    "Hoprism 基础设置",
    "Hoprism 高级设置",
  ]);
  await configure.click();
  await dialog.getByRole("button", { name: "上移Clash 设置" }).click();
  await expect(dialog.getByRole("button", { name: "上移Clash 设置" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "热键设置", exact: true }).uncheck();
  await dialog.getByRole("checkbox", { name: "Hoprism 高级设置", exact: true }).uncheck();
  await page.keyboard.press("Escape");
  const other = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  try {
    const viewer = await other.newPage();
    await openPage(viewer, lab, "/settings");
    await expect(viewer.locator(".settings-grid .setting-group h2")).toHaveText([
      "Clash 设置",
      "系统设置",
      "Hoprism 基础设置",
    ]);
    await expect(viewer.getByRole("button", { name: "热键设置", exact: true })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "后端管理", exact: true })).toHaveCount(0);
  } finally {
    await other.close();
  }
  await configure.click();
  await dialog.getByRole("button", { name: "全部显示" }).click();
  await expect(dialog.getByRole("checkbox", { name: "热键设置", exact: true })).toBeChecked();
  await dialog.getByRole("button", { name: "精简显示" }).click();
  await expect(dialog.getByRole("checkbox", { name: "热键设置", exact: true })).not.toBeChecked();
  await dialog.getByRole("button", { name: "全部显示" }).click();
  await expect(dialog.getByRole("checkbox", { name: "热键设置", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(sectionTitles).toHaveText([
    "系统设置",
    "Clash 设置",
    "Hoprism 基础设置",
    "Hoprism 高级设置",
  ]);
  await expect(page.getByRole("button", { name: "热键设置", exact: true })).toBeVisible();
  await evidence(info, "settings-layout", {
    defaultSectionOrder: true,
    reordered: true,
    hiddenIndividual: true,
    hiddenCategory: true,
    freshBrowserReadback: true,
    presets: ["minimal", "reset"],
  });
});

test("settings search opens focused controls; independent stale preference drafts preserve unrelated writes", async ({
  page,
  browser,
  lab,
}, info) => {
  await openPage(page, lab, "/settings");
  const search = page.getByRole("searchbox", { name: "搜索设置" });
  const results = page.getByRole("list", { name: "设置搜索结果" });
  await search.fill("快捷键");
  await exactButton(results, "热键设置").click();
  const hotkeys = preferenceDialog(page, "热键设置");
  const shortcuts = keyboardToggle(hotkeys);
  await shortcuts.uncheck();
  const second = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  const read = async () => (await page.request.get(`${lab.origin}/api/settings`)).json();
  try {
    const fullPreferences = await second.newPage();
    await openPage(fullPreferences, lab, "/settings?tab=preferences&section=hotkeys");
    await expect(
      fullPreferences.getByRole("heading", { name: "面板偏好", exact: true }),
    ).toBeVisible();
    await expect(keyboardToggle(fullPreferences)).toBeFocused();
    await expect(
      fullPreferences.getByRole("checkbox", { name: "滑动切换页面", exact: true }),
    ).toBeVisible();
    await fullPreferences.getByLabel("日志保留条数", { exact: true }).fill("215");

    const editor = await second.newPage();
    await openPage(editor, lab, "/settings");
    await editor
      .getByRole("group", { name: "主题模式" })
      .getByRole("button", { name: "深色" })
      .click();
    await expect.poll(async () => (await read()).theme).toBe("dark");

    await exactButton(editor, "主题设置").click();
    const theme = preferenceDialog(editor, "主题设置");
    await pick(fontPicker(theme), "等宽");
    await exactButton(theme, "保存").click();
    await expect(theme).toBeHidden();
    await expect.poll(read).toMatchObject({ theme: "dark", font: "mono" });

    await exactButton(hotkeys, "保存").click();
    await expect(hotkeys).toBeHidden();
    await expect.poll(read).toMatchObject({ shortcuts: false, theme: "dark", font: "mono" });

    await exactButton(fullPreferences, "保存设置").click();
    await expect
      .poll(read)
      .toMatchObject({ logLimit: 215, shortcuts: false, theme: "dark", font: "mono" });
  } finally {
    await second.close();
  }
  await expect(exactButton(results, "热键设置")).toBeFocused();
  await search.fill("外部控制");
  await expect(results.getByRole("button")).toHaveCount(1);
  await results.getByRole("button", { name: "后端管理", exact: true }).press("Enter");
  const addBackend = page.getByRole("button", { name: "添加后端", exact: true });
  await expect(addBackend).toBeFocused();
  await page.getByRole("button", { name: /编辑/ }).first().click();
  const controller = page.getByRole("dialog", { name: "编辑控制器" });
  await expect(controller.getByLabel("控制器地址", { exact: true })).toBeVisible();
  await expect(controller.getByLabel("控制密钥", { exact: true })).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "返回设置" }).click();
  await search.fill("DNS");
  await page.getByRole("button", { name: /DNS 诊断/ }).click();
  const domain = page.getByLabel("域名", { exact: true });
  await expect(domain).toBeFocused();
  await domain.fill("fixture.invalid");
  await page.getByRole("button", { name: "查询 DNS" }).click();
  await expect(page.getByText(/198\.51\.100\.9/)).toBeVisible();
  await page.getByRole("button", { name: "返回设置" }).click();
  await search.fill("可信源");
  await page.getByRole("button", { name: /允许内网订阅源/ }).click();
  await expect(page.getByLabel("可信源主机")).toBeFocused();
  await evidence(info, "settings-navigation-merge", {
    openedAndFocused: ["hotkeys", "preferences deep link", "controllers", "dns", "sources"],
    concurrentSessions: 2,
    serverAfterSave: await read(),
  });
});

test("settings tabs retain runtime choices and expose the backend and DNS forms at narrow widths", async ({
  page,
  lab,
  isMobile,
}, info) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  await openPage(page, lab, "/settings?tab=core");
  const tabs = page.getByRole("group", { name: "设置类别" });
  const mode = page.getByRole("combobox", { name: "运行模式" });
  await expect(tabs.getByRole("button", { name: "内核运行" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(mode).toHaveText("rule");
  await pick(mode, "direct");
  await expect(mode).toHaveText("direct");
  await page.reload();
  await expect(mode).toHaveText("direct");

  await tabs.getByRole("button", { name: "后端管理" }).click();
  await page.getByRole("button", { name: "添加后端", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "添加控制器" });
  await expect(editor.getByLabel("控制器地址", { exact: true })).toBeVisible();
  await expect(editor.getByLabel("控制密钥", { exact: true })).toHaveAttribute("type", "password");
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();

  await tabs.getByRole("button", { name: "DNS 诊断" }).click();
  await pick(page.getByRole("combobox", { name: "记录类型" }), "AAAA");
  await expect(page.getByRole("combobox", { name: "记录类型" })).toHaveText("AAAA");
  await tabs.getByRole("button", { name: "面板偏好" }).click();
  await expect(page.getByLabel("日志保留条数", { exact: true })).toBeVisible();
  expect(await tabs.evaluate((group) => group.scrollWidth - group.clientWidth)).toBeLessThanOrEqual(
    1,
  );
  await exactButton(page, "返回设置").click();
  await exactButton(page, "面板偏好").click();
  await expect(page).toHaveURL(/\/settings\?tab=preferences(?:&|$)/);
  await expect(page.getByLabel("日志保留条数", { exact: true })).toBeVisible();
  await evidence(info, "settings-tabs", {
    viewport: page.viewportSize(),
    runtimeModeAfterReload: "direct",
    backendFormAccessible: true,
    dnsRecordChoice: "AAAA",
  });
});

async function addReplayBackend(page, lab, kind, options) {
  const instance = await lab.newReplayBackend(options);
  const added = await page.request.post(`${lab.origin}/api/backends`, {
    data: { kind, name: kind, url: instance.core.url, secret: instance.credential },
  });
  expect(added.ok()).toBe(true);
  const registry = await (await page.request.get(`${lab.origin}/api/backends`)).json();
  const { id } = registry.find((backend) => backend.kind === kind);
  await page.addInitScript((id) => localStorage.setItem("hoprism.backend", id), id);
  return instance.core;
}

test("smart settings home edits the reported controller fields and the runtime page reads them back", async ({
  page,
  lab,
}) => {
  const engine = await addReplayBackend(page, lab, "smart");
  await openPage(page, lab, "/settings");
  for (const label of ["局域网连接", "IPv6"]) {
    const toggle = page.getByRole("switch", { name: label, exact: true });
    await toggle.click();
    await expect(toggle).toBeChecked();
  }
  await pick(page.getByRole("combobox", { name: "日志等级" }), "Warn");
  await expect(page.getByRole("combobox", { name: "日志等级" })).toHaveText("Warn");
  await page.getByRole("button", { name: "内核监听", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "内核监听", exact: true })).toContainText("已开启");
  await page.keyboard.press("Escape");
  await openPage(page, lab, "/settings?tab=core");
  await expect(page.getByRole("checkbox", { name: "局域网连接" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "IPv6" })).toBeChecked();
  await expect(page.getByRole("combobox", { name: "日志等级" })).toHaveText("Warn");
  const mixed = page.getByRole("spinbutton", { name: "混合代理端口" });
  await expect(mixed).toHaveValue("7890");
  const socks = page.getByRole("spinbutton", { name: "SOCKS 代理端口" });
  const http = page.getByRole("spinbutton", { name: "HTTP(S) 代理端口" });
  const apply = page.getByRole("button", { name: "应用端口" });
  for (const field of [socks, http]) {
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("placeholder", "未启用");
  }
  await socks.fill("7890");
  await expect(page.getByText("端口与混合代理端口重复。")).toBeVisible();
  await expect(apply).toBeDisabled();
  await socks.fill("");
  await expect(apply).toBeDisabled();
  await mixed.fill("65536");
  await expect(apply).toBeDisabled();
  await mixed.fill("7893");
  await apply.click();
  await expect.poll(() => engine.requests.get("PATCH /configs")).toBe(4);
  await page.reload();
  await expect(mixed).toHaveValue("7893");
  await mixed.fill("");
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect.poll(() => engine.requests.get("PATCH /configs")).toBe(5);
  await page.reload();
  await expect(mixed).toHaveValue("");
  await expect(apply).toBeDisabled();
  expect(lab.replay.requests.get("PATCH /configs") ?? 0).toBe(0);
});

test("refind retains native modes and exposes only supported runtime controls", async ({
  page,
  lab,
}, info) => {
  const names = ["Rule", "Global", "Direct", "Work", "work"];
  const engine = await addReplayBackend(page, lab, "refind", { modeList: names });
  const prefs = await page.request.patch(`${lab.origin}/api/settings`, {
    data: { auto_close_connection_on_mode_change: true },
  });
  expect(prefs.status()).toBe(204);
  const submitted = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !new URL(request.url()).pathname.endsWith("/core")) return;
    const payload = request.postDataJSON();
    if (payload?.op === "patch") submitted.push(payload.body);
  });
  await openPage(page, lab, "/settings");
  const clash = page.getByRole("list", { name: "内核设置" });
  await expect(clash.getByText("Info", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "日志等级" })).toHaveCount(0);
  await page.getByRole("button", { name: "日志等级说明" }).click();
  await expect(page.getByRole("tooltip")).toHaveText("此日志等级由内核配置决定。");
  await page.keyboard.press("Escape");
  for (const label of [
    "虚拟网卡模式",
    "代理自动配置（PAC）",
    "局域网连接",
    "IPv6",
    "端口设置",
    "复制环境变量类型",
  ]) {
    await expect(page.getByText(label, { exact: true })).toHaveCount(0);
  }
  const search = page.getByRole("searchbox", { name: "搜索设置" });
  await search.fill("IPv6");
  await expect(page.getByText("没有匹配的设置")).toBeVisible();
  await search.fill("运行模式");
  await page.getByRole("button", { name: "运行参数", exact: true }).click();
  const mode = page.getByRole("combobox", { name: "运行模式" });
  await expect(mode).toBeFocused();
  await expect(mode).toHaveText("Rule");
  await expect(page.locator("output").filter({ hasText: /^info$/ })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "日志等级" })).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("spinbutton")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "应用端口" })).toHaveCount(0);
  await expect(page.getByText("虚拟网卡模式", { exact: true })).toHaveCount(0);
  await mode.click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveText(names);
  await page.getByRole("option", { name: "Global", exact: true }).click();
  await expect(page.getByText("运行设置已更新", { exact: true })).toBeVisible();
  await expect(mode).toHaveText("Global");
  await page.reload();
  await expect(mode).toHaveText("Global");

  const modeButton = (name) =>
    page.getByRole("group", { name: "代理模式" }).getByRole("button", { name, exact: true });
  await openPage(page, lab, "/");
  await expect(modeButton("全局")).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator(".home-facts div").filter({ hasText: "监听端口" }).locator("dd"),
  ).toHaveText("—");
  const current = page.locator(".home-summary-card");
  await expect(current.getByText("全局模式", { exact: true })).toBeVisible();
  await expect(current.getByText("GLOBAL", { exact: true })).toBeVisible();
  await modeButton("直连").click();
  await expect(
    current.locator(".home-node-banner").getByText("DIRECT", { exact: true }),
  ).toBeVisible();
  await expect(modeButton("直连")).toBeEnabled();
  await expect(page.getByText(/内核返回的 mode 与提交值不同/)).toHaveCount(0);

  await openPage(page, lab, "/proxies");
  await expect(modeButton("直连")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("直连模式", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "快捷导航" }).click();
  const commands = page.getByRole("dialog", { name: "前往工作区" });
  await commands.getByRole("combobox").fill("直连模式");
  await commands.getByRole("option", { name: "直连模式" }).click();
  await expect(commands).toBeHidden();
  expect(submitted).toEqual([{ mode: "Global" }, { mode: "direct" }]);
  expect(engine.requests.get("DELETE /connections")).toBe(2);

  await openPage(page, lab, "/settings?tab=core");
  await expect(mode).toHaveText("Direct");
  await pick(mode, "Work");
  await expect(mode).toHaveText("Work");
  await pick(mode, "work");
  await expect(mode).toHaveText("work");
  await page.reload();
  await expect(mode).toHaveText("work");
  engine.failures.set("PATCH /configs", 204);
  await pick(mode, "Work");
  await expect(page.getByText(/内核返回的 mode 与提交值不同/)).toBeVisible();
  await expect(mode).toHaveText("work");
  expect(engine.requests.get("PATCH /configs")).toBe(5);
  expect(engine.requests.get("DELETE /connections")).toBe(4);
  expect(lab.replay.requests.get("PATCH /configs") ?? 0).toBe(0);

  engine.failures.set("GET /configs", 204);
  await openPage(page, lab, "/proxies");
  await expect(modeButton("规则")).toBeDisabled();
  await expect(modeButton("规则")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("LAB", { exact: true }).first()).toBeVisible();
  await openPage(page, lab, "/settings");
  await search.fill("日志等级");
  await expect(page.getByText("没有匹配的设置")).toBeVisible();
  await evidence(info, "refind-runtime", {
    advertisedModes: names,
    reloadReadbacks: ["Global", "Direct", "work"],
    modeWrites: submitted.map((body) => body.mode),
    confirmedChangesClosedConnections: 4,
    mismatchReported: true,
    logLevelReadOnly: true,
    missingConfigHandled: true,
    unsupportedControlsAbsent: true,
  });
});
