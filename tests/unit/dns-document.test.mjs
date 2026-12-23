import assert from "node:assert/strict";
import test from "node:test";
import {
  dnsFormValues,
  parseDnsFormValues,
  readDnsDocument,
  writeDnsFields,
} from "../../apps/web/src/views/settings/dns-document.ts";

test("DNS form edits retain comments, advanced fields and resolver order", () => {
  const original =
    "# resolver settings\ndns:\n  nameserver: [192.0.2.53]\n  cache-max-size: 3600 # keep this value\n  respect-rules: false\n  nameserver-policy:\n    '+.example.org': [192.0.2.1, 192.0.2.2]\nhosts:\n  intranet.test: 192.0.2.7\n";
  assert.equal(writeDnsFields(original, {}), original);
  const next = writeDnsFields(original, {
    nameserver: "192.0.2.55\n192.0.2.54",
    "respect-rules": "",
  });
  assert.match(next, /# resolver settings/);
  assert.match(next, /cache-max-size: 3600 # keep this value/);
  const data = readDnsDocument(next).toJS();
  assert.deepEqual(data.dns.nameserver, ["192.0.2.55", "192.0.2.54"]);
  assert.deepEqual(data.dns["nameserver-policy"]["+.example.org"], ["192.0.2.1", "192.0.2.2"]);
  assert.equal(data.hosts["intranet.test"], "192.0.2.7");
  assert.equal(dnsFormValues(next)["respect-rules"], "");
});

test("DNS forms support inherited flags, rule-mode filters, host mappings and empty drafts", () => {
  const content = writeDnsFields("", {
    "fallback-filter.geoip": "false",
    "fake-ip-filter-mode": "rule",
    "fake-ip-filter": "DOMAIN,example.org,real-ip\nMATCH,fake-ip",
    hosts: "office=192.0.2.1",
  });
  assert.equal(dnsFormValues(content)["fallback-filter.geoip"], "false");
  assert.equal(
    dnsFormValues(content)["fake-ip-filter"],
    "DOMAIN,example.org,real-ip\nMATCH,fake-ip",
  );
  assert.equal(dnsFormValues(content).hosts, "office=192.0.2.1");
  assert.equal(
    writeDnsFields(content, {
      "fallback-filter.geoip": "",
      "fake-ip-filter-mode": "",
      "fake-ip-filter": "",
      hosts: "",
    }),
    "",
  );
  assert.throws(() => writeDnsFields(content, { hosts: "[not, a, mapping]" }), /domain=server1/);
  assert.throws(() => dnsFormValues("dns: [\n"));
  assert.throws(() => readDnsDocument("dns: {}\n---\nhosts: {}"));
  assert.throws(() => readDnsDocument(`# ${"字".repeat(22000)}`), /64 KiB/);
});

test("List and mapping fields retain order, multiple targets and resolver parameters", () => {
  const fields = {
    nameserver: "8.8.8.8, https://doh.pub/dns-query",
    "nameserver-policy":
      "rule-set:cn,local=https://one.test/dns-query?key=value;1.1.1.1, +.test=9.9.9.9",
    hosts: "office=192.0.2.10;192.0.2.11, api=office",
  };
  const content = writeDnsFields("", fields);
  const { dns, hosts } = readDnsDocument(content).toJS();
  assert.deepEqual(dns.nameserver, ["8.8.8.8", "https://doh.pub/dns-query"]);
  assert.deepEqual(Object.keys(dns["nameserver-policy"]), ["rule-set:cn,local", "+.test"]);
  assert.deepEqual(dns["nameserver-policy"]["rule-set:cn,local"], [
    "https://one.test/dns-query?key=value",
    "1.1.1.1",
  ]);
  assert.deepEqual(hosts, { office: ["192.0.2.10", "192.0.2.11"], api: "office" });
  const values = dnsFormValues(content);
  for (const [key, value] of Object.entries(fields)) assert.equal(values[key], value);
  assert.throws(() => writeDnsFields(content, { hosts: "api=one, api=two" }), /重复/);
  assert.throws(() => writeDnsFields(content, { hosts: "api=one, incomplete" }), /domain=server1/);
  assert.throws(() => dnsFormValues("dns: true"), /映射/);
  assert.throws(() => dnsFormValues("proxies: []"), /dns 和 hosts/);

  const valid = parseDnsFormValues("dns:\n  nameserver: [1.1.1.1]\n");
  assert.equal(valid.error, null);
  assert.equal(valid.values.nameserver, "1.1.1.1");

  const invalid = parseDnsFormValues("proxies: []");
  assert.deepEqual(invalid.values, {});
  assert.ok(invalid.error instanceof Error);
});
