import { answer } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";
import { openReplay } from "./replay-core.mjs";

test("an offline backend can save its name and proxy mapping without reporting a successful probe", async ({
  page,
  request,
  lab,
}, info) => {
  const registry = `${lab.origin}/api/backends`;
  const secret = "offline-controller-test";
  const controller = await openReplay(secret);
  const binding = { name: "离线控制器", kind: "mihomo", url: controller.url, secret };
  try {
    expect((await request.post(`${registry}/probe`, { data: binding })).status()).toBe(200);
    expect((await request.post(registry, { data: binding })).status()).toBe(204);
  } finally {
    await controller.stop();
  }

  const backends = await (await request.get(registry)).json();
  const { id, sourceVersion } = backends.find((backend) => backend.name === binding.name);
  const probeURL = `${registry}/probe?id=${id}`;
  const probes = [];
  page.on("request", (sent) => {
    if (new URL(sent.url()).pathname === "/api/backends/probe") probes.push(sent.url());
  });
  await openPage(page, lab, "/settings?tab=backends");
  await page
    .getByRole("listitem")
    .filter({ hasText: binding.name })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  const editor = page.getByRole("dialog", { name: "编辑控制器" });
  const [failed] = await Promise.all([
    page.waitForResponse(probeURL),
    editor.getByRole("button", { name: "测试连接", exact: true }).click(),
  ]);
  expect(failed.status()).toBe(502);
  await expect(editor.getByText(/无法读取控制器版本/)).toBeVisible();

  const name = "已改名的离线控制器";
  const mixedProxyAddress = "127.0.0.1:17890";
  await editor.getByLabel("名称", { exact: true }).fill(name);
  await editor.getByText("更多选项", { exact: true }).click();
  await editor.getByRole("textbox", { name: "混合代理地址", exact: true }).fill(mixedProxyAddress);
  await editor.getByRole("button", { name: "保存后端", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole("status").getByText("后端设置已保存", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(page.getByText(/控制器已验证并保存|连接成功[：:]/)).toHaveCount(0);
  const stored = await request.get(`${registry}/${id}`, {
    headers: { "X-Hoprism-Source": sourceVersion },
  });
  expect(stored.status()).toBe(200);
  expect(await stored.json()).toMatchObject({ name, url: binding.url, mixedProxyAddress });
  expect(probes).toEqual([probeURL]);
  await evidence(info, "offline-backend-save", {
    failedProbe: failed.status(),
    browserProbes: probes.length,
    savedName: name,
    savedMapping: mixedProxyAddress,
  });
});

test("a changed controller survives an old form, probe and delete confirmation", async ({
  page,
  request,
  lab,
}, info) => {
  const first = await lab.newReplayBackend();
  const second = await lab.newReplayBackend();
  const name = "备用测试控制器";
  const input = (source) => ({
    kind: "mihomo",
    name,
    url: source.core.url,
    secret: source.credential,
  });
  const list = `${lab.origin}/api/backends`;
  expect((await request.post(list, { data: input(first) })).ok()).toBe(true);
  const read = async () =>
    (await (await request.get(list)).json()).find((row) => row.name === name);
  const { id, sourceVersion } = await read();
  const endpoint = `${list}/${id}`;
  const replace = async (source) => {
    expect((await request.put(endpoint, { data: input(source) })).ok()).toBe(true);
    return (await read()).sourceVersion;
  };
  const row = page.getByRole("listitem").filter({ hasText: name });
  const editor = page.getByRole("dialog", { name: "编辑控制器" });
  const visit = () => openPage(page, lab, "/settings?tab=backends");
  const probePath = /\/api\/backends\/probe\?/;
  const denied = async (response, previous) => {
    expect(response.request().headers()["x-hoprism-source"]).toBe(previous);
    expect(response.status()).toBe(409);
    expect((await response.json()).controller.reason).toBe("source_changed");
  };

  await visit();
  await row.getByRole("button", { name: "编辑" }).click();
  await editor.getByLabel("名称", { exact: true }).fill("旧页面编辑");
  await editor.getByLabel("控制密钥").fill(first.credential);
  const checked = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  await page.route(probePath, async (route) => {
    const result = await route.fetch();
    checked.resolve(result.status());
    await proceed.promise;
    await route.fulfill({ response: result });
  });
  const save = page.waitForResponse(
    (reply) => reply.url() === endpoint && reply.request().method() === "PUT",
  );
  await editor.getByRole("button", { name: "保存后端" }).click();
  let afterEdit;
  try {
    expect(await checked.promise).toBe(200);
    afterEdit = await replace(second);
  } finally {
    proceed.resolve();
  }
  await denied(await save, sourceVersion);
  expect(afterEdit).not.toBe(sourceVersion);
  await page.unroute(probePath);

  await visit();
  await row.getByRole("button", { name: "编辑" }).click();
  await expect(editor.getByLabel("控制器地址")).toHaveValue(second.core.url);
  const afterProbe = await replace(first);
  const visits = second.core.requests.get("GET /version") ?? 0;
  const probe = page.waitForResponse((reply) => probePath.test(reply.url()));
  await editor.getByRole("button", { name: "测试连接" }).click();
  await denied(await probe, afterEdit);
  expect(second.core.requests.get("GET /version") ?? 0).toBe(visits);

  await visit();
  await row.getByRole("button", { name: "删除" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  const latest = await replace(second);
  const removal = page.waitForResponse(
    (reply) => reply.url() === endpoint && reply.request().method() === "DELETE",
  );
  await answer(page, true);
  await denied(await removal, afterProbe);
  expect((await read()).sourceVersion).toBe(latest);
  expect((await (await request.get(endpoint)).json()).url).toBe(second.core.url);
  await evidence(info, "source-admin", {
    editAfterSuccessfulProbe: 409,
    staleProbe: 409,
    staleDelete: 409,
    staleProbeReachedController: false,
    replacementRetained: true,
  });
});
