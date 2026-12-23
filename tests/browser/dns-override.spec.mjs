import { Resolver } from "node:dns/promises";
import { controlTabKeys, pressEditorShortcut } from "./controls.mjs";
import { evidence, expect, freePort, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires an isolated Mihomo process");
const backend = "/api/backends/primary";
const settings = `${backend}/profile-settings`;
const button = (root, name) => root.getByRole("button", { name, exact: true });
const getDraft = async (page, lab) =>
  (await page.request.get(lab.origin + settings, { headers: lab.sourceHeaders })).json();

async function createProfile(page, lab, name, content) {
  const response = await page.request.post(`${lab.origin + backend}/profiles`, {
    headers: lab.sourceHeaders,
    data: { name, interval: 0, url: "", override: "", content },
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

async function activate(page, lab) {
  const { id } = await createProfile(
    page,
    lab,
    "DNS 专项订阅",
    ["dns:", "  proxy-server-nameserver: [127.0.0.1]", "rules: ['MATCH,DIRECT']"].join("\n"),
  );
  const publication = await lab.publish({ profile: id, group: "", hops: [] });
  expect(publication.ok(), await publication.text()).toBe(true);
  return id;
}

test("DNS settings distinguish selecting a subscription from retrying a failed read", async ({
  page,
  lab,
}) => {
  let failing = true;
  await page.route("**/profile-settings", (route) =>
    failing
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ message: "测试中断" }),
        })
      : route.continue(),
  );
  await openPage(page, lab, "/settings");
  const row = page.getByRole("listitem").filter({ has: button(page, "DNS 覆写说明") });
  const gear = button(row, "编辑 DNS 覆写");
  await expect(button(row, "重新读取")).toBeVisible();
  await expect(gear).toBeDisabled();
  failing = false;
  await button(row, "重新读取").click();
  await gear.click();
  const preview = page.getByRole("dialog", { name: "DNS 覆写", exact: true });
  const listener = preview.getByRole("textbox", { name: "DNS 监听地址", exact: true });
  await expect(listener).toHaveValue(":53");
  await expect(listener).toBeDisabled();
  await expect(button(preview, "保存")).toBeDisabled();
  await expect(preview.getByRole("link", { name: "订阅页", exact: true })).toBeVisible();
  await button(preview, "取消").click();
  await row.getByRole("link", { name: "选择订阅" }).click();
  await expect(page).toHaveURL(/\/profile$/);
});

test("DNS visual and advanced modes preserve edits, with separate policy confirmation and stale edit recovery", async ({
  page,
  lab,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  await activate(page, lab);
  await openPage(page, lab, "/settings");
  const toggle = page.getByRole("switch", { name: "DNS 覆写", exact: true });
  const dialog = page.getByRole("dialog", { name: "DNS 覆写", exact: true });
  const gear = button(page, "编辑 DNS 覆写");
  const nameserver = dialog.getByRole("textbox", { name: "域名服务器", exact: true });
  const listener = dialog.getByRole("textbox", { name: "DNS 监听地址", exact: true });
  const confirmation = page.getByRole("alertdialog", { name: "是否开启 DNS 覆写？", exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(confirmation).toContainText("当前订阅包含自定义 DNS 配置");
  await button(confirmation, "保持关闭").click();
  await expect(dialog).toHaveCount(0);
  expect((await getDraft(page, lab)).dns).toEqual({ enabled: false, content: "" });

  await gear.click();
  await expect(dialog.getByRole("note")).toHaveText([
    "DNS 覆写开关按订阅独立保存，仅对对应订阅生效。",
    "如果你不清楚这里的设置请不要修改，并保持 DNS 覆写关闭。",
  ]);
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText([
    "DNS 设置",
    "回退过滤设置",
    "Hosts 设置",
  ]);
  await expect(listener).toHaveValue(":53");
  await listener.fill("127.0.0.1:1053");
  await button(dialog, "高级").click();
  await expect(dialog.locator(".view-lines")).toContainText("127.0.0.1:1053");
  const editor = dialog.getByRole("textbox", { name: "DNS 覆写 YAML" });
  await pressEditorShortcut(editor, "a");
  await page.keyboard.insertText(
    "# keep DNS comment\ndns: {nameserver: [192.0.2.53], cache-max-size: 3200}",
  );
  await button(dialog, "可视化").click();
  await expect(nameserver).toHaveValue("192.0.2.53");
  await nameserver.fill("192.0.2.54, 192.0.2.55");
  await expect(listener).toHaveValue("");
  await listener.fill("[::1]:1053");
  await button(dialog, "保存").click();
  await expect(dialog).toBeHidden();
  await expect(toggle).not.toBeChecked();
  const saved = await getDraft(page, lab);
  expect(saved.dns.enabled).toBe(false);
  expect(saved.dns.content).toContain("# keep DNS comment");
  expect(saved.dns.content).toContain("cache-max-size: 3200");
  expect(saved.dns.content).toContain("[::1]:1053");
  expect(saved.dns.content).toMatch(/192\.0\.2\.54[\s\S]*192\.0\.2\.55/);
  await gear.click();
  await expect(nameserver).toHaveValue("192.0.2.54, 192.0.2.55");
  await expect(listener).toHaveValue("[::1]:1053");
  await button(dialog, "取消").click();
  await toggle.click();
  await button(confirmation, "仍然开启").click();
  await expect(toggle).toBeChecked();
  expect((await getDraft(page, lab)).dns).toEqual({ enabled: true, content: saved.dns.content });

  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await gear.click();
  await nameserver.fill("192.0.2.100");
  const previous = await getDraft(page, lab);
  const newer = "dns: {nameserver: [192.0.2.70]}";
  const changed = await page.request.patch(lab.origin + settings, {
    headers: lab.sourceHeaders,
    data: { version: previous.version, dns: { enabled: false, content: newer } },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  await button(dialog, "保存").click();
  await expect(dialog.getByRole("alert")).toContainText("草稿已");
  await expect(button(dialog, "保存")).toBeDisabled();
  await expect(nameserver).toHaveValue("192.0.2.100");
  await button(dialog, "取消").click();
  await gear.click();
  await expect(nameserver).toHaveValue("192.0.2.70");
  await button(dialog, "重置为默认值").click();
  await expect(nameserver).toHaveValue(/8\.8\.8\.8, https:/);
  await expect(listener).toHaveValue(":53");
  await button(dialog, "取消").click();
  expect((await getDraft(page, lab)).dns.content).toBe(newer);
});

test("DNS gear supports keyboard, cancel and separate saved drafts for two subscriptions", async ({
  page,
  lab,
  browserName,
  isMobile,
}, info) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  const first = await createProfile(
    page,
    lab,
    "DNS 订阅甲",
    "rules: ['DOMAIN,first.fixture.invalid,DIRECT', 'MATCH,DIRECT']",
  );
  const second = await createProfile(
    page,
    lab,
    "DNS 订阅乙",
    "rules: ['DOMAIN,second.fixture.invalid,DIRECT', 'MATCH,DIRECT']",
  );
  const activateFromPage = async (profile) => {
    await openPage(page, lab, "/profile");
    await button(page, profile.name).click();
    await expect.poll(async () => (await getDraft(page, lab)).profileId).toBe(profile.id);
    await openPage(page, lab, "/settings");
  };
  const saves = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url() === lab.origin + settings)
      saves.push(request.postDataJSON().dns);
  });
  const gear = button(page, "编辑 DNS 覆写");
  const toggle = page.getByRole("switch", { name: "DNS 覆写", exact: true });
  const dialog = page.getByRole("dialog", { name: "DNS 覆写", exact: true });
  const nameserver = dialog.getByRole("textbox", { name: "域名服务器", exact: true });

  await activateFromPage(first);
  const { next: tab } = controlTabKeys(browserName);
  await expect(gear).toBeEnabled();
  await page.getByRole("switch", { name: "局域网连接", exact: true }).focus();
  await page.keyboard.press(tab);
  await expect(gear).toBeFocused();
  await page.keyboard.press(tab);
  const help = button(page, "DNS 覆写说明");
  const hint = "DNS 覆写开关按订阅独立保存，仅对对应订阅生效。";
  await expect(help).toBeFocused();
  await expect(page.getByRole("tooltip").filter({ hasText: hint })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip").filter({ hasText: hint })).toBeHidden();
  await page.keyboard.press(tab === "Alt+Tab" ? "Alt+Shift+Tab" : "Shift+Tab");
  await expect(gear).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(nameserver).toHaveValue(/8\.8\.8\.8/);
  const horizontalOverflow = await dialog.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    const viewport = element.querySelector('[data-slot="scroll-area-viewport"]');
    return Math.max(
      -left,
      right - document.documentElement.clientWidth,
      viewport.scrollWidth - viewport.clientWidth,
    );
  });
  expect(horizontalOverflow).toBeLessThanOrEqual(1);
  await nameserver.fill("192.0.2.209");
  await button(dialog, "取消").click();
  await expect(dialog).toBeHidden();
  await expect(gear).toBeFocused();
  expect(saves).toHaveLength(0);
  expect((await getDraft(page, lab)).dns).toEqual({ enabled: false, content: "" });

  if (isMobile) await gear.tap();
  else await gear.click();
  await expect(nameserver).toHaveValue(/8\.8\.8\.8/);
  await nameserver.fill("192.0.2.210");
  await dialog.getByRole("switch", { name: "启用 DNS", exact: true }).click();
  await button(dialog, "保存").click();
  await expect(dialog).toBeHidden();
  await toggle.click();
  await expect(toggle).toBeChecked();
  const firstDraft = (await getDraft(page, lab)).dns;
  expect(firstDraft.content).toContain("192.0.2.210");

  await activateFromPage(second);
  await expect(toggle).not.toBeChecked();
  expect((await getDraft(page, lab)).dns).toEqual({ enabled: false, content: "" });
  await gear.click();
  await expect(nameserver).toHaveValue(/8\.8\.8\.8/);
  await nameserver.fill("192.0.2.211");
  await button(dialog, "保存").click();
  await expect(dialog).toBeHidden();
  const secondDraft = (await getDraft(page, lab)).dns;
  expect(secondDraft.enabled).toBe(false);
  expect(secondDraft.content).toContain("192.0.2.211");

  await activateFromPage(first);
  await expect(toggle).toBeChecked();
  expect((await getDraft(page, lab)).dns).toEqual(firstDraft);
  await gear.click();
  await expect(nameserver).toHaveValue("192.0.2.210");
  await button(dialog, "取消").click();
  await activateFromPage(second);
  await expect(toggle).not.toBeChecked();
  expect((await getDraft(page, lab)).dns).toEqual(secondDraft);
  await gear.click();
  await expect(nameserver).toHaveValue("192.0.2.211");
  await button(dialog, "取消").click();
  expect(saves).toHaveLength(3);
  await evidence(info, "dns-subscription-isolation", {
    viewport: page.viewportSize(),
    keyboardAndFocusReturn: true,
    cancelWrites: 0,
    perSubscriptionContent: true,
    perSubscriptionToggle: true,
    core: (await lab.engine("/version")).version,
  });
});

test("a DNS listener answers only after its subscription override is applied", async ({
  page,
  lab,
}) => {
  const profile = await activate(page, lab);
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const hostname = "listener.hoprism.test";
  const resolver = new Resolver({ timeout: 250, tries: 1 });
  resolver.setServers([address]);
  const lookup = () => resolver.resolve4(hostname).catch((error) => error.code);
  const content = [
    "dns:",
    "  enable: true",
    `  listen: ${address}`,
    "  enhanced-mode: redir-host",
    "  use-hosts: true",
    "  nameserver: [127.0.0.1]",
    "hosts:",
    `  ${hostname}: 192.0.2.123`,
  ].join("\n");
  const save = async (enabled) => {
    const { version } = await getDraft(page, lab);
    const response = await page.request.patch(lab.origin + settings, {
      headers: lab.sourceHeaders,
      data: { version, dns: { enabled, content }, confirmDnsPolicy: true },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const apply = async () => {
    const response = await lab.publish({ profile, group: "", hops: [] });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const inactive = await lookup();
  expect(["ECONNREFUSED", "ETIMEOUT"]).toContain(inactive);
  await save(true);
  expect(await lookup()).toBe(inactive);
  await apply();
  await expect.poll(lookup).toEqual(["192.0.2.123"]);
  const file = await page.request.get(`${lab.origin + backend}/export/config.yaml`, {
    headers: lab.sourceHeaders,
  });
  expect(file.ok(), await file.text()).toBe(true);
  expect(await file.text()).toContain(`listen: ${address}`);
  await save(false);
  expect(await lookup()).toEqual(["192.0.2.123"]);
  await apply();
  await expect.poll(lookup).toBe(inactive);
});

test("overlapping DNS rule-sets preserve the first match after publishing and reloading an export", async ({
  page,
  lab,
}, info) => {
  const resolvers = { Zeta: "name_error", Alpha: "refused" };
  const policy = (...groups) =>
    [
      "  nameserver-policy:",
      ...groups.map((group) => `    'rule-set:${group}': rcode://${resolvers[group]}`),
    ].join("\n");
  const document = [
    "dns:",
    "  enable: true",
    "  nameserver: [rcode://success]",
    policy("Zeta", "Alpha"),
    "rule-providers:",
    "  Zeta: {type: inline, behavior: domain, payload: ['+.overlap.test']}",
    "  Alpha: {type: inline, behavior: domain, payload: ['+.overlap.test']}",
    "rules: ['MATCH,DIRECT']",
  ].join("\n");
  const imported = await page.request.post(`${lab.origin + backend}/profiles`, {
    headers: lab.sourceHeaders,
    data: { name: "DNS 匹配顺序", url: "", override: "", interval: 0, content: document },
  });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { id } = await imported.json();
  let queryNumber = 0;
  const query = async () =>
    (await lab.engine(`/dns/query?name=case${++queryNumber}.overlap.test&type=A`)).Status;
  const rcodes = {};
  const verify = async (stage, expected) => {
    await expect
      .poll(async () => {
        rcodes[stage] = await query();
        return rcodes[stage];
      })
      .toBe(expected);
  };
  const applyAndExport = async (stage, expected) => {
    const applied = await lab.publish({ profile: id, group: "", hops: [] });
    expect(applied.ok(), await applied.text()).toBe(true);
    await verify(stage, expected);
    const file = await page.request.get(`${lab.origin + backend}/export/config.yaml`, {
      headers: lab.sourceHeaders,
    });
    expect(file.ok(), await file.text()).toBe(true);
    return file.text();
  };
  const original = await applyAndExport("initialPublication", 3);
  const { version } = await getDraft(page, lab);
  const reverse = await page.request.patch(lab.origin + settings, {
    headers: lab.sourceHeaders,
    data: {
      version,
      dns: { content: `dns:\n${policy("Alpha", "Zeta")}`, enabled: true },
      confirmDnsPolicy: true,
    },
  });
  expect(reverse.ok(), await reverse.text()).toBe(true);
  await verify("afterSavingOverride", 3);
  const overridden = await applyAndExport("overridePublication", 5);
  await lab.reloadEngine(original);
  await verify("reloadedOriginalExport", 3);
  await lab.reloadEngine(overridden);
  await verify("reloadedOverrideExport", 5);
  await evidence(info, "dns-policy-order", rcodes);
});
