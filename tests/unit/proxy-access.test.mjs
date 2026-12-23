import assert from "node:assert/strict";
import test from "node:test";
import {
  listeners as listenerDefinitions,
  mixedProxyAddress,
  proxyEnv,
  proxyHost,
  shells,
  validPort,
} from "../../apps/web/src/views/settings/proxy-access.ts";

const listeners = { "mixed-port": 7890, port: 7891, "socks-port": 7892 };
const localController = { url: "http://127.0.0.1:9090" };

test("access uses a live mixed listener and an explicit published mapping", () => {
  assert.equal(mixedProxyAddress(listeners, localController, "127.0.0.1"), "127.0.0.1:7890");
  assert.equal(
    mixedProxyAddress({ ...listeners, "mixed-port": 7893 }, localController, "127.0.0.1"),
    "127.0.0.1:7893",
  );
  const mapped = { url: "http://mihomo:9090", mixedProxyAddress: "[2001:db8::8]:18080" };
  assert.equal(mixedProxyAddress(listeners, mapped, "panel.example"), "[2001:db8::8]:18080");
  assert.equal(validPort(65535), true);
  for (const invalid of [0, undefined, null, "7890", 42.5, -1, 65536, true]) {
    assert.equal(validPort(invalid), false);
    assert.throws(
      () => mixedProxyAddress({ ...listeners, "mixed-port": invalid }, mapped, "panel.example"),
      /混合端口/,
    );
  }
});

test("ambiguous controller addresses require a published mixed proxy address", () => {
  for (const [binding, panel] of [
    [localController, "panel.example"],
    [localController, "127.panel.example"],
    [{ url: "http://mihomo:9090" }, "127.0.0.1"],
    [{ url: "http://mihomo:9090" }, "panel.example"],
    [{ url: "http://mihomo.lan.svc.cluster.local:9090" }, "panel.example"],
    [{ url: "https://core.example/controller" }, "panel.example"],
  ])
    assert.throws(
      () => mixedProxyAddress(listeners, binding, panel),
      /后端管理/,
      `${binding.url} from ${panel}`,
    );
});

test("a direct LAN controller supplies the host while its live configuration supplies the proxy port", () => {
  const controller = { url: "https://core.example:9090" };
  const onLAN = { ...listeners, "allow-lan": true, "bind-address": "*" };
  assert.equal(mixedProxyAddress(onLAN, controller, "panel.example"), "core.example:7890");
  assert.throws(
    () => mixedProxyAddress({ ...onLAN, "allow-lan": false }, controller, "panel.example"),
    /后端管理/,
  );
  assert.throws(
    () => mixedProxyAddress({ ...onLAN, "bind-address": "127.0.0.1" }, controller, "panel.example"),
    /后端管理/,
  );
});

test("with LAN disabled Mihomo listens on IPv4 loopback regardless of the configured bind address", () => {
  const config = { ...listeners, "allow-lan": false, "bind-address": "[2001:db8::8]" };
  for (const host of ["[::1]", "localhost", "127.0.0.2", "[::ffff:127.0.0.1]"]) {
    const binding = { url: `http://${host}:9090` };
    assert.equal(mixedProxyAddress(config, binding, "localhost"), "127.0.0.1:7890", host);
    assert.throws(() => mixedProxyAddress(config, binding, "panel.example"), /后端管理/, host);
  }
  assert.throws(
    () => mixedProxyAddress(config, { url: "http://192.0.2.8:9090" }, "localhost"),
    /后端管理/,
  );
});

test("a specific bind address must match the controller used to infer the mixed endpoint", () => {
  const config = { ...listeners, "allow-lan": true, "bind-address": "192.0.2.11" };
  const otherInterface = { url: "http://192.0.2.10:9090" };
  assert.throws(() => mixedProxyAddress(config, otherInterface, "panel.example"), /后端管理/);
  assert.throws(() => mixedProxyAddress(config, localController, "localhost"), /后端管理/);
  assert.equal(
    mixedProxyAddress(config, { url: "http://192.0.2.11:9090" }, "panel.example"),
    "192.0.2.11:7890",
  );
  assert.equal(
    mixedProxyAddress(
      { ...config, "bind-address": "[2001:0db8::008]" },
      { url: "http://[2001:db8::8]:9090" },
      "panel.example",
    ),
    "[2001:db8::8]:7890",
  );
  const namedController = { url: "http://core.example:9090" };
  assert.equal(
    mixedProxyAddress(
      { ...config, "bind-address": "Core.Example." },
      namedController,
      "panel.example",
    ),
    "core.example:7890",
  );
  for (const bind of ["[:::]", "*.example", 7890]) {
    assert.throws(
      () =>
        mixedProxyAddress({ ...config, "bind-address": bind }, namedController, "panel.example"),
      /后端管理/,
    );
  }
  assert.equal(
    mixedProxyAddress(
      config,
      { ...otherInterface, mixedProxyAddress: "proxy.example:17890" },
      "panel.example",
    ),
    "proxy.example:17890",
  );
});

test("an unspecified listener address can use the directly connected controller host", () => {
  for (const bind of ["*", "", "0.0.0.0", "[::]", "[0:0:0:0:0:0:0:0]"]) {
    const config = { ...listeners, "allow-lan": true, "bind-address": bind };
    const host = bind.startsWith("[") ? "[2001:db8::8]" : "192.0.2.8";
    assert.equal(
      mixedProxyAddress(config, { url: `http://${host}:9090` }, "panel.example"),
      `${host}:7890`,
      bind,
    );
  }
});

test("IPv4-mapped unspecified addresses cannot be copied as a proxy endpoint", () => {
  for (const host of ["[::ffff:0:0]", "[::ffff:0.0.0.0]", "[0:0:0:0:0:ffff:0000:0000]"]) {
    assert.equal(proxyHost(host), "", host);
    assert.throws(
      () => mixedProxyAddress(listeners, { url: `http://${host}:9090` }, "localhost"),
      /后端管理/,
      host,
    );
    assert.throws(
      () =>
        mixedProxyAddress(
          listeners,
          { ...localController, mixedProxyAddress: `${host}:17890` },
          "localhost",
        ),
      /后端管理/,
      host,
    );
  }
});

test("invalid explicit addresses cannot fall back to the controller host", () => {
  for (const invalid of [
    "core.example:0",
    "core.example:65536",
    "core.example:1e3",
    "core.example:0x50",
    "core.example:80.0",
    "core.example:+80",
    "http://core.example:7890",
    "user@core.example:7890",
    "core.example:7890/outside",
    "2001:db8::8:18080",
    "0.0.0.0:7890",
    "[::]:7890",
  ]) {
    assert.throws(
      () =>
        mixedProxyAddress(
          listeners,
          { ...localController, mixedProxyAddress: invalid },
          "127.0.0.1",
        ),
      Error,
      invalid,
    );
  }
});

test("host names and IPv6 become safe authority components in every shell", () => {
  for (const [input, expected] of [
    [" LOCALHOST ", "localhost"],
    ["192.0.2.8", "192.0.2.8"],
    ["2001:db8::8", "[2001:db8::8]"],
    ["[2001:0DB8::0008]", "[2001:db8::8]"],
    ["::1", "[::1]"],
    ["proxy.Example.", "proxy.example."],
    ["代理.example", "xn--mnq481g.example"],
  ])
    assert.equal(proxyHost(input), expected);
  for (const input of [
    "",
    "*",
    "0.0.0.0",
    "::",
    "[0:0:0:0:0:0:0:0]",
    "2130706433",
    "127.1",
    "0300.0.2.8",
    "https://core.example",
    "user@host",
    "host:80",
    "[::1]:80",
    "port/path",
    "host\\other",
    "[::1",
    ":bad",
    "a..b",
    ".bad",
    "-bad",
    "_invalid",
    "a".repeat(64),
    "space here",
    "host\n",
    "core\0ip",
    "host;echo",
    "`false`",
    "$(false)",
    "%path%",
    "a&b",
    "a|b",
    "a'b",
    'a"b',
    "a!b",
    "x?y",
    "x#y",
  ])
    assert.equal(proxyHost(input), "", input);
});

test("all five shell commands use the selected mixed listener, including lowercase http_proxy for curl", () => {
  const address = "core.example:18080";
  const http = `http://${address}`,
    socks = `socks5://${address}`;
  const expected = {
    bash: `export https_proxy=${http} http_proxy=${http} all_proxy=${socks}`,
    fish: `set -x http_proxy ${http}; set -x https_proxy ${http}`,
    nushell: `load-env { http_proxy: "${http}", https_proxy: "${http}" }`,
    cmd: `set http_proxy=${http}\r\nset https_proxy=${http}`,
    powershell: `$env:http_proxy="${http}"; $env:https_proxy="${http}"`,
  };
  assert.deepEqual(shells, Object.keys(expected));
  for (const shell of shells) assert.equal(proxyEnv(shell, address), expected[shell]);
  assert.deepEqual(
    listenerDefinitions.map((item) => item.key),
    ["mixed-port", "port", "socks-port", "redir-port", "tproxy-port"],
  );
});
