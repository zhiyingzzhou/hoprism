package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/fastschema/qjs"

	"hoprism/internal/pac"
)

func TestProxyPACPublication(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	connection := BackendInput{Name: "Primary", Url: "http://127.0.0.1:19001", Kind: "mihomo"}
	requestWorkspace(test, dashboard, "POST", "/backends", connection, "", 204)
	requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Name: "Secondary", Url: "http://127.0.0.1:19002", Kind: "smart"}, "", 204)
	var backends []Backend
	if err := json.Unmarshal(requestWorkspace(test, dashboard, "GET", "/backends", nil, "", 200).Body.Bytes(), &backends); err != nil || len(backends) != 2 {
		test.Fatal(backends, err)
	}
	const management = "/backends/primary/proxy-pac"
	document := func(method, path string, body any) ProxyPACDocument {
		test.Helper()
		var doc ProxyPACDocument
		reply := requestWorkspace(test, dashboard, method, path, body, "", 200)
		if err := json.Unmarshal(reply.Body.Bytes(), &doc); err != nil {
			test.Fatal(err)
		}
		return doc
	}
	serve := func(method, path string, status int) *httptest.ResponseRecorder {
		test.Helper()
		reply := httptest.NewRecorder()
		dashboard.routes().ServeHTTP(reply, newPanelRequest(method, "http://localhost"+path, nil))
		if reply.Code != status {
			test.Fatalf("%s returned %d instead of %d", method, reply.Code, status)
		}
		return reply
	}

	draft := ProxyPACDraft{
		Proxy:  "http://proxy.example:7890",
		Bypass: []string{"*.local", "192.168.*", "<local>", "[::1]", "test.example"},
		Script: `if (host === "extra.example") return "DIRECT";`,
	}
	start := document("GET", management, nil)
	if start.Path != nil || start.Revision != "" {
		test.Fatal("brand-new PAC unexpectedly published")
	}
	if start.Draft.Bypass == nil || len(start.Draft.Bypass) != 0 || start.Draft.Script != "" {
		test.Fatalf("new instance has unexpected PAC rules: %+v", start.Draft)
	}
	requestWorkspace(test, dashboard, "POST", management+"/preview", ProxyPACDraft{Proxy: "http://[::ffff:0.0.0.0]:7890"}, "", 400)
	preview := requestWorkspace(test, dashboard, "POST", management+"/preview", draft, "", 200)
	var source struct{ Text string }
	if err := json.Unmarshal(preview.Body.Bytes(), &source); err != nil || !strings.Contains(source.Text, `return "DIRECT"`) {
		test.Fatal(preview.Body.String(), err)
	}
	if document("GET", management, nil).Revision != "" {
		test.Fatal("preview saved the draft")
	}
	initial := document("PUT", management, ProxyPACChange{Draft: draft, Revision: start.Revision})
	path := ptr(initial.Path)
	reply := serve(http.MethodGet, path, 200)
	if reply.Header().Get("Content-Type") != pac.MediaType || reply.Header().Get("Cache-Control") != "no-store" || reply.Body.String() != source.Text {
		test.Fatal("PAC URL did not return the previewed script")
	}
	if body := serve(http.MethodHead, path, 200).Body.String(); body != "" {
		test.Fatal("HEAD returned a body")
	}
	secondary := strings.Replace(path, "/primary/", "/"+backends[1].Id+"/", 1)
	serve(http.MethodGet, secondary, 404)
	if document("GET", "/backends/"+backends[1].Id+"/proxy-pac", nil).Path != nil {
		test.Fatal("a second instance received the first PAC")
	}
	if initial.Draft.Bypass[1] != "192.168.0.0/16" {
		test.Fatal(initial.Draft.Bypass)
	}

	requestWorkspace(test, dashboard, "PUT", management, ProxyPACChange{Draft: draft, Revision: start.Revision}, "", 409)
	invalid := draft
	invalid.Script = `}; while (true) {} function injected() {`
	requestWorkspace(test, dashboard, "PUT", management, ProxyPACChange{Draft: invalid, Revision: initial.Revision}, "", 400)
	if current := document("GET", management, nil); current.Revision != initial.Revision {
		test.Fatal("invalid or stale write changed the publication")
	}
	draft.Proxy = "socks5://[2001:db8::2]:1080"
	updated := document("PUT", management, ProxyPACChange{Draft: draft, Revision: initial.Revision})
	if ptr(updated.Path) != path || !strings.Contains(serve(http.MethodGet, path, 200).Body.String(), "SOCKS5 [2001:db8::2]:1080") {
		test.Fatal("an update invalidated the established URL")
	}

	revoke := newPanelRequest(http.MethodDelete, "http://localhost/api"+management, nil)
	revoke.Header.Set("X-Hoprism-Source", backends[0].SourceVersion)
	revoke.Header.Set("X-Hoprism-Revision", updated.Revision)
	revoked := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(revoked, revoke)
	if revoked.Code != 200 {
		test.Fatal(revoked.Code, revoked.Body.String())
	}
	saved := document("GET", management, nil)
	if saved.Path != nil || saved.Draft.Proxy != draft.Proxy {
		test.Fatal("revocation lost settings or kept publishing", saved)
	}
	serve(http.MethodGet, path, 404)
	republished := document("PUT", management, ProxyPACChange{Draft: saved.Draft, Revision: saved.Revision})
	if ptr(republished.Path) == path {
		test.Fatal("an old URL was reused")
	}
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	serve(http.MethodGet, ptr(republished.Path), 200)
	connection.Name = "Renamed primary"
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", connection, "", 204)
	serve(http.MethodGet, ptr(republished.Path), 200)
	connection.Secret = new("changed")
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", connection, "", 204)
	serve(http.MethodGet, ptr(republished.Path), 404)
}

func TestProxyPACDefaultRoutes(test *testing.T) {
	runtime, err := qjs.New(qjs.Option{Context: test.Context(), CloseOnContextDone: true})
	if err != nil {
		test.Fatal(err)
	}
	defer runtime.Close()
	const ipv6Route = "PROXY [2001:db8::2]:48080; SOCKS5 [2001:db8::2]:48080; DIRECT;"
	for _, example := range []struct {
		name  string
		draft ProxyPACDraft
		route string
	}{
		{"mixed", ProxyPACDraft{Proxy: "http://mixed.example:7890", MixedPort: true}, "PROXY mixed.example:7890; SOCKS5 mixed.example:7890; DIRECT;"},
		{"mixed IPv6", ProxyPACDraft{Proxy: "http://[2001:db8::2]:48080", MixedPort: true}, ipv6Route},
		{"explicit bypass", ProxyPACDraft{Proxy: "http://[2001:db8::2]:48080", MixedPort: true, Bypass: []string{"office.test"}}, ipv6Route},
		{"HTTP only", ProxyPACDraft{Proxy: "http://http.example:8080"}, "PROXY http.example:8080"},
		{"SOCKS only", ProxyPACDraft{Proxy: "socks5://[::1]:1080"}, "SOCKS5 [::1]:1080"},
		{"custom complete script", ProxyPACDraft{Proxy: "http://mixed.example:7890", MixedPort: true, Script: `function FindProxyForURL(url, host) { return "DIRECT"; }`}, "DIRECT"},
		{"mixed port with conditional fragment", ProxyPACDraft{Proxy: "http://mixed.example:7890", MixedPort: true, Script: `if (host === "example.org") return "DIRECT";`}, "PROXY mixed.example:7890; SOCKS5 mixed.example:7890; DIRECT;"},
		{"custom body", ProxyPACDraft{Proxy: "http://mixed.example:7890", MixedPort: true, Script: `return proxy;`}, "PROXY mixed.example:7890; SOCKS5 mixed.example:7890; DIRECT;"},
	} {
		test.Run(example.name, func(test *testing.T) {
			_, text, err := pac.Prepare(test.Context(), make(chan struct{}, 2), example.draft)
			if err != nil {
				test.Fatal(err)
			}
			for _, host := range []string{"www.example.org", "localhost", "localhost.localhost", "127.0.0.1", "[::1]", "office.test"} {
				want := example.route
				if len(example.draft.Bypass) > 0 && host == example.draft.Bypass[0] {
					want = "DIRECT"
				}
				call := "\nFindProxyForURL(" + strconv.Quote("https://"+host+"/") + ", " + strconv.Quote(host) + ")"
				result, err := runtime.Eval("generated.pac", qjs.Code(text+call), qjs.TypeGlobal())
				if err != nil {
					test.Fatal(err)
				}
				route := result.String()
				result.Free()
				if route != want {
					test.Errorf("route for %s = %q, want %q", host, route, want)
				}
			}
		})
	}
	for _, address := range []string{"https://proxy.example:7890", "socks5://proxy.example:1080"} {
		if _, _, err := pac.Prepare(test.Context(), make(chan struct{}, 2), ProxyPACDraft{Proxy: address, MixedPort: true}); err == nil {
			test.Errorf("invalid mixed listener accepted: %s", address)
		}
	}
}

func TestProxyPACReadAndPreviewPreservePublishedBytes(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Name: "Primary", Url: "http://127.0.0.1:19001", Kind: "mihomo"}, "", 204)
	const management = "/backends/primary/proxy-pac"
	const old = "function FindProxyForURL(url, host) {\n  if (host === 'localhost') return 'DIRECT';\n  return 'PROXY saved.example:7890';\n}\n"
	entry := storedProxyPAC{Revision: "existing", Token: strings.Repeat("a", 48), Text: old, Draft: ProxyPACDraft{Proxy: "http://saved.example:7890", Bypass: []string{"localhost"}}}
	record, err := json.Marshal(entry)
	if err != nil {
		test.Fatal(err)
	}
	if _, err := dashboard.db.Exec(`INSERT INTO kv VALUES(?,?)`, dashboard.forBackend("primary").libraryKey("proxy-pac"), string(record)); err != nil {
		test.Fatal(err)
	}
	var opened ProxyPACDocument
	if err := json.Unmarshal(requestWorkspace(test, dashboard, "GET", management, nil, "", 200).Body.Bytes(), &opened); err != nil {
		test.Fatal(err)
	}
	if opened.Path == nil || opened.Draft.MixedPort || opened.Revision != entry.Revision || strings.Join(opened.Draft.Bypass, ",") != "localhost" {
		test.Fatalf("unexpected state after opening existing PAC: %+v", opened)
	}
	preview := ProxyPACDraft{Proxy: entry.Draft.Proxy, MixedPort: true}
	requestWorkspace(test, dashboard, "POST", management+"/preview", preview, "", 200)
	path := strings.TrimPrefix(*opened.Path, "/api")
	if got := requestWorkspace(test, dashboard, "GET", path, nil, "", 200).Body.String(); got != old {
		test.Fatal("viewing an existing PAC or previewing a new draft changed its published bytes")
	}
	requestWorkspace(test, dashboard, "PUT", management, ProxyPACChange{Draft: preview, Revision: opened.Revision}, "", 200)
	if got := requestWorkspace(test, dashboard, "GET", path, nil, "", 200).Body.String(); !strings.Contains(got, "SOCKS5 saved.example:7890; DIRECT;") {
		test.Fatalf("explicit publish did not update the same URL: %s", got)
	}
}

func TestProxyPACCompleteTemplate(test *testing.T) {
	const template = `"use strict";
throw new Error("PAC code must run on the client");
function isLocalSite(host) { return dnsDomainIs(host, ".inside.test"); }
function FindProxyForURL(url, host) {
  if (isLocalSite(host)) return "DIRECT";
  return "PROXY %proxy_host%:%mixed-port%; SOCKS5 %proxy_host%:%mixed-port%";
}`
	draft := ProxyPACDraft{Proxy: "http://[2001:db8::2]:48080", Bypass: []string{"*.inside.test"}, Script: template}
	normalized, text, err := pac.Prepare(context.Background(), make(chan struct{}, 2), draft)
	if err != nil || normalized.Script != template {
		test.Fatalf("complete template failed validation or changed the original draft: %v", err)
	}
	for _, part := range []string{
		`function isLocalSite(host)`, `PROXY [2001:db8::2]:48080; SOCKS5 [2001:db8::2]:48080`,
		`if (hostname.slice(-12) === ".inside.test") return "DIRECT";`, `return hoprismProxyForURL(url, host);`,
	} {
		if !strings.Contains(text, part) {
			test.Fatalf("generated PAC is missing %q: %s", part, text)
		}
	}

	for name, source := range map[string]string{
		"missing entry":                 `function myFunction() { return "DIRECT"; }`,
		"nested entry":                  `function other() { function FindProxyForURL() { return "DIRECT"; } }`,
		"misleading comment":            `// function FindProxyForURL(url, host) { return "DIRECT"; }`,
		"nonfunction entry":             `var FindProxyForURL = 8;`,
		"asynchronous entry":            `async function FindProxyForURL() { return "DIRECT"; }`,
		"generator entry":               `function* FindProxyForURL() { yield "DIRECT"; }`,
		"complete template with return": `function FindProxyForURL() { return "DIRECT"; } return "DIRECT";`,
	} {
		test.Run(name, func(test *testing.T) {
			draft.Script = source
			if _, _, err := pac.Prepare(context.Background(), make(chan struct{}, 2), draft); err == nil {
				test.Fatal("invalid PAC entry accepted")
			}
		})
	}
}
