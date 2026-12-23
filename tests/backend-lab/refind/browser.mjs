import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { chromium, expect } from "@playwright/test";
import { answer, pick, setExpanded } from "../../browser/controls.mjs";
import { address, container, labController, run } from "../client.mjs";
import { panel } from "../controllers.mjs";

const { backend, core } = await labController("refind");
const [origin, direct, egress] = await Promise.all(["origin", "refind", "egress"].map(address));
const preferencesURL = `${panel}/api/settings`;
const [settings, inventory] = await Promise.all([
  fetch(preferencesURL),
  fetch(`${panel}/api/backends`),
]);
assert.ok(settings.ok);
assert.ok(inventory.ok);
const generation = inventory.headers.get("x-hoprism-generation");
assert.ok(generation);
const originalOptions = (await settings.json()).ruleOptions;
const optionChanges = new Set();
const group = "Lab Route";
const payload = "domain=origin";
const marker = randomUUID();
const active = async () => (await core("connections")).connections ?? [];
const readRule = async () => {
  const matching = (await core("rules")).rules.filter(
    (rule) => rule.payload === payload && rule.proxy === "route(Lab Route)",
  );
  assert.equal(matching.length, 1);
  return matching[0];
};
const savedRule = await readRule();
assert.ok(savedRule.uuid);
const ruleState = async () => {
  const rule = await readRule();
  assert.equal(rule.uuid, savedRule.uuid, "测试期间规则配置已更换");
  return rule.disabled === true;
};
const savedMode = (await core("config")).mode;
const selected = async () => (await core("group", { name: group })).now;
const savedSelection = await selected();
assert.equal((await active()).length, 0, "请在 reF1nd 实验实例空闲时运行");

async function probe(label, expectedPeer, host = "origin", path = "probe") {
  const id = `${marker}-${label}`;
  const { stdout } = await run("curl", [
    "-fsS",
    "--noproxy",
    "",
    "--max-time",
    "7",
    "--proxy",
    "http://127.0.0.1:19905",
    `http://${host}:8000/${path}/${id}`,
  ]);
  assert.deepEqual(JSON.parse(stdout), { marker: id, peer: expectedPeer });
}

async function restoreOptions() {
  if (!optionChanges.size) return;
  const current = await fetch(preferencesURL);
  assert.ok(current.ok);
  const options = (await current.json()).ruleOptions ?? {};
  const restore =
    originalOptions === undefined && Object.keys(options).every((key) => optionChanges.has(key))
      ? null
      : Object.fromEntries([...optionChanges].map((key) => [key, originalOptions?.[key] ?? null]));
  const result = await fetch(preferencesURL, {
    method: "PATCH",
    headers: {
      "X-Hoprism-Request": "1",
      "Content-Type": "application/json",
      "X-Hoprism-Generation": generation,
    },
    body: JSON.stringify({ ruleOptions: restore }),
  });
  assert.equal(result.status, 204);
  const restored = (await (await fetch(preferencesURL)).json()).ruleOptions;
  for (const key of optionChanges) assert.equal(restored?.[key], originalOptions?.[key]);
}

const browser = await chromium.launch({ channel: "chromium", args: ["--no-proxy-server"] });
try {
  if (savedMode !== "Rule") await core("patch", { body: { mode: "Rule" } });
  if (savedRule.disabled) await core("toggleRule", { name: savedRule.uuid });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${panel}/proxies`);
  const picker = page.getByRole("combobox", { name: "当前后端" });
  await pick(picker, backend.name);
  await expect(picker).toHaveText(backend.name);
  await setExpanded(
    page
      .locator(`[data-proxy-header="${group}"]`)
      .getByRole("button", { name: group, exact: true }),
  );
  const member = page.locator(`[data-group="${group}"] [data-member="Lab Egress"]`);
  if ((await member.getAttribute("aria-pressed")) !== "true") await member.click();
  await expect.poll(selected).toBe("Lab Egress");
  await probe("enabled", egress);

  await page.goto(`${panel}/rules`);
  await expect(picker).toHaveText(backend.name);
  await page.getByRole("button", { name: "规则设置" }).click();
  const options = page.getByRole("dialog", { name: "规则设置" });
  for (const [key, label, desired] of [
    ["cards", "卡片视图", false],
    ["details", "详细列表（命中统计与操作）", true],
    ["disconnect", "停用时断开命中该规则的连接", true],
  ]) {
    const checkbox = options.getByRole("checkbox", { name: label });
    if ((await checkbox.isChecked()) === desired) continue;
    optionChanges.add(key);
    const saved = page.waitForResponse(
      (response) => response.url() === preferencesURL && response.request().method() === "PATCH",
    );
    await checkbox.setChecked(desired);
    assert.equal((await saved).status(), 204);
    await expect(checkbox).toBeEnabled();
  }
  await options.getByRole("button", { name: "关闭", exact: true }).click();
  const row = page
    .locator("[data-rule-index]")
    .filter({ has: page.getByText(payload, { exact: true }) });
  const disable = row.getByRole("button", { name: "停用", exact: true });
  await expect(disable).toBeEnabled();

  const target = run("docker", [
    "exec",
    container("origin"),
    "python",
    "-c",
    `
import http.client, sys
client = http.client.HTTPConnection("refind", 7890, timeout=7)
client.connect()
print(client.sock.getsockname()[1], flush=True)
client.request("GET", "http://origin:8000/hold/" + sys.argv[1], headers={"Host": "origin:8000"})
try:
    response = client.getresponse()
    response.read()
    print(response.status)
except http.client.RemoteDisconnected:
    print("EOF")
`,
    marker,
  ]);
  const lines = createInterface({ input: target.child.stdout });
  const bystander = probe("bystander", direct, container("origin"), "hold");
  const completed = Promise.allSettled([target, bystander]);
  try {
    const [sourcePort] = await once(lines, "line", { signal: AbortSignal.timeout(5000) });
    const signature = `${savedRule.payload} => ${savedRule.proxy}`;
    const targetConnections = async () =>
      (await active()).filter((record) => record.rule === signature);
    const ownConnection = async () =>
      (await targetConnections()).find(
        (record) =>
          record.metadata.sourceIP === origin && String(record.metadata.sourcePort) === sourcePort,
      );
    await expect.poll(ownConnection, { timeout: 1500, intervals: [20, 40, 60] }).toBeTruthy();
    const matching = await targetConnections();
    assert.equal(matching.length, 1, "规则还命中了其他连接");
    assert.equal(matching[0].metadata.sourceIP, origin);
    assert.equal(String(matching[0].metadata.sourcePort), sourcePort);
    assert.deepEqual(matching[0].chains, ["Lab Egress", group]);
    assert.equal(matching[0].rulePayload, "");
    await disable.click();
    await answer(page, true);
    await expect(row.getByRole("button", { name: "启用", exact: true })).toBeEnabled();
    assert.equal(await ruleState(), true);
    await probe("disabled", direct);
    const [interrupted, untouched] = await completed;
    if (interrupted.status === "rejected") throw interrupted.reason;
    if (untouched.status === "rejected") throw untouched.reason;
    assert.match(interrupted.value.stdout.trim().split("\n")[1], /^(502|EOF)$/);
    assert.ok(!(await active()).some((item) => item.id === matching[0].id));
  } finally {
    lines.close();
    await completed;
  }
  await row.getByRole("button", { name: "启用", exact: true }).click();
  await expect(disable).toBeEnabled();
  assert.equal(await ruleState(), false);
  await probe("reenabled", egress);
} finally {
  try {
    if ((await ruleState()) !== Boolean(savedRule.disabled))
      await core("toggleRule", { name: savedRule.uuid });
    if ((await selected()) !== savedSelection)
      await core("select", { name: group, body: { name: savedSelection } });
    if ((await core("config")).mode !== savedMode)
      await core("patch", { body: { mode: savedMode } });
    assert.deepEqual(
      [await ruleState(), await selected(), (await core("config")).mode],
      [Boolean(savedRule.disabled), savedSelection, savedMode],
    );
  } finally {
    try {
      await restoreOptions();
    } finally {
      await browser.close();
    }
  }
}
console.log(
  `reF1nd 切换规则后的出口为 ${egress} → ${direct} → ${egress}。命中连接已中断，旁路连接完成，面板和内核设置已恢复。`,
);
