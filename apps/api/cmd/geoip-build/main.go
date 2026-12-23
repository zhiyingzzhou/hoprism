// Command geoip-build compiles IPv4 and IPv6 country CSV datasets into the embedded HGEO binary.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"hoprism/internal/geoip"
	"hoprism/internal/platform/fsutil"
)

type manifest struct {
	SchemaVersion int    `json:"schemaVersion"`
	GeneratedAt   string `json:"generatedAt"`
	IPv4Source    string `json:"ipv4Source"`
	IPv6Source    string `json:"ipv6Source"`
	IPv4SHA256    string `json:"ipv4Sha256"`
	IPv6SHA256    string `json:"ipv6Sha256"`
	OutputSHA256  string `json:"outputSha256"`
	Countries     int    `json:"countries"`
	IPv4Ranges    int    `json:"ipv4Ranges"`
	IPv6Ranges    int    `json:"ipv6Ranges"`
	SizeBytes     int    `json:"sizeBytes"`
}

func readSourceCSV(fromDir, filename, feedURL string) ([]byte, string, error) {
	if fromDir != "" {
		path := filepath.Join(fromDir, filename)
		data, err := os.ReadFile(path) // #nosec G304 -- fixed CSV names under the CLI input directory.
		if err != nil {
			return nil, "", err
		}
		if len(data) > geoip.MaxCSVBytes {
			return nil, "", fmt.Errorf("%s exceeds %d bytes", path, geoip.MaxCSVBytes)
		}
		return data, filename, nil
	}
	client := &http.Client{Timeout: 45 * time.Second}
	resp, err := client.Get(feedURL) // #nosec G107 -- CLI build tool fetches explicit/default GeoIP CSV feed
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", fmt.Errorf("fetch %s: HTTP %d", feedURL, resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, geoip.MaxCSVBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) > geoip.MaxCSVBytes {
		return nil, "", fmt.Errorf("%s exceeds %d bytes", feedURL, geoip.MaxCSVBytes)
	}
	return data, feedURL, nil
}

func shaHex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func buildGeoIP(fromDir, ipv4URL, ipv6URL, outPath, manifestPath string) error {
	v4CSV, v4Src, err := readSourceCSV(fromDir, "geo-whois-asn-country-ipv4.csv", ipv4URL)
	if err != nil {
		return fmt.Errorf("ipv4 input error: %w", err)
	}
	v6CSV, v6Src, err := readSourceCSV(fromDir, "geo-whois-asn-country-ipv6.csv", ipv6URL)
	if err != nil {
		return fmt.Errorf("ipv6 input error: %w", err)
	}

	db, gzBytes, err := geoip.BuildFromCSV(bytes.NewReader(v4CSV), bytes.NewReader(v6CSV))
	if err != nil {
		return fmt.Errorf("build failed: %w", err)
	}
	if err := fsutil.WriteAtomic(outPath, gzBytes, 0o755, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", outPath, err)
	}

	stats := db.Stats()
	m := manifest{
		SchemaVersion: 1,
		GeneratedAt:   time.Now().UTC().Format(time.RFC3339),
		IPv4Source:    v4Src,
		IPv6Source:    v6Src,
		IPv4SHA256:    shaHex(v4CSV),
		IPv6SHA256:    shaHex(v6CSV),
		OutputSHA256:  geoip.SHA256Hex(gzBytes),
		Countries:     stats.Countries,
		IPv4Ranges:    stats.IPv4Ranges,
		IPv6Ranges:    stats.IPv6Ranges,
		SizeBytes:     len(gzBytes),
	}
	rawManifest, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal manifest: %w", err)
	}
	if err := fsutil.WriteAtomic(manifestPath, append(rawManifest, '\n'), 0o755, 0o644); err != nil {
		return fmt.Errorf("write manifest: %w", err)
	}
	fmt.Printf("Generated %s: countries=%d, v4=%d, v6=%d, gz=%dB, sha256=%s\n",
		outPath, stats.Countries, stats.IPv4Ranges, stats.IPv6Ranges, len(gzBytes), m.OutputSHA256)
	return nil
}

func main() {
	fromDir := flag.String("from-dir", "", "Read geo-whois-asn-country-ipv4.csv and -ipv6.csv from a local directory")
	ipv4URL := flag.String("ipv4-url", geoip.DefaultIPv4URL, "IPv4 country CSV URL")
	ipv6URL := flag.String("ipv6-url", geoip.DefaultIPv6URL, "IPv6 country CSV URL")
	outPath := flag.String("out", filepath.Join("internal", "geoip", "data", "country.bin.gz"), "Output gzipped HGEO file path")
	manifestPath := flag.String("manifest", filepath.Join("internal", "geoip", "data", "MANIFEST.json"), "Output build manifest JSON path")
	flag.Parse()

	if err := buildGeoIP(*fromDir, *ipv4URL, *ipv6URL, *outPath, *manifestPath); err != nil {
		fmt.Fprintf(os.Stderr, "geoip-build: %v\n", err)
		os.Exit(1)
	}
}
