import assert from "node:assert/strict";
import test from "node:test";
import { evaluateRules, matchCIDR } from "../../apps/web/src/views/rules/matcher.ts";

test("matchCIDR handles IPv4 and IPv6 subnets accurately", () => {
  assert.equal(matchCIDR("192.168.1.42", "192.168.1.0/24"), true);
  assert.equal(matchCIDR("192.168.2.42", "192.168.1.0/24"), false);
  assert.equal(matchCIDR("10.0.5.1", "0.0.0.0/0"), true);
  assert.equal(matchCIDR("2606:4700:4700::1111", "2606:4700::/32"), true);
  assert.equal(matchCIDR("2001:4860:4860::8888", "2606:4700::/32"), false);
});

test("evaluateRules evaluates domain, port, network, CIDR and skips disabled/external rules", () => {
  const rules = [
    { type: "Domain", payload: "ads.example.com", proxy: "REJECT", disabled: true },
    { type: "RuleSet", payload: "reject", proxy: "REJECT" },
    { type: "DomainSuffix", payload: "github.com", proxy: "Proxy" },
    { type: "IPCIDR", payload: "192.168.0.0/16", proxy: "DIRECT" },
    { type: "DstPort", payload: "80/443/8000-8080", proxy: "Web" },
    { type: "Match", payload: "", proxy: "Final" },
  ];

  // Disabled rule is skipped, external RuleSet skipped & counted
  const res1 = evaluateRules(rules, { domain: "api.github.com", network: "tcp", dstPort: 443 });
  assert.equal(res1.matchedRule?.proxy, "Proxy");
  assert.equal(res1.matchedIndex, 2);
  assert.equal(res1.skippedExternalRules, 1);

  const res2 = evaluateRules(rules, { domain: "example.org", ip: "192.168.1.5" });
  assert.equal(res2.matchedRule?.proxy, "DIRECT");
  assert.equal(res2.matchedIndex, 3);

  const res3 = evaluateRules(rules, { domain: "example.org", dstPort: 8080 });
  assert.equal(res3.matchedRule?.proxy, "Web");

  const res4 = evaluateRules(rules, { domain: "unknown.invalid" });
  assert.equal(res4.matchedRule?.proxy, "Final");
});

test("evaluateRules supports Honk native expressions and counts external/unsupported rules", () => {
  const honkRules = [
    { type: "Routing", payload: "domain(geosite:cn) -> direct", proxy: "direct" },
    { type: "Routing", payload: "dscp(46) -> Lab", proxy: "Lab" },
    { type: "Routing", payload: "dip(192.168.117.3) && dport(8000) -> Lab", proxy: "Lab" },
    {
      type: "Routing",
      payload: "domain(suffix:github.com) && !l4proto(udp) -> Proxy",
      proxy: "Proxy",
    },
    { type: "Routing", payload: "fallback -> direct", proxy: "direct" },
  ];

  const matchLab = evaluateRules(
    honkRules,
    { ip: "192.168.117.3", dstPort: 8000, network: "tcp" },
    { backendKind: "honk" },
  );
  assert.equal(matchLab.matchedRule?.proxy, "Lab");
  assert.equal(matchLab.matchedIndex, 2);
  assert.equal(matchLab.skippedExternalRules, 1);
  assert.equal(matchLab.skippedUnsupportedRules, 1);

  const matchDomain = evaluateRules(
    honkRules,
    { domain: "api.github.com", network: "tcp" },
    { backendKind: "honk" },
  );
  assert.equal(matchDomain.matchedRule?.proxy, "Proxy");
  assert.equal(matchDomain.matchedIndex, 3);

  const matchFallback = evaluateRules(
    honkRules,
    { domain: "example.org", ip: "1.1.1.1", dstPort: 443, network: "udp" },
    { backendKind: "honk" },
  );
  assert.equal(matchFallback.matchedRule?.proxy, "direct");
  assert.equal(matchFallback.matchedIndex, 4);
});

test("evaluateRules rejects unsafe nested-quantifier ReDoS patterns in bounded time", () => {
  const start = performance.now();
  const res = evaluateRules(
    [
      { type: "DomainRegex", payload: "(a+)+$", proxy: "Proxy" },
      { type: "Routing", payload: "domain(regexp:(a+)+$) -> Proxy", proxy: "Proxy" },
      { type: "DomainRegex", payload: "^api\\.[a-z0-9-]+\\.example\\.com$", proxy: "Safe" },
    ],
    { domain: `${"a".repeat(32)}!` },
  );
  const elapsed = performance.now() - start;
  assert.equal(res.matchedRule, null);
  assert.ok(elapsed < 100, `matcher took too long: ${elapsed}ms`);

  const safeRes = evaluateRules(
    [{ type: "DomainRegex", payload: "^api\\.[a-z0-9-]+\\.example\\.com$", proxy: "Safe" }],
    { domain: "api.prod-1.example.com" },
  );
  assert.equal(safeRes.matchedRule?.proxy, "Safe");
});
