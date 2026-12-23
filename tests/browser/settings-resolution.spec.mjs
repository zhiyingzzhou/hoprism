import { Resolver } from "node:dns/promises";
import { evidence, expect, freePort, openPage, test } from "./fixture.mjs";

test.use({ realEngine: true });
test.skip(!process.env.MIHOMO_BIN, "Requires an isolated Mihomo process");

const backend = "/api/backends/primary";
const rules = ["MATCH,DIRECT"];

async function createProfile(page, lab, name, content, override = "") {
  const response = await page.request.post(`${lab.origin}${backend}/profiles`, {
    headers: lab.sourceHeaders,
    data: { name, interval: 0, url: "", content: JSON.stringify(content), override },
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

test("domain sniffing can be toggled after a profile loads the dispatcher", async ({
  page,
  lab,
}, info) => {
  const coreVersion = (await lab.engine("/version")).version;
  const toggle = page.getByRole("checkbox", { name: "域名嗅探", exact: true });
  const readSniffing = async () => (await lab.engine("/configs")).sniffing;
  const setSniffing = async (enabled, status) => {
    const result = page.waitForResponse((response) => {
      const request = response.request();
      if (request.method() !== "POST" || !response.url().endsWith(`${backend}/core`)) return false;
      const payload = request.postDataJSON();
      return payload.op === "patch" && payload.body?.sniffing === enabled;
    });
    await toggle.click();
    const response = await result;
    expect(response.status(), await response.text()).toBe(status);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(toggle).toBeEnabled();
    return response.json();
  };
  const sniffer = { enable: false, sniff: { HTTP: { ports: [80, "8080-8880"] } } };
  const blocked = [];

  await openPage(page, lab, "/settings?tab=core");
  await expect(toggle).toHaveAccessibleDescription(/扩展覆写配置.*sniffer\.enable: true/);
  for (const fixture of ["no sniffer", "disabled sniffer with HTTP ports"]) {
    if (fixture !== "no sniffer") {
      const disabled = await createProfile(page, lab, "已声明 HTTP 端口的订阅", { rules, sniffer });
      const publication = await lab.publish({ profile: disabled.id, group: "", hops: [] });
      expect(publication.ok(), await publication.text()).toBe(true);
      await page.reload();
    }
    await expect(toggle).not.toBeChecked();
    expect(await readSniffing()).toBe(false);
    const result = await setSniffing(true, 409);
    expect(result.code).toBe("SNIFFING_NOT_CONFIGURED");
    expect(result.detail).toContain("sniffer.enable: true");
    await expect(page.getByRole("alert").filter({ hasText: "内核未开启域名嗅探" })).toBeVisible();
    await expect(toggle).not.toBeChecked();
    expect(await readSniffing()).toBe(false);
    blocked.push({ fixture, status: 409, observed: false, message: result.detail });
  }

  const profile = await createProfile(
    page,
    lab,
    "嗅探测试订阅",
    { rules },
    JSON.stringify({ sniffer: { ...sniffer, enable: true } }),
  );
  await page.locator("#runtime-sniffing-help").getByRole("link", { name: "前往订阅" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await page.getByRole("button", { name: profile.name, exact: true }).click();
  await expect.poll(readSniffing).toBe(true);

  await openPage(page, lab, "/settings?tab=core");
  await expect(toggle).toBeChecked();
  await setSniffing(false, 200);
  await expect(toggle).not.toBeChecked();
  expect(await readSniffing()).toBe(false);
  await setSniffing(true, 200);
  await expect(toggle).toBeChecked();
  expect(await readSniffing()).toBe(true);
  await evidence(info, "sniffing-dispatcher", {
    coreVersion,
    blocked,
    afterPublication: true,
    liveReadback: [false, true],
  });
});

test("DNS diagnosis names the controller path separately from the DNS listener", async ({
  page,
  lab,
}, info) => {
  const hostname = "listener.hoprism.test";
  const expected = "192.0.2.17";
  const dnsPort = await freePort();
  const listener = `127.0.0.1:${dnsPort}`;
  const profile = await createProfile(page, lab, "DNS 监听测试订阅", { rules });
  const publish = () => lab.publish({ profile: profile.id, group: "", hops: [] });
  const initial = await publish();
  expect(initial.ok(), await initial.text()).toBe(true);
  const profileSettings = `${lab.origin}${backend}/profile-settings`;
  const draft = await (
    await page.request.get(profileSettings, { headers: lab.sourceHeaders })
  ).json();
  const content = JSON.stringify({
    dns: {
      enable: true,
      listen: listener,
      "enhanced-mode": "redir-host",
      "use-hosts": true,
      nameserver: ["rcode://name_error"],
    },
    hosts: { [hostname]: expected },
  });
  const saved = await page.request.patch(profileSettings, {
    headers: lab.sourceHeaders,
    data: { version: draft.version, dns: { enabled: true, content } },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const publication = await publish();
  expect(publication.ok(), await publication.text()).toBe(true);

  const resolver = new Resolver();
  resolver.setServers([listener]);
  const listenerAnswer = await resolver.resolve4(hostname);
  expect(listenerAnswer).toEqual([expected]);

  await openPage(page, lab, "/settings?tab=dns");
  const query = page.getByRole("button", { name: "查询 DNS", exact: true });
  await expect(query).toHaveAccessibleDescription(/DNS 监听器.*hosts 覆写.*Fake-IP.*答案可能不同/);
  await page.getByRole("textbox", { name: "域名", exact: true }).fill(hostname);
  await query.click();
  const result = page.locator("figure").filter({ hasText: "控制器查询结果" });
  await expect(result).toBeVisible();
  const response = JSON.parse(await result.locator("pre").textContent());
  expect(response.Status).toBe(3);
  expect(response.Answer ?? []).toEqual([]);
  await evidence(info, "dns-diagnostic-path", {
    coreVersion: (await lab.engine("/version")).version,
    hostname,
    controllerAnswer: response,
    listener,
    listenerAnswer,
  });
});
