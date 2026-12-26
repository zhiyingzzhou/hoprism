package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type publicationFixture struct {
	mu                        sync.Mutex
	document, baselineDoc     object
	selections                map[string]string
	identifier, dynamicMember string
	failure, writes           int
	stableGeneration          bool
}

func (fixture *publicationFixture) serve(w http.ResponseWriter, r *http.Request) {
	fixture.mu.Lock()
	defer fixture.mu.Unlock()
	switch r.Method + " " + r.URL.Path {
	case "GET /configs":
		settings := object{"mode": "rule", "log-level": "info", "mixed-port": float64(0)}
		for name := range settings {
			if value, ok := fixture.document[name]; ok {
				settings[name] = value
			}
		}
		send(w, 200, settings)
	case "PATCH /configs":
		var updates object
		if json.NewDecoder(r.Body).Decode(&updates) != nil {
			w.WriteHeader(400)
			return
		}
		for name, value := range updates {
			fixture.document[name] = value
		}
		w.WriteHeader(204)
	case "GET /rules":
		list := []object{}
		for _, entry := range array(fixture.document["rules"]) {
			kind, payload, target := readbackRule(text(entry))
			list = append(list, object{"type": kind, "payload": payload, "proxy": target})
		}
		send(w, 200, object{"rules": list})
	case "GET /proxies":
		proxies := object{"DIRECT": object{"type": "Direct", "id": fixture.identifier}, "REJECT": object{"type": "Reject"}}
		for _, entry := range array(fixture.document["proxies"]) {
			node := obj(entry)
			proxies[text(node["name"])] = object{"type": text(node["type"]), "dialer-proxy": text(node["dialer-proxy"])}
		}
		for _, entry := range array(fixture.document["proxy-groups"]) {
			group := obj(entry)
			members := append([]any{}, array(group["proxies"])...)
			if fixture.dynamicMember != "" {
				members = append(members, fixture.dynamicMember)
			}
			groupName := text(group["name"])
			selected := members[0]
			if current, ok := fixture.selections[groupName]; ok {
				selected = current
			}
			proxies[groupName] = object{"type": "Selector", "all": members, "now": selected}
		}
		send(w, 200, object{"proxies": proxies})
	case "PUT /configs":
		fixture.writes++
		var body map[string]string
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 1 || body["payload"] == "" || r.URL.Query().Get("force") != "true" {
			w.WriteHeader(400)
			return
		}
		if fixture.failure != 0 {
			w.WriteHeader(fixture.failure)
			return
		}
		cfg, err := readNative(body["payload"])
		if err != nil {
			w.WriteHeader(400)
			return
		}
		fixture.document = cfg
		fixture.selections = map[string]string{}
		if !fixture.stableGeneration {
			fixture.identifier = key()
		}
		w.WriteHeader(204)
	case "POST /upgrade", "POST /restart":
		if fixture.baselineDoc != nil {
			fixture.document = copyMap(fixture.baselineDoc)
			fixture.selections = map[string]string{}
			fixture.identifier = key()
		}
		send(w, 200, object{"status": "ok"})
	default:
		if r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/proxies/") {
			var body map[string]string
			if json.NewDecoder(r.Body).Decode(&body) != nil || body["name"] == "" {
				w.WriteHeader(400)
				return
			}
			if fixture.selections == nil {
				fixture.selections = map[string]string{}
			}
			fixture.selections[strings.TrimPrefix(r.URL.Path, "/proxies/")] = body["name"]
			w.WriteHeader(204)
			return
		}
		w.WriteHeader(404)
	}
}

func TestExplicitRemotePublicationAndAmbiguity(test *testing.T) {
	const baseline = "mode: rule\nexternal-controller: 0.0.0.0:9090\nsecret: baseline-only\nauthentication: ['private-host:example']\nlisteners: [{name: private-host-listener, type: mixed, port: 7301}]\ntun: {extra: private-host-setting}\nrules: ['MATCH,DIRECT']\n"
	base, _ := readNative(baseline)
	fixture := &publicationFixture{document: base, identifier: "boot"}
	upstream := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	api := dashboard.routes()
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	request := func(method, path string, input any, revision string, status int) *httptest.ResponseRecorder {
		test.Helper()
		raw, _ := json.Marshal(input)
		req := newPanelRequest(method, "http://localhost/api/backends/primary/"+path, strings.NewReader(string(raw)))
		req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
		if revision != "" {
			req.Header.Set("X-Hoprism-Revision", revision)
		}
		reply := httptest.NewRecorder()
		api.ServeHTTP(reply, req)
		if reply.Code != status {
			test.Fatalf("%s %s got %d want %d: %s", method, path, reply.Code, status, reply.Body.String())
		}
		return reply
	}
	state := func() State {
		test.Helper()
		var status State
		response := request("GET", "state", nil, "", 200)
		if err := json.Unmarshal(response.Body.Bytes(), &status); err != nil {
			test.Fatal(err)
		}
		return status
	}
	const content = `proxies: [{name: Office, type: http, server: proxy.invalid, port: 3128}]
proxy-providers: {Other: {type: inline, payload: [{name: Extra, type: direct}]}}
proxy-groups: [{name: Team, type: select, proxies: [DIRECT, REJECT]}]
rule-providers: {Local: {type: inline, behavior: domain, payload: ['.office.test']}}
rules: ['DOMAIN,office.test,DIRECT', 'MATCH,Team']
secret: subscription-injection
`
	var profile Profile
	reply := request("POST", "profiles", ProfileInput{Name: "demo", Content: content, Override: "dns: {nameserver: [192.0.2.53]}"}, "", 201)
	if err = json.Unmarshal(reply.Body.Bytes(), &profile); err != nil {
		test.Fatal(err)
	}
	activate := func(version string, status int) {
		test.Helper()
		request("PUT", "state", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: version}, "", status)
	}
	patch := func(mode, level string) {
		test.Helper()
		request("POST", "core", object{"op": "patch", "body": object{"mode": mode, "log-level": level}}, "", 200)
	}
	fresh := state()
	if result := request("GET", "export/config.yaml", nil, "", 409); !strings.Contains(result.Body.String(), "导入启动配置") {
		test.Fatal("missing original did not explain how to register it")
	}
	parameters := request("GET", "runtime-profile", nil, "", 200)
	var result struct{ Runtime object }
	if json.Unmarshal(parameters.Body.Bytes(), &result) != nil || result.Runtime["mode"] != "rule" || result.Runtime["mixed-port"] != float64(0) || parameters.Header().Get("Cache-Control") != "no-store" || fixture.writes != 0 {
		test.Fatalf("unregistered runtime settings: %s", parameters.Body)
	}
	patch("global", "debug")
	startup := strings.Replace(baseline, "mode: rule", "mode: Rule\nlog-level: INFO", 1)
	current := state()
	for _, invalid := range []string{strings.Replace(startup, "Rule", "typo", 1), strings.Replace(startup, "INFO", "loud", 1), "mixed-port: 7890\n" + startup, strings.Replace(startup, "MATCH,DIRECT", "MATCH,REJECT", 1)} {
		request("PUT", "baseline", object{"content": invalid}, current.Version, 409)
	}
	localRules := startup + "\nrule-providers: {Office: {type: file, behavior: domain, path: office-rules.yaml}}\n"
	request("PUT", "baseline", object{"content": localRules}, current.Version, 204)
	request("GET", "export/config.yaml", nil, "", 422)
	if preview := request("GET", "runtime-profile", nil, "", 200); !strings.Contains(preview.Body.String(), "office-rules.yaml") || fixture.writes != 0 {
		test.Fatal("read-only preview of a verified local file dependency required a portable export")
	}
	request("PUT", "baseline", object{"content": startup}, state().Version, 204)
	if content := request("GET", "export/config.yaml", nil, "", 200).Body.String(); !strings.Contains(content, "mode: global") || !strings.Contains(content, "log-level: debug") || fixture.writes != 0 {
		test.Fatal("registering the actual startup file reset or misreported the current preferences")
	}
	patch("rule", "info")
	request("PUT", "baseline", object{"content": baseline}, state().Version, 204)
	if content := request("GET", "export/config.yaml", nil, "", 200).Body.String(); !strings.Contains(content, "baseline-only") || strings.Contains(content, "MATCH,Team") || strings.Contains(content, "log-level:") {
		test.Fatal("known baseline without publication didn't export original rules")
	}
	prePatch := state()
	patch("global", "debug")
	if current := state(); current.SyncStatus != "never-applied" || current.Version == prePatch.Version {
		test.Fatal("runtime preferences invalidated the verified baseline or failed to invalidate the open tab")
	}
	activate(prePatch.Version, 409)
	if content := request("GET", "export/config.yaml", nil, "", 200).Body.String(); !strings.Contains(content, "mode: global") || !strings.Contains(content, "log-level: debug") {
		test.Fatal("baseline export lost current runtime preferences")
	}
	activate(fresh.Version, 409)
	if fixture.writes != 0 {
		test.Fatal("implicit or stale publication")
	}
	activate(state().Version, 200)
	confirmed := state()
	if confirmed.SyncStatus != "in-sync" || confirmed.Profile != profile.Id || ptr(confirmed.PendingChanges) {
		test.Fatal("not confirmed", confirmed)
	}
	patch("direct", "warning")
	if current := state(); current.SyncStatus != "in-sync" || current.Version == confirmed.Version {
		test.Fatal("published configuration or revision tracking broke on a runtime preference change")
	}
	activate(confirmed.Version, 409)
	exported := request("GET", "export/config.yaml", nil, "", 200)
	if !strings.Contains(exported.Body.String(), "baseline-only") || !strings.Contains(exported.Body.String(), "mode: direct") || !strings.Contains(exported.Body.String(), "log-level: warning") || strings.Contains(exported.Body.String(), "subscription-injection") || strings.Contains(exported.Body.String(), ep.Secret) || exported.Header().Get("Cache-Control") != "no-store" {
		test.Fatal("export mismatched the confirmed source or current runtime preferences")
	}
	preview := request("GET", "runtime-profile", nil, "", 200)
	var displayed string
	if err = json.Unmarshal(preview.Body.Bytes(), &displayed); err != nil {
		test.Fatal(err)
	}
	visible, err := readNative(displayed)
	if err != nil {
		test.Fatal(err)
	}
	for _, marker := range []string{"secret:", "baseline-only", "private-host", ep.Secret, "subscription-injection"} {
		if strings.Contains(displayed, marker) {
			test.Fatal("runtime preview returned host credentials or a host-only section")
		}
	}
	native := fixture.document
	for _, field := range []string{"proxies", "proxy-providers", "proxy-groups", "rule-providers", "rules", "dns", "mode", "log-level"} {
		if visible[field] == nil || contentDigest(visible[field]) != contentDigest(native[field]) {
			test.Fatalf("runtime preview changed the published native %q", field)
		}
	}
	if preview.Header().Get("Cache-Control") != "no-store" || fixture.writes != 1 {
		test.Fatal("viewing a confirmed profile cached sensitive data or changed the controller")
	}
	fixture.mu.Lock()
	fixture.dynamicMember = "provider refreshed"
	fixture.mu.Unlock()
	if state().SyncStatus != "in-sync" {
		test.Fatal("normal provider refresh marked as drift")
	}
	request("GET", "export/config.yaml", nil, "", 200)
	request("PUT", "profiles/"+profile.Id, ProfileInput{Name: "edited", Content: strings.Replace(content, "MATCH,Team", "MATCH,REJECT", 1)}, "", 204)
	if !ptr(state().PendingChanges) || fixture.writes != 1 {
		test.Fatal("draft edit changed runtime")
	}
	activate(confirmed.Version, 409)
	if strings.Contains(request("GET", "export/config.yaml", nil, "", 200).Body.String(), "MATCH,REJECT") {
		test.Fatal("export included unapplied edit")
	}
	if preview := request("GET", "runtime-profile", nil, "", 200); strings.Contains(preview.Body.String(), "MATCH,REJECT") || !strings.Contains(preview.Body.String(), "192.0.2.53") {
		test.Fatal("runtime viewer followed a new subscription draft instead of the confirmed version")
	}
	fixture.mu.Lock()
	fixture.identifier = "external-reload"
	fixture.mu.Unlock()
	if drift := state(); drift.SyncStatus != "drifted" {
		test.Fatal(drift.SyncStatus)
	} else {
		activate(drift.Version, 409)
	}
	if result := request("GET", "export/config.yaml", nil, "", 409); !strings.Contains(result.Body.String(), "运行配置已变更") {
		test.Fatal("external reload was not identified")
	}
	request("GET", "runtime-profile", nil, "", 409)
	request("PUT", "baseline", object{"content": exported.Body.String()}, state().Version, 204)
	fixture.mu.Lock()
	fixture.failure = 400
	fixture.mu.Unlock()
	activate(state().Version, 422)
	if state().SyncStatus == "unknown" {
		test.Fatal("definite refusal reported as unknown")
	}
	fixture.mu.Lock()
	fixture.failure = 502
	fixture.mu.Unlock()
	activate(state().Version, 502)
	status := state()
	if status.SyncStatus != "unknown" {
		test.Fatal(status.SyncStatus)
	}
	activate(status.Version, 409)
	if fixture.writes != 3 {
		test.Fatalf("retried ambiguous write: %d", fixture.writes)
	}
	if result := request("GET", "export/config.yaml", nil, "", 409); !strings.Contains(result.Body.String(), "上次应用的结果待确认") {
		test.Fatal("ambiguous publication was reported as an unrelated export error")
	}
	request("GET", "runtime-profile", nil, "", 409)
	request("PUT", "baseline", object{"content": exported.Body.String()}, state().Version, 204)
	fixture.mu.Lock()
	fixture.failure = 0
	fixture.mu.Unlock()
	var history []Revision
	if result := request("GET", "revisions", nil, "", 200); json.Unmarshal(result.Body.Bytes(), &history) != nil || len(history) != 1 {
		test.Fatal("prior verified baseline was not archived")
	}
	request("POST", "revisions/"+history[0].Id, nil, state().Version, 204)
	if content := request("GET", "export/config.yaml", nil, "", 200).Body.String(); !strings.Contains(content, "mode: global") || !strings.Contains(content, "log-level: debug") || !strings.Contains(content, "MATCH,DIRECT") {
		test.Fatal("rollback did not restore the previously running mode, log level and rules")
	}
	upstream.Close()
	var offline Problem
	if result := request("GET", "export/config.yaml", nil, "", 502); json.Unmarshal(result.Body.Bytes(), &offline) != nil || offline.Controller == nil || offline.Controller.Reason != CoreUnreachable {
		test.Fatal("offline export lost the controller error")
	}
}

func TestConfirmedBytesNewerThanSameShapeBaseline(test *testing.T) {
	const original = "mode: rule\nproxies: [{name: Edge, type: http, server: original.invalid, port: 80}]\nproxy-groups: [{name: Pick, type: select, proxies: [Edge, DIRECT]}]\nrules: ['MATCH,Pick']\ndns: {nameserver-policy: {z.test: 192.0.2.53, a.test: 192.0.2.54}}"
	config, _ := readNative(original)
	fixture := &publicationFixture{document: config, stableGeneration: true}
	core := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer core.Close()
	dashboard := isolatedApp(test, core.URL).forBackend("primary")
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	if _, err = dashboard.saveProfile(test.Context(), "profile", ProfileInput{Name: "same-shape", Content: strings.Replace(original, "original.invalid", "replacement.invalid", 1)}, false, "configured"); err != nil {
		test.Fatal(err)
	}
	view := func() publicationView {
		test.Helper()
		view, err := dashboard.inspect(test.Context(), ep)
		if err != nil {
			test.Fatal(err)
		}
		return view
	}
	request := func(input any) *http.Request {
		encoded, _ := json.Marshal(input)
		return newPanelRequest("PUT", "/", strings.NewReader(string(encoded)))
	}
	baseline := httptest.NewRecorder()
	dashboard.SaveBaseline(baseline, request(object{"content": original}), ep.Id, SaveBaselineParams{XHoprismSource: ep.SourceVersion, XHoprismRevision: view().State.Version})
	if baseline.Code != 204 {
		test.Fatal(baseline.Body.String())
	}
	before := view()
	reply := httptest.NewRecorder()
	dashboard.Activate(reply, request(Activation{Profile: "profile", ExpectedVersion: before.State.Version}), ep.Id, ActivateParams{XHoprismSource: ep.SourceVersion})
	if reply.Code != 200 {
		test.Fatal(reply.Body.String())
	}
	after := view()
	if after.Live.runtimeProof != before.Live.runtimeProof {
		test.Fatal("fixture did not reproduce identical observable shape")
	}
	if _, err := dashboard.db.Exec(`UPDATE profiles SET config=json_set(config,'$._hoprism_native_format','1') WHERE backend='primary' AND id='profile'`); err != nil {
		test.Fatal(err)
	}
	rejected := httptest.NewRecorder()
	dashboard.Activate(rejected, request(Activation{Profile: "profile", ExpectedVersion: view().State.Version}), ep.Id, ActivateParams{XHoprismSource: ep.SourceVersion})
	if rejected.Code != 422 || !strings.Contains(rejected.Body.String(), "重新保存") || fixture.writes != 1 {
		test.Fatalf("unproven draft order reached the controller or lost its recovery action: %d %s", rejected.Code, rejected.Body.String())
	}
	export := httptest.NewRecorder()
	dashboard.ExportMihomo(export, request(nil), ep.Id, ExportMihomoParams{XHoprismSource: &ep.SourceVersion})
	if export.Code != 200 || strings.Contains(export.Body.String(), "original.invalid") || !strings.Contains(export.Body.String(), "replacement.invalid") {
		test.Fatal("export chose an older baseline with an identical observable shape")
	}
	exported, err := readNative(export.Body.String())
	if err != nil {
		test.Fatal(err)
	}
	expectDNSOrder(test, exported, "nameserver-policy", "z.test", "a.test")
	updated := strings.Replace(original, "original.invalid", "reconfirmed.invalid", 1)
	baseline = httptest.NewRecorder()
	dashboard.SaveBaseline(baseline, request(object{"content": updated}), ep.Id, SaveBaselineParams{XHoprismSource: ep.SourceVersion, XHoprismRevision: view().State.Version})
	if baseline.Code != 204 {
		test.Fatal(baseline.Body.String())
	}
	fixture.mu.Lock()
	fixture.document["mode"] = "global"
	fixture.mu.Unlock()
	export = httptest.NewRecorder()
	dashboard.ExportMihomo(export, request(nil), ep.Id, ExportMihomoParams{XHoprismSource: &ep.SourceVersion})
	if export.Code != 200 || !strings.Contains(export.Body.String(), "reconfirmed.invalid") || !strings.Contains(export.Body.String(), "mode: global") {
		test.Fatal("newer operator-confirmed source lost to an older publication after a mode change")
	}
}

func TestNativeProvidersKeepRefreshAndConstrainHeaders(test *testing.T) {
	var sawStart, sawRedirect bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/nodes":
			sawStart = r.Header.Get("X-Source-Key") == "private"
			http.Redirect(w, r, "/nodes-final", http.StatusFound)
		case "/nodes-final":
			sawRedirect = r.Header.Get("X-Source-Key") != ""
			_, _ = io.WriteString(w, `proxies: [{name: Nimbus, type: direct}]`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	content := "proxy-providers: {Feed: {type: http, url: ./nodes, interval: 77, path: cache.list, header: {X-Source-Key: [private]}}}\nproxy-groups: [{name: Pick, type: select, use: [Feed]}]\nrule-providers: {Lists: {type: http, format: mrs, behavior: domain, url: domains.mrs, interval: 99}}\nrules: ['RULE-SET,Lists,Pick','MATCH,DIRECT']"
	raw, err := normalize(test.Context(), ProfileInput{Url: server.URL + "/base", Content: content}, "127.0.0.1")
	if err != nil {
		test.Fatal(err)
	}
	if !sawStart || sawRedirect || indexNodes(raw)["Feed / Nimbus"] == nil {
		test.Fatal("provider indexing or redirect header separation failed")
	}
	snapshot, err := json.Marshal(raw)
	if err != nil {
		test.Fatal(err)
	}
	// The cached provider can be reused on a metadata edit, but only for the same request.
	for _, changed := range []bool{false, true} {
		input := ProfileInput{Url: server.URL + "/base", Content: content}
		if changed {
			input.Content = strings.Replace(content, "[private]", "[changed]", 1)
		}
		source, err := parseProfileSource(input)
		if err != nil {
			test.Fatal(err)
		}
		cached, err := normalizeProfile(test.Context(), nil, input, source, nil, subscriptionFetch{Offline: true}, Enhancements{}, nil, snapshot)
		if changed && err == nil {
			test.Fatal("reused nodes for changed request headers")
		}
		if !changed && (err != nil || indexNodes(cached)["Feed / Nimbus"] == nil) {
			test.Fatalf("provider not restored from snapshot: %v", err)
		}
	}
	candidate := allowedOverlay(object{}, raw)
	feed := obj(obj(candidate["proxy-providers"])["Feed"])
	if feed["type"] != "http" || feed["url"] != server.URL+"/nodes" || feed["path"] != nil || feed["header"] == nil || feed["payload"] != nil || candidate[providerIndexField] != nil {
		test.Fatal("native transport lost or inventory leaked")
	}
	rules := obj(obj(candidate["rule-providers"])["Lists"])
	if rules["url"] != server.URL+"/domains.mrs" || rules["format"] != "mrs" {
		test.Fatal("rule provider no longer refreshable")
	}
	flat, err := normalize(test.Context(), ProfileInput{Url: server.URL + "/flat", Content: `proxies: [{name: Flat, type: direct}]`, Interval: 61})
	if err != nil {
		test.Fatal(err)
	}
	native := allowedOverlay(object{}, flat)
	if indexNodes(flat)["Flat"] == nil || len(array(native["proxies"])) != 0 || len(obj(native["proxy-providers"])) != 1 {
		test.Fatal("node-only subscription cannot refresh without panel")
	}
}

func TestPortableYamlDependenciesAndSelection(test *testing.T) {
	for _, source := range []string{"tls: {private-key: ./tls.key}", "proxy-providers: {local: {type: file, path: subscription.yaml}}", "rule-providers: {local: {type: file, path: rules.mrs}}"} {
		cfg, err := readNative(source)
		if err != nil || portableDependencies(cfg) == nil {
			test.Fatal("accepted missing local dependency")
		}
	}
	live := coreObservation{Proxies: map[string]proxySelection{"Pick": {Type: "Selector", All: []string{"DIRECT", "REJECT"}, Now: "REJECT"}, "GLOBAL": {Type: "Selector", All: []string{"DIRECT", "Pick"}, Now: "Pick"}, "DIRECT": {Type: "Direct"}}}
	cfg, _ := readNative("proxy-groups: [{name: Pick, type: select, proxies: [DIRECT, REJECT]}]")
	if err := portableSelections(cfg, live); err != nil {
		test.Fatal(err)
	}
	if text(groupByName(cfg, "GLOBAL")["default-selected"]) != "Pick" || text(groupByName(cfg, "Pick")["default-selected"]) != "REJECT" {
		test.Fatal("selector defaults lost")
	}
	pin := "REJECT"
	live.Proxies["Auto"] = proxySelection{Type: "URLTest", All: []string{"DIRECT", "REJECT"}, Now: "REJECT", Fixed: &pin}
	if portableSelections(cfg, live) == nil {
		test.Fatal("fixed automatic group falsely declared portable")
	}
}

func TestCoreRestartBackToVerifiedBaselineAllowsReactivation(test *testing.T) {
	const baseline = "mode: rule\nexternal-controller: 0.0.0.0:9090\nsecret: baseline-only\nrules: ['MATCH,DIRECT']\n"
	base, _ := readNative(baseline)
	fixture := &publicationFixture{document: copyMap(base), identifier: "boot"}
	upstream := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	api := dashboard.routes()
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	request := func(method, path string, input any, revision string, status int) *httptest.ResponseRecorder {
		test.Helper()
		raw, _ := json.Marshal(input)
		req := newPanelRequest(method, "http://localhost/api/backends/primary/"+path, strings.NewReader(string(raw)))
		req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
		if revision != "" {
			req.Header.Set("X-Hoprism-Revision", revision)
		}
		reply := httptest.NewRecorder()
		api.ServeHTTP(reply, req)
		if reply.Code != status {
			test.Fatalf("%s %s got %d want %d: %s", method, path, reply.Code, status, reply.Body.String())
		}
		return reply
	}
	state := func() State {
		test.Helper()
		var status State
		if err := json.Unmarshal(request("GET", "state", nil, "", 200).Body.Bytes(), &status); err != nil {
			test.Fatal(err)
		}
		return status
	}
	var profile Profile
	reply := request("POST", "profiles", ProfileInput{
		Name:    "demo",
		Content: "proxy-groups: [{name: Team, type: select, proxies: [DIRECT, REJECT]}]\nrules: ['MATCH,Team']\n",
	}, "", 201)
	if err := json.Unmarshal(reply.Body.Bytes(), &profile); err != nil {
		test.Fatal(err)
	}
	request("PUT", "baseline", object{"content": baseline}, state().Version, 204)
	before := state()
	request("PUT", "state", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: before.Version}, "", 200)
	if synced := state(); synced.SyncStatus != "in-sync" {
		test.Fatalf("expected in-sync, got %s", synced.SyncStatus)
	}

	// Simulate Mihomo restart/upgrade reloading its startup config.yaml from disk with fresh proxy IDs.
	fixture.mu.Lock()
	fixture.document = copyMap(base)
	fixture.identifier = "after-core-restart"
	fixture.mu.Unlock()

	restarted := state()
	if restarted.SyncStatus != "drifted" {
		test.Fatalf("expected drifted warning after RAM profile lost on core restart, got %s", restarted.SyncStatus)
	}
	activated := request("PUT", "state", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: restarted.Version}, "", 200)
	var after State
	if err := json.Unmarshal(activated.Body.Bytes(), &after); err != nil {
		test.Fatal(err)
	}
	if after.SyncStatus != "in-sync" {
		test.Fatalf("expected in-sync after reactivating from verified baseline, got %s", after.SyncStatus)
	}

	// Genuine external drift to an unknown config must still block activation with HTTP 409.
	unknown, _ := readNative("mode: rule\nrules: ['MATCH,REJECT']\n")
	fixture.mu.Lock()
	fixture.document = unknown
	fixture.identifier = "external-unknown"
	fixture.mu.Unlock()

	drifted := state()
	if drifted.SyncStatus != "drifted" {
		test.Fatalf("expected drifted on unknown external config, got %s", drifted.SyncStatus)
	}
	request("PUT", "state", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: drifted.Version}, "", 409)
}

func TestCoreUpgradeAndRestartAutoRestorePublishedProfile(test *testing.T) {
	const baseline = "mode: rule\nexternal-controller: 0.0.0.0:9090\nsecret: baseline-only\nrules: ['MATCH,DIRECT']\n"
	base, _ := readNative(baseline)
	fixture := &publicationFixture{
		document:    copyMap(base),
		baselineDoc: copyMap(base),
		identifier:  "boot",
	}
	upstream := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	api := dashboard.routes()
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	request := func(method, path string, input any, revision string, status int) *httptest.ResponseRecorder {
		test.Helper()
		raw, _ := json.Marshal(input)
		req := newPanelRequest(method, "http://localhost/api/backends/primary/"+path, strings.NewReader(string(raw)))
		req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
		if revision != "" {
			req.Header.Set("X-Hoprism-Revision", revision)
		}
		reply := httptest.NewRecorder()
		api.ServeHTTP(reply, req)
		if reply.Code != status {
			test.Fatalf("%s %s got %d want %d: %s", method, path, reply.Code, status, reply.Body.String())
		}
		return reply
	}
	state := func() State {
		test.Helper()
		var status State
		if err := json.Unmarshal(request("GET", "state", nil, "", 200).Body.Bytes(), &status); err != nil {
			test.Fatal(err)
		}
		return status
	}
	var profile Profile
	reply := request("POST", "profiles", ProfileInput{
		Name:    "demo",
		Content: "proxy-groups: [{name: Team, type: select, proxies: [DIRECT, REJECT]}]\nrules: ['MATCH,Team']\n",
	}, "", 201)
	if err := json.Unmarshal(reply.Body.Bytes(), &profile); err != nil {
		test.Fatal(err)
	}
	request("PUT", "baseline", object{"content": baseline}, state().Version, 204)
	request("PUT", "state", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: state().Version}, "", 200)
	request("POST", "core", object{"op": "select", "name": "Team", "body": object{"name": "REJECT"}}, "", 200)

	expectRestored := func(label string) {
		test.Helper()
		if current := state(); current.SyncStatus != "in-sync" || current.Profile != profile.Id {
			test.Fatalf("%s: expected in-sync with profile %s, got %s (%s)", label, profile.Id, current.SyncStatus, current.Profile)
		}
		fixture.mu.Lock()
		defer fixture.mu.Unlock()
		if got := array(fixture.document["rules"]); len(got) != 1 || text(got[0]) != "MATCH,Team" {
			test.Fatalf("%s: expected MATCH,Team restored, got %v", label, got)
		}
		if fixture.selections["Team"] != "REJECT" {
			test.Fatalf("%s: expected Team=REJECT restored, got %q", label, fixture.selections["Team"])
		}
	}

	request("POST", "core", object{"op": "upgradeCore", "query": object{"channel": "alpha"}}, "", 200)
	expectRestored("after upgradeCore")

	request("POST", "core", object{"op": "restart"}, "", 200)
	expectRestored("after restart")
}

func TestRestorePublishedAndAutoRestoreOnBaselineRevert(test *testing.T) {
	const baseline = "mode: rule\nexternal-controller: 0.0.0.0:9090\nsecret: baseline-only\nrules: ['MATCH,DIRECT']\n"
	base, _ := readNative(baseline)
	fixture := &publicationFixture{document: copyMap(base), identifier: "boot"}
	upstream := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	api := dashboard.routes()
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	request := func(method, path string, input any, revision string, status int) *httptest.ResponseRecorder {
		test.Helper()
		raw, _ := json.Marshal(input)
		req := newPanelRequest(method, "http://localhost/api/backends/primary/"+path, strings.NewReader(string(raw)))
		req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
		if revision != "" {
			req.Header.Set("X-Hoprism-Revision", revision)
		}
		reply := httptest.NewRecorder()
		api.ServeHTTP(reply, req)
		if reply.Code != status {
			test.Fatalf("%s %s got %d want %d: %s", method, path, reply.Code, status, reply.Body.String())
		}
		return reply
	}
	state := func() State {
		test.Helper()
		var status State
		if err := json.Unmarshal(request("GET", "state", nil, "", 200).Body.Bytes(), &status); err != nil {
			test.Fatal(err)
		}
		return status
	}

	// Never-applied state reports RevertedToBaseline=false.
	if s := state(); s.SyncStatus != "never-applied" || s.RevertedToBaseline == nil || *s.RevertedToBaseline {
		test.Fatalf("expected never-applied with RevertedToBaseline=false, got %+v", s)
	}

	var profile Profile
	reply := request("POST", "profiles", ProfileInput{
		Name:    "demo",
		Content: "proxy-groups: [{name: Team, type: select, proxies: [DIRECT, REJECT]}]\nrules: ['MATCH,Team']\n",
	}, "", 201)
	if err := json.Unmarshal(reply.Body.Bytes(), &profile); err != nil {
		test.Fatal(err)
	}
	request("PUT", "baseline", object{"content": baseline}, state().Version, 204)
	request("PUT", "state", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: state().Version}, "", 200)
	if s := state(); s.SyncStatus != "in-sync" || s.RevertedToBaseline == nil || *s.RevertedToBaseline {
		test.Fatalf("expected in-sync with RevertedToBaseline=false, got %+v", s)
	}

	// Modify profile draft after publishing so pendingChanges=true, ensuring restore replays the last confirmed artifact.
	request("PUT", "profiles/"+profile.Id, ProfileInput{
		Name:    "demo",
		Content: "proxy-groups: [{name: Team, type: select, proxies: [DIRECT, REJECT]}]\nrules: ['DOMAIN,draft-only.invalid,DIRECT', 'MATCH,Team']\n",
	}, "", 204)

	// In-sync state must reject state/restore.
	request("POST", "state/restore", nil, state().Version, 409)

	// Simulate external core restart reverting cleanly to baseline.
	fixture.mu.Lock()
	fixture.document = copyMap(base)
	fixture.identifier = "restarted-1"
	writesBefore := fixture.writes
	fixture.mu.Unlock()

	reverted := state()
	if reverted.SyncStatus != "drifted" || reverted.RevertedToBaseline == nil || !*reverted.RevertedToBaseline {
		test.Fatalf("expected drifted + RevertedToBaseline=true, got %+v", reverted)
	}

	// Default autoRestoreOnRestart=false: background reconciler must not touch the core.
	dashboard.reconcileRestartedBackends(test.Context())
	fixture.mu.Lock()
	if fixture.writes != writesBefore {
		fixture.mu.Unlock()
		test.Fatalf("expected zero writes when autoRestoreOnRestart is disabled")
	}
	fixture.mu.Unlock()

	// Stale revision must be rejected with 409.
	request("POST", "state/restore", nil, "stale-revision", 409)

	// Valid manual restore succeeds, replays confirmed artifact (preserving pendingChanges=true), and writes audit log.
	restoredReply := request("POST", "state/restore", nil, reverted.Version, 200)
	var restoredState State
	if err := json.Unmarshal(restoredReply.Body.Bytes(), &restoredState); err != nil {
		test.Fatal(err)
	}
	if restoredState.SyncStatus != "in-sync" || restoredState.RevertedToBaseline == nil || *restoredState.RevertedToBaseline {
		test.Fatalf("expected in-sync with RevertedToBaseline=false after restore, got %+v", restoredState)
	}
	if restoredState.PendingChanges == nil || !*restoredState.PendingChanges {
		test.Fatalf("expected pendingChanges=true preserved after restoring confirmed artifact, got %+v", restoredState)
	}
	fixture.mu.Lock()
	if got := array(fixture.document["rules"]); len(got) != 1 || text(got[0]) != "MATCH,Team" {
		fixture.mu.Unlock()
		test.Fatalf("expected confirmed rule MATCH,Team restored, got %v", got)
	}
	fixture.mu.Unlock()

	// Toggle autoRestoreOnRestart=true without supplying secret or rotating sourceVersion.
	enableAuto := true
	putBackendReq := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary", strings.NewReader(func() string {
		raw, _ := json.Marshal(BackendInput{
			Name:                 ep.Name,
			Kind:                 ep.Kind,
			Url:                  ep.URL,
			AutoRestoreOnRestart: &enableAuto,
		})
		return string(raw)
	}()))
	putBackendReq.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	putBackendReply := httptest.NewRecorder()
	api.ServeHTTP(putBackendReply, putBackendReq)
	if putBackendReply.Code != 204 {
		test.Fatalf("PUT /backends/primary got %d: %s", putBackendReply.Code, putBackendReply.Body.String())
	}
	updatedEp, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	if updatedEp.SourceVersion != ep.SourceVersion || updatedEp.Secret != ep.Secret {
		test.Fatalf("toggling autoRestoreOnRestart rotated sourceVersion or lost secret")
	}
	if updatedEp.AutoRestoreOnRestart == nil || !*updatedEp.AutoRestoreOnRestart {
		test.Fatalf("expected AutoRestoreOnRestart=true, got %v", updatedEp.AutoRestoreOnRestart)
	}

	// Simulate another external restart reverting cleanly to baseline; reconciler must auto-restore.
	fixture.mu.Lock()
	fixture.document = copyMap(base)
	fixture.identifier = "restarted-2"
	fixture.mu.Unlock()

	dashboard.reconcileRestartedBackends(test.Context())
	if s := state(); s.SyncStatus != "in-sync" || s.RevertedToBaseline == nil || *s.RevertedToBaseline {
		test.Fatalf("expected auto-restore to return state to in-sync, got %+v", s)
	}

	// Verify audit log recorded both manual and automatic restoration.
	var auditEntries []AuditLogEntry
	auditReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/audit-logs?limit=20", nil)
	auditReply := httptest.NewRecorder()
	api.ServeHTTP(auditReply, auditReq)
	if auditReply.Code != 200 || json.Unmarshal(auditReply.Body.Bytes(), &auditEntries) != nil {
		test.Fatalf("failed to read audit logs: %d %s", auditReply.Code, auditReply.Body.String())
	}
	var sawManual, sawAuto bool
	for _, entry := range auditEntries {
		if entry.Action == "publication.restore_published" && entry.Result == "ok" {
			sawManual = true
		}
		if entry.Action == "publication.auto_restore" && entry.Result == "ok" && entry.Actor == "system" {
			sawAuto = true
		}
	}
	if !sawManual || !sawAuto {
		test.Fatalf("expected both publication.restore_published and publication.auto_restore audit entries, got %+v", auditEntries)
	}

	// Genuine external drift to unknown config must report RevertedToBaseline=false and block both manual & auto restore.
	unknown, _ := readNative("mode: rule\nrules: ['MATCH,REJECT']\n")
	fixture.mu.Lock()
	fixture.document = unknown
	fixture.identifier = "external-unknown"
	writesBefore = fixture.writes
	fixture.mu.Unlock()

	drifted := state()
	if drifted.SyncStatus != "drifted" || drifted.RevertedToBaseline == nil || *drifted.RevertedToBaseline {
		test.Fatalf("expected unknown external drift with RevertedToBaseline=false, got %+v", drifted)
	}
	request("POST", "state/restore", nil, drifted.Version, 409)
	dashboard.reconcileRestartedBackends(test.Context())
	fixture.mu.Lock()
	if fixture.writes != writesBefore {
		fixture.mu.Unlock()
		test.Fatalf("auto-restore overwrote unknown external drift")
	}
	fixture.mu.Unlock()

	// Uncertain state must also block both manual & auto restore even if core looks like baseline.
	fixture.mu.Lock()
	fixture.document = copyMap(base)
	fixture.identifier = "restarted-3"
	writesBefore = fixture.writes
	fixture.mu.Unlock()
	if _, err := dashboard.db.Exec(`INSERT OR REPLACE INTO kv VALUES('uncertain:primary','"pending-check"')`); err != nil {
		test.Fatal(err)
	}
	uncertainState := state()
	if uncertainState.SyncStatus != "unknown" || uncertainState.RevertedToBaseline == nil || *uncertainState.RevertedToBaseline {
		test.Fatalf("expected unknown + RevertedToBaseline=false when uncertain, got %+v", uncertainState)
	}
	request("POST", "state/restore", nil, uncertainState.Version, 409)
	dashboard.reconcileRestartedBackends(test.Context())
	fixture.mu.Lock()
	if fixture.writes != writesBefore {
		fixture.mu.Unlock()
		test.Fatalf("auto-restore ran despite uncertain state")
	}
	fixture.mu.Unlock()
}

func TestActivateAutoBootstrapsMinimalBaseline(test *testing.T) {
	const minimalYAML = "mixed-port: 7890\nallow-lan: true\nmode: rule\nrules:\n  - MATCH,DIRECT\n"
	minimalDoc, err := readNative(minimalYAML)
	if err != nil {
		test.Fatal(err)
	}
	fixture := &publicationFixture{document: copyMap(minimalDoc), baselineDoc: copyMap(minimalDoc), identifier: "boot-min"}
	upstream := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	api := dashboard.routes()
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	request := func(method, path string, input any, revision string, status int) *httptest.ResponseRecorder {
		test.Helper()
		raw, _ := json.Marshal(input)
		req := newPanelRequest(method, "http://localhost/api/backends/primary/"+path, strings.NewReader(string(raw)))
		req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
		if revision != "" {
			req.Header.Set("X-Hoprism-Revision", revision)
		}
		reply := httptest.NewRecorder()
		api.ServeHTTP(reply, req)
		if reply.Code != status {
			test.Fatalf("%s %s: expected %d, got %d (%s)", method, path, status, reply.Code, reply.Body.String())
		}
		return reply
	}
	state := func() State {
		test.Helper()
		var out State
		if err := json.Unmarshal(request("GET", "state", nil, "", 200).Body.Bytes(), &out); err != nil {
			test.Fatal(err)
		}
		return out
	}

	var profile Profile
	reply := request("POST", "profiles", ProfileInput{
		Name:    "auto-min",
		Content: "proxy-groups:\n  - name: Team\n    type: select\n    proxies: [DIRECT, REJECT]\nrules:\n  - MATCH,Team\n",
	}, "", 201)
	if err := json.Unmarshal(reply.Body.Bytes(), &profile); err != nil {
		test.Fatal(err)
	}

	// Preview before first activate succeeds on a minimal core without persisting baseline.
	before := state()
	if ptr(before.HasBaseline) {
		test.Fatalf("expected hasBaseline=false initially, got %+v", before)
	}
	request("POST", "state/preview", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: before.Version}, "", 200)
	if afterPreview := state(); ptr(afterPreview.HasBaseline) || fixture.writes != 0 {
		test.Fatalf("preview mutated baseline or core: %+v writes=%d", afterPreview, fixture.writes)
	}

	// First activate auto-bootstraps minimal baseline and publishes cleanly.
	request("PUT", "state", Activation{Profile: profile.Id, Hops: []Hop{}, ExpectedVersion: before.Version}, "", 200)
	afterActivate := state()
	if !ptr(afterActivate.HasBaseline) || afterActivate.SyncStatus != "in-sync" {
		test.Fatalf("expected hasBaseline=true and in-sync after first activate, got %+v", afterActivate)
	}

	// Restarting back to minimal startup config marks revertedToBaseline=true and restores cleanly.
	fixture.mu.Lock()
	fixture.document = copyMap(minimalDoc)
	fixture.identifier = "boot-min-restart"
	fixture.mu.Unlock()
	reverted := state()
	if reverted.SyncStatus != "drifted" || !ptr(reverted.RevertedToBaseline) {
		test.Fatalf("expected revertedToBaseline=true after restart, got %+v", reverted)
	}
	request("POST", "state/restore", nil, reverted.Version, 200)
	if restored := state(); restored.SyncStatus != "in-sync" {
		test.Fatalf("expected in-sync after restore, got %+v", restored)
	}

	// Non-minimal core with an existing custom proxy group must still return 409 BASELINE_REQUIRED.
	customDoc, err := readNative("mixed-port: 7890\nallow-lan: true\nmode: rule\nproxy-groups:\n  - name: Custom\n    type: select\n    proxies: [DIRECT]\nrules:\n  - MATCH,Custom\n")
	if err != nil {
		test.Fatal(err)
	}
	customFixture := &publicationFixture{document: customDoc, identifier: "boot-custom"}
	customUpstream := httptest.NewServer(http.HandlerFunc(customFixture.serve))
	defer customUpstream.Close()
	customDash := isolatedApp(test, customUpstream.URL)
	customAPI := customDash.routes()
	customEP, err := customDash.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	customReq := func(method, path string, input any, status int) *httptest.ResponseRecorder {
		test.Helper()
		raw, _ := json.Marshal(input)
		req := newPanelRequest(method, "http://localhost/api/backends/primary/"+path, strings.NewReader(string(raw)))
		req.Header.Set("X-Hoprism-Source", customEP.SourceVersion)
		rec := httptest.NewRecorder()
		customAPI.ServeHTTP(rec, req)
		if rec.Code != status {
			test.Fatalf("custom %s %s: expected %d, got %d (%s)", method, path, status, rec.Code, rec.Body.String())
		}
		return rec
	}
	var customProfile Profile
	customReply := customReq("POST", "profiles", ProfileInput{
		Name:    "custom",
		Content: "proxy-groups:\n  - name: Team\n    type: select\n    proxies: [DIRECT]\nrules:\n  - MATCH,Team\n",
	}, 201)
	if err := json.Unmarshal(customReply.Body.Bytes(), &customProfile); err != nil {
		test.Fatal(err)
	}
	var customState State
	if err := json.Unmarshal(customReq("GET", "state", nil, 200).Body.Bytes(), &customState); err != nil {
		test.Fatal(err)
	}
	errRec := customReq("PUT", "state", Activation{Profile: customProfile.Id, Hops: []Hop{}, ExpectedVersion: customState.Version}, 409)
	if !strings.Contains(errRec.Body.String(), "BASELINE_REQUIRED") {
		test.Fatalf("expected BASELINE_REQUIRED for custom core, got %s", errRec.Body.String())
	}
}

func TestRenameRebuildsScriptedProfileFromSavedContent(t *testing.T) {
	const script = `function main(c, name) {
   if (name === "invalid") throw new Error("invalid name")
   c.rules = ["DOMAIN," + name + ".example,DIRECT", "MATCH,DIRECT"]
   return c
 }`
	for _, scope := range []string{"local", "global"} {
		t.Run(scope, func(t *testing.T) {
			up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				t.Errorf("unexpected controller request: %s", r.URL.Path)
				w.WriteHeader(500)
			}))
			defer up.Close()
			app := isolatedApp(t, up.URL)
			scoped := app.forBackend("primary")
			input := object{"name": "old", "content": "rules: ['MATCH,DIRECT']", "url": "", "interval": 0, "override": "", "script": script}
			if scope == "global" {
				encoded, _ := json.Marshal(object{"script": script})
				if _, err := app.db.Exec("INSERT OR REPLACE INTO kv VALUES(?,?)", scoped.libraryKey("profile-enhancements"), string(encoded)); err != nil {
					t.Fatal(err)
				}
				delete(input, "script")
				input["url"] = "https://subscription.example/remote"
			}
			const path = "/backends/primary/profiles"
			created := requestWorkspace(t, app, "POST", path, input, "", 201)
			var profile struct{ Id string }
			if err := json.Unmarshal(created.Body.Bytes(), &profile); err != nil {
				t.Fatal(err)
			}
			target := path + "/" + profile.Id
			for _, edit := range []struct {
				name   string
				status int
			}{{"new", 204}, {"invalid", 422}} {
				var body object
				if err := json.Unmarshal(requestWorkspace(t, app, "GET", target, nil, "", 200).Body.Bytes(), &body); err != nil {
					t.Fatal(err)
				}
				body["name"], body["preserveContent"] = edit.name, true
				if scope == "global" {
					body["option"] = object{"self_proxy": true}
				}
				requestWorkspace(t, app, "PUT", target, body, "", edit.status)
				stored, _, _, err := scoped.profileRow(profile.Id)
				if err != nil || stored.Name != "new" {
					t.Fatalf("name after %s: %s, %v", edit.name, stored.Name, err)
				}
				cfg, err := scoped.publicationProfile(profile.Id)
				rules := array(cfg["rules"])
				if err != nil || len(rules) != 2 || rules[0] != "DOMAIN,new.example,DIRECT" {
					t.Fatalf("rules after %s: %v, %v", edit.name, rules, err)
				}
			}
		})
	}
}
