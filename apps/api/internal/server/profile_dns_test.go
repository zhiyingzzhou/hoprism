package server

import (
	"reflect"
	"strings"
	"testing"
)

func TestDNSOverrideMergesOnlyDeclaredFields(t *testing.T) {
	const content = `dns:
  prefer-h3: true
  enhanced-mode: redir-host
  nameserver: [127.0.0.1]
  nameserver-policy: {"+.example": 192.0.2.53}
  fallback-filter: {geoip: false}
hosts:
  example.local: [192.0.2.1, "2001:db8::1"]
`
	base, err := readNative(`dns:
  listen: 127.0.0.1:1053
  ipv6: true
  nameserver: [192.0.2.1]
  nameserver-policy: {other.example: 192.0.2.54}
  fallback-filter: {geoip-code: US}
hosts: {office.local: 192.0.2.10}
rules: ["MATCH,DIRECT"]`)
	if err != nil {
		t.Fatal(err)
	}
	original := copyMap(base)
	if err := applyDNSOverride(base, false, content); err != nil || !reflect.DeepEqual(base, original) {
		t.Fatalf("disabled override changed the candidate: %v", err)
	}
	if err := applyDNSOverride(base, true, content); err != nil {
		t.Fatal(err)
	}
	expected := object{
		"dns": object{
			"listen": "127.0.0.1:1053", "ipv6": true, "nameserver": []any{"127.0.0.1"},
			"prefer-h3": true, "enhanced-mode": "redir-host",
			"nameserver-policy": object{"other.example": "192.0.2.54", "+.example": "192.0.2.53"},
			"fallback-filter":   object{"geoip": false, "geoip-code": "US"},
		}, "hosts": object{"office.local": "192.0.2.10", "example.local": []any{"192.0.2.1", "2001:db8::1"}}, "rules": []any{"MATCH,DIRECT"},
	}
	if contentDigest(base) != contentDigest(expected) {
		t.Fatalf("merged config = %#v", base)
	}
}

func TestDNSOverrideRejectsInvalidDraftsWithoutChanges(t *testing.T) {
	for _, test := range []struct{ name, content string }{
		{"empty", "\n"}, {"empty DNS", "dns: {}"}, {"oversize", strings.Repeat(" ", 64<<10+1)},
		{"multiple", "dns: {ipv6: true}\n---\ndns: {enable: true}"}, {"duplicates", "dns: {ipv6: true, ipv6: false}"},
		{"foreign root", "port: 1080"}, {"nonmapping", "hosts: []"}, {"null", "dns: {nameserver: null}"},
		{"unknown", "dns: {name-server: [192.0.2.53]}"}, {"dotted", "dns: {fallback-filter.geoip: true}"},
		{"boolean string", "dns: {enable: 'true'}"}, {"scalar list", "dns: {nameserver: 192.0.2.1}"},
		{"mixed list", "dns: {nameserver: [192.0.2.53, 42]}"}, {"invalid mode", "dns: {enhanced-mode: tunnel}"},
		{"negative timeout", "dns: {ipv6-timeout: -1}"}, {"fake v6", "dns: {fake-ip-range6: 198.18.0.1/16}"},
		{"fallback list", "dns: {fallback-filter: {ipcidr: 123}}"}, {"policy list", "dns: {nameserver-policy: []}"},
		{"bad host", "hosts: {test: ['192.0.2.1', alias.example]}"}, {"empty target", "hosts: {test: ''}"},
		{"invalid port", "dns: {listen: '127.0.0.1:65536'}"}, {"empty port", "dns: {listen: '127.0.0.1:'}"},
		{"no brackets", "dns: {listen: '::1:53'}"}, {"zero port", "dns: {listen: ':0'}"}, {"listener type", "dns: {listen: 53}"},
	} {
		t.Run(test.name, func(t *testing.T) {
			cfg := object{"dns": object{"ipv6": true}}
			before := copyMap(cfg)
			if err := applyDNSOverride(cfg, true, test.content); err == nil || !reflect.DeepEqual(cfg, before) {
				t.Fatalf("expected unchanged config and validation error, got %#v, %v", cfg, err)
			}
		})
	}
}

func TestDNSOverrideExplicitListener(t *testing.T) {
	const baseline = "127.0.0.1:1045"
	for _, listener := range []string{":1053", "127.0.0.1:1053", "[::1]:1053"} {
		cfg := object{"dns": object{"listen": baseline}}
		if err := applyDNSOverride(cfg, true, "dns: {listen: '"+listener+"'}"); err != nil || obj(cfg["dns"])["listen"] != listener {
			t.Fatalf("explicit listen %q: %v, %#v", listener, err, cfg)
		}
	}
	cfg := object{"dns": object{"listen": baseline}}
	if err := applyDNSOverride(cfg, true, "dns: {listen: '', ipv6: false}"); err != nil || obj(cfg["dns"])["listen"] != baseline {
		t.Fatalf("blank listener should inherit the baseline, got %#v, %v", cfg, err)
	}
	for _, patch := range []string{
		"dns: {nameserver: ['127.0.0.1:1045']}",
		"dns: {nameserver: ['[::ffff:127.0.0.1]:1045']}",
		"dns: {listen: '[::ffff:0.0.0.0]:53', nameserver: [127.0.0.1]}",
		"dns: {listen: ':53', default-nameserver: [127.0.0.1]}",
		"dns: {listen: '[::1]:1053', nameserver-policy: {'+.example': ['tcp://[::1]:1053']}}",
		"dns: {listen: '0.0.0.0:53', proxy-server-nameserver: ['udp://localhost']}",
	} {
		before := copyMap(cfg)
		if err := applyDNSOverride(cfg, true, patch); err == nil || !strings.Contains(err.Error(), "解析循环") || !reflect.DeepEqual(before, cfg) {
			t.Fatalf("expected self-reference rejection without mutation, got %#v, %v", cfg, err)
		}
	}
}
