import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });

test("WebDAV history restores only the instance library, keeps panel preferences and confirms delete", async ({
  page,
  lab,
}, info) => {
  const password = randomUUID(),
    root = `${lab.origin}/api`,
    backend = `${root}/backends/primary`;
  const fixture = spawn(
    "go",
    ["run", fileURLToPath(new URL("./fixtures/webdav.go", import.meta.url))],
    {
      cwd: fileURLToPath(new URL("../../apps/api/", import.meta.url)),
      env: { ...process.env, HOPRISM_TEST_DAV_PASSWORD: password },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const closed = once(fixture, "close"),
    output = createInterface({ input: fixture.stdout });
  try {
    const [address] = await Promise.race([
      once(output, "line"),
      closed.then(() => {
        throw Error("WebDAV fixture did not start");
      }),
    ]);
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/vault\/$/);
    const read = async (path) => (await page.request.get(root + path)).json();
    const profile = {
      name: "Saved WebDAV draft",
      url: "",
      content: 'rules: ["MATCH,DIRECT"]',
      interval: 0,
      override: "",
    };
    const created = await page.request.post(`${backend}/profiles`, {
      headers: lab.sourceHeaders,
      data: profile,
    });
    expect(created.status()).toBe(201);
    const profileID = (await created.json()).id;
    const currentProfile = async () =>
      (await (await page.request.get(`${backend}/profiles/${profileID}`)).json()).name;
    const initialRules = (await lab.engine("/rules")).rules;
    await page.request.patch(`${root}/settings`, { data: { logLimit: 321 } });
    await openPage(page, lab, "/settings");
    await page.getByRole("button", { name: "备份设置", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "备份设置", exact: true }),
      remote = settings.getByRole("region", { name: "WebDAV 备份" });
    await remote.getByRole("button", { name: "配置 WebDAV" }).click();
    const editor = page.getByRole("dialog", { name: "WebDAV 设置" });
    await editor.getByLabel(/WebDAV 服务器地址/).fill(address);
    await editor.getByLabel("用户名").fill("fixture");
    await editor.getByLabel("密码").fill(password);
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(editor).toHaveCount(0);
    expect(JSON.stringify(await read("/webdav"))).not.toContain(password);
    const uploaded = page.waitForResponse(
      (result) =>
        result.url() === `${backend}/webdav/backups` && result.request().method() === "POST",
    );
    await remote.getByRole("button", { name: "备份", exact: true }).click();
    const upload = await uploaded;
    expect(upload.status()).toBe(201);
    const { id } = await upload.json();
    const readFile = () =>
      page.request.get(address + id, {
        headers: {
          Authorization: `Basic ${Buffer.from(`fixture:${password}`).toString("base64")}`,
        },
      });
    const saved = await readFile();
    expect(saved.status()).toBe(200);
    const archived = await saved.json();
    expect(archived.profiles[profileID].name).toBe("Saved WebDAV draft");
    expect(archived.settings).not.toHaveProperty("logLimit");
    expect(JSON.stringify(archived)).not.toContain(password);
    await page.request.patch(`${root}/settings`, { data: { logLimit: 73 } });
    expect(
      (
        await page.request.put(`${backend}/profiles/${profileID}`, {
          headers: lab.sourceHeaders,
          data: { ...profile, name: "Changed draft" },
        })
      ).status(),
    ).toBe(204);
    await remote.getByRole("button", { name: "查看记录" }).click();
    const history = page.getByRole("dialog", { name: "备份记录", exact: true }),
      row = history.getByRole("listitem").filter({ hasText: id });
    await expect(history.getByRole("button", { name: "WebDAV 备份" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await row.getByRole("button", { name: "恢复备份" }).click();
    await page
      .getByRole("dialog", { name: "恢复备份" })
      .getByRole("button", { name: "取消" })
      .click();
    expect((await read("/settings")).logLimit).toBe(73);
    expect(await currentProfile()).toBe("Changed draft");
    await row.getByRole("button", { name: "恢复备份" }).click();
    await page
      .getByRole("dialog", { name: "恢复备份" })
      .getByRole("button", { name: "确认" })
      .click();
    await expect.poll(currentProfile).toBe("Saved WebDAV draft");
    expect((await read("/settings")).logLimit).toBe(73);
    expect((await lab.engine("/rules")).rules).toEqual(initialRules);
    const deleteDialog = page.getByRole("dialog", { name: "删除备份" });
    await row.getByRole("button", { name: "删除备份" }).click();
    await deleteDialog.getByRole("button", { name: "取消" }).click();
    await expect(row).toBeVisible();
    expect((await readFile()).status()).toBe(200);
    await row.getByRole("button", { name: "删除备份" }).click();
    const removed = page.waitForResponse(
      (response) =>
        response.url() === `${backend}/webdav/backups/${id}` &&
        response.request().method() === "DELETE",
    );
    await deleteDialog.getByRole("button", { name: "确认" }).click();
    expect((await removed).status()).toBe(204);
    await expect(history.getByText("暂无备份记录")).toBeVisible();
    await expect(row).toHaveCount(0);
    expect((await readFile()).status()).toBe(404);
    expect(await read("/backends/primary/webdav/backups")).toEqual([]);
    await evidence(info, "webdav-browser", {
      realWebdavService: true,
      authenticatedSourceFileRead: true,
      passwordExcluded: true,
      confirmedRestoreReadBack: true,
      confirmedRestoreKeptPanelPreferences: true,
      kernelRulesUnchanged: true,
      canceledDeleteKeptRemoteFile: true,
      confirmedDeleteStatus: 204,
      deletedFileStatus: 404,
      confirmedDeleteRemovedRemoteFile: true,
    });
  } finally {
    output.close();
    fixture.stdin.end();
    await closed;
  }
});
