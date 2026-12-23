package ipinfo

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestProviderParsers(t *testing.T) {
	t.Run("ip.sb", func(t *testing.T) {
		info, err := parseIPSb([]byte(`{
			"ip": " 198.51.100.10 ",
			"country_code": "us",
			"country": "United States",
			"region": "California",
			"city": "Los Angeles",
			"organization": "DMIT",
			"asn": 906,
			"asn_organization": "DMIT Cloud Services",
			"longitude": -118.27,
			"latitude": 34.05,
			"timezone": "America/Los_Angeles"
		}`))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if info.Ip != "198.51.100.10" || *info.CountryCode != "US" || *info.Asn != 906 || *info.Organization != "DMIT" || *info.AsnOrganization != "DMIT Cloud Services" || *info.City != "Los Angeles" || *info.Region != "California" || *info.Timezone != "America/Los_Angeles" {
			t.Fatalf("unexpected parsed info: %+v", info)
		}
		if info.Longitude == nil || *info.Longitude != float32(-118.27) || info.Latitude == nil || *info.Latitude != float32(34.05) {
			t.Fatalf("unexpected coordinates: %+v, %+v", info.Longitude, info.Latitude)
		}
	})

	t.Run("ipwho.is success and failure", func(t *testing.T) {
		info, err := parseIPWhois([]byte(`{
			"success": true,
			"ip": "2001:db8::1",
			"country_code": "JP",
			"country": "Japan",
			"region": "Tokyo",
			"city": "Tokyo",
			"longitude": 139.69,
			"latitude": 35.69,
			"connection": {"asn": 2516, "org": "KDDI", "isp": "KDDI Corporation"},
			"timezone": {"id": "Asia/Tokyo"}
		}`))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if info.Ip != "2001:db8::1" || *info.Asn != 2516 || *info.Organization != "KDDI" || *info.AsnOrganization != "KDDI Corporation" || *info.Timezone != "Asia/Tokyo" {
			t.Fatalf("unexpected parsed info: %+v", info)
		}
		if _, err := parseIPWhois([]byte(`{"success":false,"message":"reserved range"}`)); err == nil {
			t.Fatal("expected failure when ipwho.is returns success=false")
		}
	})

	t.Run("ipapi.is", func(t *testing.T) {
		info, err := parseIPApiIs([]byte(`{
			"ip": "198.51.100.20",
			"company": {"name": "Fallback Co"},
			"asn": {"asn": 13335, "org": "Cloudflare, Inc."},
			"location": {
				"country_code": "SG",
				"country": "Singapore",
				"state": "Central Singapore",
				"city": "Singapore",
				"longitude": 103.85,
				"latitude": 1.29,
				"timezone": "Asia/Singapore"
			}
		}`))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if *info.Region != "Central Singapore" || *info.Asn != 13335 || *info.Organization != "Cloudflare, Inc." {
			t.Fatalf("unexpected parsed info: %+v", info)
		}
	})

	t.Run("geojs.io string coordinates and zero coords", func(t *testing.T) {
		info, err := parseGeoJS([]byte(`{
			"ip": "198.51.100.30",
			"country_code": "GB",
			"country": "United Kingdom",
			"region": "England",
			"city": "London",
			"organization_name": "Example ISP",
			"asn": 64512,
			"longitude": "0",
			"latitude": "-0.12",
			"timezone": "Europe/London"
		}`))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if info.Longitude == nil || *info.Longitude != 0 || info.Latitude == nil || *info.Latitude != float32(-0.12) {
			t.Fatalf("expected explicit 0 coordinate to be preserved, got %v %v", info.Longitude, info.Latitude)
		}
	})

	t.Run("skk.moe cf-geoip", func(t *testing.T) {
		info, err := parseSKKMoe([]byte(`{
			"ip": "198.51.100.40",
			"country": "HK",
			"region": "Hong Kong",
			"city": "Hong Kong",
			"asOrg": "HKBN",
			"asn": 9269,
			"timezone": "Asia/Hong_Kong"
		}`))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if *info.CountryCode != "HK" || *info.Country != "HK" || info.Longitude != nil || info.Latitude != nil {
			t.Fatalf("unexpected parsed info: %+v", info)
		}
	})

	t.Run("ipapi.co AS prefix and error", func(t *testing.T) {
		info, err := parseIPApiCo([]byte(`{
			"ip": "198.51.100.50",
			"country_code": "DE",
			"country_name": "Germany",
			"region": "Hesse",
			"city": "Frankfurt am Main",
			"org": "Hetzner Online GmbH",
			"asn": "AS24940",
			"longitude": 8.68,
			"latitude": 50.11,
			"timezone": "Europe/Berlin"
		}`))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if *info.Asn != 24940 || *info.Country != "Germany" {
			t.Fatalf("unexpected parsed info: %+v", info)
		}
		if _, err := parseIPApiCo([]byte(`{"error":true,"reason":"RateLimited"}`)); err == nil {
			t.Fatal("expected failure when ipapi.co returns error=true")
		}
	})

	t.Run("rejects invalid IP", func(t *testing.T) {
		if _, err := parseIPSb([]byte(`{"ip":"not-an-ip"}`)); err == nil {
			t.Fatal("expected error for invalid IP")
		}
	})
}

func TestFetchWithProvidersFailoverThroughProxy(t *testing.T) {
	var proxyHits int
	var proxyCloses int
	proxyServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyHits++
		if r.Close {
			proxyCloses++
		}
		req, err := http.NewRequestWithContext(r.Context(), r.Method, r.URL.String(), nil)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		req.Header = r.Header.Clone()
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer func() { _ = resp.Body.Close() }()
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	}))
	defer proxyServer.Close()

	failingUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer failingUpstream.Close()

	healthyUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("User-Agent"), "Mozilla/5.0") {
			t.Errorf("expected browser-compatible User-Agent, got %q", r.Header.Get("User-Agent"))
		}
		if r.Header.Get("Cache-Control") != "no-cache" {
			t.Errorf("expected Cache-Control: no-cache, got %q", r.Header.Get("Cache-Control"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ip":"198.51.100.77","country_code":"US","country":"United States","asn":906}`)
	}))
	defer healthyUpstream.Close()

	proxyURL, err := url.Parse(proxyServer.URL)
	if err != nil {
		t.Fatal(err)
	}
	info, err := FetchWithProviders(context.Background(), proxyURL, []Provider{
		{Name: "broken", URL: failingUpstream.URL, Parse: parseIPSb},
		{Name: "healthy", URL: healthyUpstream.URL, Parse: parseIPSb},
	})
	if err != nil {
		t.Fatalf("expected failover success, got %v", err)
	}
	if info.Ip != "198.51.100.77" || *info.CountryCode != "US" || *info.Asn != 906 {
		t.Fatalf("unexpected info: %+v", info)
	}
	if proxyHits != 2 {
		t.Fatalf("expected 2 proxy requests (failover), got %d", proxyHits)
	}
	if proxyCloses != 2 {
		t.Fatalf("expected 2 non-keepalive proxy requests, got %d", proxyCloses)
	}
}

func TestFetchWithProvidersFastFailsWhenProxyUnreachable(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedAddr := ln.Addr().String()
	_ = ln.Close()

	proxyURL, _ := url.Parse("http://" + closedAddr)
	upstreamHits := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits++
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	_, err = FetchWithProviders(context.Background(), proxyURL, []Provider{
		{Name: "first", URL: upstream.URL, Parse: parseIPSb},
		{Name: "second", URL: upstream.URL, Parse: parseIPSb},
	})
	if err == nil || !strings.Contains(err.Error(), "无法连接内核代理端口") {
		t.Fatalf("expected fast-fail proxy dial error, got %v", err)
	}
	if upstreamHits != 0 {
		t.Fatalf("expected 0 upstream hits, got %d", upstreamHits)
	}
}
