import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { openPanel } from "../remote-lab/panel.mjs";

const url = "http://127.0.0.1:18870/profile";
const changed = "net::ERR_NETWORK_CHANGED";

test("cold navigation retries one interrupted GET but never hides persistent or unrelated failures", async () => {
  for (const [errors, method, attempts, success] of [
    [[changed], "GET", 2, true],
    [[changed, changed], "GET", 2, false],
    [[changed], "POST", 1, false],
    [["net::ERR_FAILED"], "GET", 1, false],
  ]) {
    const page = new EventEmitter();
    let visits = 0;
    page.goto = async () => {
      const errorText = errors[visits++];
      if (errorText) {
        page.emit("requestfailed", {
          url: () => new URL(method === "GET" ? "/assets/app.css" : "/api/backends", url).href,
          resourceType: () => (method === "GET" ? "stylesheet" : "fetch"),
          method: () => method,
          failure: () => ({ errorText }),
        });
      }
    };
    const ready = {
      page: () => page,
      or: () => ready,
      waitFor: async ({ signal }) => signal.throwIfAborted(),
      isVisible: async () => true,
    };
    page.locator = () => ready;
    const result = openPanel(ready, url);
    if (success) await result;
    else await assert.rejects(result, (error) => error.message.includes(errors[0]));
    assert.equal(visits, attempts);
    assert.deepEqual(page.eventNames(), []);
  }
});
