import { pick } from "./controls.mjs";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const transparent = "rgba(0, 0, 0, 0)";

async function capture(info, skin, theme, name, geometry) {
  await evidence(info, `spacing-${skin}-${theme}-${name}`, geometry);
}

async function noHorizontalOverflow(page, skin, theme) {
  await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  expect(
    await page.evaluate(() => {
      const region = document.querySelector(".page-scroll, .log-results, .rule-sheet");
      return Math.max(
        document.documentElement.scrollWidth - innerWidth,
        region ? region.scrollWidth - region.clientWidth : 0,
      );
    }),
  ).toBeLessThanOrEqual(1);
}

async function panelGaps(page) {
  return page
    .locator(
      '.settings-detail-page [data-slot="panel"], .settings-detail-page .surface-inset[data-slot="collapsible"]',
    )
    .evaluateAll((panels) => {
      const bounds = panels
        .filter((panel) => panel.getBoundingClientRect().height > 0)
        .map((panel) => panel.getBoundingClientRect());
      return bounds.slice(1).map((rect, i) => Math.round(rect.top - bounds[i].bottom));
    });
}

for (const skin of ["flow", "classic"]) {
  for (const theme of ["light", "dark"]) {
    test.describe(`${skin} ${theme}`, () => {
      test.beforeEach(async ({ page, lab }, info) => {
        if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 760 });
        await page.emulateMedia({ colorScheme: theme });
        expect(
          (await page.request.put(`${lab.origin}/api/settings`, { data: { skin, theme } })).ok(),
        ).toBe(true);
      });

      test("runtime cards have space and controls share the title inset", async ({
        page,
        lab,
      }, info) => {
        await openPage(page, lab, "/settings?tab=core");
        const runtime = page
          .locator('[data-slot="panel"]')
          .filter({ has: page.getByRole("heading", { name: "运行参数" }) });
        const mode = runtime.getByRole("combobox", { name: "运行模式" });
        const port = runtime.getByRole("spinbutton", { name: "混合代理端口" });
        const apply = runtime.getByRole("button", { name: "应用端口" });
        const maintenance = page.getByRole("heading", { name: "维护操作" });
        const actions = page
          .locator('[data-slot="panel"]')
          .filter({ has: maintenance })
          .getByRole("button");
        await expect(runtime.getByRole("switch", { name: "虚拟网卡模式" })).toBeVisible();
        await expect(actions.first()).toBeVisible();
        const gaps = await panelGaps(page);
        const [title, choice, field, submit, heading, action] = await Promise.all(
          [
            runtime.getByRole("heading", { name: "运行参数" }),
            mode,
            port,
            apply,
            maintenance,
            actions.first(),
          ].map((control) => control.boundingBox()),
        );
        const offsets = [
          choice.x - title.x,
          field.x - title.x,
          submit.x - title.x,
          action.x - heading.x,
        ];
        await capture(info, skin, theme, "core", { gaps, offsets });
        expect(gaps[0]).toBeGreaterThan(0);
        for (const offset of offsets) expect(Math.abs(offset)).toBeLessThanOrEqual(1);
        await noHorizontalOverflow(page, skin, theme);

        await expect(apply).toBeDisabled();
        await port.fill("65536");
        await expect(runtime.getByRole("alert")).toContainText("0–65535");
        await expect(apply).toBeDisabled();
        await port.fill("7891");
        await expect(apply).toBeEnabled();
        await port.fill("7890");
        await expect(apply).toBeDisabled();
      });

      test("backend controller, help and subscription blocks each have their own space", async ({
        page,
        lab,
      }, info) => {
        const help = page.getByRole("button", {
          name: "Docker 部署怎么填控制器地址？",
          exact: true,
        });
        const add = page.getByRole("button", { name: "添加后端", exact: true });
        const addDialog = page.getByRole("dialog", { name: "添加控制器" });
        const sources = page.getByRole("button", { name: "允许内网订阅源", exact: true });
        const openAdd = async () => {
          await add.click();
          await expect(addDialog).toBeVisible();
        };
        await openPage(page, lab, "/settings?tab=backends");
        await expect(
          page.getByRole("heading", { name: "Replay laboratory", exact: true }),
        ).toBeVisible();
        await expect(sources).toBeVisible();

        await expect(help).toHaveCount(0);
        const managedGaps = await panelGaps(page);
        expect(managedGaps[0]).toBeGreaterThan(0);
        await noHorizontalOverflow(page, skin, theme);
        await openAdd();
        const kindChoice = addDialog.getByRole("combobox", { name: "后端类型", exact: true });
        const nameInput = addDialog.getByRole("textbox", { name: "名称", exact: true });
        const moreOptions = addDialog.getByRole("button", { name: "更多选项", exact: true });
        await expect(kindChoice).toBeVisible();
        await expect(nameInput).toBeVisible();
        await expect(nameInput).toBeInViewport({ ratio: 1 });
        await pick(kindChoice, "dae");
        await expect(addDialog.getByLabel("dae 用户名")).toBeVisible();
        await expect(moreOptions).toHaveCount(0);
        await pick(kindChoice, "Honk");
        await expect(addDialog.getByLabel("dae 用户名")).toHaveCount(0);
        await expect(moreOptions).toHaveCount(0);
        await pick(kindChoice, "Mihomo");
        await expect(moreOptions).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(addDialog).toBeHidden();
        await capture(info, skin, theme, "backends-managed", {
          gaps: managedGaps,
          helpVisible: false,
          addOpened: true,
        });

        const smart = await lab.newReplayBackend();
        const name = "Smart laboratory";
        const registered = await page.request.post(`${lab.origin}/api/backends`, {
          data: { name, kind: "smart", url: smart.core.url, secret: smart.credential },
        });
        await expect(registered).toBeOK();
        await page.reload();
        const current = page.getByRole("combobox", { name: "当前后端" });
        await pick(current, name);
        await expect(current).toHaveText(name);
        await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();

        await expect(help).toBeVisible();
        await expect(sources).toBeVisible();
        const backendGaps = await panelGaps(page);
        const geometry = { gaps: backendGaps };
        expect(backendGaps[0]).toBeGreaterThan(0);
        expect(new Set(backendGaps).size).toBe(1);
        const helpText = page.getByText("已有 Mihomo 容器", { exact: true });
        await expect(help).toHaveAttribute("aria-expanded", "false");
        await help.click();
        await expect(help).toHaveAttribute("aria-expanded", "true");
        await expect(helpText).toBeVisible();
        await expect.poll(() => panelGaps(page)).toEqual(backendGaps);
        geometry.expandedHelpGaps = await panelGaps(page);
        await noHorizontalOverflow(page, skin, theme);
        await help.click();
        await expect(help).toHaveAttribute("aria-expanded", "false");
        await expect(helpText).toBeHidden();
        await capture(info, skin, theme, "backends", geometry);
        await noHorizontalOverflow(page, skin, theme);
        await openAdd();
      });

      test("logs keep a visible status without a line outside the list", async ({
        page,
        lab,
      }, info) => {
        await openPage(page, lab, "/logs");
        const status = page.locator(".logs-page .stream-info");
        await expect(status).toContainText("实时流已连接");
        await expect(page.locator("[data-log-id]").first()).toBeVisible();
        const geometry = await status.evaluate((element) => {
          const style = getComputedStyle(element);
          const root = element.closest(".logs-page");
          const toolbar = root.querySelector(".log-controls");
          const controls = toolbar.getBoundingClientRect();
          const viewport = root.querySelector(".stream-list");
          const list = viewport.getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          const card = element.closest(".log-results");
          const cardRect = card?.getBoundingClientRect();
          return {
            statusFitsResultsCard:
              !!cardRect &&
              rect.left >= cardRect.left &&
              rect.right <= cardRect.right &&
              rect.bottom <= cardRect.bottom,
            background: style.backgroundColor,
            borderTop: style.borderTopWidth,
            borderBottom: style.borderBottomWidth,
            shadow: style.boxShadow,
            controlsToStatus: Math.round(rect.top - controls.bottom),
            listToStatus: Math.round(rect.top - list.bottom),
            statusListLeftOffset: Math.round(rect.left - list.left),
          };
        });
        await capture(info, skin, theme, "logs", geometry);
        expect(geometry).toMatchObject({
          statusFitsResultsCard: true,
          background: transparent,
          shadow: "none",
          statusListLeftOffset: 0,
        });
        expect(geometry.controlsToStatus).toBeGreaterThan(0);
        expect(Math.abs(geometry.listToStatus)).toBeLessThanOrEqual(1);
        await noHorizontalOverflow(page, skin, theme);
        await page.getByRole("button", { name: "暂停", exact: true }).click();
        await expect(status).toContainText("显示已暂停");
        await page.getByRole("button", { name: "继续", exact: true }).click();
        await expect(status).toContainText("实时流已连接");
        await page.getByTestId("log-filter").fill("spacing check");
        lab.replay.sendLog("isolated spacing check");
        await expect(page.locator("[data-log-id]")).toHaveText([/isolated spacing check/]);
        await expect(status.getByTestId("log-count")).toContainText("1 条匹配");
      });

      test("rule hover and keyboard focus paint only the rounded row", async ({
        page,
        context,
        lab,
      }, info) => {
        await openPage(page, lab, "/rules");
        const row = page.locator("[data-rule-index]").first();
        await expect(row).toContainText("fixture.invalid");
        const button = row.getByRole("button", { name: "复制规则", exact: true });
        const line = page
          .locator("[data-rule-index].rule-line, [data-rule-index] .rule-line")
          .first();
        const colors = () =>
          line.evaluate(async (element) => {
            const inner = getComputedStyle(element),
              outer = getComputedStyle(element.parentElement);
            const tools = element.querySelector(".rule-row-tools");
            const target = [element, element.parentElement, tools];
            for (const item of target) getComputedStyle(item).backgroundColor;
            await Promise.allSettled(
              target.flatMap((item) => item.getAnimations().map((animation) => animation.finished)),
            );
            return {
              inner: inner.backgroundColor,
              innerRadius: Number.parseFloat(inner.borderTopLeftRadius),
              outer: outer.backgroundColor,
              outerRadius: Number.parseFloat(outer.borderTopLeftRadius),
              outerOverflow: outer.overflow,
              toolsOpacity: getComputedStyle(tools).opacity,
            };
          });
        const resting = await colors();
        if (info.project.name === "desktop") await line.hover();
        else await button.focus();
        const interactive = await colors();
        await capture(info, skin, theme, "rules", { resting, interactive });
        expect(interactive.inner).not.toBe(resting.inner);
        expect(interactive.innerRadius).toBeGreaterThan(0);
        expect(interactive).toMatchObject({ outer: transparent, toolsOpacity: "1" });
        if (info.project.name === "desktop") {
          await page.mouse.move(0, 0);
          await button.focus();
          expect(await colors()).toEqual(interactive);
        }
        await noHorizontalOverflow(page, skin, theme);
        await context.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: lab.origin,
        });
        await button.click();
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toContain("fixture.invalid");
      });

      test("subscription input stays transparent when resting, focused, or filled", async ({
        page,
        lab,
      }, info) => {
        await openPage(page, lab, "/profiles");
        const input = page.getByRole("textbox", { name: "订阅文件链接", exact: true });
        const submit = page.getByRole("button", { name: "导入", exact: true });
        await expect(input).toBeVisible();
        await expect(submit).toBeDisabled();
        const colors = () =>
          input.evaluate(async (element) => {
            const inner = getComputedStyle(element),
              outer = getComputedStyle(element.parentElement);
            const target = [element, element.parentElement];
            for (const item of target) getComputedStyle(item).backgroundColor;
            await Promise.allSettled(
              target.flatMap((item) => item.getAnimations().map((animation) => animation.finished)),
            );
            return {
              inner: inner.backgroundColor,
              innerImage: inner.backgroundImage,
              border: inner.borderLeftWidth,
              shadow: inner.boxShadow,
              outlineColor: inner.outlineColor,
              outlineStyle: inner.outlineStyle,
              outer: outer.backgroundColor,
              outerOutline: outer.outlineWidth,
              outerOutlineColor: outer.outlineColor,
              outerOutlineStyle: outer.outlineStyle,
              outerShadow: outer.boxShadow,
              outerGap: outer.columnGap,
              outerRadius: Number.parseFloat(outer.borderTopLeftRadius),
            };
          });
        const resting = await colors();
        await input.focus();
        await input.fill("https://subscriptions.fixture.invalid/demo.yaml");
        await expect(submit).toBeEnabled();
        const focused = await colors();
        await input.blur();
        await capture(info, skin, theme, "profiles", { resting, focused });
        for (const style of [resting, focused]) {
          expect(style).toMatchObject({ inner: transparent, innerImage: "none", border: "0px" });
          expect(style).toMatchObject({ outerShadow: "none", outerGap: "4px" });
          expect(style.outer).not.toBe(transparent);
          expect(style.outerRadius).toBeGreaterThan(0);
        }
        await expect(submit).toHaveCSS("box-shadow", "none");
        const proxy = page.locator(".profile-import-field label").filter({ hasText: "走代理" });
        await expect(proxy).toHaveCSS("background-color", transparent);
        if (info.project.name === "desktop") {
          await proxy.hover();
          await expect(proxy).toHaveCSS("background-color", transparent);
        }
        await proxy.click();
        await expect(proxy.getByRole("checkbox")).toBeChecked();
        await expect(proxy).toHaveCSS("background-color", transparent);
        await expect(proxy).toHaveCSS("box-shadow", "none");
        expect(resting.outerOutlineStyle).toBe("none");
        expect(focused.outerOutlineStyle).toBe("solid");
        expect(parseFloat(focused.outerOutline)).toBeGreaterThan(0);
        expect(focused.outerOutlineColor).not.toBe(transparent);
        expect(focused.shadow).toBe("none");
        expect(focused.outlineStyle === "none" || focused.outlineColor === transparent).toBe(true);
        await page
          .locator(".profile-import-field")
          .getByRole("button", { name: "清除", exact: true })
          .click();
        await expect(input).toHaveValue("");
        await expect(submit).toBeDisabled();
        await noHorizontalOverflow(page, skin, theme);
      });
    });
  }
}
