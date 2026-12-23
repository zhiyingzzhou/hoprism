import { setTimeout as delay } from "node:timers/promises";
import { pick, pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN to run with an isolated real core");

const profile = (node, domain, port) =>
  JSON.stringify({
    proxies: [{ type: "http", name: node, server: "127.0.0.1", port }],
    "proxy-groups": [
      { name: "LAB", type: "select", proxies: ["DIRECT", node] },
      { name: "Unaffected", type: "select", proxies: [node, "DIRECT"] },
    ],
    rules: [`DOMAIN,${domain},Unaffected`, "MATCH,LAB"],
  });

async function addProfile(page, name, url) {
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称", { exact: true }).fill(name);
  await dialog.getByLabel("订阅链接").fill(url);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

test("UI imports stay drafts; explicit switches and cross-source chains reach remote Mihomo", async ({
  page,
  lab,
  browser,
  hasTouch,
}, info) => {
  await openPage(page, lab, "/profiles");
  const workSource = lab.publishSource(profile("Browser-A", "a.fixture.invalid", 43101)),
    travelSource = lab.publishSource(profile("Browser-B", "b.fixture.invalid", 43102));
  await addProfile(page, "Workbench", workSource.url);
  await addProfile(page, "Travel", travelSource.url);
  expect(workSource.requests).toBe(1);
  expect(travelSource.requests).toBe(1);
  await page.getByRole("button", { name: "刷新 Travel", exact: true }).click();
  await expect.poll(() => travelSource.requests).toBe(2);
  const readProfiles = async () =>
    (await page.request.get(`${lab.origin}/api/backends/primary/profiles`)).json();
  const state = async () =>
    (await page.request.get(`${lab.origin}/api/backends/primary/state`)).json();
  const saved = await readProfiles(),
    work = saved.find((item) => item.name === "Workbench"),
    travel = saved.find((item) => item.name === "Travel");
  expect(work.nodes).toEqual(["Browser-A"]);
  expect(travel.nodes).toEqual(["Browser-B"]);
  expect((await state()).profile).toBe("");
  await page.getByRole("button", { name: "Workbench", exact: true }).click();
  await expect.poll(async () => (await state()).profile).toBe(work.id);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("a.fixture.invalid");
  await page.goto(`${lab.origin}/proxies`);
  const enable = page.getByRole("button", { name: "链式代理", exact: true });
  await enable.click();
  await page.getByRole("button", { name: "保持关闭" }).click();
  await expect(page.getByRole("heading", { name: "代理组", exact: true })).toBeVisible();
  await enable.click();
  await page.getByRole("button", { name: "我明白，开启" }).click();
  await pick(page.getByRole("combobox", { name: "选择规则", exact: true }), "代理组 LAB");
  await page.getByRole("button", { name: /^Browser-A/ }).click();
  const connect = page.getByRole("button", { name: "连接", exact: true });
  await expect(connect).toBeDisabled();
  await page.getByRole("button", { name: "展开订阅 Travel" }).click();
  await page.getByRole("button", { name: /^Browser-B/ }).click();
  expect((await state()).hops).toEqual([]);
  await connect.click();
  const expected = [
    { profile: work.id, node: "Browser-A" },
    { profile: travel.id, node: "Browser-B" },
  ];
  await expect.poll(async () => (await state()).hops).toEqual(expected);
  await expect.poll(async () => (await lab.engine("/proxies/LAB")).now).toContain("Browser-B");
  expect((await lab.engine("/proxies/Unaffected")).now).toBe("Browser-A");
  const handles = page.getByRole("button", { name: /^拖动 Browser-/ });
  await expect(handles).toHaveCount(2);
  await expect(handles.last()).toBeEnabled();
  await handles.last().evaluate((element) => element.scrollIntoView({ block: "center" }));
  const firstHandle = await handles.first().boundingBox(),
    secondHandle = await handles.last().boundingBox();
  const centerX = secondHandle.x + secondHandle.width / 2,
    centerY = secondHandle.y + secondHandle.height / 2,
    targetY = firstHandle.y + firstHandle.height / 2 - 3;
  if (!hasTouch) {
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX, centerY - 8, { steps: 4 });
    await page.mouse.move(centerX, targetY, { steps: 14 });
    await expect(page.locator(".chain-layout").getByRole("status")).toContainText(
      "Browser-B移至第 1 跳",
    );
    await page.mouse.up();
  } else {
    const session = await page.context().newCDPSession(page);
    const hit = await page.evaluate(
      ({ x, y }) => ({
        element: document.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label"),
        viewport: [window.innerWidth, window.innerHeight],
        visual: [
          window.visualViewport?.pageTop,
          window.visualViewport?.height,
          window.visualViewport?.scale,
        ],
      }),
      { x: centerX, y: centerY },
    );
    expect(hit.element, JSON.stringify({ firstHandle, secondHandle, hit })).toBe("拖动 Browser-B");
    const touch = (type, y) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd" ? [] : [{ id: 1, x: centerX, y, radiusX: 2, radiusY: 2, force: 1 }],
      });
    await touch("touchStart", centerY);
    await delay(180);
    for (let step = 1; step <= 12; step++) {
      await touch("touchMove", centerY + ((targetY - centerY) * step) / 12);
      await delay(30);
    }
    await touch("touchEnd");
    await session.detach();
  }
  await expect(handles.first()).toHaveAccessibleName("拖动 Browser-B");
  const [update] = await Promise.all([
    page.waitForResponse(
      (reply) =>
        reply.request().method() === "PUT" &&
        new URL(reply.url()).pathname.endsWith("/backends/primary/state"),
      { timeout: 8000 },
    ),
    connect.click({ delay: 100 }),
  ]);
  expect(update.ok(), await update.text()).toBe(true);
  await expect.poll(async () => (await state()).hops).toEqual(expected.toReversed());
  expect((await lab.engine("/proxies/LAB")).now).toContain("Browser-A");
  await page.getByRole("button", { name: "断开", exact: true }).click();
  await expect.poll(async () => (await state()).hops).toEqual([]);
  expect((await lab.engine("/proxies/LAB")).now).toBe("DIRECT");
  await page.goto(`${lab.origin}/profile`);
  await page.getByRole("button", { name: "Travel", exact: true }).click();
  await expect.poll(async () => (await state()).profile).toBe(travel.id);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("b.fixture.invalid");
  const savedState = await state(),
    revisionsUrl = `${lab.origin}/api/backends/primary/revisions`,
    savedRevisions = await (await page.request.get(revisionsUrl)).json();
  const documentUrl = `${lab.origin}/api/backends/primary/profiles/${travel.id}`,
    invalid = JSON.parse(profile("Browser-B", "b.fixture.invalid", 43102));
  invalid.rules = ["MATCH,missing-subscription-rule"];
  travelSource.replace(JSON.stringify(invalid));
  const [refresh] = await Promise.all([
    page.waitForResponse(
      (reply) =>
        reply.request().method() === "POST" &&
        new URL(reply.url()).pathname.endsWith(`/profiles/${travel.id}/refresh`),
    ),
    page.getByRole("button", { name: "刷新 Travel", exact: true }).click(),
  ]);
  expect(refresh.status()).toBe(204);
  expect((await (await page.request.get(documentUrl)).json()).content).toContain(
    "missing-subscription-rule",
  );
  expect((await state()).pendingChanges).toBe(true);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("b.fixture.invalid");
  if (hasTouch) await page.getByRole("button", { name: "Travel 菜单", exact: true }).click();
  else await page.getByRole("button", { name: "Travel", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "扩展覆写配置", exact: true }).click();
  const editor = page.getByRole("dialog");
  await editor.locator(".monaco-editor").click();
  const input = editor.getByRole("textbox", { name: "扩展覆写配置" });
  await expect(input).toBeFocused();
  await pressEditorShortcut(input, "a");
  await page.keyboard.insertText('rules: ["MATCH,Not-A-Group"]');
  await expect(editor.locator(".view-lines")).toContainText("Not-A-Group");
  const [staged] = await Promise.all([
    page.waitForResponse(
      (reply) =>
        reply.request().method() === "PUT" &&
        new URL(reply.url()).pathname.endsWith(`/profiles/${travel.id}`),
    ),
    editor.getByRole("button", { name: "保存", exact: true }).click(),
  ]);
  expect(staged.status()).toBe(204);
  await expect(editor).toHaveCount(0);
  const [rejected] = await Promise.all([
    page.waitForResponse(
      (reply) =>
        reply.request().method() === "PUT" &&
        new URL(reply.url()).pathname.endsWith("/primary/state"),
    ),
    page.getByRole("button", { name: "重新激活订阅", exact: true }).click(),
  ]);
  expect(rejected.status()).toBe(422);
  expect((await state()).applied).toEqual(savedState.applied);
  expect(await (await page.request.get(revisionsUrl)).json()).toEqual(savedRevisions);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("b.fixture.invalid");
  await evidence(info, "browser-real-chain", {
    core: (await lab.engine("/version")).version,
    browser: browser.version(),
    twoSubscriptionURLsImportedViaUI: true,
    refreshedRemoteFeed: true,
    sortInput: hasTouch ? "touch drag" : "pointer drag",
    order: ["A→B", "B→A"],
    unrelatedGroupPreserved: true,
    restoredSelection: "DIRECT",
    fullConfigRuleAfterSwitch: "b.fixture.invalid",
    draftRefreshStatus: refresh.status(),
    invalidPublishStatus: rejected.status(),
    runningStateAndRevisionsIntact: true,
  });
});
