import { evidence, expect, openPage, test } from "./fixture.mjs";

const widths = [1440, 960, 360];
const viewport = (page, width) => page.setViewportSize({ width, height: width < 600 ? 800 : 900 });
const dimensions = (locator) =>
  locator.evaluate((node) => ({
    viewport: node.clientWidth,
    content: node.scrollWidth,
  }));

test("long replay data stays inside the home and unlock cards; settings groups start below the header", async ({
  page,
  lab,
}, info) => {
  const observations = {},
    names = lab.replay.proxies,
    member = "LongNode".repeat(20);
  names[member] = { ...names["Replay A"], name: member };
  Object.assign(names.LAB, { now: member, all: [member, "DIRECT"] });
  const scroll = page.locator(".page-scroll"),
    header = page.locator("main .page-shell > header");

  const card = page.locator('.home-grid [data-slot="panel"]').filter({
    has: page.getByRole("heading", { name: "当前节点", exact: true }),
  });
  const title = page.getByRole("heading", { name: "流量统计", exact: true });
  for (const width of widths) {
    await viewport(page, width);
    await openPage(page, lab, "/");
    await expect(page.getByRole("combobox", { name: /^节点/ })).toContainText(member);
    await expect(title).toBeVisible();
    const [home, node, trafficTitle] = await Promise.all([scroll, card, title].map(dimensions));
    observations[width] = { home, node, trafficTitle };
    for (const [part, measured] of Object.entries(observations[width]))
      expect
        .soft(
          measured.content - measured.viewport,
          `${width}px: ${part} is clipped or forces horizontal scrolling`,
        )
        .toBeLessThanOrEqual(1);
  }

  const groups = page.locator(".settings-grid"),
    search = page.getByRole("searchbox", { name: "搜索设置" });
  for (const width of widths) {
    await viewport(page, width);
    await openPage(page, lab, "/settings");
    await expect(groups.getByText("系统设置", { exact: true })).toBeVisible();
    await expect(search).toBeVisible();
    await expect(page.locator("[data-loading-kind]")).toHaveCount(0);
    const [head, body, inputField, searchRow] = await Promise.all(
      [header, groups, page.locator(".settings-search"), page.locator(".settings-search-row")].map(
        (locator) => locator.boundingBox(),
      ),
    );
    const gap = body.y - (head.y + head.height);
    observations[width].settingsGap = gap;
    expect
      .soft(searchRow.y - (head.y + head.height), `${width}px: search follows the title`)
      .toBeGreaterThanOrEqual(0);
    expect
      .soft(
        inputField.width / searchRow.width,
        `${width}px: search takes the row except the customize action`,
      )
      .toBeGreaterThan(0.7);
    expect
      .soft(
        body.y - (searchRow.y + searchRow.height),
        `${width}px: settings groups follow the search row`,
      )
      .toBeGreaterThan(0);
  }

  const reason =
    "The selected resolver returned an unexpected response while looking up the service availability in this region.";
  let posts = 0;
  await page.route("**/api/backends/primary/unlock", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const { name } = route.request().postDataJSON();
    posts++;
    return route.fulfill({
      json: {
        name,
        status: `Failed (${reason})`,
        region: "US",
        check_time: "12:00",
      },
    });
  });
  const message = page.getByText(reason, { exact: false });
  for (const width of widths) {
    await viewport(page, width);
    await openPage(page, lab, "/unlock");
    if (!posts) await page.getByRole("button", { name: "测试 Netflix", exact: true }).click();
    await expect(message).toBeVisible();
    const result = await message.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect(),
        box = node.getBoundingClientRect();
      return {
        viewport: node.clientWidth,
        content: node.scrollWidth,
        lines: new Set([...range.getClientRects()].map((rect) => Math.round(rect.y))).size,
        bottomOverflow: Math.max(0, text.bottom - box.bottom),
      };
    });
    observations[width].unlockResult = result;
    expect
      .soft(result.content - result.viewport, `${width}px: full result fits across the card`)
      .toBeLessThanOrEqual(1);
    expect.soft(result.lines, `${width}px: long result wraps`).toBeGreaterThan(1);
    expect
      .soft(result.bottomOverflow, `${width}px: last result line is visible`)
      .toBeLessThanOrEqual(1);
  }
  expect(posts).toBe(1);
  await evidence(info, "home-settings-layout", {
    widths,
    replayMemberLength: member.length,
    locallyAnsweredUnlockPosts: posts,
    observations,
  });
});

test("paired home cards align at both edges and keep controls above normal padding", async ({
  page,
  lab,
}, info) => {
  const profile = "LongSubscription".repeat(10);
  const group = "Layout test group";
  const member = "LongNode".repeat(20);
  const nodes = lab.replay.proxies;
  nodes[group] = {
    ...nodes.LAB,
    name: group,
    now: member,
    all: [member, "DIRECT"],
  };
  nodes[member] = { ...nodes["Replay A"], name: member };
  const chunk = Promise.withResolvers();
  await page.route("**/api/backends/primary/tun", (route) =>
    route.fulfill({
      json: {
        availability: "blocked",
        enabled: false,
        message: "Mihomo 容器缺少 /dev/net/tun 设备和 NET_ADMIN 权限，无法开启。",
      },
    }),
  );
  await page.route(/\/assets\/Overview-[\w-]+\.js$/, async (route) => {
    await chunk.promise;
    await route.continue();
  });
  await page.route("**/api/backends/primary/state", (route) =>
    route.fulfill({
      json: {
        profile: "layout-fixture",
        group,
        hops: [],
        previous: "",
        applied: "",
        version: "fixture",
        syncStatus: "in-sync",
        hasBaseline: true,
        pendingChanges: false,
      },
    }),
  );
  await page.route("**/api/backends/primary/profiles", (route) =>
    route.fulfill({
      json: [
        {
          id: "layout-fixture",
          name: profile,
          home: "https://subscription.example.invalid/",
          host: "example.test",
          remote: true,
          usage: { upload: 1024, download: 2048, total: 8192, expire: 1893456000 },
          updated: "2026-11-01T12:00:00Z",
          nodes: [member],
          groups: [group],
          interval: 1440,
          status: "ok",
        },
      ],
    }),
  );

  const grid = page.locator(".home-grid");
  const headingOrder = [
    "配置订阅",
    "当前节点",
    "网络设置",
    "代理模式",
    "流量统计",
    "网站测试",
    "IP 信息",
    "Clash 信息",
    "系统信息",
  ];
  const measurements = {};
  const layouts = [
    { width: 1160, paired: true, compact: false },
    { width: 1440, paired: true, compact: false },
    { width: 960, paired: false, compact: false },
    { width: 360, paired: false, compact: true },
  ];

  async function checkLayout(phase) {
    await expect(grid.locator('[data-slot="panel-heading"] h2')).toHaveText(headingOrder);
    measurements[phase] = {};
    for (const { width, paired, compact } of layouts) {
      await viewport(page, width);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const geometry = await grid.evaluate((element) => {
        const rect = (node) => {
          const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
          return { x, y, width, height, right, bottom };
        };
        const cards = [...element.querySelectorAll('[data-slot="panel"]')];
        const [profileCard, nodeCard] = cards;
        const fields = nodeCard.querySelector(".home-node-fields");
        const progress = profileCard.querySelector(".home-profile-progress");
        const extraBottomSpace = (card, content) => {
          const body = card.querySelector('[data-slot="panel-body"]');
          const padding = parseFloat(getComputedStyle(body).paddingBottom);
          const border = parseFloat(getComputedStyle(card).borderBottomWidth);
          return rect(card).bottom - rect(content).bottom - padding - border;
        };
        return {
          grid: rect(element),
          cards: cards.map(rect),
          nodeControls: rect(fields),
          quota: rect(progress),
          facts: [...cards[0].querySelectorAll(".home-profile-facts > div")].map(rect),
          fields: [...fields.children].map(rect),
          overflow: element.scrollWidth - element.clientWidth,
          emptyBelowFields: extraBottomSpace(nodeCard, fields),
          emptyBelowProgress: extraBottomSpace(profileCard, progress),
        };
      });
      measurements[phase][width] = geometry;
      const [subscription, node, network, , traffic, website] = geometry.cards;
      const label = `${phase} at ${width}px`;
      expect.soft(geometry.overflow, label).toBeLessThanOrEqual(1);
      expect
        .soft(
          Math.abs(geometry.emptyBelowFields),
          `${label} node controls sit above normal card padding`,
        )
        .toBeLessThanOrEqual(2);
      expect
        .soft(traffic.width, `${label} traffic spans the dashboard`)
        .toBeCloseTo(geometry.grid.width, 0);
      expect
        .soft(website.y, `${label} website tests follow traffic`)
        .toBeGreaterThanOrEqual(traffic.bottom);
      if (!compact) {
        const [source, updated, quota, expiry] = geometry.facts;
        const [groupField, nodeField] = geometry.fields;
        expect
          .soft(updated.y, `${label} source and update time share a row`)
          .toBeCloseTo(source.y, 0);
        expect.soft(expiry.y, `${label} quota and expiry share a row`).toBeCloseTo(quota.y, 0);
        expect
          .soft(nodeField.y, `${label} group and node controls share a row`)
          .toBeCloseTo(groupField.y, 0);
      } else {
        for (const rows of [geometry.facts, geometry.fields]) {
          for (const [index, row] of rows.entries()) {
            if (index)
              expect
                .soft(row.y, `${label} card details stack`)
                .toBeGreaterThanOrEqual(rows[index - 1].bottom);
          }
        }
      }
      if (paired) {
        expect
          .soft(node.y, `${label} subscription and node share a top edge`)
          .toBeCloseTo(subscription.y, 0);
        expect
          .soft(node.bottom, `${label} subscription and node share a bottom edge`)
          .toBeCloseTo(subscription.bottom, 0);
        expect
          .soft(node.x, `${label} node starts to the right of subscription`)
          .toBeGreaterThanOrEqual(subscription.right);
        expect
          .soft(network.y, `${label} network settings follow the first row`)
          .toBeGreaterThanOrEqual(Math.max(subscription.bottom, node.bottom));
      } else {
        expect
          .soft(
            Math.abs(geometry.emptyBelowProgress),
            `${label} the subscription card also has its natural height`,
          )
          .toBeLessThanOrEqual(2);
        for (const [index, card] of geometry.cards.entries()) {
          expect.soft(card.width, label).toBeCloseTo(geometry.grid.width, 0);
          if (index)
            expect.soft(card.y, label).toBeGreaterThanOrEqual(geometry.cards[index - 1].bottom);
        }
      }
    }
  }

  try {
    await viewport(page, layouts[0].width);
    await page.goto(lab.origin, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
    await expect(page.locator('main [aria-busy="true"]').first()).toBeVisible();
    await expect(
      page.locator('main [aria-busy="true"] button, main [aria-busy="true"] input'),
    ).toHaveCount(0);

    chunk.resolve();
    await expect(page.locator(".home-profile-summary")).toContainText(profile);
    await expect(page.getByRole("progressbar", { name: "订阅用量" })).toBeVisible();
    const groupControl = page.getByRole("combobox", { name: /^代理组/ });
    await expect(groupControl).toContainText(group);
    const nodeControl = page.getByRole("combobox", { name: /^节点/ });
    await expect(nodeControl).toContainText(member);
    await expect(grid.locator(".home-site-handle img").first()).toBeAttached();
    await checkLayout("ready");
    for (const control of [
      page.getByRole("link", { name: "订阅管理", exact: true }),
      groupControl,
      nodeControl,
    ]) {
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await nodeControl.click();
    await expect(page.getByRole("option", { name: "DIRECT", exact: true })).toBeVisible();
    await evidence(info, "home-card-layout", { measurements });
  } finally {
    chunk.resolve();
  }
});

test("en-US 360px Active Proxy heading does not truncate and update/unlock details stay free of Chinese", async ({
  page,
  lab,
}) => {
  const settingsRes = await page.request.put(`${lab.origin}/api/settings`, {
    data: { language: "en-US" },
  });
  expect(settingsRes.ok()).toBe(true);
  await page.setViewportSize({ width: 360, height: 800 });
  await openPage(page, lab, "/");
  const activeProxyHeading = page.getByRole("heading", { name: "Active Proxy", exact: true });
  await expect(activeProxyHeading).toBeVisible();
  const headingFit = await activeProxyHeading.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(headingFit.scrollWidth).toBeLessThanOrEqual(headingFit.clientWidth + 1);

  await page.route("**/api/backends/primary/unlock", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    return route.fulfill({
      json: {
        name: "Netflix",
        status: "Failed (CDN Probe Timeout)",
        region: "",
        check_time: "12:00",
      },
    });
  });
  await openPage(page, lab, "/unlock");
  await page.getByRole("button", { name: "Test Netflix", exact: true }).click();
  const unlockCard = page.locator('.unlock-card[data-service="Netflix"]');
  await expect(unlockCard).toContainText("CDN Probe Timeout");
  const unlockText = await unlockCard.textContent();
  expect(unlockText).not.toMatch(/[\u4e00-\u9fff]/);

  let failedOperation = null;
  await page.route(/\/api\/system\/update(?:\/status)?(?:\?|$)/, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/status")) {
      return route.fulfill({
        json: {
          ...(failedOperation ? { operation: failedOperation } : {}),
          rollbackVersions: [],
        },
      });
    }
    return route.fulfill({
      json: {
        currentVersion: "v0.1.0",
        latestVersion: "v0.1.1",
        channel: "stable",
        hasUpdate: true,
        checkSucceeded: false,
        deployment: "native",
        updateMode: "native-manual",
        restartMode: "manual",
        updateSupported: false,
        unsupportedReason: "应用内自更新未启用（HOPRISM_SELF_UPDATE_ENABLED=false）",
        unsupportedReasonCode: "SELF_UPDATE_DISABLED",
        unsupportedReasonEn: "In-app self-update is disabled (HOPRISM_SELF_UPDATE_ENABLED=false).",
        warning: "访问 GitHub Release 受限，请稍后重试",
        warningCode: "CHECK_RATE_LIMITED",
        warningEn: "GitHub Release access was rate-limited or unauthorized; retry later.",
        cached: true,
        lastCheckedAt: "2026-12-14T10:00:00Z",
        build: {
          version: "v0.1.0",
          commit: "1234567",
          buildTime: "2026-12-14T00:00:00Z",
          buildType: "release",
          platform: "linux",
          arch: "amd64",
        },
      },
    });
  });

  const openVersionDialog = async () => {
    await openPage(page, lab, "/settings");
    const trigger = page.locator("main").getByRole("button", { name: "Version & Updates" });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
  };

  await openVersionDialog();
  const dialog = page.getByRole("dialog", { name: "Version & Updates" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("HOPRISM_SELF_UPDATE_ENABLED=false");
  expect(await dialog.textContent()).not.toMatch(/[\u4e00-\u9fff]/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  failedOperation = {
    id: "op-checksum",
    action: "update",
    status: "failed",
    stage: "verifying",
    currentVersion: "v0.1.0",
    targetVersion: "v0.1.1",
    startedAt: "2026-12-14T10:00:00Z",
    updatedAt: "2026-12-14T10:00:01Z",
    finishedAt: "2026-12-14T10:00:01Z",
    needsRestart: false,
    error: {
      code: "UPDATE_CHECKSUM_MISMATCH",
      message: "安装包校验和不匹配",
      enMessage: "Checksum mismatch.",
      params: { asset: "hoprism_0.1.1_linux_amd64.tar.gz" },
    },
  };
  await openVersionDialog();
  await expect(dialog).toBeVisible();
  const errorNotice = dialog.locator('[data-slot="notice"][data-tone="error"]');
  await expect(errorNotice).toContainText("failed SHA-256 verification");
  await expect(errorNotice).toContainText("hoprism_0.1.1_linux_amd64.tar.gz");
  expect(await errorNotice.textContent()).not.toMatch(/proxy settings/i);
  expect(await dialog.textContent()).not.toMatch(/[\u4e00-\u9fff]/);
});

test("a rejected automatic restart keeps the staged version and shows manual container instructions", async ({
  page,
  lab,
}) => {
  let restartMode = "automatic";
  let submissions = 0;
  await page.route(/\/api\/system\/update(?:\/(?:status|restart))?(\?|$)/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/restart")) {
      submissions++;
      restartMode = "manual";
      return route.fulfill({
        status: 400,
        json: { code: "SYSTEM_RESTART_MANUAL_REQUIRED", detail: "Manual restart required" },
      });
    }
    if (path.endsWith("/status")) {
      return route.fulfill({
        json: {
          operation: {
            action: "rollback",
            status: "succeeded",
            stage: "restart-pending",
            currentVersion: "v0.2.0",
            targetVersion: "v0.1.0",
            needsRestart: true,
          },
          rollbackVersions: [],
        },
      });
    }
    return route.fulfill({
      json: {
        currentVersion: "v0.2.0",
        deployment: "container",
        restartMode,
        checkSucceeded: true,
        updateSupported: true,
        build: { buildType: "release", platform: "linux", arch: "amd64" },
      },
    });
  });
  await openPage(page, lab, "/settings");
  await page.locator("main").getByRole("button", { name: "版本与更新" }).click();
  const dialog = page.getByRole("dialog", { name: "版本与更新" });
  const restart = dialog.getByRole("button", { name: "立即重启生效" });
  await expect(dialog).toContainText("重启后将回滚到 v0.1.0");
  await restart.click();
  await expect(dialog).toContainText("未启用自动重启");
  await expect(dialog).toContainText("请在宿主机上重启 Hoprism 容器");
  await expect(dialog).toContainText("重启后将回滚到 v0.1.0");
  await expect(restart).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "刷新页面" })).toBeVisible();
  expect(submissions).toBe(1);
});

test("SystemUpdateDialog fits within 320px and 360px viewports without clipping Notice borders or text", async ({
  page,
  lab,
}) => {
  await page.route(/\/api\/system\/update(?:\/status)?(?:\?|$)/, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/status")) {
      return route.fulfill({ json: { rollbackVersions: [] } });
    }
    return route.fulfill({
      json: {
        currentVersion: "v0.1.0",
        latestVersion: "v0.1.1",
        channel: "stable",
        hasUpdate: false,
        checkSucceeded: false,
        deployment: "native",
        updateMode: "native-manual",
        restartMode: "manual",
        updateSupported: false,
        unsupportedReason: "应用内自更新未启用（HOPRISM_SELF_UPDATE_ENABLED=false）",
        unsupportedReasonCode: "SELF_UPDATE_DISABLED",
        unsupportedReasonEn: "In-app self-update is disabled (HOPRISM_SELF_UPDATE_ENABLED=false).",
        warning: "访问 GitHub Release 受限，请稍后重试",
        warningCode: "CHECK_RATE_LIMITED",
        warningEn: "GitHub Release access was rate-limited or unauthorized; retry later.",
        cached: true,
        lastCheckedAt: "2026-12-14T10:00:00Z",
        build: {
          version: "v0.1.0",
          commit: "1234567",
          buildTime: "2026-12-14T00:00:00Z",
          buildType: "release",
          platform: "linux",
          arch: "amd64",
        },
      },
    });
  });

  for (const lang of ["zh-CN", "en-US"]) {
    const buttonLabel = lang === "en-US" ? "Version & Updates" : "版本与更新";
    expect(
      (await page.request.put(`${lab.origin}/api/settings`, { data: { language: lang } })).ok(),
    ).toBe(true);
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 760 });
      await openPage(page, lab, "/settings");
      const trigger = page.locator("main").getByRole("button", { name: buttonLabel });
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const dlg = page.getByRole("dialog", { name: buttonLabel });
      await expect(dlg).toBeVisible();
      await expect(dlg).toContainText("HOPRISM_SELF_UPDATE_ENABLED=false");
      const overflow = await dlg.evaluate((el) => {
        const viewport = el.querySelector('[data-slot="scroll-area-viewport"]') ?? el;
        const clip = viewport.getBoundingClientRect();
        const offenders = [];
        for (const node of viewport.querySelectorAll(
          '[data-slot="notice"], [data-slot="notice-title"], [data-slot="notice-detail"], .surface-inset, p, div',
        )) {
          const r = node.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.right > clip.right + 1 || r.left < clip.left - 1) {
            offenders.push({
              tag: node.tagName,
              slot: node.getAttribute("data-slot") || node.className,
              left: Math.round(r.left - clip.left),
              rightOverflow: Math.round((r.right - clip.right) * 10) / 10,
            });
          }
        }
        return {
          scrollWidth: viewport.scrollWidth,
          clientWidth: viewport.clientWidth,
          offenders,
        };
      });
      expect(overflow.offenders, `${lang} ${width}px dialog offenders`).toEqual([]);
      expect(
        overflow.scrollWidth,
        `${lang} ${width}px dialog horizontal scrollWidth`,
      ).toBeLessThanOrEqual(overflow.clientWidth + 1);
      await page.keyboard.press("Escape");
      await expect(dlg).toHaveCount(0);
    }
  }
});
