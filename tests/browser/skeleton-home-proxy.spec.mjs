import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const status = (page, name) => page.getByRole("status", { name, exact: true });
const bounds = (locator) =>
  locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
function aligned(before, after, fields, slack = 2) {
  for (const field of fields)
    expect(
      Math.abs(before[field] - after[field]),
      `${field}: ${before[field]} → ${after[field]}`,
    ).toBeLessThanOrEqual(slack);
}
async function shot(page, info, name) {
  const directory = process.env.HOPRISM_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: join(directory, `${info.project.name}-${name}.png`),
    scale: "css",
    animations: "disabled",
  });
}

test("home cards and independently pending streams keep the real preference-aware slots", async ({
  page,
  lab,
}, info) => {
  const gate = Promise.withResolvers(),
    streams = new Map();
  expect(
    (
      await page.request.patch(`${lab.origin}/api/settings`, {
        data: {
          homeCards: { ip: false },
          hiddenTiles: ["UPLOADED"],
          tileOrder: ["MEMORY", "UPLOAD"],
        },
      })
    ).ok(),
  ).toBe(true);
  await page.route("**/api/backends/primary/core", async (route) => {
    if (route.request().postDataJSON().op === "proxies") await gate.promise;
    await route.continue();
  });
  await page.routeWebSocket(
    (url) => /\/stream\/(traffic|memory|connections)$/.test(url.pathname),
    (socket) => streams.set(new URL(socket.url()).pathname.split("/").pop(), socket),
  );
  await openPage(page, lab, "/");
  const nodes = status(page, "正在读取代理组和节点"),
    graph = status(page, "正在连接实时流量"),
    upload = page.locator('[data-traffic-metric="UPLOAD"]'),
    memory = page.locator('[data-traffic-metric="MEMORY"]');
  await expect(nodes.locator('.home-node-field .skeleton-block[data-shape="rect"]')).toHaveCount(2);
  await expect(graph).toBeVisible();
  await expect(upload.locator(".skeleton-block")).toBeVisible();
  await expect(page.locator("[data-traffic-metric]").first()).toHaveAttribute(
    "data-traffic-metric",
    "MEMORY",
  );
  await expect(page.locator('[data-traffic-metric="UPLOADED"]')).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "IP 信息", exact: true })).toHaveCount(0);
  await expect.poll(() => streams.size).toBe(3);
  streams.get("memory").send(JSON.stringify({ inuse: 4096 }));
  await expect(memory.locator(".skeleton-block")).toHaveCount(0);
  await expect(memory).toContainText("4.0");
  await expect(upload.locator(".skeleton-block")).toBeVisible();
  const nodeBox = await bounds(nodes.locator(".home-node-summary")),
    plotBox = await bounds(graph.locator(".home-traffic-plot")),
    tileBox = await bounds(upload);
  await shot(page, info, "home-data-pending");
  gate.resolve();
  streams.get("traffic").send(JSON.stringify({ up: 512, down: 256 }));
  streams
    .get("connections")
    .send(JSON.stringify({ connections: [], downloadTotal: 0, uploadTotal: 0 }));
  await expect(page.getByRole("combobox", { name: /^代理组/ })).toBeVisible();
  await expect(graph).toHaveCount(0);
  await expect(upload.locator(".skeleton-block")).toHaveCount(0);
  await expect(page.locator('[data-traffic-metric="CONNECTIONS"]')).toContainText("0");
  const readyNode = await bounds(page.locator(".home-node-summary")),
    readyPlot = await bounds(page.locator(".home-traffic-plot"));
  aligned(nodeBox, readyNode, ["x", "width", "height"]);
  aligned(plotBox, readyPlot, ["x", "width", "height"]);
  aligned(tileBox, await bounds(upload), ["x", "width", "height"]);
  await shot(page, info, "home-data-ready");
  await evidence(info, "home-skeleton-geometry", {
    viewport: page.viewportSize(),
    nodeBox,
    readyNode,
    plotBox,
    readyPlot,
    independentStreams: true,
  });
});

test("proxy waiting list follows saved dual/card mode and unlock uses its actual responsive grid", async ({
  page,
  lab,
}, info) => {
  const mobile = info.project.name === "mobile";
  await page.setViewportSize({ width: mobile ? 320 : 1280, height: mobile ? 820 : 900 });
  const coreGate = Promise.withResolvers(),
    unlockGate = Promise.withResolvers();
  lab.replay.proxies.Second = { ...lab.replay.proxies.LAB, name: "Second" };
  expect(
    (
      await page.request.patch(`${lab.origin}/api/settings`, {
        data: { twoColumnProxyGroup: true, proxy_layout_column: 2 },
      })
    ).ok(),
  ).toBe(true);
  await page.route("**/api/backends/primary/core", async (route) => {
    if (route.request().postDataJSON().op === "proxies") await coreGate.promise;
    await route.continue();
  });
  await openPage(page, lab, "/proxies");
  await expect(page.getByRole("button", { name: "显示选项", exact: true })).toBeVisible();
  const list = page.locator(".proxy-list-scroll"),
    loading = status(page, "正在读取代理组"),
    layout = mobile ? "cards" : "dual";
  const surface = mobile ? ".proxy-summary-card" : ".proxy-header";
  await expect(loading.locator(".proxy-list-scroll")).toHaveAttribute("data-layout", layout);
  const beforeGroup = await bounds(loading.locator(surface).first());
  await expect(loading.getByRole("button")).toHaveCount(0);
  await shot(page, info, "proxies-pending");
  coreGate.resolve();
  await expect(loading).toHaveCount(0);
  await expect(list).toHaveAttribute("data-layout", layout);
  const readyGroup = await bounds(list.locator(surface).first());
  aligned(beforeGroup, readyGroup, ["x", "y", "width", "height"]);
  await shot(page, info, "proxies-ready");
  const unlockRequest = page.waitForRequest("**/api/backends/primary/unlock");
  await page.route("**/api/backends/primary/unlock", async (route) => {
    await unlockGate.promise;
    await route.continue();
  });
  await openPage(page, lab, "/unlock");
  await unlockRequest;
  const waiting = status(page, "正在读取解锁测试项目"),
    services = page.locator(".unlock-grid [data-service]");
  await expect(waiting.locator(".unlock-card").first()).toBeVisible();
  const beforeCard = await bounds(waiting.locator(".unlock-card").first());
  await expect(waiting.locator(".skeleton-block").first()).toHaveCSS("animation-name", "none");
  await expect(waiting.getByRole("button")).toHaveCount(0);
  await shot(page, info, "unlock-pending");
  unlockGate.resolve();
  await expect(services.first()).toBeVisible();
  const readyCard = await bounds(services.first());
  aligned(beforeCard, readyCard, ["x", "y", "width", "height"]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  await shot(page, info, "unlock-ready");
  await evidence(info, "proxy-unlock-skeleton-geometry", {
    viewport: page.viewportSize(),
    layout,
    beforeGroup,
    readyGroup,
    beforeCard,
    readyCard,
  });
});

test("a connection-free refresh keeps painted proxy groups; a first read error never becomes an empty skeleton", async ({
  page,
  lab,
}) => {
  const read = Promise.withResolvers(),
    refresh = Promise.withResolvers();
  let phase = "ready";
  await page.clock.install();
  await page.route("**/api/backends/primary/core", async (route) => {
    if (route.request().postDataJSON().op === "proxies") {
      if (phase === "refresh") {
        read.resolve();
        await refresh.promise;
      }
      if (phase === "error")
        return route.fulfill({ status: 503, json: { message: "隔离测试：无法读取代理组" } });
    }
    return route.continue();
  });
  await openPage(page, lab, "/proxies");
  const group = page.locator('[data-proxy-header="LAB"]'),
    busy = status(page, "正在读取代理组");
  await expect(group).toBeVisible();
  phase = "refresh";
  await page.clock.fastForward(16_000);
  await read.promise;
  await expect(group).toBeVisible();
  await expect(busy).toHaveCount(0);
  refresh.resolve();
  await expect(group).toBeVisible();
  phase = "error";
  await page.reload();
  await expect(page.getByRole("heading", { name: "读取代理信息失败" })).toBeVisible();
  await expect(busy).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重新读取", exact: true })).toBeVisible();
});

for (const skin of ["flow", "classic"])
  test(`known groups keep expanded member geometry while mode is pending in ${skin}`, async ({
    page,
    lab,
  }, info) => {
    const gate = Promise.withResolvers();
    const members = ["DIRECT", "Replay A", "Replay B", "REJECT"];
    lab.replay.proxies.Second = {
      ...lab.replay.proxies.LAB,
      name: "Second",
      all: members,
      now: "DIRECT",
    };
    await page.addInitScript(() =>
      localStorage.setItem(
        'hoprism.proxy.heads:["primary",""]',
        JSON.stringify({ LAB: { open: false }, Second: { open: true } }),
      ),
    );
    expect((await page.request.patch(`${lab.origin}/api/settings`, { data: { skin } })).ok()).toBe(
      true,
    );
    await page.route("**/api/backends/primary/core", async (route) => {
      if (route.request().postDataJSON().op === "config") await gate.promise;
      await route.continue();
    });
    const measure = (element, waitForMembers) => {
      function read(list) {
        const head = list.querySelector(".proxy-header[data-open]").getBoundingClientRect();
        const rows = [...list.querySelectorAll(".proxy-member-row")];
        const first = rows[0].firstElementChild.getBoundingClientRect();
        const last = rows.at(-1);
        return {
          top: first.top - head.bottom,
          rowGap: rows[1].firstElementChild.getBoundingClientRect().top - first.bottom,
          bottom:
            last.getBoundingClientRect().bottom -
            last.lastElementChild.getBoundingClientRect().bottom,
          height: first.height,
          width: first.width,
        };
      }
      if (!waitForMembers) return read(element);
      return {
        geometry: new Promise((resolve) => {
          function frame() {
            const list = element
              .querySelector('[data-group="Second"] [data-member]')
              ?.closest(".proxy-list-scroll");
            if (list) resolve(read(list));
            else requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        }),
      };
    };
    await openPage(page, lab, "/proxies");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    await expect(page.getByRole("button", { name: "显示选项", exact: true })).toBeVisible();
    const loading = status(page, "正在读取代理组");
    await expect(loading.locator(".proxy-header")).toHaveCount(2);
    await expect(loading.locator(".proxy-header[data-open]")).toHaveCount(1);
    await expect(loading.locator(".proxy-member-row .skeleton-block")).toHaveCount(members.length);
    const before = await loading.evaluate(measure);
    const firstPaint = await page.locator("body").evaluateHandle(measure, true);
    gate.resolve();
    await expect(
      page.locator('[data-proxy-header="LAB"]').getByRole("button", { name: "LAB", exact: true }),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(
      page
        .locator('[data-proxy-header="Second"]')
        .getByRole("button", { name: "Second", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(loading).toHaveCount(0);
    await expect(page.locator('[data-group="Second"] [data-member]')).toHaveCount(members.length);
    const list = page.locator(".proxy-list-scroll");
    const first = await firstPaint.evaluate((snapshot) => snapshot.geometry);
    await firstPaint.dispose();
    const ready = await list.evaluate(measure);
    await evidence(info, `expanded-member-spacing-${skin}`, { before, first, ready });
    expect(before.rowGap).toBeGreaterThan(0);
    for (const stage of [first, ready])
      aligned(before, stage, ["top", "rowGap", "bottom", "width", "height"], 1);
  });

test("the topology toolbar and path keep their place across module and stream loading", async ({
  page,
  lab,
}, info) => {
  const chunk = Promise.withResolvers(),
    connection = Promise.withResolvers();
  await page.route(/\/assets\/RouteAtlas-[\w-]+\.js$/, async (route) => {
    await chunk.promise;
    await route.continue();
  });
  await page.routeWebSocket(
    (url) => /\/stream\/connections$/.test(url.pathname) && url.searchParams.get("summary") !== "1",
    (socket) => connection.resolve(socket),
  );
  try {
    await openPage(page, lab, "/");
    await page.getByRole("button", { name: "拓扑 / 地球", exact: true }).click();
    const module = status(page, "正在载入视图");
    await expect(module.locator(".atlas-toolbar")).toBeVisible();
    // Scroll positions can change when the browser anchors the tab. Compare within the panel.
    const measure = (root) =>
      root.locator(".atlas-content").evaluate((element) => {
        const first = element.getBoundingClientRect();
        return [".atlas-toolbar", ".atlas-path-picker", ".atlas-path", ".atlas-note"].map(
          (selector) => {
            const box = element.querySelector(selector).getBoundingClientRect();
            return { x: box.x - first.x, y: box.y - first.y, width: box.width, height: box.height };
          },
        );
      });
    const before = await measure(module);
    chunk.resolve();
    const atlas = page.getByRole("region", { name: "路由地图" });
    await expect(status(atlas, "正在读取路由快照…")).toBeVisible();
    const waiting = await measure(atlas);
    const stream = await connection.promise;
    stream.send(
      JSON.stringify({
        connections: [
          {
            id: "single-path",
            chains: ["DIRECT"],
            metadata: { host: "example.test", sourceIP: "192.0.2.1" },
          },
        ],
      }),
    );
    await expect(atlas.getByLabel("选择连接路径")).toBeVisible();
    const ready = await measure(atlas);
    for (const boxes of [before, waiting])
      for (let i = 0; i < ready.length; i++) {
        aligned(boxes[i], ready[i], ["x", "y", "width", "height"]);
      }
    await evidence(info, "atlas-topology-stages", { before, waiting, ready });
  } finally {
    chunk.resolve();
  }
});

test("the pending globe stage survives the first real empty snapshot without fake regions", async ({
  page,
  lab,
}, info) => {
  const connection = Promise.withResolvers();
  await page.routeWebSocket(
    (url) => /\/stream\/connections$/.test(url.pathname) && url.searchParams.get("summary") !== "1",
    (socket) => connection.resolve(socket),
  );
  await openPage(page, lab, "/");
  await page.getByRole("button", { name: "拓扑 / 地球", exact: true }).click();
  const atlas = page.getByRole("region", { name: "路由地图" });
  await atlas.getByRole("button", { name: "地球", exact: true }).click();
  const first = status(atlas, "正在读取路由快照…");
  const before = await bounds(first.locator(".globe-stage"));
  await expect(atlas.locator("[data-atlas-arc], [data-atlas-endpoint]")).toHaveCount(0);
  const stream = await connection.promise;
  stream.send(JSON.stringify({ connections: [], uploadTotal: 0, downloadTotal: 0 }));
  await expect(first).toHaveCount(0);
  await expect(atlas.locator("canvas")).toBeVisible();
  await expect(atlas.getByText("当前连接没有可映射的地区。")).toBeVisible();
  const ready = await bounds(atlas.locator(".globe-stage"));
  aligned(before, ready, ["x", "y", "width", "height"]);
  await evidence(info, "globe-stage-skeleton", { before, ready });
});

test("dae capability and resource loading use the runtime grid without claiming measurements", async ({
  page,
  lab,
}, info) => {
  const capabilities = Promise.withResolvers(),
    runtime = Promise.withResolvers();
  await page.route(/\/api\/(bootstrap|backends)$/, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const backends = (data.backends ?? data).map((backend) => ({ ...backend, kind: "dae" }));
    await route.fulfill({ response, json: Array.isArray(data) ? backends : { ...data, backends } });
  });
  await page.route("**/api/backends/primary/core", async (route) => {
    const { op } = route.request().postDataJSON();
    if (op === "capabilities") {
      await capabilities.promise;
      return route.fulfill({ json: { resources: { runtime: { available: true } } } });
    }
    if (op === "runtime") {
      await runtime.promise;
      return route.fulfill({
        json: {
          lifecycle: { state: "running" },
          traffic: { connections: { total: 0 } },
          datapath: { kind: "fixture" },
          generation: { active_id: "r1" },
        },
      });
    }
    return route.continue();
  });
  await openPage(page, lab, "/");
  const first = status(page, "正在读取后端能力…");
  await expect(first.locator(".form-grid .surface-inset")).toHaveCount(4);
  await expect(first.getByRole("button")).toHaveCount(0);
  capabilities.resolve();
  const loading = status(page, "正在读取资源…");
  const before = await bounds(loading.locator(".surface-inset").first());
  const heading = await bounds(page.locator('[data-slot="panel-heading"] h2').first());
  aligned(before, heading, ["x"]);
  await expect(loading.getByText("running")).toHaveCount(0);
  await shot(page, info, "dae-runtime-pending");
  runtime.resolve();
  await expect(page.getByRole("heading", { name: "running", exact: true })).toBeVisible();
  await expect(loading).toHaveCount(0);
  const ready = await bounds(page.locator(".form-grid .surface-inset").first());
  aligned(before, ready, ["x", "y", "width", "height"]);
  await shot(page, info, "dae-runtime-ready");
  await evidence(info, "dae-runtime-skeleton", { before, ready });
});

test("the delayed icon editor opens the same cancelable dialog and restores focus", async ({
  page,
  lab,
}, info) => {
  const requested = Promise.withResolvers(),
    gate = Promise.withResolvers();
  await page.route(/\/assets\/IconSettings-[\w-]+\.js$/, async (route) => {
    requested.resolve();
    await gate.promise;
    await route.continue();
  });
  const saved = { proxyGroupIcons: { primary: { LAB: `${lab.origin}/mark.svg` } } };
  expect((await page.request.patch(`${lab.origin}/api/settings`, { data: saved })).ok()).toBe(true);
  try {
    await openPage(page, lab, "/proxies");
    await page.getByRole("button", { name: "显示选项", exact: true }).click();
    const trigger = page.getByRole("button", { name: "自定义图标", exact: true });
    await trigger.click();
    await requested.promise;
    const dialog = page.getByRole("dialog", { name: "自定义图标", exact: true }),
      waiting = status(dialog, "正在加载图标设置");
    await expect(waiting).toBeVisible();
    await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press("Enter");
    await expect(waiting).toBeVisible();
    const shell = await dialog.elementHandle(),
      before = await bounds(dialog);
    await shot(page, info, "icon-dialog-pending");
    gate.resolve();
    await expect(dialog.getByRole("combobox", { name: "代理组名称" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "移除 LAB 的图标" })).toBeVisible();
    await expect(waiting).toHaveCount(0);
    expect(await shell.evaluate((element) => element.isConnected)).toBe(true);
    const ready = await bounds(dialog);
    aligned(before, ready, ["x", "y", "width", "height"]);
    await shot(page, info, "icon-dialog-ready");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await evidence(info, "icon-dialog-skeleton", { before, ready });
  } finally {
    gate.resolve();
  }
});

test("reopening the icon dialog before the first close settles restores the current opener", async ({
  page,
  lab,
}) => {
  await page.clock.install();
  await openPage(page, lab, "/proxies");
  await page.getByRole("button", { name: "显示选项", exact: true }).click();
  const trigger = page.getByRole("button", { name: "自定义图标", exact: true });
  const dialog = page.getByRole("dialog", { name: "自定义图标", exact: true });
  await trigger.click();
  await expect(dialog.getByRole("combobox", { name: "代理组名称" })).toBeVisible();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await trigger.press("Enter");
  await expect(dialog).toBeVisible();
  await page.clock.runFor(32);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.clock.runFor(32);
  await expect(trigger).toBeFocused();
});

test("the home IP info card loads automatically, keeps skeleton alignment, toggles masking/auto-refresh, and recovers from errors", async ({
  page,
  lab,
}, info) => {
  const gate = Promise.withResolvers();
  let ipInfoCalls = 0;
  let mode = "first";
  await page.route("**/api/backends/primary/ip-info", async (route) => {
    ipInfoCalls++;
    await gate.promise;
    if (mode === "error") {
      return route.fulfill({
        status: 502,
        contentType: "application/problem+json",
        json: { detail: "出口 IP 查询服务暂时不可用，请稍后重试" },
      });
    }
    const payload =
      mode === "refresh"
        ? {
            ip: "203.0.113.88",
            country_code: "JP",
            country: "Japan",
            region: "Tokyo",
            city: "Tokyo",
            organization: "Example JP ISP",
            asn: 2516,
            asn_organization: "Example JP ASN",
            longitude: 139.69,
            latitude: 35.69,
            timezone: "Asia/Tokyo",
          }
        : {
            ip: "198.51.100.42",
            country_code: "US",
            country: "United States",
            region: "California",
            city: "Los Angeles",
            organization: "DMIT",
            asn: 906,
            asn_organization: "DMIT Cloud Services",
            longitude: -118.27,
            latitude: 34.05,
            timezone: "America/Los_Angeles",
          };
    return route.fulfill({ json: payload });
  });
  try {
    await openPage(page, lab, "/");
    const card = page
      .locator('[data-slot="panel"]')
      .filter({ has: page.getByRole("heading", { name: "IP 信息", exact: true }) });
    const waiting = status(card, "正在查询出口 IP");
    await expect(waiting).toBeVisible();
    await expect.poll(() => ipInfoCalls).toBe(1);
    const before = await bounds(card);
    await shot(page, info, "home-ip-card-pending");

    gate.resolve();
    await expect(waiting).toHaveCount(0);
    await expect(card).toContainText("United States");
    await expect(card).toContainText("••••••••••");
    await expect(card).not.toContainText("198.51.100.42");
    await expect(card).toContainText("AS906");
    await expect(card).toContainText("DMIT");
    await expect(card).toContainText("DMIT Cloud Services");
    await expect(card).toContainText("Los Angeles, California");
    await expect(card).toContainText("America/Los_Angeles");
    await expect(card).toContainText("US, -118.27, 34.05");

    const ready = await bounds(card);
    aligned(before, ready, ["x", "width"]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await shot(page, info, "home-ip-card-ready");

    await card.getByRole("button", { name: "显示 IP 地址", exact: true }).click();
    await expect(card).toContainText("198.51.100.42");
    await expect(card.getByRole("button", { name: "复制 IP 地址", exact: true })).toBeVisible();
    await card.getByRole("button", { name: "隐藏 IP 地址", exact: true }).click();
    await expect(card).not.toContainText("198.51.100.42");
    await expect(card).toContainText("••••••••••");

    mode = "refresh";
    await card.getByRole("button", { name: "刷新 IP 信息", exact: true }).click();
    await expect.poll(() => ipInfoCalls).toBe(2);
    await expect(card).toContainText("Japan");
    await expect(card).toContainText("AS2516");
    await expect(card).toContainText("JP, 139.69, 35.69");

    const autoRefreshSwitch = card.getByRole("switch");
    await expect(autoRefreshSwitch).toBeChecked();
    await autoRefreshSwitch.click();
    await expect(autoRefreshSwitch).not.toBeChecked();
    await page.reload();
    await expect(card.getByRole("switch")).not.toBeChecked();

    mode = "error";
    await card.getByRole("button", { name: "刷新 IP 信息", exact: true }).click();
    await expect(card.getByRole("alert")).toContainText("出口 IP 查询服务暂时不可用");
    await expect(card).toContainText("Japan");

    mode = "first";
    await page.route("**/api/backends/primary/ip-info", async (route) => {
      ipInfoCalls++;
      return route.fulfill({
        status: 502,
        contentType: "application/problem+json",
        json: { detail: "出口 IP 查询服务暂时不可用，请稍后重试" },
      });
    });
    await page.reload();
    const retry = card.getByRole("button", { name: "重试", exact: true });
    await expect(retry).toBeVisible();

    await page.unroute("**/api/backends/primary/ip-info");
    await page.route("**/api/backends/primary/ip-info", async (route) => {
      ipInfoCalls++;
      return route.fulfill({
        json: {
          ip: "198.51.100.42",
          country_code: "US",
          country: "United States",
          asn: 906,
        },
      });
    });
    await retry.click();
    await expect(card).toContainText("United States");
    await expect(card).toContainText("AS906");
    await evidence(info, "home-ip-card", { before, ready, ipInfoCalls });
  } finally {
    gate.resolve();
  }
});

test("switching proxy node or mode automatically refreshes the home IP info card without duplicate requests", async ({
  page,
  lab,
}, info) => {
  const mobile = info.project.name === "mobile";
  let ipInfoCalls = 0;
  let currentNode = "Replay A";
  let currentMode = "rule";

  await page.route("**/api/backends/primary/core", async (route) => {
    const req = route.request().postDataJSON();
    if (req.op === "select" && req.name === "LAB" && req.body?.name) {
      currentNode = req.body.name;
    } else if (req.op === "patch" && req.body?.mode) {
      currentMode = req.body.mode;
    }
    await route.continue();
  });

  await page.route("**/api/backends/primary/ip-info", async (route) => {
    ipInfoCalls++;
    const payload =
      currentMode === "global"
        ? {
            ip: "198.51.100.200",
            country_code: "SG",
            country: "Singapore",
            region: "Singapore",
            city: "Singapore",
            organization: "Example SG ISP",
            asn: 13335,
            asn_organization: "Example SG ASN",
            longitude: 103.85,
            latitude: 1.29,
            timezone: "Asia/Singapore",
          }
        : currentNode === "Replay B"
          ? {
              ip: "203.0.113.88",
              country_code: "JP",
              country: "Japan",
              region: "Tokyo",
              city: "Tokyo",
              organization: "Example JP ISP",
              asn: 2516,
              asn_organization: "Example JP ASN",
              longitude: 139.69,
              latitude: 35.69,
              timezone: "Asia/Tokyo",
            }
          : {
              ip: "198.51.100.10",
              country_code: "HK",
              country: "Hong Kong",
              region: "Hong Kong",
              city: "Hong Kong",
              organization: "Akari Networks",
              asn: 38136,
              asn_organization: "Akari Networks",
              longitude: 114.18,
              latitude: 22.28,
              timezone: "Asia/Hong_Kong",
            };
    return route.fulfill({ json: payload });
  });

  await openPage(page, lab, "/");
  const card = page
    .locator('[data-slot="panel"]')
    .filter({ has: page.getByRole("heading", { name: "IP 信息", exact: true }) });
  await expect(card).toContainText("Hong Kong");
  await expect(card).toContainText("AS38136");
  await expect.poll(() => ipInfoCalls).toBe(1);

  // Switch node in Home's active node card -> automatic refresh to Japan without duplicate calls
  const proxyCard = page
    .locator('[data-slot="panel"]')
    .filter({ has: page.getByRole("heading", { name: "当前节点", exact: true }) });
  await proxyCard.getByRole("combobox", { name: /^节点/ }).click();
  await page.getByRole("option", { name: "Replay B", exact: true }).click();
  await expect(card).toContainText("Japan");
  await expect(card).toContainText("AS2516");
  await expect.poll(() => ipInfoCalls).toBe(2);

  // Switch proxy mode in Home's proxy mode card -> automatic refresh to Singapore
  const modeCard = page
    .locator('[data-slot="panel"]')
    .filter({ has: page.getByRole("heading", { name: "代理模式", exact: true }) });
  await modeCard.getByRole("button", { name: "全局", exact: true }).click();
  await expect(card).toContainText("Singapore");
  await expect(card).toContainText("AS13335");
  await expect.poll(() => ipInfoCalls).toBe(3);

  // Switch back to rule mode first (so LAB group governs Replay A/B)
  await modeCard.getByRole("button", { name: "规则", exact: true }).click();
  await expect(card).toContainText("Japan");
  await expect.poll(() => ipInfoCalls).toBe(4);

  // 3. Navigate to /proxies, switch node to Replay A -> no /ip-info while unmounted, refreshes upon returning
  await proxyCard.getByRole("link", { name: "查看代理", exact: true }).click();
  await expect(page).toHaveURL(/\/proxies$/);
  const labToggle = page.getByRole("button", { name: "LAB", exact: true });
  await expect(labToggle).toBeVisible();
  if ((await labToggle.getAttribute("aria-expanded")) === "false") {
    await labToggle.click();
  }
  await page.locator('button[data-member="Replay A"]').click();
  await expect(page.locator('button[data-member="Replay A"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(ipInfoCalls).toBe(4);

  if (mobile) {
    await page.getByRole("button", { name: "打开导航", exact: true }).click();
  }
  await page.getByRole("link", { name: "首页", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(card).toContainText("Hong Kong");
  await expect(card).toContainText("AS38136");
  await expect.poll(() => ipInfoCalls).toBe(5);

  // 4. Turning off auto-refresh still refreshes IP info when switching nodes
  const autoRefreshSwitch = card.getByRole("switch");
  await autoRefreshSwitch.click();
  await expect(autoRefreshSwitch).not.toBeChecked();

  await proxyCard.getByRole("combobox", { name: /^节点/ }).click();
  await page.getByRole("option", { name: "Replay B", exact: true }).click();
  await expect(card).toContainText("Japan");
  await expect(card).toContainText("AS2516");
  await expect.poll(() => ipInfoCalls).toBe(6);

  await evidence(info, "home-ip-auto-invalidate", { ipInfoCalls });
});
