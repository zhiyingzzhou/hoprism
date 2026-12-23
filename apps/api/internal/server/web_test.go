package server

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestPanelRevalidatesMutableFilesAcrossReleases(t *testing.T) {
	newer := time.Unix(1700000100, 0).UTC()
	for route, name := range map[string]string{
		"/profile": "index.html", "/sw.js": "sw.js", "/shell-appearance.js": "shell-appearance.js",
	} {
		t.Run(route, func(t *testing.T) {
			file := &fstest.MapFile{Data: []byte("release A"), ModTime: newer}
			handler := panelHandler(http.NotFoundHandler(), http.FS(fstest.MapFS{name: file}))
			request := func(modifiedSince, etag string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(http.MethodGet, route, nil)
				req.Header.Set("If-Modified-Since", modifiedSince)
				req.Header.Set("If-None-Match", etag)
				out := httptest.NewRecorder()
				handler.ServeHTTP(out, req)
				return out
			}
			for _, stamp := range []time.Time{newer, newer.Add(-time.Hour)} {
				file.ModTime = stamp
				reply := request(newer.Format(http.TimeFormat), "")
				if reply.Code != http.StatusOK || reply.Body.String() != "release A" {
					t.Fatalf("date-only client received %d %q for modification time %v", reply.Code, reply.Body.String(), stamp)
				}
			}
			first := request("", "").Header().Get("ETag")
			if first == "" {
				t.Fatal("missing content validator")
			}
			file.Data = []byte("release B")
			changed := request(newer.Format(http.TimeFormat), first)
			second := changed.Header().Get("ETag")
			if changed.Code != http.StatusOK || changed.Body.String() != "release B" || second == "" || second == first {
				t.Fatalf("changed bytes, same date and size: status %d, body %q, validator %q", changed.Code, changed.Body.String(), second)
			}
			if cached := request("", second); cached.Code != http.StatusNotModified || cached.Body.Len() != 0 || cached.Header().Get("ETag") != second {
				t.Fatalf("unchanged content: status %d, body %q, validator %q", cached.Code, cached.Body.String(), cached.Header().Get("ETag"))
			}
		})
	}
}

func TestPanelServesRoutesAndNegotiatesAssetEncoding(t *testing.T) {
	content := fstest.MapFS{
		"index.html":       {Data: []byte("panel shell")},
		"assets/app.js":    {Data: []byte("original")},
		"assets/app.js.gz": {Data: []byte("precompressed")},
	}
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) })
	handler := panelHandler(api, http.FS(content))
	for _, tc := range []struct {
		path, accept, encoding, body string
		code                         int
	}{
		{"/settings", "", "", "panel shell", 200},
		{"/assets/app.js", "br, gzip", "gzip", "precompressed", 200},
		{"/assets/app.js", "*;q=1, gzip;q=0", "", "original", 200},
		{"/assets/app.js", "identity", "", "original", 200},
		{"/assets/missing.js", "", "", "", 404},
		{"/api/unknown", "", "", "", 404},
		{"/metrics", "", "", "", 404},
		{"/assets/", "", "", "", 404},
	} {
		t.Run(tc.path+" "+tc.accept, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			req.Header.Set("Accept-Encoding", tc.accept)
			out := httptest.NewRecorder()
			handler.ServeHTTP(out, req)
			if out.Code != tc.code || out.Header().Get("Content-Encoding") != tc.encoding {
				t.Fatalf("got status %d, encoding %q", out.Code, out.Header().Get("Content-Encoding"))
			}
			if tc.code == 200 && out.Body.String() != tc.body {
				t.Fatalf("unexpected response body %q", out.Body.String())
			}
		})
	}
}

func TestPanelServesGzipOnlyAssetsWithFallbackDecompression(t *testing.T) {
	var gzBuf bytes.Buffer
	zw := gzip.NewWriter(&gzBuf)
	_, _ = zw.Write([]byte("console.log('hoprism');"))
	_ = zw.Close()

	content := fstest.MapFS{
		"index.html":        {Data: []byte("panel shell")},
		"assets/app.js.gz":  {Data: gzBuf.Bytes()},
		"assets/map.svg.gz": {Data: gzBuf.Bytes()},
	}
	handler := panelHandler(http.NotFoundHandler(), http.FS(content))

	// Gzip-capable browser receives compressed bytes directly with Content-Encoding: gzip
	reqGzip := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	reqGzip.Header.Set("Accept-Encoding", "gzip, deflate, br")
	outGzip := httptest.NewRecorder()
	handler.ServeHTTP(outGzip, reqGzip)
	if outGzip.Code != http.StatusOK || outGzip.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("gzip client got status=%d encoding=%q", outGzip.Code, outGzip.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(outGzip.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("unexpected Content-Type: %q", outGzip.Header().Get("Content-Type"))
	}
	if !bytes.Equal(outGzip.Body.Bytes(), gzBuf.Bytes()) {
		t.Fatal("gzip client did not receive precompressed bytes")
	}

	// Non-gzip client receives transparently decompressed plain JS without Content-Encoding
	reqPlain := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	reqPlain.Header.Set("Accept-Encoding", "identity")
	outPlain := httptest.NewRecorder()
	handler.ServeHTTP(outPlain, reqPlain)
	if outPlain.Code != http.StatusOK || outPlain.Header().Get("Content-Encoding") != "" {
		t.Fatalf("identity client got status=%d encoding=%q", outPlain.Code, outPlain.Header().Get("Content-Encoding"))
	}
	if outPlain.Body.String() != "console.log('hoprism');" {
		t.Fatalf("identity client got body %q", outPlain.Body.String())
	}

	// Missing asset returns 404
	outMissing := httptest.NewRecorder()
	handler.ServeHTTP(outMissing, httptest.NewRequest(http.MethodGet, "/assets/nope.js", nil))
	if outMissing.Code != http.StatusNotFound {
		t.Fatalf("missing asset status=%d, want 404", outMissing.Code)
	}
}

func TestPanelCachesEmbeddedZeroModTimeETag(t *testing.T) {
	content := fstest.MapFS{
		"index.html": {Data: []byte("<html>embedded</html>")},
		"sw.js":      {Data: []byte("self.addEventListener('install',()=>{});")},
	}
	handler := panelHandler(http.NotFoundHandler(), http.FS(content))

	first := httptest.NewRecorder()
	handler.ServeHTTP(first, httptest.NewRequest(http.MethodGet, "/", nil))
	etag := first.Header().Get("ETag")
	if first.Code != http.StatusOK || etag == "" {
		t.Fatalf("first request status=%d etag=%q", first.Code, etag)
	}
	if cc := first.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("Cache-Control = %q, want no-cache", cc)
	}

	req304 := httptest.NewRequest(http.MethodGet, "/", nil)
	req304.Header.Set("If-None-Match", etag)
	cached := httptest.NewRecorder()
	handler.ServeHTTP(cached, req304)
	if cached.Code != http.StatusNotModified || cached.Body.Len() != 0 || cached.Header().Get("ETag") != etag {
		t.Fatalf("cached request status=%d bodyLen=%d etag=%q", cached.Code, cached.Body.Len(), cached.Header().Get("ETag"))
	}
}

func TestPanelHandlerForwardsMetricsToAPI(t *testing.T) {
	content := fstest.MapFS{
		"index.html": {Data: []byte("<html>panel</html>")},
	}
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/metrics" {
			_, _ = w.Write([]byte("hoprism_http_requests_total 1\n"))
			return
		}
		http.NotFound(w, r)
	})
	handler := panelHandler(api, http.FS(content))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "hoprism_http_requests_total") {
		t.Fatalf("expected /metrics to reach API handler, got status=%d body=%q", rec.Code, rec.Body.String())
	}
}

func testBootFixtures(t *testing.T) (string, []byte, []byte) {
	t.Helper()
	indexHTML := []byte(`<!doctype html><html lang="zh-CN" data-boot-surface="pending"><body><div id="root"><!--boot-outline:start-->PENDING_ZH<!--boot-outline:end--></div></body></html>`)
	manifest, err := json.Marshal(bootManifest{
		"zh-CN": {
			"pending":       "PENDING_ZH",
			"workspace":     "WORKSPACE_ZH",
			"first-connect": "FIRST_CONNECT_ZH",
			"auth-local":    "AUTH_LOCAL_ZH",
			"auth-setup":    "AUTH_SETUP_ZH",
		},
		"en-US": {
			"pending":       "PENDING_EN",
			"workspace":     "WORKSPACE_EN",
			"first-connect": "FIRST_CONNECT_EN",
			"auth-local":    "AUTH_LOCAL_EN",
			"auth-setup":    "AUTH_SETUP_EN",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), indexHTML, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, bootManifestFile), manifest, 0o600); err != nil {
		t.Fatal(err)
	}
	return dir, indexHTML, manifest
}

func TestPanelServesBootSurfaceByWorkspaceAndLanguage(t *testing.T) {
	t.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	t.Setenv("HOPRISM_DATA", t.TempDir())
	t.Setenv("HOPRISM_BACKUPS", t.TempDir())
	dashboard, err := openApp()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dashboard.close() })

	webDir, _, _ := testBootFixtures(t)
	root, err := os.OpenRoot(webDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = root.Close() })
	handler := panelHandlerWithBoot(dashboard.Routes(), http.FS(root.FS()), dashboard.resolveBootHint)

	// Direct request for boot-surfaces.json must return 404.
	manifestRec := httptest.NewRecorder()
	handler.ServeHTTP(manifestRec, httptest.NewRequest(http.MethodGet, "/boot-surfaces.json", nil))
	if manifestRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for /boot-surfaces.json, got %d", manifestRec.Code)
	}

	// Uninitialized panel (0 users) serves auth-setup boot surface with private no-cache and Vary: Cookie, Accept-Language.
	setupReq := httptest.NewRequest(http.MethodGet, "/", nil)
	setupRec := httptest.NewRecorder()
	handler.ServeHTTP(setupRec, setupReq)
	if setupRec.Code != http.StatusOK {
		t.Fatalf("GET /: status=%d", setupRec.Code)
	}
	if cc := setupRec.Header().Get("Cache-Control"); cc != "no-cache, private" {
		t.Fatalf("Cache-Control = %q, want no-cache, private", cc)
	}
	if !strings.Contains(strings.Join(setupRec.Header().Values("Vary"), ","), "Accept-Language") {
		t.Fatalf("missing Vary: Accept-Language, got %v", setupRec.Header().Values("Vary"))
	}
	if !strings.Contains(setupRec.Body.String(), `lang="zh-CN" data-boot-surface="auth-setup"`) || !strings.Contains(setupRec.Body.String(), "AUTH_SETUP_ZH") || strings.Contains(setupRec.Body.String(), "<!--boot-outline:") {
		t.Fatalf("unexpected auth-setup HTML: %s", setupRec.Body.String())
	}

	// Seed admin and authenticate; 0 backends serves first-connect.
	adminID := seedTestAdmin(t, dashboard)
	cookies := loginTestUser(t, handler, testAdminUsername, testAdminPassword)
	withAuth := func(req *http.Request) *http.Request {
		for _, c := range cookies {
			req.AddCookie(c)
		}
		return req
	}

	firstRec := httptest.NewRecorder()
	handler.ServeHTTP(firstRec, withAuth(httptest.NewRequest(http.MethodGet, "/", nil)))
	if firstRec.Code != http.StatusOK {
		t.Fatalf("authenticated GET /: status=%d", firstRec.Code)
	}
	if !strings.Contains(firstRec.Body.String(), `lang="zh-CN" data-boot-surface="first-connect"`) || !strings.Contains(firstRec.Body.String(), "FIRST_CONNECT_ZH") {
		t.Fatalf("unexpected first-connect HTML: %s", firstRec.Body.String())
	}
	firstETag := firstRec.Header().Get("ETag")
	if firstETag == "" {
		t.Fatal("missing ETag")
	}

	// Matching If-None-Match returns 304 Not Modified.
	cachedReq := withAuth(httptest.NewRequest(http.MethodGet, "/rules", nil))
	cachedReq.Header.Set("If-None-Match", firstETag)
	cachedRec := httptest.NewRecorder()
	handler.ServeHTTP(cachedRec, cachedReq)
	if cachedRec.Code != http.StatusNotModified {
		t.Fatalf("expected 304 for matching ETag, got %d", cachedRec.Code)
	}

	// English Accept-Language renders en-US boot surface.
	enReq := withAuth(httptest.NewRequest(http.MethodGet, "/", nil))
	enReq.Header.Set("Accept-Language", "en-US,en;q=0.9")
	enRec := httptest.NewRecorder()
	handler.ServeHTTP(enRec, enReq)
	if !strings.Contains(enRec.Body.String(), `lang="en-US" data-boot-surface="first-connect"`) || !strings.Contains(enRec.Body.String(), "FIRST_CONNECT_EN") {
		t.Fatalf("unexpected en-US HTML: %s", enRec.Body.String())
	}

	// Adding a backend switches boot surface to workspace and invalidates prior ETag.
	seedPrimaryBackend(t, dashboard, "http://127.0.0.1:9090", "secret")
	wsReq := withAuth(httptest.NewRequest(http.MethodGet, "/", nil))
	wsReq.Header.Set("If-None-Match", firstETag)
	wsRec := httptest.NewRecorder()
	handler.ServeHTTP(wsRec, wsReq)
	if wsRec.Code != http.StatusOK {
		t.Fatalf("expected 200 after workspace change, got %d", wsRec.Code)
	}
	if !strings.Contains(wsRec.Body.String(), `data-boot-surface="workspace"`) || !strings.Contains(wsRec.Body.String(), "WORKSPACE_ZH") {
		t.Fatalf("unexpected workspace HTML: %s", wsRec.Body.String())
	}
	if wsRec.Header().Get("ETag") == firstETag {
		t.Fatal("expected ETag to change between first-connect and workspace")
	}

	// Saved English preference overrides zh-CN Accept-Language.
	if _, err := dashboard.db.Exec(`INSERT OR REPLACE INTO user_preferences(user_id, value) VALUES(?, '{"language":"en-US"}')`, adminID); err != nil {
		t.Fatal(err)
	}
	prefReq := withAuth(httptest.NewRequest(http.MethodGet, "/", nil))
	prefReq.Header.Set("Accept-Language", "zh-CN")
	prefRec := httptest.NewRecorder()
	handler.ServeHTTP(prefRec, prefReq)
	if !strings.Contains(prefRec.Body.String(), `lang="en-US" data-boot-surface="workspace"`) || !strings.Contains(prefRec.Body.String(), "WORKSPACE_EN") {
		t.Fatalf("unexpected saved-language HTML: %s", prefRec.Body.String())
	}
}

func TestPanelServesPrivateAuthBootSurface(t *testing.T) {
	t.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	t.Setenv("HOPRISM_DATA", t.TempDir())
	t.Setenv("HOPRISM_BACKUPS", t.TempDir())
	t.Setenv("HOPRISM_SESSION_SECRET", "0123456789abcdef0123456789abcdef")

	dashboard, err := openApp()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dashboard.close() })
	adminID := seedTestAdmin(t, dashboard)
	if _, err := dashboard.db.Exec(`INSERT OR REPLACE INTO user_preferences(user_id, value) VALUES(?, '{"language":"en-US"}')`, adminID); err != nil {
		t.Fatal(err)
	}

	_, indexHTML, manifest := testBootFixtures(t)
	embedded := fstest.MapFS{
		"index.html":     {Data: indexHTML},
		bootManifestFile: {Data: manifest},
	}
	handler := panelHandlerWithBoot(dashboard.Routes(), http.FS(embedded), dashboard.resolveBootHint)

	// Unauthenticated request gets auth-local in request language (zh-CN), ignoring saved settings, with private Vary: Cookie.
	unauthReq := httptest.NewRequest(http.MethodGet, "/", nil)
	unauthReq.Header.Set("Accept-Language", "zh-CN")
	unauthRec := httptest.NewRecorder()
	handler.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusOK {
		t.Fatalf("unauth GET /: status=%d", unauthRec.Code)
	}
	if cc := unauthRec.Header().Get("Cache-Control"); cc != "no-cache, private" {
		t.Fatalf("Cache-Control = %q, want no-cache, private", cc)
	}
	vary := strings.Join(unauthRec.Header().Values("Vary"), ",")
	if !strings.Contains(vary, "Cookie") || !strings.Contains(vary, "Accept-Language") {
		t.Fatalf("expected Vary Cookie and Accept-Language, got %v", unauthRec.Header().Values("Vary"))
	}
	if !strings.Contains(unauthRec.Body.String(), `lang="zh-CN" data-boot-surface="auth-local"`) || !strings.Contains(unauthRec.Body.String(), "AUTH_LOCAL_ZH") {
		t.Fatalf("unexpected unauth HTML: %s", unauthRec.Body.String())
	}

	// Authenticate and verify subsequent GET / renders first-connect in saved en-US.
	cookies := loginTestUser(t, handler, testAdminUsername, testAdminPassword)
	authedReq := httptest.NewRequest(http.MethodGet, "/", nil)
	for _, c := range cookies {
		authedReq.AddCookie(c)
	}
	authedRec := httptest.NewRecorder()
	handler.ServeHTTP(authedRec, authedReq)
	if cc := authedRec.Header().Get("Cache-Control"); cc != "no-cache, private" {
		t.Fatalf("authed Cache-Control = %q, want no-cache, private", cc)
	}
	if !strings.Contains(authedRec.Body.String(), `lang="en-US" data-boot-surface="first-connect"`) || !strings.Contains(authedRec.Body.String(), "FIRST_CONNECT_EN") {
		t.Fatalf("unexpected authed HTML: %s", authedRec.Body.String())
	}
}
