package server

import (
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
)

func TestReadSystemInfo(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33", "mode": "rule"})
	}))
	defer upstream.Close()

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.routes()

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/system-info", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/system-info status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var info contract.SystemInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &info); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if info.OsInfo == "" || info.Platform == "" || info.Arch == "" || info.Version == "" {
		t.Fatalf("expected non-empty metadata fields, got %+v", info)
	}
	if info.RuntimeMode != contract.SystemInfoRuntimeMode(sysinfo.ModeContainer) &&
		info.RuntimeMode != contract.SystemInfoRuntimeMode(sysinfo.ModeNative) {
		t.Fatalf("unexpected runtimeMode %q", info.RuntimeMode)
	}
	if info.UserCount == nil || *info.UserCount != 1 {
		t.Fatalf("userCount = %v, want 1", info.UserCount)
	}
	if info.StartedAt.IsZero() {
		t.Fatal("expected non-zero startedAt")
	}
	if info.BackendCount < 1 {
		t.Fatalf("backendCount = %d, want >= 1", info.BackendCount)
	}
	if info.DbSizeBytes <= 0 {
		t.Fatalf("dbSizeBytes = %d, want > 0", info.DbSizeBytes)
	}
	if info.LastBackupAt != nil {
		t.Fatalf("expected nil lastBackupAt before backups, got %v", info.LastBackupAt)
	}

	t.Run("reports latest backup timestamp across backups table and snapshots", func(t *testing.T) {
		tableTime := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
		if _, err := dashboard.db.Exec(
			`INSERT INTO backups(id,time,data,backend) VALUES(?,?,?,?)`,
			"b-1",
			tableTime.Format(time.RFC3339Nano),
			"{}",
			"primary",
		); err != nil {
			t.Fatal(err)
		}

		snapTime := time.Date(2026, 12, 11, 9, 30, 0, 0, time.UTC)
		if err := os.MkdirAll(dashboard.cfg.BackupDir, 0o700); err != nil {
			t.Fatal(err)
		}
		snapFile := filepath.Join(dashboard.cfg.BackupDir, snapshotName("panel-"+strings.Repeat("a", 48)))
		if err := os.WriteFile(snapFile, []byte("snapshot"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(snapFile, snapTime, snapTime); err != nil {
			t.Fatal(err)
		}

		recWithBackup := httptest.NewRecorder()
		router.ServeHTTP(recWithBackup, httptest.NewRequest(http.MethodGet, "http://localhost/api/system-info", nil))
		if recWithBackup.Code != http.StatusOK {
			t.Fatalf("GET /api/system-info status = %d", recWithBackup.Code)
		}
		var updated contract.SystemInfo
		if err := json.Unmarshal(recWithBackup.Body.Bytes(), &updated); err != nil {
			t.Fatal(err)
		}
		if updated.LastBackupAt == nil {
			t.Fatal("expected non-nil lastBackupAt")
		}
		if !updated.LastBackupAt.Equal(snapTime) {
			t.Fatalf("lastBackupAt = %v, want %v", updated.LastBackupAt, snapTime)
		}
	})
}

func TestReadSystemInfoRequiresAuth(t *testing.T) {
	t.Setenv("HOPRISM_SESSION_SECRET", "0123456789abcdef0123456789abcdef")

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33", "mode": "rule"})
	}))
	defer upstream.Close()

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.Routes()

	recUnauth := httptest.NewRecorder()
	router.ServeHTTP(recUnauth, httptest.NewRequest(http.MethodGet, "http://localhost/api/system-info", nil))
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated request, got %d", recUnauth.Code)
	}

	cookies := loginTestUser(t, router, testAdminUsername, testAdminPassword)
	authedReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/system-info", nil)
	for _, c := range cookies {
		authedReq.AddCookie(c)
	}
	recAuthed := httptest.NewRecorder()
	router.ServeHTTP(recAuthed, authedReq)
	if recAuthed.Code != http.StatusOK {
		t.Fatalf("expected 200 for authenticated request, got %d %s", recAuthed.Code, recAuthed.Body.String())
	}

	var info contract.SystemInfo
	if err := json.Unmarshal(recAuthed.Body.Bytes(), &info); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if info.UserCount == nil || *info.UserCount != 1 {
		t.Fatalf("userCount = %v, want 1", info.UserCount)
	}
}
