package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func profileSettingsRequest(t *testing.T, handler http.Handler, token string) func(string, any, int) ProfileSettings {
	t.Helper()
	return func(method string, changes any, status int) ProfileSettings {
		t.Helper()
		response := sourceRequest(t, handler, method, "/primary/profile-settings", changes, token)
		if response.Code != status {
			t.Fatalf("wanted %d, got %d: %s", status, response.Code, response.Body)
		}
		var result ProfileSettings
		if status == 200 {
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
}

func useSettingsProfile(t *testing.T, app *app, id string, applied string) {
	t.Helper()
	if _, err := app.db.Exec(`INSERT OR REPLACE INTO kv VALUES(?,json_object('profile',?,'applied',?))`, app.libraryKey("state"), id, applied); err != nil {
		t.Fatal(err)
	}
}

func TestProfileSettingsAreVersionedLocalDrafts(t *testing.T) {
	var calls atomic.Int32
	core := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer core.Close()
	app := isolatedApp(t, core.URL).forBackend("primary")
	request := profileSettingsRequest(t, app.routes(), inventorySource(t, app, "primary"))
	initial := request("GET", nil, 200)
	dns := DNSOverride{Content: "dns: {ipv6: false}\n", Enabled: true}
	request("PATCH", object{"version": initial.Version, "dns": dns}, 409)
	global := request("PATCH", object{"version": initial.Version, "unifiedDelay": "disabled"}, 200)
	if global.UnifiedDelay == nil || *global.UnifiedDelay || global.ProfileId != "" {
		t.Fatal("explicit false or empty selection lost")
	}
	const original = `rules: ["MATCH,DIRECT"]
dns: {proxy-server-nameserver: [192.0.2.53]}`
	for _, id := range []string{"one", "two"} {
		if _, err := app.saveProfile(t.Context(), id, ProfileInput{Name: "同名订阅", Content: original}, false, ""); err != nil {
			t.Fatal(err)
		}
	}
	useSettingsProfile(t, app, "one", "2026-12-04T01:00:00Z")
	first := request("GET", nil, 200)
	if !first.DnsNeedsConfirmation || first.DnsPolicyChanged {
		t.Fatal("initial provider DNS should require approval")
	}
	request("PATCH", object{"version": first.Version, "dns": dns}, 409)
	saved := request("PATCH", object{"version": first.Version, "dns": dns, "confirmDnsPolicy": true}, 200)
	request("PATCH", object{"version": first.Version, "unifiedDelay": "enabled"}, 409)
	useSettingsProfile(t, app, "two", "2026-12-04T01:01:00Z")
	second := request("GET", nil, 200)
	if second.Dns.Enabled || second.Dns.Content != "" || second.UnifiedDelay == nil || *second.UnifiedDelay {
		t.Fatal("DNS must follow the profile and unified delay the instance")
	}
	request("PATCH", object{"version": saved.Version, "dns": dns}, 409)
	useSettingsProfile(t, app, "one", "2026-12-04T01:02:00Z")
	request("PATCH", object{"version": saved.Version, "dns": dns}, 409)
	if err := app.editProfile(t.Context(), "one", ProfileInput{Name: "renamed", Content: strings.ReplaceAll(original, ".53", ".54")}, false); err != nil {
		t.Fatal(err)
	}
	changed := request("GET", nil, 200)
	if changed.Dns.Enabled || changed.Dns.Content != dns.Content || !changed.DnsPolicyChanged || !changed.DnsNeedsConfirmation {
		t.Fatal("a changed provider DNS policy must pause the override and retain the editor content")
	}
	archive, err := app.archive()
	if err != nil || archive.Enhancements.UnifiedDelay == nil || archive.Profiles["one"].DnsOverride.Content != dns.Content {
		t.Fatalf("saved archive lost a draft: %v", err)
	}
	other := app.forBackend("second")
	if err := other.stageArchive(t.Context(), archive, false); err != nil {
		t.Fatal(err)
	}
	copy, err := other.profileSettings("one")
	if err != nil || copy.Dns != changed.Dns || copy.UnifiedDelay == nil || *copy.UnifiedDelay {
		t.Fatalf("isolated restore failed: %v", err)
	}
	request("PATCH", object{"version": changed.Version, "unifiedDelay": "inherit"}, 200)
	if otherCopy, err := other.profileSettings("one"); err != nil || otherCopy.UnifiedDelay == nil {
		t.Fatal("editing one instance affected the other")
	}
	if calls.Load() != 0 {
		t.Fatal("saving or restoring a draft contacted the kernel")
	}
}

func TestRestoreWithoutPublishedDraft(t *testing.T) {
	app := isolatedApp(t, "http://127.0.0.1:9090").forBackend("primary")
	useSettingsProfile(t, app, "running", "2026-12-04T01:00:00Z")
	archive := Archive{Format: archiveFormat, State: State{Profile: "other"}, Profiles: map[string]ProfileInput{
		"other": {Name: "Local", Content: "rules: ['MATCH,DIRECT']", Sequences: &map[string]Sequence{
			"rules": {Prepend: []any{"DOMAIN,example.org,DIRECT"}},
		}},
	}}
	if err := app.restoreArchive(t.Context(), archive); err != nil {
		t.Fatal(err)
	}
	routes := app.routes()
	source := inventorySource(t, app, "primary")
	settings := profileSettingsRequest(t, routes, source)
	draft := settings("GET", nil, 200)
	if draft.ProfileId != "" || app.state("primary").Profile != "running" {
		t.Fatal("restored library changed the running profile or attached the wrong draft")
	}
	settings("PATCH", object{"version": draft.Version, "dns": DNSOverride{}}, 409)
	settings("PATCH", object{"version": draft.Version, "unifiedDelay": "enabled"}, 200)
	if rules := sourceRequest(t, routes, "GET", "/primary/rule-source", nil, source); rules.Code != 200 {
		t.Fatal(rules.Body)
	}
	var profile ProfileInput
	response := sourceRequest(t, routes, "GET", "/primary/profiles/other", nil, source)
	if err := json.Unmarshal(response.Body.Bytes(), &profile); err != nil {
		t.Fatal(err)
	}
	seq := ptr(profile.Sequences)["rules"]
	if len(seq.Prepend) != 1 || seq.Append == nil || seq.Delete == nil {
		t.Fatalf("partial sequence is not editable: %s", response.Body)
	}
}

func TestProfileSettingsDNSGuardUsesOriginalSubscription(t *testing.T) {
	core := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer core.Close()
	app := isolatedApp(t, core.URL).forBackend("primary")
	request := profileSettingsRequest(t, app.routes(), inventorySource(t, app, "primary"))
	draft := DNSOverride{Enabled: true, Content: "dns: {ipv6: false}"}
	const rules = "rules: ['MATCH,DIRECT']\n"
	input := ProfileInput{
		Name:     "供应商 DNS",
		Content:  rules + "dns: {nameserver-policy: {provider.example: 192.0.2.53}}\n",
		Override: "dns: {nameserver-policy: null}",
	}
	if _, err := app.saveProfile(t.Context(), "original", input, false, ""); err != nil {
		t.Fatal(err)
	}
	useSettingsProfile(t, app, "original", "")
	initial := request("GET", nil, 200)
	if !initial.DnsNeedsConfirmation || initial.DnsPolicyChanged {
		t.Fatalf("merge hid the original policy: %+v", initial)
	}
	change := object{"version": initial.Version, "dns": draft}
	request("PATCH", change, 409)
	change["confirmDnsPolicy"] = true
	request("PATCH", change, 200)

	script := `function main(config) { config.dns = { "proxy-server-nameserver": ["203.0.113.53"] }; return config; }`
	input.Script = &script
	input.Content = rules + "dns:\n  nameserver-policy:\n    provider.example: '192.0.2.53'\n"
	if err := app.editProfile(t.Context(), "original", input, false); err != nil {
		t.Fatal(err)
	}
	if after := request("GET", nil, 200); after.Dns != draft || after.DnsNeedsConfirmation || after.DnsPolicyChanged {
		t.Fatalf("YAML formatting or user script invalidated the original approval: %+v", after)
	}
	input.Content = strings.Replace(input.Content, "192.0.2.53", "192.0.2.54", 1)
	if err := app.editProfile(t.Context(), "original", input, false); err != nil {
		t.Fatal(err)
	}
	changed := request("GET", nil, 200)
	if changed.Dns.Enabled || changed.Dns.Content != draft.Content || !changed.DnsNeedsConfirmation || !changed.DnsPolicyChanged {
		t.Fatalf("a script masked the changed provider policy: %+v", changed)
	}

	input.Name = "用户 DNS"
	input.Content = rules + "dns: {nameserver: [192.0.2.53]}\n"
	input.Override = "dns: {proxy-server-nameserver-policy: {user.example: 192.0.2.53}}"
	if _, err := app.saveProfile(t.Context(), "user", input, false, ""); err != nil {
		t.Fatal(err)
	}
	useSettingsProfile(t, app, "user", "")
	user := request("GET", nil, 200)
	if user.DnsNeedsConfirmation || user.DnsPolicyChanged {
		t.Fatalf("user enhancements looked like provider DNS: %+v", user)
	}
	request("PATCH", object{"version": user.Version, "dns": draft}, 200)
	saved, err := app.profileInput("user")
	if err != nil || saved.DnsConfirmation != nil {
		t.Fatalf("stored an approval for user enhancements: %v", err)
	}
}

func TestProfileSettingsReadsOriginalDNSWithoutWriting(t *testing.T) {
	app := isolatedApp(t, "http://127.0.0.1:1").forBackend("primary")
	input := ProfileInput{
		Name:     "供应商 DNS",
		Content:  "rules: ['MATCH,DIRECT']\ndns: {proxy-server-nameserver-policy: {provider.example: 192.0.2.53}}",
		Override: "dns: null",
	}
	if _, err := app.saveProfile(t.Context(), "source", input, false, ""); err != nil {
		t.Fatal(err)
	}
	useSettingsProfile(t, app, "source", "")
	request := profileSettingsRequest(t, app.routes(), inventorySource(t, app, "primary"))
	var originalPolicy string
	if err := app.db.QueryRow(`SELECT json_extract(summary,'$.providerDNSPolicy') FROM profiles WHERE backend='primary' AND id='source'`).Scan(&originalPolicy); err != nil || originalPolicy == "" {
		t.Fatalf("saving the original subscription did not record its policy: %v", err)
	}
	const draft = "hosts: {example.test: 192.0.2.53}"
	if _, err := app.db.Exec(`UPDATE profiles SET summary=json_remove(summary,'$.providerDNSPolicy'),
		input=json_set(input,'$.dnsOverride',json_object('enabled',json('true'),'content',?))
		WHERE backend='primary' AND id='source'`, draft); err != nil {
		t.Fatal(err)
	}
	type storedRow struct {
		input, summary, config string
		changes                int64
	}
	readRow := func() storedRow {
		t.Helper()
		var row storedRow
		if err := app.db.QueryRow(`SELECT input,summary,config,total_changes() FROM profiles WHERE backend='primary' AND id='source'`).Scan(&row.input, &row.summary, &row.config, &row.changes); err != nil {
			t.Fatal(err)
		}
		return row
	}
	before := readRow()
	settings := request("GET", nil, 200)
	if settings.Dns.Enabled || settings.Dns.Content != draft || !settings.DnsNeedsConfirmation || !settings.DnsPolicyChanged {
		t.Fatalf("opening the settings bypassed the original DNS policy: %+v", settings)
	}
	change := object{"version": settings.Version, "dns": DNSOverride{Enabled: true, Content: draft}}
	request("PATCH", change, 409)
	if next := request("GET", nil, 200); next != settings || readRow() != before {
		t.Fatal("opening, reopening or declining confirmation wrote to the database or changed the draft")
	}
	change["confirmDnsPolicy"] = true
	enabled := request("PATCH", change, 200)
	if !enabled.Dns.Enabled || enabled.DnsNeedsConfirmation || enabled.DnsPolicyChanged {
		t.Fatalf("confirmed override was not enabled: %+v", enabled)
	}
	var recorded, confirmation string
	if err := app.db.QueryRow(`SELECT json_extract(summary,'$.providerDNSPolicy'),json_extract(input,'$.dnsConfirmation')
		FROM profiles WHERE backend='primary' AND id='source'`).Scan(&recorded, &confirmation); err != nil || recorded != originalPolicy || confirmation != originalPolicy {
		t.Fatalf("explicit save did not use the original policy fingerprint: %v", err)
	}
	if _, err := app.db.Exec(`UPDATE profiles SET input=json_remove(input,'$.content') WHERE backend='primary' AND id='source'`); err != nil {
		t.Fatal(err)
	}
	before = readRow()
	if next := request("GET", nil, 200); next != enabled || readRow() != before {
		t.Fatal("reading the saved fingerprint depended on source text or wrote to the database")
	}
	if _, err := app.db.Exec(`UPDATE profiles SET summary=json_remove(summary,'$.providerDNSPolicy') WHERE backend='primary' AND id='source'`); err != nil {
		t.Fatal(err)
	}
	before = readRow()
	request("GET", nil, 500)
	if readRow() != before {
		t.Fatal("a missing original subscription must not be replaced by a guessed provider policy")
	}
}
