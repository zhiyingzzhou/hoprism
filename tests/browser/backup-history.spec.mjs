import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });

test("backup history paginates local files, separates WebDAV and published revisions, and confirms the selected file", async ({
  page,
  lab,
}, info) => {
  const root = `${lab.origin}/api/backends/primary`,
    ids = [];
  for (let index = 0; index < 9; index++) {
    const result = await page.request.post(`${root}/backups`, { headers: lab.sourceHeaders });
    expect(result.status()).toBe(201);
    ids.push((await result.json()).id);
  }
  const remoteRequests = [];
  page.on("request", (request) => {
    if (request.url() === `${root}/webdav/backups`) remoteRequests.push(request.method());
  });
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "备份设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "备份设置", exact: true }),
    history = page.getByRole("dialog", { name: "备份记录", exact: true });
  await settings
    .getByRole("region", { name: "本地备份" })
    .getByRole("button", { name: "查看记录" })
    .click();
  const records = history
    .getByRole("list", { name: "备份文件" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: "删除备份" }) });
  await expect(records).toHaveCount(8);
  await history.getByRole("button", { name: "下一页" }).click();
  await expect(records).toHaveCount(1);
  await expect(records).toContainText(ids[0]);
  const confirm = page.getByRole("dialog", { name: "删除备份" });
  const remove = records.getByRole("button", { name: "删除备份" });
  // Finish a list update as the confirmation closes, before focus returns to its opener.
  await history.evaluate((frame) => {
    const pending = frame.appendChild(document.createElement("span"));
    const observer = new MutationObserver(() => {
      if (frame.ariaHidden === "true") return;
      observer.disconnect();
      pending.remove();
    });
    observer.observe(frame, { attributes: true, attributeFilter: ["aria-hidden"] });
  });
  await remove.focus();
  await remove.press("Enter");
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(remove).toBeFocused();
  await expect(records).toContainText(ids[0]);
  await remove.click();
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(records).toHaveCount(1);
  await history.getByRole("button", { name: "WebDAV 备份" }).click();
  await expect(history).toContainText("配置 WebDAV 后");
  await expect(records).toHaveCount(0);
  expect(remoteRequests).toEqual([]);
  await history.getByRole("button", { name: "本地备份" }).click();
  await expect(records).toHaveCount(8);
  await history.getByRole("button", { name: "下一页" }).click();
  await remove.click();
  await confirm.getByRole("button", { name: "确认" }).click();
  await expect(records).toHaveCount(8);
  await expect(history.getByRole("button", { name: "下一页" })).toHaveCount(0);
  const stored = await (await page.request.get(`${root}/backups`)).json();
  expect(stored.map((item) => item.id).sort()).toEqual(ids.slice(1).sort());
  await history.getByRole("button", { name: "关闭", exact: true }).click();
  await settings.getByRole("button", { name: "配置发布记录" }).click();
  const pubDialog = page.getByRole("dialog", { name: "配置发布记录" });
  await expect(pubDialog).toBeVisible();
  const pubContent = pubDialog.locator("li, p").first();
  await expect(pubContent).toBeVisible();
  const pubTitleBox = await pubDialog
    .getByRole("heading", { name: "配置发布记录", exact: true })
    .boundingBox();
  const pubContentBox = await pubContent.boundingBox();
  expect(pubTitleBox && pubContentBox).toBeTruthy();
  expect(Math.abs(pubContentBox.x - pubTitleBox.x)).toBeLessThanOrEqual(2);
  await evidence(info, "backup-history", {
    pageSize: 8,
    initialRecords: 9,
    remainingRecords: stored.length,
    cancelKeptFile: true,
    removedOnlySelected: true,
    sourceSwitchResetPage: true,
    unconfiguredWebdavRequests: 0,
    separatePublicationDialog: true,
  });
});
