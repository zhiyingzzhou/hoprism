package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"hoprism/internal/config"
	"hoprism/internal/contract"
	"hoprism/internal/store"
)

func TestSaveDocumentGlobalMergeAndScriptNoDeadlock(t *testing.T) {
	srv := isolatedApp(t, "http://127.0.0.1:19090")
	endpoint, err := srv.endpoint("primary")
	if err != nil {
		t.Fatalf("endpoint: %v", err)
	}
	handler := srv.Routes()
	cookies := loginTestUser(t, handler, testAdminUsername, testAdminPassword)
	do := func(method, path string, body any) *httptest.ResponseRecorder {
		var reader *bytes.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			reader = bytes.NewReader(raw)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := newPanelRequest(method, path, reader)
		req.Host = "127.0.0.1:9280"
		req.RemoteAddr = "127.0.0.1:50000"
		req.Header.Set("Origin", "http://127.0.0.1:9280")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Hoprism-Source", endpoint.SourceVersion)
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()

		done := make(chan struct{})
		go func() {
			handler.ServeHTTP(rec, req)
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatalf("%s %s deadlocked", method, path)
		}
		return rec
	}

	for _, tc := range []struct {
		id   string
		text string
	}{
		{id: "merge", text: "mixed-port: 7891\n"},
		{id: "script", text: "function main(config) { return config; }\n"},
	} {
		path := "/api/backends/primary/documents/global/" + tc.id
		readRec := do(http.MethodGet, path, nil)
		if readRec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d: %s", path, readRec.Code, readRec.Body.String())
		}
		var doc contract.ProfileDocument
		if err := json.Unmarshal(readRec.Body.Bytes(), &doc); err != nil {
			t.Fatalf("unmarshal doc: %v", err)
		}
		saveRec := do(http.MethodPut, path, contract.ProfileDocument{Revision: doc.Revision, Text: tc.text})
		if saveRec.Code != http.StatusOK {
			t.Fatalf("PUT %s = %d: %s", path, saveRec.Code, saveRec.Body.String())
		}
		conflictRec := do(http.MethodPut, path, contract.ProfileDocument{Revision: "stale-rev", Text: tc.text + "# other\n"})
		if conflictRec.Code != http.StatusConflict {
			t.Fatalf("PUT %s stale rev = %d, want 409: %s", path, conflictRec.Code, conflictRec.Body.String())
		}
	}
}

func TestResetPasswordAuditLogAndSchemaVersionGuard(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "hoprism.db")
	db, reader, err := store.OpenPair(dbPath)
	if err != nil {
		t.Fatalf("OpenPair: %v", err)
	}
	if err := store.Initialize(db); err != nil {
		t.Fatalf("Initialize: %v", err)
	}
	if _, err := db.Exec(
		`INSERT INTO users(id,username,display_name,role,password_hash,disabled,token_version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`,
		"u1", "admin", "Admin", "admin", "oldhash", 1, 1, stamp(), stamp(),
	); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	_ = reader.Close()
	_ = db.Close()

	cfg := config.Config{DataDir: dir, DataFile: dbPath}
	t.Setenv("HOPRISM_PASSWORD", "NewStrongPass123!")
	if err := RunResetPasswordCommand(cfg, "admin"); err != nil {
		t.Fatalf("RunResetPasswordCommand: %v", err)
	}

	db, reader, err = store.OpenPair(dbPath)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	var disabled, tokenVersion int
	var action, actor, target string
	if err := db.QueryRow(`SELECT disabled, token_version FROM users WHERE username='admin'`).Scan(&disabled, &tokenVersion); err != nil {
		_ = reader.Close()
		_ = db.Close()
		t.Fatalf("read user: %v", err)
	}
	if disabled != 0 || tokenVersion != 2 {
		_ = reader.Close()
		_ = db.Close()
		t.Fatalf("got disabled=%d token_version=%d, want 0 and 2", disabled, tokenVersion)
	}
	if err := db.QueryRow(`SELECT actor, action, target FROM audit_logs ORDER BY id DESC LIMIT 1`).Scan(&actor, &action, &target); err != nil {
		_ = reader.Close()
		_ = db.Close()
		t.Fatalf("expected audit log row: %v", err)
	}
	if actor != "cli" || action != "user.reset_password_cli" || target != "admin" {
		_ = reader.Close()
		_ = db.Close()
		t.Fatalf("unexpected audit row: actor=%q action=%q target=%q", actor, action, target)
	}
	if _, err := db.Exec(`PRAGMA user_version = 9999`); err != nil {
		_ = reader.Close()
		_ = db.Close()
		t.Fatalf("bump user_version: %v", err)
	}
	_ = reader.Close()
	_ = db.Close()

	if err := RunResetPasswordCommand(cfg, "admin"); err == nil || !strings.Contains(strings.ToLower(err.Error()), "newer") {
		t.Fatalf("expected ErrSchemaTooNew rejection, got: %v", err)
	}
}

func TestReadMetricsHistoryAlignsOldestHourBucket(t *testing.T) {
	srv := isolatedApp(t, "http://127.0.0.1:19091")
	endpoint, err := srv.endpoint("primary")
	if err != nil {
		t.Fatalf("endpoint: %v", err)
	}
	now := time.Now().UTC()
	oldestHour := (now.Add(-7*24*time.Hour).Unix() / 3600) * 3600
	if _, err := srv.db.Exec(
		`INSERT INTO metrics_rollups(backend,granularity,bucket_ts,up_bytes,down_bytes,up_checks,total_checks) VALUES(?,?,?,?,?,?,?)`,
		"primary", "1h", oldestHour, 1024, 2048, 1, 1,
	); err != nil {
		t.Fatalf("insert rollup: %v", err)
	}

	handler := srv.Routes()
	cookies := loginTestUser(t, handler, testAdminUsername, testAdminPassword)
	req := newPanelRequest(http.MethodGet, "/api/backends/primary/metrics/history?range=7d", nil)
	req.Host = "127.0.0.1:9280"
	req.RemoteAddr = "127.0.0.1:50000"
	req.Header.Set("Origin", "http://127.0.0.1:9280")
	req.Header.Set("X-Hoprism-Source", endpoint.SourceVersion)
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("metrics-history = %d: %s", rec.Code, rec.Body.String())
	}
	var points []contract.MetricsHistoryPoint
	if err := json.Unmarshal(rec.Body.Bytes(), &points); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	found := false
	for _, pt := range points {
		if pt.Ts == oldestHour && pt.UpBytes == 1024 && pt.DownBytes == 2048 {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected oldest aligned hour bucket %d in response: %+v", oldestHour, points)
	}
}

func TestSingleTelemetryMiddlewareWithPanelHandler(t *testing.T) {
	srv := isolatedApp(t, "http://127.0.0.1:19092")
	wrapped := srv.apiHandler()
	req := newPanelRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	srv.Routes().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("health = %d", rec.Code)
	}
	if rec.Header().Get("X-Request-Id") == "" {
		t.Fatal("expected X-Request-Id header")
	}
	// Ensure apiHandler itself does not set X-Request-Id (so wrapping once with TelemetryMiddleware is non-duplicated).
	innerRec := httptest.NewRecorder()
	wrapped.ServeHTTP(innerRec, newPanelRequest(http.MethodGet, "/api/health", nil))
	if innerRec.Header().Get("X-Request-Id") != "" {
		t.Fatalf("apiHandler unexpectedly wrapped in TelemetryMiddleware: X-Request-Id=%q", innerRec.Header().Get("X-Request-Id"))
	}
}
