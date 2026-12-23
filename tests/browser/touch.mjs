import { expect } from "@playwright/test";

export async function swipeTouch(session, locator, dx, dy = 0, cancel = false) {
  let box;
  await expect(async () => {
    await locator.scrollIntoViewIfNeeded();
    box = await locator.boundingBox();
    expect(box, `${locator} at ${locator.page().url()}`).not.toBeNull();
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
  }).toPass({ timeout: 5000 });
  const left = box.x + Math.min(box.width / 2, 28),
    top = box.y + Math.min(box.height / 2, 14);
  const point = (step) => ({
    x: left + (dx * step) / 6,
    y: top + (dy * step) / 6,
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [point(0)],
  });
  for (let step = 1; step <= 6; step++)
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [point(step)],
    });
  await session.send("Input.dispatchTouchEvent", {
    type: cancel ? "touchCancel" : "touchEnd",
    touchPoints: [],
  });
}
