import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pick, setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

function geometry(panel) {
  const bounds = panel.getBoundingClientRect();
  const checks = [...panel.querySelectorAll('[role="checkbox"]')].map((control) => {
    const label = control.closest("label");
    const text = [...label.childNodes].find((node) => node !== control && node.textContent.trim());
    const range = document.createRange();
    range.selectNodeContents(text);
    const caption = range.getBoundingClientRect(),
      box = control.getBoundingClientRect();
    return {
      label: text.textContent.trim(),
      gap: caption.left - box.right,
      centerOffset: Math.abs(box.top + box.height / 2 - caption.top - caption.height / 2),
    };
  });
  const outside = [
    ...panel.querySelectorAll("input:not([type=hidden]), button, label, legend"),
  ].filter((node) => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && (box.left < bounds.left - 1 || box.right > bounds.right + 1);
  }).length;
  return {
    width: Math.round(bounds.width),
    overflow: panel.scrollWidth - panel.clientWidth,
    outside,
    checks,
  };
}

test("proxy options keep checkbox captions, fields and actions aligned as the available space changes", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/proxies");
  await setExpanded(page.getByRole("button", { name: "显示选项", exact: true }));
  const panel = page.getByRole("complementary", { name: "搜索与显示选项" }),
    mobile = info.project.name === "mobile";
  const measurements = [];
  for (const width of mobile ? [390, 320] : [983, 1240]) {
    await page.setViewportSize({ width, height: mobile ? 844 : 820 });
    const result = await panel.evaluate(geometry);
    if (process.env.HOPRISM_EVIDENCE_DIR && [390, 983].includes(width)) {
      await mkdir(process.env.HOPRISM_EVIDENCE_DIR, { recursive: true });
      await panel.screenshot({
        path: join(process.env.HOPRISM_EVIDENCE_DIR, `proxy-options-${width}.png`),
        scale: "css",
        animations: "disabled",
      });
    }
    expect(result.checks.length).toBeGreaterThan(0);
    for (const check of result.checks) {
      expect(check.gap, check.label).toBeGreaterThan(0);
      expect(check.centerOffset, check.label).toBeLessThanOrEqual(3);
    }
    expect(result.overflow).toBeLessThanOrEqual(1);
    expect(result.outside).toBe(0);
    if (mobile) {
      const searchBox = await panel
        .getByRole("textbox", { name: "筛选节点或代理组" })
        .boundingBox();
      const searchMode = await panel
        .getByRole("button", { name: "切换代理搜索模式" })
        .boundingBox();
      expect(searchMode.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
    }
    measurements.push({
      panelWidth: result.width,
      checkboxes: result.checks.length,
      maxCenterOffsetPx: Math.max(...result.checks.map((check) => check.centerOffset)),
      overflow: result.overflow,
    });
  }
  const toggle = panel.getByRole("checkbox", {
    name: "双列显示代理组",
    exact: true,
  });
  await panel.getByText("双列显示代理组", { exact: true }).click();
  await expect(toggle).toBeChecked();
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).not.toBeChecked();
  await pick(panel.getByRole("combobox", { name: "生效路径", exact: true }), "LAB");
  await expect(panel.getByText("LAB → Replay A", { exact: true })).toBeVisible();
  expect(
    [...lab.replay.requests.keys()].filter(
      (path) => path.startsWith("PUT /proxies/") || path.includes("/delay"),
    ),
  ).toEqual([]);
  await evidence(info, "proxy-options-layout", {
    measurements,
    labelAndKeyboardToggle: true,
    pathReadWithoutSelectionOrProbe: true,
  });
});

for (const skin of ["classic", "flow"]) {
  test(`the folder editor sits on the search panel surface in ${skin}`, async ({
    page,
    lab,
  }, info) => {
    const settings = await page.request.patch(`${lab.origin}/api/settings`, {
      data: { skin, theme: "system" },
    });
    expect(settings.ok()).toBe(true);
    if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
    await openPage(page, lab, "/proxies");
    await setExpanded(page.getByRole("button", { name: "显示选项", exact: true }));
    const panel = page.getByRole("complementary", { name: "搜索与显示选项" });
    const toggle = panel.getByRole("button", { name: "文件夹", exact: true });
    await setExpanded(toggle);
    const name = panel.getByRole("textbox", { name: "新文件夹名称" });
    const create = panel.getByRole("button", { name: "创建", exact: true });
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(panel.locator(".proxy-option-folders")).toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      await expect(name).toBeEditable();
      await expect(create).toBeDisabled();
      expect((await panel.evaluate(geometry)).outside).toBe(0);
      await name.focus();
      await expect(name).toHaveCSS("outline-style", "solid");
    }
    const longName = "日常设备与远程工作的代理代理组".repeat(3);
    await name.fill(longName);
    await create.click();
    const folders = panel.getByRole("combobox", { name: "文件夹", exact: true });
    await pick(folders, longName);
    await expect(folders).toHaveText(longName);
    expect((await panel.evaluate(geometry)).outside).toBe(0);
    if (info.project.name === "mobile") {
      const [toggleBox, foldersBox] = await Promise.all([
        toggle.boundingBox(),
        folders.boundingBox(),
      ]);
      expect(foldersBox.y).toBeGreaterThanOrEqual(toggleBox.y + toggleBox.height);
    }
  });
}
