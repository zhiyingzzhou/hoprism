import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { openPanel } from "../remote-lab/panel.mjs";

const url = "http://127.0.0.1:18870/profile";
const changed = "net::ERR_NETWORK_CHANGED";

function mockPanel(visit) {
  const page = new EventEmitter();
  const fail = (errorText, method = "GET", path = "/assets/app.css") => {
    page.emit("requestfailed", {
      url: () => new URL(method === "GET" ? path : "/api/backends", url).href,
      resourceType: () =>
        method !== "GET" ? "fetch" : path.endsWith(".css") ? "stylesheet" : "script",
      method: () => method,
      failure: () => ({ errorText }),
    });
  };
  page.url = () => url;
  page.goto = async (target) => visit(target, fail);
  page.reload = () => page.goto(url);
  const ready = {
    page: () => page,
    or: () => ready,
    waitFor: async ({ signal }) => signal.throwIfAborted(),
    isVisible: async () => true,
  };
  page.locator = () => ready;
  return ready;
}

test("cold navigation retries one interrupted GET but never hides persistent or unrelated failures", async () => {
  for (const [errors, method, attempts, success] of [
    [[changed], "GET", 2, true],
    [[changed, changed], "GET", 2, false],
    [[changed], "POST", 1, false],
    [["net::ERR_FAILED"], "GET", 1, false],
  ]) {
    let visits = 0;
    const ready = mockPanel((target, fail) => {
      if (target === "about:blank") return;
      const errorText = errors[visits++];
      if (errorText) fail(errorText, method);
    });
    const result = openPanel(ready, url);
    if (success) await result;
    else await assert.rejects(result, (error) => error.message.includes(errors[0]));
    assert.equal(visits, attempts);
    assert.deepEqual(ready.page().eventNames(), []);
  }
});

test("late failures from the interrupted document cannot abort its replacement", async () => {
  const visits = [];
  const ready = mockPanel((target, fail) => {
    visits.push(target);
    if (visits.length === 1) fail(changed);
    if (visits.length === 2) fail(changed, "GET", "/assets/messages.js");
  });
  await openPanel(ready);
  assert.deepEqual(visits, [url, "about:blank", url]);
  assert.deepEqual(ready.page().eventNames(), []);
});
