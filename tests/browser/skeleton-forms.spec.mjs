import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const loading = (root, name) => root.getByRole("status", { name, exact: true });
const asset = (name) => new RegExp(`/assets/${name}-[^/]+\\.js$`);
const profileDocument = "rules: ['DOMAIN,forms.fixture.invalid,DIRECT', 'MATCH,DIRECT']";

async function pause(page, pattern, { method = "GET", error, json } = {}) {
  if (pattern === "**/api/settings") {
    // Keep bootstrap from seeding the query that this scenario explicitly delays.
    await page.route("**/api/bootstrap", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      delete data.preferences;
      await route.fulfill({ response, json: data });
    });
  }
  const gate = Promise.withResolvers();
  let seen = 0,
    released = false;
  const intercept = async (route) => {
    if (released || route.request().method() !== method) return route.fallback();
    seen++;
    await gate.promise;
    if (error) return route.fulfill({ status: 503, json: { message: error } });
    if (json) return route.fulfill({ json });
    return route.continue();
  };
  await page.route(pattern, intercept);
  return {
    get count() {
      return seen;
    },
    open: async () => {
      released = true;
      gate.resolve();
    },
  };
}

async function geometry(locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate(async (node) => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  });
}

function closeGeometry(before, after, slack, keys = ["x", "y", "width", "height"]) {
  const delta = Object.fromEntries(
    keys.map((key) => [key, +Math.abs(before[key] - after[key]).toFixed(2)]),
  );
  for (const key of keys)
    expect(delta[key], `${key}: ${JSON.stringify({ before, after })}`).toBeLessThanOrEqual(slack);
  return { before, after, delta };
}

async function expectProfileSectionGaps(page) {
  const layout = await page.locator(".profiles-page").evaluate(async (node) => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const expectedGap = Number.parseFloat(
      getComputedStyle(node).getPropertyValue("--page-grid-gap"),
    );
    const boxes = [
      ...node.querySelectorAll(
        ".profile-import-row, .profile-library-note, .profile-grid, .profile-pairs, .profile-enhancements",
      ),
    ]
      .map((section) => section.getBoundingClientRect())
      .filter((box) => box.height > 0);
    const gaps = boxes.slice(1).map((box, index) => box.top - boxes[index].bottom);
    const overflow = Math.max(
      0,
      node.scrollWidth - node.clientWidth,
      document.documentElement.scrollWidth - innerWidth,
    );
    return { expectedGap, gaps, extensionsTop: boxes.at(-1).top, overflow };
  });
  for (const gap of layout.gaps)
    expect(gap, "visible subscription sections use the shared page gap").toBeCloseTo(
      layout.expectedGap,
      1,
    );
  expect(layout.overflow).toBe(0);
  return layout;
}

async function capture(page, info, name) {
  const directory = process.env.HOPRISM_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({
    path: join(directory, `${info.project.name}-skeleton-${name}.png`),
    animations: "disabled",
    scale: "css",
  });
}

function mutations(page) {
  const calls = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url()),
      method = request.method();
    if (!pathname.startsWith("/api/") || ["GET", "HEAD", "OPTIONS"].includes(method)) return;
    if (
      method === "POST" &&
      pathname.endsWith("/core") &&
      ["config", "version", "providers", "proxies"].includes(request.postDataJSON()?.op)
    )
      return;
    calls.push(`${method} ${pathname}`);
  });
  return calls;
}

async function seedProfiles(page, lab, count) {
  for (let index = 0; index < count; index++) {
    const result = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
      data: {
        name: `骨架夹具订阅 ${index + 1}`,
        url: "",
        content: profileDocument,
        interval: 0,
        override: "",
      },
    });
    expect(result.status(), await result.text()).toBe(201);
  }
}

async function seedSettings(page, lab, skin, isMobile, preferences = {}) {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript((value) => localStorage.setItem("hoprism.shellSkin", value), skin);
  const response = await page.request.patch(`${lab.origin}/api/settings`, {
    data: { skin, ...preferences },
  });
  expect(response.ok()).toBe(true);
}

const cardThemes = [
  ["flow", "dark"],
  ["classic", "light"],
];
const cardMark = '[data-slot="card-mark"]';
const cardContent = '[data-slot="card-content"]';
const cardFooter = '[data-slot="card-footer"]';
const profileName = "长标题订阅验证 · Long subscription with quota and controls";
const subscriptionCardStates = [
  {
    name: "完整流量",
    remote: true,
    host: "complete.fixture.invalid",
    usage: { upload: 1_073_741_824, download: 1_073_741_824, total: 4_294_967_296 },
  },
  { name: "本地订阅一" },
  {
    name: "仅报告总量",
    remote: true,
    host: "total.fixture.invalid",
    usage: { total: 4_294_967_296 },
  },
  { name: "远程未报告", remote: true, host: "empty.fixture.invalid" },
  { name: "本地订阅二" },
  { name: "带来源的本地订阅", desc: "本地配置说明" },
  {
    name: "已超过额度",
    remote: true,
    host: "over.fixture.invalid",
    usage: { upload: 2_147_483_648, download: 4_294_967_296, total: 4_294_967_296 },
  },
];

async function seedSubscriptionCards(page, lab) {
  await seedProfiles(page, lab, subscriptionCardStates.length);
  const endpoint = "/api/backends/primary/profiles";
  const list = await page.request.get(lab.origin + endpoint, { headers: lab.sourceHeaders });
  expect(list.ok(), await list.text()).toBe(true);
  const profiles = (await list.json()).map((profile, index) => ({
    ...profile,
    ...subscriptionCardStates[index],
  }));
  await page.route(`**${endpoint}`, (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: profiles }) : route.fallback(),
  );
  return endpoint;
}

async function cardPositions(cards) {
  await expect(cards.first()).toBeVisible();
  return cards.evaluateAll(async (nodes) => {
    await document.fonts.ready;
    return nodes.map((node) => {
      const { x, y } = node.getBoundingClientRect();
      return { x, y };
    });
  });
}

function expectStableCards(before, after, tolerance) {
  expect(after).toHaveLength(before.length);
  const shift = Math.max(
    ...after.map(({ x, y }, index) =>
      Math.max(Math.abs(x - before[index].x), Math.abs(y - before[index].y)),
    ),
  );
  expect(shift, "cards moved during loading").toBeLessThanOrEqual(tolerance);
  return shift;
}

async function expectReadableQuota(cards, count) {
  const values = cards.locator("dl dt + dd");
  await expect(values).toHaveCount(count);
  const clipped = await cards
    .locator("dl dt, dl dd")
    .evaluateAll((elements) =>
      elements
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map((element) => element.textContent),
    );
  expect(clipped, "quota labels and values must remain readable").toEqual([]);
}

async function expectCardFits(card, selectors) {
  const issues = await card.evaluate((node, fields) => {
    const bounds = node.getBoundingClientRect();
    const visible = [];
    const problems = [];
    for (const [name, selector] of Object.entries(fields)) {
      const element = node.querySelector(selector);
      const box = element?.getBoundingClientRect();
      if (!box?.width || !box.height) {
        problems.push(`${name} is hidden`);
        continue;
      }
      if (
        box.left < bounds.left - 1 ||
        box.right > bounds.right + 1 ||
        box.top < bounds.top - 1 ||
        box.bottom > bounds.bottom + 1
      ) {
        problems.push(`${name} extends outside the card`);
      }
      if (element.closest(".enhancement-name") && element.scrollWidth > element.clientWidth + 1) {
        problems.push(`${name} is clipped`);
      }
      for (const other of visible) {
        const overlapX = Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left);
        const overlapY = Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top);
        if (overlapX > 1 && overlapY > 1) problems.push(`${other.name} overlaps ${name}`);
      }
      visible.push({ name, box });
    }
    return problems;
  }, selectors);
  expect(issues).toEqual([]);
}

test("empty subscription inventory has one page gap in the route skeleton, live view and publication note", async ({
  page,
  lab,
}, info) => {
  const isMobile = info.project.name === "mobile";
  await seedSettings(page, lab, "classic", isMobile, { theme: "light" });
  await page.setViewportSize({ width: isMobile ? 320 : 1200, height: 760 });
  const endpoint = "/api/backends/primary/profiles";
  // This scenario needs an empty controller as well as an empty profile library.
  await page.route("**/api/backends/primary/core", (route) => {
    const { op } = route.request().postDataJSON();
    if (op === "providers") return route.fulfill({ json: { providers: {} } });
    if (op === "proxies")
      return route.fulfill({ json: { proxies: { DIRECT: { name: "DIRECT", type: "Direct" } } } });
    return route.fallback();
  });
  let drifted = false;
  await page.route("**/api/backends/primary/state", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        syncStatus: drifted ? "drifted" : "in-sync",
        pendingChanges: false,
      },
    });
  });
  const loaded = page.waitForResponse(
    (response) => response.url() === lab.origin + endpoint && response.ok(),
  );
  await openPage(page, lab, "/");
  expect(await (await loaded).json()).toEqual([]);
  const chunk = await pause(page, asset("Profiles"));
  const library = page.locator(".profile-library");
  try {
    await page.keyboard.press("Alt+3");
    await expect.poll(() => chunk.count).toBe(1);
    await expect(page.getByRole("heading", { name: "订阅", exact: true })).toBeVisible();
    const pending = page.locator('main [aria-busy="true"]').first();
    await expect(pending).toBeVisible();
    await expect(pending.locator("button, input, a[href]")).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-skin", "classic");
    await capture(page, info, "empty-profile-route");
  } finally {
    await chunk.open();
  }
  const extensions = ["全局扩展覆写配置", "全局扩展脚本"];
  for (const name of extensions) await expect(button(page, name)).toBeVisible();
  await expect(page.getByLabel("订阅文件链接")).toBeEditable();
  await expect(library.locator(".profile-grid")).toHaveCount(0);
  const aligned = async () => {
    const empty = await geometry(library.locator(".panel-empty"));
    const first = await geometry(library.locator(".enhancement-card").first());
    const input = await geometry(page.locator(".profile-import-row"));
    expect(empty.x).toBe(input.x);
    closeGeometry(empty, first, 1, ["x", "width"]);
  };
  await aligned();
  const ready = await expectProfileSectionGaps(page);
  expect(ready.gaps).toHaveLength(2);
  await page.screenshot({ path: info.outputPath("empty-library.png"), scale: "css" });
  await capture(page, info, "empty-profile-ready");
  const primary = page.viewportSize();
  const secondary = { ...primary, width: isMobile ? 390 : 780 };
  await page.setViewportSize(secondary);
  await aligned();
  const secondaryReady = await expectProfileSectionGaps(page);
  expect(secondaryReady.gaps).toHaveLength(2);
  await page.setViewportSize(primary);

  drifted = true;
  await page.reload();
  await expect(page.locator(".profile-library-note")).toContainText(
    "当前内核配置与面板记录不一致。",
  );
  await expect(button(page, extensions[0])).toBeVisible();
  await expect(library.locator(".profile-grid")).toHaveCount(0);
  const withNote = await expectProfileSectionGaps(page);
  expect(withNote.gaps).toHaveLength(3);
  await capture(page, info, "empty-profile-note");
  await evidence(info, "empty-subscription-library", {
    viewport: primary,
    ready,
    withNote,
    secondary: { viewport: secondary, ready: secondaryReady },
  });
});

test("cached subscription inventory reserves the real cards and enhancement actions", async ({
  page,
  lab,
}, info) => {
  const isMobile = info.project.name === "mobile";
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 900 });
  const endpoint = await seedSubscriptionCards(page, lab);
  const loaded = page.waitForResponse(
    (response) => response.url() === lab.origin + endpoint && response.ok(),
  );
  await openPage(page, lab, "/");
  await loaded;
  const chunk = await pause(page, asset("Profiles"));
  const actions = page.locator(".enhancement-actions");
  try {
    await page.keyboard.press("Alt+3");
    await expect.poll(() => chunk.count).toBe(1);
    await expect(page.getByRole("heading", { name: "订阅", exact: true })).toBeVisible();
    const pending = page.locator('main [aria-busy="true"]').first();
    await expect(pending).toBeVisible();
    await expect(pending.locator("button, input, a[href]")).toHaveCount(0);
  } finally {
    await chunk.open();
  }
  const cards = page.locator("[data-profile-id]");
  await expect(cards.getByRole("heading", { level: 2 })).toHaveText(
    subscriptionCardStates.map((profile) => profile.name),
  );
  const [complete, local, partial, noReport, , localWithSource, overQuota] = await cards.all();
  await expect(complete.getByRole("progressbar", { name: "订阅流量用量" })).toHaveAttribute(
    "aria-valuenow",
    "50",
  );
  await expect(partial.locator("dd")).toHaveText(["未上报", /^4\s*GB$/]);
  await expect(partial.getByRole("progressbar")).toHaveCount(0);
  const emptyQuota = noReport.locator(cardContent).getByText("未提供流量额度", { exact: true });
  await expect(emptyQuota).toBeVisible();
  await expect(noReport.locator("dl")).toHaveCount(0);
  await expect(noReport.getByRole("progressbar")).toHaveCount(0);
  await expect(
    local
      .locator("header")
      .getByText(/^本地(?:配置)?$/)
      .filter({ visible: true }),
  ).toBeVisible();
  await expect(local.locator("dl")).toHaveCount(0);
  await expect(localWithSource.getByText("本地配置说明", { exact: true })).toBeVisible();
  const excess = overQuota.getByRole("progressbar", { name: "订阅流量用量" });
  await expect(excess).toHaveAttribute("aria-valuenow", "100");
  await expect(excess).toHaveAttribute("aria-valuetext", "150.0%");
  await expectReadableQuota(cards, 6);
  const ready = await Promise.all([actions.first(), actions.last()].map(geometry));
  await expect(page.locator("[data-runtime-source]")).toHaveCount(1);
  const readySpacing = await expectProfileSectionGaps(page);
  expect(readySpacing.gaps).toHaveLength(3);
  await evidence(info, "cached-profile-actions", {
    count: await cards.count(),
    actions: ready,
    spacing: { ready: readySpacing },
  });
});

for (const skin of ["flow", "classic"]) {
  test(`settings loading honors saved groups, visibility and row bounds in ${skin}`, async ({
    page,
    lab,
    isMobile,
  }, info) => {
    await seedSettings(page, lab, skin, isMobile, {
      settingsMenuOrder: ["advanced", "basics", "clash", "system"],
      hiddenSettingsItems: ["system", "hotkeys", "ports"],
    });
    await openPage(page, lab, "/");
    await expect(page.getByRole("link", { name: "订阅管理", exact: true })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    const chunk = await pause(page, asset("Settings"));
    const draft = await pause(page, "**/api/backends/primary/profile-settings");
    const groups = page.locator(".settings-grid .setting-group");
    const delay = groups.nth(2).locator("li").filter({ hasText: "统一延迟" });
    const dns = groups.nth(2).locator("li").filter({ hasText: "DNS 覆写" });
    const bounds = () =>
      Promise.all(
        [
          page.locator(".settings-search"),
          groups.nth(0),
          groups.nth(1),
          groups.nth(2),
          delay,
          dns,
        ].map(geometry),
      );
    let reading;
    try {
      await page.keyboard.press("Alt+8");
      await expect.poll(() => chunk.count).toBe(1);
      await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
      const pending = page.locator('main [aria-busy="true"]').first();
      await expect(pending).toBeVisible();
      await expect(pending.locator("button, input, a[href]")).toHaveCount(0);
      await chunk.open();
      await expect(loading(dns, "正在读取 DNS 覆写…")).toBeVisible();
      reading = await bounds();
    } finally {
      await chunk.open();
      await draft.open();
    }
    await expect(page.getByRole("searchbox", { name: "搜索设置" })).toBeEditable();
    const follow = delay.getByRole("combobox", { name: "统一延迟", exact: true });
    await expect(follow).toBeEnabled();
    await expect(follow).toHaveText("跟随订阅");
    await expect(delay.getByText("内核未报告", { exact: true })).toBeVisible();
    await expect(dns.getByRole("link", { name: "选择订阅" })).toBeVisible();
    const ready = await bounds();
    await evidence(info, `settings-configured-geometry-${skin}`, {
      viewport: page.viewportSize(),
      draft: reading.map((box, index) => closeGeometry(box, ready[index], 2)),
    });
  });
}

for (const [skin, theme] of cardThemes) {
  test(`the unlock directory reserves the complete responsive grid through chunk and data loading in ${skin}`, async ({
    page,
    lab,
  }, info) => {
    const isMobile = info.project.name === "mobile";
    await seedSettings(page, lab, skin, isMobile, { theme });
    const endpoint = "/api/backends/primary/unlock";
    const response = await page.request.get(lab.origin + endpoint, { headers: lab.sourceHeaders });
    expect(response.ok(), await response.text()).toBe(true);
    const items = await response.json();
    expect(items.length).toBeGreaterThan(6);
    const chunk = await pause(page, asset("Unlock")),
      data = await pause(page, `**${endpoint}`);
    const cards = page.locator(".unlock-card");
    await page.setViewportSize({ width: isMobile ? 320 : 780, height: 900 });
    let read;
    try {
      await page.goto(`${lab.origin}/unlock`, { waitUntil: "domcontentloaded" });
      await expect.poll(() => chunk.count).toBe(1);
      await expect(page.getByRole("heading", { name: "解锁测试", exact: true })).toBeVisible();
      const pending = page.locator('main [aria-busy="true"]').first();
      await expect(pending).toBeVisible();
      await expect(pending.locator("button, input, a[href]")).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await chunk.open();
      await expect.poll(() => data.count).toBe(1);
      await expect(cards).toHaveCount(items.length);
      await expect(cards.getByRole("button")).toHaveCount(0);
      await expect(cards.first().locator(cardMark)).toBeVisible();
      read = await cardPositions(cards);
    } finally {
      await chunk.open();
      await data.open();
    }
    await expect(page.locator(".unlock-card[data-service]")).toHaveCount(items.length);
    const ready = await cardPositions(cards);
    const readDelta = expectStableCards(read, ready, 2);
    const testAll = button(page, "测试全部");
    await expect(testAll).toBeInViewport({ ratio: 1 });
    await expectCardFits(page.locator(".unlock-page > header"), {
      title: "h1",
      feedback: 'a[href$="/issues"]',
      project: 'a[aria-label*="GitHub"]',
      settings: 'a[href="/settings"]',
      testAll: "button",
    });
    if (!isMobile) await page.setViewportSize({ width: 1200, height: 900 });
    const netflix = cards.filter({
      has: page.getByRole("heading", { name: "Netflix", exact: true }),
    });
    await expect(netflix.locator(".unlock-mark")).toBeVisible();
    await expect(netflix.locator("time")).toHaveCount(0);
    const retest = button(netflix, "测试 Netflix");
    const checked = {
      name: "Netflix",
      status: "Yes",
      region: "JP",
      check_time: "2026-12-05 12:34:00",
    };
    const requests = [];
    await page.route(`**${endpoint}`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: checked });
    });
    await retest.click();
    await expect(netflix.locator("time")).toHaveText(/2026[-/]12[-/]0?5 12:34:00/);
    await expect(netflix.locator(".unlock-status [data-slot=tag]")).toHaveText(["支持", "JP"]);
    await retest.click({ trial: true });
    const parts = {
      title: "h2",
      mark: cardMark,
      retest: ".unlock-retest",
      status: ".unlock-status [data-slot=tag]:first-child",
      region: ".unlock-status [data-slot=tag]:nth-child(2)",
      checkedAt: "time",
    };
    await expectCardFits(netflix, parts);
    if (!isMobile) {
      await page.setViewportSize({ width: 780, height: 900 });
      await expectCardFits(netflix, parts);
    }
    expect(requests).toEqual([{ name: checked.name }]);
    await capture(page, info, `unlock-resolved-${skin}`);
    await evidence(info, `unlock-directory-geometry-${skin}`, {
      count: items.length,
      readDelta,
    });
  });
}

for (const skin of ["flow", "classic"]) {
  test(`expanded preference skeleton keeps the last shortcut and tile list in place in ${skin}`, async ({
    page,
    lab,
    isMobile,
  }, info) => {
    await seedSettings(page, lab, skin, isMobile);
    const data = await pause(page, "**/api/settings");
    const panel = page.locator(".settings-detail-page [data-slot=panel]").first();
    async function positions(scope, shortcut) {
      const [parent, last, tiles] = await Promise.all(
        [panel, shortcut, scope.getByText("概览指标", { exact: true })].map(geometry),
      );
      return {
        shortcutTop: last.y - parent.y,
        tilesTop: tiles.y - parent.y,
        height: parent.height,
      };
    }
    let provisional;
    try {
      await page.goto(`${lab.origin}/settings?tab=preferences&section=hotkeys`, {
        waitUntil: "domcontentloaded",
      });
      const waiting = loading(page, "正在读取面板偏好…");
      await expect(waiting).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
      provisional = await positions(
        waiting,
        waiting.locator('[data-placeholder-field="Alt + 8"] .skeleton-block'),
      );
    } finally {
      await data.open();
    }
    const last = page.getByRole("combobox", { name: "Alt + 8", exact: true });
    await expect(last).toBeEnabled();
    const ready = await positions(panel, last);
    expect(Math.abs(provisional.shortcutTop - ready.shortcutTop)).toBeLessThanOrEqual(3);
    expect(Math.abs(provisional.tilesTop - ready.tilesTop)).toBeLessThanOrEqual(3);
    expect(Math.abs(provisional.height - ready.height)).toBeLessThanOrEqual(5);
    await evidence(info, `expanded-preference-geometry-${skin}`, {
      viewport: page.viewportSize(),
      waiting: provisional,
      ready,
    });
  });
}

for (const [skin, theme] of cardThemes) {
  test(`subscription route chunk and slow profile read reuse the live card grid in ${skin}`, async ({
    page,
    lab,
  }, info) => {
    const isMobile = info.project.name === "mobile";
    await seedSettings(page, lab, skin, isMobile, { theme });
    await seedProfiles(page, lab, 3);
    const endpoint = "/api/backends/primary/profiles";
    const response = await page.request.get(lab.origin + endpoint, { headers: lab.sourceHeaders });
    expect(response.ok(), await response.text()).toBe(true);
    const [first, ...remaining] = await response.json();
    const selected = {
      ...first,
      name: profileName,
      remote: true,
      host: "fixture.invalid",
      autoUpdate: false,
      usage: { upload: 1073741824, download: 5368709120, total: 17179869184, expire: 1806537600 },
    };
    await page.route("**/api/backends/primary/state", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          profile: selected.id,
          syncStatus: "in-sync",
          hasBaseline: true,
          pendingChanges: false,
        },
      });
    });
    const writes = mutations(page);
    await page.setViewportSize({ width: isMobile ? 320 : 780, height: 900 });
    const chunk = await pause(page, asset("Profiles"));
    const remote = { ...remaining[0], remote: true, host: "no-quota.fixture.invalid" };
    const local = remaining[1];
    const list = await pause(page, `**${endpoint}`, { json: [selected, remote, local] });
    const cards = page.locator("[data-profile-id]");
    const content = page.locator(".profile-library");
    const rest = loading(content, "正在读取订阅列表…");
    const grid = content.locator(".profile-grid .profile-card, .enhancement-card");
    let restCards;
    try {
      await page.goto(`${lab.origin}/profile`, { waitUntil: "domcontentloaded" });
      await expect.poll(() => chunk.count).toBe(1);
      await expect(page.getByRole("heading", { name: "订阅", exact: true })).toBeVisible();
      const pending = page.locator('main [aria-busy="true"]').first();
      await expect(pending).toBeVisible();
      await expect(pending.locator("button, input, a[href]")).toHaveCount(0);
      await expect(cards).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await capture(page, info, `profile-route-${skin}`);
      await chunk.open();
      await expect.poll(() => list.count).toBeGreaterThan(0);
      await expect(button(page, "新建")).toBeEnabled();
      await expect(page.getByLabel("订阅文件链接")).toBeEditable();
      await expect(cards).toHaveCount(0);
      await expect(rest.locator(".profile-card")).toHaveCount(3);
      await expect(rest.locator(cardFooter)).toHaveCount(3);
      await expect(rest.getByRole("button")).toHaveCount(0);
      restCards = await cardPositions(grid);
      await capture(page, info, `profile-rest-${skin}`);
    } finally {
      await chunk.open();
      await list.open();
    }
    await expect(cards).toHaveCount(3);
    await expect(rest).toHaveCount(0);
    const active = cards.filter({ has: button(page, profileName) });
    const header = active.locator("header");
    const detail = active.locator(cardContent);
    const footer = active.locator(cardFooter);
    const profileType = header.getByText(/^远程(?:配置)?$/).filter({ visible: true });
    const source = header.getByText(selected.host);
    const activeBadge = footer.getByText("使用中", { exact: true });
    const percent = detail.getByText("37.5%", { exact: true });
    await expect(button(active, profileName)).toHaveAttribute("aria-pressed", "true");
    await expect(profileType).toBeVisible();
    await expect(activeBadge).toBeVisible();
    await expect(source).toBeVisible();
    await expect(detail.getByText(/^远程(?:配置)?$/)).toHaveCount(0);
    await expect(active.locator("dt")).toHaveText(["已用", "总量"]);
    await expect(active.locator("dd")).toHaveText([/^6\s*GB$/, /^16\s*GB$/]);
    const progress = detail.getByRole("progressbar", { name: "订阅流量用量" });
    await expect(progress).toHaveAttribute("aria-valuenow", "37.5");
    await expect(progress).toHaveAttribute("aria-valuetext", "37.5%");
    await expect(percent).toBeVisible();
    await expect(footer.getByText("到期 2027-04-01", { exact: true })).toBeVisible();
    await expect(
      footer.getByRole("button", { name: `拖动 ${profileName}`, exact: true }),
    ).toBeVisible();
    await expect(cards.nth(1).locator("header").getByText(remote.host)).toBeVisible();
    await expect(
      cards.nth(1).locator(cardContent).getByText("未提供流量额度", { exact: true }),
    ).toBeVisible();
    await expect(cards.nth(1).getByRole("progressbar")).toHaveCount(0);
    await expect(
      cards
        .nth(2)
        .locator("header")
        .getByText(/^本地(?:配置)?$/)
        .filter({ visible: true }),
    ).toBeVisible();
    await expect(cards.nth(2).locator("dl")).toHaveCount(0);
    const extensions = content.locator(".enhancement-card");
    await expect(extensions).toHaveCount(2);
    const ready = await cardPositions(grid);
    const restToReady = expectStableCards(restCards, ready, 1);
    await capture(page, info, `profile-ready-${skin}`);
    for (const width of isMobile ? [320] : [780, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await button(active, profileName).click({ trial: true });
      await button(active, `刷新 ${profileName}`).click({ trial: true });
      await expectReadableQuota(active, 2);
      await expectCardFits(active, {
        icon: `header ${cardMark}`,
        title: "header .profile-title-action",
        source: "header .profile-meta",
        quota: "dl",
        progress: '[role="progressbar"]',
        badge: `${cardFooter} .profile-active`,
        refresh: ".profile-refresh",
        menu: ".profile-touch-menu",
        drag: ".profile-grip",
        update: ".profile-timestamp",
        date: ".profile-date",
      });
      for (const extension of await extensions.all()) {
        await expectCardFits(extension, {
          title: ".profile-title-action",
          description: ".enhancement-name small",
          mark: ".enhancement-glyph",
          badge: "[data-slot=tag]",
          actions: ".enhancement-actions",
        });
      }
    }
    const update = footer.getByRole("button", { name: /^更新于 / });
    await update.click();
    await expect(button(footer, "自动更新已禁用")).toHaveAttribute("aria-pressed", "true");
    await button(footer, "自动更新已禁用").click();
    await expect(update).toHaveAttribute("aria-pressed", "false");
    await button(active, `${profileName} 菜单`).click();
    await expect(
      page.getByRole("menu").getByRole("menuitem", { name: "更新", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    expect(writes).toEqual([]);
    await evidence(info, `skeleton-subscription-grid-${skin}`, {
      restToReady,
      writes,
    });
  });
}

test("preferences and source form keep their field geometry and never expose drafts after a failed read", async ({
  page,
  lab,
}, info) => {
  const writes = mutations(page);
  const chunk = await pause(page, asset("Preferences"));
  const failed = await pause(page, "**/api/settings", { error: "测试：偏好暂不可读" });
  const placeholder = (root, label) =>
    root.locator(`[data-placeholder-field="${label}"] .skeleton-block`);
  const readiness = page.getByLabel("日志保留条数", { exact: true });
  let chunkField, waitingField;
  try {
    await page.goto(`${lab.origin}/settings?tab=preferences`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => chunk.count).toBe(1);
    const suspended = loading(page, "正在读取设置…");
    chunkField = await geometry(placeholder(suspended, "日志保留条数"));
    await expect(button(page, "返回设置")).toBeVisible();
    await expect(readiness).toHaveCount(0);
    await chunk.open();
    const pending = loading(page, "正在读取面板偏好…");
    await expect.poll(() => failed.count).toBeGreaterThan(0);
    waitingField = await geometry(placeholder(pending, "日志保留条数"));
    await expect(button(page, "保存设置")).toHaveCount(0);
    await expect(page.getByText("从托管 URL 导入设置", { exact: true })).toHaveCount(0);
    await expect(page.getByText("个性化与快捷键", { exact: true })).toHaveCount(0);
    await capture(page, info, "preferences-rest");
  } finally {
    await chunk.open();
  }
  try {
    const reply = page.waitForResponse(
      (response) => response.url() === `${lab.origin}/api/settings` && response.status() === 503,
    );
    await failed.open();
    await reply;
    const error = page.getByRole("alert").filter({ hasText: "测试：偏好暂不可读" });
    await expect(error.first()).toBeVisible();
    await expect(readiness).toHaveCount(0);
    await expect(loading(page, "正在读取面板偏好…")).toHaveCount(0);
    await expect(button(page, "保存设置")).toHaveCount(0);
    await button(page, "重新读取设置").click();
  } finally {
    await failed.open();
  }
  await expect(readiness).toBeEditable();
  await expect(button(page, "从托管 URL 导入设置")).toBeEnabled();
  const preference = closeGeometry(waitingField, await geometry(readiness), 3);
  const chunkToRead = closeGeometry(chunkField, waitingField, 3);
  await capture(page, info, "preferences-ready");
  const workspace = await pause(page, "**/api/workspace");
  const host = page.getByLabel("可信源主机", { exact: true });
  let workspaceField;
  try {
    await openPage(page, lab, "/settings?tab=backends&section=sources");
    const source = loading(page, "正在读取订阅源设置…");
    await expect.poll(() => workspace.count).toBeGreaterThan(0);
    workspaceField = await geometry(placeholder(source, "可信源主机"));
    await expect(host).toHaveCount(0);
    await expect(button(page, "保存订阅源设置")).toHaveCount(0);
    await expect(page.getByText("允许内网订阅源", { exact: true })).toHaveCount(0);
  } finally {
    await workspace.open();
  }
  await expect(host).toBeEditable();
  const sourceForm = closeGeometry(workspaceField, await geometry(host), 5, [
    "x",
    "width",
    "height",
  ]);
  expect(writes).toEqual([]);
  await evidence(info, "skeleton-settings-forms", {
    viewport: page.viewportSize(),
    chunkToRead,
    preference,
    sourceForm,
    failedReadExposedNoDraft: true,
    writes,
  });
});

test("theme and hotkey preference deep links show the personalization controls during and after loading", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const chunk = await pause(page, asset("Preferences"));
  try {
    await page.goto(`${lab.origin}/settings?tab=preferences&section=theme`, {
      waitUntil: "domcontentloaded",
    });
    await expect.poll(() => chunk.count).toBe(1);
    const pending = loading(page, "正在读取设置…");
    await expect(pending.locator('[data-placeholder-field="界面字体"]')).toBeVisible();
    await expect(pending.getByText("强调色", { exact: true })).toBeVisible();
  } finally {
    await chunk.open();
  }
  const personalization = button(page, "个性化与快捷键");
  await expect(personalization).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("combobox", { name: "界面字体" })).toBeFocused();
  await expect(button(page, "强调色")).toBeVisible();

  await openPage(page, lab, "/settings?tab=preferences&section=hotkeys");
  await expect(personalization).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("checkbox", { name: "启用键盘快捷键" })).toBeFocused();
});

test("profile form chunk and Monaco document read/chunk keep their own dialog geometry", async ({
  page,
  lab,
}, info) => {
  const writes = mutations(page);
  await openPage(page, lab, "/profile");
  const profileForm = await pause(page, /\/assets\/(?:profile-viewer|ProfileViewer)-[^/]+\.js$/);
  const dialog = page.getByRole("dialog");
  let formBox, formPaper;
  try {
    await button(page, "新建").click();
    await expect.poll(() => profileForm.count).toBe(1);
    formBox = await geometry(dialog);
    formPaper = await dialog.elementHandle();
    const form = loading(dialog, "正在读取新建配置…");
    await expect(form.locator(".profile-field-placeholder")).toHaveCount(5);
    await expect(button(dialog, "保存")).toHaveCount(0);
  } finally {
    await profileForm.open();
  }
  await expect(dialog.getByLabel("名称", { exact: true })).toBeEditable();
  expect(await formPaper.evaluate((node) => node.isConnected)).toBe(true);
  const newForm = closeGeometry(formBox, await geometry(dialog), 3);
  await button(dialog, "取消").click();
  const document = await pause(page, "**/api/backends/primary/documents/global/merge");
  const monaco = await pause(page, asset("ConfigCode"));
  const surface = dialog.locator(".code-surface");
  let read, code, initialPaper, documentPaper;
  try {
    const merge = button(page, "全局扩展覆写配置");
    if (info.project.name === "mobile") await merge.tap();
    else await merge.dblclick();
    await expect.poll(() => document.count).toBe(1);
    await expect(loading(dialog, "正在读取全局扩展覆写配置…")).toBeVisible();
    await expect(dialog.getByRole("note")).toContainText("对面板发布的所有订阅生效");
    await expect(button(dialog, "保存")).toHaveCount(0);
    read = await geometry(surface);
    initialPaper = await geometry(dialog);
    documentPaper = await dialog.elementHandle();
    await capture(page, info, "editor-rest");
    await document.open();
    await expect.poll(() => monaco.count).toBe(1);
    await expect(loading(dialog, "正在加载编辑器…")).toBeVisible();
    await expect(button(dialog, "保存")).toBeDisabled();
    code = await geometry(surface);
    await capture(page, info, "editor-asset");
  } finally {
    await document.open();
    await monaco.open();
  }
  await expect(dialog.locator(".monaco-editor")).toBeVisible();
  await expect(loading(dialog, "正在加载编辑器…")).toHaveCount(0);
  const editor = await geometry(dialog.locator(".monaco-editor"));
  const loadedPaper = await geometry(dialog);
  expect(await documentPaper.evaluate((node) => node.isConnected)).toBe(true);
  const restToChunk = closeGeometry(read, code, 4);
  const chunkToEditor = closeGeometry(code, editor, 3);
  const dialogPaper = closeGeometry(initialPaper, loadedPaper, 3);
  await capture(page, info, "editor-ready");
  expect(writes).toEqual([]);
  await evidence(info, "skeleton-editor-geometry", {
    viewport: page.viewportSize(),
    newForm,
    dialogPaper,
    restToChunk,
    chunkToEditor,
    writes,
  });
});

test("backup chunk and slow records preserve the form regions and filename row layout", async ({
  page,
  lab,
}, info) => {
  for (let index = 0; index < 3; index++) {
    const backup = await page.request.post(`${lab.origin}/api/backends/primary/backups`, {
      headers: lab.sourceHeaders,
    });
    expect(backup.ok(), await backup.text()).toBe(true);
  }
  await openPage(page, lab, "/settings");
  const writes = mutations(page);
  const chunk = await pause(page, asset("Backups"));
  const settings = page.getByRole("dialog", { name: "备份设置", exact: true });
  const automatic = settings.getByRole("region", { name: "自动备份", exact: true });
  let beforeAutomatic;
  try {
    await button(page, "备份设置").click();
    await expect.poll(() => chunk.count).toBe(1);
    await expect(loading(settings, "正在读取备份设置…")).toBeVisible();
    await expect(button(settings, "查看记录")).toHaveCount(0);
    beforeAutomatic = await geometry(automatic);
    await capture(page, info, "backups-chunk");
  } finally {
    await chunk.open();
  }
  await expect(automatic.getByRole("switch", { name: "启用定时备份", exact: true })).toBeEnabled();
  const automaticRegion = closeGeometry(beforeAutomatic, await geometry(automatic), 5, [
    "width",
    "height",
  ]);
  const records = await pause(page, "**/api/backends/primary/backups");
  const history = page.getByRole("dialog", { name: "备份记录", exact: true });
  const list = history.getByRole("list", { name: "备份文件", exact: true });
  let placeholderRow;
  try {
    await button(
      settings.getByRole("region", { name: "本地备份", exact: true }),
      "查看记录",
    ).click();
    await expect.poll(() => records.count).toBeGreaterThan(0);
    await expect(loading(history, "正在读取备份记录…")).toBeVisible();
    await expect(history.getByText("暂无备份记录", { exact: true })).toHaveCount(0);
    await expect(button(history, "恢复备份")).toHaveCount(0);
    const placeholder = list.locator("[data-backup-placeholder]");
    await expect(placeholder).toHaveCount(3);
    placeholderRow = await geometry(placeholder.first());
    await capture(page, info, "backup-history-rest");
  } finally {
    await records.open();
  }
  await expect(button(history, "恢复备份")).toHaveCount(3);
  await expect(loading(history, "正在读取备份记录…")).toHaveCount(0);
  const item = closeGeometry(
    placeholderRow,
    await geometry(
      list
        .getByRole("listitem")
        .filter({ has: button(page, "恢复备份") })
        .first(),
    ),
    10,
    ["width", "height"],
  );
  await capture(page, info, "backup-history-ready");
  expect(writes).toEqual([]);
  await evidence(info, "skeleton-backup-geometry", {
    viewport: page.viewportSize(),
    automaticRegion,
    item,
    writes,
  });
});

test("profile dialogs keep scroll in the form body and filters above the node list", async ({
  page,
  lab,
}, info) => {
  const mobile = info.project.name === "mobile";
  await page.setViewportSize({ width: mobile ? 320 : 1440, height: mobile ? 620 : 640 });
  await seedProfiles(page, lab, 1);
  await openPage(page, lab, "/profile");
  await button(page, "新建").click();
  const dialog = page.getByRole("dialog"),
    url = dialog.getByLabel("订阅链接", { exact: true });
  await url.fill(`https://fixture.invalid/${"abcdefghij".repeat(80)}`);
  const form = await dialog.evaluate(async (paper) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const body = paper.querySelector("form").closest("[data-slot=scroll-area-viewport]");
    const footer = paper.querySelector("[data-slot=dialog-footer]");
    const before = footer.getBoundingClientRect().top;
    body.scrollTop = body.scrollHeight;
    return {
      scrolls: body.scrollTop > 0,
      paperOverflow: paper.scrollHeight - paper.clientHeight,
      footerShift: footer.getBoundingClientRect().top - before,
    };
  });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(form.scrolls).toBe(true);
  expect(form.paperOverflow, JSON.stringify(form)).toBeLessThanOrEqual(1);
  expect(form.footerShift).toBe(0);
  await capture(page, info, "subscription-dialog");
  await button(dialog, "取消").click();
  await button(page, "骨架夹具订阅 1 菜单").click();
  await page.getByRole("menuitem", { name: "编辑节点", exact: true }).click();
  const filter = dialog.locator(".panel-filter"),
    list = dialog.getByRole("list", { name: "配置条目" });
  await expect(list).toBeVisible();
  const [control, results] = await Promise.all([geometry(filter), geometry(list)]);
  expect(results.y).toBeGreaterThan(control.y + control.height);
  await expect(list).toBeInViewport();
  await capture(page, info, "node-dialog");
  await button(dialog, "取消").click();
  await evidence(info, "profile-dialog-surfaces", { form, control, results });
});
