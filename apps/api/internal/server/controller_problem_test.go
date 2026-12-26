package server

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"hoprism/internal/subscription"
)

func TestControllerProblemClassification(t *testing.T) {
	for _, testCase := range []struct {
		op      string
		status  int
		message string
		want    ControllerFailureReason
	}{
		{"delay", 503, "An error occurred in the delay test", ProbeFailed},
		{"delay", 504, "Timeout", ProbeTimeout}, {"providerDelay", 504, "Timeout", ProbeTimeout},
		{"groupDelay", 504, "get delay: all proxies timeout", ProbeFailed},
		{"delay", 504, "gateway reported a private URL", CoreHTTP},
		{"select", 503, "https://private.invalid/?secret=EXAMPLE", CoreHTTP},
		{"delay", 401, "unauthorized", CoreAuth}, {"delay", 404, "private", CoreNotFound},
	} {
		t.Run(testCase.op+testCase.message, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				send(w, testCase.status, object{"message": testCase.message})
			}))
			defer upstream.Close()
			app := isolatedApp(t, upstream.URL)
			res := httptest.NewRecorder()
			req := newPanelRequest("POST", "http://localhost/api/backends/primary/core", strings.NewReader(`{"op":"`+testCase.op+`","name":"Group","member":"Node"}`))
			app.routes().ServeHTTP(res, req)
			var result Problem
			if json.Unmarshal(res.Body.Bytes(), &result) != nil || result.Controller == nil || result.Controller.Reason != testCase.want || ptr(result.Controller.Status) != testCase.status || strings.Contains(res.Body.String(), "private") || strings.Contains(res.Body.String(), "EXAMPLE") || res.Code != upstreamStatus(testCase.status) {
				t.Fatalf("unexpected problem: %d %s", res.Code, res.Body.String())
			}
		})
	}
}

func TestUnreachableIsNotAProbeTimeout(t *testing.T) {
	upstream := httptest.NewServer(http.NotFoundHandler())
	upstream.Close()
	dashboard := isolatedApp(t, upstream.URL)
	res := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(res, newPanelRequest("POST", "http://localhost/api/backends/primary/core", strings.NewReader(`{"op":"delay","name":"Node"}`)))
	var result Problem
	if json.Unmarshal(res.Body.Bytes(), &result) != nil || res.Code != 502 || result.Controller == nil || result.Controller.Reason != CoreUnreachable || result.Controller.Status != nil {
		t.Fatal(res.Body.String())
	}
}

func TestCoreProbeRequiresExplicitLoopbackTrust(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, http.StatusOK, object{"delay": 1})
	}))
	defer upstream.Close()
	panel := isolatedApp(t, upstream.URL)
	router := panel.routes()
	probe := func(host string) int {
		body := `{"op":"delay","name":"Node","query":{"url":"http://` + host + `/check"}}`
		response := httptest.NewRecorder()
		router.ServeHTTP(response, newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(body)))
		return response.Code
	}
	for _, host := range []string{"127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "localhost."} {
		if code := probe(host); code != http.StatusBadRequest {
			t.Fatalf("untrusted %s returned %d", host, code)
		}
	}
	seedTrustedHosts(t, panel, "127.0.0.1")
	if probe("127.0.0.1") != http.StatusOK || probe("127.0.0.2") != http.StatusBadRequest {
		t.Fatal("loopback trust must apply to the exact address")
	}
	if code := probe("metadata.google.internal"); code != http.StatusBadRequest {
		t.Fatalf("expected internal suffix to be rejected, got %d", code)
	}
	if code := probe("169.254.169.254"); code != http.StatusBadRequest {
		t.Fatalf("expected metadata IP to be rejected, got %d", code)
	}
	panel.sourceNetwork = &subscription.Network{
		Lookup: func(_ context.Context, _, host string) ([]netip.Addr, error) {
			if host == "loopback.nip.io" {
				return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
			}
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
	}
	if code := probe("loopback.nip.io"); code != http.StatusBadRequest {
		t.Fatalf("expected hostname resolving to loopback to be rejected, got %d", code)
	}
	if code := probe("public.example.com"); code != http.StatusOK {
		t.Fatalf("expected public hostname to pass probe validation, got %d", code)
	}
}

func TestCoreUpgradeAlreadyInstalled(t *testing.T) {
	for _, channel := range []string{"", "release", "alpha"} {
		t.Run(channel, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				if request.Method != http.MethodPost || request.URL.Path != "/upgrade" || request.URL.Query().Get("channel") != channel {
					t.Errorf("unexpected native upgrade request: %s %s", request.Method, request.URL)
				}
				send(writer, http.StatusInternalServerError, object{"message": "update error: already using latest version v1.19.34"})
			}))
			defer upstream.Close()
			dashboard := isolatedApp(t, upstream.URL)
			req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(`{"op":"upgradeCore","query":{"channel":"`+channel+`"}}`))
			res := httptest.NewRecorder()
			dashboard.routes().ServeHTTP(res, req)
			var reply struct{ Status, Version string }
			if err := json.Unmarshal(res.Body.Bytes(), &reply); err != nil || res.Code != http.StatusOK || reply.Status != "up-to-date" || reply.Version != "v1.19.34" {
				t.Fatalf("expected normalized success, got %d %s", res.Code, res.Body.String())
			}
		})
	}
}

func TestCoreUpgradeServerFailureStillFails(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		send(writer, http.StatusInternalServerError, object{"message": "get latest version: upstream unavailable"})
	}))
	defer upstream.Close()
	dashboard := isolatedApp(t, upstream.URL)
	res := httptest.NewRecorder()
	req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(`{"op":"upgradeCore"}`))
	dashboard.routes().ServeHTTP(res, req)
	var reply Problem
	if err := json.Unmarshal(res.Body.Bytes(), &reply); err != nil || res.Code != http.StatusInternalServerError || reply.Controller == nil || reply.Controller.Reason != CoreHTTP {
		t.Fatalf("expected a controller failure, got %d %s", res.Code, res.Body.String())
	}
}

func TestCoreUpgradeAlreadyInstalledWithoutPrefix(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		send(writer, http.StatusInternalServerError, object{"message": "already using latest version alpha-c0e43eb"})
	}))
	defer upstream.Close()
	dashboard := isolatedApp(t, upstream.URL)
	req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(`{"op":"upgradeCore","query":{"channel":"alpha"}}`))
	res := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(res, req)
	var reply struct{ Status, Version string }
	if err := json.Unmarshal(res.Body.Bytes(), &reply); err != nil || res.Code != http.StatusOK || reply.Status != "up-to-date" || reply.Version != "alpha-c0e43eb" {
		t.Fatalf("expected normalized up-to-date, got %d %s", res.Code, res.Body.String())
	}
}

func TestCoreUpgradeQuerySanitizationAndAudit(t *testing.T) {
	var seenQueries []string
	upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		seenQueries = append(seenQueries, request.URL.RawQuery)
		send(writer, http.StatusOK, object{"status": "ok"})
	}))
	defer upstream.Close()
	dashboard := isolatedApp(t, upstream.URL)

	for _, invalidBody := range []string{
		`{"op":"upgradeCore","query":{"channel":"nightly"}}`,
		`{"op":"upgradeCore","query":{"force":"yes"}}`,
		`{"op":"upgradeCore","query":{"unexpected":"1"}}`,
	} {
		req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(invalidBody))
		res := httptest.NewRecorder()
		dashboard.routes().ServeHTTP(res, req)
		if res.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d %s", invalidBody, res.Code, res.Body.String())
		}
	}
	if len(seenQueries) != 0 {
		t.Fatalf("invalid queries must not reach upstream: %v", seenQueries)
	}

	for _, body := range []string{
		`{"op":"upgradeCore","query":{"channel":"auto","force":"false"}}`,
		`{"op":"upgradeCore","query":{"channel":"release","force":"true"}}`,
		`{"op":"restart"}`,
	} {
		req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(body))
		res := httptest.NewRecorder()
		dashboard.routes().ServeHTTP(res, req)
		if res.Code != http.StatusOK {
			t.Fatalf("expected 200 for %s, got %d %s", body, res.Code, res.Body.String())
		}
	}

	if len(seenQueries) != 3 || seenQueries[0] != "" || seenQueries[1] != "channel=release&force=true" || seenQueries[2] != "" {
		t.Fatalf("unexpected upstream queries: %#v", seenQueries)
	}

	var actions []string
	rows, err := dashboard.db.Query(`SELECT action || ':' || target || ':' || result FROM audit_logs ORDER BY id ASC`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var entry string
		if err := rows.Scan(&entry); err != nil {
			t.Fatal(err)
		}
		actions = append(actions, entry)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := []string{"core.upgrade:auto:ok", "core.upgrade:release:force:ok", "core.restart:mihomo:ok"}
	if strings.Join(actions, ",") != strings.Join(want, ",") {
		t.Fatalf("unexpected audit logs: got %v, want %v", actions, want)
	}
}

func TestCoreUpgradeErrorClassificationAndRedaction(t *testing.T) {
	for _, testCase := range []struct {
		name    string
		message string
		want    string
	}{
		{"readonly", "open /usr/local/bin/mihomo: read-only file system", "不可写或无替换权限"},
		{"permission", "permission denied replacing private-token-binary", "不可写或无替换权限"},
		{"timeout", "get latest version: Get \"https://private.invalid/version.txt\": context deadline exceeded", "更新源超时"},
		{"ratelimit", "get latest version: 429 rate limit exceeded", "频率限制"},
		{"network", "Get \"https://private.invalid/secret\": dial tcp: connection refused", "更新源"},
		{"archive", "gzip: invalid header", "校验失败"},
		{"unsupported", "update error: arch not supported", "不支持在线升级"},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
				send(writer, http.StatusInternalServerError, object{"message": testCase.message})
			}))
			defer upstream.Close()
			dashboard := isolatedApp(t, upstream.URL)
			req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(`{"op":"upgradeCore"}`))
			res := httptest.NewRecorder()
			dashboard.routes().ServeHTTP(res, req)
			var reply Problem
			if err := json.Unmarshal(res.Body.Bytes(), &reply); err != nil || res.Code != http.StatusInternalServerError || reply.Controller == nil || reply.Controller.Reason != CoreHTTP {
				t.Fatalf("unexpected problem: %d %s", res.Code, res.Body.String())
			}
			if !strings.Contains(reply.Detail, testCase.want) || strings.Contains(strings.ToLower(reply.Detail), "private") {
				t.Fatalf("unexpected detail %q for %q", reply.Detail, testCase.message)
			}
		})
	}
}

func TestDaeDuplicateNodeProblemIsSpecificAndSanitized(t *testing.T) {
	upstream := []byte(`{"error":{"code":"state_conflict","message":"An inline node named PRIVATE-CREDENTIAL already exists"},"request_id":"private-request"}`)
	for _, path := range []string{"/api/v1/nodes", "/api/v1/groups"} {
		err := responseIssue(http.MethodPost, path, http.StatusConflict, upstream)
		specific := strings.Contains(err.Error(), "同名内联节点已存在")
		if specific != (path == "/api/v1/nodes") || strings.Contains(strings.ToLower(err.Error()), "private") {
			t.Fatalf("unexpected %s error: %v", path, err)
		}
	}
}

func TestPortableProxyDNS(t *testing.T) {
	for _, example := range []struct {
		resolver, listen string
		keep             bool
	}{{"udp://127.0.0.1:7874", "127.0.0.1:7874", false}, {"tcp://[::1]:5353", "[::]:5353", false}, {"127.0.0.1:5354", "127.0.0.1:5353", true}, {"127.0.0.1:5353", "", true}, {"tls://127.0.0.1:7874", "127.0.0.1:7874", true}, {"system", "127.0.0.1:7874", true}} {
		dns := object{"proxy-server-nameserver": []any{example.resolver}, "nameserver": []any{"https://example.invalid/dns-query"}}
		err := portableProxyDNS(dns, example.listen)
		if err != nil || (dns["proxy-server-nameserver"] != nil) != example.keep || dns["nameserver"] == nil {
			t.Fatalf("%+v", example)
		}
	}
	ambiguous := object{"proxy-server-nameserver": []any{"127.0.0.1:7874", "system"}}
	if portableProxyDNS(ambiguous, "127.0.0.1:7874") == nil {
		t.Fatal("mixed self reference must not be silently reinterpreted")
	}
}

func TestLegacyProfileSelfDNS(t *testing.T) {
	dashboard := isolatedApp(t, "http://127.0.0.1:9090")
	input := ProfileInput{Name: "fixture", Content: "dns:\n  listen: 127.0.0.1:7874\n  proxy-server-nameserver: [udp://127.0.0.1:7874]\n"}
	raw, _ := json.Marshal(input)
	compiled := `{"dns":{"nameserver":["system"],"proxy-server-nameserver":["udp://127.0.0.1:7874"]}}`
	if _, err := dashboard.db.Exec(`INSERT INTO profiles(id,input,summary,config) VALUES('legacy',?,'{}',?)`, string(raw), compiled); err != nil {
		t.Fatal(err)
	}
	value, err := dashboard.config("legacy")
	if err != nil || obj(value["dns"])["proxy-server-nameserver"] != nil {
		t.Fatalf("legacy read: %v", err)
	}
	var original, stored string
	if err := dashboard.db.QueryRow(`SELECT input,config FROM profiles WHERE id='legacy'`).Scan(&original, &stored); err != nil || original != string(raw) || stored != compiled {
		t.Fatal("loading a legacy profile must not edit its source or last compiled snapshot")
	}
}

func TestCoreProbeRejectsNonPublicLiteralIPs(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		send(w, http.StatusOK, object{"delay": 1})
	}))
	defer upstream.Close()
	panel := isolatedApp(t, upstream.URL)
	router := panel.routes()
	probe := func(host string) int {
		body := `{"op":"delay","name":"Node","query":{"url":"http://` + host + `/check"}}`
		response := httptest.NewRecorder()
		router.ServeHTTP(response, newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(body)))
		return response.Code
	}
	for _, host := range []string{"0.0.0.0", "198.18.0.1", "[64:ff9b::1]", "169.254.169.254", "[::ffff:169.254.169.254]"} {
		if code := probe(host); code != http.StatusBadRequest {
			t.Fatalf("untrusted non-public literal %s returned %d, want 400", host, code)
		}
	}
	seedTrustedHosts(t, panel, "198.18.0.1")
	if code := probe("198.18.0.1"); code != http.StatusOK {
		t.Fatalf("trusted non-restricted literal returned %d, want 200", code)
	}
	// Even if a legacy database row already lists a metadata IP as trusted, validateProbeURL must still reject it.
	if _, err := panel.db.Exec(`INSERT OR REPLACE INTO kv(k,value) VALUES('trusted-hosts', '["198.18.0.1","169.254.169.254"]')`); err != nil {
		t.Fatal(err)
	}
	if code := probe("169.254.169.254"); code != http.StatusBadRequest {
		t.Fatalf("restricted metadata IP must remain blocked even if trusted, got %d", code)
	}
}

func TestCloseBatchResultsAndAudit(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "DELETE /connections/ok":
			w.WriteHeader(204)
		case "DELETE /connections/gone":
			w.WriteHeader(404)
		default:
			w.WriteHeader(500)
		}
	}))
	defer up.Close()
	app := isolatedApp(t, up.URL)
	for _, tc := range []struct {
		ids                             []string
		status, closed, missing, failed int
		result                          string
	}{
		{[]string{"ok", "ok", "gone", "failed"}, 200, 1, 1, 1, "error"},
		{[]string{"failed"}, 500, 0, 0, 1, "error"},
		{[]string{"gone", "failed"}, 200, 0, 1, 1, "error"},
		{[]string{"ok", "gone"}, 200, 1, 1, 0, "ok"},
		{[]string{"gone"}, 200, 0, 1, 0, "ok"},
	} {
		res := requestWorkspace(t, app, "POST", "/backends/primary/core", object{"op": "closeBatch", "body": object{"ids": tc.ids}}, "", tc.status)
		var result, detail string
		if err := app.db.QueryRow("SELECT result,detail FROM audit_logs WHERE action='core.closeBatch' ORDER BY id DESC LIMIT 1").Scan(&result, &detail); err != nil {
			t.Fatal(err)
		}
		if result != tc.result {
			t.Errorf("%v: audit result %q", tc.ids, result)
		}
		want := map[string]int{"closed": tc.closed, "missing": tc.missing, "failed": tc.failed}
		for _, raw := range []string{detail, res.Body.String()} {
			var got map[string]int
			if json.Unmarshal([]byte(raw), &got) != nil || !maps.Equal(got, want) {
				t.Errorf("%v: got %s, want %v", tc.ids, raw, want)
			}
			if tc.status != 200 {
				break
			}
		}
	}
}

func TestCloseBatchCancellationStopsDispatch(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, _ *http.Request) {
		t.Error("sent a delete after cancellation")
	}))
	defer up.Close()
	app := isolatedApp(t, up.URL)
	ep, err := app.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	r := httptest.NewRequestWithContext(ctx, "POST", "/", nil)
	app.handleCloseBatch(httptest.NewRecorder(), r, ep, object{"ids": []any{"one", "two"}})
	var result string
	var failed int
	if err := app.db.QueryRow("SELECT result,json_extract(detail,'$.failed') FROM audit_logs WHERE action='core.closeBatch'").Scan(&result, &failed); err != nil || result != "error" || failed != 2 {
		t.Fatalf("cancelled batch audit: %q %d %v", result, failed, err)
	}
}
