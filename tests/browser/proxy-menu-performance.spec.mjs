import { createHash } from "node:crypto";
import { arch, cpus, platform, release } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { evidence, expect, openPage, test } from "./fixture.mjs";

const groupCount = 96,
  memberCount = 4_000,
  warmupPairs = 4,
  samplePairs = 40;
const budgetMs = 200,
  groupMountBudget = 45,
  memberMountBudget = 150;
const firstGroup = "Group 000",
  lastGroup = "Group 095",
  lastMember = "Member 3999";
const panelSelector = '[aria-label="搜索与显示选项"]';
const filterSelector = 'input[aria-label="筛选节点或代理组"]';
const groupSelector = "[data-proxy-header]",
  memberSelector = "[data-member]";
const scrollSelector = ".proxy-list-scroll";
const reads = new Set(["config", "group", "proxies", "providers", "version"]);
const probes = new Set(["delay", "groupDelay", "providerDelay", "testProvider", "weights"]);
const readMethods = new Set(["GET", "HEAD", "OPTIONS"]);

function seed(proxies) {
  delete proxies.LAB;
  const names = Array.from(
    { length: memberCount },
    (_, index) => `Member ${String(index).padStart(4, "0")}`,
  );
  for (const name of names) proxies[name] = { name, type: "Direct", alive: true, history: [] };
  for (let index = 0; index < groupCount; index++) {
    const name = `Group ${String(index).padStart(3, "0")}`;
    const all = index === 0 ? names : names.slice((index - 1) * 40, index * 40);
    proxies[name] = { name, type: "Selector", all, now: all.at(-1) };
  }
  proxies.GLOBAL = { ...proxies.GLOBAL, all: [firstGroup, "DIRECT"], now: firstGroup };
}

async function measureToggle(trigger, expanded, touch) {
  const page = trigger.page();
  await trigger.evaluate(
    (button, { expanded, panelSelector, filterSelector }) => {
      window.hoprismMenuPaint = new Promise((resolve) => {
        let frame, timer;
        const finish = (result) => {
          cancelAnimationFrame(frame);
          clearTimeout(timer);
          document.removeEventListener("click", click, true);
          resolve(result);
        };
        function click(event) {
          if (!event.composedPath().includes(button)) return;
          document.removeEventListener("click", click, true);
          if (!event.isTrusted) return finish({ error: "Expected a trusted browser click" });
          let readyLastFrame = false;
          const observe = () => {
            const panel = document.querySelector(panelSelector);
            const filter = document.querySelector(filterSelector);
            const box = filter?.getBoundingClientRect();
            const ready =
              button.getAttribute("aria-expanded") === String(expanded) &&
              (expanded
                ? panel?.contains(filter) &&
                  box?.width > 0 &&
                  box?.height > 0 &&
                  getComputedStyle(filter).visibility === "visible"
                : !panel && !filter);
            if (ready && readyLastFrame) return finish({ ms: performance.now() - event.timeStamp });
            readyLastFrame = ready;
            frame = requestAnimationFrame(observe);
          };
          frame = requestAnimationFrame(observe);
        }
        document.addEventListener("click", click, true);
        timer = setTimeout(
          () => finish({ error: `Timed out waiting for menu expanded=${expanded}` }),
          5_000,
        );
      });
    },
    { expanded, panelSelector, filterSelector },
  );
  if (touch) await trigger.tap();
  else await trigger.click();
  const result = await page.evaluate(() => window.hoprismMenuPaint);
  expect(result.error).toBeUndefined();
  return result.ms;
}

const probePath = /\/(?:delay|healthcheck|weights)(?:\/|$)/i;
const isProbe = (request) => probes.has(request.op) || probePath.test(request.path);
const isWrite = (request) =>
  !readMethods.has(request.method) && !reads.has(request.op) && !probes.has(request.op);
const stats = (samples) => {
  const ordered = samples.toSorted((left, right) => left - right);
  const percentile = (fraction) => +ordered[Math.ceil(ordered.length * fraction) - 1].toFixed(2);
  return {
    samples: ordered.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    maxMs: percentile(1),
  };
};

test("4k proxy members: trusted menu toggles paint without persistence, requests or unbounded list mounts", async ({
  page,
  browser,
  lab,
  hasTouch,
}, info) => {
  seed(lab.replay.proxies);
  const pageErrors = [],
    apiRequests = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    const { origin, pathname: path } = new URL(request.url());
    if (origin !== lab.origin || !path.startsWith("/api/")) return;
    const method = request.method();
    const op = method === "POST" && path.endsWith("/core") ? request.postDataJSON()?.op : undefined;
    apiRequests.push({ method, path, op });
  });
  await openPage(page, lab, "/proxies");
  const trigger = page.getByRole("button", { name: "显示选项", exact: true });
  const group = page.locator(`[data-proxy-header="${firstGroup}"]`);
  const current = page.locator(`[data-group="${firstGroup}"] [data-member="${lastMember}"]`);
  const scroller = page.locator(scrollSelector);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(panelSelector)).toHaveCount(0);
  await expect(page.locator(filterSelector)).toHaveCount(0);
  await expect(group.locator(".proxy-count")).toHaveText(String(memberCount));
  await group.getByRole("button", { name: "当前节点", exact: true }).click();
  await expect(current).toBeFocused();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(1_000);
  await scroller.evaluate(
    async (element, { groupSelector, memberSelector, firstGroup, lastMember }) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const writes = [];
      for (const method of ["setItem", "removeItem", "clear"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (...args) {
          writes.push({ method, key: args[0] ?? null });
          return original.apply(this, args);
        };
      }
      const storage = () =>
        [localStorage, sessionStorage].map((store) => JSON.stringify(Object.entries(store).sort()));
      window.hoprismMenuRun = {
        scroller: element,
        group: element.querySelector(`${groupSelector}[data-proxy-header="${firstGroup}"]`),
        member: element.querySelector(`${memberSelector}[data-member="${lastMember}"]`),
        storage,
        beforeStorage: storage(),
        writes,
        beforeScroll: element.scrollTop,
      };
    },
    { groupSelector, memberSelector, firstGroup, lastMember },
  );

  const firstRequest = apiRequests.length;
  const baseline = new Map(lab.replay.requests);
  const warmup = { open: [], close: [] },
    samples = { open: [], close: [] },
    observations = [];
  for (let pair = 0; pair < warmupPairs + samplePairs; pair++) {
    for (const expanded of [true, false]) {
      const ms = await measureToggle(trigger, expanded, hasTouch);
      const state = expanded ? "open" : "close";
      const series = pair < warmupPairs ? warmup : samples;
      series[state].push(+ms.toFixed(2));
      observations.push(
        await page.evaluate(
          ({
            state,
            scrollSelector,
            groupSelector,
            memberSelector,
            panelSelector,
            filterSelector,
          }) => {
            const run = window.hoprismMenuRun;
            const currentScroller = document.querySelector(scrollSelector);
            const groups = currentScroller.querySelectorAll(groupSelector).length;
            const members = currentScroller.querySelectorAll(memberSelector).length;
            return {
              state,
              groups,
              members,
              sameScroller: currentScroller === run.scroller,
              sameAnchors: !!(run.group?.isConnected && run.member?.isConnected),
              scrollShiftPx: Math.abs(currentScroller.scrollTop - run.beforeScroll),
              panels: document.querySelectorAll(panelSelector).length,
              searchInputs: document.querySelectorAll(filterSelector).length,
            };
          },
          { state, scrollSelector, groupSelector, memberSelector, panelSelector, filterSelector },
        ),
      );
    }
    await delay([17, 43, 29, 61][pair % 4]);
  }
  await delay(500);
  const windowRequests = apiRequests.slice(firstRequest);
  const apiWrites = windowRequests.filter(isWrite),
    browserProbes = apiRequests.filter(isProbe);
  const replayTraffic = Array.from(lab.replay.requests, ([key, total]) => ({
    key,
    count: total - (baseline.get(key) ?? 0),
  })).filter((item) => item.count);
  const controllerProbes = Array.from(lab.replay.requests).filter(([key]) => probePath.test(key));
  const local = await page.evaluate(() => {
    const { writes, storage, beforeStorage, beforeScroll } = window.hoprismMenuRun;
    return {
      writes,
      unchanged: storage().every((state, index) => state === beforeStorage[index]),
      beforeScroll,
    };
  });
  const timing = { open: stats(samples.open), close: stats(samples.close) };
  const mounted = Object.fromEntries(
    ["open", "close"].map((state) => {
      const rows = observations.filter((row) => row.state === state);
      return [
        state,
        {
          groupHeadersMin: Math.min(...rows.map((row) => row.groups)),
          groupHeadersMax: Math.max(...rows.map((row) => row.groups)),
          membersMin: Math.min(...rows.map((row) => row.members)),
          membersMax: Math.max(...rows.map((row) => row.members)),
        },
      ];
    }),
  );
  const jump = page.getByRole("button", { name: `定位代理组 ${lastGroup}`, exact: true });
  if (hasTouch) await jump.tap();
  else {
    await page.getByRole("button", { name: "按首字母 G 定位", exact: true }).click();
    await page.getByRole("menuitem", { name: `定位代理组 ${lastGroup}`, exact: true }).click();
  }
  await expect(page.locator(`[data-proxy-header="${lastGroup}"]`)).toBeInViewport();
  const lastGroupMounts = await scroller.locator(groupSelector).count();
  await evidence(info, "proxy-menu-performance", {
    fixture: {
      groups: groupCount,
      uniqueMembers: memberCount,
      expandedGroup: firstGroup,
      expandedGroupMembers: memberCount,
      otherGroupMembers: 40,
      locatedMember: lastMember,
    },
    environment: {
      browser: browser.version(),
      engine: browser.browserType().name(),
      viewport: page.viewportSize(),
      os: `${platform()}/${arch()} ${release()}`,
      cpu: cpus()[0]?.model,
      node: process.version,
      indexSha256: createHash("sha256").update(lab.distIndex).digest("hex"),
    },
    method: `Trusted ${hasTouch ? "touch-generated click" : "mouse click"} event timestamp to two consecutive rAF checks of the requested state; the latter follows a rendering opportunity, not compositor presentation. Empty search, virtual list scrolled to selected last member.`,
    warmupPairs,
    samplePairs,
    budgetMs,
    timing,
    warmupMs: warmup,
    samplesMs: samples,
    mounted,
    virtualList: {
      sameScroller: observations.every((row) => row.sameScroller),
      sameAnchors: observations.every((row) => row.sameAnchors),
      initialScrollPx: local.beforeScroll,
      maxScrollShiftPx: Math.max(...observations.map((row) => row.scrollShiftPx)),
      groupMountBudget,
      memberMountBudget,
      lastGroup,
      lastGroupMounts,
    },
    closedDom: observations
      .filter((row) => row.state === "close")
      .every((row) => row.panels === 0 && row.searchInputs === 0),
    apiWrites,
    browserProbes,
    controllerProbes,
    browserApiRequestsDuringToggles: windowRequests,
    controllerRequestsDuringToggles: replayTraffic,
    storage: { writes: local.writes, unchanged: local.unchanged },
    pageErrors,
  });
  expect(apiWrites).toEqual([]);
  expect(browserProbes).toEqual([]);
  expect(controllerProbes).toEqual([]);
  expect(local.writes).toEqual([]);
  expect(local.unchanged).toBe(true);
  expect(pageErrors).toEqual([]);
  expect(lastGroupMounts).toBeGreaterThan(1);
  expect(lastGroupMounts).toBeLessThanOrEqual(groupMountBudget);
  expect(timing.open.p95Ms).toBeLessThanOrEqual(budgetMs);
  expect(timing.close.p95Ms).toBeLessThanOrEqual(budgetMs);
  expect(
    observations.filter(
      (row) =>
        !row.sameScroller ||
        !row.sameAnchors ||
        row.scrollShiftPx > 1 ||
        row.groups < 1 ||
        row.groups > groupMountBudget ||
        row.members < 1 ||
        row.members > memberMountBudget ||
        row.panels !== (row.state === "open" ? 1 : 0) ||
        row.searchInputs !== row.panels,
    ),
  ).toEqual([]);
});
