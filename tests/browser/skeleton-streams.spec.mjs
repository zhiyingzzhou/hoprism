import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const connectionCount = 8;
const sampleConnection = (index) => ({
  id: `skeleton-connection-${index}`,
  start: "2026-01-05T12:00:00Z",
  metadata: {
    host: `fixture-${index}.invalid`,
    destinationPort: "443",
    destinationIP: "198.51.100.2",
    sourceIP: "192.0.2.3",
    sourcePort: "58600",
    network: "tcp",
    type: "HTTPS",
    process: "test",
  },
  rule: "Match",
  chains: [`GROUP-${index}`],
});
const snapshot = {
  connections: Array.from({ length: connectionCount }, (_, index) => sampleConnection(index)),
  uploadTotal: 279,
  downloadTotal: 1500,
};
const connectionLayout = {
  columns: ["down", "host", "type", "up"],
  wide: true,
  widths: { host: 232, down: 117 },
};
const cardLines = [["host"], ["src", "rule"], [], ["down"], ["up", "type"]];

test.beforeEach(async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 760 });
});

async function holdStream(page, topic) {
  const sockets = [],
    handshake = Promise.withResolvers();
  await page.routeWebSocket(new RegExp(`/stream/${topic}(?:\\?|$)`), async (socket) => {
    sockets.push(socket);
    await handshake.promise;
  });
  const socket = async () => {
    await expect.poll(() => sockets.length).toBeGreaterThan(0);
    return sockets[0];
  };
  return { socket, open: handshake.resolve };
}

async function holdModule(page, name) {
  const gate = Promise.withResolvers();
  await page.route(new RegExp(`/assets/${name}-[\\w-]+\\.js$`), async (route) => {
    await gate.promise;
    await route.continue();
  });
  return gate.resolve;
}

async function devicePreference(page, key, value) {
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), {
    key,
    value,
  });
}

const busy = (page, name) => page.getByRole("status", { name, exact: true });
async function uninteractive(placeholder) {
  await expect(placeholder).toHaveAttribute("aria-busy", "true");
  await expect(placeholder.locator("button,a,input,select,textarea,[tabindex]")).toHaveCount(0);
  await expect(placeholder.locator(".skeleton-block").first()).toHaveCSS("animation-name", "none");
}

async function geometry(page, container, row, parts = {}) {
  return page.evaluate(
    ({ container, row, parts }) => {
      function box(node) {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      }
      const scroller = document.querySelector(container);
      const rows = [...scroller.querySelectorAll(row)];
      const body = rows[0];
      return {
        scroller: box(scroller),
        row: box(body),
        pitch: rows[1]?.getBoundingClientRect().top - body.getBoundingClientRect().top,
        parts: Object.fromEntries(
          Object.entries(parts).map(([key, selector]) => [
            key,
            [...document.querySelectorAll(selector)].map(box),
          ]),
        ),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    },
    { container, row, parts },
  );
}

async function measuredGeometry(page, container, row, parts) {
  await expect
    .poll(async () => {
      const {
        row: { height },
        pitch,
      } = await geometry(page, container, row, parts);
      return Math.abs(height - pitch);
    })
    .toBeLessThanOrEqual(1);
  return geometry(page, container, row, parts);
}

function sameBox(before, after, name) {
  for (const key of ["x", "y", "width", "height"])
    expect(
      Math.abs(before[key] - after[key]),
      `${name}.${key}: ${before[key]} → ${after[key]}`,
    ).toBeLessThanOrEqual(1);
}

function sameGeometry(before, after) {
  expect(before.overflow).toBe(0);
  expect(after.overflow).toBe(0);
  sameBox(before.scroller, after.scroller, "scroller");
  sameBox(before.row, after.row, "row");
  expect(
    Math.abs(before.pitch - after.pitch),
    `row pitch: ${before.pitch} → ${after.pitch}`,
  ).toBeLessThanOrEqual(1);
  for (const [key, boxes] of Object.entries(before.parts)) {
    expect(boxes).toHaveLength(after.parts[key].length);
    for (const [index, box] of boxes.entries()) {
      sameBox(box, after.parts[key][index], `${key}[${index}]`);
    }
  }
}

test("rule search and its actions keep their positions while the route loads", async ({
  page,
  lab,
}, info) => {
  const release = await holdModule(page, "Rules");
  try {
    await page.goto(`${lab.origin}/rules`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "规则", exact: true })).toBeVisible();
    const pending = page.locator('main [aria-busy="true"]').first();
    await expect(pending).toBeVisible();
    await expect(pending.locator("button, input, a[href]")).toHaveCount(0);
    release();
    await expect(page.getByRole("button", { name: "规则集合", exact: true })).toBeVisible();
    const search = page.locator(".rule-search");
    await expect(search.locator(".panel-filter")).toBeVisible();
    await expect(search.locator(".rule-search-action").first()).toBeVisible();
    const after = await Promise.all([
      search.locator(".panel-filter").boundingBox(),
      search.locator(".rule-search-action").first().boundingBox(),
    ]);
    await evidence(info, "rule-search-alignment", { after });
  } finally {
    release();
  }
});

test("the proxy group reserves its controls and compact card content before the first response", async ({
  page,
  lab,
}, info) => {
  const compact = info.project.name === "mobile";
  expect(
    (
      await page.request.patch(`${lab.origin}/api/settings`, {
        data: { twoColumnProxyGroup: compact },
      })
    ).ok(),
  ).toBe(true);
  lab.replay.proxies.Second = { ...lab.replay.proxies.LAB, name: "Second" };
  const gate = Promise.withResolvers();
  await page.route("**/api/backends/primary/core", async (route) => {
    if (route.request().postDataJSON().op === "proxies") await gate.promise;
    await route.continue();
  });
  const fields = compact
    ? [
        ".proxy-card-open",
        ".proxy-card-open > strong",
        ".proxy-card-open > small",
        ".proxy-card-open > span",
        ".proxy-card-delay",
      ]
    : [".proxy-header", ".proxy-header-tools > :first-child", ".proxy-header > :last-child"];
  const bounds = () =>
    Promise.all(
      fields.map((selector) =>
        page.locator(".proxy-list-scroll").locator(selector).first().boundingBox(),
      ),
    );
  try {
    await openPage(page, lab, "/proxies");
    const loading = busy(page, "正在读取代理组");
    await expect(loading.locator(fields[0]).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const before = await bounds();
    gate.resolve();
    await expect(loading).toHaveCount(0);
    await expect(page.locator(".proxy-list-scroll button").first()).toBeVisible();
    const after = await bounds();
    for (const [index, box] of before.entries()) {
      sameBox(box, after[index], fields[index]);
    }
    await evidence(info, "proxy-card-content-alignment", { before, after });
  } finally {
    gate.resolve();
  }
});

test("a deep link to dae DNS reserves the query form throughout capability loading", async ({
  page,
  lab,
}, info) => {
  const gate = Promise.withResolvers(),
    reading = Promise.withResolvers();
  await page.route("**/api/backends", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: (await response.json()).map((backend) => ({ ...backend, kind: "dae" })),
    });
  });
  await page.route("**/api/backends/primary/core", async (route) => {
    if (route.request().postDataJSON().op !== "capabilities") return route.continue();
    reading.resolve();
    await gate.promise;
    return route.fulfill({ json: { resources: { dns_query: { available: true } } } });
  });
  try {
    await openPage(page, lab, "/logs?tab=dns");
    await reading.promise;
    const pending = busy(page, "正在读取后端能力…");
    await expect(pending.locator(".form-grid > *")).toHaveCount(4);
    await expect(pending.getByRole("button")).toHaveCount(0);
    const grid = page.locator(".form-grid");
    const before = await grid.boundingBox();
    gate.resolve();
    await expect(page.getByRole("button", { name: "查询 DNS", exact: true })).toBeVisible();
    const after = await grid.boundingBox();
    sameBox(before, after, "DNS form");
    await evidence(info, "dae-deep-query-alignment", { before, after });
  } finally {
    gate.resolve();
  }
});

test.describe("managed chain layout", () => {
  test.use({ realEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for isolated chain acceptance");

  test("the chain details reserve the same header, instructions and empty area", async ({
    page,
    lab,
  }, info) => {
    const content = JSON.stringify({
      proxies: [{ name: "Fixture", type: "direct" }],
      "proxy-groups": [{ name: "LAB", type: "select", proxies: ["Fixture"] }],
      rules: ["MATCH,LAB"],
    });
    const response = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
      data: { content, name: "Geometry", url: "", interval: 0, override: "" },
    });
    expect(response.ok()).toBe(true);
    const profile = await response.json();
    expect((await lab.publish({ profile: profile.id, group: "", hops: [] })).ok()).toBe(true);
    await devicePreference(page, "hoprism.chainMode.primary", true);
    const gate = Promise.withResolvers();
    await page.route("**/api/backends/primary/core", async (route) => {
      if (route.request().postDataJSON().op === "proxies") await gate.promise;
      await route.continue();
    });
    const panel = page.locator(".chain-layout > .chain-card");
    const boxes = () =>
      panel.evaluate((element) => {
        const panelRect = element.getBoundingClientRect();
        return [
          element,
          element.querySelector(".chain-panel-heading"),
          element.querySelector(".chain-empty"),
        ].map((node) => {
          const { x, y, height, width } = node.getBoundingClientRect();
          return { x: x - panelRect.x, y: y - panelRect.y, width, height };
        });
      });
    try {
      await openPage(page, lab, "/proxies");
      const pending = busy(page, "正在读取链式代理配置");
      await expect(pending.locator(".chain-empty")).toBeVisible();
      const before = await boxes();
      gate.resolve();
      await expect(panel.getByRole("button", { name: "连接", exact: true })).toBeVisible();
      const after = await boxes();
      const labels = ["chain panel", "chain title", "empty hops"];
      for (const [index, box] of before.entries()) {
        sameBox(box, after[index], labels[index]);
      }
      await evidence(info, "chain-stage-alignment", { before, after });
    } finally {
      gate.resolve();
    }
  });
});

for (const [mode, settings, selector] of [
  ["table", connectionLayout, ".table-line.virtual-row"],
  ["list", { list: true }, ".connection-row"],
  ["cards", { cards: true, lines: cardLines }, ".connection-card"],
  ["groups", { cards: true, group: "chain", lines: cardLines }, ".connection-group"],
]) {
  test(`slow connection snapshots preserve the saved ${mode} layout`, async ({
    page,
    lab,
  }, info) => {
    if (mode === "table") await page.clock.install();
    await devicePreference(page, "hoprism.connections.v3", settings);
    const stream = await holdStream(page, "connections");
    const placeholder = busy(page, "正在读取连接快照…");
    const scroller = ".connection-results .table-window";
    const row = page.locator(`${scroller} ${selector}`).first();
    const parts = mode === "table" ? { tracks: ".connection-head > [data-column]" } : {};
    try {
      await openPage(page, lab, "/connections");
      const socket = await stream.socket();
      await expect(placeholder.locator(selector).first()).toBeVisible();
      await uninteractive(placeholder);
      await expect(page.getByTestId("connection-count")).not.toHaveAttribute("data-count", "0");
      await expect(page.getByText("暂无连接", { exact: true })).toHaveCount(0);
      const before = await geometry(page, scroller, selector, parts);
      if (mode === "table") {
        const bar = await row.locator(".skeleton-block").first().boundingBox();
        const rowCenter = before.row.y + before.row.height / 2;
        const barCenter = bar.y + bar.height / 2;
        expect(Math.abs(barCenter - rowCenter), "table skeleton offset").toBeLessThanOrEqual(1);
        expect(
          await page
            .locator(".connection-head > [data-column]")
            .evaluateAll((cells) => cells.map((cell) => cell.dataset.column)),
        ).toEqual(settings.columns);
        for (const [column, width] of Object.entries(settings.widths)) {
          expect(before.parts.tracks[settings.columns.indexOf(column)].width, column).toBe(width);
        }
      }
      if (mode === "cards")
        await expect(placeholder.locator(selector).first().locator(".truncate")).toHaveCount(
          cardLines.filter((line) => line.length).length,
        );
      stream.open();
      await expect(page.locator(".connections-page .stream-info")).toContainText("实时流已连接");
      await expect(placeholder).toBeVisible();
      if (mode === "table") {
        socket.send(JSON.stringify({ connections: [null, { id: "not-a-record", metadata: [] }] }));
        await page.clock.runFor(160);
        await expect(placeholder).toBeVisible();
      }
      socket.send(JSON.stringify(snapshot));
      await expect(page.getByTestId("connection-count")).toHaveAttribute(
        "data-count",
        String(connectionCount),
      );
      await expect(placeholder).toHaveCount(0);
      await expect(row).toBeVisible();
      const after = await measuredGeometry(page, scroller, selector, parts);
      sameGeometry(before, after);
      await evidence(info, `connection-skeleton-${mode}`, { before, after });
      if (mode === "table") {
        socket.send(JSON.stringify({ connections: "wrong-shape" }));
        await socket.close({ code: 1012, reason: "fixture reconnect" });
        await expect(page.locator(".connections-page .stream-info")).toContainText(
          "数据流已断开，正在重连",
        );
        await expect(row).toBeVisible();
        await expect(placeholder).toHaveCount(0);
      }
    } finally {
      stream.open();
    }
  });
}

for (const cards of [false, true]) {
  test(`slow ${cards ? "card" : "column"} settings reuse the same dialog and preserve loaded connections`, async ({
    page,
    lab,
  }, info) => {
    await devicePreference(page, "hoprism.connections.v3", {
      ...connectionLayout,
      cards,
      lines: cardLines,
    });
    const releaseSettings = await holdModule(page, "LayoutSettings");
    lab.replay.replaceConnections(0, connectionCount);
    try {
      await openPage(page, lab, "/connections");
      const row = page.locator("[data-connection-id]").first();
      await expect(row).toBeVisible();
      const name = cards ? "卡片设置" : "列设置";
      await page.getByRole("button", { name, exact: true }).click();
      const dialog = page.getByRole("dialog");
      const skeleton = busy(page, `正在加载${name}…`);
      await expect(skeleton).toBeVisible();
      await uninteractive(skeleton);
      const dialogBox = await dialog.boundingBox();
      releaseSettings();
      await expect(skeleton).toHaveCount(0);
      await expect(
        dialog.getByText(cards ? "自定义卡片行" : "更多显示选项", { exact: true }),
      ).toBeVisible();
      const loadedDialog = await dialog.boundingBox();
      await dialog.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(row).toBeVisible();
      await evidence(info, `connection-skeleton-${cards ? "card" : "column"}-settings`, {
        before: dialogBox,
        after: loadedDialog,
      });
      sameBox(dialogBox, loadedDialog, "settings dialog");
    } finally {
      releaseSettings();
    }
  });
}

test("slow connection details keep the same dialog size when loading finishes", async ({
  page,
  lab,
}, info) => {
  if (info.project.name === "mobile") await page.emulateMedia({ colorScheme: "dark" });
  lab.replay.replaceConnections(0, connectionCount);
  const releaseDetail = await holdModule(page, "ConnectionDetail");
  try {
    await openPage(page, lab, "/connections");
    const row = page.locator("[data-connection-id]").first();
    await row.click();
    const detail = page.getByRole("dialog", { name: "连接详情" });
    const waiting = busy(page, "正在加载连接详情…");
    const tabs = detail.getByRole("tablist");
    const overview = tabs.getByRole("tab", { name: "概览", exact: true });
    const raw = tabs.getByRole("tab", { name: "原始数据", exact: true });
    await expect(waiting).toBeVisible();
    await uninteractive(waiting);
    for (const field of ["主机", "下载速度", "源地址", "目标端口"]) {
      await expect(detail.getByText(field, { exact: true })).toHaveCount(1);
    }
    await expect(
      detail.getByText("host-00000.lane-0.fixture.invalid:443", { exact: true }),
    ).toBeVisible();
    await expect(overview).toBeDisabled();
    await expect(raw).toBeDisabled();
    await expect(overview).toHaveAttribute("aria-selected", "true");
    await expect(detail.getByRole("button", { name: "关闭连接" })).toHaveCount(0);
    await expect(row).toBeVisible();
    const before = await detail.boundingBox();
    const beforeTabs = await tabs.boundingBox();
    releaseDetail();
    await expect(overview).toBeEnabled();
    await expect(raw).toBeEnabled();
    await expect(overview).toHaveAttribute("aria-selected", "true");
    await expect(detail.getByRole("tabpanel", { name: "概览", exact: true })).toBeVisible();
    await expect(detail.getByRole("button", { name: "关闭连接" })).toBeVisible();
    await expect(waiting).toHaveCount(0);
    const after = await detail.boundingBox();
    const afterTabs = await tabs.boundingBox();
    await evidence(info, "connection-skeleton-detail", { before, after, beforeTabs, afterTabs });
    sameBox(before, after, "connection detail");
    sameBox(beforeTabs, afterTabs, "connection detail tabs");
    if (process.env.HOPRISM_EVIDENCE_DIR) {
      await mkdir(process.env.HOPRISM_EVIDENCE_DIR, { recursive: true });
      if (info.project.name === "mobile") {
        await raw.click();
        const rawPanel = detail.getByRole("tabpanel", { name: "原始数据", exact: true });
        await expect(rawPanel.locator("pre")).toBeVisible();
        await expect(rawPanel.getByRole("button", { name: "刷新快照", exact: true })).toBeVisible();
      }
      const screenshot =
        info.project.name === "mobile" ? "mobile-dark-raw-tab.png" : "desktop-overview-tab.png";
      await page.screenshot({
        path: join(process.env.HOPRISM_EVIDENCE_DIR, screenshot),
        animations: "disabled",
        scale: "css",
      });
    }
  } finally {
    releaseDetail();
  }
});

for (const cards of [false, true]) {
  test(`slow log handshake uses ${cards ? "card" : "list"} rows, then shows a connected quiet feed`, async ({
    page,
    lab,
  }, info) => {
    await devicePreference(page, "hoprism.logs.v3", { logCards: cards, ascending: false });
    const stream = await holdStream(page, "logs");
    const scroller = ".logs-page .stream-list";
    const selector = cards ? ".log-card" : ".log-item";
    const placeholder = busy(page, "正在连接日志流");
    try {
      await openPage(page, lab, "/logs");
      const socket = await stream.socket();
      await expect(placeholder.locator(selector).first()).toBeVisible();
      await uninteractive(placeholder);
      await expect(page.getByText("暂无日志", { exact: true })).toHaveCount(0);
      const before = await geometry(page, scroller, selector);
      stream.open();
      await expect(
        page.getByText("后台持续缓冲最近日志，内核有新输出时将自动显示。", { exact: true }),
      ).toBeVisible();
      await expect(placeholder).toHaveCount(0);
      for (let index = 0; index < 4; index++)
        socket.send(
          JSON.stringify({ type: "info", payload: `Fixture log line ${index}`, time: "10:22:11" }),
        );
      await expect(page.getByTestId("log-count")).toHaveAttribute("data-count", "4");
      await expect(page.locator(`${scroller} ${selector}`).first()).toBeVisible();
      const after = await measuredGeometry(page, scroller, selector);
      sameGeometry(before, after);
      await socket.close({ code: 1012, reason: "fixture reconnect" });
      await expect(page.locator(".logs-page .stream-info")).toContainText("数据流已断开，正在重连");
      await expect(page.getByText("Fixture log line 0", { exact: true })).toBeVisible();
      await expect(placeholder).toHaveCount(0);
      await evidence(info, `log-skeleton-${cards ? "cards" : "list"}`, {
        before,
        after,
        quietAfterHandshake: true,
        retainedOnDisconnect: true,
      });
    } finally {
      stream.open();
    }
  });
}

for (const [mode, options, selector] of [
  ["list", {}, ".rule-line"],
  ["details", { details: true }, ".rule-detail-row"],
  ["cards", { cards: true }, ".rule-detail-card"],
]) {
  test(`slow REST uses saved rule ${mode} geometry and leaves painted rows during refetch`, async ({
    page,
    lab,
  }, info) => {
    expect(
      (
        await page.request.patch(`${lab.origin}/api/settings`, { data: { ruleOptions: options } })
      ).ok(),
    ).toBe(true);
    const gates = [Promise.withResolvers(), Promise.withResolvers()];
    let requests = 0;
    await page.route("**/api/backends/*/core", async (route) => {
      if (route.request().postDataJSON()?.op === "rules") await gates[requests++]?.promise;
      await route.continue();
    });
    const placeholder = busy(page, "正在读取规则"),
      row = page.locator("[data-rule-index]").first();
    const scroller = ".rules-page .stream-list";
    try {
      await openPage(page, lab, "/rules");
      await expect.poll(() => requests).toBe(1);
      await expect(placeholder.locator(selector).first()).toBeVisible();
      await uninteractive(placeholder);
      await expect(page.getByText("暂无规则", { exact: true })).toHaveCount(0);
      const before = await geometry(page, scroller, selector);
      gates[0].resolve();
      await expect(row).toBeVisible();
      await expect(placeholder).toHaveCount(0);
      const after = await measuredGeometry(page, scroller, selector);
      sameGeometry(before, after);
      await page.getByRole("button", { name: "刷新规则" }).click();
      await expect.poll(() => requests).toBe(2);
      await expect(row).toBeVisible();
      await expect(placeholder).toHaveCount(0);
      gates[1].resolve();
      await expect(page.getByRole("button", { name: "刷新规则" })).toBeEnabled();
      await evidence(info, `rule-skeleton-${mode}`, { before, after, retainedOnRefetch: true });
    } finally {
      for (const gate of gates) gate.resolve();
    }
  });
}
