import { once } from "node:events";
import http from "node:http";
import { expect, fillFirstControllerUrl, openPage, test } from "./fixture.mjs";

const BASELINE_YAML = [
  "mode: rule",
  "mixed-port: 7890",
  "allow-lan: false",
  'secret: "baseline-secret"',
  "rules:",
  "  - MATCH,DIRECT",
  "",
].join("\n");

async function startMihomoMock(secret) {
  let activeConfig = {
    mode: "rule",
    "mixed-port": 7890,
    "allow-lan": false,
    "log-level": "info",
    tun: { enable: false },
  };
  let proxies = {
    DIRECT: { type: "Direct", id: "boot-direct" },
    REJECT: { type: "Reject" },
  };
  let rules = [{ type: "Match", payload: "", proxy: "DIRECT", extra: { disabled: false } }];

  const resetToBaseline = () => {
    activeConfig = {
      mode: "rule",
      "mixed-port": 7890,
      "allow-lan": false,
      "log-level": "info",
      tun: { enable: false },
    };
    proxies = {
      DIRECT: { type: "Direct", id: `boot-${Date.now()}` },
      REJECT: { type: "Reject" },
    };
    rules = [{ type: "Match", payload: "", proxy: "DIRECT", extra: { disabled: false } }];
  };

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, "http://127.0.0.1");
    if (req.headers.authorization !== `Bearer ${secret}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "unauthorized" }));
      return;
    }
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.method === "GET" && parsed.pathname === "/version") {
      return send(200, { meta: true, version: "v1.19.33" });
    }
    if (req.method === "GET" && parsed.pathname === "/configs") {
      return send(200, activeConfig);
    }
    if (req.method === "GET" && parsed.pathname === "/proxies") {
      return send(200, { proxies });
    }
    if (req.method === "GET" && parsed.pathname === "/rules") {
      return send(200, { rules });
    }
    if (req.method === "PUT" && parsed.pathname === "/configs") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (!body.payload || parsed.searchParams.get("force") !== "true") {
            return send(400, { message: "bad payload" });
          }
          // Apply candidate rules & groups from the published YAML.
          activeConfig = { ...activeConfig, mode: "rule", "mixed-port": 7890, "allow-lan": false };
          proxies = {
            DIRECT: { type: "Direct", id: `pub-${Date.now()}` },
            REJECT: { type: "Reject" },
            Team: { type: "Selector", all: ["DIRECT", "REJECT"], now: "DIRECT" },
            GLOBAL: { type: "Selector", all: ["Team", "DIRECT"], now: "Team" },
          };
          rules = [{ type: "Match", payload: "", proxy: "Team", extra: { disabled: false } }];
          return send(204);
        } catch {
          return send(400, { message: "invalid json" });
        }
      });
      return;
    }
    return send(404, { message: "not found" });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    resetToBaseline,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

test.describe("baseline registration, revert recovery, and auto-restore setting", () => {
  test.use({ freshWorkspace: true });

  test("registers baseline on Profiles, restores after revert, and toggles auto-restore without re-entering secret", async ({
    page,
    lab,
  }) => {
    const secret = "baseline-secret";
    const core = await startMihomoMock(secret);
    try {
      await openPage(page, lab, "/");
      await expect(page.getByRole("heading", { name: "连接第一个内核" })).toBeVisible();

      await page.getByLabel("名称").fill("伴生测试节点");
      await fillFirstControllerUrl(page, core.url);
      await page.getByLabel("控制密钥").fill(secret);
      await page.getByRole("button", { name: "连接并进入面板" }).click();
      await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();

      const stateURL = `${lab.origin}/api/backends/primary/state`;
      const initialBackends = await (await page.request.get(`${lab.origin}/api/backends`)).json();
      const sourceVersion = initialBackends[0].sourceVersion;
      const profileResp = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
        headers: { "X-Hoprism-Source": sourceVersion },
        data: {
          name: "测试发布订阅",
          url: "",
          interval: 0,
          override: "",
          content:
            "proxy-groups:\n  - name: Team\n    type: select\n    proxies: [DIRECT, REJECT]\nrules:\n  - MATCH,Team\n",
        },
      });
      expect(profileResp.status(), await profileResp.text()).toBe(201);

      await openPage(page, lab, "/profile");
      await expect(page.getByRole("button", { name: "当前配置" })).toBeVisible();
      await expect(page.getByRole("button", { name: "登记启动配置" })).toHaveCount(0);
      // Clicking a profile card on a minimal Mihomo core auto-bootstraps baseline and activates in one click.
      await page.getByRole("button", { name: "测试发布订阅", exact: true }).click();
      await expect
        .poll(async () => (await (await page.request.get(stateURL)).json()).hasBaseline)
        .toBe(true);
      await expect
        .poll(async () => (await (await page.request.get(stateURL)).json()).syncStatus)
        .toBe("in-sync");

      // Simulate Mihomo container restarting back to its startup config.yaml.
      core.resetToBaseline();
      await page.getByRole("button", { name: "重新核对" }).click();
      await expect(page.locator(".profile-library-note")).toContainText(
        "当前内核配置与面板记录不一致。内核已回退到启动基线，可安全恢复上次发布。",
      );

      // Verify manual BaselineDialog update and docker-compose.mihomo.yml template notice.
      await page
        .locator(".profile-library-note")
        .getByRole("button", { name: "更新启动基线" })
        .click();
      const dialog = page.getByRole("dialog", { name: "更新启动基线" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "填入官方最小模板" }).click();
      await expect(dialog.getByText("docker-compose.mihomo.yml")).toBeVisible();
      await dialog.getByLabel("启动配置 YAML（config.yaml）").fill(BASELINE_YAML);
      await dialog.getByRole("button", { name: "保存启动配置" }).click();
      await expect(page.getByText("启动配置已保存，未下发内核")).toBeVisible();

      await page.getByRole("button", { name: "恢复上次发布" }).click();
      await expect(page.getByText("已恢复上次发布的配置")).toBeVisible();
      await expect
        .poll(async () => (await (await page.request.get(stateURL)).json()).syncStatus)
        .toBe("in-sync");

      // Newly added Mihomo backends default to auto-restore on restart; toggle it off and back on.
      await openPage(page, lab, "/settings?tab=backends");
      await expect(page.getByText("重启自动恢复")).toBeVisible();
      await page.getByRole("button", { name: "编辑", exact: true }).click();
      const editDialog = page.getByRole("dialog", { name: "编辑控制器" });
      await editDialog.getByRole("button", { name: "更多选项" }).click();
      const autoRestoreCheckbox = editDialog.getByRole("checkbox", {
        name: "内核重启后自动恢复上次配置",
      });
      await expect(autoRestoreCheckbox).toBeChecked();
      await autoRestoreCheckbox.click();
      await editDialog.getByRole("button", { name: "保存后端" }).click();

      await expect(page.getByText("后端设置已保存")).toBeVisible();
      await expect(page.getByText("重启自动恢复")).toHaveCount(0);
      const backendsAfterOff = await (await page.request.get(`${lab.origin}/api/backends`)).json();
      expect(Boolean(backendsAfterOff[0].autoRestoreOnRestart)).toBe(false);

      await page.getByRole("button", { name: "编辑", exact: true }).click();
      const reopenDialog = page.getByRole("dialog", { name: "编辑控制器" });
      await reopenDialog.getByRole("button", { name: "更多选项" }).click();
      await reopenDialog.getByRole("checkbox", { name: "内核重启后自动恢复上次配置" }).click();
      await reopenDialog.getByRole("button", { name: "保存后端" }).click();

      await expect(page.getByText("后端设置已保存")).toBeVisible();
      await expect(page.getByText("重启自动恢复")).toBeVisible();
      const backends = await (await page.request.get(`${lab.origin}/api/backends`)).json();
      expect(backends[0].autoRestoreOnRestart).toBe(true);
    } finally {
      await core.close();
    }
  });
});
