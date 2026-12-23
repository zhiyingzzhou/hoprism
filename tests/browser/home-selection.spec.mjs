import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true, groupEngine: true });
test.skip(!process.env.MIHOMO_BIN, "requires a real isolated kernel");

test("home group and node menus stay open through selection and measurement; Escape restores focus", async ({
  page,
  lab,
}, info) => {
  await page.request.patch(`${lab.origin}/api/settings`, {
    data: { testUrl: lab.providerLab.testEndpoint.url },
  });
  await openPage(page, lab, "/");
  const group = page.getByRole("combobox", { name: /^代理组/ });
  const member = page.getByRole("combobox", { name: /^节点/ });
  const list = page.getByRole("listbox");
  await group.click();
  await list.getByRole("option", { name: "节点选择", exact: true }).click();
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(group).toBeFocused();
  await member.press("ArrowDown");
  const option = list.getByRole("option", { name: "日本 · 测试节点", exact: true });
  await option.click();
  const selected = () =>
    lab.engine(`/proxies/${encodeURIComponent("节点选择")}`).then((value) => value.now);
  await expect.poll(selected).toBe("日本 · 测试节点");
  await expect(option).toHaveAttribute("aria-selected", "true");
  const before = lab.providerLab.testEndpoint.requests;
  await page.getByRole("button", { name: "延迟测试", exact: true }).click();
  await expect.poll(() => lab.providerLab.testEndpoint.requests).toBeGreaterThan(before);
  await expect(option).toContainText(/\d+ ms/);
  expect(await selected()).toBe("日本 · 测试节点");
  await page.keyboard.press("Escape");
  await expect(member).toBeFocused();
  await page.getByRole("button", { name: "默认排序", exact: true }).click();
  await expect(page.getByRole("button", { name: "按延迟排序", exact: true })).toBeVisible();
  await page.reload();
  await expect(group).toContainText("节点选择");
  await expect(member).toContainText("日本 · 测试节点");
  await evidence(info, "home-selection", {
    kernelReadback: true,
    realDelayTarget: true,
    persistedGroup: true,
    menuStayedOpenForSelectionAndMeasurement: true,
    keyboardFocusRestored: true,
  });
});
