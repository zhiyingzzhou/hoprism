import { evidence, expect, openPage, test } from "./fixture.mjs";

test("switching nodes starts a new automatic measurement while the previous one is pending", async ({
  page,
  lab,
}) => {
  const response = await page.request.put(`${lab.origin}/api/settings`, {
    data: { enable_auto_delay_detection: true },
  });
  expect(response.ok()).toBe(true);
  const release = Promise.withResolvers();
  let pending = false;
  await page.route("**/backends/*/core", async (route) => {
    const request = route.request().postDataJSON();
    if (request?.op === "delay" && request.name === "Replay A") {
      pending = true;
      await release.promise;
    }
    await route.continue();
  });
  lab.replay.probes.set("Replay B", [200, { delay: 86 }]);
  try {
    await openPage(page, lab, "/");
    await expect.poll(() => pending).toBe(true);
    const member = page.getByRole("combobox", { name: /^节点/ });
    await member.click();
    await page.getByRole("option", { name: "Replay B", exact: true }).click();
    await expect(member).toContainText("86 ms");
    release.resolve();
    await expect.poll(() => lab.replay.requests.get("GET /proxies/Replay A/delay")).toBe(1);
    await expect(member).toContainText("86 ms");
    expect(lab.replay.requests.get("GET /proxies/Replay B/delay")).toBe(1);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("automatic delay is opt-in, measures only the selected member and does not change selection", async ({
  page,
  lab,
}, info) => {
  const count = () => lab.replay.requests.get("GET /proxies/Replay A/delay") ?? 0;
  await openPage(page, lab, "/");
  await expect(page.getByRole("combobox", { name: /^节点/ })).toContainText("Replay A");
  expect(count()).toBe(0);
  await openPage(page, lab, "/settings?tab=preferences");
  const toggle = page.getByRole("checkbox", { name: "自动延迟检测", exact: true }),
    interval = page.getByRole("spinbutton", { name: "自动延迟检测间隔（分钟）" });
  await expect(toggle).not.toBeChecked();
  await expect(interval).toBeDisabled();
  await toggle.check();
  await expect(interval).toHaveValue("5");
  await interval.fill("1");
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json())
          .auto_delay_detection_interval_minutes,
    )
    .toBe(1);
  await openPage(page, lab, "/");
  await expect.poll(count).toBe(1);
  await expect(page.getByRole("combobox", { name: /^节点/ })).toContainText("27 ms");
  expect(lab.replay.requests.get("GET /proxies/Replay B/delay") ?? 0).toBe(0);
  expect(lab.replay.requests.get("PUT /proxies/LAB") ?? 0).toBe(0);
  await openPage(page, lab, "/settings?tab=preferences");
  await toggle.uncheck();
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${lab.origin}/api/settings`)).json())
          .enable_auto_delay_detection,
    )
    .toBe(false);
  await openPage(page, lab, "/");
  await expect(page.getByRole("combobox", { name: /^节点/ })).toContainText("Replay A");
  expect(count()).toBe(1);
  await evidence(info, "auto-delay", {
    defaultOff: true,
    configuredMinutes: 1,
    selectedMemberRequests: count(),
    otherMemberRequests: 0,
    selectionWrites: 0,
    disabledAfterwards: true,
  });
});

test("large node menus mount only visible rows and focus offscreen keyboard targets", async ({
  page,
  lab,
}) => {
  const proxies = lab.replay.proxies;
  const names = Array.from({ length: 2000 }, (_, index) => `Node ${index}`);
  for (const name of names) proxies[name] = { ...proxies["Replay A"], name };
  proxies.LAB.all = [...names, "unavailable"];
  proxies.LAB.now = names[1750];
  await openPage(page, lab, "/");
  const member = page.getByRole("combobox", { name: /^节点/ });
  await expect(member).toContainText("Node 1750");
  await member.press("ArrowDown");
  const list = page.getByRole("listbox");
  const option = (name) => list.getByRole("option", { name, exact: true });
  await expect(option("Node 1750")).toBeFocused();
  await expect(option("Node 1750")).toBeInViewport();
  expect(await list.getByRole("option").count()).toBeLessThan(40);
  await page.keyboard.press("Home");
  await expect(option("Node 0")).toBeFocused();
  await page.keyboard.press("End");
  await expect(option("Node 1999")).toBeFocused();
  await expect(option("Node 1999")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(member).toBeFocused();
  await expect(member).toContainText("Node 1750");
});

test("website test latencies stay isolated per active proxy node", async ({ page, lab }) => {
  let activeDelay = 45;
  await page.route("**/backends/*/core", async (route) => {
    const req = route.request().postDataJSON();
    if (req?.op === "delay" && req.name === "LAB") {
      return route.fulfill({ json: { delay: activeDelay } });
    }
    return route.continue();
  });
  try {
    await openPage(page, lab, "/");
    const apple = page.getByRole("button", { name: "测试 Apple", exact: true });
    await expect(apple).toBeVisible();
    await apple.click();
    await expect(apple).toHaveText("45 ms");

    activeDelay = 120;
    const member = page.getByRole("combobox", { name: /^节点/ });
    await member.click();
    await page.getByRole("option", { name: "Replay B", exact: true }).click();
    await expect(apple).toHaveText("测试");
    await apple.click();
    await expect(apple).toHaveText("120 ms");

    activeDelay = 45;
    await member.click();
    await page.getByRole("option", { name: "Replay A", exact: true }).click();
    await expect(apple).toHaveText("45 ms");
  } finally {
    await page.unrouteAll({ behavior: "wait" });
  }
});
