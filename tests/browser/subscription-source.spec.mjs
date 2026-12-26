import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true, fakeIPFixture: true, productionWeb: false });
test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for the isolated real-core subscription flow");

const fixture = "https://example.com/subscription";
const parsed = (response) => response.json();
const isImport = (request, via) =>
  request.method() === "POST" &&
  new URL(request.url()).pathname === "/api/backends/primary/profiles" &&
  (!via || new URL(request.url()).searchParams.get("via") === via);

test("Fake-IP import: scoped allow, verified TLS, real activation, revoke and no unauthorized retry", async ({
  page,
  lab,
}, info) => {
  const attempts = [];
  page.on("request", (request) => {
    if (isImport(request)) attempts.push(new URL(request.url()).searchParams.get("via"));
  });
  await openPage(page, lab, "/profile");
  const draft = page.getByRole("textbox", { name: "订阅文件链接" }),
    alert = page.getByRole("alert"),
    allow = alert.getByRole("button", { name: "仅允许 example.com 并重试" });
  await draft.fill(fixture);
  await draft.press("Enter");
  await expect(allow).toBeInViewport({ ratio: 1 });
  await expect(draft).toHaveValue(fixture);
  expect(await lab.sourceRequests()).toBe(0);
  expect(attempts).toEqual(["configured"]);
  if (process.env.HOPRISM_EVIDENCE_DIR) {
    await mkdir(process.env.HOPRISM_EVIDENCE_DIR, { recursive: true });
    await page.screenshot({
      path: join(process.env.HOPRISM_EVIDENCE_DIR, `${info.project.name}-subscription-notice.png`),
    });
  }
  await allow.click();
  await expect(draft).toHaveValue("");
  await expect(page.getByRole("button", { name: "Fixture.yaml", exact: true })).toBeVisible();
  const read = (path) =>
    page.request.get(`${lab.origin}/api${path}`, { headers: lab.sourceHeaders }).then(parsed);
  expect((await read("/backends/primary/state")).profile).toBe("");
  expect((await lab.engine("/proxies")).proxies["TLS Fixture"]).toBeUndefined();
  await page.getByRole("button", { name: "Fixture.yaml", exact: true }).click();
  await expect
    .poll(async () => (await lab.engine("/proxies")).proxies["TLS Fixture"]?.name)
    .toBe("TLS Fixture");
  await expect.poll(async () => (await read("/backends/primary/state")).profile).toBeTruthy();
  const active = await read("/backends/primary/state");
  expect(await lab.sourceRequests()).toBe(1);
  expect((await read("/workspace")).fakeIPHosts).toEqual(["example.com"]);
  expect((await read("/workspace")).trustedSourceHosts).not.toContain("example.com");
  const refused = fixture.replace("/subscription", "/refused?token=PRIVATE-FIXTURE");
  await draft.fill(refused);
  await expect(page.getByRole("button", { name: "导入", exact: true })).toBeEnabled();
  await draft.press("Enter");
  await expect(alert).toContainText("HTTP 403");
  await expect(alert).not.toContainText("PRIVATE-FIXTURE");
  await expect(allow).toHaveCount(0);
  expect(await lab.sourceRequests()).toBe(2);
  expect(attempts).toEqual(["configured", "configured", "configured"]);
  await openPage(page, lab, "/settings?tab=backends");
  await page.getByText("Fake-IP 订阅域名", { exact: false }).first().click();
  await page.getByRole("button", { name: "撤销 example.com" }).click();
  await expect.poll(async () => (await read("/workspace")).fakeIPHosts).toEqual([]);
  await openPage(page, lab, "/profile");
  await page.getByRole("button", { name: "刷新 Fixture.yaml" }).click();
  await expect(allow).toBeVisible();
  expect(await lab.sourceRequests()).toBe(2);
  expect(await read("/backends/primary/state")).toEqual(active);
  expect((await lab.engine("/proxies")).proxies["TLS Fixture"].name).toBe("TLS Fixture");
  await expect(page.getByRole("button", { name: "Fixture.yaml", exact: true })).toHaveCount(1);
  await evidence(info, "subscription-recovery", {
    boundary:
      "test-only DNS and pinned TCP routing to loopback; real TLS, Go handlers, SQLite, browser and Mihomo",
    requestsAtOrigin: { beforeConsent: 0, afterConsent: 1, after403: 2, afterRevocation: 2 },
    activeProfilePreserved: true,
    authorizationRetries: 0,
  });
});

test("import form retains fields, policy notices are not stale, scroll leaves the import controls in place", async ({
  page,
  lab,
}, info) => {
  const create = (body) =>
    page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
      data: {
        name: "",
        url: "",
        content: "rules: ['MATCH,DIRECT']",
        override: "",
        interval: 0,
        ...body,
      },
    });
  for (let index = 1; index <= 37; index++)
    expect((await create({ name: `本地配置 ${index}` })).status()).toBe(201);
  await openPage(page, lab, "/profile");
  const row = page.locator(".profile-import-row"),
    library = page.locator(".profile-library");
  await expect(page.getByRole("button", { name: "本地配置 1", exact: true })).toBeAttached();
  const before = await row.boundingBox();
  const scrolled = await library.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  expect((await row.boundingBox()).y).toBe(before.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const draft = page.getByRole("textbox", { name: "订阅文件链接" });
  await draft.fill(fixture);
  await draft.press("Enter");
  await expect(page.getByRole("button", { name: "仅允许 example.com 并重试" })).toBeVisible();
  await draft.fill("https://other.invalid");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("订阅链接").fill(fixture);
  await dialog.getByLabel("名称", { exact: true }).fill("保留的草稿");
  await dialog.getByLabel("描述", { exact: true }).fill("保留描述");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Fake-IP");
  await expect(dialog.getByLabel("订阅链接")).toHaveValue(fixture);
  await dialog.getByRole("button", { name: "仅允许 example.com 并重试" }).click();
  await expect(dialog).toHaveCount(0);
  const profiles = await page.request
    .get(`${lab.origin}/api/backends/primary/profiles`, { headers: lab.sourceHeaders })
    .then(parsed);
  expect(profiles.find((item) => item.name === "保留的草稿")?.desc).toBe("保留描述");
  expect(await lab.sourceRequests()).toBe(1);
  await evidence(info, "subscription-form", {
    stalePermissionRemoved: true,
    draftNameAndDescriptionSaved: true,
    libraryScrolledPx: scrolled,
    fixedImportControls: true,
    horizontalOverflow: false,
  });
});

test("explicit proxy import skips direct requests and keeps the proxy for this profile's updates", async ({
  page,
  lab,
  isMobile,
}) => {
  const denied = lab.publishSource("Forbidden", 403);
  const feed = lab.publishSource("rules: ['MATCH,DIRECT']");
  const attempts = [];
  page.on("request", (request) => {
    if (isImport(request)) attempts.push(new URL(request.url()).searchParams.get("via"));
  });
  await openPage(page, lab, "/profile");
  const url = page.getByRole("textbox", { name: "订阅文件链接" });
  const proxy = page.getByRole("checkbox", { name: "走代理" });
  await expect(proxy).not.toBeChecked();
  if (!isMobile) {
    await page.getByRole("button", { name: "粘贴", exact: true }).press("Tab");
    await expect(proxy).toBeFocused();
    await expect(page.getByRole("tooltip")).toContainText("使用当前代理");
  }
  await proxy.press("Space");
  await expect(proxy).toBeChecked();
  await url.fill(denied.url);
  await url.press("Enter");
  await expect(page.getByRole("alert")).toContainText("HTTP 403");
  await expect(url).toHaveValue(denied.url);
  await expect(proxy).toBeChecked();
  expect(attempts).toEqual(["core"]);
  expect(denied.requests).toBe(1);
  await proxy.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(url).toHaveValue(denied.url);
  await page.getByText("走代理", { exact: true }).click();
  await expect(proxy).toBeChecked();

  await url.fill(feed.url);
  const created = page.waitForResponse((response) => isImport(response.request()));
  await page.getByRole("button", { name: "导入", exact: true }).click();
  const profile = await (await created).json();
  await expect(url).toHaveValue("");
  await expect(proxy).not.toBeChecked();
  expect(attempts).toEqual(["core", "core"]);
  expect(feed.requests).toBe(1);
  const saved = await page.request.get(
    `${lab.origin}/api/backends/primary/profiles/${profile.id}`,
    {
      headers: lab.sourceHeaders,
    },
  );
  expect((await saved.json()).option).toMatchObject({ self_proxy: true, allow_auto_update: true });
  await page.getByRole("button", { name: `刷新 ${profile.name}`, exact: true }).click();
  await expect.poll(() => feed.requests).toBe(2);
});

test("only connection failures retry with the core; batch refresh continues after a refused subscription", async ({
  page,
  lab,
}, info) => {
  const feed = lab.publishSource(
    "proxies: [{type: direct, name: Fallback}]\nrules: ['MATCH,DIRECT']",
  );
  await openPage(page, lab, "/profile");
  const requests = [];
  page.on("request", (request) => {
    if (isImport(request)) requests.push(new URL(request.url()).searchParams.get("via"));
  });
  const draft = page.getByRole("textbox", { name: "订阅文件链接" });
  const importButton = page.getByRole("button", { name: "导入", exact: true });
  await draft.fill(feed.url);
  await draft.press("Enter");
  await expect(
    page.getByRole("status").filter({ hasText: "使用内核代理导入订阅成功" }),
  ).toBeVisible();
  expect(requests).toEqual(["configured", "core"]);
  expect(feed.requests).toBe(1);
  const api = `${lab.origin}/api`,
    get = (path) => page.request.get(api + path, { headers: lab.sourceHeaders }).then(parsed);
  expect((await get("/backends/primary/state")).profile).toBe("");
  const [draftProfile] = await get("/backends/primary/profiles");
  const denied = lab.publishSource("PRIVATE-FIXTURE", 403);
  const inventory = `${api}/backends/primary/profiles`;
  const activationReadback = Promise.withResolvers();
  let readbackPending = false;
  const holdReadback = async (route) => {
    if (readbackPending || route.request().method() !== "GET") return route.fallback();
    readbackPending = true;
    await activationReadback.promise;
    await route.continue();
  };
  await page.route(inventory, holdReadback);
  try {
    await page.getByRole("button", { name: draftProfile.name, exact: true }).click();
    await expect.poll(() => readbackPending).toBe(true);
    await expect
      .poll(async () => (await get("/backends/primary/state")).profile)
      .toBe(draftProfile.id);
    const saved = await get(`/backends/primary/profiles/${draftProfile.id}`);
    expect(saved.option?.self_proxy).not.toBe(true);
    await expect
      .poll(async () => (await lab.engine("/proxies")).proxies.Fallback?.name)
      .toBe("Fallback");
    await draft.fill(denied.url);
    await expect(importButton).toBeDisabled();
    await draft.press("Enter");
    await expect(draft).toHaveValue(denied.url);
    expect(requests).toEqual(["configured", "core"]);
    expect(denied.requests).toBe(0);
  } finally {
    activationReadback.resolve();
  }
  await expect(importButton).toBeEnabled();
  await page.unroute(inventory, holdReadback);
  expect(requests).toEqual(["configured", "core"]);
  const configuredAttempt = page.waitForResponse((response) =>
    isImport(response.request(), "configured"),
  );
  const coreAttempt = page.waitForResponse((response) => isImport(response.request(), "core"));
  await draft.press("Enter");
  const [configuredResponse, coreResponse] = await Promise.all([configuredAttempt, coreAttempt]);
  expect(configuredResponse.status()).toBe(422);
  expect(coreResponse.status()).toBe(422);
  const [configuredFailure, coreFailure] = await Promise.all([
    parsed(configuredResponse),
    parsed(coreResponse),
  ]);
  expect(configuredFailure.source.reason).toBe("connect");
  expect(coreFailure.source).toMatchObject({ reason: "http_status", status: 403 });
  expect(requests).toEqual(["configured", "core", "configured", "core"]);
  await expect(page.getByRole("alert")).toContainText("直连：");
  await expect(page.getByRole("alert")).toContainText("HTTP 403");
  expect(denied.requests).toBe(1);
  await page.getByRole("button", { name: "关闭提示" }).click();
  expect((await page.request.put(`${api}/workspace/fake-ip-hosts/example.com`)).status()).toBe(204);
  for (const [name, path] of [
    ["继续更新", "/subscription"],
    ["无权访问", "/refused"],
  ]) {
    expect(
      (
        await page.request.post(`${api}/backends/primary/profiles`, {
          headers: lab.sourceHeaders,
          data: {
            name,
            url: `https://example.com${path}`,
            interval: 0,
            content: "rules: ['MATCH,DIRECT']",
            override: "",
          },
        })
      ).status(),
    ).toBe(201);
  }
  await page.reload();
  await page.getByRole("button", { name: "更新所有订阅" }).click();
  await expect(page.getByRole("alert")).toContainText("已更新 1/3");
  await expect(page.getByRole("alert")).toContainText("无权访问");
  expect(await lab.sourceRequests()).toBe(2);
  const profiles = await get("/backends/primary/profiles");
  expect(profiles.find((profile) => profile.name === "继续更新").nodes).toContain("TLS Fixture");
  expect((await get("/backends/primary/state")).profile).toBe(draftProfile.id);
  await lab.reloadEngine({ port: 0, "mixed-port": 0 });
  await draft.fill(feed.url);
  await expect(importButton).toBeEnabled();
  await draft.press("Enter");
  await expect(page.getByRole("alert")).toContainText(
    "使用内核代理时，请检查当前实例的 HTTP 或混合端口。",
  );
  expect(requests.slice(-2)).toEqual(["configured", "core"]);
  expect(feed.requests).toBe(1);
  await evidence(info, "subscription-fallback", {
    attempts: ["configured", "core"],
    realCoreForwarded: true,
    updatePreferenceUnchanged: true,
    activationReadback: {
      backendAndKernelAlreadyApplied: true,
      busyImportRequests: 0,
      draftRetained: true,
      replayedOnRelease: false,
    },
    refusedImport: {
      configured: configuredFailure.source.reason,
      core: coreFailure.source.reason,
      upstreamStatus: coreFailure.source.status,
      upstreamRequests: denied.requests,
    },
    firstCausePreserved: true,
    closedPortIdentifiesCurrentInstance: true,
    batch: { attempted: 3, updated: 1, failed: 2 },
  });
});
