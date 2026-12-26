import { setTimeout as delay } from "node:timers/promises";
import { expect } from "@playwright/test";

const startupTimeout = 12_000;
const startupAPI = /^\/api\/(?:auth\/session|settings|backends(?:\/[^/]+\/(?:profiles|state))?)$/;

class NetworkChangedError extends Error {}

// The entry module can still be awaiting its locale after the load event.
// Navigation, mounting and the first usable control share one deadline.
export async function openPanel(ready, url) {
  const deadline = AbortSignal.timeout(startupTimeout);
  const target = url ?? ready.page().url();
  try {
    await navigate(ready, url, deadline);
  } catch (error) {
    if (deadline.aborted || !(error.cause instanceof NetworkChangedError)) throw error;
    console.warn(`${error.message}. Retrying panel navigation once.`);
    // Unload the interrupted document before listening for the retry. Chromium
    // can report several failed assets for one network change.
    await ready.page().goto("about:blank", { signal: deadline });
    await delay(500, undefined, { signal: deadline });
    await navigate(ready, target, deadline);
  }
}

async function navigate(ready, url, deadline) {
  const page = ready.page();
  const { origin, pathname } = new URL(url ?? page.url());
  const failure = new AbortController();
  const signal = AbortSignal.any([failure.signal, deadline]);
  const options = { waitUntil: "domcontentloaded", signal };
  function startupPath(request) {
    const target = new URL(request.url());
    if (target.origin !== origin) return;
    const asset = ["document", "script", "stylesheet"].includes(request.resourceType());
    if (asset || startupAPI.test(target.pathname)) return target.pathname;
  }
  const reject = (request, reason) => {
    const path = startupPath(request);
    if (!path) return;
    const message = `${path} ${reason}`;
    failure.abort(
      reason === "net::ERR_NETWORK_CHANGED" && request.method() === "GET"
        ? new NetworkChangedError(message)
        : new Error(message),
    );
  };
  const onResponse = (response) => {
    if (response.status() >= 400) reject(response.request(), `HTTP ${response.status()}`);
  };
  const onFailed = (request) => {
    const reason = request.failure()?.errorText;
    // A reload or a superseded query may cancel an in-flight read.
    if (reason !== "net::ERR_ABORTED") reject(request, reason);
  };
  const onError = (error) => failure.abort(error);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  page.on("pageerror", onError);
  let stage = "navigation";
  try {
    if (url) await page.goto(url, options);
    else await page.reload(options);
    stage = "application mount";
    await page.locator("[data-boot-outline]").waitFor({ state: "detached", signal });
    stage = `loading ${ready}`;
    const gate = page.locator('input[name="username"], [data-slot="recovery-card"]');
    await ready.or(gate).waitFor({ state: "visible", signal });
    if (!(await ready.isVisible())) throw new Error("Unexpected login or recovery screen");
    signal.throwIfAborted();
  } catch (error) {
    const cause = signal.reason ?? error;
    const context = `Panel ${pathname} failed during ${stage}`;
    if (cause.name !== "TimeoutError") throw new Error(`${context}: ${cause.message}`, { cause });
    const pending = (await page.requests())
      .filter((request) => !request.failure() && request.timing().responseEnd < 0)
      .map(startupPath)
      .filter(Boolean);
    throw new Error(
      `${context} after ${startupTimeout}ms (pending ${pending.join(", ") || "none"})`,
    );
  } finally {
    page.off("response", onResponse);
    page.off("requestfailed", onFailed);
    page.off("pageerror", onError);
  }
}

export async function openProfiles(page, origin) {
  const work = page.getByRole("button", { name: "工作订阅", exact: true });
  await openPanel(work, `${origin}/profile`);
  const selection = page.getByRole("combobox", { name: "当前后端" });
  await expect(selection).toHaveText("Lab A");
  return { selection, work };
}
