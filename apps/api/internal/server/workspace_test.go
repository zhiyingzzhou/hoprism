package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func cleanWorkspace(test *testing.T) {
	test.Helper()
	test.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	test.Setenv("HOPRISM_DATA", test.TempDir())
}

func bootWorkspace(test *testing.T) *app {
	test.Helper()
	dashboard, err := openApp()
	if err != nil {
		test.Fatal(err)
	}
	test.Cleanup(func() { _ = dashboard.close() })
	seedTestAdmin(test, dashboard)
	return dashboard
}

func requestWorkspace(test *testing.T, dashboard *app, method, path string, body any, origin string, status int) *httptest.ResponseRecorder {
	test.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		test.Fatal(err)
	}
	req := newPanelRequest(method, "http://localhost/api"+path, bytes.NewReader(raw))
	if parts := strings.Split(strings.SplitN(path, "?", 2)[0], "/"); len(parts) > 3 && parts[1] == "backends" {
		if target, err := dashboard.endpoint(parts[2]); err == nil {
			req.Header.Set("X-Hoprism-Source", target.SourceVersion)
		}
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	recorder := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(recorder, req)
	if recorder.Code != status {
		test.Fatalf("%s %s returned %d instead of %d", method, path, recorder.Code, status)
	}
	return recorder
}

func TestFreshWorkspaceAndLegacyDataNeedNoAccount(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	if headers := requestWorkspace(test, dashboard, "GET", "/workspace", nil, "", 200).Header(); headers.Get("Set-Cookie") != "" {
		test.Fatal("unexpected dashboard cookie")
	}
	for _, path := range []string{"/setup", "/login", "/session"} {
		requestWorkspace(test, dashboard, "POST", path, nil, "", 404)
	}
	if _, err := os.Stat(filepath.Join(os.Getenv("HOPRISM_DATA"), "setup-code")); !os.IsNotExist(err) {
		test.Fatal("unexpected pairing file")
	}
	if _, err := dashboard.db.Exec(`INSERT INTO kv VALUES('admin-hash','legacy-only')`); err != nil {
		test.Fatal(err)
	}
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	requestWorkspace(test, dashboard, "GET", "/backends", nil, "", 200)
}

func TestMixedProxyAddressFormat(test *testing.T) {
	for input, want := range map[string]string{
		"localhost:1": "localhost:1", "my-proxy:00080": "my-proxy:80",
		"PROXY.Example.:65535": "proxy.example:65535", "BÜCHER.example:7890": "xn--bcher-kva.example:7890",
		"192.168.1.5:7890": "192.168.1.5:7890", "[::1]:7890": "[::1]:7890",
		"[2001:0db8::1]:7890":       "[2001:db8::1]:7890",
		"[::ffff:192.168.1.5]:7890": "192.168.1.5:7890",
	} {
		if got := normalizedMixedProxyAddress(input); got != want {
			test.Errorf("normalize %q: got %q, want %q", input, got, want)
		}
	}
	for _, input := range []string{
		"proxy", ":7890", "proxy:", "proxy:0", "proxy:65536", "proxy:000080", "proxy:+80", "proxy:-1", "proxy:８０",
		"0.0.0.0:80", "[::]:80", "[::ffff:0.0.0.0]:80", "0x0:80", "0.0:80", "0177.0.0.1:80", "*:80", "*.example:80",
		"example..org:80", "a_b:80", "[proxy]:80", "[127.0.0.1]:80", "2001:db8::1:80", "[fe80::1%lo0]:80",
		"http://proxy:80", "user:pass@proxy:80", "user@proxy:80", "proxy:80/path", "proxy:80?query", "proxy:80#fragment",
		"$(command):80", "proxy;command:80", "proxy\nexample:80", "proxy:80\n",
	} {
		if got := normalizedMixedProxyAddress(input); got != "" {
			test.Errorf("accepted invalid proxy address %q as %q", input, got)
		}
	}
}

func TestBackendMixedProxyAddressLifecycle(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	controller := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, request *http.Request) {
		test.Errorf("editing a panel binding called the controller at %s", request.URL.Path)
	}))
	defer controller.Close()

	const first = "/backends/primary"
	input := BackendInput{Name: "Lab", Url: controller.URL, Kind: "mihomo", Secret: new("controller-test-secret"), MixedProxyAddress: new("My-Proxy.:07890")}
	for _, kind := range []string{"honk", "refind", "dae"} {
		unsupported := input
		unsupported.Kind = kind
		requestWorkspace(test, dashboard, "POST", "/backends", unsupported, "", 400)
	}
	requestWorkspace(test, dashboard, "POST", "/backends", input, "", 204)
	requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Name: "Lab", Url: controller.URL + "/secondary", Kind: "mihomo"}, "", 204)
	inventory := requestWorkspace(test, dashboard, "GET", "/backends", nil, "", 200).Body.Bytes()
	var backends []Backend
	if err := json.Unmarshal(inventory, &backends); err != nil || len(backends) != 2 || strings.Contains(string(inventory), "mixedProxyAddress") {
		test.Fatal("public inventory should contain two summaries without private proxy addresses", err)
	}
	address := func(path, want string) {
		test.Helper()
		var detail BackendInput
		body := requestWorkspace(test, dashboard, "GET", path, nil, "", 200).Body.Bytes()
		if err := json.Unmarshal(body, &detail); err != nil || detail.Secret != nil || ptr(detail.MixedProxyAddress) != want || (want == "" && detail.MixedProxyAddress != nil) {
			test.Errorf("unexpected editable binding for %s, wanted address %q with no secret", path, want)
		}
	}
	address(first, "my-proxy:7890")
	address("/backends/"+backends[1].Id, "")
	pac := requestWorkspace(test, dashboard, "PUT", first+"/proxy-pac", ProxyPACChange{Draft: ProxyPACDraft{Proxy: "http://pac.example:8080"}}, "", 200).Body.String()
	profile := ProfileInput{Content: "rules:\n  - MATCH,DIRECT"}
	requestWorkspace(test, dashboard, "POST", first+"/profiles", profile, "", 201)
	profiles := requestWorkspace(test, dashboard, "GET", first+"/profiles", nil, "", 200).Body.String()
	edit := func(value *string, status int) {
		test.Helper()
		input.MixedProxyAddress = value
		requestWorkspace(test, dashboard, "PUT", first, input, "", status)
	}
	version := backends[0].SourceVersion
	input.Name, input.Secret = "Renamed", nil
	edit(nil, 204)
	address(first, "my-proxy:7890")
	edit(new("http://user:password@proxy"), 400)
	address(first, "my-proxy:7890")
	edit(new(""), 204)
	address(first, "")
	edit(new("[::1]:28180"), 204)
	if inventorySource(test, dashboard, "primary") != version ||
		requestWorkspace(test, dashboard, "GET", first+"/proxy-pac", nil, "", 200).Body.String() != pac ||
		requestWorkspace(test, dashboard, "GET", first+"/profiles", nil, "", 200).Body.String() != profiles {
		test.Fatal("changing only the client address affected the source identity, PAC, or subscription library")
	}
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	address(first, "[::1]:28180")
	input.Secret = new("another-controller-test-secret")
	edit(nil, 204)
	address(first, "[::1]:28180")
	input.Secret = new("")
	edit(nil, 204)
	address(first, "[::1]:28180")
	input.Secret = new("replacement-controller-test-secret")
	edit(new("replacement:9099"), 204)
	requireSourceConflict(test, sourceRequest(test, dashboard.routes(), "PUT", "/primary", input, version), version)
	address(first, "replacement:9099")
	address("/backends/"+backends[1].Id, "")
	// Changing URL on a library-free controller resets mixedProxyAddress when omitted.
	secondary := BackendInput{Name: "Lab", Url: controller.URL + "/secondary", Kind: "mihomo", MixedProxyAddress: new("sec:7890")}
	requestWorkspace(test, dashboard, "PUT", "/backends/"+backends[1].Id, secondary, "", 204)
	address("/backends/"+backends[1].Id, "sec:7890")
	secondary.Url = controller.URL + "/secondary-moved"
	secondary.MixedProxyAddress = nil
	secondary.Secret = new("")
	requestWorkspace(test, dashboard, "PUT", "/backends/"+backends[1].Id, secondary, "", 204)
	address("/backends/"+backends[1].Id, "")
}

func TestEditBackendPreservesListOrder(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	primary := BackendInput{Name: "Primary", Kind: "mihomo", Url: "http://primary.fixture.invalid"}
	second := BackendInput{Name: "Second", Kind: "mihomo", Url: "http://second.fixture.invalid"}
	third := BackendInput{Name: "Third", Kind: "mihomo", Url: "http://third.fixture.invalid"}
	for _, input := range []BackendInput{primary, second, third} {
		requestWorkspace(test, dashboard, "POST", "/backends", input, "", http.StatusNoContent)
	}
	list := func() []Backend {
		test.Helper()
		var backends []Backend
		response := requestWorkspace(test, dashboard, "GET", "/backends", nil, "", http.StatusOK)
		if err := json.Unmarshal(response.Body.Bytes(), &backends); err != nil {
			test.Fatal(err)
		}
		return backends
	}
	want := list()
	if len(want) != 3 || want[0].Id != "primary" || want[1].Name != second.Name || want[2].Name != third.Name {
		test.Fatalf("unexpected initial backend list: %v", want)
	}
	path := "/backends/" + want[1].Id
	second.MixedProxyAddress = new("second-proxy.fixture.invalid:18080")
	requestWorkspace(test, dashboard, "PUT", path, second, "", http.StatusNoContent)
	if got := list(); !slices.Equal(got, want) {
		test.Fatalf("editing the proxy address changed backend order: got %v, want %v", got, want)
	}
	var saved BackendInput
	response := requestWorkspace(test, dashboard, "GET", path, nil, "", http.StatusOK)
	if err := json.Unmarshal(response.Body.Bytes(), &saved); err != nil {
		test.Fatal(err)
	}
	if got := ptr(saved.MixedProxyAddress); got != *second.MixedProxyAddress {
		test.Fatalf("saved backend proxy address is %q, want %q", got, *second.MixedProxyAddress)
	}
	second.Name = "Z renamed"
	requestWorkspace(test, dashboard, "PUT", path, second, "", http.StatusNoContent)
	want[1].Name = second.Name
	if got := list(); !slices.Equal(got, want) {
		test.Fatalf("renaming the backend changed backend order: got %v, want %v", got, want)
	}
}

func TestProbeReuseAndSettingsPersistence(test *testing.T) {
	cleanWorkspace(test)
	secret, updatedSecret := key(), key()
	upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/version" || req.Header.Get("Authorization") != "Bearer "+secret {
			writer.WriteHeader(401)
			return
		}
		send(writer, 200, object{"version": "v1.fixture"})
	}))
	defer upstream.Close()
	var otherRequests atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) { otherRequests.Add(1); writer.WriteHeader(401) }))
	defer other.Close()
	dashboard := bootWorkspace(test)
	seedPrimaryBackend(test, dashboard, upstream.URL, secret)
	seedTrustedHosts(test, dashboard, "old.internal")
	call := func(method, path string, body any, want int) *httptest.ResponseRecorder {
		return requestWorkspace(test, dashboard, method, path, body, "", want)
	}
	entry := BackendInput{Name: "网页改名", Kind: "mihomo", Url: upstream.URL}
	call("POST", "/backends/probe?id=primary", entry, 200)
	entry.Url = other.URL
	call("POST", "/backends/probe?id=primary", entry, 400)
	call("PUT", "/backends/primary", entry, 400)
	if otherRequests.Load() != 0 {
		test.Fatal("old credential was sent to a new destination")
	}
	entry.Secret = &updatedSecret
	call("POST", "/backends/probe", entry, 422)
	if otherRequests.Load() != 1 {
		test.Fatal("probe didn't reach test controller")
	}
	var list []Backend
	if err := json.Unmarshal(call("GET", "/backends", nil, 200).Body.Bytes(), &list); err != nil || len(list) != 1 || !list[0].Removable {
		test.Fatal("probe changed inventory or session")
	}
	entry.Url = upstream.URL
	call("PUT", "/backends/primary", entry, 204)
	call("PUT", "/workspace", object{"trustedSourceHosts": []string{"*.internal"}}, 400)
	call("PUT", "/workspace", object{"trustedSourceHosts": []string{"New.Internal", "new.internal"}}, 204)
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	stored, err := dashboard.endpoint("primary")
	if err != nil || stored.Secret != updatedSecret || stored.Name != entry.Name {
		test.Fatal("old environment overwrote controller")
	}
	var ws Workspace
	if err = json.Unmarshal(call("GET", "/workspace", nil, 200).Body.Bytes(), &ws); err != nil || len(ws.TrustedSourceHosts) != 1 || ws.TrustedSourceHosts[0] != "new.internal" {
		test.Fatal("old source policy overwrote web setting")
	}
	details := call("GET", "/backends/primary", nil, 200).Body.String()
	if strings.Contains(details, "secret") || strings.Contains(details, updatedSecret) {
		test.Fatal("write-only credential disclosed")
	}
	call("DELETE", "/backends/primary", nil, 204)
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	if _, err := dashboard.endpoint("primary"); err == nil {
		test.Fatal("deleted migrated entry reappeared")
	}
}

func TestRemoteInstanceLibraryDoesNotPublishOnStartup(test *testing.T) {
	cleanWorkspace(test)
	var requests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests.Add(1); w.WriteHeader(204) }))
	defer upstream.Close()
	home := test.TempDir()
	dashboard := bootWorkspace(test)
	seedPrimaryBackend(test, dashboard, upstream.URL, "")
	input := ProfileInput{Name: "draft", Content: `rules: ["MATCH,DIRECT"]`}
	requestWorkspace(test, dashboard, "POST", "/backends/primary/profiles", input, "", 201)
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	if requests.Load() != 0 {
		test.Fatal("binding, saving or restarting contacted core")
	}
	files, err := os.ReadDir(home)
	if err != nil || len(files) != 0 {
		test.Fatal("old mount was changed", err)
	}
	requestWorkspace(test, dashboard, "DELETE", "/backends/primary", nil, "", 409)
}
