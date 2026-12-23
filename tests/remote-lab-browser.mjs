import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { pick } from "./browser/controls.mjs";
import { openPanel, openProfiles } from "./remote-lab/panel.mjs";
import { twoTabPublish } from "./remote-lab-race.mjs";

const spec = process.env.HOPRISM_LAB_SPEC
  ? JSON.parse(await readFile(process.env.HOPRISM_LAB_SPEC, "utf8"))
  : null;
if (spec) assert.match(spec.project, /^hoprism-verify-/);
const output = spec
  ? spec.output
  : fileURLToPath(new URL("../.artifacts/remote-lab/", import.meta.url));
const ports = spec ? spec.ports : { panel: 18870, recovery: 18873, zashboard: 18871, c: 19293 };
const address = (name) => {
  assert.ok(
    Number.isInteger(ports[name]) && ports[name] > 0 && ports[name] <= 65535,
    `Invalid lab port: ${name}`,
  );
  return `http://127.0.0.1:${ports[name]}`;
};
const mode = process.argv[2];
assert.ok(
  ["import", "export", "recover", "zashboard", "race"].includes(mode),
  "Unknown lab browser scenario",
);
const browser = await chromium.launch({ channel: "chromium", args: ["--no-proxy-server"] });
const context = await browser.newContext({
  viewport: { width: 1376, height: 920 },
  locale: "zh-CN",
  ...(mode === "race" ? { serviceWorkers: "block" } : {}),
});
const page = await context.newPage();
const observed = new Set();
page.on("response", (response) => {
  const { port, pathname } = new URL(response.url());
  if (port === String(ports.c) && response.ok()) observed.add(pathname);
});

const adminCreds = { username: "admin", password: "TestAdminPassword123!" };
async function loginBrowser(targetOrigin) {
  const response = await context.request.post(`${targetOrigin}/api/auth/login`, {
    headers: { "X-Hoprism-Request": "1" },
    data: adminCreds,
  });
  assert.equal(response.status(), 204, `Browser login failed on ${targetOrigin}`);
}

try {
  if (mode === "race") {
    await loginBrowser(address("panel"));
    await writeFile(
      join(output, "race.json"),
      JSON.stringify(await twoTabPublish(context, page, address("panel")), null, 2),
    );
  } else if (mode === "import") {
    await loginBrowser(address("panel"));
    const { selection } = await openProfiles(page, address("panel"));
    const workMenu = page.getByRole("button", { name: "工作订阅 菜单" });
    await expect(workMenu).toBeVisible();
    await pick(selection, "Lab B");
    await expect(selection).toHaveText("Lab B");
    await expect(page.getByRole("heading", { name: "还没有订阅" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    await expect(workMenu).toHaveCount(0);
    await page
      .getByLabel("订阅文件链接")
      .fill("http://fixture:8000/travel.yaml?case=first-browser-import");
    const [result] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/profiles"),
      ),
      page.getByRole("button", { name: "导入", exact: true }).click(),
    ]);
    assert.equal(result.status(), 201);
    const imported = await result.json();
    await expect(page.getByRole("button", { name: `${imported.name} 菜单` })).toBeVisible();
    await pick(selection, "Lab A");
    await expect(selection).toHaveText("Lab A");
    await expect(workMenu).toBeVisible();
    await expect(page.getByRole("button", { name: `${imported.name} 菜单` })).toHaveCount(0);
  } else if (mode === "export") {
    await loginBrowser(address("panel"));
    const backup = page.getByRole("button", { name: "备份设置", exact: true });
    await openPanel(backup, `${address("panel")}/settings`);
    await backup.click();
    const button = page.getByRole("button", { name: "导出当前实例配置", exact: true });
    await expect(button).toBeVisible();
    await page.screenshot({ path: join(output, "settings-export.png") });
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    assert.equal(download.suggestedFilename(), "config.yaml");
    const target = join(output, "destination/config.yaml");
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await download.saveAs(target);
    assert.equal(await download.failure(), null);
  } else if (mode === "recover") {
    await loginBrowser(address("recovery"));
    const restore = page.getByRole("button", { name: "恢复面板备份", exact: true });
    await openPanel(restore, `${address("recovery")}/`);
    await restore.click();
    const dialog = page.getByRole("dialog", { name: "恢复面板备份" });
    await dialog
      .getByLabel("SQLite 或加密 .hprm 完整备份")
      .setInputFiles(join(output, "recovery.sqlite"));
    await dialog.getByRole("button", { name: "恢复", exact: true }).click();
    const confirmation = page.getByRole("alertdialog");
    await confirmation.getByRole("button", { name: "确认", exact: true }).click();
    const overview = page.getByRole("button", { name: "首页设置", exact: true });
    const usernameInput = page.locator('input[name="username"]');
    await expect(overview.or(usernameInput)).toBeVisible({ timeout: 25_000 });
    if (await usernameInput.isVisible()) {
      await loginBrowser(address("recovery"));
      await openPanel(overview);
    }
    await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
    await page.screenshot({ path: join(output, "cold-panel-recovered.png") });
  } else {
    const url = `${address("zashboard")}/?hostname=127.0.0.1&port=${ports.c}&secret=lab-portable-a&label=Lab-C#/proxies`;
    await page.goto(url);
    await expect(page.getByText("Lab Route", { exact: true }).first()).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.getByText("Manual", { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: join(output, "zashboard-proxies.png") });
    await page.goto(`${address("zashboard")}/#/rules`);
    await expect(page.getByText("work.test", { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: join(output, "zashboard-rules.png") });
    assert.ok(
      observed.has("/proxies") && observed.has("/rules"),
      "zashboard must query C directly",
    );
    await writeFile(
      join(output, "zashboard.json"),
      JSON.stringify({ version: "3.30.0", core: "C", responses: [...observed].sort() }, null, 2),
    );
  }
  console.log(`PASS browser/${mode}`);
} finally {
  await browser.close();
}
