import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

function record(index, name, sourceGeoIP, destinationGeoIP, chains, extra = {}) {
  return {
    id: `atlas-${index}`,
    metadata: {
      host: `${name}.fixture.invalid`,
      sourceIP: `192.0.2.${index}`,
      destinationIP: `198.51.100.${index}`,
      sourceGeoIP,
      destinationGeoIP,
      sourcePort: String(20_000 + index),
      destinationPort: "443",
      network: "tcp",
      type: "HTTP",
      ...extra,
    },
    chains,
    start: "2026-01-10T12:00:00Z",
    rule: "Match",
    upload: 64,
    download: 256,
  };
}

const initial = [
  record(1, "sencha", ["ZZ", "de"], ["XX", "jp"], ["测试出口 德国", "策略 东京"]),
  record(2, "mountain", "DE", ["JP"], ["独立出口", "独立策略"]),
  record(3, "pacific", ["JP"], ["US"], ["测试出口 洛杉矶", "媒体策略 东京"]),
  record(4, "reverse", ["JP"], ["DE"], ["逆向出口", "逆向策略"]),
  record(5, "same-region", ["SG"], ["SG"], ["DIRECT"]),
  record(6, "missing-source", null, ["FR"], ["香港 HK", "悉尼 AU"]),
  record(7, "legacy-target", ["MX"], undefined, ["伦敦 GB", "纽约 US"], { geoip: "GB" }),
  record(8, "source-only-marker", ["CA"], ["DE"], ["瑞士 CH"]),
  record(9, "unknown", ["ZZ", "private"], null, ["首尔 KR"]),
];
const initialPairs = ["CA→DE", "DE→JP", "JP→DE", "JP→US"];
const manyRegions = [
  "AD",
  "AE",
  "AF",
  "AG",
  "AI",
  "AL",
  "AM",
  "AO",
  "AQ",
  "AR",
  "AS",
  "AT",
  "AU",
  "AW",
  "AX",
  "AZ",
  "BA",
  "BB",
  "BD",
  "BE",
  "BF",
  "BG",
  "BH",
  "BI",
  "BJ",
  "BL",
];

const arc = (scope, projection) => scope.locator(`path[data-atlas-arc="${projection}"]`);
const directed = (scope, projection, from, to) =>
  scope.locator(`path[data-atlas-arc="${projection}"][data-from="${from}"][data-to="${to}"]`);
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const switchIn = (scope) => scope.getByRole("switch", { name: "显示链路", exact: true });
const atlasIn = (page) => page.getByRole("region", { name: "路由地图", exact: true });
const mapIn = (scope) => scope.getByRole("img", { name: /二维地区分布/ });
const canvasIn = (scope) => scope.getByRole("img", { name: /地球，拖动或使用方向键旋转/ });
const topologyIn = (scope) => scope.getByRole("group", { name: "连接拓扑，从来源经节点至目标" });

async function capture(subject, info, name) {
  if (!process.env.HOPRISM_EVIDENCE_DIR) return;
  const dir = process.env.HOPRISM_EVIDENCE_DIR;
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${info.project.name}-${name}.png`);
  await subject.screenshot({ path, animations: "disabled", scale: "css" });
  await info.attach(`${name}.png`, { path, contentType: "image/png" });
}

async function fixture(page, lab, records = initial) {
  const sockets = new Set(),
    errors = [],
    external = [];
  const { host, hostname } = new URL(lab.origin);
  expect(hostname).toBe("127.0.0.1");
  let snapshot = records;
  const frame = () =>
    JSON.stringify({
      uploadTotal: 64 * snapshot.length,
      downloadTotal: 256 * snapshot.length,
      connections: snapshot.length ? snapshot : null,
    });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(
    (url) => ["http:", "https:"].includes(url.protocol) && url.host !== host,
    (route) => {
      external.push(new URL(route.request().url()).hostname);
      return route.abort();
    },
  );
  await page.routeWebSocket(
    (url) =>
      url.host === host && /^\/api\/backends\/[^/]+\/stream\/connections$/.test(url.pathname),
    (socket) => {
      sockets.add(socket);
      socket.onClose(() => sockets.delete(socket));
      socket.send(frame());
    },
  );
  await openPage(page, lab, "/");
  await expect.poll(() => sockets.size).toBe(1);
  await expect(page.locator('[data-traffic-metric="CONNECTIONS"]')).toContainText(
    String(snapshot.length),
  );
  return {
    replace(next) {
      snapshot = next;
      for (const socket of sockets) socket.send(frame());
    },
    assertClean() {
      expect(errors, "uncaught browser errors").toEqual([]);
      expect(external, "unexpected attempts to contact non-fixture origins").toEqual([]);
      expect(
        lab.replay.stats.connections.opened,
        "fixture intercepted only the Mihomo connection stream",
      ).toBe(0);
    },
  };
}

async function openGlobe(page) {
  await button(page, "拓扑 / 地球").click();
  const atlas = atlasIn(page);
  await button(atlas, "地球").click();
  return atlas;
}

async function pairs(scope, projection) {
  return arc(scope, projection).evaluateAll((paths) =>
    paths
      .map((path) => [path.getAttribute("data-from"), path.getAttribute("data-to")].join("→"))
      .sort(),
  );
}

async function rendered(path) {
  await expect(path).toBeVisible();
  await expect
    .poll(() =>
      path.evaluate((path) => ({
        length: path.getTotalLength() > 5,
        stroke: getComputedStyle(path).stroke !== "none",
      })),
    )
    .toEqual({ length: true, stroke: true });
}

async function fitsViewport(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

test("2D independently toggles only the Mihomo links, leaving destination regions intact", async ({
  page,
  lab,
}, info) => {
  const feed = await fixture(page, lab);
  const atlas = await openGlobe(page);
  await button(atlas, "2D").click();
  const map = mapIn(atlas),
    toggle = switchIn(atlas);
  await expect(map).toBeVisible();
  await capture(atlas, info, "atlas-flat-default");
  await evidence(info, "atlas-default", {
    viewport: page.viewportSize(),
    connectionRecords: initial.length,
    switchCount: await toggle.count(),
    renderedLinks: await arc(atlas, "2d").count(),
    destinationRows: await atlas.getByRole("listitem").allTextContents(),
  });

  await expect(toggle).toBeVisible({ timeout: 3000 });
  await expect(toggle).not.toBeChecked();
  await expect(button(atlas, "地球")).toHaveAttribute("aria-pressed", "true");
  await expect(atlas.getByLabel("选择连接路径")).toHaveCount(0);
  await expect(topologyIn(atlas)).toHaveCount(0);
  await expect(arc(atlas, "2d")).toHaveCount(0);
  await expect(map.locator("circle")).toHaveCount(6);
  const destinationRows = atlas.getByRole("listitem");
  await expect(destinationRows).toHaveCount(6);
  await expect(destinationRows.filter({ hasText: /^JP/ })).toContainText("2");
  await expect(destinationRows.filter({ hasText: /^DE/ })).toContainText("2");
  await expect(destinationRows.filter({ hasText: /^GB/ })).toBeVisible();
  const before = await destinationRows.allTextContents();
  await expect(destinationRows.filter({ hasText: /^(?:AU|HK|CH|CA|MX|KR)/ })).toHaveCount(0);

  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await expect.poll(() => pairs(atlas, "2d")).toEqual(initialPairs);
  const aggregated = directed(atlas, "2d", "DE", "JP");
  await rendered(aggregated);
  await expect(aggregated.locator("title")).toHaveText("DE → JP · 2 条连接");
  await rendered(directed(atlas, "2d", "JP", "DE"));
  const dateline = directed(atlas, "2d", "JP", "US");
  await rendered(dateline);
  expect((await dateline.getAttribute("d")).match(/M/gi)?.length).toBeGreaterThan(1);
  for (const region of ["CA", "DE", "JP", "US"]) {
    await expect(map.locator(`g[data-atlas-endpoint][data-region="${region}"]`)).toBeVisible();
  }
  await expect(map.locator('g[data-atlas-endpoint="source"][data-region="CA"]')).toBeVisible();
  await expect(map.locator('g[data-atlas-endpoint="shared"]')).toHaveCount(2);
  await expect(map.locator("circle")).toHaveCount(6);
  await expect(destinationRows).toHaveText(before);
  await expect(button(atlas, "地球")).toHaveAttribute("aria-pressed", "true");
  await expect(atlas.getByLabel("选择连接路径")).toHaveCount(0);
  await fitsViewport(page);
  await capture(atlas, info, "atlas-flat-links");

  await button(atlas, "显示地区标签").click();
  await expect(map.locator("text").filter({ hasText: /^SG$/ })).toBeVisible();
  await expect(map.locator("text").filter({ hasText: /^FR$/ })).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(arc(atlas, "2d")).toHaveCount(0);
  await expect(
    map.locator('g[data-atlas-endpoint="source"],g[data-atlas-endpoint="shared"]'),
  ).toHaveCount(0);
  await expect(map.locator("circle")).toHaveCount(6);
  await expect(destinationRows).toHaveText(before);
  await expect(map.locator("text").filter({ hasText: /^SG$/ })).toBeVisible();

  feed.replace([
    ...manyRegions.map((region, idx) =>
      record(20 + idx, `region-${idx}`, ["US"], [region], ["组甲"]),
    ),
    record(50, "busy-first", ["US"], ["BL"], ["组乙"]),
    record(51, "busy-second", ["US"], ["BL"], ["组丙"]),
  ]);
  await expect(destinationRows).toHaveCount(26);
  await toggle.click();
  await expect(arc(atlas, "2d")).toHaveCount(24);
  await expect(directed(atlas, "2d", "US", "BL").locator("title")).toHaveText("US → BL · 3 条连接");
  await expect(destinationRows).toHaveCount(26);
  feed.assertClean();
  await evidence(info, "atlas-links-2d", {
    viewport: page.viewportSize(),
    directedPairs: initialPairs,
    aggregatedAcrossDifferentLogicalRoutes: true,
    splitAtDateline: true,
    busiestOnly: { shown: 24, total: 26 },
    excludedLegacyGeoIpAndGeographicNodeNamesFromLinks: true,
    destinationsUnchangedOnToggle: true,
  });
});

test("3D links rotate with the globe and survive projection changes, expansion, and pause", async ({
  page,
  lab,
}, info) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const feed = await fixture(page, lab);
  const atlas = await openGlobe(page);
  const canvas = canvasIn(atlas),
    toggle = switchIn(atlas);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(canvas).toBeVisible();
  await capture(atlas, info, "atlas-globe-default-dark");
  await expect(toggle).toBeVisible({ timeout: 3000 });
  await expect(toggle).not.toBeChecked();
  await expect(arc(atlas, "3d")).toHaveCount(0);
  await toggle.click();
  const route = directed(atlas, "3d", "DE", "JP");
  await expect.poll(() => pairs(atlas, "3d")).toEqual(initialPairs);
  await rendered(route);
  const before = await route.getAttribute("d");
  await capture(atlas, info, "atlas-globe-links-dark");
  await canvas.press("ArrowLeft");
  await expect(route).not.toHaveAttribute("d", before);
  await rendered(route);
  const keyboard = await route.getAttribute("d");
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const x = bounds.x + bounds.width / 2,
    y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 25, y + 12, { steps: 4 });
  await page.mouse.up();
  await expect(route).not.toHaveAttribute("d", keyboard);
  await rendered(route);
  await button(atlas, "开启自转").click();
  await expect(button(atlas, "暂停自转")).toHaveAttribute("aria-pressed", "true");
  await button(atlas, "暂停自转").click();
  await button(atlas, "复位").click();
  await expect(button(atlas, "开启自转")).toHaveAttribute("aria-pressed", "false");
  await pick(atlas.getByLabel("地球着色"), "浅色地球");
  await expect(atlas.getByLabel("地球着色")).toHaveText("浅色地球");
  await button(atlas, "2D").click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => pairs(atlas, "2d")).toEqual(initialPairs);
  await button(atlas, "暂停").click();
  await expect(button(atlas, "继续")).toBeVisible();
  feed.replace([record(10, "new-live-route", ["BR"], ["ES"], ["新出口"])]);
  await button(atlas, "展开路由地图").click();
  const dialog = page.getByRole("dialog", { name: "路由地图" });
  await expect(dialog).toBeVisible();
  await expect(button(dialog, "继续")).toBeVisible();
  await expect(button(dialog, "2D")).toHaveAttribute("aria-pressed", "true");
  await expect(switchIn(dialog)).toBeChecked();
  await expect.poll(() => pairs(dialog, "2d")).toEqual(initialPairs);
  await fitsViewport(page);
  await capture(dialog, info, "atlas-expanded-paused-dark");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(toggle).toBeChecked();
  await expect(button(atlas, "2D")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pairs(atlas, "2d")).toEqual(initialPairs);
  await button(atlas, "继续").click();
  await expect.poll(() => pairs(atlas, "2d")).toEqual(["BR→ES"]);
  await rendered(directed(atlas, "2d", "BR", "ES"));
  await button(atlas, "3D").click();
  await expect(canvas).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(atlas.getByLabel("地球着色")).toHaveText("浅色地球");
  await fitsViewport(page);
  feed.assertClean();
  await evidence(info, "atlas-links-3d", {
    viewport: page.viewportSize(),
    theme: "dark",
    movedByKeyboardAndPointer: true,
    preservedAcross2D3DAndDialog: true,
    pausedSnapshotKept: true,
    resumedPairs: ["BR→ES"],
  });
});

test("empty connection data and unavailable WebGL leave an operable 2D globe", async ({
  page,
  lab,
}, info) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      return String(kind).includes("webgl") ? null : getContext.call(this, kind, ...args);
    };
  });
  const feed = await fixture(page, lab, []);
  await button(page, "拓扑 / 地球").click();
  const atlas = atlasIn(page);
  await expect(atlas.getByText("等待连接元数据")).toBeVisible();
  await button(atlas, "地球").click();
  await expect(atlas.getByText("WebGL 不可用，已切换为地区列表")).toBeVisible();
  await button(atlas, "2D").click();
  await expect(mapIn(atlas)).toBeVisible();
  await expect(atlas.getByText("当前连接没有可映射的地区。")).toBeVisible();
  await expect(arc(atlas, "2d")).toHaveCount(0);
  await capture(atlas, info, "atlas-flat-empty");
  const toggle = switchIn(atlas);
  await expect(toggle).toBeVisible({ timeout: 3000 });
  await expect(toggle).not.toBeChecked();
  feed.replace(initial);
  await expect(atlas.getByRole("listitem").filter({ hasText: /^JP/ })).toContainText("2");
  await toggle.click();
  await rendered(directed(atlas, "2d", "DE", "JP"));
  await fitsViewport(page);
  feed.assertClean();
});

test("standalone topology still reverses Mihomo chains and opens filtered connections", async ({
  page,
  lab,
}) => {
  const feed = await fixture(page, lab);
  await button(page, "拓扑 / 地球").click();
  const atlas = atlasIn(page);
  await expect(switchIn(atlas)).toHaveCount(0);
  const paths = atlas.getByLabel("选择连接路径");
  await pick(paths, "1 × 192.0.2.3 → pacific.fixture.invalid");
  const graph = topologyIn(atlas);
  await expect(graph).toBeVisible();
  await expect(graph.getByRole("button")).toHaveCount(4);
  const nodes = await graph
    .getByRole("button")
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label")));
  expect(nodes).toEqual([
    "来源：192.0.2.3，筛选匹配连接",
    "节点 01：媒体策略 东京，筛选匹配连接",
    "节点 02：测试出口 洛杉矶，筛选匹配连接",
    "目标：pacific.fixture.invalid，筛选匹配连接",
  ]);
  await button(graph, nodes[2]).press("Enter");
  await expect(page).toHaveURL(/\/connections\?q=/);
  expect(new URL(page.url()).searchParams.get("q")).toBe("测试出口 洛杉矶");
  await expect(page.getByTestId("connection-filter")).toHaveValue("测试出口 洛杉矶");
  const rows = page.locator("[data-connection-id]");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute("data-connection-id", "atlas-3");
  feed.assertClean();
});

test("diagnostics layout stays usable without querying browser addresses", async ({
  page,
  lab,
}, info) => {
  await page.emulateMedia({ colorScheme: info.project.name === "mobile" ? "dark" : "light" });
  const feed = await fixture(page, lab);
  await button(page, "网络诊断").click();
  for (const name of ["运行历史", "出口连通性", "规则计数", "订阅额度"]) {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await expect(button(page, "测试连通性")).toBeVisible();
  await expect(page.getByRole("button", { name: /同意并查询出口 IP/ })).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: /活动连接趋势，[1-9]\d* 个有效采样，当前 9 条/ }),
  ).toBeVisible();
  await fitsViewport(page);
  const overview = page.getByRole("region", { name: "网络诊断概览", exact: true });
  if (info.project.name === "mobile") {
    const history = page.getByRole("heading", { name: "运行历史", exact: true });
    const quota = page.getByRole("heading", { name: "订阅额度", exact: true });
    await history.scrollIntoViewIfNeeded();
    await expect(history).toBeInViewport();
    await capture(page, info, "diagnostics");
    await quota.scrollIntoViewIfNeeded();
    await expect(quota).toBeInViewport();
    await capture(page, info, "diagnostics-scrolled");
  } else {
    await capture(
      (await overview.count()) ? overview : page.locator(".chart-body"),
      info,
      "diagnostics",
    );
  }
  await evidence(info, "atlas-diagnostics-visual", {
    viewport: page.viewportSize(),
    theme: await page.locator("html").getAttribute("data-theme"),
  });
  feed.assertClean();
});
