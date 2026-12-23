import { setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true, providerEngine: true, trackedEngine: true });

test("selects an actual node, retains a shared setting and receives a live connection", async ({
  browser,
  page,
  lab,
}, info) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const options = page.getByRole("button", { name: "显示选项", exact: true });
  const byProvider = page.getByRole("checkbox", { name: "节点按代理集合分组", exact: true });
  const selected = async () => (await lab.engine("/proxies/LAB")).now;

  await test.step("read the UI selection back from Mihomo", async () => {
    await openPage(page, lab, "/proxies");
    expect(await selected()).toBe("DIRECT");
    await setExpanded(
      page.locator('[data-proxy-header="LAB"]').getByRole("button", { name: "LAB", exact: true }),
    );
    await page.locator('[data-group="LAB"] [data-member="Local direct A"]').click();
    await expect.poll(selected).toBe("Local direct A");
  });

  await test.step("restore the saved setting after the API restarts", async () => {
    await setExpanded(options);
    await expect(byProvider).not.toBeChecked();
    await byProvider.click();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`${lab.origin}/api/settings`)).json())
            .groupProxiesByProvider,
      )
      .toBe(true);
    await lab.restartApi();
    await page.reload();
    await expect(options).toHaveAttribute("aria-expanded", "false");
    await setExpanded(options);
    await expect(byProvider).toBeChecked();
  });

  await test.step("display a new connection received from the live stream", async () => {
    await openPage(page, lab, "/connections");
    const count = page.getByTestId("connection-count");
    await expect(count).toHaveAttribute("data-count", "0");
    await lab.tracked.open(0);
    await expect(count).toHaveAttribute("data-count", "1");
    const { connections } = await lab.engine("/connections");
    expect(connections).toHaveLength(1);
    await expect(page.locator(`[data-connection-id="${connections[0].id}"]`)).toBeVisible();
    expect(await selected()).toBe("Local direct A");
  });

  expect(pageErrors).toEqual([]);
  await evidence(info, "browser-compatibility", {
    browser: browser.version(),
    mihomo: (await lab.engine("/version")).version,
    selectionReadFromController: true,
    settingSurvivedApiRestart: true,
    liveConnectionMatchedController: true,
  });
});
