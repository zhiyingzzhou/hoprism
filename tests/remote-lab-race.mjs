import assert from "node:assert/strict";
import { expect } from "@playwright/test";

export async function twoTabPublish(context, first, origin) {
  const tabs = [first, await context.newPage()];
  const opened = await Promise.all(
    tabs.map(async (tab) => {
      await tab.goto(`${origin}/profile`);
      await expect(tab.getByLabel("当前后端")).toHaveText("Lab A");
      const work = tab.getByRole("button", { name: "工作订阅", exact: true });
      const travel = tab.getByRole("button", { name: "旅行订阅", exact: true });
      await expect(work).toHaveAttribute("aria-pressed", "true");
      await expect(travel).toHaveAttribute("aria-pressed", "false");
      return { work, travel };
    }),
  );
  const backends = await (await context.request.get(`${origin}/api/backends`)).json();
  const instance = backends.find((item) => item.name === "Lab A");
  assert.ok(instance?.sourceVersion);
  const stateURL = `${origin}/api/backends/${encodeURIComponent(instance.id)}/state`;
  const getState = async () => {
    const reply = await context.request.get(stateURL, {
      headers: { "X-Hoprism-Source": instance.sourceVersion },
    });
    assert.equal(reply.status(), 200);
    return reply.json();
  };
  const before = await getState();
  assert.equal(before.syncStatus, "in-sync");
  assert.equal(before.hops.length, 2);
  const capture = tabs.map(() => Promise.withResolvers());
  await Promise.all(
    tabs.map((tab, index) =>
      tab.route(stateURL, (route) => {
        if (route.request().method() !== "PUT") return route.continue();
        capture[index].resolve(route);
      }),
    ),
  );
  const responses = tabs.map((tab) =>
    tab.waitForResponse(
      (response) => response.url() === stateURL && response.request().method() === "PUT",
      { timeout: 20_000 },
    ),
  );
  const interactions = Promise.all(opened.map(({ travel }) => travel.click()));
  const barrier = Promise.all(capture.map((entry) => entry.promise)).then(async (routes) => {
    const bodies = routes.map((route) => route.request().postDataJSON());
    try {
      assert.deepEqual(
        bodies[0],
        bodies[1],
        "Both tabs must send the same original revision and target",
      );
      assert.equal(bodies[0].expectedVersion, before.version);
      assert.ok(bodies[0].profile && bodies[0].profile !== before.profile);
      assert.deepEqual(bodies[0].hops, []);
      await Promise.all(routes.map((route) => route.continue()));
    } catch (error) {
      await Promise.allSettled(routes.map((route) => route.abort()));
      throw error;
    }
    return bodies[0].profile;
  });
  const [replies, , target] = await Promise.all([Promise.all(responses), interactions, barrier]);
  const statuses = replies.map((response) => response.status()).sort((left, right) => left - right);
  assert.deepEqual(statuses, [200, 409]);
  const after = await getState();
  assert.equal(after.profile, target);
  assert.equal(after.syncStatus, "in-sync");
  assert.equal(after.hops.length, 0);
  return {
    sameExpectedVersion: true,
    statuses,
    instance: instance.name,
    initialProfile: "工作订阅",
    initialHops: 2,
    finalProfile: "旅行订阅",
    finalHops: 0,
  };
}
