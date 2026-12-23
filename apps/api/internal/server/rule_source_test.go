package server

import "testing"

func TestSourceRuleSyntax(t *testing.T) {
	domain := "example.org"
	if !canMatchSource("domain,example.org,Proxy", Rule{Type: "Domain", Payload: &domain, Proxy: "Proxy"}) ||
		!canMatchSource("match,DIRECT", Rule{Type: "Match", Proxy: "DIRECT"}) {
		t.Fatal("applied rules with lowercase keywords must remain editable")
	}
	for _, rule := range []string{"MATCH,DIRECT", "domain,example.org,Proxy", "DST-PORT,443/8000-8090,DIRECT", "IP-CIDR6,2001:db8::/32,DIRECT,no-resolve", "DOMAIN-REGEX,(a,b),Proxy", "AND,((DOMAIN,example.org),(NETWORK,UDP)),DIRECT", "RULE-SET,office,Proxy"} {
		if err := validateSourceRule(rule); err != nil {
			t.Errorf("rejected %q: %v", rule, err)
		}
	}
	for _, rule := range []string{"BAD-KIND,example.org,DIRECT", "MATCH,", "DOMAIN,,DIRECT", "DST-PORT,65536,DIRECT", "IP-CIDR,invalid,DIRECT", "DOMAIN-REGEX,a,b,", "DOMAIN,example.org,\nDIRECT"} {
		if err := validateSourceRule(rule); err == nil {
			t.Errorf("accepted invalid rule %q", rule)
		}
	}
}

func TestQuickRuleEditsRequireOneUnambiguousLocalDocument(test *testing.T) {
	const single = "# Keep this comment\nrules:\n  - DOMAIN,one.fixture.invalid,DIRECT\n  - MATCH,DIRECT\n"
	identity := defaultGlobalScript
	for _, example := range []struct {
		name     string
		input    ProfileInput
		global   Enhancements
		writable bool
	}{
		{name: "one local rules list", input: ProfileInput{Content: single}, writable: true},
		{name: "irrelevant override", input: ProfileInput{Content: single, Override: "dns: {enable: false}"}, writable: true},
		{name: "unmodified default script", input: ProfileInput{Content: single, Script: &identity}, writable: true},
		{name: "remote profile stays read-only", input: ProfileInput{Content: single, Url: "https://example.invalid/feed"}},
		{name: "multiple YAML documents must not be truncated", input: ProfileInput{Content: single + "---\nretained: do-not-remove\n"}},
		{name: "aliased rule", input: ProfileInput{Content: "first: &terminal MATCH,DIRECT\nrules: [*terminal]\n"}},
		{name: "transformed rules", input: ProfileInput{Content: single}, global: Enhancements{Merge: "rules: []"}},
		{name: "generated rules", input: ProfileInput{Content: single}, global: Enhancements{Script: "function main(config){config.rules=[];return config}"}},
	} {
		test.Run(example.name, func(test *testing.T) {
			file := localRules(example.input, example.global)
			if (file != nil) != example.writable {
				test.Fatalf("writable = %v, want %v", file != nil, example.writable)
			}
			if file != nil && (len(file.source.Rules) != 2 || file.source.Revision != versionedText(single).Revision) {
				test.Fatal("source lines or original revision changed")
			}
		})
	}
}
