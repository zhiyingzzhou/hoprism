import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test, useBootstrapFallback } from "./fixture.mjs";

const optionsButton = (page) => page.getByRole("button", { name: "显示选项", exact: true });
const optionsPanel = (page) =>
  page.getByRole("complementary", { name: "搜索与显示选项", exact: true });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

async function closed(page) {
  await expect(optionsButton(page)).toHaveAttribute("aria-expanded", "false");
  await expect(optionsPanel(page)).toBeHidden();
}

async function navigate(page, name) {
  const menu = button(page, "打开导航");
  if (await menu.isVisible()) await menu.click();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name, exact: true })
    .click();
}

async function seedDemoGroups(page, lab) {
  const names = Array.from(
    { length: 12 },
    (_, index) =>
      `${["香港", "日本", "新加坡", "台湾"][index % 4]} · 演示 ${Math.floor(index / 4) + 1}`,
  );
  const profile = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
    headers: lab.sourceHeaders,
    data: {
      name: "公开演示.yaml",
      url: "",
      interval: 0,
      override: "",
      content: JSON.stringify({
        proxies: names.map((name) => ({ name, type: "direct" })),
        "proxy-providers": {
          演示集合: { type: "inline", payload: [{ name: "本地演示", type: "direct" }] },
        },
        "proxy-groups": ["节点选择", "视频服务", "办公服务", "即时通讯", "其他连接"].map(
          (name, index) => ({
            name,
            type: "select",
            proxies: index ? ["节点选择", "DIRECT"] : names,
            use: ["演示集合"],
          }),
        ),
        rules: ["MATCH,节点选择"],
      }),
    },
  });
  expect(profile.status()).toBe(201);
  const { id } = await profile.json();
  expect((await lab.publish({ profile: id, group: "", hops: [] })).ok()).toBe(true);
}

test("old displayOptions=true cannot expand the proxy menu on entry or reload", async ({
  page,
  lab,
}) => {
  await page.addInitScript(() => localStorage.setItem("hoprism.proxy.displayOptions", "true"));
  await openPage(page, lab, "/proxies");
  const trigger = optionsButton(page);
  await expect(trigger).toBeVisible();
  await closed(page);
  await trigger.click();
  await expect(optionsPanel(page)).toBeVisible();
  await page.reload();
  await closed(page);
  await trigger.click();
  await navigate(page, "日志");
  await expect(page.getByRole("heading", { name: "日志", exact: true })).toBeVisible();
  await navigate(page, "代理");
  await closed(page);
});

test("the last toolbar button is a keyboard disclosure; inner overlays dismiss first and Tab is not trapped", async ({
  page,
  lab,
}) => {
  await page.clock.install();
  await openPage(page, lab, "/proxies");
  const trigger = optionsButton(page),
    panel = optionsPanel(page);
  await closed(page);
  await expect(page.locator(".proxy-page header").getByRole("button").last()).toHaveAccessibleName(
    "显示选项",
  );
  await trigger.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  const panelId = await trigger.getAttribute("aria-controls");
  expect(panelId).toBeTruthy();
  expect(
    await panel.evaluate((element, id) => document.getElementById(id)?.contains(element), panelId),
  ).toBe(true);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const search = panel.getByRole("textbox", { name: "筛选节点或代理组" });
  await trigger.press("Tab");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await closed(page);
  await expect(trigger).toBeFocused();
  await trigger.press("Space");

  const column = panel.getByRole("combobox", { name: "节点列数" });
  await column.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toBeHidden();
  await expect(column).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  const icons = button(panel, "自定义图标");
  await icons.press("Enter");
  const dialog = page.getByRole("dialog", { name: "自定义图标" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(icons).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  const last = panel
    .locator('button:enabled, input:not([type=hidden]):enabled, [tabindex="0"]')
    .filter({ visible: true })
    .last();
  for (let step = 0; step < 20; step += 1) {
    if (await last.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
    expect(await panel.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await expect(last).toBeFocused();
  await last.press("Tab");
  expect(await panel.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  await page.clock.fastForward(250);
  expect(await panel.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await search.press("Escape");
  await closed(page);
  await expect(trigger).toBeFocused();
});

test("closing suspends search and folder filters without changing business preferences or nodes", async ({
  page,
  lab,
}) => {
  lab.replay.proxies.Media = { ...lab.replay.proxies.LAB, name: "Media" };
  const settings = { folders: { 演示文件夹: ["Media"] }, proxy_layout_column: 2 };
  expect((await page.request.patch(`${lab.origin}/api/settings`, { data: settings })).ok()).toBe(
    true,
  );
  const writes = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/settings" && request.method() !== "GET") writes.push(request.method());
  });
  await openPage(page, lab, "/proxies");
  const trigger = optionsButton(page),
    panel = optionsPanel(page),
    groups = page.locator("[data-proxy-header]");
  const names = () =>
    groups.evaluateAll((items) => items.map((item) => item.dataset.proxyHeader).sort());
  await expect.poll(names).toEqual(["LAB", "Media"]);
  await closed(page);
  await trigger.click();
  const folder = panel.getByRole("combobox", { name: "文件夹", exact: true }),
    search = panel.getByRole("textbox", { name: "筛选节点或代理组" });
  await pick(folder, "演示文件夹");
  await expect.poll(names).toEqual(["Media"]);
  await search.fill("^LAB$");
  await expect(groups).toHaveCount(0);
  await trigger.click();
  await expect.poll(names).toEqual(["LAB", "Media"]);
  await trigger.click();
  await expect(folder).toContainText("演示文件夹");
  await expect(search).toHaveValue("^LAB$");
  await expect(groups).toHaveCount(0);
  await search.fill("");
  await expect.poll(names).toEqual(["Media"]);
  expect(await (await page.request.get(`${lab.origin}/api/settings`)).json()).toMatchObject(
    settings,
  );
  expect(
    await page.evaluate(() => localStorage.getItem("hoprism.proxy.displayOptions")),
  ).toBeNull();
  expect(writes).toEqual([]);
  expect(
    [...lab.replay.requests.keys()].filter(
      (path) => path.startsWith("PUT /proxies/") || path.includes("/delay"),
    ),
  ).toEqual([]);
});

test("settings wait, failure and retry stay read-only, then a cached draft survives background failure", async ({
  page,
  lab,
}, info) => {
  await useBootstrapFallback(page);
  const settingsURL = `${lab.origin}/api/settings`;
  const snapshot = await (await page.request.get(settingsURL)).json();
  let stage = "initial",
    reads = 0;
  const initial = Promise.withResolvers(),
    background = Promise.withResolvers(),
    requestedBackground = Promise.withResolvers();
  const writes = [];
  await page.route(settingsURL, async (route) => {
    if (route.request().method() !== "GET") {
      writes.push(route.request().method());
      return route.abort();
    }
    reads++;
    if (stage === "ready") return route.continue();
    if (stage === "initial") await initial.promise;
    else {
      requestedBackground.resolve();
      await background.promise;
    }
    return route.fulfill({ status: 503, json: { message: "演示偏好暂不可用" } });
  });
  await openPage(page, lab, "/proxies");
  await closed(page);
  const trigger = optionsButton(page),
    panel = optionsPanel(page);
  const waiting = panel.getByRole("status", { name: "正在读取显示选项" });
  const editable = panel.locator(
    "button, input, select, textarea, [role=checkbox], [role=combobox]",
  );
  await trigger.press("Enter");
  await expect(waiting).toHaveAttribute("aria-busy", "true");
  await expect(editable).toHaveCount(0);
  initial.resolve();
  const error = panel.getByRole("alert").filter({ hasText: "演示偏好暂不可用" });
  await expect(error).toBeVisible();
  await expect(waiting).toHaveCount(0);
  const retry = button(panel, "重试");
  await expect(retry).toBeEnabled();
  await expect(editable).toHaveCount(1);
  await retry.press("Escape");
  await closed(page);
  await expect(trigger).toBeFocused();
  await trigger.press("Space");
  await expect(error).toBeVisible();
  stage = "ready";
  const readBeforeRetry = reads;
  await retry.press("Enter");
  const search = panel.getByRole("textbox", { name: "筛选节点或代理组" });
  await expect(search).toBeVisible();
  expect(reads).toBeGreaterThan(readBeforeRetry);
  await expect(error).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();
  const draft = "^LAB$";
  await search.fill(draft);
  stage = "background";
  const failed = page.waitForResponse(
    (response) => response.url() === settingsURL && response.status() === 503,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await requestedBackground.promise;
  await expect(search).toHaveValue(draft);
  await expect(waiting).toHaveCount(0);
  background.resolve();
  await failed;
  await expect(search).toHaveValue(draft);
  await expect(waiting).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await search.press("Escape");
  await closed(page);
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(search).toHaveValue(draft);
  expect(writes).toEqual([]);
  expect(await (await page.request.get(settingsURL)).json()).toEqual(snapshot);
  await evidence(info, "proxy-menu-settings-recovery", {
    reads,
    faultStatus: 503,
    writes,
    retryFocusRestored: true,
    cachedDraftKept: true,
  });
});

test.describe("isolated managed controller", () => {
  test.use({ realEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Requires the isolated real Mihomo binary");

  test("direct and chain hide the disclosure, and returning to rule keeps it closed", async ({
    page,
    lab,
  }) => {
    await openPage(page, lab, "/proxies");
    const trigger = optionsButton(page),
      chain = button(page, "链式代理");
    await closed(page);
    await trigger.click();
    await button(page, "直连").click();
    await expect(page.getByText("直连模式", { exact: true })).toBeVisible();
    await expect(trigger).toBeHidden();
    await expect(optionsPanel(page)).toBeHidden();
    await expect(chain).toBeVisible();
    await button(page, "规则").click();
    await closed(page);
    await trigger.click();
    await chain.click();
    await button(page.getByRole("dialog", { name: "链式代理" }), "我明白，开启").click();
    await expect(chain).toHaveAttribute("aria-pressed", "true");
    await expect(trigger).toBeHidden();
    await expect(optionsPanel(page)).toBeHidden();
    await chain.click();
    await closed(page);
    await expect(chain).toHaveAttribute("aria-pressed", "false");
  });

  for (const theme of ["light", "dark"]) {
    test(`the ${theme} disclosure fits its toolbar and pushes the group list down without covering it`, async ({
      page,
      lab,
      hasTouch,
    }, info) => {
      const viewport = { width: hasTouch ? 390 : 1440, height: hasTouch ? 844 : 900 };
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme });
      await seedDemoGroups(page, lab);
      await openPage(page, lab, "/proxies");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(button(page, "链式代理")).toBeVisible();
      await expect(button(page, "代理集合")).toBeVisible();
      const trigger = optionsButton(page),
        panel = optionsPanel(page),
        list = page.locator(".proxy-list-scroll");
      const group = button(page.locator('[data-proxy-header="节点选择"]'), "节点选择");
      await expect(group).toBeVisible();
      await closed(page);
      const toolbar = page.locator(".proxy-page header .page-toolbar");
      const layout = () =>
        toolbar.evaluate((element) => {
          const rect = (node) => {
            const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
            return { x, y, width, height, right, bottom };
          };
          const controls = [...element.querySelectorAll("button")].filter(
            (button) => button.getClientRects().length,
          );
          const trigger = controls.at(-1),
            box = rect(trigger);
          return {
            last: trigger.getAttribute("aria-label"),
            trigger: box,
            hit:
              document
                .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
                ?.closest("button") === trigger,
            rightmost: Math.max(...controls.map((button) => button.getBoundingClientRect().right)),
            toolbar: rect(element),
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
      const states = [];
      const checkToolbar = async () => {
        const metrics = await layout();
        expect(metrics.last).toBe("显示选项");
        expect(metrics.rightmost - metrics.trigger.right).toBeLessThanOrEqual(1);
        expect(metrics.overflow).toBeLessThanOrEqual(1);
        expect(metrics.trigger.x).toBeGreaterThanOrEqual(0);
        expect(metrics.trigger.right).toBeLessThanOrEqual(page.viewportSize().width);
        expect(metrics.hit).toBe(true);
        if (hasTouch) {
          expect(metrics.trigger.width).toBeGreaterThanOrEqual(44);
          expect(metrics.trigger.height).toBeGreaterThanOrEqual(44);
        }
        return metrics;
      };
      const capture = async (state) => {
        const directory = process.env.HOPRISM_EVIDENCE_DIR;
        if (directory) {
          await mkdir(directory, { recursive: true });
          await page.screenshot({
            path: join(directory, `${info.project.name}-proxy-menu-${theme}-${state}.png`),
            animations: "disabled",
            scale: "css",
          });
        }
      };
      const activate = () => (hasTouch ? trigger.tap() : trigger.click());
      const initialList = await list.boundingBox();
      states.push({ viewport, state: "closed", ...(await checkToolbar()), list: initialList });
      await capture("closed");
      await activate();
      await expect(panel).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await expect(group).toBeInViewport();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const panelBox = await panel.boundingBox(),
        listBox = await list.boundingBox();
      expect(panelBox.y).toBeGreaterThanOrEqual(initialList.y - 1);
      expect(listBox.y).toBeGreaterThanOrEqual(panelBox.y + panelBox.height - 1);
      expect(
        await panel.evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeLessThanOrEqual(1);
      states.push({
        viewport,
        state: "open",
        ...(await checkToolbar()),
        panel: panelBox,
        list: listBox,
      });
      if (!hasTouch) await page.mouse.move(1, 1);
      await capture("open");
      await activate();
      await closed(page);
      await expect
        .poll(async () => Math.abs((await list.boundingBox()).y - initialList.y))
        .toBeLessThanOrEqual(1);
      if (hasTouch) {
        await page.setViewportSize({ width: 320, height: 720 });
        states.push({
          viewport: page.viewportSize(),
          state: "narrow-closed",
          ...(await checkToolbar()),
        });
        await activate();
        await expect(panel).toBeVisible();
        states.push({
          viewport: page.viewportSize(),
          state: "narrow-open",
          ...(await checkToolbar()),
        });
        expect(
          await panel.evaluate((element) => element.scrollWidth - element.clientWidth),
        ).toBeLessThanOrEqual(1);
        await activate();
        await closed(page);
      }
      await evidence(info, `proxy-menu-${theme}`, {
        theme,
        input: hasTouch ? "touch" : "mouse",
        states,
      });
    });
  }
});
