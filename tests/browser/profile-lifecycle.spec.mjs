import { pick, pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires an isolated remote Mihomo core");
const instance = "/api/backends/primary",
  statePath = `${instance}/state`,
  sourcePath = `${instance}/profiles`;
const read = async (page, lab, path) => (await page.request.get(lab.origin + path)).json();
const input = (name, content) => ({
  name,
  content: content ?? `rules: ['DOMAIN,${name}.example,DIRECT','MATCH,DIRECT']`,
  url: "",
  interval: 0,
  override: "",
});
async function create(page, lab, name, content) {
  const res = await page.request.post(lab.origin + sourcePath, {
    headers: lab.sourceHeaders,
    data: input(name, content),
  });
  expect(res.status()).toBe(201);
  return res.json();
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
async function menu(page, name, action, mobile, touchName = name) {
  if (mobile) await button(page, `${touchName} 菜单`).tap();
  else await button(page, name).click({ button: "right" });
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test.describe("on-demand startup config", () => {
  test.use({ freshWorkspace: true });

  test.beforeEach(async ({ page, lab }) => {
    const { url, secret } = lab.setup;
    const response = await page.request.post(`${lab.origin}/api/backends`, {
      data: { name: "Custom", kind: "mihomo", url, secret },
    });
    expect(response.status()).toBe(204);
    const [backend] = await read(page, lab, "/api/backends");
    lab.sourceHeaders["X-Hoprism-Source"] = backend.sourceVersion;
    await create(page, lab, "candidate");
    await openPage(page, lab, "/profile");
  });

  test("saving during preview never activates until explicitly confirmed", async ({
    page,
    lab,
  }, info) => {
    const preview = () => menu(page, "candidate", "预览发布变更", info.project.name === "mobile");
    const confirm = button(page, "确认发布到内核");
    await button(page, "candidate").click();
    await expect(button(page, "保存并启用")).toBeDisabled();
    await button(page, "取消").click();

    let dialogsWhileChecking;
    await page.route(
      "**/state/preview*",
      async (route) => {
        dialogsWhileChecking = await page.getByRole("dialog").count();
        await route.continue();
      },
      { times: 1 },
    );
    const writes = [];
    page.on("request", (req) => {
      if (req.method() === "PUT") writes.push(new URL(req.url()).pathname);
    });
    await preview();
    await page.getByLabel("启动配置 YAML（config.yaml）").fill(lab.setup.bootDocument);
    expect(dialogsWhileChecking).toBe(0);
    await button(page, "保存并预览").click();
    await expect(confirm).toBeEnabled();
    await button(page, "取消").click();
    expect(writes).toEqual([`${instance}/baseline`]);
    expect((await read(page, lab, statePath)).profile).toBe("");
    expect((await lab.engine("/rules")).rules[0].proxy).toBe("LAB");

    await preview();
    await confirm.click();
    await expect(button(page, "candidate")).toHaveAttribute("aria-pressed", "true");
    expect(writes).toEqual([`${instance}/baseline`, statePath]);
    expect((await lab.engine("/rules")).rules[0].payload).toBe("candidate.example");
  });

  test("explicit activation resumes after registration", async ({ page, lab }) => {
    await button(page, "candidate").click();
    await page.getByLabel("启动配置 YAML（config.yaml）").fill(lab.setup.bootDocument);
    await button(page, "保存并启用").click();
    await expect(button(page, "candidate")).toHaveAttribute("aria-pressed", "true");
    expect((await lab.engine("/rules")).rules[0].payload).toBe("candidate.example");
  });

  for (const action of ["预览", "启用"]) {
    test(`retry after a failed state read resumes ${action} without saving twice`, async ({
      page,
      lab,
    }, info) => {
      if (action === "预览")
        await menu(page, "candidate", "预览发布变更", info.project.name === "mobile");
      else await button(page, "candidate").click();
      await page.getByLabel("启动配置 YAML（config.yaml）").fill(lab.setup.bootDocument);
      const writes = [];
      page.on("request", (req) => {
        if (req.method() === "PUT") writes.push(new URL(req.url()).pathname);
      });
      await page.route("**/primary/state", (route) => route.fulfill({ status: 503 }), { times: 1 });
      await button(page, `保存并${action}`).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("启动配置已保存");
      expect(writes).toEqual([`${instance}/baseline`]);
      await dialog.getByRole("button", { name: "重试", exact: true }).click();
      if (action === "预览") {
        await expect(button(page, "确认发布到内核")).toBeEnabled();
        expect(writes).toEqual([`${instance}/baseline`]);
        expect((await read(page, lab, statePath)).profile).toBe("");
      } else {
        await expect(button(page, "candidate")).toHaveAttribute("aria-pressed", "true");
        expect(writes).toEqual([`${instance}/baseline`, statePath]);
      }
    });
  }
});

test("deletion cannot switch the active core or remove its active profile", async ({
  page,
  lab,
}, info) => {
  const [first, second, third] = await Promise.all(
    ["first", "second", "third"].map((name) => create(page, lab, name)),
  );
  expect((await read(page, lab, statePath)).profile).toBe("");
  await openPage(page, lab, "/profile");
  await button(page, "first").click();
  await expect.poll(async () => (await read(page, lab, statePath)).profile).toBe(first.id);
  await menu(page, "first", "删除", info.project.name === "mobile");
  const response = page.waitForResponse(
    (reply) =>
      reply.request().method() === "DELETE" && reply.url().endsWith(`/profiles/${first.id}`),
  );
  await button(page, "确认").click();
  expect((await response).status()).toBe(409);
  const batch = await page.request.post(`${lab.origin + sourcePath}/delete`, {
    headers: lab.sourceHeaders,
    data: [first.id, second.id],
  });
  expect(batch.status()).toBe(409);
  expect(await read(page, lab, sourcePath)).toHaveLength(3);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("first.example");
  await lab.publish({ profile: third.id, group: "", hops: [] });
  expect(
    (
      await page.request.post(`${lab.origin + sourcePath}/delete`, {
        headers: lab.sourceHeaders,
        data: [first.id, second.id],
      })
    ).status(),
  ).toBe(204);
  await lab.restartApi();
  expect((await read(page, lab, sourcePath)).map((item) => item.id)).toEqual([third.id]);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("third.example");
  await evidence(info, "active-removal", {
    activeDeleteStatus: 409,
    batchAtomic: true,
    explicitSwitchRequired: true,
    inactiveDeletionSurvivesRestart: true,
  });
});

test("used chain members are protected until the operator explicitly disconnects", async ({
  page,
  lab,
}, info) => {
  const node = (name, port) => ({ name, type: "http", server: "127.0.0.1", port });
  const main = await create(
      page,
      lab,
      "main",
      JSON.stringify({
        proxies: [node("First", 43101)],
        "proxy-groups": [{ name: "Route", type: "select", proxies: ["DIRECT", "First"] }],
        rules: ["MATCH,Route"],
      }),
    ),
    other = await create(page, lab, "other", JSON.stringify({ proxies: [node("Second", 43102)] })),
    bad = await create(page, lab, "invalid", "rules: ['MATCH,MissingTarget']");
  await expect(await lab.publish({ profile: main.id, group: "", hops: [] })).toBeOK();
  const applied = await lab.publish({
    profile: main.id,
    group: "Route",
    hops: [
      { profile: main.id, node: "First" },
      { profile: other.id, node: "Second" },
    ],
  });
  expect(applied.status(), await applied.text()).toBe(200);
  const before = await read(page, lab, statePath),
    choice = (await lab.engine("/proxies/Route")).now;
  const refused = await page.request.post(`${lab.origin + sourcePath}/delete`, {
    headers: lab.sourceHeaders,
    data: [bad.id, other.id],
  });
  expect(refused.status()).toBe(409);
  expect(await read(page, lab, statePath)).toEqual(before);
  expect(await read(page, lab, sourcePath)).toHaveLength(3);
  expect((await lab.engine("/proxies/Route")).now).toBe(choice);
  await lab.publish({ profile: main.id, group: "", hops: [] });
  expect(
    (
      await page.request.delete(`${lab.origin + sourcePath}/${other.id}`, {
        headers: lab.sourceHeaders,
      })
    ).status(),
  ).toBe(204);
  expect((await lab.engine("/proxies/Route")).now).toBe(before.previous);
  expect((await read(page, lab, sourcePath)).map((item) => item.id).sort()).toEqual(
    [main.id, bad.id].sort(),
  );
  await evidence(info, "delete-rollback", {
    noPartialDeletion: true,
    runningChoicePreserved: true,
    explicitDisconnect: true,
    previousChoiceRestored: true,
  });
});

test("rollback only publishes the named instance revision after checking source and version", async ({
  page,
  lab,
}) => {
  const first = await create(page, lab, "earlier"),
    second = await create(page, lab, "later");
  await expect(await lab.publish({ profile: first.id, group: "", hops: [] })).toBeOK();
  await expect(await lab.publish({ profile: second.id, group: "", hops: [] })).toBeOK();
  const revision = (await read(page, lab, `${instance}/revisions`)).find(
    (item) => item.profile === first.id,
  );
  expect(revision).toBeTruthy();
  const url = `${lab.origin + instance}/revisions/${revision.id}`;
  const current = await read(page, lab, statePath);
  expect(
    (
      await page.request.post(url, {
        headers: { ...lab.sourceHeaders, "X-Hoprism-Revision": "stale" },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await page.request.post(url, {
        headers: { "X-Hoprism-Source": "other-connection", "X-Hoprism-Revision": current.version },
      })
    ).status(),
  ).toBe(409);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("later.example");
  expect(
    (
      await page.request.post(url, {
        headers: { ...lab.sourceHeaders, "X-Hoprism-Revision": current.version },
      })
    ).status(),
  ).toBe(204);
  expect((await lab.engine("/rules")).rules[0].payload).toBe("earlier.example");
  expect((await read(page, lab, statePath)).profile).toBe(first.id);
});

test("rule suggestions and validation use effective providers and subrules; document saves reject conflicts", async ({
  page,
  lab,
}, info) => {
  const profile = await create(
    page,
    lab,
    "hints",
    JSON.stringify({
      "rule-providers": {
        Office: { type: "inline", behavior: "domain", payload: ["office.example"] },
      },
      "sub-rules": { Local: ["MATCH,DIRECT"] },
      "proxy-groups": [
        {
          name: "Policy",
          type: "fallback",
          proxies: ["DIRECT"],
          url: "http://127.0.0.1/",
          interval: 86400,
        },
      ],
      rules: ["MATCH,DIRECT"],
    }),
  );
  await openPage(page, lab, "/profile");
  await button(page, "hints").click();
  await expect.poll(async () => (await read(page, lab, statePath)).profile).toBe(profile.id);
  await menu(page, "hints", "编辑规则", info.project.name === "mobile");
  const dialog = page.getByRole("dialog"),
    kind = dialog.getByRole("combobox", { name: "规则类型" });
  await pick(kind, "匹配请求目标端口范围 (DST-PORT)");
  const value = dialog.getByRole("textbox", { name: "规则内容" });
  await expect(value).toHaveAttribute("placeholder", "80");
  await value.fill("65536");
  await button(page, "添加前置规则").click();
  await expect(dialog.getByRole("alert")).toContainText("无效规则");
  await expect(dialog.getByRole("switch")).toHaveCount(0);
  await pick(kind, "引用规则集合 (RULE-SET)");
  await pick(dialog.getByRole("combobox", { name: "规则内容" }), "Office");
  await pick(dialog.getByRole("combobox", { name: "代理策略" }), "Policy");
  await button(page, "添加前置规则").click();
  await pick(kind, "匹配至子规则 (SUB-RULE)");
  await dialog.getByRole("textbox", { name: "规则内容" }).fill("(NETWORK,tcp)");
  await expect(dialog.getByRole("combobox", { name: "目标子规则" })).toHaveText("Local");
  await button(page, "添加前置规则").click();
  await button(page, "保存").click();
  await expect(dialog).toHaveCount(0);
  expect((await lab.engine("/rules")).rules).toHaveLength(1);
  await lab.publish({ profile: profile.id, group: "", hops: [] });
  const rules = (await lab.engine("/rules")).rules;
  expect(rules[0].proxy).toBe("Local");
  expect(rules[1].proxy).toBe("Policy");
  const path = `${instance}/documents/profile/${profile.id}`,
    base = await read(page, lab, path),
    save = (body) =>
      page.request.put(lab.origin + path, { headers: lab.sourceHeaders, data: body });
  expect((await save({ ...base, text: `${base.text}\n# browser edit` })).status()).toBe(200);
  expect((await save({ ...base, text: `${base.text}\n# stale` })).status()).toBe(409);
  expect((await read(page, lab, path)).text).toContain("# browser edit");
  await evidence(info, "rule-hints-documents", {
    portRangeValidated: true,
    realRuleSetAndSubRuleApplied: true,
    automaticGroupSuggested: true,
    staleSaveRejected: true,
  });
});

async function replaceText(page, text) {
  await pressEditorShortcut(page.getByRole("dialog").getByRole("textbox"), "a");
  await page.keyboard.insertText(text);
}

async function saveDocument(page, address, status) {
  const [response] = await Promise.all([
    page.waitForResponse((reply) => reply.url() === address && reply.request().method() === "PUT"),
    button(page, "保存").click(),
  ]);
  expect(response.status()).toBe(status);
}

test("open and edit stay in this tab for subscription, Merge and Script", async ({
  page,
  lab,
}, info) => {
  const mobile = info.project.name === "mobile",
    profile = await create(page, lab, "Browser");
  await openPage(page, lab, "/profile");
  await button(page, "Browser").click();
  await expect.poll(async () => (await read(page, lab, statePath)).profile).toBe(profile.id);

  const sideEffects = [],
    modal = page.getByRole("dialog"),
    lines = modal.locator(".view-lines");
  for (const event of ["download", "popup", "filechooser"])
    page.on(event, () => sideEffects.push(event));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) sideEffects.push("navigation");
  });
  const protocol = await page.context().newCDPSession(page);
  await protocol.send("Page.enable");
  protocol.on("Page.frameRequestedNavigation", ({ url }) => {
    if (new URL(url).origin !== lab.origin) sideEffects.push("external navigation request");
  });
  const documents = [
    {
      name: "Browser",
      path: `profile/${profile.id}`,
      title: "编辑文件",
      domain: "profile.example",
    },
    { name: "全局扩展覆写配置", touchName: "Merge", path: "global/merge", domain: "merge.example" },
  ];
  for (const { name, touchName, path, title = name, domain } of documents) {
    const endpoint = `${instance}/documents/${path}`,
      text = `rules: ['DOMAIN,${domain},DIRECT','MATCH,DIRECT']`;
    await menu(page, name, "编辑文件", mobile, touchName);
    await expect(modal).toHaveAccessibleName(title);
    await expect(modal.locator(".monaco-editor")).toBeVisible();
    await expect(button(modal, "保存")).toBeDisabled();
    await replaceText(page, text);
    await saveDocument(page, lab.origin + endpoint, 200);
    await expect(modal).toHaveCount(0);
    expect((await read(page, lab, endpoint)).text).toBe(text);
    expect((await lab.engine("/rules")).rules[0].payload).not.toBe(domain);
    await lab.publish({ profile: profile.id, group: "", hops: [] });
    expect((await lab.engine("/rules")).rules[0].payload).toBe(domain);
    await menu(page, name, "编辑文件", mobile, touchName);
    await expect(lines).toContainText(domain);
    await replaceText(page, "# discarded");
    await button(modal, "取消").click();
    expect((await read(page, lab, endpoint)).text).toBe(text);
  }
  const scriptPath = `${instance}/documents/global/script`,
    script = await read(page, lab, scriptPath);
  await menu(page, "全局扩展脚本", "编辑文件", mobile, "Script");
  await expect(modal).toHaveAccessibleName("全局扩展脚本");
  await expect(modal.getByRole("note")).toContainText("对面板发布的所有订阅生效");
  await expect(button(modal, "重置为默认值")).toBeVisible();
  await expect(lines).toContainText("main");
  await button(modal, "取消").click();
  expect(await read(page, lab, scriptPath)).toEqual(script);
  expect(page.url()).toBe(`${lab.origin}/profile`);
  expect(page.context().pages()).toHaveLength(1);
  expect(sideEffects).toEqual([]);
  await evidence(info, "browser-files", {
    ordinaryAndGlobalOpenInPage: true,
    fileTypes: ["profile", "Merge", "Script"],
    sameTab: true,
    downloads: 0,
    externalNavigation: 0,
    fileChoosers: 0,
    bothMenuEntries: true,
    cancelledDraftNotSaved: true,
    profileAndMergeReadBackFromCore: true,
  });
});

test("rejected or stale browser saves keep the draft and the last working rules", async ({
  page,
  lab,
  context,
}, info) => {
  const mobile = info.project.name === "mobile",
    profile = await create(page, lab, "Shared");
  const endpoint = `${instance}/documents/profile/${profile.id}`,
    address = lab.origin + endpoint;
  await openPage(page, lab, "/profile");
  await button(page, "Shared").click();
  await expect.poll(async () => (await read(page, lab, statePath)).profile).toBe(profile.id);
  const original = await read(page, lab, endpoint),
    modal = page.getByRole("dialog");
  const runningRules = (await lab.engine("/rules")).rules;
  await menu(page, "Shared", "编辑文件", mobile);
  await replaceText(
    page,
    "proxies: [{name: Duplicate, type: direct}, {name: Duplicate, type: direct}]\nrules: ['MATCH,DIRECT']",
  );
  await saveDocument(page, address, 422);
  await expect(modal.getByRole("alert")).toBeVisible();
  await expect(modal.locator(".view-lines")).toContainText("Duplicate");
  expect(await read(page, lab, endpoint)).toEqual(original);
  expect((await lab.engine("/rules")).rules).toEqual(runningRules);

  const other = await context.newPage();
  await openPage(other, lab, "/profile");
  await menu(other, "Shared", "编辑文件", mobile);
  const accepted = "rules: ['DOMAIN,published.example,DIRECT','MATCH,DIRECT']";
  await replaceText(other, accepted);
  await saveDocument(other, address, 200);
  await expect(other.getByRole("dialog")).toHaveCount(0);
  const unsaved = "rules: ['DOMAIN,unsaved.example,DIRECT','MATCH,DIRECT']";
  await replaceText(page, unsaved);
  await saveDocument(page, address, 409);
  await expect(modal.getByRole("alert")).toContainText("文件已在别处更改");
  await expect(modal.locator(".view-lines")).toContainText("unsaved.example");
  await button(modal, "取消").click();
  await lab.restartApi();
  expect((await read(page, lab, endpoint)).text).toBe(accepted);
  expect((await lab.engine("/rules")).rules[0].payload).not.toBe("published.example");
  await lab.publish({ profile: profile.id, group: "", hops: [] });
  expect((await lab.engine("/rules")).rules[0].payload).toBe("published.example");
  await menu(page, "Shared", "编辑文件", mobile);
  await expect(modal.locator(".view-lines")).toContainText("published.example");
  await evidence(info, "browser-file-conflicts", {
    invalidStatus: 422,
    staleStatus: 409,
    draftVisibleAfterBothErrors: true,
    independentTabs: 2,
    persistedAcrossApiRestart: true,
    lastGoodRulesInCore: true,
  });
});
