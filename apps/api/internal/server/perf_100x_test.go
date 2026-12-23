package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"testing"

	"hoprism/internal/contract"
	"hoprism/internal/pac"
	"hoprism/internal/platform/jsbox"
)

func makeLargeScriptConfig(nodes int) object {
	proxies := make([]any, nodes)
	for i := range nodes {
		proxies[i] = object{
			"name":   fmt.Sprintf("node-%04d", i),
			"type":   "ss",
			"server": fmt.Sprintf("198.51.100.%d", i%250+1),
			"port":   443,
			"cipher": "aes-256-gcm",
		}
	}
	rules := make([]any, nodes)
	for i := range nodes {
		rules[i] = fmt.Sprintf("DOMAIN-SUFFIX,svc-%04d.example.test,DIRECT", i)
	}
	return object{
		"mode":    "rule",
		"hosts":   object{"origin": "initial"},
		"proxies": proxies,
		"rules":   rules,
	}
}

func TestQuickJSLazyProxyParity(t *testing.T) {
	pool := jsbox.NewPool(2)
	slots := make(chan struct{}, 2)

	// 1. Lightweight edit without touching heavy sections preserves exact proxies & rules.
	cfg1 := makeLargeScriptConfig(500)
	lightScript := `function main(config, name) {
		config.mode = "global";
		config.hosts[name] = "updated";
		return config;
	}`
	out1, err := runProfileScriptPooled(t.Context(), pool, slots, cfg1, "p1", lightScript, nil)
	if err != nil {
		t.Fatalf("light script failed: %v", err)
	}
	if out1["mode"] != "global" || obj(out1["hosts"])["p1"] != "updated" {
		t.Fatalf("unexpected light output: %v", out1["hosts"])
	}
	if len(array(out1["proxies"])) != 500 || len(array(out1["rules"])) != 500 {
		t.Fatalf("heavy sections lost: proxies=%d rules=%d", len(array(out1["proxies"])), len(array(out1["rules"])))
	}

	// 2. Heavy read/mutate/delete/'in'/Object.keys parity.
	cfg2 := makeLargeScriptConfig(50)
	heavyScript := `function main(config) {
		if (!("proxies" in config)) throw new Error("missing proxies via in");
		const keys = Object.keys(config);
		if (!keys.includes("rules")) throw new Error("missing rules via ownKeys");
		config.proxies.push({ name: "extra", type: "direct" });
		delete config.rules;
		return config;
	}`
	out2, err := runProfileScriptPooled(t.Context(), pool, slots, cfg2, "p2", heavyScript, nil)
	if err != nil {
		t.Fatalf("heavy script failed: %v", err)
	}
	if len(array(out2["proxies"])) != 51 {
		t.Fatalf("expected 51 proxies, got %d", len(array(out2["proxies"])))
	}
	if _, exists := out2["rules"]; exists {
		t.Fatalf("expected rules to be deleted")
	}

	// 3. Global pollution discards pooled runtime so next call stays isolated.
	polluteScript := `function main(config) {
		globalThis.leakedSecret = "should-not-persist";
		config.pollutedRun = true;
		return config;
	}`
	if _, err := runProfileScriptPooled(t.Context(), pool, slots, object{}, "p3", polluteScript, nil); err != nil {
		t.Fatalf("pollute script failed: %v", err)
	}
	verifyScript := `function main(config) {
		if ("leakedSecret" in globalThis) throw new Error("global leak persisted");
		config.clean = true;
		return config;
	}`
	out4, err := runProfileScriptPooled(t.Context(), pool, slots, object{}, "p4", verifyScript, nil)
	if err != nil || out4["clean"] != true {
		t.Fatalf("expected clean isolated context after pollution, got out=%v err=%v", out4, err)
	}
}

func TestWorkspaceCacheCoherence(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"mode": "rule"})
	}))
	defer upstream.Close()
	s := isolatedApp(t, upstream.URL)

	// Warm cache via currentWorkspace.
	snap1, err := s.currentWorkspace()
	if err != nil || len(snap1.backends) == 0 {
		t.Fatalf("initial backends failed: %v", err)
	}

	// Raw s.db.Exec write must automatically bump dbWriteSeq via SQLite commit hook.
	if _, err := s.db.Exec(`INSERT OR REPLACE INTO kv VALUES(?,?)`, "panel:language", `"en"`); err != nil {
		t.Fatalf("raw db exec failed: %v", err)
	}
	var got string
	if err := s.getKV("panel:language", &got); err != nil || got != "en" {
		t.Fatalf("expected cache invalidation after raw s.db.Exec, got %q err=%v", got, err)
	}
}

func TestMemoryCeiling48MiBUnderLoad(t *testing.T) {
	prev := debug.SetMemoryLimit(48 << 20)
	defer debug.SetMemoryLimit(prev)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rules":
			rules := make([]object, 500)
			for i := range rules {
				rules[i] = object{"type": "DomainSuffix", "payload": fmt.Sprintf("r-%d.test", i), "proxy": "DIRECT", "extra": object{"hitCount": i, "missCount": 1}}
			}
			send(w, 200, object{"rules": rules})
		default:
			send(w, 200, object{"mode": "rule"})
		}
	}))
	defer upstream.Close()

	s := isolatedApp(t, upstream.URL)
	handler := s.routes()
	source := inventorySource(t, s, "primary")

	// Seed a PAC entry directly so ServeProxyPAC hits the cached fast path.
	pacToken := strings.Repeat("a", 48)
	pacJSON, _ := json.Marshal(pac.Stored{
		Revision: "r1",
		Token:    pacToken,
		Text:     "function FindProxyForURL(u, h) { return 'DIRECT'; }\n",
	})
	if _, err := s.db.Exec(`INSERT OR REPLACE INTO kv VALUES(?,?)`, s.forBackend("primary").libraryKey("proxy-pac"), string(pacJSON)); err != nil {
		t.Fatal(err)
	}
	s.dbWriteSeq.Add(1)
	_ = handler

	// Run concurrent workload mixing Bootstrap, ListProfiles, ServeProxyPAC, rulesSummary, and 3,000-node script enhance.
	largeCfg := makeLargeScriptConfig(3000)
	var wg sync.WaitGroup
	for g := range 4 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := range 10 {
				if id == 0 {
					r := httptest.NewRequest(http.MethodGet, "http://localhost/api/bootstrap", nil)
					w := httptest.NewRecorder()
					s.Bootstrap(w, r)
					if w.Code != http.StatusOK {
						t.Errorf("Bootstrap status=%d body=%s", w.Code, w.Body.String())
					}
				} else if id == 1 {
					r := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/profiles", nil)
					w := httptest.NewRecorder()
					s.ListProfiles(w, r, "primary", contract.ListProfilesParams{})
					if w.Code != http.StatusOK {
						t.Errorf("ListProfiles status=%d body=%s", w.Code, w.Body.String())
					}
				} else if id == 2 {
					req := httptest.NewRequest(http.MethodPost, "http://localhost/api/backends/primary/core", strings.NewReader(`{"op":"rulesSummary"}`))
					req.Header.Set("Content-Type", "application/json")
					w := httptest.NewRecorder()
					s.CoreOperation(w, req, "primary", contract.CoreOperationParams{XHoprismSource: &source})
					if w.Code != http.StatusOK {
						t.Errorf("rulesSummary status=%d body=%s", w.Code, w.Body.String())
					}
				} else if i < 2 {
					if _, err := enhanceProfilePooled(context.Background(), s.jsPool, s.scriptSlots, largeCfg, "mem", nil, contract.Enhancements{
						Script: `function main(c){ c.mode = "rule"; return c; }`,
					}); err != nil {
						t.Errorf("enhanceProfilePooled error: %v", err)
					}
				} else {
					req := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/proxy-pac/"+pacToken+"/proxy.pac", nil)
					w := httptest.NewRecorder()
					s.ServeProxyPAC(w, req, "primary", pacToken)
					if w.Code != http.StatusOK {
						t.Errorf("ServeProxyPAC status=%d body=%s", w.Code, w.Body.String())
					}
				}
			}
		}(g)
	}
	wg.Wait()

	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	t.Logf("MemStats under 48MiB limit: HeapAlloc=%.2fMiB HeapInuse=%.2fMiB Sys=%.2fMiB",
		float64(ms.HeapAlloc)/(1<<20), float64(ms.HeapInuse)/(1<<20), float64(ms.Sys)/(1<<20))
	if ms.HeapInuse >= 38<<20 {
		t.Fatalf("HeapInuse %.2fMiB exceeded 38MiB safety threshold under 48MiB GOMEMLIMIT", float64(ms.HeapInuse)/(1<<20))
	}
}

func BenchmarkProfileScript5000Nodes_LightEdit(b *testing.B) {
	pool := jsbox.NewPool(2)
	slots := make(chan struct{}, 2)
	cfg := makeLargeScriptConfig(5000)
	script := `function main(config, name) { config.mode = "rule"; config.hosts[name] = "ok"; return config; }`
	// Warm pool once.
	_, err := runProfileScriptPooled(b.Context(), pool, slots, cfg, "warm", script, nil)
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := runProfileScriptPooled(b.Context(), pool, slots, cfg, "bench", script, nil); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkProfileScript5000Nodes_Unpooled(b *testing.B) {
	slots := make(chan struct{}, 2)
	cfg := makeLargeScriptConfig(5000)
	script := `function main(config, name) { config.mode = "rule"; config.hosts[name] = "ok"; return config; }`
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := runProfileScriptPooled(b.Context(), nil, slots, cfg, "bench", script, nil); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkListProfilesCached(b *testing.B) {
	b.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	b.Setenv("HOPRISM_DATA", b.TempDir())
	b.Setenv("HOPRISM_BACKUPS", b.TempDir())
	s, err := openApp()
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = s.close() }()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"mode": "rule"})
	}))
	defer upstream.Close()

	_, err = s.db.Exec(`INSERT OR REPLACE INTO backends(id,input) VALUES('primary',?)`, fmt.Sprintf(`{"name":"Primary","kind":"mihomo","url":%q,"secret":"sec","managed":true,"sourceVersion":"v1"}`, upstream.URL))
	if err != nil {
		b.Fatal(err)
	}
	// Seed 20 profiles directly into the library table via summary JSON.
	for i := range 20 {
		id := fmt.Sprintf("prof-%02d", i)
		summary, _ := json.Marshal(contract.Profile{Id: id, Name: id, Groups: []string{}})
		input, _ := json.Marshal(contract.ProfileInput{Name: id, Content: "rules: ['MATCH,DIRECT']"})
		if _, err := s.db.Exec(`INSERT OR REPLACE INTO profiles(id,input,summary,config,backend) VALUES(?,?,?,?,?)`, id, string(input), string(summary), `{"rules":["MATCH,DIRECT"]}`, "primary"); err != nil {
			b.Fatal(err)
		}
	}
	s.dbWriteSeq.Add(1)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/backends/primary/profiles", nil)
		w := httptest.NewRecorder()
		s.ListProfiles(w, req, "primary", contract.ListProfilesParams{})
		if w.Code != http.StatusOK {
			b.Fatalf("status=%d body=%s", w.Code, w.Body.String())
		}
	}
}

func BenchmarkServeProxyPAC304(b *testing.B) {
	b.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	b.Setenv("HOPRISM_DATA", b.TempDir())
	b.Setenv("HOPRISM_BACKUPS", b.TempDir())
	s, err := openApp()
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = s.close() }()
	_, err = s.db.Exec(`INSERT OR REPLACE INTO backends(id,input) VALUES('primary',?)`, `{"name":"Primary","kind":"mihomo","url":"http://127.0.0.1:1","secret":"sec","managed":true,"sourceVersion":"v1"}`)
	if err != nil {
		b.Fatal(err)
	}
	pacToken := strings.Repeat("b", 48)
	pacJSON, _ := json.Marshal(pac.Stored{
		Revision: "r1",
		Token:    pacToken,
		Text:     "function FindProxyForURL(u, h) { return 'DIRECT'; }\n",
	})
	_, err = s.db.Exec(`INSERT OR REPLACE INTO kv VALUES(?,?)`, s.forBackend("primary").libraryKey("proxy-pac"), string(pacJSON))
	if err != nil {
		b.Fatal(err)
	}
	s.dbWriteSeq.Add(1)

	firstReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/proxy-pac/"+pacToken+"/proxy.pac", nil)
	firstW := httptest.NewRecorder()
	s.ServeProxyPAC(firstW, firstReq, "primary", pacToken)
	etag := firstW.Header().Get("ETag")
	if firstW.Code != http.StatusOK || etag == "" {
		b.Fatalf("initial PAC failed: status=%d etag=%q body=%s", firstW.Code, etag, strings.TrimSpace(firstW.Body.String()))
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/proxy-pac/"+pacToken+"/proxy.pac", nil)
		req.Header.Set("If-None-Match", etag)
		w := httptest.NewRecorder()
		s.ServeProxyPAC(w, req, "primary", pacToken)
		if w.Code != http.StatusNotModified {
			b.Fatalf("expected 304, got %d body=%s", w.Code, bytes.TrimSpace(w.Body.Bytes()))
		}
	}
}
