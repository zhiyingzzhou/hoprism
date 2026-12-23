export function controlTabKeys(browserName) {
  const modifier = browserName === "webkit" && process.platform === "darwin" ? "Alt+" : "";
  return { next: `${modifier}Tab`, previous: `${modifier}Shift+Tab` };
}

export async function pressEditorShortcut(editor, key) {
  // Monaco uses the browser user agent. WebKit can report Macintosh on a Linux runner.
  const modifier = await editor.evaluate(() =>
    navigator.userAgent.includes("Macintosh") ? "Meta" : "Control",
  );
  await editor.press(`${modifier}+${key}`);
}

export async function pick(trigger, label) {
  await trigger.click();
  const list = trigger.page().getByRole("listbox");
  const option =
    typeof label === "number"
      ? list.getByRole("option").nth(label)
      : list.getByRole("option", { name: label, exact: true });
  await option.click();
}

export async function answer(page, accept) {
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: accept ? "确认" : "取消", exact: true })
    .click();
}

export async function setExpanded(trigger, expanded = true) {
  if ((await trigger.getAttribute("aria-expanded")) !== String(expanded)) await trigger.click();
}

// A virtual list can keep adjusting its offset as newly visible rows are measured.
export async function settledScrollTop(list) {
  return list.evaluate(async (element) => {
    let previousTop,
      previousHeight,
      stableFrames = 0;
    while (stableFrames < 3) {
      await new Promise(requestAnimationFrame);
      const { scrollTop, scrollHeight } = element;
      stableFrames =
        scrollTop === previousTop && scrollHeight === previousHeight ? stableFrames + 1 : 0;
      previousTop = scrollTop;
      previousHeight = scrollHeight;
    }
    return element.scrollTop;
  });
}
