import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { answer, setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { swipeTouch } from "./touch.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const head = (root, name) => root.locator(`[data-proxy-header="${name}"]`);
async function shot(page, info, name) {
  const directory = process.env.HOPRISM_EVIDENCE_DIR;
  if (directory) {
    await mkdir(directory, { recursive: true });
    await page.screenshot({
      path: join(directory, `${info.project.name}-${name}.png`),
      animations: "disabled",
      scale: "css",
    });
  }
}

test.describe("saved group presentation with a managed controller", () => {
  test.use({ realEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Requires an isolated mihomo");
  test("dual group columns and provider sections preserve real selection, scope and settings export", async ({
    page,
    lab,
  }, info) => {
    const keys = ["Alpha", "Beta", "Gamma", "Omega"],
      catalog = ["West", "East"];
    const response = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
      data: {
        name: "Layout check",
        url: "",
        interval: 0,
        override: "",
        content: JSON.stringify({
          proxies: [{ name: "Local direct", type: "direct" }],
          "proxy-providers": Object.fromEntries(
            catalog.map((name) => [
              name,
              {
                type: "inline",
                payload: [{ name: `${name} node`, type: "direct" }],
              },
            ]),
          ),
          "proxy-groups": keys.map((name) => ({
            name,
            type: "select",
            proxies: ["DIRECT", "Local direct"],
            use: catalog,
          })),
          rules: ["MATCH,Alpha"],
        }),
      },
    });
    expect(response.status()).toBe(201);
    const imported = await response.json();
    await openPage(page, lab, "/profile");
    await button(page, "Layout check").click();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`${lab.origin}/api/backends/primary/state`)).json())
            .profile,
      )
      .toBe(imported.id);
    await openPage(page, lab, "/proxies");
    const scroller = page.locator(".proxy-list-scroll"),
      mobile = info.project.name === "mobile";
    await expect(scroller).toHaveAttribute("data-layout", "single");
    await setExpanded(button(page, "显示选项"));
    for (const label of ["双列显示代理组", "节点按代理集合分组"]) {
      const toggle = page.getByRole("checkbox", { name: label, exact: true });
      await toggle.click();
      await expect(toggle).toBeChecked();
    }
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`${lab.origin}/api/settings`)).json())
            .groupProxiesByProvider,
      )
      .toBe(true);
    await button(page, "显示选项").click();
    await page.reload();
    await expect(scroller).toHaveAttribute("data-layout", mobile ? "cards" : "dual");
    const group = async (name) => lab.engine(`/proxies/${name}`);
    for (const name of keys) expect((await group(name)).now).toBe("DIRECT");
    const first = mobile ? page.locator('[data-card-group="Alpha"]') : head(page, "Alpha"),
      second = mobile ? page.locator('[data-card-group="Beta"]') : head(page, "Beta");
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    const left = await first.boundingBox(),
      right = await second.boundingBox();
    expect(right.x).toBeGreaterThan(left.x + left.width - 2);
    expect(Math.abs(left.y - right.y)).toBeLessThan(2);
    if (mobile) {
      await shot(page, info, "dual-groups");
      await button(page, "打开代理组 Alpha").tap();
    } else {
      await button(first, "Alpha").click();
    }
    const panel = mobile ? page.getByRole("dialog", { name: "Alpha", exact: true }) : page;
    await expect(panel.locator(".proxy-source-heading")).toHaveText(catalog);
    expect(
      await panel
        .locator('[data-group="Alpha"]:not([data-source]) [data-member]')
        .evaluateAll((elements) => elements.map((element) => element.dataset.member)),
    ).toEqual(["DIRECT", "Local direct"]);
    const firstHeading = panel.getByRole("heading", { name: "West", exact: true });
    const west = panel.locator('[data-group="Alpha"][data-source="West"] [data-member]');
    await expect(firstHeading).toBeVisible();
    await expect(west).toBeVisible();
    await west.scrollIntoViewIfNeeded();
    const [heading, member] = await Promise.all([firstHeading.boundingBox(), west.boundingBox()]);
    expect(member.y).toBeGreaterThanOrEqual(heading.y + heading.height);
    await panel
      .locator('[data-group="Alpha"][data-source="East"] [data-member="East node"]')
      .click();
    await expect.poll(async () => (await group("Alpha")).now).toBe("East node");
    expect((await group("Beta")).now).toBe("DIRECT");
    await expect(panel.locator('[data-member="East node"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const header = head(panel, "Alpha");
    await button(header, "过滤节点").click();
    const filter = header.getByLabel("组内过滤节点");
    await filter.fill("West node");
    await expect(panel.locator('[data-group="Alpha"] [data-member]')).toHaveCount(1);
    await expect(firstHeading).toBeVisible();
    await expect(west).toBeVisible();
    await filter.fill("no matching test member");
    const empty = panel.getByText("暂无代理", { exact: true });
    await expect(empty).toBeVisible();
    await expect(firstHeading).toBeHidden();
    await filter.fill("");
    await expect(panel.locator('[data-group="Alpha"] [data-member]')).toHaveCount(4);
    await button(header, "过滤节点").click();
    await expect(panel.locator(".proxy-source-heading")).toHaveText(catalog);
    await shot(page, info, mobile ? "card-provider-detail" : "dual-groups");
    if (mobile) {
      await expect(panel.getByRole("heading", { name: "Alpha", exact: true })).toHaveCount(1);
      const session = await page.context().newCDPSession(page);
      try {
        await firstHeading.tap({ trial: true });
        await swipeTouch(session, firstHeading, 0, 136);
        await expect(panel).toHaveCount(0);
        await expect(button(page, "打开代理组 Alpha")).toBeFocused();
      } finally {
        await session.detach();
      }
    }
    await page.goto(`${lab.origin}/settings?tab=preferences`);
    const downloading = page.waitForEvent("download");
    await button(page, "导出设置").click();
    const raw = await readFile(await (await downloading).path());
    const saved = JSON.parse(raw);
    expect(saved).toMatchObject({
      twoColumnProxyGroup: true,
      groupProxiesByProvider: true,
    });
    const replacement = {
      ...saved,
      twoColumnProxyGroup: false,
      groupProxiesByProvider: false,
      proxyGroupIconSize: 28,
      proxyGroupIconMargin: 6,
      proxyGroupIcons: {
        primary: { Alpha: `${lab.origin}/mark.svg` },
      },
    };
    const choose = page.waitForEvent("filechooser");
    await button(page, "导入设置").click();
    await (await choose).setFiles({
      name: "display.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(replacement)),
    });
    await answer(page, true);
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`${lab.origin}/api/settings`)).json()).twoColumnProxyGroup,
      )
      .toBe(false);
    await openPage(page, lab, "/proxies");
    await expect(scroller).toHaveAttribute("data-layout", "single");
    await expect(head(page, "Alpha").locator("img")).toHaveCSS(
      "width",
      `${replacement.proxyGroupIconSize}px`,
    );
    expect((await group("Alpha")).now).toBe("East node");
    await evidence(info, "group-layout", {
      defaultSingle: true,
      columns: 2,
      realProviderSectionOrder: catalog,
      onlyTargetChanged: true,
      persistedAfterReload: true,
      settingsRoundTrip: true,
      cardDetail: mobile,
    });
  });
});

test("virtual group layouts navigate 96 groups and locate the last of 2400 members", async ({
  page,
  lab,
}, info) => {
  const nodes = lab.replay.proxies;
  delete nodes.LAB;
  const names = Array.from(
    { length: 2400 },
    (_, index) => `Member ${String(index).padStart(4, "0")}`,
  );
  for (const name of names) nodes[name] = { name, type: "Direct", history: [] };
  const groups = Array.from(
    { length: 96 },
    (_, index) => `Group ${String(index).padStart(3, "0")}`,
  );
  for (const name of groups)
    nodes[name] = { name, type: "Selector", now: names.at(-1), all: names };
  expect(
    (
      await page.request.patch(`${lab.origin}/api/settings`, {
        data: { twoColumnProxyGroup: true },
      })
    ).ok(),
  ).toBe(true);
  await openPage(page, lab, "/proxies");
  const mobile = info.project.name === "mobile",
    target = groups.at(-1),
    scroller = page.locator(".proxy-list-scroll");
  await expect(scroller).toHaveAttribute("data-layout", mobile ? "cards" : "dual");
  async function jump(name) {
    if (mobile) return button(page, `定位代理组 ${name}`).click();
    await button(page, "按首字母 G 定位").click();
    await page.getByRole("menuitem", { name: `定位代理组 ${name}`, exact: true }).click();
  }
  await jump(target);
  const summary = mobile
    ? button(page, `打开代理组 ${target}`)
    : button(head(page, target), target);
  await expect(summary).toBeInViewport();
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(1000);
  await summary.click();
  const root = mobile ? page.getByRole("dialog", { name: target }) : page;
  const viewport = mobile ? root.locator(".proxy-card-detail") : scroller;
  const finishDeferredScroll = await viewport.evaluateHandle((element) => {
    let destination;
    element.scrollTo = (...args) => {
      destination = args;
    };
    return async () => {
      for (let frame = 0; frame < 24; frame++) await new Promise(requestAnimationFrame);
      delete element.scrollTo;
      if (!destination) throw Error("Locate did not request a scroll");
      element.scrollTo(...destination);
    };
  });
  await button(head(root, target), "当前节点").click();
  await finishDeferredScroll.evaluate((finish) => finish());
  await finishDeferredScroll.dispose();
  await expect(root.locator('[data-member="Member 2399"]')).toBeFocused();
  const mounted = await root.locator("[data-member]").count();
  expect(mounted).toBeLessThan(150);
  if (mobile) {
    await button(root, "关闭").click();
    await expect(summary).toBeFocused();
  }
  await page.reload();
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(1000);
  await jump(groups[0]);
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeLessThan(12);
  expect(
    [...lab.replay.requests.keys()].filter((name) => name.startsWith("PUT /proxies/")),
  ).toEqual([]);
  await evidence(info, "group-layout-virtual", {
    groups: groups.length,
    members: names.length,
    mountedWhenLocating: mounted,
    onePageScroller: true,
    restoredScroll: true,
    selectionWrites: 0,
  });
});
