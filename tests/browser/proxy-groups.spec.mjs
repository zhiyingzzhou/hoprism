import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { settledScrollTop } from "./controls.mjs";
import { evidence, expect, fillFirstControllerUrl, openPage, test } from "./fixture.mjs";

const header = (page, name) => page.locator(`[data-proxy-header="${name}"]`);
const members = (page, name) => page.locator(`[data-group="${name}"] [data-member]`);
const member = (page, name, node) =>
  members(page, name).and(page.locator(`[data-member="${node}"]`));
const current = (lab, name) => lab.engine(`/proxies/${encodeURIComponent(name)}`);
const orderOf = (page) =>
  page
    .locator("[data-proxy-header]")
    .evaluateAll((items) => items.map((item) => item.dataset.proxyHeader));
const bootOrder = ["节点选择", "自动选择", "故障转移", "负载均衡", "视频服务"];
const backendPath = "/api/backends/primary";
const localNodes = ["Fixture A", "Fixture B"];
const localConfig = (names, mode = "rule") => ({
  mode,
  proxies: localNodes.map((name) => ({ name, type: "direct" })),
  "proxy-groups": names.map((name) => ({ name, type: "select", proxies: localNodes })),
  rules: [`MATCH,${names[0]}`],
});

async function publishGroups(page, lab, names) {
  const created = await page.request.post(`${lab.origin + backendPath}/profiles`, {
    headers: lab.sourceHeaders,
    data: {
      name: "Group order fixture",
      content: JSON.stringify(localConfig(names)),
      interval: 0,
      url: "",
      override: "",
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id } = await created.json();
  const published = await lab.publish({ profile: id, group: "", hops: [] });
  expect(published.status(), await published.text()).toBe(200);
}

async function expectMissingExport(page, lab, backend, headers, reason) {
  const response = await page.request.get(`${lab.origin + backend}/export/config.yaml`, {
    headers,
  });
  expect(response.status()).toBe(409);
  expect((await response.json()).detail).toMatch(reason);
}

test.describe("real group controls", () => {
  test.use({ realEngine: true, groupEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Requires an isolated Mihomo executable");
  test("runtime group order, six tools, mode switching, fixed/automatic selection and no write to load-balance", async ({
    page,
    lab,
  }, info) => {
    const faults = [];
    page.on("pageerror", (error) => faults.push(error.message));
    const state = await (await page.request.get(`${lab.origin + backendPath}/state`)).json();
    expect(state).toMatchObject({ hasBaseline: true, syncStatus: "never-applied" });
    await openPage(page, lab, "/proxies");
    const order = bootOrder;
    await expect.poll(() => orderOf(page)).toEqual(order);
    expect(
      await (await page.request.get(`${lab.origin + backendPath}/proxy-group-order`)).json(),
    ).toEqual(order);
    await expect(page.locator("[data-member]")).toHaveCount(
      info.project.name === "desktop" ? 3 : 0,
    );
    await expect(
      header(page, order[0]).getByRole("button", { name: order[0], exact: true }),
    ).toHaveAttribute("aria-expanded", String(info.project.name === "desktop"));
    await expect(page.getByRole("button", { name: "代理集合", exact: true })).toHaveCount(0);
    const automatic = header(page, "自动选择");
    for (const name of [
      "当前节点",
      "延迟测试",
      "默认排序",
      "延迟测试链接",
      "隐藏节点细节",
      "过滤节点",
    ])
      await expect(automatic.getByRole("button", { name, exact: true })).toBeVisible();
    const groupToggle = automatic.getByRole("button", { name: "自动选择", exact: true });
    const blank = await automatic.evaluate((head) => {
      const row = head.getBoundingClientRect();
      const title = head.querySelector(".proxy-group-label").getBoundingClientRect();
      const tools = head.querySelector(".proxy-header-tools button").getBoundingClientRect();
      const arrow = head.lastElementChild.getBoundingClientRect();
      const end = tools.top >= title.bottom ? arrow.left : tools.left;
      return { x: (title.right + end) / 2 - row.left, y: title.top + title.height / 2 - row.top };
    });
    for (const open of [true, false]) {
      if (info.project.name === "mobile") await automatic.tap({ position: blank });
      else await automatic.click({ position: blank });
      await expect(groupToggle).toHaveAttribute("aria-expanded", String(open));
    }
    await groupToggle.click();
    const choice = members(page, "自动选择").nth(1),
      name = await choice.getAttribute("data-member");
    await choice.click();
    await expect.poll(async () => (await current(lab, "自动选择")).fixed).toBe(name);
    await expect(automatic).toContainText(name);
    await expect(page.locator('[data-group="自动选择"] .proxy-fixed')).toHaveCount(1);
    const requestsBefore = lab.providerLab.testEndpoint.requests;
    await automatic.getByRole("button", { name: "延迟测试", exact: true }).click();
    await expect.poll(() => lab.providerLab.testEndpoint.requests).toBeGreaterThan(requestsBefore);
    await expect(page.getByText("延迟测试完成", { exact: true })).toBeVisible();
    expect((await current(lab, "自动选择")).fixed).toBe(name);
    await choice.click();
    await expect.poll(async () => (await current(lab, "自动选择")).fixed || "").toBe("");
    await expect(page.locator('[data-group="自动选择"] .proxy-fixed')).toHaveCount(0);
    await automatic.getByRole("button", { name: "延迟测试链接" }).click();
    const url = automatic.getByLabel("代理组独立测速 URL");
    await url.fill("not a URL");
    const before = lab.providerLab.testEndpoint.requests;
    await automatic.getByRole("button", { name: "延迟测试", exact: true }).click();
    await expect(url).toBeVisible();
    await expect(automatic.getByRole("alert")).toBeVisible();
    expect(lab.providerLab.testEndpoint.requests).toBe(before);
    await url.fill("");
    await url.press("Enter");
    await automatic.getByRole("button", { name: "延迟测试", exact: true }).click();
    await expect.poll(() => lab.providerLab.testEndpoint.requests).toBeGreaterThan(before);
    await automatic.getByRole("button", { name: "延迟测试链接" }).click();
    const balance = header(page, "负载均衡");
    await balance.getByRole("button", { name: "负载均衡", exact: true }).click();
    await expect(members(page, "负载均衡").first()).toBeDisabled();
    await balance.getByRole("button", { name: "负载均衡", exact: true }).click();
    await page.getByRole("button", { name: "全局", exact: true }).click();
    await expect.poll(() => orderOf(page)).toEqual(["GLOBAL", ...order]);
    await page.getByRole("button", { name: "直连", exact: true }).click();
    await expect(page.getByText("直连模式", { exact: true })).toBeVisible();
    await expect(page.locator("[data-proxy-header]")).toHaveCount(0);
    expect((await lab.engine("/configs")).mode).toBe("direct");
    await page.getByRole("button", { name: "规则", exact: true }).click();
    await expect.poll(() => orderOf(page)).toEqual(order);
    await expect(members(page, "自动选择")).toHaveCount(3);
    if (process.env.HOPRISM_EVIDENCE_DIR) {
      await expect(page.getByText("延迟测试完成", { exact: true })).toHaveCount(0);
      await mkdir(process.env.HOPRISM_EVIDENCE_DIR, { recursive: true });
      await page.screenshot({
        path: join(process.env.HOPRISM_EVIDENCE_DIR, `${info.project.name}-proxy-groups.png`),
        scale: "css",
      });
    }
    expect(faults).toEqual([]);
    await evidence(info, "proxy-group-modes", {
      core: (await lab.engine("/version")).version,
      configOrder: order,
      tools: 6,
      modes: ["rule", "global", "direct", "rule"],
      pinAndUnpin: true,
      groupDelayPreservedPin: true,
      invalidURLBlocked: true,
      loadBalanceReadOnly: true,
    });
  });

  test.describe("bound without a boot document", () => {
    test.use({ freshWorkspace: true });
    test("uses the real group order in Global mode and protects native YAML", async ({
      page,
      lab,
    }) => {
      await lab.reloadEngine({ mode: "global" });
      await openPage(page, lab, "/");
      await fillFirstControllerUrl(page, lab.setup.url);
      await page.getByLabel("控制密钥").fill(lab.setup.secret);
      await page.getByRole("button", { name: "连接并进入面板" }).click();
      await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
      const [source] = await (await page.request.get(`${lab.origin}/api/backends`)).json();
      const backend = `/api/backends/${source.id}`;
      const headers = { "X-Hoprism-Source": source.sourceVersion };
      const state = await (await page.request.get(`${lab.origin + backend}/state`)).json();
      expect(state).toMatchObject({ hasBaseline: false, syncStatus: "never-applied" });
      const order = await page.request.get(`${lab.origin + backend}/proxy-group-order`, {
        headers,
      });
      expect(order.status()).toBe(200);
      expect(await order.json()).toEqual(bootOrder);
      await openPage(page, lab, "/proxies");
      await expect.poll(() => orderOf(page)).toEqual(["GLOBAL", ...bootOrder]);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expectMissingExport(page, lab, backend, headers, /还没有这台 Mihomo 的配置原文/);
    });
  });

  test("keeps live groups usable through a mode change, selection, and an external reload", async ({
    page,
    lab,
  }) => {
    const order = ["Zulu published", "Alpha published"];
    await publishGroups(page, lab, order);
    await openPage(page, lab, "/proxies");
    await expect.poll(() => orderOf(page)).toEqual(order);
    await page.getByRole("button", { name: "全局", exact: true }).click();
    await expect.poll(() => orderOf(page)).toEqual(["GLOBAL", ...order]);
    const toggle = header(page, "GLOBAL").getByRole("button", { name: "GLOBAL", exact: true });
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    await member(page, "GLOBAL", "Fixture B").click();
    await expect.poll(async () => (await current(lab, "GLOBAL")).now).toBe("Fixture B");
    await expect(page.getByRole("alert")).toHaveCount(0);
    const exportURL = `${lab.origin + backendPath}/export/config.yaml`;
    const globalExport = await page.request.get(exportURL, { headers: lab.sourceHeaders });
    expect(globalExport.status()).toBe(200);
    const globalYAML = await globalExport.text();
    expect(globalYAML).toContain("mode: global");
    expect(globalYAML).toContain("default-selected: Fixture B");
    await page.getByRole("button", { name: "直连", exact: true }).click();
    await expect(page.getByText("直连模式", { exact: true })).toBeVisible();
    const directExport = await page.request.get(exportURL, { headers: lab.sourceHeaders });
    expect(directExport.status()).toBe(200);
    expect(await directExport.text()).toContain("mode: direct");
    await page.getByRole("button", { name: "规则", exact: true }).click();
    await expect.poll(() => orderOf(page)).toEqual(order);
    await expect(page.getByRole("alert")).toHaveCount(0);
    const ruleExport = await page.request.get(exportURL, { headers: lab.sourceHeaders });
    expect(ruleExport.status()).toBe(200);
    expect(await ruleExport.text()).toContain("mode: rule");

    const reloadedOrder = [order[1], "Outside Hoprism", order[0]];
    await lab.reloadEngine(localConfig(reloadedOrder, "global"));
    await expect
      .poll(async () => (await lab.engine("/rules")).rules[0].proxy)
      .toBe(reloadedOrder[0]);
    const state = await (await page.request.get(`${lab.origin + backendPath}/state`)).json();
    expect(state.syncStatus).toBe("drifted");
    await expectMissingExport(page, lab, backendPath, lab.sourceHeaders, /运行配置已变更/);
    const reloaded = await page.request.get(`${lab.origin + backendPath}/proxy-group-order`, {
      headers: lab.sourceHeaders,
    });
    expect(reloaded.status()).toBe(200);
    expect(await reloaded.json()).toEqual(reloadedOrder);
    await page.reload();
    await expect.poll(() => orderOf(page)).toEqual(["GLOBAL", ...reloadedOrder]);
    await expect(page.getByRole("alert")).toHaveCount(0);
    const external = header(page, "Outside Hoprism").getByRole("button", {
      name: "Outside Hoprism",
      exact: true,
    });
    await external.click();
    await member(page, "Outside Hoprism", "Fixture B").click();
    await expect.poll(async () => (await current(lab, "Outside Hoprism")).now).toBe("Fixture B");
  });

  test("shows live groups while sorting data is pending", async ({ page, lab }) => {
    const order = ["Zulu waiting", "Alpha waiting"];
    await publishGroups(page, lab, order);
    const runtimeGlobal = await current(lab, "GLOBAL");
    const fallback = runtimeGlobal.all.filter((name) => order.includes(name));
    const expected = [...fallback, ...order.filter((name) => !fallback.includes(name)).sort()];
    const release = Promise.withResolvers();
    await page.route(`${lab.origin + backendPath}/core`, async (route) => {
      if (route.request().postDataJSON()?.op === "providers") {
        await release.promise;
      }
      await route.continue();
    });
    await page.route(`${lab.origin + backendPath}/proxy-group-order`, async (route) => {
      await release.promise;
      await route.fulfill({ status: 503, json: { message: "隔离排序接口暂不可用" } });
    });
    try {
      const providers = page.waitForRequest(
        (request) =>
          request.url() === `${lab.origin + backendPath}/core` &&
          request.postDataJSON()?.op === "providers",
        { timeout: 12_000 },
      );
      await openPage(page, lab, "/proxies");
      await providers;
      await expect.poll(() => orderOf(page)).toEqual(expected);
    } finally {
      release.resolve();
    }
    await expect.poll(() => orderOf(page)).toEqual(order);
    await expect(page.getByText(/隔离排序接口暂不可用/)).toHaveCount(0);
  });

  test("shows an explicit controller error after the real core stops", async ({ page, lab }) => {
    await openPage(page, lab, "/proxies");
    await expect(header(page, bootOrder[0])).toBeVisible();
    await lab.stopEngine();
    await page.reload();
    const failure = page.getByRole("region", { name: "读取代理信息失败" });
    await expect(failure.getByRole("alert")).toBeVisible();
    await expect(page.locator("[data-proxy-header]")).toHaveCount(0);
    await failure.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "检查后端" }).click();
    await expect(page).toHaveURL(`${lab.origin}/settings?tab=backends`);
  });

  test("keeps provider errors local to the provider dialog and retries without closing it", async ({
    page,
    lab,
  }) => {
    let status = 404;
    await page.route(`${lab.origin + backendPath}/core`, async (route) => {
      if (route.request().postDataJSON()?.op !== "providers" || status === 200)
        return route.continue();
      await route.fulfill({
        status,
        json: {
          message: "代理集合读取失败",
          controller: { reason: status === 404 ? "not_found" : "upstream_http", status },
        },
      });
    });
    const trigger = page.getByRole("button", { name: "代理集合", exact: true });
    await openPage(page, lab, "/proxies");
    await expect(header(page, bootOrder[0])).toBeVisible();
    await expect(trigger).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    status = 503;
    await page.reload();
    await expect(trigger).toBeVisible();
    await expect(header(page, bootOrder[0])).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "代理集合" });
    await expect(dialog.getByRole("alert")).toHaveText("代理集合读取失败");
    status = 200;
    await dialog.getByRole("button", { name: "重新读取代理集合" }).click();
    await expect(dialog.getByText("暂无代理集合")).toBeVisible();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(trigger).toHaveCount(0);
  });
});

test("virtual group rows, navigator, sticky locate, independent filters, sort and restored scroll", async ({
  page,
  lab,
}, info) => {
  const nodes = lab.replay.proxies,
    names = Array.from({ length: 2010 }, (_, index) => `Example ${String(index).padStart(4, "0")}`);
  for (const name of names) nodes[name] = { name, type: "Direct", history: [] };
  nodes.LAB = { ...nodes.LAB, all: names, now: names.at(-1) };
  nodes.Zulu = {
    name: "Zulu",
    type: "Selector",
    all: ["DIRECT"],
    now: "DIRECT",
  };
  await openPage(page, lab, "/proxies");
  const head = header(page, "LAB"),
    list = page.locator(".proxy-list-scroll");
  await head.getByRole("button", { name: "当前节点" }).click();
  await expect(members(page, "LAB").last()).toBeFocused();
  expect(await members(page, "LAB").count()).toBeLessThan(140);
  await expect(head).toHaveAttribute("data-sticky", "true");
  const scroll = await settledScrollTop(list);
  expect(scroll).toBeGreaterThan(1000);
  await page.reload();
  await expect(head).toBeVisible();
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(scroll - 90);
  await page.keyboard.press("5");
  await expect(page).toHaveURL(/\/rules$/);
  await page.keyboard.press("2");
  await expect(head).toBeVisible();
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(scroll - 90);
  await page.getByLabel("定位代理组 LAB", { exact: true }).click();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeLessThan(5);
  await head.getByRole("button", { name: "默认排序" }).click();
  await head.getByRole("button", { name: "按延迟排序" }).click();
  await head.getByRole("button", { name: "按名称排序" }).click();
  await expect(head.getByRole("button", { name: "默认排序" })).toBeVisible();
  await head.getByRole("button", { name: "过滤节点" }).click();
  await head.getByLabel("组内过滤节点").fill("Example 2009");
  await expect(members(page, "LAB")).toHaveCount(1);
  const other = header(page, "Zulu");
  await other.getByRole("button", { name: "过滤节点" }).click();
  await expect(other.getByLabel("组内过滤节点")).toBeEmpty();
  await expect(members(page, "Zulu")).toHaveCount(1);
  await page.reload();
  await expect(head.getByLabel("组内过滤节点")).toHaveValue("Example 2009");
  await expect(other.getByLabel("组内过滤节点")).toBeEmpty();
  await head.getByRole("button", { name: "过滤节点" }).click();
  if (info.project.name === "desktop") {
    const source = head.locator(".proxy-header-name"),
      target = head.locator(".proxy-header-tools");
    const from = await source.boundingBox(),
      to = await target.boundingBox(),
      start = from.x + from.width / 2,
      top = from.y + from.height / 2;
    await page.mouse.move(start, top);
    await page.mouse.down();
    await page.mouse.move(start + 12, top, { steps: 3 });
    await expect(source).toHaveAttribute("data-dragging", "true");
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
      steps: 14,
    });
    await expect(target).toHaveAttribute("data-drop", "true");
    await page.mouse.up();
    await expect(head).toHaveAttribute("data-tools-side", "left");
    await page.reload();
    await expect(head).toHaveAttribute("data-tools-side", "left");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await evidence(info, "proxy-group-virtual", {
    members: names.length,
    initialMountedBelow: 140,
    locateFocusedLast: true,
    scrollRestored: true,
    independentFilters: true,
    sortCycle: 3,
    desktopDrag: info.project.name === "desktop",
  });
});

test("scrolled groups pass the sticky header between sections and keep visible members clickable", async ({
  page,
  lab,
}, info) => {
  const nodes = lab.replay.proxies;
  const names = Array.from({ length: 96 }, (_, index) => `Node ${index}`);
  for (const name of names) nodes[name] = { name, type: "Direct", history: [] };
  for (const name of ["LAB", "Zulu"])
    nodes[name] = { ...nodes.LAB, name, all: names, now: names[0] };
  await page.addInitScript(() =>
    localStorage.setItem(
      'hoprism.proxy.heads:["primary",""]',
      JSON.stringify({ LAB: { open: true }, Zulu: { open: true } }),
    ),
  );
  await openPage(page, lab, "/proxies");
  const list = page.locator(".proxy-list-scroll");
  const hitTargets = (name) =>
    list.evaluate((scroller, group) => {
      const heading = scroller.querySelector(`[data-proxy-header="${group}"]`);
      if (!heading) return {};
      const headBox = heading.getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      const member = [...scroller.querySelectorAll(`[data-group="${group}"] [data-member]`)].find(
        (element) => {
          const box = element.getBoundingClientRect();
          return box.top >= headBox.bottom && box.bottom <= viewport.bottom;
        },
      );
      const memberBox = member?.getBoundingClientRect();
      return {
        pinned: Math.abs(headBox.top - viewport.top) <= 8,
        headerPainted: heading.contains(
          document.elementFromPoint(headBox.left + 24, headBox.top + headBox.height / 2),
        ),
        memberPainted:
          !!memberBox &&
          member.contains(
            document.elementFromPoint(memberBox.left + 12, memberBox.top + memberBox.height / 2),
          ),
      };
    }, name);
  const pinnedAndPainted = { pinned: true, headerPainted: true, memberPainted: true };
  await expect(members(page, "LAB").first()).toBeVisible();
  await list.evaluate((element) => {
    element.scrollTop = 400;
  });
  await expect(header(page, "LAB")).toHaveAttribute("data-sticky", "true");
  await expect.poll(() => hitTargets("LAB")).toEqual(pinnedAndPainted);
  await page.getByLabel("定位代理组 Zulu", { exact: true }).click();
  await expect(header(page, "Zulu")).toBeInViewport();
  await expect
    .poll(
      () =>
        header(page, "Zulu").evaluate((element) => {
          const scroller = element.closest(".proxy-list-scroll");
          const section = element.closest(".proxy-sticky-heading").parentElement;
          return new Promise((resolve) => {
            let alignedFrames = 0;
            const checkAlignment = () => {
              const offset =
                section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
              if (Math.abs(offset) > 1) resolve(false);
              else if (++alignedFrames === 4) resolve(true);
              else requestAnimationFrame(checkAlignment);
            };
            requestAnimationFrame(checkAlignment);
          });
        }),
      { message: "Navigator keeps the Zulu section aligned across frames" },
    )
    .toBe(true);
  await header(page, "Zulu").evaluate((element) => {
    const scroller = element.closest(".proxy-list-scroll");
    const section = element.closest(".proxy-sticky-heading").parentElement;
    scroller.scrollTop +=
      section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 32;
  });
  const handoff = () =>
    list.evaluate((scroller) => {
      const first = scroller.querySelector('[data-proxy-header="LAB"]');
      const second = scroller.querySelector('[data-proxy-header="Zulu"]');
      if (!first || !second) return false;
      const end = first.getBoundingClientRect();
      const start = second.getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      return (
        end.top < viewport.top &&
        start.top > viewport.top &&
        end.bottom <= start.top + 1 &&
        first.contains(document.elementFromPoint(end.left + 24, end.bottom - 4)) &&
        second.contains(document.elementFromPoint(start.left + 24, start.top + 10))
      );
    });
  await expect.poll(handoff).toBe(true);
  await list.evaluate((element) => {
    element.scrollTop += 320;
  });
  await expect(header(page, "Zulu")).toHaveAttribute("data-sticky", "true");
  await expect.poll(() => hitTargets("Zulu")).toEqual(pinnedAndPainted);
  await list.evaluate((element) => {
    element.scrollTop -= 640;
  });
  await expect.poll(() => hitTargets("LAB")).toEqual(pinnedAndPainted);
  await evidence(info, "sticky-group-handoff", {
    groups: ["LAB", "Zulu"],
    membersPerGroup: names.length,
    forwardAndReverse: true,
  });
});
