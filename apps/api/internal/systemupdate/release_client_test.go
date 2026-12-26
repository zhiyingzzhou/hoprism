package systemupdate

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestNoProxySkipsControllerLookup(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("https_proxy", "")
	t.Setenv("NO_PROXY", "localhost,github.com:443")
	client := NewHTTPReleaseClient(DefaultRepository, "", "")
	via := client.proxiedCheck(t.Context(), func(context.Context) *url.URL {
		t.Fatal("direct release check must not query the controller")
		return nil
	})
	if via != nil {
		t.Fatal("expected a direct release check")
	}
}

func TestCheckPrefersProxyThenRetriesDirectly(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("https_proxy", "")
	t.Setenv("NO_PROXY", "localhost")
	var stall atomic.Bool
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if stall.Load() {
			<-r.Context().Done()
			return
		}
		_, _ = io.WriteString(w, `<feed><entry><id>tag:github.com,2008:Repository/1/v0.1.0</id><title>v0.1.0</title></entry></feed>`)
	}))
	defer origin.Close()
	var connects atomic.Int32
	var dropNext atomic.Bool
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect || r.Host != "example.com:443" {
			http.Error(w, "unexpected destination", 400)
			return
		}
		connects.Add(1)
		dst, err := net.Dial("tcp", origin.Listener.Addr().String())
		if err != nil {
			t.Error(err)
			return
		}
		defer func() { _ = dst.Close() }()
		src, _, err := http.NewResponseController(w).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer func() { _ = src.Close() }()
		if dropNext.Swap(false) {
			return
		}
		_, _ = io.WriteString(src, "HTTP/1.1 200 OK\r\n\r\n")
		go func() { _, _ = io.Copy(dst, src) }()
		_, _ = io.Copy(src, dst)
	}))
	defer proxy.Close()
	addr, _ := url.Parse(proxy.URL)
	client := NewHTTPReleaseClient(DefaultRepository, "", "")
	// example.com is covered by the httptest TLS certificate. No external dial.
	client.feedURL = "https://example.com/releases.atom"
	transport := client.metaClient.Transport.(*http.Transport)
	transport.TLSClientConfig = origin.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	transport.Proxy = nil
	var direct, resolved, failedProxy atomic.Int32
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		switch address {
		case "offline.test:8080":
			failedProxy.Add(1)
			return nil, &net.DNSError{Name: "offline.test"}
		case "example.com:443":
			direct.Add(1)
			if os.Getenv("NO_PROXY") == "example.com" {
				return nil, &net.DNSError{Name: "example.com"}
			}
			address = origin.Listener.Addr().String()
		default:
			if address != addr.Host {
				return nil, errors.New("unexpected dial target")
			}
		}
		return new(net.Dialer).DialContext(ctx, network, address)
	}
	svc := NewService(Options{Client: client, CheckProxy: func(context.Context) *url.URL {
		resolved.Add(1)
		return addr
	}})
	defer svc.Shutdown()
	info, err := svc.CheckVersion(t.Context(), true)
	if err != nil || !info.CheckSucceeded || info.LatestVersion != "v0.1.0" || connects.Load() != 1 || direct.Load() != 0 {
		t.Fatalf("check = %+v, err = %v, tunnels = %d", info, err, connects.Load())
	}
	dropNext.Store(true)
	info, err = svc.CheckVersion(t.Context(), true)
	if err != nil || !info.CheckSucceeded || connects.Load() != 3 || direct.Load() != 0 {
		t.Fatalf("a dropped tunnel should recover on the proxy: %+v, %v", info, err)
	}
	t.Setenv("HTTPS_PROXY", "http://offline.test:8080")
	info, err = svc.CheckVersion(t.Context(), true)
	if err != nil || !info.CheckSucceeded || failedProxy.Load() != 1 || direct.Load() != 1 || resolved.Load() != 2 {
		t.Fatalf("explicit proxy must precede direct retry without a controller lookup: %+v, %v", info, err)
	}
	t.Setenv("NO_PROXY", "example.com")
	info, err = svc.CheckVersion(t.Context(), true)
	if err != nil || info.WarningCode != "CHECK_DNS" || !info.Cached || info.CheckSucceeded || failedProxy.Load() != 1 || direct.Load() != 2 {
		t.Fatalf("NO_PROXY or stale result lost: %+v, %v", info, err)
	}
	t.Setenv("NO_PROXY", "localhost")
	stall.Store(true)
	start := time.Now()
	info, err = svc.CheckVersion(t.Context(), true)
	if err != nil || info.WarningCode != "CHECK_TIMEOUT" || !info.Cached || info.CheckSucceeded || time.Since(start) > 5*time.Second {
		t.Fatalf("stalled direct fallback must return cached data promptly: %+v, %v", info, err)
	}
}

func TestReleaseCheckFailurePolicy(t *testing.T) {
	for _, tc := range []struct {
		err   error
		code  string
		retry bool
	}{
		{releaseNetworkError(&net.DNSError{}), "CHECK_DNS", true},
		{releaseNetworkError(context.DeadlineExceeded), "CHECK_TIMEOUT", true},
		{releaseNetworkError(io.ErrUnexpectedEOF), "CHECK_UNREACHABLE", true},
		{releaseNetworkError(tls.RecordHeaderError{}), "CHECK_TLS", false},
		{releaseNetworkError(errors.New("redirect denied")), "CHECK_UNREACHABLE", false},
		{&releaseCheckError{statusCode: 503}, "CHECK_HTTP_ERROR", false},
	} {
		attempted := retryDirect(tc.err)
		code, _, _, _ := versionCheckWarning(tc.err)
		if attempted != tc.retry || code != tc.code {
			t.Errorf("%v: retry=%t code=%s", tc.err, attempted, code)
		}
	}
}

func TestValidateTrustedGitHubURL(t *testing.T) {
	valid := []string{
		"https://github.com/zhiyingzzhou/hoprism/releases.atom",
		"https://objects.githubusercontent.com/github-production-release-asset/123",
		"https://release-assets.githubusercontent.com/foo",
	}
	for _, raw := range valid {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatalf("parse %q: %v", raw, err)
		}
		if err := validateTrustedGitHubURL(u); err != nil {
			t.Fatalf("expected %q to be trusted: %v", raw, err)
		}
	}

	invalid := []string{
		"http://github.com/zhiyingzzhou/hoprism/releases.atom",
		"https://user:pass@github.com/zhiyingzzhou/hoprism",
		"https://evil-github.com/payload.tar.gz",
		"https://example.com/hoprism.tar.gz",
	}
	for _, raw := range invalid {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatalf("parse %q: %v", raw, err)
		}
		if err := validateTrustedGitHubURL(u); err == nil {
			t.Fatalf("expected %q to be rejected", raw)
		}
	}
}

func TestParseAtomFeed(t *testing.T) {
	raw := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.2.0</id>
    <updated>2026-12-13T10:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/zhiyingzzhou/hoprism/releases/tag/v0.2.0"/>
    <title>Hoprism v0.2.0</title>
    <content type="html">&lt;p&gt;Added self-update.&lt;/p&gt;&lt;p&gt;Fixed bugs.&lt;/p&gt;</content>
  </entry>
</feed>`)

	releases, err := parseAtomFeed(raw)
	if err != nil {
		t.Fatalf("parseAtomFeed error = %v", err)
	}
	if len(releases) != 1 {
		t.Fatalf("len(releases) = %d, want 1", len(releases))
	}
	rel := releases[0]
	if rel.TagName != "v0.2.0" || rel.Name != "Hoprism v0.2.0" || rel.PublishedAt != "2026-12-13T10:00:00Z" {
		t.Fatalf("unexpected release summary: %+v", rel)
	}
	if rel.Body != "Added self-update.\nFixed bugs." {
		t.Fatalf("unexpected cleaned body: %q", rel.Body)
	}
}

func TestHTTPReleaseClientFetchProbeAndDownload(t *testing.T) {
	payload := []byte("fake-tarball-payload")
	sum := sha256.Sum256(payload)
	wantHex := hex.EncodeToString(sum[:])

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases.atom":
			w.Header().Set("Content-Type", "application/atom+xml")
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/1/v0.2.0</id>
    <updated>2026-12-13T12:00:00Z</updated>
    <link rel="alternate" href="` + srv.URL + `/releases/tag/v0.2.0"/>
    <title>v0.2.0</title>
    <content type="html">&lt;p&gt;Release v0.2.0&lt;/p&gt;</content>
  </entry>
</feed>`))
		case "/download/v0.2.0/hoprism_0.2.0_linux_amd64.tar.gz":
			w.Header().Set("Content-Length", "20")
			if r.Method == http.MethodHead {
				w.WriteHeader(http.StatusOK)
				return
			}
			_, _ = w.Write(payload)
		case "/download/v0.2.0/checksums.txt":
			checksumBody := wantHex + "  hoprism_0.2.0_linux_amd64.tar.gz\n"
			if r.Method == http.MethodHead {
				w.WriteHeader(http.StatusOK)
				return
			}
			_, _ = w.Write([]byte(checksumBody))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := NewHTTPReleaseClient(DefaultRepository, srv.URL+"/releases.atom", "Hoprism/test")
	client.goos = "linux"
	client.goarch = "amd64"

	releases, err := client.FetchReleases(context.Background())
	if err != nil || len(releases) != 1 {
		t.Fatalf("FetchReleases = (%+v, %v)", releases, err)
	}
	assets := client.ProbeReleaseAssets(context.Background(), "v0.2.0", "v0.2.0")
	if len(assets) != 2 || assets[0].Size != int64(len(payload)) {
		t.Fatalf("ProbeReleaseAssets = %+v", assets)
	}

	dest := filepath.Join(t.TempDir(), "archive.tar.gz")
	var lastDownloaded int64
	gotHex, err := client.DownloadFile(context.Background(), assets[0].BrowserDownloadURL, dest, assets[0].Size, 1024, func(downloaded, total int64) {
		lastDownloaded = downloaded
	})
	if err != nil {
		t.Fatalf("DownloadFile error = %v", err)
	}
	if gotHex != wantHex {
		t.Fatalf("sha256 = %q, want %q", gotHex, wantHex)
	}
	if lastDownloaded != int64(len(payload)) {
		t.Fatalf("progress downloaded = %d, want %d", lastDownloaded, len(payload))
	}
	if gotBytes, err := os.ReadFile(dest); err != nil || string(gotBytes) != string(payload) {
		t.Fatalf("downloaded bytes mismatch: %v", err)
	}
}
