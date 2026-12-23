import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { chromium, expect } from "@playwright/test";
import { answer, pick } from "../../browser/controls.mjs";
import { address, container, labController, run } from "../client.mjs";
import { panel } from "../controllers.mjs";

assert.equal(process.argv.length, 2, "Usage: node tests/backend-lab/smart/browser.mjs");
const { backend, base, core, controllerURL } = await labController("smart");
const [origin, egress] = await Promise.all(["origin", "egress"].map(address));
const group = "Lab Route";
const readSelection = async () => (await core("group", { name: group })).now;
const savedSelection = await readSelection();
const initialMode = (await core("config")).mode;
assert.equal(initialMode, "rule", "请先在 Smart 实验面板切回规则模式");
const { version } = await core("version");
const browser = await chromium.launch({ channel: "chromium", args: ["--no-proxy-server"] });
const report = {
  startedAt: new Date().toISOString(),
  panel,
  chromium: browser.version(),
  backend: { kind: backend.kind, name: backend.name, controllerURL, version },
  group: { name: group, before: savedSelection },
  mode: { before: initialMode },
  proxies: {},
};

try {
  if (savedSelection !== "Ranked") await core("select", { name: group, body: { name: "Ranked" } });
  assert.equal(await readSelection(), "Ranked");
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7_000);
  await page.goto(`${panel}/connections`);
  const picker = page.getByRole("combobox", { name: "当前后端" });
  await pick(picker, backend.name);
  await expect(picker).toHaveText(backend.name);
  await expect(page.getByText("实时流已连接", { exact: true })).toBeAttached();

  const tunnel = run("docker", [
    "exec",
    container("origin"),
    "python",
    "-c",
    `
from http.client import HTTPConnection
client = HTTPConnection("smart", 7890, timeout=15)
client.set_tunnel("origin", 8000)
client.connect()
print(client.sock.getsockname()[1], flush=True)
try:
    if client.sock.recv(1):
        raise RuntimeError("Unexpected data on idle HTTP CONNECT tunnel")
except ConnectionResetError:
    pass
print("closed")
`,
  ]);
  const completion = Promise.allSettled([tunnel]);
  const lines = createInterface({ input: tunnel.child.stdout });
  try {
    const [sourcePort] = await once(lines, "line", { signal: AbortSignal.timeout(6000) });
    const findTunnel = async () =>
      (await core("connections")).connections?.find(
        (record) =>
          record.metadata.sourceIP === origin && String(record.metadata.sourcePort) === sourcePort,
      );
    await expect.poll(findTunnel).toBeTruthy();
    const record = await findTunnel();
    assert.equal(record.rulePayload, "origin");
    assert.equal(record.metadata.smartBlock, "normal");
    assert.deepEqual(record.chains.slice(1), ["Ranked", group]);
    report.tunnel = {
      source: `${origin}:${sourcePort}`,
      chains: record.chains,
      rule: record.rulePayload,
    };
    await page.locator(`[data-connection-id="${record.id}"]`).click();
    const detail = page.getByRole("dialog", { name: "连接详情", exact: true });
    const feedback = detail.getByRole("button", { name: "Smart 降权", exact: true });
    await feedback.click();
    await expect(page.getByRole("alertdialog")).toContainText("降低节点权重");
    await answer(page, false);
    assert.equal((await findTunnel())?.id, record.id);
    report.cancelled = { tunnelStillOpen: true };
    const accepted = page.waitForResponse(
      (response) =>
        response.url() === `${base}/core` && response.request().postDataJSON()?.op === "block",
    );
    await feedback.click();
    await answer(page, true);
    const response = await accepted;
    assert.equal(response.status(), 200);
    assert.equal(response.request().postDataJSON().name, record.id);
    const [result] = await completion;
    if (result.status === "rejected") throw result.reason;
    assert.equal(result.value.stdout.trim().split("\n")[1], "closed");
    await expect.poll(findTunnel).toBeUndefined();
    report.confirmed = {
      status: response.status(),
      operation: "block",
      ownTunnelOnly: true,
      clientClosed: true,
      absentInCore: true,
    };
  } finally {
    lines.close();
    await completion;
  }

  for (const [protocol, option] of Object.entries({
    http: "--proxy",
    socks5: "--socks5-hostname",
  })) {
    const marker = `smart-${randomUUID()}`;
    const { stdout } = await run("curl", [
      "-fsS",
      "--noproxy",
      "",
      "--max-time",
      "7",
      "--write-out",
      "\n%{http_code}",
      option,
      "127.0.0.1:19904",
      `http://origin:8000/probe/${marker}`,
    ]);
    const separator = stdout.lastIndexOf("\n");
    const status = Number(stdout.slice(separator + 1));
    const probe = JSON.parse(stdout.slice(0, separator));
    assert.equal(status, 200);
    assert.deepEqual(probe, { marker, peer: egress });
    report.proxies[protocol] = { status, ...probe };
  }
} finally {
  try {
    if ((await readSelection()) !== savedSelection)
      await core("select", { name: group, body: { name: savedSelection } });
    report.group.after = await readSelection();
    report.mode.after = (await core("config")).mode;
    assert.equal(report.group.after, savedSelection);
    assert.equal(report.mode.after, initialMode);
  } finally {
    await browser.close();
  }
}
console.log(
  `Smart 降权取消后连接仍在，确认后目标隧道断开。后续 HTTP、SOCKS5 请求均经 ${egress}，实验组已恢复。`,
);
