package main

import (
	"encoding/json"
	"net/netip"
	"os"
	"path/filepath"
	"testing"

	"hoprism/internal/geoip"
)

func TestBuildGeoIPFromDirAndManifest(t *testing.T) {
	dir := t.TempDir()
	v4 := "1.0.0.0,1.0.0.255,AU\n8.8.8.0,8.8.8.255,US\n"
	v6 := "2001:4860:4860::,2001:4860:4860:ffff:ffff:ffff:ffff:ffff,US\n"
	if err := os.WriteFile(filepath.Join(dir, "geo-whois-asn-country-ipv4.csv"), []byte(v4), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "geo-whois-asn-country-ipv6.csv"), []byte(v6), 0o600); err != nil {
		t.Fatal(err)
	}

	outPath := filepath.Join(dir, "out", "country.bin.gz")
	manifestPath := filepath.Join(dir, "out", "MANIFEST.json")
	if err := buildGeoIP(dir, "", "", outPath, manifestPath); err != nil {
		t.Fatalf("buildGeoIP failed: %v", err)
	}

	gzBytes, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatal(err)
	}
	db, err := geoip.LoadGzip(gzBytes)
	if err != nil {
		t.Fatalf("LoadGzip failed: %v", err)
	}
	if got := db.Lookup(netip.MustParseAddr("1.0.0.1")); got != "AU" {
		t.Fatalf("Lookup(1.0.0.1) = %q, want AU", got)
	}
	if got := db.Lookup(netip.MustParseAddr("2001:4860:4860::1")); got != "US" {
		t.Fatalf("Lookup(2001:4860:4860::1) = %q, want US", got)
	}

	rawManifest, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	var got manifest
	if err := json.Unmarshal(rawManifest, &got); err != nil {
		t.Fatal(err)
	}
	if got.SchemaVersion != 1 || got.Countries != 2 || got.IPv4Ranges != 2 || got.IPv6Ranges != 1 || got.OutputSHA256 != geoip.SHA256Hex(gzBytes) {
		t.Fatalf("unexpected manifest: %+v", got)
	}
}
