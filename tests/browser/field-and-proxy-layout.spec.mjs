import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

async function capture(locator, info, name) {
  if (!process.env.HOPRISM_EVIDENCE_DIR) return;
  await mkdir(process.env.HOPRISM_EVIDENCE_DIR, { recursive: true });
  await locator.screenshot({
    path: join(process.env.HOPRISM_EVIDENCE_DIR, `${info.project.name}-${name}.png`),
    animations: "disabled",
    scale: "css",
  });
}

test("keyboard focus stays inside the command search and list navigation works in both skins", async ({
  page,
  lab,
}, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 700 });
  for (const [skin, theme] of [
    ["classic", "light"],
    ["flow", "dark"],
  ]) {
    expect(
      (await page.request.patch(`${lab.origin}/api/settings`, { data: { skin, theme } })).ok(),
    ).toBe(true);
    await openPage(page, lab, "/profiles");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    await expect(page.getByRole("heading", { name: "订阅", exact: true })).toBeVisible();
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "前往工作区" });
    const input = dialog.getByRole("combobox");
    await expect(input).toBeFocused();
    const shell = input.locator("..");
    await expect(shell).toHaveCSS("outline-style", "solid");
    await expect(shell).toHaveCSS("outline-offset", /^-/);
    await expect(input).toHaveCSS("outline-style", "none");
    await expect(input).toHaveCSS("box-shadow", "none");
    await expect(shell).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "关闭对话框" })).toBeInViewport({ ratio: 1 });
    await capture(dialog, info, `command-focus-${skin}`);
    await input.fill("规则");
    await expect(dialog.getByRole("option", { name: "规则", exact: true })).toBeVisible();
    await input.press("Enter");
    await expect(page).toHaveURL(/\/rules$/);
  }
});

test("backup fields keep the switch on the caption line and the unit inside the input", async ({
  page,
  lab,
}, info) => {
  await page.setViewportSize({ width: info.project.name === "mobile" ? 320 : 1200, height: 800 });
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "备份设置", exact: true }).click();
  const section = page.getByRole("region", { name: "自动备份" });
  await expect(section.getByRole("switch")).toHaveCount(2);
  const layout = await section.evaluate((section) => {
    const box = (element) => element.getBoundingClientRect();
    const align = (first, second) =>
      Math.abs(first.top + first.height / 2 - second.top - second.height / 2);
    const switches = [...section.querySelectorAll("[role=switch]")].map((control) => {
      const label = control.closest("label");
      const caption = [...label.childNodes].find(
        (node) => node !== control && node.textContent.trim(),
      );
      const range = document.createRange();
      range.selectNodeContents(caption);
      return {
        offset: align(range.getBoundingClientRect(), box(control)),
        rightInset: box(label).right - box(control).right,
      };
    });
    const input = section.querySelector("input[type=number]");
    const unit = [...input.parentElement.childNodes].find(
      (node) => node !== input && node.textContent.includes("小时"),
    );
    const range = document.createRange();
    range.selectNodeContents(unit);
    const suffix = range.getBoundingClientRect(),
      field = box(input);
    return {
      switches,
      unitInsideInput:
        suffix.left > field.left &&
        suffix.right < field.right &&
        suffix.top >= field.top &&
        suffix.bottom <= field.bottom,
    };
  });
  await capture(section, info, "backup-field-layout");
  await evidence(info, "backup-field-layout", layout);
  for (const item of layout.switches) {
    expect(item.offset).toBeLessThanOrEqual(2);
    expect(item.rightInset).toBeLessThanOrEqual(2);
  }
  expect(layout.unitInsideInput).toBe(true);
});

test("a long subscription node and its protocol badges never invade the delay action or neighboring rows", async ({
  page,
  lab,
}, info) => {
  const name = `${"香港 · 精品线路 ".repeat(12)}长名称末尾`;
  lab.replay.proxies[name] = { ...lab.replay.proxies["Replay B"], name, xudp: true, mptcp: true };
  lab.replay.proxies.LAB.all.unshift(name);
  const answer = await page.request.patch(`${lab.origin}/api/settings`, {
    data: { proxy_layout_column: 1 },
  });
  expect(answer.ok()).toBe(true);
  await page.setViewportSize({ width: info.project.name === "mobile" ? 320 : 1200, height: 800 });
  await openPage(page, lab, "/proxies");
  await setExpanded(page.getByRole("button", { name: "LAB", exact: true }));
  const entry = page.locator(`[data-member="${name}"]`);
  await expect(entry).toBeVisible();
  const group = page.locator('[data-proxy-header="LAB"]');
  const geometry = await entry.evaluate((button) => {
    const bounds = button.getBoundingClientRect();
    const title = [...button.querySelectorAll("span")].find(
      (node) => node.firstChild?.nodeType === Node.TEXT_NODE && node.textContent.startsWith("香港"),
    );
    const titleBox = title.getBoundingClientRect();
    const badges = [...button.querySelectorAll("small")];
    const badge = badges[0].getBoundingClientRect();
    const badgeArea = badges[0].parentElement.getBoundingClientRect();
    const visibleBadgesWhole = badges.every((item) => {
      const rect = item.getBoundingClientRect();
      return (
        rect.top >= badgeArea.bottom ||
        (rect.left >= badgeArea.left &&
          rect.right <= badgeArea.right + 1 &&
          rect.bottom <= badgeArea.bottom + 1)
      );
    });
    const probe = button.parentElement.querySelector(".the-check").getBoundingClientRect();
    return {
      nameIsTruncated: title.scrollWidth > title.clientWidth,
      nameRight: titleBox.right,
      buttonRight: bounds.right,
      textInside: titleBox.top >= bounds.top && titleBox.bottom <= bounds.bottom,
      badgesInside: badge.top >= bounds.top && badge.bottom <= bounds.bottom,
      visibleBadgesWhole,
      actionsClear: Math.max(titleBox.right, badgeArea.right) <= probe.left + 1,
    };
  });
  await capture(page.locator(".proxy-list-scroll"), info, "long-node-layout");
  await evidence(info, "long-node-layout", geometry);
  await expect(group.getByRole("button", { name: "收起代理组" })).toBeVisible();
  expect(geometry.nameIsTruncated).toBe(true);
  expect(
    geometry.textInside &&
      geometry.badgesInside &&
      geometry.visibleBadgesWhole &&
      geometry.actionsClear,
  ).toBe(true);
  await expect(entry).toHaveAccessibleName(/长名称末尾/);
  await expect(entry.locator("[data-tooltip-content]").first()).toHaveAttribute(
    "data-tooltip-content",
    name,
  );
  expect(lab.replay.requests.get("PUT /proxies/LAB") ?? 0).toBe(0);
});
