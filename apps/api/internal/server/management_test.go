package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func isolatedApp(test *testing.T, address string) *app {
	test.Helper()
	test.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	test.Setenv("HOPRISM_DATA", test.TempDir())
	test.Setenv("HOPRISM_BACKUPS", test.TempDir())
	dashboard, err := openApp()
	if err != nil {
		test.Fatal(err)
	}
	test.Cleanup(func() { _ = dashboard.close() })
	seedPrimaryBackend(test, dashboard, address, "fixture-controller-only")
	seedTestAdmin(test, dashboard)
	return dashboard
}

func TestDirectPanelAndControllerCredentialVisibility(test *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-controller-only" {
			w.WriteHeader(401)
			return
		}
		send(w, 200, object{"mode": "rule", "bind-address": "*", "secret": "redacted-credential", "authentication": []string{"redacted-credential"}, "tun": object{"enable": true, "extra": "redacted-credential"}})
	}))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	request := func(method, path, body, origin string, status int) string {
		test.Helper()
		req := newPanelRequest(method, "http://localhost/api"+path, strings.NewReader(body))
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		reply := httptest.NewRecorder()
		dashboard.routes().ServeHTTP(reply, req)
		if reply.Code != status {
			test.Fatalf("%s %s: status %d, want %d", method, path, reply.Code, status)
		}
		return reply.Body.String()
	}
	request("GET", "/backends", "", "", 200)
	request("POST", "/backends", "{}", "http://other.test", 403)
	if body := request("POST", "/backends/primary/core", `{"op":"config"}`, "", 200); strings.Contains(body, "redacted") || !strings.Contains(body, `"mode":"rule"`) || !strings.Contains(body, `"bind-address":"*"`) {
		test.Fatal("bad runtime config projection")
	}
	if body := request("GET", "/backends/primary/runtime-profile", "", "", 200); strings.Contains(body, "redacted") || !strings.Contains(body, `"runtime":{`) || !strings.Contains(body, `"tun":{"enable":true}`) {
		test.Fatal("unregistered profile must only expose public runtime settings")
	}
	request("POST", "/backends/primary/core", `{"op":"patch","body":{"bind-address":"*"}}`, "", 400)
	request("POST", "/backends", `{"kind":"mihomo","url":"http://test.invalid:9090","name":"test","secret":"redacted-credential"}`, "", 204)
	var items []Backend
	raw := request("GET", "/backends", "", "", 200)
	if json.Unmarshal([]byte(raw), &items) != nil || len(items) != 2 || strings.Contains(raw, "redacted") {
		test.Fatal("invalid controller summaries")
	}
	path := "/backends/" + items[1].Id
	if strings.Contains(request("GET", path, "", "", 200), "secret") {
		test.Fatal("returned write-only secret")
	}
	request("PUT", path, `{"kind":"mihomo","url":"http://new.invalid:9090","name":"new"}`, "", 400)
	request("PUT", path, `{"kind":"mihomo","url":"http://test.invalid:9090","name":"renamed"}`, "", 204)
	if endpoint, err := dashboard.endpoint(items[1].Id); err != nil || endpoint.Secret != "redacted-credential" {
		test.Fatal("credential lost after rename")
	}
}

func TestSubscriptionFormatsAndProtectedFields(test *testing.T) {
	ctx := context.Background()
	link := "trojan://private-fixture@proxy.invalid:443#Node"
	direct, err := normalize(ctx, ProfileInput{Content: "rules:\n  - MATCH,DIRECT"})
	if err != nil || len(indexNodes(direct)) != 0 || len(array(direct["proxy-groups"])) != 0 {
		test.Fatal("direct-only config", err)
	}
	for _, source := range []string{link, base64.StdEncoding.EncodeToString([]byte(link))} {
		cfg, err := normalize(ctx, ProfileInput{Content: source})
		if err != nil || indexNodes(cfg)["Node"] == nil || len(array(cfg["rules"])) != 1 {
			test.Fatal("share format not imported", err)
		}
	}
	input := ProfileInput{Content: `{"proxies":[{"name":"Edge","type":"http"}],"dns":{"listen":"0.0.0.0:53","enhanced-mode":"fake-ip"},"external-controller":"unused","secret":"unused"}`, Override: "dns:\n  enhanced-mode: redir-host\n  use-hosts: true\nmixed-port: 0"}
	cfg, err := normalize(ctx, input)
	if err != nil {
		test.Fatal(err)
	}
	if cfg["external-controller"] != nil || cfg["secret"] != nil || cfg["mixed-port"] != nil || obj(cfg["dns"])["listen"] != nil || obj(cfg["dns"])["enhanced-mode"] != "redir-host" {
		test.Fatal("overlay bypassed field ownership")
	}
	if _, err = normalize(ctx, ProfileInput{Content: `proxy-providers: {local: {type: file, path: config.yaml}}`}); err == nil {
		test.Fatal("accepted file provider")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "fixture") }))
	defer server.Close()
	if _, err := fetchSource(ctx, server.URL); err == nil {
		test.Fatal("loopback not blocked")
	}
	if content, err := fetchSource(ctx, server.URL, "127.0.0.1"); err != nil || content != "fixture" {
		test.Fatal("trusted fixture unavailable", err)
	}
	for _, ip := range []string{"::1", "::ffff:127.0.0.1", "169.254.0.1", "10.1.2.3", "fd01::1", "100.64.0.1"} {
		if publicAddress(netip.MustParseAddr(ip)) {
			test.Fatal("unexpected public address", ip)
		}
	}
}
