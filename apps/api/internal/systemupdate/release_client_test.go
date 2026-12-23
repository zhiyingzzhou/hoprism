package systemupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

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
