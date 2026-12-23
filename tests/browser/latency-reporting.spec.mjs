import { once } from "node:events";
import http from "node:http";
import { setExpanded } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("zero history, fast 503 and a mixed group never become false timeouts or duplicate errors", async ({
  page,
  lab,
}, info) => {
  lab.replay.proxies["Replay A"].history = [{ time: "2026-10-01", delay: 0 }];
  lab.replay.probes.set("Replay A", [503, { message: "An error occurred in the delay test" }]);
  await openPage(page, lab, "/proxies");
  const group = page.locator('[data-proxy-header="LAB"]');
  await setExpanded(group.getByRole("button", { name: "LAB", exact: true }));
  const first = page.getByRole("button", { name: "测试 Replay A", exact: true }),
    second = page.getByRole("button", { name: "测试 Replay B", exact: true });
  await expect(first).toHaveText("失败");
  await expect(second).toHaveText("检测");
  await first.hover();
  await expect(page.getByRole("tooltip")).toContainText("历史");
  await first.click();
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText("HTTP 503");
  await expect(first).toHaveAttribute("data-tooltip-content", /HTTP 503/);
  await group.getByRole("button", { name: "延迟测试", exact: true }).click();
  await expect(second).toHaveText("27");
  await expect(first).toHaveText("失败");
  await expect(page.getByRole("alert")).toContainText("1/2 个节点测速成功，1 个失败，0 个超时");
  await evidence(info, "latency-ui", {
    historyZero: "failed/unknown cause",
    upstream503: "failed",
    noticesPerFailure: 1,
    mixed: { measured: 1, failed: 1, timeout: 0 },
  });
});

test("delay-sorted nodes stay frozen during single-node and in-flight group tests, re-sort on demand or batch completion", async ({
  page,
  lab,
}) => {
  const entries = [
    ["Node A", 60],
    ["Node B", 70],
    ["Node C", 80],
    ["Node D", 90],
    ["Node E", 100],
    ["Node F", 110],
  ];
  for (const [name, delay] of entries) {
    lab.replay.proxies[name] = {
      name,
      type: "Shadowsocks",
      history: [{ time: "2026-10-01", delay }],
    };
  }
  lab.replay.proxies.LAB = {
    ...lab.replay.proxies.LAB,
    all: entries.map(([name]) => name),
    now: "Node A",
  };
  let stage = "single-a";
  const pendingA = Promise.withResolvers();
  let pendingB = Promise.withResolvers();
  const startedA = Promise.withResolvers();
  let startedB = Promise.withResolvers();
  await page.route("**/backends/*/core", async (route) => {
    const req = route.request().postDataJSON();
    if (req?.op !== "delay") return route.continue();
    if (stage === "single-a" && req.name === "Node A") {
      startedA.resolve();
      await pendingA.promise;
      return route.fulfill({ json: { delay: 180 } });
    }
    if (stage === "single-b" && req.name === "Node B") {
      return route.fulfill({ json: { delay: 72 } });
    }
    if (stage === "group") {
      if (req.name === "Node B") {
        startedB.resolve();
        await pendingB.promise;
        return route.fulfill({ json: { delay: 75 } });
      }
      if (req.name === "Node F") {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return route.fulfill({ json: { delay: 20 } });
      }
      const fallback = entries.find(([name]) => name === req.name)?.[1] ?? 100;
      return route.fulfill({ json: { delay: fallback } });
    }
    return route.continue();
  });
  try {
    await openPage(page, lab, "/proxies");
    const group = page.locator('[data-proxy-header="LAB"]');
    await setExpanded(group.getByRole("button", { name: "LAB", exact: true }));
    await group.getByRole("button", { name: "默认排序", exact: true }).click();
    await expect(group.getByRole("button", { name: "按延迟排序", exact: true })).toBeVisible();

    const memberOrder = () =>
      page
        .locator('[data-group="LAB"] [data-member]')
        .evaluateAll((items) => items.map((item) => item.dataset.member));
    const resortButton = group.getByRole("button", { name: "按最新延迟重新排序", exact: true });
    const initialOrder = entries.map(([name]) => name);
    await expect.poll(memberOrder).toEqual(initialOrder);
    await expect(resortButton).toHaveCount(0);

    // 1. Single-node test on Node A (60 -> 180): stays in place during and after test, no global lock, no success toast.
    const testA = page.getByRole("button", { name: "测试 Node A", exact: true });
    const testB = page.getByRole("button", { name: "测试 Node B", exact: true });
    await testA.click();
    await startedA.promise;
    await expect(testA.getByRole("status")).toBeVisible();
    await expect(testB).toBeEnabled();
    await expect.poll(memberOrder).toEqual(initialOrder);
    await expect(resortButton).toHaveCount(0);

    pendingA.resolve();
    await expect(testA).toHaveText("180");
    await expect.poll(memberOrder).toEqual(initialOrder);
    await expect(page.getByText("延迟测试完成", { exact: true })).toHaveCount(0);
    await expect(resortButton).toBeVisible();

    // 2. Manual re-sort moves Node A to the end and clears the stale indicator.
    await resortButton.click();
    const afterResortOrder = ["Node B", "Node C", "Node D", "Node E", "Node F", "Node A"];
    await expect.poll(memberOrder).toEqual(afterResortOrder);
    await expect(resortButton).toHaveCount(0);

    // 3. Single-node test preserving order (Node B: 70 -> 72) does NOT show re-sort button.
    stage = "single-b";
    await testB.click();
    await expect(testB).toHaveText("72");
    await expect.poll(memberOrder).toEqual(afterResortOrder);
    await expect(resortButton).toHaveCount(0);

    // 4. Group latency test keeps order frozen mid-batch and re-sorts once upon completion.
    stage = "group";
    startedB = Promise.withResolvers();
    pendingB = Promise.withResolvers();
    const testF = page.getByRole("button", { name: "测试 Node F", exact: true });
    await group.getByRole("button", { name: "延迟测试", exact: true }).click();
    await startedB.promise;
    await expect(testF).toHaveText("20");
    await expect.poll(memberOrder).toEqual(afterResortOrder);
    await expect(resortButton).toHaveCount(0);

    pendingB.resolve();
    await expect(page.getByText("延迟测试完成", { exact: true })).toBeVisible();
    await expect
      .poll(memberOrder)
      .toEqual(["Node F", "Node A", "Node B", "Node C", "Node D", "Node E"]);
    await expect(resortButton).toHaveCount(0);
  } finally {
    pendingA.resolve();
    pendingB.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test.describe("a real kernel distinguishes delay failures", () => {
  test.use({ realEngine: true, groupEngine: true });
  test.skip(!process.env.MIHOMO_BIN, "requires the matching mihomo binary");
  test("204 yields milliseconds, an immediate reset yields 503, and a silent target reaches the deadline", async ({
    page,
    lab,
  }, info) => {
    const server = http.createServer((req, res) => {
      if (req.url === "/reset") req.socket.destroy();
      else if (req.url !== "/silent") res.writeHead(204).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const results = {};
      for (const suffix of ["ok", "reset", "silent"]) {
        const start = Date.now();
        const res = await page.request.post(`${lab.origin}/api/backends/primary/core`, {
          data: {
            op: "delay",
            name: "DIRECT",
            query: { url: `http://127.0.0.1:${server.address().port}/${suffix}`, timeout: "500" },
          },
        });
        const data = await res.json();
        results[suffix] = {
          status: res.status(),
          elapsedMs: Date.now() - start,
          delay: data.delay,
          reason: data.controller?.reason,
        };
      }
      expect(results.ok.delay).toBeGreaterThan(0);
      expect(results.reset).toMatchObject({ status: 503, reason: "probe_failed" });
      expect(results.silent).toMatchObject({ status: 504, reason: "probe_timeout" });
      expect(results.silent.elapsedMs).toBeGreaterThanOrEqual(490);
      await evidence(info, "real-probe-categories", results);
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });
});
