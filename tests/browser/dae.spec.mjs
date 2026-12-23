import { randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { answer, pick } from "./controls.mjs";
import { evidence, expect, test } from "./fixture.mjs";

async function openDae() {
  const token = randomBytes(20).toString("hex"),
    sockets = new Set(),
    ledger = {
      selection: "entry",
      reloads: 0,
      polls: 0,
      queries: [],
      saves: 0,
      logs: 0,
    };
  const source = {
    id: "source-main",
    path: "main.dae",
    kind: "main",
    content_sha256: "rev-1",
    content: "global {}",
    writable: true,
  };
  const resources = Object.fromEntries(
    [
      "groups",
      "runtime",
      "logs",
      "dns_query",
      "reload",
      "operations",
      "providers",
      "config",
      "config_validate",
    ].map((key) => [key, { available: true }]),
  );
  Object.assign(resources.groups, { selection: true });
  Object.assign(resources.config, { writable: true, create: false });
  resources.config_validate.modes = ["syntax"];
  resources.providers.can_refresh = false;
  resources.providers.can_manage = false;
  const group = {
    id: "work-group",
    name: "现场策略组",
    policy: { native: "fixed" },
    config_revision: "1",
    members: [
      { id: "entry", name: "第一入口" },
      { id: "backup", name: "第二入口" },
    ],
    capabilities: { can_select: true, mutable_config: [] },
  };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1"),
      json = (value, status = 200) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(value));
      };
    if (request.headers.authorization !== `Bearer ${token}`) {
      json({ error: "unauthorized" }, 401);
      return;
    }
    if (url.pathname === "/api/v1/logs") {
      ledger.logs++;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write('id: 9\nevent: log\ndata: {"level":"warn","message":"dae 记录确认"}\n\n');
      return;
    }
    const buffers = [];
    for await (const buffer of request) buffers.push(buffer);
    const body = buffers.length ? JSON.parse(Buffer.concat(buffers)) : null;
    const task = () => json({ operation_id: "native-j1", status: "queued" }, 202);
    switch (`${request.method} ${url.pathname}`) {
      case "GET /api/v1/capabilities":
        json({ resources });
        return;
      case "GET /api/v1/version":
        json({ engine: { name: "dae", version: "native-protocol-fixture" } });
        return;
      case "GET /api/v1/groups":
        json([{ ...group, member_count: 2 }]);
        return;
      case "GET /api/v1/groups/work-group":
        json({
          ...group,
          runtime: {
            selection: {
              tcp: { member_id: ledger.selection },
              udp: { member_id: ledger.selection },
            },
          },
        });
        return;
      case "PUT /api/v1/groups/work-group/selection":
        if (
          body.network !== "both" ||
          !group.members.some((member) => member.id === body.member_id)
        ) {
          json({}, 422);
          return;
        }
        ledger.selection = body.member_id;
        json({ member_id: ledger.selection, network: body.network });
        return;
      case "GET /api/v1/providers":
        json({
          providers: [
            {
              id: "first",
              name: "只读提供者",
              kind: "subscription",
              status: "ok",
              node_count: 2,
            },
          ],
          next_cursor: null,
        });
        return;
      case "GET /api/v1/providers/first":
        json({ id: "first", name: "只读提供者", node_count: 2 });
        return;
      case "GET /api/v1/runtime":
        json({
          lifecycle: { state: "running" },
          traffic: { connections: { total: 2 } },
          datapath: { kind: "fixture" },
          generation: { active_id: "r1" },
        });
        return;
      case "POST /api/v1/operations/reload":
        ledger.reloads++;
        ledger.polls = 0;
        task();
        return;
      case "GET /api/v1/operations/native-j1":
        ledger.polls++;
        json({
          operation_id: "native-j1",
          status: ledger.polls === 1 ? "running" : "succeeded",
          result: { generation: "r2" },
        });
        return;
      case "POST /api/v1/dns/query":
        ledger.queries.push(body);
        json({
          domain: body.domain,
          results: [{ answers: [{ data: "192.0.2.11" }] }],
        });
        return;
      case "GET /api/v1/config":
        json({
          generation_id: "g1",
          revision: source.content_sha256,
          sources: [source],
          secrets_redacted: true,
        });
        return;
      case "GET /api/v1/config/sources/source-main":
        json(source);
        return;
      case "POST /api/v1/config/validate":
        json({
          valid: body.mode === "syntax" && body.sources[0].content === "global { log_level: info }",
          diagnostics: [],
        });
        return;
      case "PUT /api/v1/config/sources/source-main":
        if (request.headers["if-match"] !== `"${source.content_sha256}"`) {
          json({}, 412);
          return;
        }
        source.content_sha256 = "rev-2";
        source.content = body.content;
        ledger.saves++;
        ledger.polls = 0;
        task();
        return;
      default:
        json({ message: "unexpected native route" }, 404);
    }
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    ledger,
    source,
    async close() {
      for (const socket of sockets) socket.destroy();
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}

test("native dae capabilities, member selection, 202 polling, DNS, SSE and revisioned source save", async ({
  lab,
  page,
}, info) => {
  const dae = await openDae(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  try {
    expect(
      (
        await page.request.post(`${lab.origin}/api/backends`, {
          data: {
            name: "Native laboratory",
            kind: "dae",
            url: dae.url,
            secret: dae.token,
          },
        })
      ).status(),
    ).toBe(204);
    await page.goto(`${lab.origin}/proxies`);
    await pick(page.getByLabel("当前后端"), "Native laboratory");
    await page.getByRole("button", { name: /现场策略组/ }).click();
    const detail = page.getByRole("dialog");
    await pick(detail.getByLabel("组成员"), "第二入口");
    await detail.getByRole("button", { name: "选择成员" }).click();
    await expect.poll(() => dae.ledger.selection).toBe("backup");
    await detail
      .getByRole("button", { name: /close|关闭/i })
      .last()
      .click();
    await page.getByRole("button", { name: "提供者", exact: true }).click();
    await page.getByRole("button", { name: /只读提供者/ }).click();
    await expect(detail.getByRole("button", { name: "更新提供者" })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "删除项目" })).toHaveCount(0);
    await detail
      .getByRole("button", { name: /close|关闭/i })
      .last()
      .click();
    await page.goto(`${lab.origin}/`);
    await page.getByRole("button", { name: "重载配置" }).click();
    await answer(page, true);
    await expect(page.getByText(/任务 native-j1 · succeeded/)).toBeVisible();
    expect(dae.ledger.reloads).toBe(1);
    expect(dae.ledger.polls).toBe(2);
    await page.goto(`${lab.origin}/logs?tab=dns`);
    await page.getByLabel("域名", { exact: true }).fill("route.example");
    await pick(page.getByLabel("记录类型"), "AAAA");
    await pick(page.getByLabel("缓存行为"), "绕过缓存");
    await page.getByRole("button", { name: "查询 DNS" }).click();
    await expect(page.getByText(/192\.0\.2\.11/)).toBeVisible();
    expect(dae.ledger.queries).toEqual([
      { domain: "route.example", type: ["AAAA"], cache_mode: "bypass" },
    ]);
    await page.getByRole("button", { name: "实时日志", exact: true }).click();
    await expect(page.getByText("dae 记录确认")).toBeVisible();
    expect(dae.ledger.logs).toBe(1);
    await page.goto(`${lab.origin}/?tab=config`);
    await page.getByLabel("配置内容", { exact: true }).fill("global { log_level: info }");
    await page.getByRole("button", { name: "语法校验" }).click();
    await expect(page.getByLabel("配置操作结果")).toContainText('"valid": true');
    await page.getByRole("button", { name: "按此版本保存" }).click();
    await answer(page, true);
    await expect.poll(() => dae.ledger.saves).toBe(1);
    await expect(page.getByLabel("配置操作结果")).toContainText("succeeded");
    await page.reload();
    await expect(page.getByLabel("配置内容", { exact: true })).toHaveValue(
      "global { log_level: info }",
    );
    await expect(page.getByRole("button", { name: "新建配置源" })).toHaveCount(0);
    expect(errors).toEqual([]);
    await evidence(info, "dae-protocol", {
      fixture: "native HTTP/SSE replay, not a live dae engine",
      selected: dae.ledger.selection,
      reloads: dae.ledger.reloads,
      queries: dae.ledger.queries.length,
      saves: dae.ledger.saves,
      logs: dae.ledger.logs,
      pageErrors: errors,
    });
  } finally {
    await dae.close();
  }
});
