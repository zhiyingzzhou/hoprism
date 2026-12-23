import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });

test("rule actions edit only the draft, reject stale edits, and take effect on publish", async ({
  page,
  lab,
  context,
}, info) => {
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1448, height: 1086 });
  const path = "/api/backends/primary/rule-source";
  const domains = Array.from(
    { length: 150 },
    (_, index) => `node-${String(index + 1).padStart(3, "0")}.fixture.invalid`,
  );
  const records = domains.map((domain) => `DOMAIN,${domain},DIRECT`).concat("MATCH,DIRECT");
  const library = `${lab.origin}/api/backends/primary/profiles`;
  const profile = await page.request.post(library, {
    headers: lab.sourceHeaders,
    data: {
      name: "本地规则验收",
      content: `# Keep local comments\nrules:\n${records.map((item) => `  - ${item}`).join("\n")}`,
      url: "",
      interval: 0,
      override: "",
    },
  });
  expect(profile.status()).toBe(201);
  const { id } = await profile.json();
  await lab.publish({ profile: id, hops: [], group: "" });
  const source = await (await page.request.get(lab.origin + path)).json();
  expect(source.rules).toEqual(records);
  await openPage(page, lab, "/rules");
  const viewport = page.locator(".rule-sheet .stream-list");
  await expect(
    page.locator('[data-rule-index="0"]').getByRole("button", { name: "编辑规则" }),
  ).toBeAttached();
  for (const input of ["mouse", "keyboard"]) {
    await viewport.evaluate((element) =>
      element.scrollTo({ top: element.scrollHeight, behavior: "instant" }),
    );
    await expect(page.locator('[data-rule-index="150"]')).toBeVisible();
    const top = page.getByRole("button", { name: "返回顶部" });
    if (input === "mouse") await top.click();
    else await top.press("Enter");
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);
    await expect(page.locator('[data-rule-index="0"]')).toBeInViewport();
  }
  const item = page.locator('[data-rule-index="6"]'),
    filter = page.getByRole("textbox", { name: "筛选规则" });
  await item.hover();
  await expect(item.getByRole("button", { name: "编辑规则" })).toBeVisible();
  if (process.env.HOPRISM_EVIDENCE_DIR) {
    await mkdir(process.env.HOPRISM_EVIDENCE_DIR, { recursive: true });
    await page.screenshot({
      path: join(process.env.HOPRISM_EVIDENCE_DIR, `${info.project.name}-reference-05-rules.png`),
      animations: "disabled",
      scale: "css",
    });
  }
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: lab.origin });
  await item.getByRole("button", { name: "复制规则" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(records[6]);
  const draft = "DOMAIN,edited.fixture.invalid,REJECT";
  await filter.fill(domains[6]);
  await item.getByRole("button", { name: "编辑规则" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑规则" });
  await dialog.getByLabel("规则内容").fill(`BAD-KIND,${domains[6]},DIRECT`);
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog.getByRole("alert")).toContainText("不支持的规则类型");
  expect(await (await page.request.get(lab.origin + path)).json()).toEqual(source);
  await dialog.getByLabel("规则内容").fill(draft);
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await lab.engine("/rules")).rules[6].payload).toBe(domains[6]);
  await lab.publish({ profile: id, hops: [], group: "" });
  expect((await lab.engine("/rules")).rules[6]).toMatchObject({
    payload: "edited.fixture.invalid",
    proxy: "REJECT",
  });
  const conflict = await page.request.patch(lab.origin + path, {
    headers: lab.sourceHeaders,
    data: { profile: id, revision: source.revision, index: 6, original: records[6] },
  });
  expect(conflict.status()).toBe(409);
  await page.reload();
  await filter.fill("edited.fixture.invalid");
  await item.getByRole("button", { name: "删除规则" }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: "删除规则" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await lab.engine("/rules")).rules).toHaveLength(records.length);
  await lab.publish({ profile: id, hops: [], group: "" });
  expect((await lab.engine("/rules")).rules).toHaveLength(records.length - 1);
  const persisted = await (await page.request.get(`${library}/${id}`)).json();
  expect(persisted.content).toContain("# Keep local comments");
  expect(persisted.content).not.toContain("edited.fixture.invalid");
  expect(persisted.content).not.toContain(domains[6]);
  await evidence(info, "rule-source-real", {
    runtime: (await lab.engine("/version")).version,
    savedDraftDoesNotPublish: true,
    staleStatus: conflict.status(),
    remainingRules: records.length - 1,
    sourceCommentPreserved: true,
  });
});
