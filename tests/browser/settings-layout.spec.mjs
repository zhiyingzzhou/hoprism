import { readFile } from "node:fs/promises";
import { answer, pick } from "./controls.mjs";
import { expect, openPage, test } from "./fixture.mjs";

const corners = [
  ["右上角", "top-right"],
  ["左上角", "top-left"],
  ["右下角", "bottom-right"],
  ["左下角", "bottom-left"],
];
const pauseLabel = "窗口失焦时暂停绘制首页流量图";

async function openAppearance(page, lab) {
  await openPage(page, lab, "/settings");
  await page.getByRole("button", { name: "界面设置", exact: true }).click();
  return page.getByRole("dialog", { name: "界面设置" });
}

async function expectCorner(notice, corner) {
  await expect(notice).toBeVisible();
  const { toolbarBottom, ...edges } = await notice.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      top: box.top,
      left: box.left,
      bottom: innerHeight - box.bottom,
      right: innerWidth - box.right,
      toolbarBottom: document.querySelector(".page-head").getBoundingClientRect().bottom,
    };
  });
  for (const edge of Object.values(edges)) expect(edge).toBeGreaterThanOrEqual(0);
  for (const edge of corner.split("-"))
    expect(edges[edge]).toBeCloseTo(edge === "top" ? toolbarBottom + 8 : 20, 0);
}

test("all four notification positions apply to panel and subscription notices and survive reload", async ({
  page,
  lab,
}) => {
  const dialog = await openAppearance(page, lab);
  const select = dialog.getByRole("combobox", { name: "通知位置" });
  await expect(select).toHaveText("右上角");
  await page.route("**/api/settings", (route) =>
    route.request().method() === "PATCH" &&
    Object.hasOwn(route.request().postDataJSON(), "enable_memory_usage")
      ? route.fulfill({ status: 503, json: { message: "测试写入失败" } })
      : route.continue(),
  );
  for (const [label, position] of corners) {
    if (position !== "top-right") {
      await pick(select, label);
      await expect(select).toHaveText(label);
    }
    await dialog.getByRole("switch", { name: "内核占用" }).click();
    const notice = page.getByRole("alert").filter({ hasText: "测试写入失败" });
    await expectCorner(notice, position);
    await notice.getByRole("button", { name: "关闭通知" }).click();
  }
  await page.reload();
  await page.getByRole("button", { name: "界面设置", exact: true }).click();
  await expect(select).toHaveText("左下角");
  await openPage(page, lab, "/profile");
  const address = page.getByRole("textbox", { name: "订阅文件链接" });
  await address.fill("invalid");
  await address.press("Enter");
  await expectCorner(page.getByRole("alert").filter({ hasText: "无效的订阅链接" }), "bottom-left");
});

test("exported settings restore the notification corner and chart pause preference", async ({
  page,
  lab,
}) => {
  const settings = `${lab.origin}/api/settings`;
  const values = { notice_position: "bottom-right", pause_render_traffic_stats_on_blur: true };
  expect((await page.request.patch(settings, { data: values })).ok()).toBe(true);
  await openPage(page, lab, "/settings?tab=preferences");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出设置" }).click();
  const buffer = await readFile(await (await download).path());
  expect(JSON.parse(buffer)).toMatchObject(values);
  expect((await page.request.put(settings, { data: {} })).ok()).toBe(true);
  await page.reload();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "导入设置", exact: true }).click();
  await (await chooser).setFiles({ name: "settings.json", mimeType: "application/json", buffer });
  await answer(page, true);
  await expect(page.locator("html")).toHaveAttribute(
    "data-notice-position",
    values.notice_position,
  );
  await expect.poll(async () => (await page.request.get(settings)).json()).toMatchObject(values);
});

for (const pauseOnBlur of [false, true]) {
  test(`visible, unfocused home chart ${pauseOnBlur ? "pauses by default until refocus" : "continues painting when pause is disabled"} while sampling`, async ({
    page,
    lab,
  }) => {
    const dialog = await openAppearance(page, lab);
    const toggle = dialog.getByRole("switch", { name: pauseLabel });
    await expect(toggle).toBeChecked();
    if (!pauseOnBlur) {
      await toggle.click();
      await expect(toggle).not.toBeChecked();
    }
    let stream;
    await page.routeWebSocket(
      (url) => url.pathname.endsWith("/stream/traffic"),
      (socket) => {
        stream = socket;
      },
    );
    await page.addInitScript(() => {
      const original = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function (...args) {
        if (this.canvas.closest(".home-traffic-chart")) {
          this.canvas.paintedSamples ??= [];
          this.canvas.paintedSamples.push(this.canvas.getAttribute("aria-label"));
        }
        return original.apply(this, args);
      };
    });
    await openPage(page, lab, "/");
    await expect.poll(() => Boolean(stream)).toBe(true);
    const sample = (up) => stream.send(JSON.stringify({ up, down: 0 }));
    sample(1024);
    const canvas = page.locator(".home-traffic-chart canvas");
    await expect(canvas).toHaveAccessibleName(/最近 1 次流量采样/);
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    const paints = () => canvas.evaluate((element) => element.paintedSamples ?? []);
    await expect.poll(async () => (await paints()).at(-1)).toMatch(/最近 1 次流量采样/);
    const before = await canvas.evaluate(async (element) => {
      // The initial ResizeObserver callback schedules a second paint, even after the first sample.
      await new Promise((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          requestAnimationFrame(resolve);
        });
        observer.observe(element);
      });
      window.dispatchEvent(new FocusEvent("blur"));
      return { count: element.paintedSamples.length, visibility: document.visibilityState };
    });
    expect(before.visibility).toBe("visible");
    sample(2048);
    await expect(canvas).toHaveAccessibleName(/最近 2 次流量采样/);
    sample(3072);
    await expect(canvas).toHaveAccessibleName(/最近 3 次流量采样/);
    await expect(page.locator('[data-traffic-metric="UPLOAD"]')).toContainText("3.0");
    if (pauseOnBlur) {
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      expect(await paints()).toHaveLength(before.count);
      await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
      await expect.poll(async () => (await paints()).at(before.count)).toMatch(/最近 3 次流量采样/);
    } else {
      await expect.poll(async () => (await paints()).at(-1)).toMatch(/最近 3 次流量采样/);
    }
  });
}
