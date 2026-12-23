import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { chromium, expect, firefox, webkit } from "@playwright/test";
import { pick } from "../browser/controls.mjs";
import { panelFor } from "./client.mjs";
import { controllers } from "./controllers.mjs";

const engines = { chromium, firefox, webkit };
const { values, positionals } = parseArgs({
  options: { "lab-port": { type: "string" } },
  allowPositionals: true,
});
assert.ok(positionals.length <= 1, "Choose one browser or controller-forms");
const scenario = positionals[0];
const controllerForms = scenario === "controller-forms";
const testBackends = Object.keys(controllers);
const labPort = values["lab-port"];
const panel = panelFor({ labPort });
const engine = controllerForms ? "chromium" : (scenario ?? "chromium");
assert.ok(Object.hasOwn(engines, engine), `Unknown browser ${engine}`);
const socketOrigin = panel.replace("http:", "ws:");
const reportDirectory = labPort === undefined ? "backend-lab" : `backend-lab-${labPort}`;
const output = new URL(`../../.artifacts/${reportDirectory}/`, import.meta.url);
const profiles = {
  desktop: { viewport: { width: 1376, height: 920 } },
  mobile: {
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  },
};
const proxySamples = {
  mihomo: ["Lab Route", "Lab Egress"],
  honk: ["Lab", "lab-socks"],
  smart: ["Ranked", "Lab Egress HTTP"],
  refind: ["Lab Route", "Lab Direct"],
};
const readOperations = new Set([
  "capabilities",
  "config",
  "connections",
  "group",
  "groups",
  "providers",
  "proxies",
  "ruleProviders",
  "rules",
  "runtime",
  "source",
  "stats",
  "version",
  "weights",
]);

const button = (root, name) => root.getByRole("button", { name, exact: true });
const heading = (root, name, level) => root.getByRole("heading", { name, level, exact: true });
const text = (root, name) => root.getByText(name, { exact: true });
const safeError = (error) =>
  String(error?.message ?? error)
    .split(/\r?\n/)
    .filter((line, index) => index === 0 || /^\s*Locator:/.test(line))
    .join(" ")
    .replace(/(?:https?|wss?):\/\/\S+/gi, "[URL]")
    .replace(
      /\b(?:authorization|bearer|password|secret|token)\b\s*(?:[:=]\s*|\s+)\S+/gi,
      "[credential]",
    )
    .replace(/\b[A-Za-z0-9_.-]{24,}\b/g, "[value]")
    .slice(0, 240);

function apiRequest(request) {
  const { origin, pathname } = new URL(request.url());
  if (origin !== panel || !pathname.startsWith("/api/")) return;
  const path = pathname.replace(
    /^\/api\/backends\/(?!probe(?:\/|$)|events(?:\/|$))[^/]+/,
    "/api/backends/{backend}",
  );
  let operation;
  try {
    if (path === "/api/backends/{backend}/core") operation = request.postDataJSON()?.op;
  } catch {}
  const op =
    typeof operation === "string" && /^[A-Za-z]{1,32}$/.test(operation) ? operation : undefined;
  return { method: request.method(), path, op };
}

async function testConnection(page, trigger, result, version) {
  const [probe] = await Promise.all([
    page.waitForResponse((response) => {
      const request = apiRequest(response.request());
      return request?.method === "POST" && request.path === "/api/backends/probe";
    }),
    trigger.click(),
  ]);
  expect(probe.status()).toBe(200);
  const payload = await probe.json();
  expect(payload.engine?.version ?? payload.version).toBe(version);
  const confirmation = text(result, `连接成功：${version}`);
  await expect(confirmation).toBeVisible();
  const observed = ((await confirmation.textContent()) ?? "").slice("连接成功：".length);
  return { observed, request: probe.request() };
}

async function bindingSnapshot(request) {
  const listing = await request.get(`${panel}/api/backends`, { maxRedirects: 0 });
  assert.equal(listing.status(), 200);
  const generation = listing.headers()["x-hoprism-generation"];
  assert.ok(generation, "Missing registry generation");
  const records = await listing.json();
  const details = await Promise.all(
    records.map(async ({ id, sourceVersion }) => {
      const response = await request.get(`${panel}/api/backends/${encodeURIComponent(id)}`, {
        maxRedirects: 0,
        headers: { "X-Hoprism-Generation": generation, "X-Hoprism-Source": sourceVersion },
      });
      assert.equal(response.status(), 200);
      const detail = await response.json();
      assert.ok(!Object.hasOwn(detail, "secret"), "Controller details exposed a credential");
      return detail;
    }),
  );
  return { generation, records, details };
}

async function verifyControllerForms(page, scope, run) {
  const types = Object.keys(controllers);
  const before = await bindingSnapshot(page.request);
  assert.equal(before.records.length, types.length);
  const main = page.getByRole("main");
  try {
    await pick(page.getByRole("combobox", { name: "当前后端" }), "管理后端…");
    await expect(page).toHaveURL(`${panel}/settings?tab=backends`);
    for (const [kind, { name, url, version }] of Object.entries(controllers)) {
      const binding = before.records.findIndex(
        (record) => record.kind === kind && record.name === name,
      );
      assert.ok(
        binding >= 0 && before.details[binding].url === url,
        `Unexpected ${kind} laboratory binding`,
      );
      const result = {};
      run.backends[kind] = result;
      const row = main.locator(".entity-list .list-row").filter({ has: heading(page, name, 3) });
      for (const editing of [false, true]) {
        const label = editing ? "编辑表单" : "添加表单";
        scope(kind, label);
        const dialog = page.getByRole("dialog", {
          name: editing ? "编辑控制器" : "添加控制器",
          exact: true,
        });
        try {
          await (editing ? button(row, "编辑") : button(main, "添加后端")).click();
          const address = dialog.getByLabel("控制器地址", { exact: true });
          const secret = dialog.getByLabel("控制密钥", { exact: true });
          await expect(address).toBeEnabled();
          await expect(secret).toHaveAttribute("type", "password");
          await expect(secret).toHaveValue("");
          const choice = dialog.getByRole("combobox", { name: "后端类型" });
          let credential;
          if (editing) {
            await expect(address).toHaveValue(url);
            await expect(dialog.getByLabel("名称", { exact: true })).toHaveValue(name);
          } else {
            if (!run.types) {
              await choice.click();
              const options = page.getByRole("listbox").getByRole("option");
              await expect(options).toHaveText(types);
              run.types = await options.allTextContents();
              await page.keyboard.press("Escape");
            }
            await pick(choice, kind);
            await address.fill(url);
            await dialog.getByLabel("名称", { exact: true }).fill(name);
            credential = await readFile(new URL(`./${kind}/.data/secret`, import.meta.url), "utf8");
            assert.ok(credential.length > 0, "Laboratory credential is empty");
            await secret.fill(credential);
          }
          await expect(choice).toHaveText(kind);
          if (kind === "dae") await expect(dialog.getByLabel("dae 用户名")).toHaveValue("");
          const { request } = await testConnection(
            page,
            button(dialog, "测试连接"),
            dialog,
            version,
          );
          const draft = request.postDataJSON();
          assert.ok(
            draft?.kind === kind && draft?.url === url && draft?.name === name,
            "Probe did not use the form values",
          );
          const savedId = editing ? before.records[binding].id : null;
          assert.ok(
            new URL(request.url()).searchParams.get("id") === savedId,
            "Probe used a different binding",
          );
          assert.ok(
            editing ? !Object.hasOwn(draft, "secret") : draft.secret === credential,
            "Probe did not use the expected credential source",
          );
          result[label] = { evidence: version, credential: editing ? "stored" : "entered" };
        } catch (error) {
          result[label] = { error: safeError(error) };
          console.log(`${kind}/${label} ${result[label].error}`);
        } finally {
          if (await page.getByRole("listbox").isVisible()) await page.keyboard.press("Escape");
          if (await dialog.isVisible()) await button(dialog, "关闭对话框").click();
          await expect(dialog).toBeHidden();
        }
      }
    }
  } finally {
    scope(undefined, "登记核对");
    const after = await bindingSnapshot(page.request);
    const unchanged = isDeepStrictEqual(before, after);
    run.bindings = { before: before.records.length, after: after.records.length, unchanged };
    assert.ok(unchanged, "Laboratory bindings changed during the form checks");
  }
}

async function verifyBackend(page, mobile, kind, scope, result) {
  const { name, version } = controllers[kind];
  const isDae = kind === "dae";
  const canPublish = kind === "mihomo";
  const main = page.getByRole("main");
  const selection = page.getByRole("combobox", { name: "当前后端" });
  const issue = main.locator('[role="alert"].issue');
  async function check(label, action) {
    scope(label);
    try {
      const evidence = await action();
      await expect(issue).toHaveCount(0);
      result[label] = { evidence };
      return true;
    } catch (error) {
      result[label] = { error: safeError(error) };
      console.log(`${mobile ? "mobile" : "desktop"}/${kind}/${label} ${result[label].error}`);
      await page.keyboard.press("Escape").catch(() => {});
      return false;
    }
  }
  async function go(name, path, title = name) {
    await expect(selection).toHaveText(controllers[kind].name);
    if (mobile) await button(page, "打开导航").tap();
    const link = page
      .getByRole("navigation", { name: "主导航" })
      .getByRole("link", { name, exact: true });
    if (mobile) await link.tap();
    else await link.click();
    await expect(page).toHaveURL(`${panel}${path}`);
    await expect(heading(main, title, 1)).toBeVisible();
  }

  await check("后端管理", async () => {
    await pick(selection, "管理后端…");
    await expect(page).toHaveURL(`${panel}/settings?tab=backends`);
    const row = main.locator(".entity-list .list-row").filter({ has: heading(page, name, 3) });
    await testConnection(page, button(row, "测试"), page, version);
    return version;
  });
  if (
    !(await check("切换后端", async () => {
      if (((await selection.textContent()) ?? "") === name) {
        const other = Object.values(controllers).find((candidate) => candidate.name !== name);
        await pick(selection, other.name);
        await expect(selection).toHaveText(other.name);
      }
      await pick(selection, name);
      await expect(selection).toHaveText(name);
      return name;
    }))
  )
    return;

  await check("首页", async () => {
    await go("首页", "/", isDae ? "运行概览" : "首页");
    if (isDae) {
      await expect(heading(main, "running", 3)).toBeVisible();
      await expect(heading(main, "ebpf", 3)).toBeVisible();
      await expect(button(main, "重载配置")).toBeEnabled();
      await button(main, "配置源").click();
      await expect(main.getByLabel("配置内容", { exact: true })).toHaveValue(/\S/);
      await expect(button(main, "语法校验")).toBeEnabled();
      return "原生 eBPF 运行状态、重载入口与配置源内容";
    }
    await expect(text(main.locator("dd"), version)).toBeVisible();
    if (kind === "honk") {
      const outbound = main.locator(".honk-outbound-row").filter({ has: text(page, "Lab") });
      await expect(outbound).toContainText(/活动 \d+ \/ 累计 \d+/);
      const mode = main.getByRole("group", { name: "代理模式" });
      for (const option of ["规则", "全局", "直连"]) {
        await expect(button(mode, option)).toBeEnabled();
      }
      return "内核版本、Lab 出站计数、规则、全局与直连模式入口";
    }
    return "内核版本和 Clash 信息";
  });

  await check("代理", async () => {
    await go("代理", "/proxies", isDae ? "代理节点" : "代理组");
    if (isDae) {
      await main.getByRole("button", { name: /^lab\b/ }).click();
      const group = page.getByRole("dialog", { name: "lab", exact: true });
      await expect(button(group, "选择成员")).toBeEnabled();
      await group.getByLabel("组成员").click();
      for (const member of ["lab-http", "lab-socks"]) {
        await expect(page.getByRole("option", { name: member, exact: true })).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await button(group, "关闭对话框").click();
      return "原生 lab 组及 lab-http、lab-socks 成员";
    }
    const [group, node] = proxySamples[kind];
    const card = button(main, `打开代理组 ${group}`);
    const toggle = button(main, group);
    await expect(card.or(toggle)).toBeVisible();
    const cards = await card.isVisible();
    if (cards) await card.click();
    else if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    const root = cards ? page.getByRole("dialog", { name: group, exact: true }) : main;
    await expect(text(root.locator(`[data-group="${group}"]`), node).first()).toBeVisible();
    if (cards) await button(root, "关闭").click();
    if (kind === "mihomo") {
      await button(main, "代理集合").click();
      const provider = page.getByRole("dialog").filter({ has: heading(page, "代理集合", 2) });
      await expect(text(provider, "Lab Nodes")).toBeVisible();
      await button(provider, "关闭").click();
      if (canPublish) {
        await expect(button(main, "链式代理")).toBeEnabled();
        return `${group} → ${node}、Lab Nodes 代理集合、链式代理入口`;
      }
      return `${group} → ${node}、Lab Nodes 代理集合`;
    }
    if (kind === "smart") {
      await button(main, "显示选项").click();
      const [weights] = await Promise.all([
        page.waitForResponse((response) => apiRequest(response.request())?.op === "weights"),
        pick(main.getByLabel("生效路径"), group),
      ]);
      expect(weights.status()).toBe(200);
      const rankings = (await weights.json()).weights;
      expect(rankings).toEqual(expect.any(Object));
      const nodes = rankings[group] ?? [];
      expect(Array.isArray(nodes)).toBe(true);
      if (nodes.length) {
        const details = main.getByRole("group", { name: "节点操作" });
        await button(details, "Smart 节点权重").click();
        await expect(details.getByRole("listitem")).toHaveCount(nodes.length);
        await expect(details.getByText(/^Lab Egress/).first()).toBeVisible();
      }
      return `${group} 的 ${node} 候选及权重接口（${nodes.length} 条排名）`;
    }
    return `${group} → ${node}`;
  });

  await check("订阅", async () => {
    await go("订阅", "/profile");
    await expect(main.getByLabel("订阅文件链接")).toBeVisible();
    await expect(heading(main, "全局扩展覆写配置", 2)).toBeVisible();
    const runtime = button(main, "查看运行时订阅");
    if (canPublish) await expect(runtime).toBeEnabled();
    else await expect(runtime).toBeDisabled();
    return canPublish ? "订阅管理及查看运行时订阅入口" : "订阅管理及运行时订阅的能力限制";
  });

  await check("连接", async () => {
    await go("连接", "/connections", isDae ? "实时连接" : "连接");
    if (isDae) {
      await expect(main.getByText(/^\d+ 条$/)).toBeVisible();
      await expect(button(main, "按条件断开连接")).toBeVisible();
      return "原生连接计数及按条件断开入口";
    }
    await expect(button(main, "活跃")).toHaveText(/^活跃\s+\d+$/);
    await expect(text(main, "实时流已连接")).toBeAttached();
    return "内核连接快照及实时流";
  });

  await check("规则", async () => {
    await go("规则", "/rules", isDae ? "分流规则" : "规则");
    if (isDae) {
      await expect(main.getByText(/dport\(8000\) -> lab/)).toBeVisible();
      await button(main, "模拟匹配").click();
      await expect(main.getByLabel("目的端口")).toHaveValue("443");
      await expect(button(main, "模拟规则匹配")).toBeEnabled();
      return "dport(8000) → lab 原生规则及模拟匹配入口";
    }
    const criterion = {
      mihomo: "origin",
      honk: /dport\(8000\) -> Lab/,
      smart: "origin",
      refind: "domain=origin",
    }[kind];
    const target = {
      mihomo: "Lab Route",
      honk: "Lab",
      smart: "Lab Route",
      refind: "route(Lab Route)",
    }[kind];
    const row = main.locator("[data-rule-index]").filter({ has: text(page, criterion) });
    await expect(row).toContainText(target);
    if (kind === "refind") {
      if (await button(main, "批量操作").isVisible()) await button(main, "批量操作").click();
      else {
        await button(main, "规则设置").click();
        const dialog = page.getByRole("dialog", { name: "规则设置" });
        await expect(dialog).toBeVisible();
        const batch = button(dialog, "批量操作");
        await batch.click();
      }
      await expect(row.getByRole("button", { name: /^(停用|启用)$/ })).toBeEnabled();
      return `${criterion} → ${target}、批量及单条规则操作入口`;
    }
    return `${criterion} → ${target}`;
  });

  await check("日志", async () => {
    await go("日志", "/logs", isDae ? "日志与 DNS" : "日志");
    if (isDae) {
      const count = main.getByText(/^\d+ 条记录$/);
      await expect(count).toBeVisible();
      const observed = (await count.textContent()) ?? "";
      await button(main, "DNS 查询").click();
      await expect(main.getByLabel("域名", { exact: true })).toBeVisible();
      await expect(button(main, "查询 DNS")).toBeEnabled();
      return `原生实时日志流（${observed}）及 DNS 查询入口`;
    }
    await expect(text(main, "实时流已连接")).toBeVisible();
    if (kind === "honk") {
      await main.getByLabel("日志级别").click();
      await expect(page.getByRole("option", { name: "TRACE", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      return "实时日志流及 Honk TRACE 筛选入口";
    }
    return "已连接的实时日志流";
  });

  await check("测试", async () => {
    await go("测试", "/unlock", "解锁测试");
    const unavailable = main.getByRole("region", { name: "暂无解锁测试项目" });
    if (["dae", "honk", "refind"].includes(kind)) {
      await expect(unavailable).toBeVisible();
      await expect(unavailable.getByRole("link", { name: "查看日志" })).toHaveAttribute(
        "href",
        "/logs",
      );
      await expect(button(main, "测试全部")).toBeDisabled();
      await expect(button(main, "测试 Netflix")).toHaveCount(0);
      return "HTTP 或混合代理端口的能力提示及禁用状态";
    }
    await expect(heading(main, "Netflix")).toBeVisible();
    await expect(button(main, "测试 Netflix")).toBeEnabled();
    return "解锁测试列表及 Netflix 检测入口";
  });

  await check("设置", async () => {
    await go("设置", "/settings");
    await button(main, "运行参数").click();
    if (isDae) {
      await expect(main.getByRole("link", { name: "前往运行参数", exact: true })).toBeVisible();
      return "dae 原生运行参数入口";
    }
    await expect(text(main, version)).toBeVisible();
    await expect(main.getByRole("combobox", { name: "运行模式" })).toBeEnabled();
    if (kind === "smart") {
      await expect(button(main, "清空 Smart 权重")).toBeEnabled();
      return "真实内核版本、运行模式与 Smart 权重维护入口";
    }
    return "真实内核版本及运行模式入口";
  });
}

async function verifyViewport(browser, device, settings) {
  const context = await browser.newContext({
    ...settings,
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const run = {
    viewport: settings.viewport,
    backends: {},
    pageErrors: [],
    failedApi: [],
    cancelledApi: [],
  };
  const requests = new WeakMap();
  const denied = new WeakSet();
  let phase = { check: "启动" };
  try {
    await context.route("**/*", async (route) => {
      const request = route.request();
      const api = apiRequest(request);
      const read =
        ["GET", "HEAD"].includes(request.method()) ||
        (request.method() === "POST" &&
          (api?.path === "/api/backends/probe" || readOperations.has(api?.op)));
      if (new URL(request.url()).origin === panel && read) await route.continue();
      else await route.abort("blockedbyclient");
    });
    await context.routeWebSocket("**/*", (socket) => {
      const url = new URL(socket.url());
      if (url.origin === socketOrigin) socket.connectToServer();
      else socket.close();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7_000);
    page.on("pageerror", (error) => run.pageErrors.push({ ...phase, error: safeError(error) }));
    page.on("request", (request) => {
      const details = apiRequest(request);
      if (details) requests.set(request, { ...phase, ...details });
    });
    page.on("response", async (response) => {
      const request = requests.get(response.request());
      if (request && response.status() >= 400)
        run.failedApi.push({ ...request, status: response.status() });
    });
    page.on("requestfailed", (request) => {
      const details = requests.get(request);
      if (!details || denied.has(request)) return;
      const error = safeError(request.failure()?.errorText);
      const collection = error === "net::ERR_ABORTED" ? run.cancelledApi : run.failedApi;
      collection.push({ ...details, error });
    });
    page.on("websocket", (socket) => {
      const { origin, pathname } = new URL(socket.url());
      const match = pathname.match(/^\/api\/backends\/[^/]+\/stream\/([a-z]+)$/);
      if (origin !== socketOrigin || !match) return;
      const details = {
        ...phase,
        method: "WS",
        path: `/api/backends/{backend}/stream/${match[1]}`,
      };
      socket.on("socketerror", (problem) => {
        const error = safeError(problem);
        const collection =
          error === "WebSocket is closed before the connection is established."
            ? run.cancelledApi
            : run.failedApi;
        collection.push({ ...details, error });
      });
    });
    await page.goto(`${panel}/settings`);
    if (controllerForms) {
      await verifyControllerForms(
        page,
        (backend, check) => {
          phase = { backend, check };
        },
        run,
      );
    } else
      for (const kind of testBackends) {
        const result = {};
        run.backends[kind] = result;
        await verifyBackend(
          page,
          device === "mobile",
          kind,
          (check) => {
            phase = { backend: kind, check };
          },
          result,
        );
        const passed = Object.values(result).filter((entry) => entry.evidence).length;
        console.log(`${device}/${kind} ${passed}/10`);
      }
  } catch (error) {
    run.error = safeError(error);
  } finally {
    await context.close();
  }
  return run;
}

const report = { at: new Date().toISOString(), panel, viewports: {} };
let browser;
let firefoxHome;
try {
  const launch = engine === "chromium" ? { channel: "chromium" } : {};
  if (engine === "firefox" && process.platform === "darwin") {
    firefoxHome = await mkdtemp(join(tmpdir(), "hoprism-firefox-"));
    await Promise.all(
      ["Documents", "Downloads", "Library/Application Support", "Library/Caches"].map((directory) =>
        mkdir(join(firefoxHome, directory), { recursive: true }),
      ),
    );
    launch.env = { ...process.env, CFFIXED_USER_HOME: firefoxHome };
  }
  browser = await engines[engine].launch(launch);
  report[engine] = browser.version();
  for (const [device, settings] of Object.entries(profiles)) {
    if ((controllerForms || engine !== "chromium") && device !== "desktop") continue;
    report.viewports[device] = await verifyViewport(browser, device, settings);
  }
} catch (error) {
  report.error = safeError(error);
  console.log(`${engine} ${report.error}`);
} finally {
  await browser?.close();
  if (firefoxHome) await rm(firefoxHome, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  const file = controllerForms
    ? "controller-forms.json"
    : engine === "chromium"
      ? "browser.json"
      : `browser-${engine}.json`;
  await writeFile(new URL(file, output), `${JSON.stringify(report, null, 2)}\n`);
}
const expectedChecks = controllerForms ? 2 : 10;
if (
  report.error ||
  Object.values(report.viewports).some(
    (run) =>
      run.error ||
      run.pageErrors.length ||
      run.failedApi.length ||
      Object.keys(run.backends).length !== testBackends.length ||
      Object.values(run.backends).some(
        (checks) =>
          Object.keys(checks).length !== expectedChecks ||
          Object.values(checks).some((check) => check.error),
      ),
  )
) {
  process.exitCode = 1;
}
