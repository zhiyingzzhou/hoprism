import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("theme, picker, disclosure focus, in-panel validation and cancel without a write", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/settings?tab=preferences&section=hotkeys");
  await expect(page.getByRole("button", { name: "个性化与快捷键" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.locator("#setting-hotkeys")).toBeFocused();
  const theme = page.getByRole("combobox", { name: "主题模式" });
  await theme.press("Enter");
  await expect(page.getByRole("option", { name: "跟随系统" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(page.getByRole("option", { name: "浅色" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(theme).toHaveText("浅色");
  await expect(theme).toBeFocused();
  const color = page.getByRole("button", { name: "强调色", exact: true });
  await color.click();
  const palette = page.getByRole("dialog", { name: "强调色" });
  await palette.getByLabel("十六进制颜色").fill("#13579b");
  await palette.getByRole("button", { name: "关闭" }).click();
  await expect(color).toContainText("#13579B");
  await pick(theme, "深色");
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await theme.click();
  const menu = page.getByRole("listbox");
  const paint = await menu.evaluate((element) => ({
    background: getComputedStyle(element).backgroundColor,
    reference: getComputedStyle(element.closest("html")).getPropertyValue("--popover").trim(),
  }));
  const expectedPopover = await page.evaluate((token) => {
    const sample = document.createElement("span");
    sample.style.backgroundColor = token;
    document.body.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return color;
  }, paint.reference);
  expect(paint.background).toBe(expectedPopover);
  await page.keyboard.press("Escape");
  await expect(theme).toBeFocused();
  await openPage(page, lab, "/settings?tab=dns");
  const domain = page.getByRole("textbox", { name: "域名" });
  await page.getByRole("button", { name: "查询 DNS" }).click();
  await expect(page.getByRole("alert")).toContainText("域名");
  await expect(domain).toBeFocused();
  await expect(domain).toHaveCSS("outline-style", "solid");
  await openPage(page, lab, "/settings?tab=core");
  const geo = page.getByRole("button", { name: "更新 GEO 数据库", exact: true });
  await geo.focus();
  await geo.press("Enter");
  const prompt = page.getByRole("alertdialog");
  await expect(prompt.getByRole("button", { name: "取消" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveCount(0);
  await expect(geo).toBeFocused();
  expect(
    [...lab.replay.requests.keys()].filter((key) => key.startsWith("POST /configs/geo")),
  ).toEqual([]);
  await evidence(info, "component-controls", {
    darkPopup: paint.background,
    deepLinkFocus: true,
    keyboardSelect: true,
    colorInput: true,
    inlineValidation: true,
    cancelRestoresFocus: true,
  });
});

test("subscription paste without the Clipboard API keeps the selected proxy", async ({
  page,
  lab,
  isMobile,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", { value: undefined }),
  );
  await openPage(page, lab, "/profile");
  const input = page.getByLabel("订阅文件链接");
  const proxy = page.getByRole("checkbox", { name: "走代理" });
  await expect(input).toHaveAttribute("placeholder", isMobile ? /长按粘贴/ : /V 粘贴/);
  await expect(page.getByRole("button", { name: "粘贴", exact: true })).toHaveCount(0);
  await proxy.click();
  await proxy.evaluate((button) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", " https://example.com/subscription\n");
    button.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData }));
  });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("https://example.com/subscription");
  await expect(proxy).toBeChecked();
  await expect(page.getByRole("button", { name: "导入", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("subscription paste reads only on click and falls back to native input on denial", async ({
  page,
  lab,
}) => {
  await page.addInitScript(() => {
    let reads = 0;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async readText() {
          if (++reads === 1) return "  https://example.com/feed\n";
          throw new DOMException("Denied", "NotAllowedError");
        },
      },
    });
  });
  await openPage(page, lab, "/profile");
  const input = page.getByLabel("订阅文件链接");
  const paste = page.getByRole("button", { name: "粘贴", exact: true });
  await paste.click();
  await expect(input).toHaveValue("https://example.com/feed");
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await paste.click();
  await expect(paste).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.keyboard.insertText("https://example.com/manual");
  await expect(input).toHaveValue("https://example.com/manual");
});

test.describe("group editor", () => {
  test.use({ realEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Requires an isolated managed core");
  test("searches two members, removes one and applies the saved group to real Mihomo", async ({
    page,
    lab,
    isMobile,
  }, info) => {
    const target = lab.publishSource("", 204);
    const query = new URLSearchParams({ url: target.url, timeout: "3000" });
    const requestThrough = async (group) => {
      const previous = target.requests;
      const { delay } = await lab.engine(`/proxies/${group}/delay?${query}`);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(target.requests).toBeGreaterThan(previous);
      return target.requests - previous;
    };
    const feed = lab.publishSource(
      JSON.stringify({
        proxies: [
          { name: "Alpha", type: "direct" },
          { name: "Omega", type: "direct" },
        ],
        "proxy-groups": [{ name: "LAB", type: "select", proxies: ["Alpha", "Omega"] }],
        rules: ["MATCH,LAB"],
      }),
    );
    await openPage(page, lab, "/profile");
    await page.getByLabel("订阅文件链接").fill(feed.url);
    await page.getByRole("button", { name: "导入", exact: true }).click();
    const card = page.locator("[data-profile-id]");
    await expect(card).toHaveAttribute("aria-current", "false");
    expect((await lab.engine("/proxies/LAB")).all).toEqual(["DIRECT"]);
    if (isMobile) await card.getByRole("button", { name: /菜单$/ }).tap();
    else await card.click({ button: "right" });
    await page.getByRole("menuitem", { name: "编辑代理组", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑代理组" });
    await editor.getByRole("textbox", { name: "代理组名称", exact: true }).fill("Members");
    const members = editor.getByRole("combobox", {
      name: "引入代理",
      exact: true,
    });
    await members.click();
    const memberSearch = page.locator("[cmdk-input]");
    for (const member of ["Alpha", "Omega"]) {
      await memberSearch.fill(member);
      await page.getByRole("option", { name: member, exact: true }).click();
    }
    await expect(members).toContainText("Alpha");
    await expect(members).toContainText("Omega");
    await page.getByRole("option", { name: "Omega", exact: true }).click();
    await expect(members).not.toContainText("Omega");
    await page.getByRole("option", { name: "Omega", exact: true }).click();
    await expect(members).toContainText("Omega");
    await memberSearch.fill("");
    await memberSearch.press("Backspace");
    await page.keyboard.press("Escape");
    await expect(members).toContainText("Alpha");
    await expect(members).not.toContainText("Omega");
    await expect(members).toHaveAttribute("aria-expanded", "false");
    await editor.getByRole("button", { name: "添加后置代理组" }).click();
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const profileId = await card.getAttribute("data-profile-id");
    const saved = await page.request.get(
      `${lab.origin}/api/backends/primary/profiles/${profileId}`,
    );
    expect(saved.ok()).toBe(true);
    expect((await saved.json()).sequences["proxy-groups"].append).toMatchObject([
      { name: "Members", proxies: ["Alpha"] },
    ]);
    const { proxies } = await lab.engine("/proxies");
    expect(proxies.LAB.all).toEqual(["DIRECT"]);
    expect(proxies).not.toHaveProperty("Members");
    const originalRequests = await requestThrough("LAB");
    await card.click();
    await expect(card).toHaveAttribute("aria-current", "true");
    const published = await lab.engine("/proxies/Members");
    expect(published.all).toEqual(["Alpha"]);
    const publishedRequests = await requestThrough("Members");
    await evidence(info, "group-editor-publication", {
      originalGroup: proxies.LAB.now,
      publishedGroup: published.now,
      originalRequests,
      publishedRequests,
    });
  });
});
