import { answer } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true, trackedEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for real, locally generated proxy traffic");

test("rule side effects close only the confirmed target; final null snapshot moves the last real socket into history", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/rules");
  await Promise.all([lab.tracked.open(0), lab.tracked.open(1)]);
  const connections = async () => (await lab.engine("/connections")).connections;
  await expect.poll(async () => (await connections())?.length).toBe(2);
  const original = await connections(),
    targeted = original.find(
      (item) => item.metadata.destinationPort === String(lab.tracked.ports[0]),
    ),
    bystander = original.find((item) => item.id !== targeted?.id);
  expect(targeted.rulePayload).toBe(String(lab.tracked.ports[0]));
  expect(bystander.rule).toBe("Match");
  const monitor = await page.context().newPage();
  await monitor.goto(`${lab.origin}/connections`);
  const count = monitor.getByTestId("connection-count");
  await expect(count).toHaveAttribute("data-count", "2");
  await page.getByRole("button", { name: "规则设置" }).click();
  const conditional = page.getByRole("checkbox", {
    name: "停用时断开命中该规则的连接",
  });
  await expect(conditional).not.toBeChecked();
  await conditional.check();
  await expect(conditional).toBeChecked();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByLabel("筛选规则").fill(String(lab.tracked.ports[0]));
  await page.getByRole("button", { name: "规则设置" }).click();
  await page.getByRole("button", { name: "批量操作" }).click();
  await page.getByRole("button", { name: "选择全部匹配项" }).click();

  await page.getByRole("button", { name: "停用所选" }).click();
  await answer(page, false);
  expect((await connections()).length).toBe(2);

  await page.getByRole("button", { name: "停用所选" }).click();
  await answer(page, true);
  await expect
    .poll(async () => (await connections())?.map((item) => item.id))
    .toEqual([bystander.id]);
  await expect(count).toHaveAttribute("data-count", "1");
  const rules = (await lab.engine("/rules")).rules;
  expect(rules[0].extra.disabled).toBe(true);
  expect(rules[1].extra.disabled).toBe(false);
  await monitor.locator(`[data-connection-id="${bystander.id}"]`).click();
  await monitor.getByRole("dialog").getByRole("button", { name: "关闭连接" }).click();
  await expect.poll(connections).toBe(null);
  await expect(count).toHaveAttribute("data-count", "0");
  await expect(monitor.getByText("暂无连接")).toBeVisible();
  await monitor.getByRole("button", { name: "已关闭", exact: true }).click();
  await expect(count).toHaveAttribute("data-count", "2");
  for (const item of original)
    await expect(monitor.locator(`[data-connection-id="${item.id}"]`)).toBeVisible();
  await evidence(info, "real-connection-lifecycle", {
    core: (await lab.engine("/version")).version,
    physicalConnections: 2,
    cancelPreservedBoth: true,
    isolatedRuleType: targeted.rule,
    survivingRule: bystander.rule,
    finalControllerConnections: null,
    activeAfterLastClose: 0,
    closedHistory: 2,
  });
});
