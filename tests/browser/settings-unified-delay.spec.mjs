import { controlTabKeys } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires an isolated Mihomo process");

const delayField = "unified-delay";
const notReported = "内核未报告";
const configRead = (request) =>
  request.method() === "POST" && request.postDataJSON()?.op === "config";
const readDraft = async (page, lab) => {
  const response = await page.request.get(`${lab.origin}/api/backends/primary/profile-settings`, {
    headers: lab.sourceHeaders,
  });
  expect(response.ok()).toBe(true);
  return response.json();
};

async function prepare(page, lab, skin, isMobile) {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript((value) => localStorage.setItem("hoprism.shellSkin", value), skin);
  const prefs = await page.request.patch(`${lab.origin}/api/settings`, { data: { skin } });
  expect(prefs.ok()).toBe(true);
  const backend = `${lab.origin}/api/backends/primary`;
  const row = page
    .locator('.settings-grid ul[aria-label="Clash 设置"] > li')
    .filter({ hasText: "统一延迟" });
  const button = (name) => row.getByRole("button", { name, exact: true });
  return {
    backend,
    row,
    toggle: row.getByRole("switch", { name: "统一延迟", exact: true }),
    follow: row.getByRole("combobox", { name: "统一延迟", exact: true }),
    reset: button("恢复跟随订阅的统一延迟设置"),
    pending: button("待应用"),
    retry: button("重新读取"),
    note: row.getByText(/^(内核当前：.+|内核未报告)$/),
  };
}

async function hold(page, pattern, matches = () => true, reply = (route) => route.fallback()) {
  const gate = Promise.withResolvers();
  let requests = 0;
  await page.route(pattern, async (route) => {
    if (!matches(route.request())) return route.fallback();
    requests++;
    await gate.promise;
    await reply(route);
  });
  return {
    release: gate.resolve,
    wait: () => expect.poll(() => requests).toBeGreaterThan(0),
  };
}

async function rowBounds(row) {
  await expect(row).toBeVisible();
  return row.evaluate(async (element) => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { width, height, top } = element.getBoundingClientRect();
    return {
      width,
      height,
      nextRowOffset: element.nextElementSibling.getBoundingClientRect().top - top,
      overflow: element.scrollWidth - element.clientWidth,
    };
  });
}

function expectStable(before, after) {
  for (const dimension of ["width", "height", "nextRowOffset"]) {
    expect(
      Math.abs(after[dimension] - before[dimension]),
      `${dimension} from ${before[dimension]} to ${after[dimension]}`,
    ).toBeLessThanOrEqual(2);
  }
  expect(after.overflow).toBeLessThanOrEqual(1);
}

async function expectOneLine(note) {
  await expect(note).toBeVisible();
  const textBounds = await note.evaluate((element) => {
    const text = document.createRange();
    text.selectNodeContents(element);
    const rects = [...text.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    return {
      lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
      width: text.getBoundingClientRect().width,
    };
  });
  expect(textBounds.lines).toBe(1);
  return textBounds;
}

for (const skin of ["flow", "classic"]) {
  test(`unified delay inherits only after the kernel reports its value in ${skin}`, async ({
    page,
    lab,
    isMobile,
  }, info) => {
    const { backend, row, toggle, follow, pending, reset, note } = await prepare(
      page,
      lab,
      skin,
      isMobile,
    );
    await lab.reloadEngine({ [delayField]: true });
    expect((await lab.engine("/configs"))[delayField]).toBe(true);
    expect(await readDraft(page, lab)).not.toHaveProperty("unifiedDelay");

    const draft = await hold(page, `${backend}/profile-settings`);
    const core = await hold(page, `${backend}/core`, configRead);
    let bothPending, onlyCorePending;
    try {
      await openPage(page, lab, "/settings");
      await Promise.all([draft.wait(), core.wait()]);
      bothPending = await rowBounds(row);
      await expect(note).toBeHidden();
      await expect(toggle).toBeHidden();
      draft.release();
      await expect(page.getByRole("link", { name: "选择订阅", exact: true })).toBeVisible();
      await expect(note).toBeHidden();
      await expect(toggle).toBeHidden();
      await expect(follow).toBeHidden();
      await expect(pending).toHaveCount(0);
      await expect(reset).toHaveCount(0);
      onlyCorePending = await rowBounds(row);
    } finally {
      draft.release();
      core.release();
    }
    await expect(toggle).toBeChecked();
    await expect(note).toBeHidden();
    const loaded = await rowBounds(row);
    expectStable(bothPending, onlyCorePending);
    expectStable(onlyCorePending, loaded);
    await evidence(info, `unified-delay-cold-inherit-${skin}`, {
      viewport: page.viewportSize(),
      bothPending,
      onlyCorePending,
      loaded,
    });
  });

  test(`unified delay preserves the observed value and its actions at narrow widths in ${skin}`, async ({
    page,
    lab,
    isMobile,
  }, info) => {
    const { backend, row, toggle, pending, reset, note } = await prepare(page, lab, skin, isMobile);
    const profile = await page.request.post(`${backend}/profiles`, {
      headers: lab.sourceHeaders,
      data: {
        name: "统一延迟布局",
        url: "",
        override: "",
        interval: 0,
        content: 'unified-delay: true\nrules: ["MATCH,DIRECT"]',
      },
    });
    expect(profile.status()).toBe(201);
    const { id } = await profile.json();
    expect((await lab.publish({ profile: id, group: "", hops: [] })).ok()).toBe(true);
    expect((await lab.engine("/configs"))[delayField]).toBe(true);
    const { version } = await readDraft(page, lab);
    const changed = await page.request.patch(`${backend}/profile-settings`, {
      headers: lab.sourceHeaders,
      data: { version, unifiedDelay: "disabled" },
    });
    expect(changed.ok()).toBe(true);

    await openPage(page, lab, "/");
    await expect(page.getByRole("button", { name: "全局", exact: true })).toBeEnabled();
    const chunk = await hold(page, /\/assets\/Settings-[^/]+\.js$/);
    const draft = await hold(page, `${backend}/profile-settings`);
    const heading = page.getByRole("heading", { name: "设置", exact: true, level: 1 });
    let routePending, draftPending;
    try {
      await page.keyboard.press("Alt+8");
      await chunk.wait();
      await expect(heading).toBeVisible();
      const skeleton = page.locator('main [aria-busy="true"]').first();
      await expect(skeleton.locator(".skeleton-block").first()).toBeVisible();
      await expect(row).toHaveCount(0);
      routePending = await heading.boundingBox();
      chunk.release();
      await draft.wait();
      await expect(page.getByRole("combobox", { name: "日志等级", exact: true })).toBeEnabled();
      await expect(note).toBeHidden();
      await expect(pending).toBeHidden();
      draftPending = await rowBounds(row);
    } finally {
      chunk.release();
      draft.release();
    }
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await expect(note).toHaveText("内核当前：开启");
    await expect(reset).toBeEnabled();
    await expect(pending).toBeEnabled();
    const noteText = await expectOneLine(note);
    const loaded = await rowBounds(row);
    const loadedHeading = await heading.boundingBox();
    for (const key of ["x", "y", "width", "height"])
      expect(loadedHeading[key]).toBeCloseTo(routePending[key], 0);
    expectStable(draftPending, loaded);

    await pending.click();
    await expect(page).toHaveURL(/\/profile$/);
    await page.goBack();
    await reset.click();
    await expect(toggle).toBeChecked();
    await expect(note).toBeHidden();
    await expect(reset).toHaveCount(0);
    await expect(pending).toHaveCount(0);
    expect(await readDraft(page, lab)).not.toHaveProperty("unifiedDelay");
    expect((await lab.engine("/configs"))[delayField]).toBe(true);
    await evidence(info, `unified-delay-narrow-actions-${skin}`, {
      viewport: page.viewportSize(),
      routePending,
      draftPending,
      loaded,
      noteText,
    });
  });

  test(`unified delay retries a missing draft and reports a kernel field omission in ${skin}`, async ({
    page,
    lab,
    isMobile,
    browserName,
  }) => {
    const { backend, row, toggle, follow, pending, reset, retry, note } = await prepare(
      page,
      lab,
      skin,
      isMobile,
    );
    await page.route(`${backend}/core`, async (route) => {
      if (!configRead(route.request())) return route.fallback();
      const response = await route.fetch();
      const config = await response.json();
      delete config[delayField];
      await route.fulfill({ response, json: config });
    });
    let reject = true;
    await page.route(`${backend}/profile-settings`, (route) =>
      reject
        ? route.fulfill({ status: 503, json: { message: "夹具暂时无法读取草稿" } })
        : route.fallback(),
    );
    await openPage(page, lab, "/settings");
    await expect(retry).toBeEnabled();
    await expect(note).toBeHidden();
    await expect(toggle).toBeHidden();
    await expect(follow).toBeHidden();
    await expect(pending).toHaveCount(0);
    await expect(reset).toHaveCount(0);

    reject = false;
    await retry.click();
    await expect(note).toHaveText(notReported);
    await expectOneLine(note);
    await expect(follow).toHaveText("跟随订阅");
    await expect(retry).toHaveCount(0);
    const option = (name) => page.getByRole("option", { name, exact: true });
    await follow.focus();
    await page.keyboard.press("Space");
    await expect(option("跟随订阅")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(option("开启")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(option("关闭")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(toggle).toBeFocused();
    await expect(toggle).not.toBeChecked();
    expect((await readDraft(page, lab)).unifiedDelay).toBe(false);
    await page.keyboard.press(controlTabKeys(browserName).previous);
    await expect(reset).toBeFocused();
    await page.keyboard.press("Space");
    await expect(follow).toHaveText("跟随订阅");
    await expect(follow).toBeFocused();
    expect(await readDraft(page, lab)).not.toHaveProperty("unifiedDelay");
    expect((await rowBounds(row)).overflow).toBeLessThanOrEqual(1);
  });

  test(`unified delay keeps an explicit draft through a failed first kernel read in ${skin}`, async ({
    page,
    lab,
    isMobile,
  }) => {
    const { backend, row, toggle, follow, reset } = await prepare(page, lab, skin, isMobile);
    const { version } = await readDraft(page, lab);
    const changed = await page.request.patch(`${backend}/profile-settings`, {
      headers: lab.sourceHeaders,
      data: { version, unifiedDelay: "enabled" },
    });
    expect(changed.ok()).toBe(true);
    const core = await hold(page, `${backend}/core`, configRead, (route) =>
      route.fulfill({ status: 503, json: { message: "内核读取失败" } }),
    );
    const notReportedNote = row.getByText(notReported, { exact: true });
    try {
      await openPage(page, lab, "/settings");
      await core.wait();
      await expect(toggle).toBeChecked();
      await expect(toggle).toBeEnabled();
      await expect(reset).toBeEnabled();
      await expect(follow).toBeHidden();
      await expect(notReportedNote).toBeHidden();
    } finally {
      core.release();
    }
    await expect(row.getByText("未能读取内核状态", { exact: true })).toBeVisible();
    await expect(notReportedNote).toBeHidden();
    await expect(toggle).toBeChecked();
  });

  test(`unified delay keeps its focused switch in view through a failed refresh in ${skin}`, async ({
    page,
    lab,
    isMobile,
    browserName,
  }, info) => {
    const { backend, row, toggle, follow } = await prepare(page, lab, skin, isMobile);
    const runtime = skin === "flow";
    await lab.reloadEngine({ [delayField]: runtime });
    const config = `${backend}/core`;
    const response = (status) =>
      page.waitForResponse(
        (reply) =>
          reply.url() === config && configRead(reply.request()) && reply.status() === status,
      );
    await page.clock.install();
    const warm = response(200);
    await openPage(page, lab, "/");
    expect((await (await warm).json())[delayField]).toBe(runtime);
    await expect(page.getByRole("button", { name: "全局", exact: true })).toBeEnabled();
    await page.clock.fastForward("00:04");

    let failRefresh = true;
    const core = await hold(page, config, configRead, (route) => {
      if (!failRefresh) return route.fallback();
      failRefresh = false;
      return route.fulfill({ status: 503, json: { message: "夹具暂时无法读取内核状态" } });
    });
    let focusedSwitch, before;
    try {
      await page.keyboard.press("Alt+8");
      await core.wait();
      await expect(toggle).toHaveAttribute("aria-checked", String(runtime));
      await expect(toggle).toHaveAccessibleDescription("跟随订阅");
      await row.getByRole("button", { name: "统一延迟说明", exact: true }).focus();
      await page.keyboard.press(controlTabKeys(browserName).next);
      await expect(toggle).toBeFocused();
      await expect(toggle).toBeInViewport({ ratio: 1 });
      focusedSwitch = await toggle.elementHandle();
      before = await toggle.boundingBox();
    } finally {
      core.release();
    }

    const label = `上次读取：${runtime ? "开启" : "关闭"}`;
    await expect(row.getByText(label, { exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-checked", String(runtime));
    await expect(toggle).toHaveAccessibleDescription(label);
    await expect(toggle).toBeFocused();
    await expect(toggle).toBeInViewport({ ratio: 1 });
    expect(
      await focusedSwitch.evaluate(
        (element) => element.isConnected && element === document.activeElement,
      ),
    ).toBe(true);
    await expect(follow).toHaveCount(0);
    const after = await toggle.boundingBox();
    for (const dimension of ["x", "y", "width", "height"])
      expect(after[dimension]).toBeCloseTo(before[dimension], 0);

    const retry = page
      .locator(".settings-search-row")
      .getByRole("button", { name: "重新读取设置", exact: true });
    await expect(retry).toBeEnabled();
    const retryResult = response(200);
    await retry.focus();
    await page.keyboard.press("Enter");
    expect((await (await retryResult).json())[delayField]).toBe(runtime);
    await expect(toggle).toHaveAccessibleDescription("跟随订阅");
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole("searchbox", { name: "搜索设置", exact: true })).toBeFocused();
    await evidence(info, `unified-delay-focused-refresh-${skin}`, {
      viewport: page.viewportSize(),
      runtime,
      label,
      before,
      after,
    });
  });
}
