package geoip

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestDefaultDBLookupsAndExclusions(t *testing.T) {
	db, err := DefaultDB()
	if err != nil {
		t.Fatalf("DefaultDB() error = %v", err)
	}
	if db.v4Count < 100_000 || db.v6Count < 50_000 {
		t.Fatalf("unexpectedly small DB: v4=%d v6=%d", db.v4Count, db.v6Count)
	}

	// Reject malformed country codes (JSON injection vector), uint64 wraparound, and trailing bytes
	badCountry := []byte{'H', 'G', 'E', 'O', 1, 1, 0, '"', 'A', 0, 0}
	if _, err := LoadBytes(badCountry); err == nil {
		t.Fatal("expected LoadBytes to reject non-alpha country code")
	}
	badTrailing := []byte{'H', 'G', 'E', 'O', 1, 1, 0, 'U', 'S', 0, 0, 0xaa}
	if _, err := LoadBytes(badTrailing); err == nil {
		t.Fatal("expected LoadBytes to reject trailing bytes")
	}
	afterLast := []byte{'H', 'G', 'E', 'O', 1, 1, 0, 'U', 'S', 2, 0, 0xff, 0xff, 0xff, 0xff, 0x0f, 0, 0, 0, 0, 0}
	if _, err := LoadBytes(afterLast); err == nil {
		t.Fatal("accepted another IPv4 range after 255.255.255.255")
	}
	badOverflow := []byte{'H', 'G', 'E', 'O', 1, 1, 0, 'U', 'S', 1, 0xff, 0xff, 0xff, 0xff, 0x0f, 10, 0, 0}
	if _, err := LoadBytes(badOverflow); err == nil {
		t.Fatal("expected LoadBytes to reject v4 delta overflow")
	}

	// Well-known public IPv4 & IPv6 addresses
	for _, tc := range []struct {
		ip   string
		want string
	}{
		{"8.8.8.8", "US"},
		{"1.1.1.1", "AU"},
		{"114.114.114.114", "CN"},
		{"202.214.238.85", "JP"},
		{"2001:4860:4860::8888", "US"},
		{"::ffff:8.8.8.8", "US"}, // IPv4-mapped IPv6
	} {
		addr := netip.MustParseAddr(tc.ip)
		got := db.Lookup(addr)
		if got == "" {
			t.Fatalf("Lookup(%s) returned empty, want %s", tc.ip, tc.want)
		}
		if got != tc.want {
			t.Fatalf("Lookup(%s) = %q, want %q", tc.ip, got, tc.want)
		}
	}

	// Non-public, bogon, CGNAT, Fake-IP, TEST-NET, loopback, multicast must ALWAYS return ""
	for _, nonPublic := range []string{
		"0.0.0.1",
		"10.0.0.1",
		"100.64.0.1",
		"127.0.0.1",
		"127.8.21.1",
		"169.254.1.1",
		"172.16.0.1",
		"192.0.0.1",
		"192.0.2.1",
		"192.168.1.1",
		"198.18.0.1",
		"198.19.255.254",
		"198.51.100.1",
		"203.0.113.1",
		"224.0.0.1",
		"255.255.255.255",
		"::1",
		"fe80::1",
		"fc00::1",
		"fd12:3456:789a::1",
		"2001:db8::1",
		"::ffff:192.168.1.1",
		"::ffff:198.18.0.2",
	} {
		addr := netip.MustParseAddr(nonPublic)
		if got := db.Lookup(addr); got != "" {
			t.Fatalf("Lookup(%s) = %q, want empty for non-public address", nonPublic, got)
		}
	}
}

func TestIsLANSource(t *testing.T) {
	for _, lan := range []string{
		"10.0.0.1",
		"172.16.0.5",
		"192.168.107.1",
		"100.64.1.2",
		"169.254.10.20",
		"fd00::1",
		"fe80::1",
		"::ffff:192.168.1.1",
	} {
		if !IsLANSource(netip.MustParseAddr(lan)) {
			t.Fatalf("IsLANSource(%s) = false, want true", lan)
		}
	}
	for _, nonLan := range []string{
		"127.0.0.1",
		"127.8.21.1",
		"::1",
		"192.0.2.1",
		"198.51.100.1",
		"203.0.113.1",
		"8.8.8.8",
		"2001:4860:4860::8888",
	} {
		if IsLANSource(netip.MustParseAddr(nonLan)) {
			t.Fatalf("IsLANSource(%s) = true, want false", nonLan)
		}
	}
}

func TestEnrichConnectionsFastPathAndPreservation(t *testing.T) {
	db, err := DefaultDB()
	if err != nil {
		t.Fatalf("DefaultDB: %v", err)
	}
	e := newEnricherWithDB(db, nil)
	defer e.Close()

	// Fast path: empty or null connections return exact same slice backing array
	for _, raw := range [][]byte{
		[]byte(`{"uploadTotal":1,"downloadTotal":2,"connections":null}`),
		[]byte(`{"uploadTotal":1,"downloadTotal":2,"connections":[]}`),
		[]byte(`{"uploadTotal":1,"downloadTotal":2}`),
	} {
		got := e.EnrichConnections(LookupEndpoint{}, raw)
		if &got[0] != &raw[0] {
			t.Fatalf("expected zero-copy return for %s", raw)
		}
	}

	// Private/test-net/invalid connections produce zero changes and preserve slice identity
	unchanged := []byte(`{"uploadTotal":10,"downloadTotal":20,"connections":[{"id":"c1","metadata":{"sourceIP":"192.168.1.2","destinationIP":"198.18.0.5","host":"sencha.fixture.invalid","sourceGeoIP":null,"destinationGeoIP":null},"chains":["🇯🇵 日本节点"]}]}`)
	gotUnchanged := e.EnrichConnections(LookupEndpoint{}, unchanged)
	if &gotUnchanged[0] != &unchanged[0] {
		t.Fatalf("expected zero-copy return when no connection is enriched, got %s", gotUnchanged)
	}

	// Never overwrite existing kernel GeoIP, preserve unknown fields, only use remoteDestination on DIRECT
	payload := []byte(`{
		"uploadTotal": 100,
		"downloadTotal": 200,
		"extraRoot": "keep-me",
		"connections": [
			{
				"id": "kernel-reported",
				"extraField": 42,
				"metadata": {
					"sourceIP": "192.168.1.1",
					"destinationIP": "8.8.8.8",
					"destinationGeoIP": ["ZZ", "de"],
					"sourceGeoIP": null,
					"customMeta": true
				},
				"chains": ["Proxy"]
			},
			{
				"id": "legacy-geoip",
				"metadata": {
					"destinationIP": "8.8.8.8",
					"geoip": "GB",
					"destinationGeoIP": null
				},
				"chains": ["Proxy"]
			},
			{
				"id": "dst-ip-lookup",
				"metadata": {
					"sourceIP": "192.168.107.1",
					"destinationIP": "202.214.238.85",
					"sourceGeoIP": null,
					"destinationGeoIP": null,
					"keepNested": {"a": 1}
				},
				"chains": ["Proxy"]
			},
			{
				"id": "direct-remote-dst",
				"metadata": {
					"sourceIP": "8.8.8.8",
					"destinationIP": "",
					"remoteDestination": "114.114.114.114",
					"sourceGeoIP": null,
					"destinationGeoIP": null
				},
				"chains": ["DIRECT"]
			},
			{
				"id": "proxied-remote-dst-ignored",
				"metadata": {
					"sourceIP": "192.168.1.1",
					"destinationIP": "",
					"remoteDestination": "82.110.128.61",
					"host": "localhost",
					"sourceGeoIP": null,
					"destinationGeoIP": null
				},
				"chains": ["🇯🇵 日本专线"]
			}
		]
	}`)

	out := e.EnrichConnections(LookupEndpoint{}, payload)
	if &out[0] == &payload[0] {
		t.Fatal("expected modified payload")
	}

	var parsed struct {
		ExtraRoot   string `json:"extraRoot"`
		Connections []struct {
			ID         string         `json:"id"`
			ExtraField int            `json:"extraField"`
			Metadata   map[string]any `json:"metadata"`
		} `json:"connections"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		t.Fatalf("unmarshal enriched output: %v", err)
	}
	if parsed.ExtraRoot != "keep-me" {
		t.Fatalf("lost root extra field: %q", parsed.ExtraRoot)
	}

	byID := map[string]struct {
		ExtraField int
		Metadata   map[string]any
	}{}
	for _, c := range parsed.Connections {
		byID[c.ID] = struct {
			ExtraField int
			Metadata   map[string]any
		}{ExtraField: c.ExtraField, Metadata: c.Metadata}
	}

	// kernel-reported must stay untouched
	kr := byID["kernel-reported"]
	if kr.ExtraField != 42 || kr.Metadata["customMeta"] != true {
		t.Fatalf("lost fields on kernel-reported: %+v", kr)
	}
	if got := kr.Metadata["destinationGeoIP"].([]any); len(got) != 2 || got[1] != "de" {
		t.Fatalf("kernel destinationGeoIP overwritten: %v", got)
	}

	// legacy geoip must not be overwritten
	lg := byID["legacy-geoip"]
	if lg.Metadata["destinationGeoIP"] != nil {
		t.Fatalf("legacy geoip connection should not overwrite destinationGeoIP: %v", lg.Metadata["destinationGeoIP"])
	}

	// dst-ip-lookup should get JP and preserve sourceGeoIP=null + keepNested
	di := byID["dst-ip-lookup"]
	if di.Metadata["sourceGeoIP"] != nil {
		t.Fatalf("LAN sourceIP should stay null, got %v", di.Metadata["sourceGeoIP"])
	}
	if got := di.Metadata["destinationGeoIP"].([]any); len(got) != 1 || got[0] != "JP" {
		t.Fatalf("dst-ip-lookup destinationGeoIP = %v, want [JP]", got)
	}
	if di.Metadata["keepNested"] == nil {
		t.Fatal("lost nested metadata field")
	}

	// direct-remote-dst should get CN dest and US public source
	dr := byID["direct-remote-dst"]
	if got := dr.Metadata["destinationGeoIP"].([]any); len(got) != 1 || got[0] != "CN" {
		t.Fatalf("direct-remote-dst destinationGeoIP = %v, want [CN]", got)
	}
	if got := dr.Metadata["sourceGeoIP"].([]any); len(got) != 1 || got[0] != "US" {
		t.Fatalf("direct-remote-dst sourceGeoIP = %v, want [US]", got)
	}

	// proxied-remote-dst-ignored must NOT use remoteDestination for destinationGeoIP,
	// but SHOULD record it in relayGeoIP.
	pr := byID["proxied-remote-dst-ignored"]
	if pr.Metadata["destinationGeoIP"] != nil {
		t.Fatalf("proxied remoteDestination must not be used for destinationGeoIP, got %v", pr.Metadata["destinationGeoIP"])
	}
	if got := pr.Metadata["relayGeoIP"].([]any); len(got) != 1 || got[0] != "GB" {
		t.Fatalf("proxied-remote-dst-ignored relayGeoIP = %v, want [GB]", got)
	}
	if dr.Metadata["relayGeoIP"] != nil {
		t.Fatalf("DIRECT connection must not populate relayGeoIP, got %v", dr.Metadata["relayGeoIP"])
	}
}

func TestEnrichConnectionsLocalOriginDetector(t *testing.T) {
	db, err := DefaultDB()
	if err != nil {
		t.Fatalf("DefaultDB: %v", err)
	}
	e := newEnricherWithDB(db, nil)
	defer e.Close()

	var calls atomic.Int32
	e.SetLocalIPDetector(func(_ context.Context) (netip.Addr, error) {
		calls.Add(1)
		return netip.MustParseAddr("180.164.65.14"), nil // CN
	})

	frame := []byte(`{"connections":[
		{"id":"lan","metadata":{"sourceIP":"192.168.107.1","destinationIP":"202.214.238.85","remoteDestination":"82.110.128.61","sourceGeoIP":null,"destinationGeoIP":null},"chains":["Proxy"]},
		{"id":"loopback","metadata":{"sourceIP":"127.8.21.1","destinationIP":"202.214.238.85","sourceGeoIP":null,"destinationGeoIP":null},"chains":["Proxy"]},
		{"id":"testnet","metadata":{"sourceIP":"192.0.2.1","destinationIP":"202.214.238.85","sourceGeoIP":null,"destinationGeoIP":null},"chains":["Proxy"]}
	]}`)

	// First call returns immediately without blocking and starts async local origin detection
	_ = e.EnrichConnections(LookupEndpoint{}, frame)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cc, _ := e.lookupLocalOriginCached(); cc == "CN" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if cc, _ := e.lookupLocalOriginCached(); cc != "CN" {
		t.Fatalf("expected cached local origin CN, got %q", cc)
	}

	out := e.EnrichConnections(LookupEndpoint{}, frame)
	var parsed struct {
		Connections []struct {
			ID       string `json:"id"`
			Metadata struct {
				SourceGeoIP      []string `json:"sourceGeoIP"`
				DestinationGeoIP []string `json:"destinationGeoIP"`
				RelayGeoIP       []string `json:"relayGeoIP"`
			} `json:"metadata"`
		} `json:"connections"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	byID := map[string]struct {
		Src   []string
		Dst   []string
		Relay []string
	}{}
	for _, c := range parsed.Connections {
		byID[c.ID] = struct {
			Src   []string
			Dst   []string
			Relay []string
		}{c.Metadata.SourceGeoIP, c.Metadata.DestinationGeoIP, c.Metadata.RelayGeoIP}
	}
	if got := byID["lan"]; len(got.Src) != 1 || got.Src[0] != "CN" || len(got.Dst) != 1 || got.Dst[0] != "JP" || len(got.Relay) != 1 || got.Relay[0] != "GB" {
		t.Fatalf("lan enriched = %+v, want Src=[CN] Dst=[JP] Relay=[GB]", got)
	}
	if got := byID["loopback"]; len(got.Src) != 0 {
		t.Fatalf("loopback sourceIP must stay null, got %v", got.Src)
	}
	if got := byID["testnet"]; len(got.Src) != 0 {
		t.Fatalf("testnet sourceIP must stay null, got %v", got.Src)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected 1 cached local IP detector call, got %d", calls.Load())
	}
}

func TestExtractFirstPublicIP(t *testing.T) {
	for _, tc := range []struct {
		body   string
		wantIP string
		wantOK bool
	}{
		{"180.164.65.14\n", "180.164.65.14", true},
		{"2001:4860:4860::8888", "2001:4860:4860::8888", true},
		{"Current IP Address: 180.164.65.14\n", "180.164.65.14", true},
		{"当前 IP：180.164.65.14  来自于：中国 上海 上海  电信", "180.164.65.14", true},
		{"192.168.1.1", "", false},
		{"127.0.0.1", "", false},
		{"", "", false},
	} {
		addr, ok := extractFirstPublicIP([]byte(tc.body))
		if ok != tc.wantOK {
			t.Fatalf("extractFirstPublicIP(%q) ok = %v, want %v", tc.body, ok, tc.wantOK)
		}
		if ok && addr.String() != tc.wantIP {
			t.Fatalf("extractFirstPublicIP(%q) = %q, want %q", tc.body, addr.String(), tc.wantIP)
		}
	}
}

func TestEnrichConnectionsAsyncDNSDeduplicationAndCoreDNSFallback(t *testing.T) {
	db, err := DefaultDB()
	if err != nil {
		t.Fatalf("DefaultDB: %v", err)
	}

	var coreDNSCalls atomic.Int32
	coreServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		coreDNSCalls.Add(1)
		name := r.URL.Query().Get("name")
		qtype := r.URL.Query().Get("type")
		switch name {
		case "youtube.example.com":
			if qtype == "A" {
				// Return Fake-IP first, then public JP IP
				_ = json.NewEncoder(w).Encode(map[string]any{
					"Status": 0,
					"Answer": []map[string]any{
						{"type": 1, "data": "198.18.0.10"},
						{"type": 1, "data": "202.214.238.85"},
					},
				})
				return
			}
		case "fallback.example.org":
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Status": 3})
	}))
	defer coreServer.Close()

	e := newEnricherWithDB(db, coreServer.Client())
	defer e.Close()

	var sysLookups atomic.Int32
	var sysMu sync.Mutex
	e.lookupIPs = func(_ context.Context, host string) ([]netip.Addr, error) {
		sysLookups.Add(1)
		sysMu.Lock()
		defer sysMu.Unlock()
		if host == "fallback.example.org" {
			return []netip.Addr{
				netip.MustParseAddr("198.18.0.99"),
				netip.MustParseAddr("114.114.114.114"),
			}, nil
		}
		return nil, nil
	}

	ep := LookupEndpoint{ID: "b1", Kind: "mihomo", URL: coreServer.URL, Secret: "secret-tok"}
	frame := []byte(`{"connections":[
		{"id":"1","metadata":{"host":"YouTube.Example.COM.","sourceIP":"192.168.1.2","destinationIP":"","sourceGeoIP":null,"destinationGeoIP":null},"chains":["Proxy"]},
		{"id":"2","metadata":{"host":"youtube.example.com","sourceIP":"192.168.1.2","destinationIP":"","sourceGeoIP":null,"destinationGeoIP":null},"chains":["Proxy"]}
	]}`)

	// First call returns immediately (non-blocking) and triggers a single deduplicated async lookup.
	start := time.Now()
	first := e.EnrichConnections(ep, frame)
	if elapsed := time.Since(start); elapsed > 50*time.Millisecond {
		t.Fatalf("EnrichConnections blocked for %v", elapsed)
	}
	if &first[0] != &frame[0] {
		t.Fatal("first cold call should not block or modify snapshot")
	}

	// Wait for async cache population.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cc, hit := e.lookupHostCached("youtube.example.com", false); hit && cc == "JP" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if cc, hit := e.lookupHostCached("youtube.example.com", false); !hit || cc != "JP" {
		t.Fatalf("expected cached JP for youtube.example.com, got hit=%v cc=%q", hit, cc)
	}
	if calls := coreDNSCalls.Load(); calls != 1 {
		t.Fatalf("expected 1 deduplicated core DNS call, got %d", calls)
	}

	// Second call hits cache synchronously and enriches both connections.
	second := e.EnrichConnections(ep, frame)
	var out struct {
		Connections []struct {
			Metadata struct {
				DestinationGeoIP []string `json:"destinationGeoIP"`
			} `json:"metadata"`
		} `json:"connections"`
	}
	if err := json.Unmarshal(second, &out); err != nil {
		t.Fatalf("unmarshal second: %v", err)
	}
	if len(out.Connections) != 2 ||
		len(out.Connections[0].Metadata.DestinationGeoIP) != 1 ||
		out.Connections[0].Metadata.DestinationGeoIP[0] != "JP" ||
		out.Connections[1].Metadata.DestinationGeoIP[0] != "JP" {
		t.Fatalf("unexpected enriched connections: %+v", out.Connections)
	}

	// Proxied connections must NOT fall back to host OS DNS when core DNS returns no answer.
	proxiedFrame := []byte(`{"connections":[{"id":"3p","metadata":{"host":"proxied.example.org","destinationGeoIP":null},"chains":["Proxy"]}]}`)
	_ = e.EnrichConnections(ep, proxiedFrame)
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, hit := e.lookupHostCached("proxied.example.org", false); hit {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if sysLookups.Load() != 0 {
		t.Fatalf("expected 0 system DNS lookups for proxied connection, got %d", sysLookups.Load())
	}

	// DIRECT connections fall back to host OS DNS when core DNS returns 404.
	fbFrame := []byte(`{"connections":[{"id":"3","metadata":{"host":"fallback.example.org","destinationGeoIP":null},"chains":["DIRECT"]}]}`)
	_ = e.EnrichConnections(ep, fbFrame)
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cc, hit := e.lookupHostCached("fallback.example.org", true); hit && cc == "CN" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if cc, hit := e.lookupHostCached("fallback.example.org", true); !hit || cc != "CN" {
		t.Fatalf("expected fallback CN, got hit=%v cc=%q", hit, cc)
	}
	if !e.isCoreDNSDisabled(ep.ID) {
		t.Fatal("expected core DNS to be marked disabled after 404")
	}
	if sysLookups.Load() != 1 {
		t.Fatalf("expected 1 system lookup fallback for DIRECT, got %d", sysLookups.Load())
	}
}

func BenchmarkLookupIPv4(b *testing.B) {
	db, err := DefaultDB()
	if err != nil {
		b.Fatal(err)
	}
	addrs := []netip.Addr{
		netip.MustParseAddr("8.8.8.8"),
		netip.MustParseAddr("202.214.238.85"),
		netip.MustParseAddr("114.114.114.114"),
		netip.MustParseAddr("192.168.1.1"),
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := range b.N {
		if db.Lookup(addrs[i&3]) == "ZZ" {
			b.Fatal("unexpected")
		}
	}
}

func BenchmarkLookupIPv6(b *testing.B) {
	db, err := DefaultDB()
	if err != nil {
		b.Fatal(err)
	}
	addr := netip.MustParseAddr("2001:4860:4860::8888")
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		if db.Lookup(addr) != "US" {
			b.Fatal("unexpected")
		}
	}
}

func TestBuildFromCSVAndLoadAuto(t *testing.T) {
	// Include reserved ranges (10.0.0.0/8, 198.18.0.0/15, 2001:db8::/32), XX/ZZ invalid codes,
	// adjacent coalescing ranges, and overlapping spans to verify exact compiler normalization.
	v4CSV := strings.Join([]string{
		"1.1.1.0,1.1.1.255,AU",
		"1.1.2.0,1.1.2.255,au",
		"10.0.0.0,10.255.255.255,US",
		"8.8.8.0,8.8.8.255,US",
		"8.8.8.128,8.8.9.255,JP",
		"198.18.0.0,198.19.255.255,DE",
		"9.9.9.0,9.9.9.255,ZZ",
		"9.9.10.0,9.9.10.255,XX",
	}, "\n")
	v6CSV := strings.Join([]string{
		"2001:db8::,2001:db8:ffff:ffff::,US",
		"2606:4700:4700::,2606:4700:4700:ffff::,SG",
	}, "\n")

	db, gzBytes, err := BuildFromCSV(strings.NewReader(v4CSV), strings.NewReader(v6CSV))
	if err != nil {
		t.Fatalf("BuildFromCSV error = %v", err)
	}
	if stats := db.Stats(); stats.Countries != 4 || stats.IPv4Ranges != 3 || stats.IPv6Ranges != 1 {
		t.Fatalf("unexpected DB stats = %+v", stats)
	}
	if got := db.Lookup(netip.MustParseAddr("1.1.1.1")); got != "AU" {
		t.Fatalf("1.1.1.1 = %q, want AU", got)
	}
	if got := db.Lookup(netip.MustParseAddr("8.8.8.8")); got != "US" {
		t.Fatalf("8.8.8.8 = %q, want US", got)
	}
	if got := db.Lookup(netip.MustParseAddr("8.8.9.1")); got != "JP" {
		t.Fatalf("8.8.9.1 = %q, want JP (non-overlapping tail after trim)", got)
	}
	if got := db.Lookup(netip.MustParseAddr("10.0.0.1")); got != "" {
		t.Fatalf("private IP must be excluded, got %q", got)
	}
	if got := db.Lookup(netip.MustParseAddr("198.18.0.5")); got != "" {
		t.Fatalf("Fake-IP must be excluded, got %q", got)
	}
	if got := db.Lookup(netip.MustParseAddr("9.9.9.9")); got != "" {
		t.Fatalf("ZZ code must be ignored, got %q", got)
	}
	if got := db.Lookup(netip.MustParseAddr("2606:4700:4700::1111")); got != "SG" {
		t.Fatalf("2606:4700:4700::1111 = %q, want SG", got)
	}
	if got := db.Lookup(netip.MustParseAddr("2001:db8::1")); got != "" {
		t.Fatalf("2001:db8::/32 must be excluded, got %q", got)
	}

	// Verify LoadAuto accepts both gzipped HGEO and uncompressed HGEO bytes.
	zr, err := gzip.NewReader(strings.NewReader(string(gzBytes)))
	if err != nil {
		t.Fatalf("gzip.NewReader error = %v", err)
	}
	rawBytes, err := io.ReadAll(zr)
	_ = zr.Close()
	if err != nil {
		t.Fatalf("read uncompressed HGEO error = %v", err)
	}
	dbFromRaw, recompressed, err := LoadAuto(rawBytes)
	if err != nil {
		t.Fatalf("LoadAuto(raw) error = %v", err)
	}
	if dbFromRaw.Lookup(netip.MustParseAddr("1.1.2.1")) != "AU" {
		t.Fatal("expected AU lookup from raw LoadAuto")
	}
	if len(recompressed) < 2 || recompressed[0] != 0x1f || recompressed[1] != 0x8b {
		t.Fatal("expected gzip magic header from LoadAuto(raw)")
	}
	if _, _, err := BuildFromCSV(strings.NewReader(""), strings.NewReader("")); err == nil {
		t.Fatal("expected empty CSV error")
	}
	if _, _, err := LoadAuto([]byte("not-hgeo")); err == nil {
		t.Fatal("expected corrupt payload error")
	}
}

func TestEnricherReplaceDBHotSwap(t *testing.T) {
	initial, _, err := BuildFromCSV(
		strings.NewReader("1.1.1.0,1.1.1.255,AU\n"),
		strings.NewReader("2606:4700::,2606:4700:ffff:ffff::,US\n"),
	)
	if err != nil {
		t.Fatal(err)
	}
	e := newEnricherWithDB(initial, nil)
	defer e.Close()
	e.mu.Lock()
	e.cache["cached.example"] = hostCacheEntry{cc: "OLD", expiresAt: e.now().Add(time.Hour)}
	e.localCC = "OLD"
	e.localExpiresAt = e.now().Add(time.Hour)
	e.mu.Unlock()

	cc, public := e.LookupIP(netip.MustParseAddr("1.1.1.1"))
	if !public || cc != "AU" {
		t.Fatalf("before swap: cc=%q public=%v, want AU true", cc, public)
	}
	if _, pubPriv := e.LookupIP(netip.MustParseAddr("10.0.0.1")); pubPriv {
		t.Fatal("expected private IP public=false")
	}

	replacement, _, err := BuildFromCSV(
		strings.NewReader("1.1.1.0,1.1.1.255,JP\n"),
		strings.NewReader("2606:4700::,2606:4700:ffff:ffff::,SG\n"),
	)
	if err != nil {
		t.Fatal(err)
	}
	e.ReplaceDB(replacement)

	if _, hit := e.lookupHostCached("cached.example", true); hit {
		t.Fatal("expected ReplaceDB to clear host cache")
	}
	if cc, _ := e.LookupIP(netip.MustParseAddr("1.1.1.1")); cc != "JP" {
		t.Fatalf("after swap: cc=%q, want JP", cc)
	}
	frame := []byte(`{"connections":[{"id":"c1","metadata":{"destinationIP":"1.1.1.1","sourceIP":"10.0.0.2","destinationGeoIP":null,"sourceGeoIP":null},"chains":["Proxy"]}]}`)
	out := e.EnrichConnections(LookupEndpoint{ID: "p1"}, frame)
	if !strings.Contains(string(out), `"destinationGeoIP":["JP"]`) {
		t.Fatalf("expected hot-swapped JP enrichment, got %s", out)
	}
}

func TestQueryCoreDNSDisablesOnlyOnUnsupportedStatus(t *testing.T) {
	var status int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
	}))
	defer srv.Close()
	e := newEnricherWithDB(nil, srv.Client())
	defer e.Close()
	ep := LookupEndpoint{ID: "b1", URL: srv.URL}

	status = http.StatusInternalServerError
	if _, disabled := e.queryCoreDNS(ep, "example.com", "A"); disabled {
		t.Fatal("transient HTTP 500 must not disable core DNS enrichment")
	}
	status = http.StatusNotFound
	if _, disabled := e.queryCoreDNS(ep, "example.com", "A"); !disabled {
		t.Fatal("HTTP 404 should disable core DNS enrichment")
	}
}
