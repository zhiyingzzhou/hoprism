package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"strings"
	"testing"

	"hoprism/internal/contract"
	"hoprism/internal/geoip"
)

func decodeGeoIPStatus(t *testing.T, body []byte) contract.GeoIPStatus {
	t.Helper()
	var out contract.GeoIPStatus
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("decode GeoIPStatus: %v (%s)", err, body)
	}
	return out
}

func TestGeoIPManagementLifecycleUpdateUploadResetAndPersistence(t *testing.T) {
	feedServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v4.csv":
			_, _ = w.Write([]byte("1.1.1.0,1.1.1.255,DE\n8.8.8.0,8.8.8.255,JP\n"))
		case "/v6.csv":
			_, _ = w.Write([]byte("2606:4700:4700::,2606:4700:4700:ffff::,SG\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer feedServer.Close()

	dashboard := isolatedApp(t, "http://127.0.0.1:1")
	roots := x509.NewCertPool()
	roots.AddCert(feedServer.Certificate())
	dashboard.sourceNetwork = &sourceNetwork{
		Roots: roots,
		Lookup: func(_ context.Context, _, host string) ([]netip.Addr, error) {
			if host != fixtureDomain {
				return nil, &net.DNSError{IsNotFound: true}
			}
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			if address != "93.184.216.34:443" {
				return nil, fmt.Errorf("unexpected dial target %s", address)
			}
			return (&net.Dialer{}).DialContext(ctx, network, feedServer.Listener.Addr().String())
		},
	}
	router := dashboard.routes()

	// 1. Initial status must reflect embedded database.
	recStatus := httptest.NewRecorder()
	router.ServeHTTP(recStatus, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip", nil))
	if recStatus.Code != http.StatusOK {
		t.Fatalf("GET /api/geoip failed: %d %s", recStatus.Code, recStatus.Body.String())
	}
	initial := decodeGeoIPStatus(t, recStatus.Body.Bytes())
	if initial.Source != contract.Embedded || initial.Countries < 200 || initial.Ipv4Ranges < 100_000 || initial.Sha256 == "" {
		t.Fatalf("unexpected initial embedded GeoIP status: %+v", initial)
	}

	// 2. Lookup checks public, private, and invalid IPs.
	recLookup := httptest.NewRecorder()
	router.ServeHTTP(recLookup, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip/lookup?ip=1.1.1.1", nil))
	if recLookup.Code != http.StatusOK {
		t.Fatalf("GET /api/geoip/lookup failed: %d %s", recLookup.Code, recLookup.Body.String())
	}
	var lookupRes contract.GeoIPLookupResult
	if err := json.Unmarshal(recLookup.Body.Bytes(), &lookupRes); err != nil {
		t.Fatal(err)
	}
	if !lookupRes.Public || lookupRes.Country == nil || *lookupRes.Country != "AU" {
		t.Fatalf("unexpected embedded 1.1.1.1 lookup: %+v", lookupRes)
	}

	recPriv := httptest.NewRecorder()
	router.ServeHTTP(recPriv, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip/lookup?ip=10.0.0.1", nil))
	if recPriv.Code != http.StatusOK {
		t.Fatalf("private lookup status=%d", recPriv.Code)
	}
	var privRes contract.GeoIPLookupResult
	_ = json.Unmarshal(recPriv.Body.Bytes(), &privRes)
	if privRes.Public || privRes.Country != nil {
		t.Fatalf("expected private non-public result, got %+v", privRes)
	}

	recInvalidIP := httptest.NewRecorder()
	router.ServeHTTP(recInvalidIP, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip/lookup?ip=not-an-ip", nil))
	if recInvalidIP.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid ip, got %d", recInvalidIP.Code)
	}

	// 3. Untrusted plain HTTP update source must be blocked.
	recBlocked := httptest.NewRecorder()
	router.ServeHTTP(recBlocked, newPanelRequest(
		http.MethodPost,
		"http://localhost/api/geoip/update",
		strings.NewReader(`{"ipv4Url":"http://127.0.0.1:8080/v4.csv","ipv6Url":"https://example.com/v6.csv"}`),
	))
	if recBlocked.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for untrusted HTTP update source, got %d %s", recBlocked.Code, recBlocked.Body.String())
	}

	// 4. Online update via HTTPS source compiles DB, hot-swaps lookups, persists to disk, and logs audit.
	updateBody := `{"ipv4Url":"https://` + fixtureDomain + `/v4.csv","ipv6Url":"https://` + fixtureDomain + `/v6.csv"}`
	recUpdate := httptest.NewRecorder()
	router.ServeHTTP(recUpdate, newPanelRequest(http.MethodPost, "http://localhost/api/geoip/update", strings.NewReader(updateBody)))
	if recUpdate.Code != http.StatusOK {
		t.Fatalf("POST /api/geoip/update failed: %d %s", recUpdate.Code, recUpdate.Body.String())
	}
	updated := decodeGeoIPStatus(t, recUpdate.Body.Bytes())
	if updated.Source != contract.Custom || updated.Countries != 3 || updated.Ipv4Ranges != 2 || updated.Ipv6Ranges != 1 || updated.UpdatedAt == nil {
		t.Fatalf("unexpected updated GeoIP status: %+v", updated)
	}
	if updated.Ipv4Url == nil || *updated.Ipv4Url != "https://"+fixtureDomain+"/v4.csv" {
		t.Fatalf("expected persisted custom ipv4Url, got %v", updated.Ipv4Url)
	}

	recLookupUpdated := httptest.NewRecorder()
	router.ServeHTTP(recLookupUpdated, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip/lookup?ip=1.1.1.1", nil))
	var lookupAfter contract.GeoIPLookupResult
	_ = json.Unmarshal(recLookupUpdated.Body.Bytes(), &lookupAfter)
	if lookupAfter.Country == nil || *lookupAfter.Country != "DE" {
		t.Fatalf("expected hot-swapped DE for 1.1.1.1, got %+v", lookupAfter)
	}

	// Reopen server on same DataDir/cfg and verify custom DB loads automatically at startup.
	cfgCopy := dashboard.cfg
	_ = dashboard.close()
	reopened, err := New(cfgCopy)
	if err != nil {
		t.Fatalf("reopen Server failed: %v", err)
	}
	defer func() { _ = reopened.close() }()
	reopenedRouter := reopened.routes()

	recReopenedLookup := httptest.NewRecorder()
	reopenedRouter.ServeHTTP(recReopenedLookup, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip/lookup?ip=2606:4700:4700::1111", nil))
	var reopenedLookupRes contract.GeoIPLookupResult
	_ = json.Unmarshal(recReopenedLookup.Body.Bytes(), &reopenedLookupRes)
	if reopenedLookupRes.Country == nil || *reopenedLookupRes.Country != "SG" {
		t.Fatalf("expected persisted SG across restart, got %+v", reopenedLookupRes)
	}

	// 5. Upload both uncompressed HGEO .bin and corrupt payload.
	_, gzBytes, err := geoip.BuildFromCSV(
		strings.NewReader("1.1.1.0,1.1.1.255,FR\n"),
		strings.NewReader(""),
	)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := gzip.NewReader(bytes.NewReader(gzBytes))
	if err != nil {
		t.Fatal(err)
	}
	rawHGEO, err := io.ReadAll(zr)
	_ = zr.Close()
	if err != nil {
		t.Fatal(err)
	}

	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	fw, err := mw.CreateFormFile("file", "custom.bin")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fw.Write(rawHGEO)
	_ = mw.Close()

	reqUpload := newPanelRequest(http.MethodPost, "http://localhost/api/geoip/upload", &mpBuf)
	reqUpload.Header.Set("Content-Type", mw.FormDataContentType())
	recUpload := httptest.NewRecorder()
	reopenedRouter.ServeHTTP(recUpload, reqUpload)
	if recUpload.Code != http.StatusOK {
		t.Fatalf("POST /api/geoip/upload failed: %d %s", recUpload.Code, recUpload.Body.String())
	}
	uploaded := decodeGeoIPStatus(t, recUpload.Body.Bytes())
	if uploaded.Source != contract.Custom || uploaded.Countries != 1 || uploaded.Ipv4Ranges != 1 {
		t.Fatalf("unexpected uploaded status: %+v", uploaded)
	}

	recLookupFR := httptest.NewRecorder()
	reopenedRouter.ServeHTTP(recLookupFR, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip/lookup?ip=1.1.1.1", nil))
	var lookupFR contract.GeoIPLookupResult
	_ = json.Unmarshal(recLookupFR.Body.Bytes(), &lookupFR)
	if lookupFR.Country == nil || *lookupFR.Country != "FR" {
		t.Fatalf("expected FR after upload, got %+v", lookupFR)
	}

	// Corrupt upload must fail with 400 and keep FR active.
	var badBuf bytes.Buffer
	badMW := multipart.NewWriter(&badBuf)
	badFW, _ := badMW.CreateFormFile("file", "bad.bin")
	_, _ = badFW.Write([]byte("invalid-hgeo-binary"))
	_ = badMW.Close()
	reqBad := newPanelRequest(http.MethodPost, "http://localhost/api/geoip/upload", &badBuf)
	reqBad.Header.Set("Content-Type", badMW.FormDataContentType())
	recBad := httptest.NewRecorder()
	reopenedRouter.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid HGEO upload, got %d", recBad.Code)
	}

	// 6. DELETE /api/geoip restores embedded DB, deletes custom file, and leaves audit trail.
	recReset := httptest.NewRecorder()
	reopenedRouter.ServeHTTP(recReset, newPanelRequest(http.MethodDelete, "http://localhost/api/geoip", nil))
	if recReset.Code != http.StatusOK {
		t.Fatalf("DELETE /api/geoip failed: %d %s", recReset.Code, recReset.Body.String())
	}
	reset := decodeGeoIPStatus(t, recReset.Body.Bytes())
	if reset.Source != contract.Embedded || reset.UpdatedAt != nil || reset.Sha256 != initial.Sha256 {
		t.Fatalf("expected embedded status after reset, got %+v", reset)
	}
	if _, statErr := os.Stat(reopened.geoIPFilePath()); !os.IsNotExist(statErr) {
		t.Fatalf("expected custom GeoIP file removed, stat err=%v", statErr)
	}

	recAudit := httptest.NewRecorder()
	reopenedRouter.ServeHTTP(recAudit, httptest.NewRequest(http.MethodGet, "http://localhost/api/audit-logs?action=geoip.upload", nil))
	if recAudit.Code != http.StatusOK || !strings.Contains(recAudit.Body.String(), `"action":"geoip.upload"`) {
		t.Fatalf("expected geoip.upload audit log entry, got %d %s", recAudit.Code, recAudit.Body.String())
	}
}

func TestApplyCustomGeoIPRejectsOversizedCompressedPayload(t *testing.T) {
	dashboard := isolatedApp(t, "http://127.0.0.1:1")
	oversized := make([]byte, maxGeoIPUploadBytes+1)
	if err := dashboard.applyCustomGeoIP(nil, oversized, "", ""); !errors.Is(err, errGeoIPTooLarge) {
		t.Fatalf("expected errGeoIPTooLarge, got %v", err)
	}
}
