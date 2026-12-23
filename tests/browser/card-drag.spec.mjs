import { setTimeout as delay } from "node:timers/promises";
import { evidence, expect, openPage, test } from "./fixture.mjs";

test("a card field can be dragged to another line and is rendered there after reload", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/connections");
  await expect(page.getByTestId("connection-count")).toHaveAttribute("data-count", "10000");
  await page.getByRole("button", { name: "更多连接操作" }).click();
  await page.getByRole("menuitem", { name: "分组卡片" }).click();
  await page.getByRole("button", { name: "卡片设置", exact: true }).click();
  const rows = page.locator(".layout-line"),
    source = rows.nth(1).getByRole("button", { name: "拖动来源" }),
    target = rows.first().getByRole("button", { name: "拖动主机" });
  await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const start = await source.boundingBox(),
    end = await target.boundingBox();
  const from = { x: start.x + start.width / 2, y: start.y + start.height / 2 },
    to = { x: end.x + end.width / 2, y: end.y + end.height / 2 };
  if (info.project.name === "desktop") {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y - 8, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 16 });
    await page.mouse.up();
  } else {
    const session = await page.context().newCDPSession(page),
      touch = (type, point) =>
        session.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: point ? [{ id: 2, ...point, radiusX: 2, radiusY: 2, force: 1 }] : [],
        });
    try {
      await touch("touchStart", from);
      await delay(185);
      for (let step = 1; step <= 12; step++) {
        await touch("touchMove", {
          x: from.x + ((to.x - from.x) * step) / 12,
          y: from.y + ((to.y - from.y) * step) / 12,
        });
        await delay(25);
      }
      await touch("touchEnd");
    } finally {
      await session.detach();
    }
  }
  await expect(rows.first().getByRole("button", { name: "拖动来源" })).toBeVisible();
  await expect(rows.nth(1).getByRole("button", { name: "拖动来源" })).toHaveCount(0);
  await page.reload();
  const card = page.locator("[data-connection-id]").first(),
    line = card.locator(":scope > span").first();
  await expect(line.locator('[data-tooltip-content="来源"]')).toBeVisible();
  await expect(line.locator('[data-tooltip-content="主机"]')).toBeVisible();
  await evidence(info, "card-drag", {
    gesture: info.project.name === "desktop" ? "mouse" : "touch",
    field: "source",
    fromLine: 2,
    toLine: 1,
    actualCardAfterReload: true,
  });
});
