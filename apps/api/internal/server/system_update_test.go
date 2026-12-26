package server

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/sysinfo"
	"hoprism/internal/systemupdate"
)

type stubReleaseClient struct {
	releases    []systemupdate.ReleaseSummary
	assets      []systemupdate.ReleaseAssetDescriptor
	checksumTxt []byte
	signature   []byte
	archiveData []byte
}

func (s *stubReleaseClient) FetchReleases(context.Context) ([]systemupdate.ReleaseSummary, error) {
	return s.releases, nil
}

func (s *stubReleaseClient) ProbeReleaseAssets(context.Context, string, string) []systemupdate.ReleaseAssetDescriptor {
	return s.assets
}

func (s *stubReleaseClient) FetchText(_ context.Context, url string, _ int64) ([]byte, error) {
	if strings.HasSuffix(url, ".sig") {
		return s.signature, nil
	}
	return s.checksumTxt, nil
}

func (s *stubReleaseClient) DownloadFile(_ context.Context, _ string, targetPath string, _, _ int64, _ func(downloaded, total int64)) (string, error) {
	if err := os.WriteFile(targetPath, s.archiveData, 0o600); err != nil {
		return "", err
	}
	sum := sha256.Sum256(s.archiveData)
	return hex.EncodeToString(sum[:]), nil
}

func makeStubArchive(t *testing.T, content []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tr := tar.NewWriter(gz)
	hdr := &tar.Header{Name: "hoprism", Mode: 0o755, Size: int64(len(content)), Typeflag: tar.TypeReg}
	if err := tr.WriteHeader(hdr); err != nil {
		t.Fatal(err)
	}
	if _, err := tr.Write(content); err != nil {
		t.Fatal(err)
	}
	_ = tr.Close()
	_ = gz.Close()
	return buf.Bytes()
}

func TestUpdateCheckProxyRequiresDeploymentController(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/configs" {
			http.NotFound(w, r)
			return
		}
		send(w, 200, object{"mixed-port": 0, "port": 7890})
	}))
	defer upstream.Close()
	srv := isolatedApp(t, upstream.URL)
	if proxy := srv.updateCheckProxy(t.Context()); proxy != nil {
		t.Fatal("untrusted controller used for update check")
	}
	srv.cfg.SuggestedURL = upstream.URL + "/"
	if proxy := srv.updateCheckProxy(t.Context()); proxy == nil || proxy.String() != "http://127.0.0.1:7890" {
		t.Fatalf("expected HTTP listener when mixed port is off, got %v", proxy)
	}
}

func TestSystemUpdateEndpointsAndAuth(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33", "mode": "rule"})
	}))
	defer upstream.Close()

	srv := isolatedApp(t, upstream.URL)
	runtimeDir := filepath.Join(t.TempDir(), "runtime")
	archiveName := systemupdate.ArchiveName("v0.2.0", "linux", "amd64")
	archiveBytes := makeStubArchive(t, []byte("new-hoprism-v0.2.0"))
	archiveSum := sha256.Sum256(archiveBytes)
	binarySum := sha256.Sum256([]byte("new-hoprism-v0.2.0"))
	checksumTxt := []byte(hex.EncodeToString(archiveSum[:]) + "  " + archiveName + "\n# binary " + archiveName + " " + hex.EncodeToString(binarySum[:]) + "\n")

	restarted := make(chan struct{})
	srv.updater.Shutdown()
	srv.updater = systemupdate.NewService(systemupdate.Options{
		Enabled:                true,
		Supervised:             new(true),
		RuntimeDir:             runtimeDir,
		BackupDir:              filepath.Join(runtimeDir, "backups"),
		ImageVersion:           "v0.1.0",
		ImageSHA256:            strings.Repeat("a", 64),
		InitCaps:               systemupdate.InitCapVersionedCurrent + "," + systemupdate.InitCapRunningImage,
		SupportedDBSchema:      2,
		CurrentDBSchemaVersion: func() int { return 2 },
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			Commit:      "1234567",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: &stubReleaseClient{
			releases: []systemupdate.ReleaseSummary{{
				TagName:     "v0.2.0",
				Name:        "Hoprism v0.2.0",
				Body:        "Self update test",
				PublishedAt: "2026-12-13T12:00:00Z",
				HTMLURL:     "https://github.com/zhiyingzzhou/hoprism/releases/tag/v0.2.0",
			}},
			assets: []systemupdate.ReleaseAssetDescriptor{
				{Name: archiveName, BrowserDownloadURL: "https://github.com/zhiyingzzhou/hoprism/releases/download/v0.2.0/" + archiveName, Size: int64(len(archiveBytes))},
				{Name: "checksums.txt.sig", BrowserDownloadURL: "https://github.com/zhiyingzzhou/hoprism/releases/download/v0.2.0/checksums.txt.sig", Size: 64}, {Name: "checksums.txt", BrowserDownloadURL: "https://github.com/zhiyingzzhou/hoprism/releases/download/v0.2.0/checksums.txt", Size: int64(len(checksumTxt))},
			},
			checksumTxt: checksumTxt, signature: signTestRelease(t, checksumTxt),
			archiveData: archiveBytes,
		},
		OnRestart:   func() { close(restarted) },
		Exit:        func(int) {},
		RestartWait: 10 * time.Millisecond,
	})
	if err := srv.updater.InitializeState(); err != nil {
		t.Fatal(err)
	}
	router := srv.routes()

	recCheck := httptest.NewRecorder()
	router.ServeHTTP(recCheck, httptest.NewRequest(http.MethodGet, "http://localhost/api/system/update", nil))
	if recCheck.Code != http.StatusOK {
		t.Fatalf("GET /api/system/update = %d: %s", recCheck.Code, recCheck.Body.String())
	}
	var info contract.SystemUpdateInfo
	if err := json.Unmarshal(recCheck.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if !info.HasUpdate || info.LatestVersion != "v0.2.0" || !info.UpdateSupported {
		t.Fatalf("unexpected info: %+v", info)
	}

	// Restart before staging must return 409 Conflict
	recEarlyRestart := httptest.NewRecorder()
	router.ServeHTTP(recEarlyRestart, newPanelRequest(http.MethodPost, "http://localhost/api/system/update/restart", nil))
	if recEarlyRestart.Code != http.StatusConflict {
		t.Fatalf("early restart status = %d, want 409", recEarlyRestart.Code)
	}

	// Start update
	recStart := httptest.NewRecorder()
	router.ServeHTTP(recStart, newPanelRequest(http.MethodPost, "http://localhost/api/system/update", nil))
	if recStart.Code != http.StatusOK {
		t.Fatalf("POST /api/system/update = %d: %s", recStart.Code, recStart.Body.String())
	}

	// Poll status until restart-pending
	deadline := time.Now().Add(3 * time.Second)
	var status contract.SystemUpdateStatus
	for time.Now().Before(deadline) {
		recStatus := httptest.NewRecorder()
		router.ServeHTTP(recStatus, httptest.NewRequest(http.MethodGet, "http://localhost/api/system/update/status", nil))
		if recStatus.Code != http.StatusOK {
			t.Fatalf("GET /api/system/update/status = %d", recStatus.Code)
		}
		if err := json.Unmarshal(recStatus.Body.Bytes(), &status); err != nil {
			t.Fatal(err)
		}
		if status.Operation != nil && status.Operation.Status != contract.SystemUpdateOperationStatusRunning {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if status.Operation == nil || status.Operation.Stage != contract.RestartPending || !status.Operation.NeedsRestart {
		t.Fatalf("unexpected operation status: %+v", status.Operation)
	}

	// Trigger restart for the v0.2.0 update
	recRestart := httptest.NewRecorder()
	router.ServeHTTP(recRestart, newPanelRequest(http.MethodPost, "http://localhost/api/system/update/restart", nil))
	if recRestart.Code != http.StatusOK {
		t.Fatalf("POST /api/system/update/restart = %d: %s", recRestart.Code, recRestart.Body.String())
	}
	select {
	case <-restarted:
	case <-time.After(3 * time.Second):
		t.Fatal("expected restart callback to fire")
	}

	// Simulate process restarted as v0.2.0 and test rollback back to v0.1.0
	srv.updater.Shutdown()
	srv.updater = systemupdate.NewService(systemupdate.Options{
		Enabled:                true,
		RuntimeDir:             runtimeDir,
		BackupDir:              filepath.Join(runtimeDir, "backups"),
		ImageVersion:           "v0.1.0",
		ImageSHA256:            strings.Repeat("a", 64),
		InitCaps:               systemupdate.InitCapVersionedCurrent,
		CurrentDBSchemaVersion: func() int { return 2 },
		Build: sysinfo.Snapshot{
			Version:     "v0.2.0",
			Commit:      "2345678",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: &stubReleaseClient{},
		Exit:   func(int) {},
	})
	if err := srv.updater.InitializeState(); err != nil {
		t.Fatal(err)
	}

	// Rollback to non-existent version returns 404
	recMissingRB := httptest.NewRecorder()
	reqMissingRB := newPanelRequest(http.MethodPost, "http://localhost/api/system/update/rollback", bytes.NewBufferString(`{"version":"v9.9.9"}`))
	reqMissingRB.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(recMissingRB, reqMissingRB)
	if recMissingRB.Code != http.StatusNotFound {
		t.Fatalf("missing rollback status = %d, want 404 (%s)", recMissingRB.Code, recMissingRB.Body.String())
	}

	// Rollback to image version v0.1.0 succeeds and stages restart-pending
	recRB := httptest.NewRecorder()
	reqRB := newPanelRequest(http.MethodPost, "http://localhost/api/system/update/rollback", bytes.NewBufferString(`{"version":"v0.1.0"}`))
	reqRB.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(recRB, reqRB)
	if recRB.Code != http.StatusOK {
		t.Fatalf("POST /api/system/update/rollback = %d: %s", recRB.Code, recRB.Body.String())
	}
	var rbStatus contract.SystemUpdateStatus
	if err := json.Unmarshal(recRB.Body.Bytes(), &rbStatus); err != nil {
		t.Fatal(err)
	}
	if rbStatus.Operation == nil || rbStatus.Operation.Action != contract.Rollback || rbStatus.Operation.Stage != contract.RestartPending || !rbStatus.Operation.NeedsRestart {
		t.Fatalf("unexpected rollback status: %+v", rbStatus.Operation)
	}

	// Verify audit logs recorded
	var auditCount int
	if err := srv.reader().QueryRow(`SELECT count(*) FROM audit_logs WHERE action LIKE 'system.update.%'`).Scan(&auditCount); err != nil {
		t.Fatal(err)
	}
	if auditCount < 3 {
		t.Fatalf("auditCount = %d, want >= 3", auditCount)
	}
}

func TestSystemUpdateRequiresAuth(t *testing.T) {
	t.Setenv("HOPRISM_SESSION_SECRET", "0123456789abcdef0123456789abcdef")

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33", "mode": "rule"})
	}))
	defer upstream.Close()

	dashboard := isolatedApp(t, upstream.URL)
	dashboard.updater.Shutdown()
	dashboard.updater = systemupdate.NewService(systemupdate.Options{
		Enabled: false,
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			Commit:      "dev",
			BuildType:   "dev",
			RuntimeMode: sysinfo.ModeNative,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: &stubReleaseClient{},
	})
	router := dashboard.Routes()

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "http://localhost/api/system/update"},
		{http.MethodGet, "http://localhost/api/system/update/status"},
		{http.MethodPost, "http://localhost/api/system/update"},
		{http.MethodPost, "http://localhost/api/system/update/restart"},
		{http.MethodPost, "http://localhost/api/system/update/rollback"},
	} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, newPanelRequest(tc.method, tc.path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s unauthenticated status = %d, want 401", tc.method, tc.path, rec.Code)
		}
	}

	cookies := loginTestUser(t, router, testAdminUsername, testAdminPassword)

	authedReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/system/update/status", nil)
	for _, c := range cookies {
		authedReq.AddCookie(c)
	}
	recAuthed := httptest.NewRecorder()
	router.ServeHTTP(recAuthed, authedReq)
	if recAuthed.Code != http.StatusOK {
		t.Fatalf("GET /api/system/update/status authed = %d, want 200", recAuthed.Code)
	}
}

func TestSystemUpdateManualRestartModeBlocksRestart(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33", "mode": "rule"})
	}))
	defer upstream.Close()

	srv := isolatedApp(t, upstream.URL)
	tmp := t.TempDir()
	binPath := filepath.Join(tmp, "hoprism")
	if err := os.WriteFile(binPath, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	archiveName := systemupdate.ArchiveName("v0.2.0", "linux", "amd64")
	archiveBytes := makeStubArchive(t, []byte("new-hoprism-v0.2.0"))
	archiveSum := sha256.Sum256(archiveBytes)
	binarySum := sha256.Sum256([]byte("new-hoprism-v0.2.0"))
	checksumTxt := []byte(hex.EncodeToString(archiveSum[:]) + "  " + archiveName + "\n# binary " + archiveName + " " + hex.EncodeToString(binarySum[:]) + "\n")

	t.Setenv("INVOCATION_ID", "")
	srv.updater.Shutdown()
	supervisedFalse := false
	srv.updater = systemupdate.NewService(systemupdate.Options{
		Enabled:    true,
		Supervised: &supervisedFalse,
		BinaryPath: binPath,
		RuntimeDir: filepath.Join(tmp, "runtime"),
		BackupDir:  filepath.Join(tmp, "backups"),
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			Commit:      "1234567",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeNative,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: &stubReleaseClient{
			releases:    []systemupdate.ReleaseSummary{{TagName: "v0.2.0", Name: "v0.2.0"}},
			assets:      []systemupdate.ReleaseAssetDescriptor{{Name: archiveName, Size: int64(len(archiveBytes))}, {Name: "checksums.txt.sig", BrowserDownloadURL: "https://example.invalid/checksums.txt.sig", Size: 64}, {Name: "checksums.txt", Size: int64(len(checksumTxt))}},
			checksumTxt: checksumTxt, signature: signTestRelease(t, checksumTxt),
			archiveData: archiveBytes,
		},
		RestartWait: 10 * time.Millisecond,
	})
	_ = srv.updater.InitializeState()
	router := srv.routes()

	recCheck := httptest.NewRecorder()
	router.ServeHTTP(recCheck, httptest.NewRequest(http.MethodGet, "http://localhost/api/system/update", nil))
	var info contract.SystemUpdateInfo
	if err := json.Unmarshal(recCheck.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.RestartMode != contract.Manual {
		t.Fatalf("expected manual restartMode for unsupervised native binary, got %q", info.RestartMode)
	}

	// Stage update to restart-pending then verify restart endpoint returns 400 SYSTEM_RESTART_MANUAL_REQUIRED.
	recStart := httptest.NewRecorder()
	router.ServeHTTP(recStart, newPanelRequest(http.MethodPost, "http://localhost/api/system/update", nil))
	if recStart.Code != http.StatusOK {
		t.Fatalf("POST /api/system/update = %d", recStart.Code)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st := srv.updater.CurrentStatus()
		if st.Operation != nil && st.Operation.Status != systemupdate.StatusRunning {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	recRestart := httptest.NewRecorder()
	router.ServeHTTP(recRestart, newPanelRequest(http.MethodPost, "http://localhost/api/system/update/restart", nil))
	if recRestart.Code != http.StatusBadRequest || !strings.Contains(recRestart.Body.String(), "SYSTEM_RESTART_MANUAL_REQUIRED") {
		t.Fatalf("expected 400 SYSTEM_RESTART_MANUAL_REQUIRED, got %d %s", recRestart.Code, recRestart.Body.String())
	}
}

func signTestRelease(t *testing.T, manifest []byte) []byte {
	t.Helper()
	key, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	original := systemupdate.ReleasePublicKey
	systemupdate.ReleasePublicKey = base64.StdEncoding.EncodeToString(key)
	t.Cleanup(func() { systemupdate.ReleasePublicKey = original })
	return ed25519.Sign(private, manifest)
}
