import { controlTabKeys } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const names = [
  "东京 · 入口节点",
  "香港 · 低延迟 · 家庭宽带中转节点 · 高峰优化 · 专线备用线路",
  "新加坡 · 区域中转",
  "首尔 · 专线",
  "法兰克福 · 备用",
  "阿姆斯特丹 · 区域中转",
  "洛杉矶 · 专线",
  "圣何塞 · 出口节点",
];
const alternateRule = "北美流媒体专线 · 高峰加速 · 低延迟策略 · 多地区备用线路";
const alternateNodes = names.slice(-2);

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN to run with an isolated real core");

async function openChainProfile(page, lab, skin, extraGroups = []) {
  const settings = await page.request.put(`${lab.origin}/api/settings`, {
    data: { skin, theme: "light" },
  });
  expect(settings.ok()).toBe(true);
  const stateURL = `${lab.origin}/api/backends/primary/state`;
  const response = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
    headers: lab.sourceHeaders,
    data: {
      name: "本地验收订阅",
      url: "",
      interval: 0,
      override: "",
      content: JSON.stringify({
        proxies: names.map((name, index) => ({
          name,
          type: "http",
          server: "127.0.0.1",
          port: 43101 + index,
        })),
        "proxy-groups": [
          { name: "LAB", type: "select", proxies: ["DIRECT", ...names] },
          ...extraGroups,
        ],
        rules: ["MATCH,LAB"],
      }),
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id: profile } = await response.json();
  const activate = await lab.publish({ profile, hops: [], group: "" });
  expect(activate.ok(), await activate.text()).toBe(true);
  await openPage(page, lab, "/proxies");
  await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
  return { profile, readState: async () => (await page.request.get(stateURL)).json() };
}

function measure(layout, longName) {
  return layout.evaluate((element, name) => {
    const bounds = (node) => {
      const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const candidates = element.querySelector(".content-pane");
    const chain = element.querySelector(".chain-card");
    const list = chain.querySelector(".chain-items");
    let viewport = list;
    while (
      viewport !== chain &&
      !["auto", "scroll"].includes(getComputedStyle(viewport).overflowY)
    ) {
      viewport = viewport.parentElement;
    }
    const heading = chain.querySelector(".chain-panel-heading");
    const label = [...list.querySelectorAll("span")].find((span) => span.textContent === name);
    const remove = label?.parentElement.querySelector('button[aria-label^="移除"]');
    return {
      workspace: bounds(element),
      page: bounds(element.closest(".proxy-page")),
      candidates: bounds(candidates),
      chain: bounds(chain),
      heading: bounds(heading),
      scroll:
        viewport === chain
          ? null
          : {
              clientHeight: viewport.clientHeight,
              scrollHeight: viewport.scrollHeight,
              scrollTop: viewport.scrollTop,
            },
      label: label
        ? {
            ...bounds(label),
            scrollWidth: label.scrollWidth,
            tooltip: label.dataset.tooltipContent,
          }
        : null,
      remove: remove ? bounds(remove) : null,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
    };
  }, longName);
}

function expectDesktop({ workspace, page, candidates, chain, documentWidth, viewportWidth }) {
  expect(chain.left).toBeGreaterThan(candidates.right);
  expect(Math.abs(chain.top - candidates.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(chain.bottom - candidates.bottom)).toBeLessThanOrEqual(1);
  expect(workspace.bottom).toBeLessThanOrEqual(page.bottom + 1);
  expect(documentWidth).toBeLessThanOrEqual(viewportWidth + 1);
}

function expectStacked({ candidates, chain, documentWidth, viewportWidth }) {
  expect(chain.top).toBeGreaterThanOrEqual(candidates.bottom);
  expect(Math.abs(chain.left - candidates.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(chain.width - candidates.width)).toBeLessThanOrEqual(1);
  expect(documentWidth).toBeLessThanOrEqual(viewportWidth + 1);
}

async function measureModeButtons(page) {
  const buttons = page.getByRole("button", { name: /^(规则|全局|直连|链式代理)$/ });
  await expect(buttons).toHaveCount(4);
  return buttons.evaluateAll((elements) =>
    elements.map((button) => {
      const { left, top, right, bottom, width, height } = button.getBoundingClientRect();
      const contents = document.createRange();
      contents.selectNodeContents(button);
      const text = contents.getBoundingClientRect();
      const samples = [0.1, 0.5, 0.9].map((position) => {
        const x = left + width * position,
          y = top + height / 2;
        const hit = document.elementFromPoint(x, y);
        const target = hit?.closest("button");
        return {
          x,
          y,
          matches: target === button,
          target: target?.textContent.trim() || hit?.getAttribute("role") || hit?.tagName || null,
        };
      });
      return {
        name: button.textContent.trim(),
        left,
        top,
        right,
        bottom,
        contentFits: text.left >= left - 1 && text.right <= right + 1,
        hittable: samples.every((sample) => sample.matches),
        samples,
      };
    }),
  );
}

function expectModeButtons(buttons, viewportWidth) {
  for (const [index, button] of buttons.entries()) {
    expect(button.left, button.name).toBeGreaterThanOrEqual(0);
    expect(button.right, button.name).toBeLessThanOrEqual(viewportWidth);
    expect(button.contentFits, button.name).toBe(true);
    expect(button.hittable, `${button.name}: ${JSON.stringify(button.samples)}`).toBe(true);
    for (const other of buttons.slice(index + 1)) {
      const overlapX = Math.min(button.right, other.right) - Math.max(button.left, other.left);
      const overlapY = Math.min(button.bottom, other.bottom) - Math.max(button.top, other.top);
      expect(overlapX > 1 && overlapY > 1, `${button.name} / ${other.name}`).toBe(false);
    }
  }
}

for (const skin of ["classic", "flow"]) {
  test(`chain rule picker shows the current selection and clears the draft in ${skin}`, async ({
    page,
    lab,
    hasTouch,
  }, info) => {
    if (hasTouch) await page.setViewportSize({ width: 320, height: 680 });
    const { profile, readState } = await openChainProfile(page, lab, skin, [
      { name: alternateRule, type: "select", proxies: ["DIRECT", ...alternateNodes] },
    ]);
    const before = await readState();
    const writes = [];
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        new URL(request.url()).pathname === "/api/backends/primary/state"
      ) {
        writes.push(request.postDataJSON());
      }
    });
    const activate = (locator) => (hasTouch ? locator.tap() : locator.click());
    const enterChain = page.getByRole("button", { name: "链式代理", exact: true });
    const confirmation = page.getByRole("dialog", { name: "链式代理", exact: true });
    await activate(enterChain);
    await activate(confirmation.getByRole("button", { name: "我明白，开启", exact: true }));

    const picker = page.getByRole("combobox", { name: "选择规则", exact: true });
    const list = page.getByRole("listbox");
    const option = (name) => list.getByRole("option", { name: `代理组 ${name}`, exact: true });
    const clear = list.getByRole("option", { name: "清除选择", exact: true });
    const candidates = page.getByLabel("链式代理候选节点");
    const draft = page.locator(".chain-items > li");
    const node = (name) => candidates.getByRole("button", { name: new RegExp(`^${name}`) });
    const connect = page.getByRole("button", { name: "连接", exact: true });
    const disconnect = page.getByRole("button", { name: "断开", exact: true });
    const openPicker = () => (hasTouch ? picker.tap() : picker.press("Space"));
    const choose = async (name) => {
      await openPicker();
      await activate(option(name));
      await expect(picker).toHaveText(name);
    };
    const clearPicker = async () => {
      await openPicker();
      if (hasTouch) await clear.tap();
      else {
        await page.keyboard.press("Home");
        await expect(clear).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(picker).toBeFocused();
      }
      await expect(list).toBeHidden();
      await expect(picker).toHaveText("选择规则");
      await expect(draft).toHaveCount(0);
      await expect(connect).toBeDisabled();
      await expect(node(alternateNodes[0])).toHaveCount(0);
      await expect(page.getByText("请选择规则以查看候选节点", { exact: true })).toBeVisible();
    };
    const addHops = async (nodes) => {
      for (const name of nodes) await activate(node(name));
      await expect(connect).toBeEnabled();
      return nodes.map((name) => ({ profile, node: name }));
    };

    await expect(picker).toHaveText("LAB");
    await openPicker();
    await expect(option("LAB")).toHaveAttribute("aria-selected", "true");
    await expect(option(alternateRule)).toContainText(/Select.*3 个节点/i);
    if (hasTouch) await option(alternateRule).tap();
    else {
      await page.keyboard.press("ArrowDown");
      await expect(option(alternateRule)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(picker).toBeFocused();
    }
    await expect(picker).toHaveText(alternateRule);
    await expect(picker).toHaveAccessibleDescription(alternateRule);
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await expect(picker).toBeInViewport({ ratio: 0.999 });
    await openPicker();
    await expect(option(alternateRule)).toHaveAttribute("aria-selected", "true");
    await expect(list).toBeInViewport({ ratio: 0.999 });
    if (hasTouch) await option(alternateRule).tap();
    else {
      await page.keyboard.press("Escape");
      await expect(picker).toBeFocused();
    }
    await expect(list).toBeHidden();
    const viewport = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
    }));
    expect(viewport.documentWidth).toBeLessThanOrEqual(viewport.viewportWidth);

    const alternateHops = await addHops(alternateNodes);
    await clearPicker();
    await openPicker();
    await expect(list.getByRole("option", { selected: true })).toHaveCount(0);
    await expect(clear).toHaveCount(0);
    await activate(option(alternateRule));
    await expect(picker).toHaveText(alternateRule);
    await expect(draft).toHaveCount(0);
    expect(await readState()).toEqual(before);
    expect(writes).toHaveLength(0);

    await addHops(alternateNodes);
    await activate(connect);
    await expect(disconnect).toBeEnabled();
    const active = await readState();
    expect(active).toMatchObject({ profile, group: alternateRule, hops: alternateHops });
    const readAlternate = async () =>
      (await lab.engine(`/proxies/${encodeURIComponent(alternateRule)}`)).now;
    const alternateExit = await readAlternate();
    expect(alternateExit).toContain(alternateNodes.at(-1));
    expect(writes).toHaveLength(1);

    await page.reload();
    await expect(picker).toHaveText(alternateRule);
    await expect(disconnect).toBeEnabled();
    await clearPicker();
    expect(await readState()).toEqual(active);
    expect(await readAlternate()).toBe(alternateExit);
    expect(writes).toHaveLength(1);

    await choose(alternateRule);
    await expect(disconnect).toBeEnabled();
    await expect(draft).toHaveCount(2);
    await clearPicker();
    await activate(page.locator(".chain-card").getByRole("button", { name: "关闭", exact: true }));
    await expect(page.getByRole("heading", { name: "代理组", exact: true })).toBeVisible();
    await activate(enterChain);
    await expect(picker).toHaveText(alternateRule);
    await expect(confirmation).toHaveCount(0);
    await expect(disconnect).toBeEnabled();
    expect(await readState()).toEqual(active);
    expect(await readAlternate()).toBe(alternateExit);
    expect(writes).toHaveLength(1);

    await choose("LAB");
    await expect(draft).toHaveCount(0);
    await expect(connect).toBeDisabled();
    expect(await readState()).toEqual(active);
    expect(await readAlternate()).toBe(alternateExit);
    expect(writes).toHaveLength(1);

    await addHops(names.slice(0, 2));
    await activate(page.getByRole("button", { name: "删除链式配置", exact: true }));
    await expect(draft).toHaveCount(0);
    await expect(connect).toBeDisabled();
    expect(await readState()).toEqual(active);
    expect(await readAlternate()).toBe(alternateExit);
    expect(writes).toHaveLength(1);

    const labHops = await addHops(names.slice(0, 2));
    await activate(connect);
    await expect(disconnect).toBeEnabled();
    await expect.poll(readState).toMatchObject({ profile, group: "LAB", hops: labHops });
    expect(await readAlternate()).toBe("DIRECT");
    expect((await lab.engine("/proxies/LAB")).now).toContain(names[1]);
    expect(writes).toHaveLength(2);

    await activate(disconnect);
    await expect.poll(readState).toMatchObject({ profile, group: "", hops: [] });
    expect((await lab.engine("/proxies/LAB")).now).toBe("DIRECT");
    await activate(page.getByRole("button", { name: "全局", exact: true }));
    await expect(
      page.locator(".content-pane").getByRole("heading", { name: "全局", exact: true }),
    ).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(page.locator(".content-pane").getByText(/^GLOBAL/)).toBeVisible();
    await addHops(names.slice(0, 2));
    await activate(connect);
    await expect.poll(readState).toMatchObject({ profile, group: "GLOBAL", hops: labHops });
    expect((await lab.engine("/proxies/GLOBAL")).now).toContain(names[1]);
    const writeGroups = writes.map((write) => write.group);
    expect(writeGroups).toEqual([alternateRule, "LAB", "", "GLOBAL"]);
    await evidence(info, `chain-rule-picker-${skin}`, {
      viewport,
      input: hasTouch ? "touch" : "keyboard and pointer",
      rule: alternateRule,
      draftAndActiveClear: true,
      writeGroups,
    });
  });

  test(`chain workspace explains the chain without warning icons in ${skin}`, async ({
    page,
    lab,
    hasTouch,
    browserName,
  }) => {
    if (!hasTouch) await page.clock.install();
    const { readState } = await openChainProfile(page, lab, skin);
    const enable = page.getByRole("button", { name: "链式代理", exact: true });
    const confirmation = page.getByRole("dialog", { name: "链式代理" });
    const help = page.getByRole("button", { name: "链式代理说明", exact: true });
    await expect(help).toHaveCount(0);
    await enable.click();
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText(/网速|延迟/);
    await confirmation.getByRole("button", { name: "保持关闭" }).click();
    await expect(confirmation).toBeHidden();
    await expect(page.getByRole("heading", { name: "代理组", exact: true })).toBeVisible();
    await enable.click();
    await confirmation.getByRole("button", { name: "我明白，开启" }).click();
    await expect(confirmation).toBeHidden();
    await expect(page.getByRole("heading", { name: "代理链配置", exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: /链式代理会显著降低网速/ })).toHaveCount(0, {
      timeout: 2500,
    });
    const title = page.getByRole("heading", { name: "链式代理模式", exact: true });
    await expect(title).toBeVisible();
    await expect(help).toHaveCount(1);
    await expect(
      page.locator(".chain-card").getByRole("button", { name: "链式代理说明", exact: true }),
    ).toBeVisible();
    const explanation = page.getByRole("tooltip").filter({ hasText: /入口.*出口/ });
    await expect(explanation).toBeHidden();

    const candidates = page.getByLabel("链式代理候选节点");
    for (const node of names.slice(0, 2))
      await candidates.getByRole("button", { name: new RegExp(`^${node}`) }).click();
    const draft = page.locator(".chain-items > li");
    await expect(draft).toHaveCount(2);
    const beforeHelp = await readState();
    if (hasTouch) await page.setViewportSize({ width: 320, height: 680 });
    await help.scrollIntoViewIfNeeded();

    if (hasTouch) {
      await help.tap();
    } else {
      await help.hover();
    }
    await expect(explanation).toContainText(/延迟|网速/);
    await expect(explanation).toBeInViewport({ ratio: 1 });
    expectModeButtons(await measureModeButtons(page), page.viewportSize().width);
    if (hasTouch) {
      await title.tap();
    } else {
      await explanation.hover();
      await page.clock.fastForward(500);
      await expect(explanation).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await expect(explanation).toBeHidden();

    await title.hover();
    await help.hover();
    await expect(explanation).toBeVisible();
    await title.hover();
    await expect(explanation).toBeHidden();
    if (hasTouch) {
      await help.tap();
      await expect(explanation).toBeVisible();
      await title.tap();
      await expect(explanation).toBeHidden();
    } else {
      const tab = controlTabKeys(browserName);
      await help.focus();
      await page.keyboard.press(tab.next);
      await expect(explanation).toBeHidden();
      await page.keyboard.press(tab.previous);
      await expect(help).toBeFocused();
      await expect(explanation).toBeVisible();
      await expect(help).toHaveAccessibleDescription(/入口.*出口/);
      await page.keyboard.press("Escape");
      await expect(help).toBeFocused();
      await expect(explanation).toBeHidden();
      await help.click();
      await expect(explanation).toBeVisible();
      await title.click();
      await expect(explanation).toBeHidden();
    }
    await expect(draft).toHaveCount(2);
    expect(await readState()).toMatchObject({ version: beforeHelp.version, hops: [] });

    await page.route("**/api/backends/primary/state", (route) =>
      route.request().method() === "PUT"
        ? route.continue({
            postData: { ...route.request().postDataJSON(), expectedVersion: "stale-version" },
          })
        : route.continue(),
    );
    const [rejection] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === `${lab.origin}/api/backends/primary/state` &&
          response.request().method() === "PUT",
      ),
      page.getByRole("button", { name: "连接", exact: true }).click(),
    ]);
    expect(rejection.status()).toBe(409);
    const failure = page.getByRole("alert").filter({ hasText: "实例版本已改变" });
    await expect(failure).toBeVisible();
    await expect(explanation).toBeHidden();
    await expect(draft).toHaveCount(2);
    expect(await readState()).toMatchObject({ version: beforeHelp.version, hops: [] });
  });

  test(`chain workspace fits and stays operable in ${skin}`, async ({
    page,
    lab,
    isMobile,
  }, info) => {
    const { profile, readState } = await openChainProfile(page, lab, skin);
    await page.getByRole("button", { name: "链式代理", exact: true }).click();
    await page.getByRole("button", { name: "我明白，开启" }).click();
    await expect(page.getByRole("heading", { name: "代理链配置" })).toBeVisible();
    const layout = page.locator(".chain-layout");
    const list = layout.locator(".chain-items");
    const candidates = page.getByLabel("链式代理候选节点");
    const bringChainIntoView = () =>
      layout.locator(".chain-card").evaluate((panel) => panel.scrollIntoView({ block: "start" }));
    const connect = page.getByRole("button", { name: "连接", exact: true });
    const clear = page.getByRole("button", { name: "删除链式配置" });
    const captures = {};
    let keyboardReordered = false;
    const capture = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      const geometry = await measure(layout, names[1]);
      captures[name] = geometry;
      return geometry;
    };
    const select = (node) =>
      candidates.getByRole("button", { name: new RegExp(`^${node}`), exact: false }).click();

    await expect(connect).toBeDisabled();
    await expect(list.locator("li")).toHaveCount(0);
    const empty = await capture("empty");
    (isMobile ? expectStacked : expectDesktop)(empty);

    await select(names[0]);
    await expect(connect).toBeDisabled();
    await select(names[1]);
    await expect(list.locator("li")).toHaveCount(2);
    await expect(connect).toBeEnabled();
    if (isMobile) await bringChainIntoView();
    const two = await capture("two");
    expect(two.label.tooltip).toContain(names[1]);
    expect(two.remove.right).toBeLessThan(two.chain.right);
    (isMobile ? expectStacked : expectDesktop)(two);
    expect(two.label.right).toBeLessThanOrEqual(two.remove.left);
    if (!isMobile) {
      const handles = list.getByRole("button", { name: /^拖动 / });
      await handles.first().focus();
      await page.keyboard.press("Space");
      await expect(handles.first()).toHaveAttribute("aria-pressed", "true");
      await page.evaluate(async () => {
        for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
      });
      await page.keyboard.press("ArrowDown");
      await expect(layout.getByRole("status")).toContainText(`${names[0]}移至第 2 跳`);
      await page.keyboard.press("Space");
      await expect(handles.first()).toHaveAccessibleName(`拖动 ${names[1]}`);
      keyboardReordered = true;
    }

    if (isMobile) {
      const initial = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 680 });
      await bringChainIntoView();
      await expect(page.locator(".panel-notice")).toBeHidden();
      const compact = await capture("320-two");
      const modes = page.getByRole("group", { name: "代理模式" });
      await modes.locator("..").scrollIntoViewIfNeeded();
      await expect(modes.getByRole("button", { name: "规则", exact: true })).toBeInViewport({
        ratio: 1,
      });
      compact.modeButtons = await measureModeButtons(page);
      expectStacked(compact);
      expect(compact.remove.right).toBeLessThan(compact.chain.right);
      expect(compact.label.width).toBeGreaterThan(0);
      expectModeButtons(compact.modeButtons, compact.viewportWidth);
      await page.setViewportSize(initial);
    } else {
      await page.setViewportSize({ width: 1720, height: 900 });
      const wide = await capture("wide-two");
      expectDesktop(wide);
      expect(wide.chain.width).toBeGreaterThan(two.chain.width);
      expect(wide.label.width).toBeGreaterThan(two.label.width);
      await page.setViewportSize({ width: 1120, height: 720 });
      const railOpen = await capture("rail-open");
      await page.getByRole("button", { name: "收起导航栏", exact: true }).click();
      await expect(page.getByRole("button", { name: "展开导航栏", exact: true })).toBeVisible();
      await expect
        .poll(async () => (await capture("rail-collapsed")).workspace.width)
        .toBeGreaterThan(railOpen.workspace.width);
      const railClosed = captures["rail-collapsed"];
      expect(railOpen.documentWidth).toBeLessThanOrEqual(railOpen.viewportWidth + 1);
      expect(railClosed.documentWidth).toBeLessThanOrEqual(railClosed.viewportWidth + 1);
      await page.getByRole("button", { name: "展开导航栏", exact: true }).click();
      await expect(page.getByRole("button", { name: "收起导航栏", exact: true })).toBeVisible();
      await page.setViewportSize({ width: 900, height: 900 });
      const narrow = await capture("narrow-two");
      expectStacked(narrow);
      await page.setViewportSize({ width: 1440, height: 650 });
    }

    for (const name of names.slice(2)) await select(name);
    await expect(list.locator("li")).toHaveCount(8);
    if (isMobile) await bringChainIntoView();
    const long = await capture("eight");
    if (!isMobile) {
      expectDesktop(long);
      expect(long.scroll).not.toBeNull();
      expect(long.scroll.scrollHeight).toBeGreaterThan(long.scroll.clientHeight);
      const lastHandle = page.getByRole("button", { name: `拖动 ${names.at(-1)}`, exact: true });
      await lastHandle.scrollIntoViewIfNeeded();
      await expect(lastHandle).toBeInViewport();
      await expect(connect).toBeInViewport();
      await expect(clear).toBeInViewport();
      const scrolled = await capture("eight-scrolled");
      expect(scrolled.scroll.scrollTop).toBeGreaterThan(long.scroll.scrollTop);
      expect(scrolled.heading).toEqual(long.heading);
    }

    expect((await readState()).hops).toEqual([]);
    await connect.click();
    await expect(page.getByRole("button", { name: "断开", exact: true })).toBeEnabled();
    const order = keyboardReordered ? [names[1], names[0], ...names.slice(2)] : names;
    const hops = order.map((node) => ({ profile, node }));
    await expect.poll(readState).toMatchObject({ profile, group: "LAB", hops });
    const exit = (await lab.engine("/proxies/LAB")).now;
    expect(exit).toContain(names.at(-1));
    await clear.click();
    await expect(list.locator("li")).toHaveCount(0);
    await expect(connect).toBeDisabled();
    await expect.poll(readState).toMatchObject({ profile, group: "", hops: [] });
    const restored = (await lab.engine("/proxies/LAB")).now;
    expect(restored).toBe("DIRECT");
    await evidence(info, `chain-workspace-${skin}`, {
      captures,
      keyboardReordered,
      appliedHops: hops.length,
      exit,
      restored,
    });
  });
}
