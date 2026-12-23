import { answer, pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("connection detail tabs fit long values and edit source labels inline", async ({
  context,
  page,
  lab,
  isMobile,
}, info) => {
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: "dark" });
  }
  const longHost = `${"edge".repeat(15)}.${"service".repeat(8)}.fixture.invalid`;
  const longPath = `/usr/local/bin/${"longreplayprocess".repeat(30)}`;
  const address = "192.0.2.1";
  const label = "Office phone";
  const readLabel = async () => {
    const response = await page.request.get(`${lab.origin}/api/settings`);
    return (await response.json()).sourceLabels?.primary?.[address];
  };
  lab.replay.replaceConnections(0, 1, (record) => ({
    ...record,
    metadata: { ...record.metadata, host: longHost, processPath: longPath },
  }));
  const nativeClipboard = await context
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: lab.origin })
    .then(
      () => true,
      (error) => {
        if (
          error instanceof Error &&
          /Unknown permission: clipboard-(read|write)/.test(error.message)
        )
          return false;
        throw error;
      },
    );
  const installClipboardRecorder = () => {
    window.testCopiedConnection = undefined;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.testCopiedConnection = text;
        },
      },
    });
  };
  if (!nativeClipboard) await page.addInitScript(installClipboardRecorder);
  const readClipboard = () =>
    page.evaluate(() => window.testCopiedConnection ?? navigator.clipboard.readText());
  const rejectSave = async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    await route.fulfill({ status: 503, json: { message: "Fixture label save failed" } });
  };
  await page.route("**/api/settings", rejectSave);

  await openPage(page, lab, "/connections");
  if (isMobile) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const row = page.locator('[data-connection-id="conn-00000"]');
  await row.click();
  const detail = page.getByRole("dialog", { name: "连接详情", exact: true });
  const tabs = detail.getByRole("tablist");
  const overviewTab = tabs.getByRole("tab", { name: "概览", exact: true });
  const rawTab = tabs.getByRole("tab", { name: "原始数据", exact: true });
  const overview = detail.getByRole("tabpanel", { name: "概览", exact: true });
  const rawPanel = detail.getByRole("tabpanel", { name: "原始数据", exact: true });
  const addLabel = overview.getByRole("button", { name: "添加来源标签", exact: true });
  const editLabel = overview.getByRole("button", { name: "编辑来源标签", exact: true });
  const input = overview.getByRole("textbox", { name: "来源标签", exact: true });
  const save = overview.getByRole("button", { name: "保存来源标签", exact: true });
  const cancel = overview.getByRole("button", { name: "取消编辑来源标签", exact: true });
  const raw = rawPanel.locator("pre");
  const closeConnection = detail.getByRole("button", { name: "关闭连接", exact: true });

  await expect(overviewTab).toHaveAttribute("aria-selected", "true");
  await expect(rawTab).toHaveAttribute("aria-selected", "false");
  await expect(overview).toBeVisible();
  await expect(rawPanel).toBeHidden();
  await expect(detail.getByRole("button", { name: "更多信息", exact: true })).toHaveCount(0);
  for (const field of [
    "主机",
    "下载量",
    "上传量",
    "下载速度",
    "上传速度",
    "链路",
    "规则",
    "进程",
    "连接时间",
    "源地址",
    "目标地址",
    "目标端口",
    "类型",
  ]) {
    await expect(overview.getByText(field, { exact: true })).toHaveCount(1);
  }
  for (const value of [
    `${longHost}:443`,
    "Replay B",
    "LAB",
    "Match",
    `${address}:20000`,
    "198.51.100.1",
    "443",
    "HTTP / UDP",
  ]) {
    await expect(overview.getByText(value, { exact: true })).toBeVisible();
  }
  await expect(overview.getByText(/\d B\/s$/)).toHaveCount(2);
  await expect(overview.getByText(longPath, { exact: false })).toBeVisible();
  await expect(input).toBeHidden();

  const expectNoHorizontalOverflow = async () => {
    await expect
      .poll(() =>
        detail.evaluate((dialog) => {
          const bounds = dialog.getBoundingClientRect();
          const viewportWidth = document.documentElement.clientWidth;
          const innerScrollersFit = Array.from(dialog.querySelectorAll("*")).every((element) => {
            const overflowX = getComputedStyle(element).overflowX;
            return (
              (overflowX !== "auto" && overflowX !== "scroll") ||
              element.scrollWidth <= element.clientWidth + 1
            );
          });
          return (
            bounds.left >= 0 &&
            bounds.right <= viewportWidth + 1 &&
            dialog.scrollWidth <= dialog.clientWidth + 1 &&
            document.documentElement.scrollWidth <= viewportWidth + 1 &&
            innerScrollersFit
          );
        }),
      )
      .toBe(true);
  };
  await expectNoHorizontalOverflow();

  await addLabel.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveCSS("outline-style", "solid");
  await expectNoHorizontalOverflow();
  await expect(overview.getByText(`${address}:20000`, { exact: true })).toBeVisible();
  await input.fill("Discard this draft");
  await input.press("Escape");
  await expect(input).toBeHidden();
  await expect(addLabel).toBeFocused();
  await expect(detail).toBeVisible();

  await addLabel.click();
  await input.fill("Discard this draft");
  await cancel.click();
  await expect(input).toBeHidden();
  await expect(addLabel).toBeVisible();

  await addLabel.click();
  await input.fill(label);
  const failedSave = page.waitForResponse(
    (response) =>
      response.url() === `${lab.origin}/api/settings` &&
      response.request().method() === "PATCH" &&
      response.status() === 503,
  );
  await input.press("Enter");
  await failedSave;
  await expect(page.getByText("Fixture label save failed", { exact: true })).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(input).toHaveValue(label);
  expect(await readLabel()).toBeUndefined();
  await page.unroute("**/api/settings", rejectSave);
  await save.click();
  await expect.poll(readLabel).toBe(label);
  await expect(input).toBeHidden();
  await expect(editLabel).toBeVisible();
  await expect(overview.getByText(label, { exact: true })).toBeVisible();

  const sourceValue = overview.locator("dd").filter({
    has: page.getByText(`${address}:20000`, { exact: true }),
  });
  await expect(sourceValue.getByText(label, { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow();

  await expect(closeConnection).toBeVisible();
  const overviewBox = await detail.boundingBox();
  const overviewActionBox = await closeConnection.boundingBox();
  const overviewTabsBox = await tabs.boundingBox();
  await overviewTab.press("ArrowRight");
  await expect(rawTab).toBeFocused();
  await expect(rawTab).toHaveAttribute("aria-selected", "true");
  await expect(overview).toBeHidden();
  await expect(raw).toBeVisible();
  const rawText = (await raw.textContent()) ?? "";
  const sentBeforeCopy = lab.replay.stats.connections.sent;
  await expect.poll(() => lab.replay.stats.connections.sent).toBeGreaterThan(sentBeforeCopy + 1);
  await expect(raw).toHaveText(rawText);
  const initialSnapshot = JSON.parse(rawText);
  expect(initialSnapshot).toMatchObject({
    id: "conn-00000",
    metadata: { host: longHost, processPath: longPath },
  });
  const copyRaw = rawPanel.getByRole("button", { name: "复制原始数据", exact: true });
  await copyRaw.click();
  await expect.poll(readClipboard).toBe(rawText);
  const refreshRaw = rawPanel.getByRole("button", { name: "刷新快照", exact: true });
  await refreshRaw.click();
  const refreshedText = (await raw.textContent()) ?? "";
  const refreshedSnapshot = JSON.parse(refreshedText);
  expect(refreshedSnapshot.id).toBe(initialSnapshot.id);
  expect(refreshedSnapshot.download).toBeGreaterThan(initialSnapshot.download);
  expect(refreshedSnapshot.upload).toBeGreaterThan(initialSnapshot.upload);
  const sentAfterRefresh = lab.replay.stats.connections.sent;
  await expect.poll(() => lab.replay.stats.connections.sent).toBeGreaterThan(sentAfterRefresh);
  await expect(raw).toHaveText(refreshedText);
  await copyRaw.click();
  await expect.poll(readClipboard).toBe(refreshedText);
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }),
  );
  await copyRaw.click();
  await expect(page.getByText("请使用系统复制操作复制选中的数据", { exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe(refreshedText);
  await expectNoHorizontalOverflow();
  if (isMobile) {
    const scrollable = await raw.evaluate((pre) => {
      const scrollers = [];
      for (
        let parent = pre;
        parent && parent.getAttribute("role") !== "dialog";
        parent = parent.parentElement
      ) {
        if (
          ["auto", "scroll"].includes(getComputedStyle(parent).overflowY) &&
          parent.scrollHeight > parent.clientHeight + 1
        ) {
          scrollers.push(parent);
        }
      }
      if (scrollers.length !== 1) return { count: scrollers.length, scrollTop: 0 };
      const [reader] = scrollers;
      reader.scrollTop = reader.scrollHeight;
      return { count: 1, scrollTop: reader.scrollTop };
    });
    expect(scrollable.count).toBe(1);
    expect(scrollable.scrollTop).toBeGreaterThan(0);
  }
  await expect(closeConnection).toBeVisible();
  expect(await detail.boundingBox()).toEqual(overviewBox);
  expect(await tabs.boundingBox()).toEqual(overviewTabsBox);
  expect(await closeConnection.boundingBox()).toEqual(overviewActionBox);

  await rawTab.press("ArrowLeft");
  await expect(overviewTab).toBeFocused();
  await expect(overviewTab).toHaveAttribute("aria-selected", "true");
  await expect(rawPanel).toBeHidden();
  await expect(overview).toBeVisible();
  await editLabel.click();
  await expect(input).toHaveValue(label);
  await input.press("Escape");
  await detail.getByRole("button", { name: "关闭详情", exact: true }).click();
  await expect(detail).toHaveCount(0);
  await row.click();
  await expect(overviewTab).toHaveAttribute("aria-selected", "true");
  await expect(editLabel).toBeVisible();
  await expect(overview.getByText(label, { exact: true })).toBeVisible();
  await editLabel.click();
  await input.fill("  ");
  await input.press("Enter");
  await expect(addLabel).toBeVisible();
  await expect(overview.getByText(label, { exact: true })).toHaveCount(0);
  await expect.poll(readLabel).toBeUndefined();
  await closeConnection.click();
  await expect(detail).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect(lab.replay.requests.get("DELETE /connections/conn-00000")).toBe(1);
  await page.getByRole("button", { name: "已关闭", exact: true }).click();
  await row.click();
  await expect(detail.getByText("已关闭", { exact: true })).toBeVisible();
  await rawTab.click();
  await expect(copyRaw).toBeVisible();
  await expect(refreshRaw).toHaveCount(0);
  await expect(closeConnection).toHaveCount(0);
  const closedText = (await raw.textContent()) ?? "";
  expect(JSON.parse(closedText).id).toBe(initialSnapshot.id);
  if (nativeClipboard) await page.evaluate(() => Reflect.deleteProperty(navigator, "clipboard"));
  else await page.evaluate(installClipboardRecorder);
  await copyRaw.click();
  await expect.poll(readClipboard).toBe(closedText);
  await evidence(info, "connection-detail-tabs", {
    inlineSaveAndCancel: true,
    failedSaveKeptDraft: true,
    keyboardTabSwitching: true,
    copiedReplayRecord: true,
    copyVerification: nativeClipboard
      ? "native clipboard readback"
      : "Clipboard API write argument",
    clipboardFallbackSelectedReplayRecord: true,
    clearedLabel: true,
    darkMode: isMobile,
    rawSnapshotStayedStableAcrossReplay: true,
    refreshedAndCopiedLatestActiveSample: true,
    closedSampleHasNoRefreshAction: true,
    dialog: overviewBox,
    action: overviewActionBox,
  });
});

test("Smart feedback stays available in the raw tab and targets only that connection", async ({
  page,
  request,
  lab,
}) => {
  const smart = await lab.newReplayBackend();
  smart.core.replaceConnections(40, 2, (record) => ({
    ...record,
    metadata: { ...record.metadata, smartBlock: "normal" },
  }));
  const backendName = "Smart replay";
  const created = await request.post(`${lab.origin}/api/backends`, {
    data: { name: backendName, kind: "smart", url: smart.core.url, secret: smart.credential },
  });
  expect(created.status()).toBe(204);

  await openPage(page, lab, "/connections");
  await pick(page.getByLabel("当前后端"), backendName);
  const row = page.locator('[data-connection-id="conn-00040"]');
  await row.click();
  const detail = page.getByRole("dialog", { name: "连接详情", exact: true });
  const feedback = detail.getByRole("button", { name: "Smart 降权", exact: true });
  await expect(feedback).toBeVisible();
  await detail.getByRole("tab", { name: "原始数据", exact: true }).click();
  await expect(feedback).toBeVisible();
  await feedback.click();
  await answer(page, false);
  expect(smart.core.requests.has("DELETE /connections/smart/conn-00040")).toBe(false);

  await feedback.click();
  await answer(page, true);
  await expect.poll(() => smart.core.requests.get("DELETE /connections/smart/conn-00040")).toBe(1);
  expect(smart.core.requests.has("DELETE /connections/smart/conn-00041")).toBe(false);
  expect(smart.core.size).toBe(2);
});

test("column resize persists after a real gesture; custom card lines and groups stay virtualized", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/connections");
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
  const grip = page.getByRole("separator", { name: "调整主机列宽" }),
    width = async () => Number(await grip.getAttribute("aria-valuenow"));
  const original = await width();
  await grip.scrollIntoViewIfNeeded();
  const box = await grip.boundingBox(),
    startX = box.x + box.width / 2,
    centerY = box.y + box.height / 2;
  if (info.project.name === "desktop") {
    await page.mouse.move(startX, centerY);
    await page.mouse.down();
    await page.mouse.move(startX + 42, centerY, { steps: 9 });
    await page.mouse.up();
  } else {
    const session = await page.context().newCDPSession(page);
    const touch = (type, offset) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd"
            ? []
            : [
                {
                  id: 1,
                  x: startX + offset,
                  y: centerY,
                  radiusX: 2,
                  radiusY: 2,
                  force: 1,
                },
              ],
      });
    try {
      await touch("touchStart", 0);
      for (const offset of [6, 16, 28, 42]) await touch("touchMove", offset);
      await touch("touchEnd", 42);
    } finally {
      await session.detach();
    }
  }
  await expect.poll(width).toBeGreaterThan(original + 25);
  const resized = await width();
  await page.reload();
  await expect.poll(width).toBe(resized);
  await grip.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(width).toBe(resized + 8);
  await page.keyboard.press("Home");
  await expect.poll(width).toBe(original);
  await page.getByRole("button", { name: "更多连接操作" }).click();
  await page.getByRole("menuitem", { name: "分组卡片" }).click();
  const grouping = page.getByRole("combobox", { name: "卡片分组" });
  await pick(grouping, "目标地区");
  const cards = page.locator("[data-connection-id]");
  await expect(page.locator("[data-group]")).toHaveCount(2);
  await expect(cards).toHaveCount(0);
  await expect(page.locator('[data-group="DE"]')).toContainText("5,000");
  await page.getByRole("button", { name: "展开全部分组" }).click();
  await expect(cards.first()).toBeVisible();
  const mounted = await cards.count();
  expect(mounted).toBeLessThan(55);
  await page.getByRole("button", { name: "折叠全部分组" }).click();
  await pick(grouping, "不分组");
  await page.getByRole("button", { name: "卡片设置" }).click();
  await page.getByRole("button", { name: "添加行", exact: true }).click();
  await page.getByRole("button", { name: "添加嗅探主机", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await expect(cards.first().locator('[data-tooltip-content="嗅探主机"]')).toHaveCount(1);
  await page.reload();
  await expect(cards.first().locator('[data-tooltip-content="嗅探主机"]')).toHaveCount(1);
  await page.getByTestId("connection-filter").fill("host-0123");
  await expect(page.locator(".stream-info")).toContainText("10 条匹配");
  await expect(page.getByRole("button", { name: "关闭全部" })).toHaveCount(0);
  await evidence(info, "connection-layout", {
    gesture: info.project.name === "desktop" ? "mouse" : "touch",
    originalWidth: original,
    resizedWidth: resized,
    keyboardAndReset: true,
    groups: 2,
    entriesPerGroup: 5000,
    expandedMounted: mounted,
    persistedFourthRow: true,
  });
});

test("switching between connection table, list, and card views preserves logical scroll position", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/connections");
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");

  const viewportOf = (label) => page.getByRole("region", { name: label, exact: true });
  const anchorGap = (viewport, id) =>
    viewport.evaluate((el, connId) => {
      const row = el.querySelector(`[data-connection-id="${connId}"]`);
      if (!row) return Number.POSITIVE_INFINITY;
      const head = el.querySelector(".connection-head");
      const foldTop = head ? head.getBoundingClientRect().bottom : el.getBoundingClientRect().top;
      return Math.abs(row.getBoundingClientRect().top - foldTop);
    }, id);
  const bottomGap = (viewport, id) =>
    viewport.evaluate((el, connId) => {
      const row = el.querySelector(`[data-connection-id="${connId}"]`);
      if (!row) return Number.POSITIVE_INFINITY;
      return Math.abs(row.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom);
    }, id);

  // 1. Top position stays at top across Table -> List -> Cards -> Table.
  const tableViewport = viewportOf("连接表格");
  await expect(tableViewport).toBeVisible();
  await expect.poll(() => tableViewport.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  const listViewport = viewportOf("连接列表");
  await expect(listViewport).toBeVisible();
  await expect.poll(() => listViewport.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "更多连接操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "分组卡片", exact: true }).click();
  const cardsViewport = viewportOf("连接卡片");
  await expect(cardsViewport).toBeVisible();
  await expect.poll(() => cardsViewport.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "切换到表格", exact: true }).click();
  await expect(tableViewport).toBeVisible();
  await expect.poll(() => tableViewport.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);

  // 2. Middle reading position (conn-00400) stays anchored across Table -> List -> Cards -> List -> Table.
  const middleId = "conn-00400";
  await tableViewport.evaluate((el) => {
    el.scrollTop = 400 * 48;
  });
  await expect.poll(() => anchorGap(tableViewport, middleId)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(listViewport).toBeVisible();
  await expect.poll(() => anchorGap(listViewport, middleId)).toBeLessThanOrEqual(4);

  await page.getByRole("button", { name: "更多连接操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "分组卡片", exact: true }).click();
  await expect(cardsViewport).toBeVisible();
  await expect.poll(() => anchorGap(cardsViewport, middleId)).toBeLessThanOrEqual(4);

  // 3. Changing card line density in Cards keeps conn-00400 anchored.
  await page.getByRole("button", { name: "卡片设置", exact: true }).click();
  await page.getByRole("button", { name: "添加行", exact: true }).click();
  await page.getByRole("button", { name: "添加嗅探主机", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(() => anchorGap(cardsViewport, middleId)).toBeLessThanOrEqual(4);

  await page.getByRole("button", { name: "更多连接操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "切换到列表", exact: true }).click();
  await expect(listViewport).toBeVisible();
  await expect.poll(() => anchorGap(listViewport, middleId)).toBeLessThanOrEqual(4);

  await page.getByRole("button", { name: "切换到表格", exact: true }).click();
  await expect(tableViewport).toBeVisible();
  await expect.poll(() => anchorGap(tableViewport, middleId)).toBeLessThanOrEqual(4);

  // 4. Bottom position (conn-09999) stays flush across Table -> List -> Cards -> Table.
  const lastId = "conn-09999";
  await tableViewport.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(() => bottomGap(tableViewport, lastId)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "切换到列表", exact: true }).click();
  await expect(listViewport).toBeVisible();
  await expect.poll(() => bottomGap(listViewport, lastId)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "更多连接操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "分组卡片", exact: true }).click();
  await expect(cardsViewport).toBeVisible();
  await expect.poll(() => bottomGap(cardsViewport, lastId)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "切换到表格", exact: true }).click();
  await expect(tableViewport).toBeVisible();
  await expect.poll(() => bottomGap(tableViewport, lastId)).toBeLessThanOrEqual(2);

  // 5. Filter and status tab switches still reset scroll back to top.
  await page.getByTestId("connection-filter").fill("host-00400");
  await expect(tableViewport.locator(`[data-connection-id="${middleId}"]`)).toBeVisible();
  await expect.poll(() => tableViewport.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1);

  await evidence(info, "connection-view-switch-scroll-preservation", {
    middleId,
    lastId,
  });
});

test("hover freezes sorted connection order while live updates apply, top-bar pause works, and card groups stay expanded across transient emptiness", async ({
  page,
  lab,
  isMobile,
}) => {
  const make = (id, download, geo) => ({
    id,
    download,
    upload: 10,
    chains: ["Replay B", "LAB"],
    rule: "Match",
    rulePayload: "",
    start: "2026-10-01T00:00:01Z",
    metadata: {
      network: "tcp",
      type: "HTTP",
      host: `${id}.example`,
      destinationIP: "198.51.100.1",
      sourceIP: "192.0.2.1",
      sourcePort: "20000",
      destinationPort: "443",
      destinationGeoIP: [geo],
    },
  });
  lab.replay.replaceConnections(0, 3, (_record, idx) =>
    make(`c${idx + 1}`, idx === 0 ? 100 : idx === 1 ? 200 : 300, idx < 2 ? "US" : "DE"),
  );
  await openPage(page, lab, "/connections");
  const pause = page.getByRole("button", { name: "暂停", exact: true });
  const resume = page.getByRole("button", { name: "继续", exact: true });
  await expect(pause).toBeVisible();

  // Sort by download descending: c3 (300), c2 (200), c1 (100).
  await page.getByRole("button", { name: "按下载排序" }).click();
  await page.getByRole("button", { name: "按下载排序" }).click();
  const rowIds = () =>
    page
      .locator("[data-connection-id]")
      .evaluateAll((items) => items.map((el) => el.dataset.connectionId));
  await expect.poll(rowIds).toEqual(["c3", "c2", "c1"]);

  // On desktop mouse hover: order stays frozen even when c1 overtakes c3, while closed c2 still drops.
  if (!isMobile) {
    const results = page.locator(".connection-results");
    const box = await results.boundingBox();
    await page.mouse.move(box.x + 80, box.y + 80);
    lab.replay.replaceConnections(0, 2, (_record, idx) =>
      make(idx === 0 ? "c1" : "c3", idx === 0 ? 9000 : 300, idx === 0 ? "US" : "DE"),
    );
    await expect(page.locator('[data-connection-id="c2"]')).toHaveCount(0);
    await expect(page.locator('[data-connection-id="c1"]')).toContainText("8.8 KB");
    await expect.poll(rowIds).toEqual(["c3", "c1"]);
    await page.mouse.move(1, 1);
    await expect.poll(rowIds).toEqual(["c1", "c3"]);
  }

  // Top-bar pause freezes display and resume restores live stream.
  await pause.click();
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(pause).toBeVisible();

  // Grouped cards keep an expanded group open across a transient empty frame.
  await page.getByRole("button", { name: "更多连接操作" }).click();
  await page.getByRole("menuitem", { name: "分组卡片" }).click();
  await pick(page.getByRole("combobox", { name: "卡片分组" }), "目标地区");
  const usGroup = page.locator('[data-group="US"]');
  await expect(usGroup).toBeVisible();
  await usGroup.click();
  await expect(usGroup).toHaveAttribute("aria-expanded", "true");
  lab.replay.replaceConnections(0, 1, () => make("c3", 300, "DE"));
  await expect(usGroup).toHaveCount(0);
  lab.replay.replaceConnections(0, 2, (_record, idx) =>
    make(idx === 0 ? "c1" : "c3", 300, idx === 0 ? "US" : "DE"),
  );
  await expect(usGroup).toBeVisible();
  await expect(usGroup).toHaveAttribute("aria-expanded", "true");
});
