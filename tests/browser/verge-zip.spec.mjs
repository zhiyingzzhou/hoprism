import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test("Verge ZIP restores only drafts, round-trips, and requires an explicit successful publish to change the kernel", async ({
  page,
  lab,
}, info) => {
  const api = `${lab.origin}/api`,
    root = `${api}/backends/primary`,
    source = lab.publishSource('rules: ["MATCH,REJECT"]');
  const read = async (path) =>
    (await page.request.get(root + path, { headers: lab.sourceHeaders })).json();
  const script = fileURLToPath(new URL("./fixtures/verge_zip.py", import.meta.url));
  const fixture = (bad = false) =>
    execFileSync("python3", [script, source.url, ...(bad ? ["--invalid"] : [])]);
  await page.request.patch(`${api}/settings`, { data: { theme: "dark", logLimit: 121 } });
  const oldRules = (await lab.engine("/rules")).rules,
    oldState = await read("/state");
  const revisions = () => read("/revisions"),
    oldRevisions = await revisions();
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "备份设置", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "备份设置", exact: true }),
    history = page.getByRole("dialog", { name: "备份记录", exact: true });
  const confirm = page.getByRole("dialog", { name: "恢复备份", exact: true });
  async function upload(buffer) {
    if (await history.isVisible())
      await history.getByRole("button", { name: "关闭", exact: true }).click();
    const pending = page.waitForResponse(
      (response) =>
        response.url() === `${root}/backups/verge` && response.request().method() === "POST",
    );
    await modal
      .getByLabel("备份文件")
      .setInputFiles({ name: "linux-backup-fixture.zip", mimeType: "application/zip", buffer });
    const result = await pending;
    expect(result.status()).toBe(201);
    await expect(history).toBeVisible();
    return (await result.json()).id;
  }
  const firstId = await upload(fixture()),
    row = history.getByRole("listitem").filter({ hasText: firstId });
  await expect(row).toContainText("Verge 订阅库");
  const beforeRestore = await read(`/backups/${firstId}`);
  expect(beforeRestore.settings.profileOrder).toEqual(["LSecond", "RPrimary"]);
  expect(beforeRestore.profiles.RPrimary.option).toMatchObject({
    timeout_seconds: 37,
    allow_auto_update: false,
  });
  expect(JSON.stringify(beforeRestore)).not.toContain("fixture-host-only");
  expect(beforeRestore.state.profile).toBe("RPrimary");
  expect(await read("/state")).toEqual(oldState);
  expect((await lab.engine("/rules")).rules).toEqual(oldRules);
  await row.getByRole("button", { name: "恢复备份" }).click();
  await confirm.getByRole("button", { name: "取消" }).click();
  expect(await read("/state")).toEqual(oldState);
  await row.getByRole("button", { name: "恢复备份" }).click();
  const restored = page.waitForResponse(
    (response) => response.url() === `${root}/backups/${firstId}/restore`,
  );
  await confirm.getByRole("button", { name: "确认" }).click();
  expect((await restored).status()).toBe(204);
  expect((await lab.engine("/rules")).rules).toEqual(oldRules);
  expect(await revisions()).toEqual(oldRevisions);
  expect((await read("/state")).profile).toBe(oldState.profile);
  expect((await read("/profiles")).map((profile) => profile.id)).toEqual(["LSecond", "RPrimary"]);
  expect((await lab.publish({ profile: "RPrimary", group: "", hops: [] })).status()).toBe(200);
  const rules = async () =>
    (await lab.engine("/rules")).rules.map((rule) => [rule.type, rule.payload, rule.proxy]);
  const expected = await rules();
  expect(expected.map((item) => item[1])).toContain("local-script.fixture.invalid");
  expect(expected.map((item) => item[1])).toContain("portable.fixture.invalid");
  expect((await lab.engine("/proxies/Portable")).all).toEqual(["Portable leaf", "DIRECT"]);
  const settings = await (await page.request.get(`${api}/settings`)).json();
  expect(settings).toMatchObject({ theme: "dark", logLimit: 121 });
  expect(settings).not.toHaveProperty("profileOrder");
  expect(source.requests).toBe(0);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    row.getByRole("button", { name: "导出 Verge ZIP" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/i);
  const secondId = await upload(await readFile(await download.path())),
    round = await read(`/backups/${secondId}`);
  expect(round.state.profile).toBe("RPrimary");
  expect(round.settings.profileOrder).toEqual(beforeRestore.settings.profileOrder);
  expect(round.profiles.RPrimary.option).toEqual(beforeRestore.profiles.RPrimary.option);
  const badId = await upload(fixture(true)),
    beforeRevisions = await revisions();
  expect(
    (
      await page.request.post(`${root}/backups/${badId}/restore`, {
        headers: lab.sourceHeaders,
      })
    ).status(),
  ).toBe(204);
  expect(await rules()).toEqual(expected);
  const beforeFailure = await read("/state");
  expect((await lab.publish({ profile: "RPrimary", group: "", hops: [] })).status()).toBe(422);
  expect(await rules()).toEqual(expected);
  expect(await read("/state")).toEqual(beforeFailure);
  expect(await revisions()).toEqual(beforeRevisions);
  expect(source.requests).toBe(0);
  await evidence(info, "verge-zip", {
    kernel: (await lab.engine("/version")).version,
    desktopLayout: "v2.5.10 (independent generated fixture)",
    profiles: 2,
    stagedBeforeRestore: true,
    cancelPreservedState: true,
    restoreOnlyChangesLibrary: true,
    orderAndFieldsRestored: true,
    matchingRulesAndProxyGroupAfterExplicitApply: true,
    remoteFeedRequests: source.requests,
    hostSettingsExcluded: true,
    roundTrip: true,
    badPublishStatus: 422,
    oldStateRevisionsAndRulesIntact: true,
  });
});
