import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for real-core acceptance");
const feed = (domain) =>
  JSON.stringify({
    proxies: [{ name: "Timer-A", type: "http", server: "127.0.0.1", port: 43115 }],
    "proxy-groups": [{ name: "LAB", type: "select", proxies: ["DIRECT", "Timer-A"] }],
    rules: [`DOMAIN,${domain},DIRECT`, "MATCH,LAB"],
  });

test("scheduled refresh with the page closed stages new rules until explicitly applied", async ({
  page,
  lab,
  request,
}, info) => {
  test.skip(info.project.name !== "desktop", "The scheduler runs on the server");
  test.setTimeout(170_000);
  const backend = `${lab.origin}/api/backends/primary`;
  const initialRules = await lab.engine("/rules");
  await openPage(page, lab, "/profile");
  const source = lab.publishSource(feed("before.fixture.invalid"));
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const modal = page.getByRole("dialog");
  await modal.getByLabel("名称", { exact: true }).fill("Schedule laboratory");
  await modal.getByLabel("订阅链接").fill(source.url);
  await modal.getByLabel(/更新间隔/).fill("1");
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  await expect(modal).not.toBeVisible();
  expect(await lab.engine("/rules")).toEqual(initialRules);
  const [profile] = await (
    await request.get(`${backend}/profiles`, { headers: lab.sourceHeaders })
  ).json();
  await page.getByRole("button", { name: "Schedule laboratory", exact: true }).click();
  // Closing the tab before the panel commits the active profile can cancel the request.
  await expect(page.locator(`[data-profile-id="${profile.id}"]`)).toHaveAttribute(
    "aria-current",
    "true",
  );
  expect((await lab.engine("/rules")).rules[0]?.payload).toBe("before.fixture.invalid");
  await page.close();
  expect(source.requests).toBe(1);
  source.replace(feed("after.fixture.invalid"));
  const started = performance.now();
  await expect
    .poll(
      async () =>
        (await (await request.get(`${backend}/state`, { headers: lab.sourceHeaders })).json())
          .pendingChanges,
      {
        timeout: 145_000,
        intervals: [2500],
      },
    )
    .toBe(true);
  expect(source.requests).toBe(2);
  expect((await lab.engine("/rules")).rules[0]?.payload).toBe("before.fixture.invalid");
  const applied = await lab.publish({ profile: profile.id, hops: [], group: "" });
  expect(applied.ok(), await applied.text()).toBe(true);
  expect((await lab.engine("/rules")).rules[0]?.payload).toBe("after.fixture.invalid");
  await evidence(info, "scheduler", {
    core: (await lab.engine("/version")).version,
    intervalMinutes: 1,
    pageClosed: true,
    unchangedUntilExplicitApply: true,
    elapsedSeconds: Math.round((performance.now() - started) / 1000),
  });
});

test("Base64 file and node URI editor; export, delete, import and restore a subscription library without publishing", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/profile");
  const initialRules = await lab.engine("/rules");
  const modal = page.getByRole("dialog"),
    save = () => modal.getByRole("button", { name: "保存", exact: true }).click();
  const credentials = Buffer.from("aes-128-gcm:fixture-only").toString("base64url"),
    uri = (node) => `ss://${credentials}@127.0.0.1:43111#${encodeURIComponent(node)}`;
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await modal.getByRole("combobox", { name: "类型" }).click();
  await page.getByRole("option", { name: "本地" }).click();
  const chooser = page.waitForEvent("filechooser");
  await modal.getByRole("button", { name: "选择文件", exact: true }).click();
  await (await chooser).setFiles({
    name: "File profile.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(Buffer.from(uri("File node")).toString("base64")),
  });
  await save();
  await expect(modal).not.toBeVisible();
  const profiles = async () =>
    (await page.request.get(`${lab.origin}/api/backends/primary/profiles`)).json();
  const [original] = await profiles();
  expect(original.nodes).toEqual(["File node"]);
  const openFileMenu = () =>
    info.project.name === "desktop"
      ? page
          .getByRole("button", { name: "File profile.txt", exact: true })
          .click({ button: "right" })
      : page.getByRole("button", { name: "File profile.txt 菜单" }).click();
  await openFileMenu();
  await page.getByRole("menuitem", { name: "编辑节点", exact: true }).click();
  await modal.getByRole("textbox", { name: "节点链接" }).fill(uri("Added node"));
  await modal.getByRole("button", { name: "添加后置代理节点" }).click();
  await expect(modal.getByText("Added node", { exact: true })).toBeVisible();
  await save();
  await expect(modal).not.toBeVisible();
  expect((await profiles())[0].nodes).toEqual(["Added node", "File node"]);
  const showBackup = async () => {
    await page.goto(`${lab.origin}/settings`);
    await page.getByRole("button", { name: "备份设置" }).click();
  };
  await showBackup();
  await modal
    .getByRole("region", { name: "本地备份" })
    .getByRole("button", { name: "备份", exact: true })
    .click();
  await modal
    .getByRole("region", { name: "本地备份" })
    .getByRole("button", { name: "查看记录" })
    .click();
  await expect(modal.getByRole("button", { name: "导出备份" })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    modal.getByRole("button", { name: "导出备份" }).click(),
  ]);
  const file = await download.path();
  await modal.getByRole("button", { name: "删除备份" }).click();
  await page
    .getByRole("dialog", { name: "删除备份" })
    .getByRole("button", { name: "确认" })
    .click();
  await expect(modal.getByRole("button", { name: "导出备份" })).toHaveCount(0);
  await page.goto(`${lab.origin}/profile`);
  await openFileMenu();
  await page.getByRole("menuitem", { name: "编辑信息" }).click();
  await modal.getByLabel("名称", { exact: true }).fill("Renamed");
  await save();
  await expect(modal).not.toBeVisible();
  expect((await profiles())[0].name).toBe("Renamed");
  await showBackup();
  await modal.getByLabel("备份文件").setInputFiles(file);
  await expect(modal.getByRole("button", { name: "恢复备份" })).toBeVisible();
  await modal.getByRole("button", { name: "恢复备份" }).click();
  await page
    .getByRole("dialog", { name: "恢复备份" })
    .getByRole("button", { name: "确认" })
    .click();
  await expect.poll(async () => (await profiles())[0].name).toBe("File profile.txt");
  expect((await profiles())[0].id).toBe(original.id);
  expect(await lab.engine("/rules")).toEqual(initialRules);
  expect((await lab.engine("/proxies")).proxies).not.toHaveProperty("Added node");
  const applied = await lab.publish({ profile: original.id, group: "", hops: [] });
  expect(applied.ok(), await applied.text()).toBe(true);
  expect((await lab.engine("/proxies/Added%20node")).name).toBe("Added node");
  await evidence(info, "profile-backup", {
    core: (await lab.engine("/version")).version,
    base64File: true,
    uriParsedByCore: true,
    downloadedArchiveReimported: true,
    originalIdAndNodeRestored: true,
  });
});
