import { expect, openPage, test } from "./fixture.mjs";

const path = "**/api/backends/primary/core";
const member = { name: "Replay A", type: "Shadowsocks", "provider-name": "sample_feed" };
const file = {
  name: "sample_feed",
  vehicleType: "File",
  updatedAt: "2026-06-29T11:57:08Z",
  proxies: [member, ...Array.from({ length: 89 }, (_, i) => ({ ...member, name: `Node ${i}` }))],
};
const sources = {
  sample_feed: file,
  default: { vehicleType: "Compatible" },
  hidden: { vehicleType: "Compatible" },
};

test("viewing nodes opens a single ready dialog and filtering keeps the search field in place", async ({
  page,
  lab,
  isMobile,
}) => {
  await page.route(path, (route) =>
    route.request().postDataJSON().op === "providers"
      ? route.fulfill({ json: { providers: sources } })
      : route.fallback(),
  );
  await openPage(page, lab, "/profile");
  const open = page.getByRole("button", { name: "查看 sample_feed 的节点" });
  await expect(open).toBeVisible();
  const first = page.evaluate(
    () =>
      new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          const dialog = document.querySelector('[role="dialog"]');
          if (!dialog) return;
          observer.disconnect();
          resolve(dialog.querySelector("[data-provider]")?.getAttribute("data-provider") ?? null);
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }),
  );
  await open.click();
  expect(await first).toBe("sample_feed");
  const dialog = page.getByRole("dialog", { name: "代理集合" });
  const search = dialog.getByPlaceholder("节点搜索");
  if (isMobile) await expect(dialog).toBeFocused();
  else await expect(search).toBeFocused();
  const geometry = () =>
    Promise.all([dialog.boundingBox(), dialog.locator(".panel-filter").boundingBox()]);
  const initial = await geometry();
  const list = dialog.locator('[data-slot="scroll-area-viewport"]');
  await list.evaluate((area) => {
    area.scrollTop = area.scrollHeight;
  });
  expect(await list.evaluate((area) => area.scrollTop)).toBeGreaterThan(0);
  expect(await geometry()).toEqual(initial);
  await search.fill("no such node");
  await expect(dialog.getByText("没有匹配的代理集合")).toBeVisible();
  expect(await geometry()).toEqual(initial);
  await search.fill("Replay A");
  await expect(dialog.getByRole("button", { name: /Replay A/ })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
});

test("controller counters take priority over node annotations on all provider surfaces", async ({
  page,
  lab,
}) => {
  const provider = {
    ...file,
    proxies: [
      member,
      { name: "sample_Traffic: 1.25 GB | 200 GB" },
      { name: "sample_Expire: 2030-10-10" },
    ],
  };
  await page.route(path, (route) =>
    route.request().postDataJSON().op === "providers"
      ? route.fulfill({ json: { providers: { sample_feed: provider } } })
      : route.fallback(),
  );
  await openPage(page, lab, "/");
  const gauge = page.locator(".quota-gauge");
  const card = page.locator('[data-runtime-source="sample_feed"]');
  for (const item of [gauge, card]) {
    await expect(item).toContainText("节点标注");
    await expect(item).toContainText("1.25 GB | 200 GB");
    await expect(item).toContainText("2030-10-10");
  }
  await expect(gauge.locator("[data-quota-arc]")).toHaveCount(0);
  await expect(gauge).not.toContainText("已使用");
  await card.getByRole("button", { name: /查看.*节点/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("节点标注", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "重新读取文件", exact: true })).toBeVisible();
  await dialog.getByPlaceholder("节点搜索").fill("Replay A");
  await expect(dialog.getByText("1.25 GB | 200 GB", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await openPage(page, lab, "/profile");
  await expect(card).toContainText("2030-10-10");
  provider.subscriptionInfo = { Upload: 0, Download: 0, Total: 0, Expire: 0 };
  await openPage(page, lab, "/");
  await expect(gauge).toContainText("1.25 GB | 200 GB");
  await expect(card).toContainText("2030-10-10");
  provider.subscriptionInfo = { Expire: 1893456000 };
  await page.reload();
  await expect(gauge).toContainText("1.25 GB | 200 GB");
  await expect(gauge.locator("[data-quota-arc]")).toHaveCount(0);
  await expect(card).toContainText("2030-01-01");
  await expect(card).not.toContainText("2030-10-10");
  provider.subscriptionInfo = { Upload: 0, Download: 50, Total: 200 };
  await page.reload();
  await expect(gauge).toContainText("25%");
  await expect(gauge).not.toContainText("节点标注");
  await expect(card).toContainText("2030-10-10");
  await expect(card).not.toContainText("1.25 GB | 200 GB");
  provider.subscriptionInfo.Expire = 1893456000;
  await page.reload();
  await expect(card).toContainText("2030-01-01");
  await expect(card).not.toContainText("2030-10-10");
  await expect(card).not.toContainText("节点标注");
});

test("runtime file source is discoverable without importing, editable operations or extra polls", async ({
  page,
  lab,
}, info) => {
  const writes = [];
  let reads = 0;
  await page.route("**/api/backends/primary/profiles**", (route) => {
    if (route.request().method() !== "GET") writes.push("profiles");
    return route.fallback();
  });
  await page.route(path, (route) => {
    const { op, name } = route.request().postDataJSON();
    if (op === "providers") {
      reads++;
      return route.fulfill({ json: { providers: sources } });
    }
    if (op === "refreshProvider") {
      writes.push(name);
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });
  const card = page.locator('[data-runtime-source="sample_feed"]');
  await openPage(page, lab, "/");
  await expect(card).toContainText("当前节点来源");
  await expect(card).toContainText("90 个节点");
  await expect(page.getByText("尚未导入订阅")).toHaveCount(0);
  await expect(page.locator(".quota-gauge")).toContainText("暂无额度信息");
  expect(reads).toBe(1);
  await page.screenshot({ path: info.outputPath("home.png"), scale: "css" });
  await page.getByRole("link", { name: "订阅管理", exact: true }).click();
  await expect(page.locator(".profile-library").locator(card)).toBeVisible();
  const box = await card.locator("..").boundingBox();
  const below = await page.locator(".enhancement-card").first().boundingBox();
  expect(box.x).toEqual(below.x);
  expect(box.width).toEqual(below.width);
  await expect(page.locator(".panel-empty")).toHaveCount(0);
  await expect(page.locator("[data-runtime-source]")).toHaveCount(1);
  await expect(card).toContainText("本地文件");
  expect(writes).toEqual([]);
  await page.screenshot({ path: info.outputPath("library.png"), scale: "css" });
  await card.getByRole("button", { name: /查看.*节点/ }).click();
  const modal = page.getByRole("dialog");
  await expect(modal.getByRole("button", { name: /Replay A/ })).toBeVisible();
  await expect(modal.getByRole("button", { name: "更新全部" })).toHaveCount(0);
  await modal.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(modal).toHaveCount(0);
  await card.getByRole("button", { name: "重新读取文件", exact: true }).click();
  await expect.poll(() => writes).toEqual(["sample_feed"]);
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect(page.getByText("已重新读取本地文件")).toBeVisible();
});

test("runtime discovery handles failures, recovery, mixed providers, drafts and confirmed publications", async ({
  page,
  lab,
}) => {
  let fail = true;
  const http = {
    name: "Remote",
    vehicleType: "HTTP",
    proxies: [member],
    subscriptionInfo: { Upload: 100, Download: 200, Total: 600 },
  };
  const inline = { name: "Inline", vehicleType: "Inline", proxies: [] };
  await page.route(path, (route) => {
    const { op } = route.request().postDataJSON();
    if (op === "providers")
      return fail
        ? route.fulfill({ status: 503, json: { message: "Unavailable" } })
        : route.fulfill({ json: { providers: { ...sources, Remote: http, Inline: inline } } });
    if (op === "proxies")
      return route.fulfill({
        json: {
          proxies: {
            [member.name]: member,
            LAB: { name: "LAB", type: "Selector", all: [member.name], now: member.name },
          },
        },
      });
    return route.fallback();
  });
  let published = false;
  await page.route("**/api/backends/primary/state", (route) =>
    route.fulfill({
      json: {
        syncStatus: published ? "in-sync" : "never-applied",
        profile: published ? "saved" : "",
      },
    }),
  );
  await page.route("**/api/backends/primary/profiles", (route) =>
    route.fulfill({
      json: [{ id: "saved", name: "Saved draft", groups: [], updated: "2026-01-01T00:00:00Z" }],
    }),
  );
  await openPage(page, lab, "/profile");
  await expect(page.getByText("Saved draft")).toBeVisible();
  await expect(page.getByRole("alert")).toBeVisible();
  fail = false;
  await page.getByRole("button", { name: "重新读取代理集合" }).click();
  await expect(page.locator("[data-runtime-source]")).toHaveCount(3);
  await expect(page.locator('[data-runtime-source="sample_feed"]')).toContainText("当前节点来源");
  await expect(page.locator('[data-runtime-source="Remote"]')).toContainText("300 B / 600 B");
  await expect(page.locator('[data-runtime-source="Inline"] button')).toHaveCount(1);
  published = true;
  await page.reload();
  await expect(page.getByText("Saved draft")).toBeVisible();
  await expect(page.locator("[data-runtime-source]")).toHaveCount(0);
});

test("standalone nodes, direct mode and ambiguous memberships never present a fabricated source", async ({
  page,
  lab,
}) => {
  let providers = {};
  let mode = "rule";
  await page.route(path, (route) => {
    const { op } = route.request().postDataJSON();
    if (op === "providers") return route.fulfill({ json: { providers } });
    if (op === "config") return route.fulfill({ json: { mode } });
    return route.fallback();
  });
  await openPage(page, lab, "/profile");
  await expect(page.getByText("配置内节点")).toBeVisible();
  await page.getByRole("button", { name: /查看.*节点/ }).click();
  await expect(page.getByRole("dialog").getByRole("listitem")).toHaveCount(2);
  await page.keyboard.press("Escape");
  mode = "direct";
  providers = { ...sources };
  await openPage(page, lab, "/");
  await expect(page.locator("[data-runtime-source]")).toContainText("sample_feed");
  await expect(page.getByText("当前节点来源", { exact: true })).toHaveCount(0);
  await expect(page.locator(".quota-gauge")).toContainText("直连模式下不显示节点额度");
  mode = "rule";
  providers = { ...sources, second: { ...file, name: "second" } };
  await page.reload();
  await expect(page.getByText("2 个代理集合")).toBeVisible();
  await expect(page.getByText("当前节点来源", { exact: true })).toHaveCount(0);
  await expect(page.locator(".quota-gauge")).toContainText("未确定当前节点来源");
});

test.describe("real controller inventory", () => {
  test.use({ realEngine: true, providerEngine: true });
  test("local reload only reads the file, remote update contacts the configured feed", async ({
    page,
    lab,
  }) => {
    const { nodeSource } = lab.providerLab;
    await openPage(page, lab, "/profile");
    const remote = page.locator('[data-runtime-source="Fixture nodes"]');
    await expect(remote).toContainText("远程订阅");
    const before = nodeSource.requests;
    nodeSource.replace(
      JSON.stringify({
        proxies: [
          { name: "Cached A", type: "direct" },
          { name: "Cached B", type: "direct" },
        ],
      }),
    );
    await remote.getByRole("button", { name: "更新订阅", exact: true }).click();
    await expect(remote).toContainText("2 个节点");
    expect(nodeSource.requests).toBeGreaterThan(before);
    const after = nodeSource.requests;
    await lab.reloadEngine({
      "proxy-providers": { local: { type: "file", path: "fixture-nodes.yaml" } },
      "proxy-groups": [{ name: "LAB", type: "select", use: ["local"] }],
    });
    await page.reload();
    const local = page.locator('[data-runtime-source="local"]');
    await expect(local).toContainText("本地文件");
    await expect(local).toContainText("当前节点来源");
    await expect(local).toContainText("2 个节点");
    const reload = page.waitForResponse(
      (response) =>
        response.url().endsWith("/core") &&
        response.request().postDataJSON()?.op === "refreshProvider",
    );
    await local.getByRole("button", { name: "重新读取文件" }).click();
    expect((await reload).ok()).toBe(true);
    await expect(local.getByRole("button", { name: "重新读取文件" })).toBeEnabled();
    expect(nodeSource.requests).toBe(after);
    const library = await page.request.get(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
    });
    expect(await library.json()).toEqual([]);
  });
});

test("current config without a baseline shows only runtime settings and a close action", async ({
  page,
  lab,
}) => {
  const scope = `${lab.origin}/api/backends/primary`;
  const read = () => page.request.get(`${scope}/runtime-profile`, { headers: lab.sourceHeaders });
  const { requests, failures } = lab.replay;
  requests.clear();
  const response = await read();
  expect(await response.json()).toMatchObject({ runtime: { mode: "rule", "mixed-port": 7890 } });
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect([...requests]).toEqual([["GET /configs", 1]]);
  failures.set("GET /configs", 503);
  expect((await read()).status()).toBe(502);
  failures.delete("GET /configs");
  for (const path of ["/settings", "/profile"]) {
    await openPage(page, lab, path);
    const trigger = page.getByRole("button", { name: "当前配置", exact: true });
    await expect(trigger).toBeEnabled();
    const extra = [];
    const observe = (req) => {
      if (req.url() === `${scope}/state` || /editor\.api-/.test(req.url())) extra.push(req.url());
    };
    page.on("request", observe);
    await trigger.click();
    const modal = page.getByRole("dialog", { name: "当前配置" });
    await expect(
      modal.getByRole("heading", { name: "运行参数 规则模式", exact: true }),
    ).toBeVisible();
    await expect(modal.getByText("未提供", { exact: true })).toHaveCount(0);
    await expect(modal.getByText("7890", { exact: true })).toBeVisible();
    await expect(modal.getByText("只读", { exact: true })).toBeVisible();
    await expect(modal.getByRole("textbox")).toHaveCount(0);
    await expect(modal).not.toContainText("登记启动配置");
    await expect(modal.getByRole("button")).toHaveCount(1);
    page.off("request", observe);
    expect(extra).toEqual([]);
    await modal.getByRole("button", { name: "关闭" }).click();
    await expect(trigger).toBeFocused();
  }
  expect(requests.has("PUT /configs")).toBe(false);
});
