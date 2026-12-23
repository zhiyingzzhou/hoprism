import { evidence, expect, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "An isolated Mihomo validates each active subscription");

test("the active subscription supplies real quota counters and switches without borrowing controller totals", async ({
  page,
  lab,
}, info) => {
  const cases = [
    {
      name: "Missing usage",
      header: "upload=0;total=1024",
      caption: "用量未提供 / 1 KB",
      metrics: ["未上报", /^1\s*KB$/],
      detail: "已用量未上报",
    },
    {
      name: "Missing cap",
      header: "upload=128;download=128",
      caption: "256 B / 总额度未提供",
      metrics: [/^256\s*B$/, "未上报"],
      detail: "总额度未上报",
    },
    {
      name: "Measured zero",
      header: "upload=0;download=0;total=1024",
      caption: "0 B / 1 KB",
      metrics: [/^0\s*B$/, /^1\s*KB$/],
      percent: 0,
    },
    {
      name: "Zero cap",
      header: "upload=0;download=0;total=0",
      caption: "0 B / 0 B",
      metrics: [/^0\s*B$/, /^0\s*B$/],
      detail: "—",
    },
    {
      name: "Over quota",
      header: "upload=1024;download=512;total=1024",
      caption: "1.5 KB / 1 KB",
      metrics: [/^1\.5\s*KB$/, /^1\s*KB$/],
      percent: 150,
    },
  ];
  for (const [index, entry] of cases.entries()) {
    const marker = `quota-${index}.fixture.invalid`;
    const feed = lab.publishSource(
      JSON.stringify({ rules: [`DOMAIN,${marker},DIRECT`, "MATCH,DIRECT"] }),
      200,
      { "Subscription-Userinfo": entry.header },
    );
    const created = await page.request.post(`${lab.origin}/api/backends/primary/profiles`, {
      headers: lab.sourceHeaders,
      data: { name: entry.name, url: feed.url, interval: 0, content: "", override: "" },
    });
    expect(created.status()).toBe(201);
    await openPage(page, lab, "/profile");
    const card = page
      .locator("[data-profile-id]")
      .filter({ has: page.getByRole("heading", { name: entry.name, exact: true }) });
    await expect(card.locator("dt")).toHaveText(["已用", "总量"]);
    await expect(card.locator("dd")).toHaveText(entry.metrics);
    const progress = card.getByRole("progressbar", { name: "订阅流量用量" });
    if (entry.percent === undefined) {
      await expect(progress).toHaveCount(0);
      await expect(card.getByText(entry.detail, { exact: true })).toBeVisible();
      await expect(card.locator(".bg-hatch")).toHaveCSS(
        "background-image",
        /^repeating-linear-gradient\(/,
      );
    } else {
      const percentText = `${entry.percent.toFixed(1)}%`;
      const visiblePercent = Math.min(entry.percent, 100);
      await expect(progress).toHaveAttribute("aria-valuenow", String(visiblePercent));
      await expect(progress).toHaveAttribute("aria-valuetext", percentText);
      await expect(progress).toHaveCSS("background-image", /^repeating-linear-gradient\(/);
      await expect(card.getByText(percentText, { exact: true })).toBeVisible();
      await expect
        .poll(
          () =>
            progress.evaluate((track, percent) => {
              const bounds = track.getBoundingClientRect();
              const fill = track
                .querySelector("[data-slot=progress-indicator]")
                .getBoundingClientRect();
              const painted = Math.max(
                0,
                Math.min(bounds.right, fill.right) - Math.max(bounds.left, fill.left),
              );
              return Math.abs(painted - (bounds.width * percent) / 100);
            }, visiblePercent),
          { message: "visible quota fill differs from the expected width in CSS pixels" },
        )
        .toBeLessThanOrEqual(1);
    }
    await card.getByRole("button", { name: entry.name, exact: true }).click();
    // Mihomo can expose the new rules before the panel has committed the active profile.
    await expect(card).toHaveAttribute("aria-current", "true");
    await expect.poll(async () => (await lab.engine("/rules")).rules[0].payload).toBe(marker);
    await openPage(page, lab, "/");
    const gauge = page.getByRole("region", { name: "订阅额度" });
    await expect(gauge).toContainText(entry.name);
    await expect(gauge).toContainText(entry.caption);
    if (entry.percent === undefined) {
      await expect(gauge.locator("[data-quota-arc]")).toHaveCount(0);
      await expect(gauge.locator(".quota-reading")).toContainText("—");
    } else {
      await expect(gauge.locator(".quota-reading")).toContainText(`${entry.percent}%`);
      await expect(gauge.locator("[data-quota-arc]")).toHaveAttribute(
        "stroke-dasharray",
        `${Math.min(entry.percent, 100)} 100`,
      );
    }
  }
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 900 });
  await openPage(page, lab, "/profile");
  const cards = page.locator("[data-profile-id]");
  await expect(cards).toHaveCount(cases.length);
  const cardHeights = await cards.evaluateAll((elements) =>
    elements.map((card) => card.getBoundingClientRect().height),
  );
  expect(new Set(cardHeights).size).toBe(1);
  await evidence(info, "subscription-quota", {
    core: (await lab.engine("/version")).version,
    checked: cases.map((entry) => entry.name),
    activeRulesReadBack: true,
    viewport: page.viewportSize(),
    cardHeights,
  });
});
