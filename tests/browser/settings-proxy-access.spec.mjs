import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer as createHTTPServer } from "node:http";
import { connect, createServer as createTCPServer } from "node:net";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { proxyEnv, shellOptions } from "../../apps/web/src/views/settings/proxy-access.ts";
import { pick, pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const run = promisify(execFile);
const pacDialog = (page) => page.getByRole("dialog", { name: "代理自动配置（PAC）" });
const openPAC = (page) =>
  page.getByRole("button", { name: "代理自动配置（PAC）", exact: true }).click();
const terminalShell = (page) =>
  page.getByRole("combobox", { name: "复制环境变量类型", exact: true });
const copyEnvironment = (page) =>
  page.getByRole("button", { name: "复制代理环境变量", exact: true });
const copiedCommands = (page) => page.evaluate(() => window.copiedProxyCommands);

test.afterEach(async ({ page }) => {
  // Drain forwarded requests while the local API is still available.
  await page.unrouteAll({ behavior: "wait" });
});

async function recordClipboard(page) {
  await page.addInitScript(() => {
    window.copiedProxyCommands = [];
    const record = async (text) => {
      if (window.denyProxyClipboard)
        throw new DOMException("Clipboard write denied", "NotAllowedError");
      window.copiedProxyCommands.push(await text);
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        write: async ([item]) => record(item.getType("text/plain").then((blob) => blob.text())),
        writeText: record,
      },
    });
  });
}

async function routePanelOrigin(page, lab, origin) {
  await page.route(`${origin}/**`, async (route) => {
    const source = new URL(route.request().url());
    const headers = { ...route.request().headers() };
    delete headers.host;
    if (headers.origin) headers.origin = lab.origin;
    const response = await route.fetch({
      url: `${lab.origin}${source.pathname}${source.search}`,
      headers,
    });
    await route.fulfill({ response });
  });
  await page.routeWebSocket(`${origin.replace(/^http/, "ws")}/**`, (socket) => socket.close());
}

const bashMixed = (address) =>
  `export https_proxy=http://${address} http_proxy=http://${address} all_proxy=socks5://${address}`;
const defaultPAC = (directive) =>
  `function FindProxyForURL(url, host) {\n  return "${directive}";\n}\n`;

async function setMixedAddress(page, backend, address) {
  await page.getByRole("button", { name: "后端管理", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: backend });
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "编辑控制器", exact: true });
  await editor.getByText("更多选项", { exact: true }).click();
  await editor.getByRole("textbox", { name: "混合代理地址", exact: true }).fill(address);
  await editor.getByRole("button", { name: "保存后端", exact: true }).click();
  await expect(editor).toBeHidden();
  await page.getByRole("button", { name: "返回设置", exact: true }).click();
}

async function enterPAC(page, script) {
  const dialog = pacDialog(page);
  const edit = dialog.getByRole("button", { name: "编辑 PAC 脚本", exact: true });
  if (await edit.isVisible()) await edit.click();
  const editor = dialog.getByRole("textbox", { name: "PAC 脚本", exact: true });
  await pressEditorShortcut(editor, "a");
  await editor.evaluate((input, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData });
    Object.defineProperty(event, "clipboardData", { value: clipboardData });
    input.dispatchEvent(event);
  }, script);
}

test.describe("real proxy listeners", () => {
  test.use({ realEngine: true, trackedEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "Set MIHOMO_BIN for live HTTP and SOCKS requests");

  test("the first copy from clean settings sends real HTTP and SOCKS traffic through Mihomo", async ({
    page,
    lab,
  }, info) => {
    await recordClipboard(page);
    await openPage(page, lab, "/settings");
    const config = await lab.engine("/configs");
    const port = String(config["mixed-port"]);
    const shell = terminalShell(page);
    await expect(shell).toHaveText("Bash");
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((key) => key.startsWith("hoprism.proxyAccess.")),
      ),
    ).toEqual([]);
    await copyEnvironment(page).click();
    const command = bashMixed(`127.0.0.1:${port}`);
    await expect.poll(() => copiedCommands(page)).toEqual([command]);
    await expect(page.getByText("复制成功", { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(`${lab.origin}/settings`);
    const target = lab.publishSource("hoprism-proxy-access");
    const curl = ["-qfsS", "--noproxy", "", "--max-time", "5", "--write-out", "\n%{remote_port}"];
    const clean = { env: { PATH: process.env.PATH }, timeout: 10_000 };
    const expected = `hoprism-proxy-access\n${port}`;
    const [copied] = await copiedCommands(page);
    const http = await run(
      "bash",
      ["-c", `${copied}\nexec curl "$@"`, "proxy-access", ...curl, target.url],
      clean,
    );
    expect(http.stdout).toBe(expected);
    const socks = await run(
      "bash",
      [
        "-c",
        `${copied}\nunset http_proxy https_proxy\nexec curl "$@"`,
        "proxy-access",
        ...curl,
        target.url,
      ],
      clean,
    );
    expect(socks.stdout).toBe(expected);
    expect(target.requests).toBe(2);

    const interfaces = page.getByRole("dialog", { name: "内核监听", exact: true });
    await page.getByRole("button", { name: "内核监听", exact: true }).click();
    await expect(interfaces.getByRole("definition").filter({ hasText: "127.0.0.1" })).toBeVisible();
    await expect(interfaces.getByText(port, { exact: true })).toBeVisible();
    await expect(interfaces.getByRole("textbox")).toHaveCount(0);
    await interfaces.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.getByRole("button", { name: "系统代理设置", exact: true })).toHaveCount(0);
    expect(await lab.engine("/configs")).toEqual(config);
    await evidence(info, "real-settings-proxy", {
      freshDeviceCopy: true,
      httpViaCopiedBash: true,
      socks5ViaCopiedBash: true,
      coreConfigUnchanged: true,
    });
  });

  test("default PAC reaches a proxy-only hostname and falls back to a direct connection when Mihomo stops listening", async ({
    page,
    lab,
  }) => {
    const routedHost = "via-core.pac.test";
    const directHost = "direct.pac.test";
    const site = lab.publishSource("default-pac-ok", 200, {
      "Content-Type": "text/plain; charset=utf-8",
    });
    const hosts = { [routedHost]: "127.0.0.1" };
    await lab.reloadEngine({ hosts });
    await openPage(page, lab, "/settings");
    await openPAC(page);
    const dialog = pacDialog(page);
    await dialog.getByRole("button", { name: "保存并发布" }).click();
    const published = dialog.getByRole("textbox", { name: "PAC 地址" });
    await expect(published).toHaveValue(/\/proxy\.pac$/);
    const pacURL = await published.inputValue();
    const client = await chromium.launch({
      // This isolated browser uses the published PAC and its own deny-by-default DNS rules.
      proxy: undefined,
      channel: "chromium",
      args: [
        "--disable-background-networking",
        `--proxy-pac-url=${pacURL}`,
        `--host-resolver-rules=MAP ${directHost} 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
      ],
    });
    try {
      for (const host of [routedHost, directHost]) {
        if (host === directHost) await lab.reloadEngine({ hosts, "mixed-port": 0 });
        const tab = await client.newPage();
        const url = new URL(site.url);
        url.hostname = host;
        const response = await tab.goto(url.href, { timeout: 12_000 });
        expect(await response?.text()).toBe("default-pac-ok");
        await tab.close();
      }
      expect(site.requests).toBe(2);
    } finally {
      await client.close();
    }
  });

  test("published PAC directs Chromium through a mapped Mihomo port and honors both bypass branches", async ({
    page,
    lab,
  }, info) => {
    const bypassHost = "match.list.pac.test";
    const customHost = "match.script.pac.test";
    const proxyHost = "routed.pac.test";
    const corePort = (await lab.engine("/configs"))["mixed-port"];
    await lab.reloadEngine({
      hosts: Object.fromEntries(
        [bypassHost, customHost, proxyHost].map((host) => [host, "127.0.0.1"]),
      ),
    });
    const origin = createHTTPServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
      res.end(req.headers.host);
    });
    const sockets = new Set();
    const forwarded = [];
    const mapping = createTCPServer((client) => {
      const upstream = connect(corePort, "127.0.0.1");
      for (const socket of [client, upstream]) {
        sockets.add(socket);
        socket.on("error", () => {
          client.destroy();
          upstream.destroy();
        });
        socket.on("close", () => sockets.delete(socket));
      }
      client.on("data", (bytes) => forwarded.push(bytes.toString()));
      client.pipe(upstream).pipe(client);
    });
    origin.listen(0, "127.0.0.1");
    mapping.listen(0, "127.0.0.1");
    await Promise.all([once(origin, "listening"), once(mapping, "listening")]);
    try {
      await recordClipboard(page);
      await openPage(page, lab, "/settings");
      const mapPort = mapping.address().port;
      const mappedAddress = `127.0.0.1:${mapPort}`;
      await setMixedAddress(page, "Replay laboratory", mappedAddress);
      await page.reload();
      expect((await lab.engine("/configs"))["mixed-port"]).toBe(corePort);
      expect(
        await page.evaluate(() =>
          Object.keys(localStorage).filter((key) => key.startsWith("hoprism.proxyAccess.")),
        ),
      ).toEqual([]);
      await copyEnvironment(page).click();
      await expect.poll(() => copiedCommands(page)).toEqual([bashMixed(mappedAddress)]);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const [command] = await copiedCommands(page);
      const target = origin.address().port;
      const curl = await run(
        "bash",
        [
          "-c",
          `${command}\nexec curl "$@"`,
          "proxy-access",
          "-qfsS",
          "--noproxy",
          "",
          "--max-time",
          "5",
          "--write-out",
          "\n%{remote_port}",
          `http://127.0.0.1:${target}/mapped-copy`,
        ],
        { env: { PATH: process.env.PATH }, timeout: 10_000 },
      );
      expect(curl.stdout).toBe(`127.0.0.1:${target}\n${mapPort}`);
      expect(forwarded.join("")).toContain(`GET http://127.0.0.1:${target}/mapped-copy`);

      await openPAC(page);
      const dialog = pacDialog(page);
      await expect(dialog.getByRole("textbox", { name: "PAC 代理地址" })).toHaveValue(
        `http://${mappedAddress}`,
      );
      await expect(dialog.getByRole("textbox", { name: "绕过规则" })).toHaveValue("");
      await dialog.getByRole("button", { name: "预览 PAC" }).click();
      const preview = dialog.getByRole("textbox", { name: "PAC 预览脚本" });
      await expect(preview).toHaveValue(
        defaultPAC(`PROXY ${mappedAddress}; SOCKS5 ${mappedAddress}; DIRECT;`),
      );
      await dialog.getByRole("textbox", { name: "绕过规则" }).fill("*.list.pac.test");
      const template = `function isDirect(host) { return dnsDomainIs(host, ".script.pac.test"); }
function FindProxyForURL(url, host) {
  if (isDirect(host)) return "DIRECT";
  return "PROXY %proxy_host%:%mixed-port%; SOCKS5 %proxy_host%:%mixed-port%; DIRECT";
}`;
      await enterPAC(page, template);
      await dialog.getByRole("button", { name: "预览 PAC" }).click();
      await expect(preview).toHaveValue(
        new RegExp(`PROXY 127\\.0\\.0\\.1:${mapPort}; SOCKS5 127\\.0\\.0\\.1:${mapPort}`),
      );
      const text = await preview.inputValue();
      const previewDownload = await Promise.all([
        page.waitForEvent("download"),
        dialog.getByRole("button", { name: "下载预览 PAC" }).click(),
      ]);
      expect(await readFile(await previewDownload[0].path(), "utf8")).toBe(text);
      await dialog.getByRole("button", { name: "保存并发布" }).click();
      const address = dialog.getByRole("textbox", { name: "PAC 地址" });
      await expect(address).toHaveValue(/\/proxy-pac\/[0-9a-f]{48}\/proxy\.pac$/);
      const pacURL = await address.inputValue();
      const response = await page.request.get(pacURL);
      expect(response.headers()["content-type"]).toBe("application/x-ns-proxy-autoconfig");
      expect(await response.text()).toBe(text);
      const publishedDownload = await Promise.all([
        page.waitForEvent("download"),
        dialog.getByRole("link", { name: "下载已发布 PAC" }).click(),
      ]);
      expect(await readFile(await publishedDownload[0].path(), "utf8")).toBe(text);

      const client = await chromium.launch({
        // This isolated browser uses the published PAC and its own deny-by-default DNS rules.

        proxy: undefined,
        channel: "chromium",
        args: [
          "--disable-background-networking",
          `--proxy-pac-url=${pacURL}`,
          `--host-resolver-rules=MAP ${bypassHost} 127.0.0.1, MAP ${customHost} 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
        ],
      });
      try {
        const browserPage = await client.newPage();
        const targetPort = origin.address().port;
        for (const host of [bypassHost, customHost, proxyHost]) {
          const response = await browserPage.goto(`http://${host}:${targetPort}/verify`, {
            timeout: 12_000,
          });
          expect(response?.ok()).toBe(true);
          expect(await response.text()).toBe(`${host}:${targetPort}`);
        }
        const traveled = forwarded.join("");
        expect(traveled).toContain(`GET http://${proxyHost}:${targetPort}/verify`);
        expect(traveled).not.toContain(bypassHost);
        expect(traveled).not.toContain(customHost);
      } finally {
        await client.close();
      }

      await lab.restartApi();
      expect(await (await page.request.get(pacURL)).text()).toBe(text);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await openPAC(page);
      await expect(address).toHaveValue(pacURL);
      await expect(dialog.locator(".view-lines")).toContainText("%proxy_host%:%mixed-port%");
      await dialog.getByRole("button", { name: "撤销 PAC 链接" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "确认" }).click();
      await expect(address).toHaveCount(0);
      expect((await page.request.get(pacURL)).status()).toBe(404);
      await evidence(info, "real-settings-pac", {
        mappedMihomoPort: true,
        copiedBashUsedMappedPort: true,
        bypassListDirect: true,
        customHelperDirect: true,
        chromiumHTTPProxy: true,
        previewAndDownloadsMatchPublication: true,
        persistsAfterRestart: true,
        revoked: true,
      });
    } finally {
      for (const socket of sockets) socket.destroy();
      origin.closeAllConnections();
      await Promise.all([
        new Promise((resolve) => origin.close(resolve)),
        new Promise((resolve) => mapping.close(resolve)),
      ]);
    }
  });
});

test("PAC editor and preview follow the confirmed mixed listener and preserve an explicit single-protocol address", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  await openPAC(page);
  const dialog = pacDialog(page);
  const proxy = dialog.getByRole("textbox", { name: "PAC 代理地址", exact: true });
  const preview = dialog.getByRole("textbox", { name: "PAC 预览脚本" });
  const publishedURL = dialog.getByRole("textbox", { name: "PAC 地址" });
  const submit = dialog.getByRole("button", { name: "保存并发布" });
  const mixed = defaultPAC("PROXY 127.0.0.1:7890; SOCKS5 127.0.0.1:7890; DIRECT;");
  const template = defaultPAC(
    "PROXY %proxy_host%:%mixed-port%; SOCKS5 %proxy_host%:%mixed-port%; DIRECT;",
  );
  const editor = dialog.getByRole("textbox", { name: "PAC 脚本", exact: true });
  const selectedScript = async () => {
    await pressEditorShortcut(editor, "a");
    return editor.evaluate((field) => {
      const clipboardData = new DataTransfer();
      const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData });
      Object.defineProperty(event, "clipboardData", { value: clipboardData });
      field.dispatchEvent(event);
      return clipboardData.getData("text/plain");
    });
  };
  await expect(proxy).toHaveValue("http://127.0.0.1:7890");
  await dialog.getByRole("button", { name: "编辑 PAC 脚本" }).click();
  await expect.poll(selectedScript).toBe(template);
  await dialog.getByRole("button", { name: "预览 PAC" }).click();
  await expect(preview).toHaveValue(mixed);
  await submit.click();
  await expect(publishedURL).toHaveValue(/\/proxy\.pac$/);
  const path = await publishedURL.inputValue();
  expect(await (await page.request.get(path)).text()).toBe(mixed);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await openPAC(page);
  await dialog.getByRole("button", { name: "预览 PAC" }).click();
  await expect(preview).toHaveValue(mixed);
  for (const [input, directive] of [
    ["http://office.test:8080", "PROXY office.test:8080"],
    ["socks5://[::1]:1080", "SOCKS5 [::1]:1080"],
  ]) {
    await proxy.fill(input);
    await dialog.getByRole("button", { name: "预览 PAC" }).click();
    await expect(preview).toHaveValue(defaultPAC(directive));
  }
  expect(await (await page.request.get(path)).text()).toBe(mixed);
  await submit.click();
  await expect
    .poll(async () => (await page.request.get(path)).text())
    .toBe(defaultPAC("SOCKS5 [::1]:1080"));
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await openPAC(page);
  await dialog.getByRole("button", { name: "编辑 PAC 脚本" }).click();
  await proxy.fill("http://127.0.0.1:7890");
  await expect.poll(selectedScript).toBe(template);
  await dialog.getByRole("button", { name: "预览 PAC" }).click();
  await expect(preview).toHaveValue(mixed);
});

test("a late PAC address suggestion respects focus and an address being typed", async ({
  page,
  lab,
}) => {
  const binding = `${lab.origin}/api/backends/primary`;
  const dialog = pacDialog(page);
  const proxy = dialog.getByRole("textbox", { name: "PAC 代理地址", exact: true });
  for (const typed of ["", "http://ours.test:18080"]) {
    await openPage(page, lab, "/settings");
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route(binding, async (route) => {
      const response = await route.fetch();
      started.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    try {
      await openPAC(page);
      await started.promise;
      await proxy.focus();
      await expect(proxy).toHaveValue("");
      const completed = page.waitForResponse(binding);
      release.resolve();
      await (await completed).finished();
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      await expect(proxy).toBeFocused();
      await expect(proxy).toHaveValue("");
      if (typed) await proxy.pressSequentially(typed);
      await proxy.blur();
      await expect(proxy).toHaveValue(typed || "http://127.0.0.1:7890");
      if (typed) {
        await dialog.getByRole("button", { name: "预览 PAC" }).click();
        const script = defaultPAC("PROXY ours.test:18080");
        await expect(dialog.getByRole("textbox", { name: "PAC 预览脚本" })).toHaveValue(script);
        await dialog.getByRole("button", { name: "保存并发布" }).click();
        const published = dialog.getByRole("textbox", { name: "PAC 地址" });
        await expect(published).toHaveValue(/\/proxy\.pac$/);
        expect(await (await page.request.get(await published.inputValue())).text()).toBe(script);
      }
    } finally {
      release.resolve();
      await page.unroute(binding);
    }
  }
});

test("PAC asks for a reachable address only after automatic lookup fails and the field is empty", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const binding = `${lab.origin}/api/backends/primary`;
  const release = Promise.withResolvers();
  let reads = 0;
  await page.route(binding, async (route) => {
    reads++;
    await release.promise;
    await route.fulfill({ status: 503, json: { message: "unavailable" } });
  });
  const dialog = pacDialog(page);
  const proxy = dialog.getByRole("textbox", { name: "PAC 代理地址", exact: true });
  const hint = dialog.getByText(
    "未能自动获取代理地址，请填写此设备可访问的 HTTP 或 SOCKS5 代理地址。",
    { exact: true },
  );
  try {
    await openPAC(page);
    await expect(proxy).toBeEditable();
    await expect.poll(() => reads).toBe(1);
    await expect(hint).toHaveCount(0);
  } finally {
    release.resolve();
  }
  await expect(hint).toBeVisible();
  await expect(dialog.getByRole("button", { name: "保存并发布" })).toBeDisabled();
  await proxy.fill("http://office.test:8080");
  await expect(hint).toHaveCount(0);
  await proxy.fill("");
  await expect(hint).toBeVisible();
  await proxy.fill("http://office.test:8080");
  await dialog.getByRole("button", { name: "保存并发布" }).click();
  await expect(dialog.getByRole("textbox", { name: "PAC 地址" })).toHaveValue(/\/proxy\.pac$/);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await openPAC(page);
  await expect(proxy).toHaveValue("http://office.test:8080");
  await expect(hint).toHaveCount(0);
  expect(reads).toBe(1);
});

test("PAC edits stay open during reconnect and a stale publisher can explicitly reread", async ({
  page,
  context,
  lab,
}, info) => {
  const management = `${lab.origin}/api/backends/primary/proxy-pac`;
  let reads = 0;
  await page.route(management, (route) => {
    if (route.request().method() === "GET") reads++;
    return route.continue();
  });
  await openPage(page, lab, "/settings");
  await openPAC(page);
  const dialog = pacDialog(page);
  const proxy = dialog.getByRole("textbox", { name: "PAC 代理地址" });
  const save = dialog.getByRole("button", { name: "保存并发布" });
  const reload = dialog.getByRole("button", { name: "重新读取" });
  const local = 'function FindProxyForURL(url, host) { return "PROXY local-proxy.test:18080"; }';
  await proxy.fill("http://ours.test:18080");
  await enterPAC(page, local);
  expect(reads).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.evaluate(() => {
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await dialog.getByRole("button", { name: "预览 PAC" }).click();
  await expect(dialog.getByRole("textbox", { name: "PAC 预览脚本" })).toHaveValue(
    /local-proxy\.test/,
  );
  await expect(proxy).toHaveValue("http://ours.test:18080");
  expect(reads).toBe(1);

  const otherPage = await context.newPage();
  await openPage(otherPage, lab, "/settings");
  await openPAC(otherPage);
  const other = pacDialog(otherPage);
  await other.getByRole("textbox", { name: "PAC 代理地址" }).fill("http://theirs.test:7890");
  await other.getByRole("textbox", { name: "绕过规则" }).fill("office.test");
  await other.getByRole("button", { name: "保存并发布" }).click();
  const published = other.getByRole("textbox", { name: "PAC 地址" });
  await expect(published).toHaveValue(/\/proxy-pac\/[0-9a-f]{48}\/proxy\.pac$/);
  const publishedURL = await published.inputValue();
  await page.bringToFront();
  await expect(proxy).toHaveValue("http://ours.test:18080");
  await save.click();
  await expect(dialog.getByRole("alert")).toHaveText(/已在其他页面变更/);
  await expect(save).toBeDisabled();
  await expect(proxy).toHaveValue("http://ours.test:18080");
  await reload.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "取消" }).click();
  await expect(proxy).toHaveValue("http://ours.test:18080");
  await reload.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "确认" }).click();
  await expect(proxy).toHaveValue("http://theirs.test:7890");
  await expect(dialog.getByRole("textbox", { name: "绕过规则" })).toHaveValue("office.test");
  await expect(save).toBeEnabled();
  expect(reads).toBe(2);
  await save.click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("textbox", { name: "PAC 地址" })).toHaveValue(publishedURL);
  await evidence(info, "settings-pac-draft", {
    tabs: 2,
    reconnectPreservedDraft: true,
    staleWriteRejected: true,
    explicitReadRecovered: true,
  });
});

test("copy uses the selected shell and reports clipboard denial on the settings page", async ({
  page,
  lab,
}) => {
  await recordClipboard(page);
  await openPage(page, lab, "/settings");
  const copy = copyEnvironment(page);
  const shell = terminalShell(page);
  await shell.click();
  const shellMenu = page.getByRole("listbox");
  await expect(shellMenu.getByRole("option")).toHaveText([
    "Bash",
    "Fish",
    "Nushell",
    "CMD",
    "PowerShell",
  ]);
  await shellMenu.getByRole("option", { name: "Fish", exact: true }).click();
  await expect(shell).toHaveText("Fish");
  const prefs = `${lab.origin}/api/settings`;
  await expect
    .poll(async () => (await (await page.request.get(prefs)).json()).env_type)
    .toBe("fish");
  await copy.click();
  const url = "http://127.0.0.1:7890";
  const command = `set -x http_proxy ${url}; set -x https_proxy ${url}`;
  await expect.poll(() => copiedCommands(page)).toEqual([command]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const success = page.getByRole("status").filter({ hasText: "复制成功" });
  await success.getByRole("button", { name: "关闭通知" }).click();
  await page.evaluate(() => {
    window.denyProxyClipboard = true;
    window.fallbackCopyAttempts = 0;
    document.execCommand = () => {
      window.fallbackCopyAttempts++;
      return true;
    };
  });
  await copy.click();
  await expect(
    page.getByRole("alert").getByText("浏览器未允许写入剪贴板。", { exact: true }),
  ).toBeVisible();
  await expect(success).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await copiedCommands(page)).toEqual([command]);
  expect(await page.evaluate(() => window.fallbackCopyAttempts)).toBe(0);
  await expect(page).toHaveURL(`${lab.origin}/settings`);
  await page.evaluate(() => {
    window.denyProxyClipboard = false;
  });
  await copy.click();
  await expect.poll(() => copiedCommands(page)).toEqual([command, command]);
  await success.getByRole("button", { name: "关闭通知" }).click();
  await page.evaluate(() => {
    navigator.clipboard.write = navigator.clipboard.writeText = () => {
      throw new DOMException("Native write blocked", "NotAllowedError");
    };
  });
  await copy.click();
  await expect(
    page.getByRole("alert").getByText("浏览器未允许写入剪贴板。", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.fallbackCopyAttempts)).toBe(0);
  expect(await copiedCommands(page)).toEqual([command, command]);
  await page.reload();
  await expect(shell).toHaveText("Fish");
});

test("an internal controller requires an explicit mapping scoped to its backend", async ({
  page,
  lab,
}) => {
  const secondary = await lab.newReplayBackend();
  const registry = `${lab.origin}/api/backends`;
  const secondaryName = "备用代理";
  const added = await page.request.post(registry, {
    data: {
      name: secondaryName,
      kind: "mihomo",
      url: secondary.core.url,
      secret: secondary.credential,
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const backends = await (await page.request.get(registry)).json();
  const secondaryEndpoint = `${registry}/${backends.find((backend) => backend.name === secondaryName).id}`;
  const internalController = async (route) => {
    const description = await route.fetch();
    const input = await description.json();
    await route.fulfill({
      response: description,
      json: { ...input, url: "http://mihomo-internal:9090" },
    });
  };
  await page.route(secondaryEndpoint, internalController);
  await recordClipboard(page);
  await openPage(page, lab, "/settings");
  const backend = page.getByLabel("当前后端");
  const copy = copyEnvironment(page);
  const primaryAddress = "[2001:db8::8]:28080";
  const secondaryAddress = "proxy-b.fixture.invalid:38080";
  const savedPrimary = bashMixed(primaryAddress);
  const savedSecondary = bashMixed(secondaryAddress);

  await expect(backend).toHaveText("Replay laboratory");
  await setMixedAddress(page, "Replay laboratory", primaryAddress);
  await copy.click();
  await expect.poll(() => copiedCommands(page)).toEqual([savedPrimary]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await pick(backend, secondaryName);
  await expect(backend).toHaveText(secondaryName);
  await copy.click();
  await expect(
    page.getByText("请在后端管理中填写此实例的混合代理地址。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await copiedCommands(page)).toEqual([savedPrimary]);

  await page.unroute(secondaryEndpoint, internalController);
  await setMixedAddress(page, secondaryName, secondaryAddress);
  const updated = await page.request.get(secondaryEndpoint);
  expect(updated.ok(), await updated.text()).toBe(true);
  expect(await updated.json()).toMatchObject({ mixedProxyAddress: secondaryAddress });
  await copy.click();
  await expect.poll(() => copiedCommands(page)).toEqual([savedPrimary, savedSecondary]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await pick(backend, "Replay laboratory");
  await expect(backend).toHaveText("Replay laboratory");
  await copy.click();
  await expect
    .poll(() => copiedCommands(page))
    .toEqual([savedPrimary, savedSecondary, savedPrimary]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("switching instances aborts a pending copy in one tab while the other tab keeps its instance", async ({
  page,
  context,
  lab,
}) => {
  const secondary = await lab.newReplayBackend();
  const registry = `${lab.origin}/api/backends`;
  const alternateAddress = "proxy-b.fixture.invalid:32780";
  const alternateName = "第二个代理";
  const added = await page.request.post(registry, {
    data: {
      name: alternateName,
      kind: "mihomo",
      url: secondary.core.url,
      secret: secondary.credential,
      mixedProxyAddress: alternateAddress,
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const other = await context.newPage();
  await Promise.all([recordClipboard(page), recordClipboard(other)]);
  await openPage(page, lab, "/settings");
  await openPage(other, lab, "/settings");
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const target = `${registry}/primary`;
  await page.route(
    target,
    async (route) => {
      const response = await route.fetch();
      entered.resolve();
      await release.promise;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );

  const tabBackend = page.getByLabel("当前后端");
  const readFailed = page.waitForEvent("requestfailed", (request) => request.url() === target);
  try {
    await page.bringToFront();
    await copyEnvironment(page).click();
    await entered.promise;
    await expect(copyEnvironment(page)).toBeDisabled();
    await other.bringToFront();
    await copyEnvironment(other).click();
    await expect.poll(() => copiedCommands(other)).toEqual([bashMixed("127.0.0.1:7890")]);

    await page.bringToFront();
    await pick(tabBackend, alternateName);
    await expect(tabBackend).toHaveText(alternateName);
    release.resolve();
    await readFailed;
    await copyEnvironment(page).click();
    await expect.poll(() => copiedCommands(page)).toEqual([bashMixed(alternateAddress)]);
    await expect(other.getByLabel("当前后端")).toHaveText("Replay laboratory");
    expect(await copiedCommands(other)).toEqual([bashMixed("127.0.0.1:7890")]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    release.resolve();
  }
});

test("a remote panel requires an explicit mapping for a loopback controller", async ({
  page,
  lab,
}) => {
  const remote = "https://127.panel.fixture.invalid";
  await routePanelOrigin(page, lab, remote);
  await recordClipboard(page);
  const settings = `${remote}/settings`;
  await page.goto(settings);
  const copy = copyEnvironment(page);
  await copy.click();
  await expect(
    page.getByText("请在后端管理中填写此实例的混合代理地址。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(settings);
  expect(await copiedCommands(page)).toEqual([]);

  const mappedAddress = "proxy.fixture.invalid:17890";
  await setMixedAddress(page, "Replay laboratory", mappedAddress);
  await copy.click();
  await expect.poll(() => copiedCommands(page)).toEqual([bashMixed(mappedAddress)]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(settings);
});

test("plain HTTP uses Chromium's browser clipboard fallback and keeps focus when copying succeeds or is disabled", async ({
  page,
  context,
  lab,
  browserName,
  headless,
}) => {
  test.skip(
    browserName !== "chromium" || !headless,
    "Requires Chromium's isolated headless clipboard",
  );
  const backend = `${lab.origin}/api/backends/primary`;
  const listed = await page.request.get(backend, { headers: lab.sourceHeaders });
  expect(listed.ok(), await listed.text()).toBe(true);
  const { name, kind, url } = await listed.json();
  const mixedProxyAddress = "proxy.fixture.invalid:17891";
  const saved = await page.request.put(backend, {
    headers: lab.sourceHeaders,
    data: { name, kind, url, mixedProxyAddress },
  });
  expect(saved.ok(), await saved.text()).toBe(true);

  const remote = "http://panel.fixture.invalid";
  await routePanelOrigin(page, lab, remote);
  const settings = `${remote}/settings`;
  await page.goto(settings);
  expect(await page.evaluate(() => [window.isSecureContext, typeof navigator.clipboard])).toEqual([
    false,
    "undefined",
  ]);
  const copy = copyEnvironment(page);
  await expect(copy).toBeEnabled();
  await copy.focus();
  await copy.press("Enter");
  const success = page.getByRole("status").filter({ hasText: "复制成功" });
  await expect(success).toBeVisible();
  await expect(copy).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await success.getByRole("button", { name: "关闭通知" }).click();

  await page.evaluate(() => {
    window.fallbackCopyAttempts = 0;
    document.execCommand = () => {
      window.fallbackCopyAttempts++;
      return false;
    };
  });
  await pick(terminalShell(page), "Fish");
  await expect(copy).toBeEnabled();
  await copy.focus();
  await copy.press("Enter");
  await expect(
    page.getByRole("alert").getByText("浏览器未允许写入剪贴板。", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.fallbackCopyAttempts)).toBe(1);
  await expect(copy).toBeFocused();
  await expect(success).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(settings);

  await context.grantPermissions(["clipboard-read"], { origin: lab.origin });
  await openPage(page, lab, "/settings");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    bashMixed(mixedProxyAddress),
  );

  await page.goto(settings);
  await openPAC(page);
  const dialog = pacDialog(page);
  await expect(dialog.getByRole("textbox", { name: "PAC 代理地址" })).toHaveValue(
    `http://${mixedProxyAddress}`,
  );
  await dialog.getByRole("button", { name: "预览 PAC", exact: true }).click();
  const preview = dialog.getByRole("textbox", { name: "PAC 预览脚本" });
  const script = await preview.inputValue();
  expect(script).toContain("FindProxyForURL");
  const copyPreview = dialog.getByRole("button", { name: "复制PAC 预览脚本", exact: true });
  await copyPreview.focus();
  await copyPreview.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "已复制PAC 预览脚本" })).toBeVisible();
  await expect(copyPreview).toBeFocused();
  await openPage(page, lab, "/settings");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(script);
});

test("copy follows the live mixed-port and reports closure with other listeners active", async ({
  page,
  lab,
}) => {
  await recordClipboard(page);
  await openPage(page, lab, "/settings");
  const copy = copyEnvironment(page);
  await expect(copy).toBeEnabled();
  await expect(page.getByRole("button", { name: "端口设置", exact: true })).toHaveText("7890");
  async function changePorts(ports) {
    const updated = await page.request.post(`${lab.origin}/api/backends/primary/core`, {
      headers: lab.sourceHeaders,
      data: { op: "patch", body: ports },
    });
    expect(updated.ok(), await updated.text()).toBe(true);
  }
  await changePorts({ "mixed-port": 17890 });
  await copy.click();
  const command = bashMixed("127.0.0.1:17890");
  await expect.poll(() => copiedCommands(page)).toEqual([command]);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await changePorts({ "mixed-port": 0, port: 17891, "socks-port": 17892 });
  await copy.click();
  await expect(page.getByText("当前内核的混合端口已关闭。", { exact: true })).toBeVisible();
  expect(await copiedCommands(page)).toEqual([command]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(`${lab.origin}/settings`);
  await page.reload();
  const summary = page.getByRole("button", { name: "端口设置", exact: true });
  await expect(summary).toHaveText("HTTP 端口 17891");
  await summary.click();
  await expect(page.getByRole("spinbutton", { name: "混合代理端口" })).toHaveValue("");
  await expect(page.getByRole("spinbutton", { name: "HTTP(S) 代理端口" })).toHaveValue("17891");
});

test("headless Chromium copies with clipboard permission and reports a native policy denial", async ({
  page,
  context,
  lab,
  browserName,
  headless,
}) => {
  test.skip(
    browserName !== "chromium" || !headless,
    "Requires Chromium's isolated headless clipboard",
  );
  const settings = `${lab.origin}/settings`;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: lab.origin });
  await openPage(page, lab, "/settings");
  const clipboardText = () => page.evaluate(() => navigator.clipboard.readText());
  const permission = () =>
    page.evaluate(
      async () => (await navigator.permissions.query({ name: "clipboard-write" })).state,
    );
  expect(await permission()).toBe("granted");
  const address = "127.0.0.1:7890";
  for (const option of shellOptions) {
    await pick(terminalShell(page), option.label);
    await copyEnvironment(page).click();
    await expect.poll(clipboardText).toBe(proxyEnv(option.value, address));
    const success = page.getByRole("status").filter({ hasText: "复制成功" });
    await expect(success).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await success.getByRole("button", { name: "关闭通知" }).click();
  }

  await context.clearPermissions();
  await page.route(settings, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "Permissions-Policy": "clipboard-write=()" },
    });
  });
  await page.reload();
  expect(await permission()).toBe("denied");
  await pick(terminalShell(page), "Fish");
  await copyEnvironment(page).click();
  await expect(
    page.getByRole("alert").getByText("浏览器未允许写入剪贴板。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("复制成功", { exact: true })).toHaveCount(0);
  await context.grantPermissions(["clipboard-read"], { origin: lab.origin });
  expect(await clipboardText()).toBe(proxyEnv("powershell", address));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(settings);
});

test("PAC previews separate HTTP and SOCKS listeners without inventing a mixed listener", async ({
  page,
  lab,
}) => {
  await openPage(page, lab, "/settings");
  const dialog = pacDialog(page);
  for (const [port, address, directive] of [
    [17891, "http://127.0.0.1:17891", "PROXY 127.0.0.1:17891"],
    [0, "socks5://127.0.0.1:17892", "SOCKS5 127.0.0.1:17892"],
  ]) {
    const updated = await page.request.post(`${lab.origin}/api/backends/primary/core`, {
      headers: lab.sourceHeaders,
      data: { op: "patch", body: { "mixed-port": 0, port, "socks-port": 17892 } },
    });
    expect(updated.ok(), await updated.text()).toBe(true);
    await openPAC(page);
    await expect(dialog.getByRole("textbox", { name: "PAC 代理地址" })).toHaveValue(address);
    await dialog.getByRole("button", { name: "预览 PAC" }).click();
    const preview = dialog.getByRole("textbox", { name: "PAC 预览脚本" });
    await expect(preview).toHaveValue(defaultPAC(directive));
    await expect(preview).toBeInViewport({ ratio: 1 });
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
  }
});
