package server

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

const orderedDNSFixture = `rules: ['MATCH,DIRECT']
dns:
  nameserver-policy:
    'rule-set:Zulu': 'rcode://name_error'
    'rule-set:Bravo': 'rcode://refused'
    'rule-set:Alpha': 'rcode://success'
  proxy-server-nameserver-policy:
    'rule-set:ProxyZulu': 'rcode://refused'
    'rule-set:ProxyAlpha': 'rcode://success'
`

func expectDNSOrder(t *testing.T, cfg object, field string, keys ...string) {
	t.Helper()
	policy, _ := obj(cfg["dns"])[field].(*dnsPolicy)
	var actual []string
	for pair := policy.Oldest(); pair != nil; pair = pair.Next() {
		actual = append(actual, pair.Key)
	}
	if !slices.Equal(actual, keys) {
		t.Fatalf("%s order = %v, want %v", field, actual, keys)
	}
}

func TestDNSPolicyOrderInBaselineAndLayeredOverrides(t *testing.T) {
	base, err := readNative(orderedDNSFixture)
	if err != nil {
		t.Fatal(err)
	}
	result := allowedOverlay(base, object{"rules": []any{"MATCH,REJECT"}})
	encoded, err := yaml.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	reloaded, err := readNative(string(encoded))
	if err != nil {
		t.Fatal(err)
	}
	expectDNSOrder(t, reloaded, "nameserver-policy", "rule-set:Zulu", "rule-set:Bravo", "rule-set:Alpha")
	expectDNSOrder(t, reloaded, "proxy-server-nameserver-policy", "rule-set:ProxyZulu", "rule-set:ProxyAlpha")
	merged, err := normalizeWith(t.Context(), ProfileInput{
		Name: "layered", Content: orderedDNSFixture,
		Override: `dns: {nameserver-policy: {'rule-set:Alpha': 'rcode://refused', 'rule-set:Bravo': null}}`,
	}, nil, subscriptionFetch{}, Enhancements{
		Merge: `dns: {nameserver-policy: {'rule-set:Quebec': 'rcode://refused', 'rule-set:Zulu': 'rcode://success'}}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	expectDNSOrder(t, merged, "nameserver-policy", "rule-set:Alpha", "rule-set:Quebec", "rule-set:Zulu")
	if err := applyDNSOverride(merged, true, `dns: {nameserver-policy: {'rule-set:Zulu': 'rcode://refused'}, proxy-server-nameserver-policy: {'rule-set:ProxyAlpha': 'rcode://name_error'}}`); err != nil {
		t.Fatal(err)
	}
	expectDNSOrder(t, merged, "nameserver-policy", "rule-set:Zulu", "rule-set:Alpha", "rule-set:Quebec")
	expectDNSOrder(t, merged, "proxy-server-nameserver-policy", "rule-set:ProxyAlpha", "rule-set:ProxyZulu")
}

func TestDNSPolicyOrderThroughScriptsAndSQLite(t *testing.T) {
	dashboard := isolatedApp(t, "http://127.0.0.1:1").forBackend("primary")
	for _, test := range []struct {
		name, script string
		ns, proxy    []string
	}{
		{"identity", defaultGlobalScript, []string{"Zulu", "Bravo", "Alpha"}, []string{"ProxyZulu", "ProxyAlpha"}},
		{"reverse", `function main(config) {
			for (const field of ['nameserver-policy', 'proxy-server-nameserver-policy']) {
				config.dns[field] = Object.fromEntries(Object.entries(config.dns[field]).reverse());
			}
			return config;
		}`, []string{"Alpha", "Bravo", "Zulu"}, []string{"ProxyAlpha", "ProxyZulu"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			draft := ProfileInput{Name: test.name, Content: orderedDNSFixture, Script: &test.script}
			if _, err := dashboard.saveProfile(t.Context(), test.name, draft, false, ""); err != nil {
				t.Fatal(err)
			}
			reloaded, err := dashboard.publicationProfile(test.name)
			if err != nil {
				t.Fatal(err)
			}
			for field, names := range map[string][]string{"nameserver-policy": test.ns, "proxy-server-nameserver-policy": test.proxy} {
				var keys []string
				for _, name := range names {
					keys = append(keys, "rule-set:"+name)
				}
				expectDNSOrder(t, reloaded, field, keys...)
			}
		})
	}
}

func TestDNSPolicyConfirmationFollowsSourceOrder(t *testing.T) {
	for _, field := range dnsPolicyFields {
		t.Run(field, func(t *testing.T) {
			app := isolatedApp(t, "http://127.0.0.1:1").forBackend("primary")
			handler, token := app.routes(), inventorySource(t, app, "primary")
			request := profileSettingsRequest(t, handler, token)
			prefix := "rules: ['MATCH,DIRECT']\ndns:\n  " + field + ":"
			input := ProfileInput{Name: "有序 DNS 策略", Content: prefix + "\n    'rule-set:Zulu': rcode://name_error\n    'rule-set:Alpha': rcode://refused"}
			response := sourceRequest(t, handler, "POST", "/primary/profiles", input, token)
			var profile Profile
			if response.Code != 201 || json.Unmarshal(response.Body.Bytes(), &profile) != nil || profile.Id == "" {
				t.Fatalf("create profile: %d %s", response.Code, response.Body)
			}
			useSettingsProfile(t, app, profile.Id, "")
			first := request("GET", nil, 200)
			dns := DNSOverride{Enabled: true, Content: "dns: {ipv6: false}"}
			request("PATCH", object{"version": first.Version, "dns": dns, "confirmDnsPolicy": true}, 200)
			edit := func(policy string) ProfileSettings {
				t.Helper()
				input.Content = prefix + policy
				if res := sourceRequest(t, handler, "PUT", "/primary/profiles/"+profile.Id, input, token); res.Code != 204 {
					t.Fatalf("edit profile: %d %s", res.Code, res.Body)
				}
				return request("GET", nil, 200)
			}
			same := edit(" {'rule-set:Zulu': 'rcode://name_error', 'rule-set:Alpha': 'rcode://refused'}")
			if same.Dns != dns || same.DnsNeedsConfirmation || same.DnsPolicyChanged {
				t.Fatalf("formatting invalidated the approval: %+v", same)
			}
			reordered := edit(" {'rule-set:Alpha': 'rcode://refused', 'rule-set:Zulu': 'rcode://name_error'}")
			if reordered.Dns.Enabled || reordered.Dns.Content != dns.Content || !reordered.DnsNeedsConfirmation || !reordered.DnsPolicyChanged {
				t.Fatalf("reordered DNS priorities did not require new approval: %+v", reordered)
			}
			request("PATCH", object{"version": same.Version, "dns": dns, "confirmDnsPolicy": true}, 409)
			request("PATCH", object{"version": reordered.Version, "dns": dns}, 409)
			confirmed := request("PATCH", object{"version": reordered.Version, "dns": dns, "confirmDnsPolicy": true}, 200)
			if confirmed.Dns != dns || confirmed.DnsNeedsConfirmation || confirmed.DnsPolicyChanged {
				t.Fatalf("could not confirm reordered priorities: %+v", confirmed)
			}
		})
	}
}

func TestDNSPolicyOrderInExistingCachedDraft(t *testing.T) {
	dashboard := isolatedApp(t, "http://127.0.0.1:1").forBackend("primary")
	for _, test := range []struct {
		name, content string
	}{
		{"no-policy", "dns: {ipv6: true}"},
		{"single", "dns: {proxy-server-nameserver-policy: {only.example: 192.0.2.53}}"},
		{"multiple", "dns: {nameserver-policy: {z.example: 192.0.2.53, a.example: 192.0.2.54}}"},
		{"multiple-proxy", "dns: {proxy-server-nameserver-policy: {z.example: 192.0.2.53, a.example: 192.0.2.54}}"},
	} {
		t.Run(test.name, func(t *testing.T) {
			input := ProfileInput{Name: test.name, Content: "rules: ['MATCH,DIRECT']\n" + test.content}
			if _, err := dashboard.saveProfile(t.Context(), test.name, input, false, ""); err != nil {
				t.Fatal(err)
			}
			if _, err := dashboard.db.Exec(`UPDATE profiles SET config=json_set(config,'$._hoprism_native_format','1') WHERE backend='primary' AND id=?`, test.name); err != nil {
				t.Fatal(err)
			}
			if _, err := dashboard.publicationProfile(test.name); err == nil || !strings.Contains(err.Error(), "重新保存") {
				t.Fatalf("unexpected result for cached policy: %v", err)
			}
			if _, err := dashboard.saveProfile(t.Context(), test.name, input, false, ""); err != nil {
				t.Fatal(err)
			}
			if _, err := dashboard.publicationProfile(test.name); err != nil {
				t.Fatalf("saving the source should establish its order: %v", err)
			}
		})
	}
}
