import assert from "node:assert/strict";
import test from "node:test";
import {
  compileRuleMatcher,
  evaluateRules,
  matchCIDR,
} from "../../apps/web/src/views/rules/matcher.ts";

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

function referenceEvaluateRules(rules, query) {
  const domain = query.domain?.trim().toLowerCase() ?? "";
  const ip = query.ip?.trim() ?? "";
  const srcIP = query.srcIP?.trim() ?? "";
  const process = query.process?.trim().toLowerCase() ?? "";
  const network = query.network?.toLowerCase() ?? "";
  const ext = new Set(["RULESET", "GEOIP", "GEOSITE", "SRCGEOIP", "IPASN", "SRCIPASN"]);
  let skippedExternalRules = 0;
  let skippedUnsupportedRules = 0;
  const matchPort = (port, spec) => {
    if (!port || port <= 0) return false;
    for (const seg of spec.split("/")) {
      const t = seg.trim();
      if (!t) continue;
      if (t.includes("-")) {
        const [lo, hi] = t.split("-").map(Number);
        if (port >= lo && port <= hi) return true;
      } else if (Number(t) === port) {
        return true;
      }
    }
    return false;
  };
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || rule.disabled) continue;
    const norm = rule.type
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    const payload = rule.payload.trim().replace(/,no-resolve$/i, "");
    if (ext.has(norm)) {
      skippedExternalRules++;
      continue;
    }
    let matched = false;
    switch (norm) {
      case "DOMAIN":
        matched = !!domain && domain === payload.toLowerCase();
        break;
      case "DOMAINSUFFIX": {
        const s = payload.toLowerCase();
        matched = !!domain && (domain === s || domain.endsWith(`.${s}`));
        break;
      }
      case "DOMAINKEYWORD":
        matched = !!domain && domain.includes(payload.toLowerCase());
        break;
      case "DOMAINREGEX":
        matched = !!domain && new RegExp(payload, "i").test(domain);
        break;
      case "IPCIDR":
      case "IPCIDR6":
        matched = !!ip && matchCIDR(ip, payload);
        break;
      case "SRCIPCIDR":
        matched = !!srcIP && matchCIDR(srcIP, payload);
        break;
      case "DSTPORT":
        matched = matchPort(query.dstPort, payload);
        break;
      case "SRCPORT":
        matched = matchPort(query.srcPort, payload);
        break;
      case "PROCESSNAME":
        matched = !!process && process === payload.toLowerCase();
        break;
      case "NETWORK":
        matched = !!network && network === payload.toLowerCase();
        break;
      case "MATCH":
        matched = true;
        break;
      default:
        skippedUnsupportedRules++;
        continue;
    }
    if (matched) {
      return { matchedRule: rule, matchedIndex: i, skippedExternalRules, skippedUnsupportedRules };
    }
  }
  return { matchedRule: null, matchedIndex: -1, skippedExternalRules, skippedUnsupportedRules };
}

test("100k mixed rules compiled matcher matches reference evaluator and runs < 0.05 ms/query", () => {
  const rules = [];
  for (let i = 0; i < 40_000; i++) {
    rules.push({ type: "DomainSuffix", payload: `svc-${i}.corp.example`, proxy: `G${i % 8}` });
  }
  for (let i = 0; i < 20_000; i++) {
    rules.push({ type: "Domain", payload: `host-${i}.alpha.test`, proxy: `H${i % 4}` });
  }
  for (let i = 0; i < 20_000; i++) {
    rules.push({ type: "IPCIDR", payload: `10.${(i >> 8) & 255}.${i & 255}.0/24`, proxy: "LAN" });
  }
  for (let i = 0; i < 10_000; i++) {
    rules.push({ type: "IPCIDR6", payload: `2001:db8:${i.toString(16)}::/48`, proxy: "V6" });
  }
  for (let i = 0; i < 5_000; i++) {
    rules.push({ type: "DomainKeyword", payload: `kwtoken${i}`, proxy: "KW" });
  }
  for (let i = 0; i < 1_000; i++) {
    rules.push({ type: "RuleSet", payload: `set-${i}`, proxy: "RS" });
  }
  for (let i = 0; i < 1_000; i++) {
    rules.push({ type: "UnknownType", payload: `u-${i}`, proxy: "UN" });
  }
  for (let i = 0; i < 2_990; i++) {
    rules.push({
      type: "Domain",
      payload: `disabled-${i}.test`,
      proxy: "OFF",
      disabled: true,
    });
  }
  rules.push(
    { type: "DomainKeyword", payload: "zz", proxy: "SHORT" },
    { type: "SrcIPCIDR", payload: "192.168.55.0/24", proxy: "SRC" },
    { type: "DstPort", payload: "8443/9000-9010", proxy: "PORT" },
    { type: "SrcPort", payload: "12345", proxy: "SPORT" },
    { type: "ProcessName", payload: "curl", proxy: "PROC" },
    { type: "Network", payload: "udp", proxy: "UDP" },
    { type: "DomainRegex", payload: "^re-[0-9]+\\.regex\\.test$", proxy: "RE" },
    { type: "Match", payload: "", proxy: "FINAL" },
  );
  // Pad to 100,000 exact entries.
  while (rules.length < 100_000) {
    rules.push({ type: "Domain", payload: `tail-${rules.length}.test`, proxy: "TAIL" });
  }

  const queries = [];
  for (let i = 0; i < 200; i++) {
    switch (i % 10) {
      case 0:
        queries.push({ domain: `api.svc-${(i * 197) % 40_000}.corp.example` });
        break;
      case 1:
        queries.push({ domain: `host-${(i * 97) % 20_000}.alpha.test` });
        break;
      case 2:
        queries.push({ ip: `10.${i % 78}.${(i * 13) % 256}.42` });
        break;
      case 3:
        queries.push({ ip: `2001:db8:${((i * 49) % 10_000).toString(16)}::1234` });
        break;
      case 4:
        queries.push({ domain: `pre-kwtoken${(i * 23) % 5_000}-post.test` });
        break;
      case 5:
        queries.push({ domain: "has-zz-inside.test" });
        break;
      case 6:
        queries.push({ srcIP: "192.168.55.9" });
        break;
      case 7:
        queries.push({ dstPort: 9005 });
        break;
      case 8:
        queries.push({ process: "curl", network: "tcp" });
        break;
      default:
        queries.push({ domain: `re-${i}.regex.test` });
        break;
    }
  }

  const compiled = compileRuleMatcher(rules);
  for (const query of queries) {
    const actual = compiled.match(query);
    const expected = referenceEvaluateRules(rules, query);
    assert.deepEqual(actual, expected);
  }

  // Warm up and measure query speed.
  for (const query of queries) compiled.match(query);
  const start = performance.now();
  const rounds = 20;
  for (let r = 0; r < rounds; r++) {
    for (const query of queries) compiled.match(query);
  }
  const avgMs = (performance.now() - start) / (rounds * queries.length);
  console.log(`rule-matcher 100k avgMs/query=${avgMs.toFixed(5)}`);
  assert.ok(avgMs < 0.05, `expected < 0.05 ms/query, got ${avgMs.toFixed(5)} ms`);
});
