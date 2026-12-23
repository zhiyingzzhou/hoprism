package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"hoprism/internal/security"
)

func TestBuiltInAuthAndPublicPACWhitelist(t *testing.T) {
	t.Setenv("HOPRISM_SESSION_SECRET", "0123456789abcdef0123456789abcdef")

	logHandshake := make(chan struct{}, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/logs" {
			logHandshake <- struct{}{}
			<-r.Context().Done()
			return
		}
		send(w, 200, object{"version": "v1.19.33", "mode": "rule"})
	}))
	t.Cleanup(upstream.Close)

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.Routes()

	// Unauthenticated session check allowed
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/auth/session", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /auth/session: %d", rec.Code)
	}
	var sess AuthSession
	_ = json.Unmarshal(rec.Body.Bytes(), &sess)
	if sess.SetupRequired || sess.Authenticated || sess.User != nil {
		t.Fatalf("unexpected initial session: %+v", sess)
	}

	// Protected routes must reject unauthenticated requests
	recUnauth := httptest.NewRecorder()
	router.ServeHTTP(recUnauth, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends", nil))
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauth /backends, got %d", recUnauth.Code)
	}

	// Health & public PAC endpoint remain accessible
	recHealth := httptest.NewRecorder()
	router.ServeHTTP(recHealth, httptest.NewRequest(http.MethodGet, "http://localhost/api/health", nil))
	if recHealth.Code != http.StatusOK {
		t.Fatalf("expected 200 on /health, got %d", recHealth.Code)
	}
	recPAC := httptest.NewRecorder()
	router.ServeHTTP(recPAC, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/proxy-pac/"+strings.Repeat("a", 48)+"/proxy.pac", nil))
	if recPAC.Code == http.StatusUnauthorized {
		t.Fatalf("PAC endpoint must bypass auth middleware")
	}

	// Wrong password returns 401
	badLogin := newPanelRequest(http.MethodPost, "http://localhost/api/auth/login", strings.NewReader(`{"username":"`+testAdminUsername+`","password":"wrong"}`))
	recBad := httptest.NewRecorder()
	router.ServeHTTP(recBad, badLogin)
	if recBad.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong password, got %d", recBad.Code)
	}

	// Correct login sets cookie
	cookies := loginTestUser(t, router, testAdminUsername, testAdminPassword)
	if len(cookies) == 0 {
		t.Fatal("missing session cookie")
	}

	// Authenticated request succeeds and audit logs record login
	authed := httptest.NewRequest(http.MethodGet, "http://localhost/api/audit-logs", nil)
	for _, c := range cookies {
		authed.AddCookie(c)
	}
	recAudit := httptest.NewRecorder()
	router.ServeHTTP(recAudit, authed)
	if recAudit.Code != http.StatusOK {
		t.Fatalf("GET /audit-logs failed: %d %s", recAudit.Code, recAudit.Body.String())
	}
	var entries []AuditLogEntry
	_ = json.Unmarshal(recAudit.Body.Bytes(), &entries)
	if len(entries) < 2 || entries[0].Action != "auth.login" {
		t.Fatalf("unexpected audit entries: %+v", entries)
	}

	// A live browser stream must be revoked by the same epoch as the HTTP cookie.
	panel := httptest.NewServer(router)
	defer panel.Close()
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	streamURL := func(topic string) string {
		return "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/primary/stream/" + topic + "?sourceVersion=" + ep.SourceVersion
	}
	opts := &websocket.DialOptions{HTTPHeader: authed.Header.Clone()}
	socket, _, err := websocket.Dial(ctx, streamURL("traffic"), opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = socket.CloseNow() }()

	// Logout must also reject streams still waiting for the upstream handshake.
	pending := make(chan int, 1)
	go func() {
		logs, response, _ := websocket.Dial(ctx, streamURL("logs"), opts)
		if logs != nil {
			_ = logs.CloseNow()
		}
		if response == nil {
			close(pending)
			return
		}
		pending <- response.StatusCode
	}()
	awaitStreamTest(t, "pending log handshake", logHandshake)

	// Logout with all=true clears cookie and revokes all prior session tokens and streams
	logoutReq := newPanelRequest(http.MethodPost, "http://localhost/api/auth/logout?all=true", nil)
	for _, c := range cookies {
		logoutReq.AddCookie(c)
	}
	recLogout := httptest.NewRecorder()
	router.ServeHTTP(recLogout, logoutReq)
	if recLogout.Code != http.StatusNoContent {
		t.Fatalf("logout failed: %d", recLogout.Code)
	}
	if status := awaitStreamTest(t, "revoked log handshake", pending); status != http.StatusUnauthorized {
		t.Fatalf("revoked log handshake returned %d, want 401", status)
	}
	if _, _, readErr := socket.Read(ctx); readErr == nil || errors.Is(readErr, context.DeadlineExceeded) {
		t.Fatalf("logout did not close stream: %v", readErr)
	}
	paths := map[string]bool{}
	for _, cookie := range recLogout.Result().Cookies() {
		paths[cookie.Path] = cookie.MaxAge < 0
	}
	if !paths["/"] {
		t.Fatalf("logout cookie paths: %v", paths)
	}
	revokedReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends", nil)
	for _, c := range cookies {
		revokedReq.AddCookie(c)
	}
	recRevoked := httptest.NewRecorder()
	router.ServeHTTP(recRevoked, revokedReq)
	if recRevoked.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout revocation, got %d", recRevoked.Code)
	}

	// Re-login, create and restore a snapshot, then verify unauthenticated login still works without 428 lockout
	reloginCookies := loginTestUser(t, router, testAdminUsername, testAdminPassword)
	createSnapReq := newPanelRequest(http.MethodPost, "http://localhost/api/panel-snapshots", nil)
	for _, c := range reloginCookies {
		createSnapReq.AddCookie(c)
	}
	recSnap := httptest.NewRecorder()
	router.ServeHTTP(recSnap, createSnapReq)
	if recSnap.Code != http.StatusCreated {
		t.Fatalf("create snapshot failed: %d %s", recSnap.Code, recSnap.Body.String())
	}
	var snap struct {
		Id string `json:"id"`
	}
	if err := json.Unmarshal(recSnap.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	restoreReq := newPanelRequest(http.MethodPost, "http://localhost/api/panel-snapshots/"+snap.Id+"/restore", nil)
	for _, c := range reloginCookies {
		restoreReq.AddCookie(c)
	}
	genResp := httptest.NewRecorder()
	genReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends", nil)
	for _, c := range reloginCookies {
		genReq.AddCookie(c)
	}
	router.ServeHTTP(genResp, genReq)
	restoreReq.Header.Set("X-Hoprism-Generation", genResp.Header().Get("X-Hoprism-Generation"))
	recRestore := httptest.NewRecorder()
	router.ServeHTTP(recRestore, restoreReq)
	if recRestore.Code != http.StatusNoContent {
		t.Fatalf("snapshot restore failed: %d %s", recRestore.Code, recRestore.Body.String())
	}
	postRestoreLogin := newPanelRequest(http.MethodPost, "http://localhost/api/auth/login", strings.NewReader(`{"username":"`+testAdminUsername+`","password":"`+testAdminPassword+`"}`))
	recPostRestore := httptest.NewRecorder()
	router.ServeHTTP(recPostRestore, postRestoreLogin)
	if recPostRestore.Code != http.StatusNoContent {
		t.Fatalf("login after snapshot restore must succeed without 428 lockout, got %d %s", recPostRestore.Code, recPostRestore.Body.String())
	}
}

func TestEncryptCredentialsCanResumeWithoutLosingSecrets(t *testing.T) {
	t.Setenv("HOPRISM_MASTER_KEY", "")
	t.Setenv("HOPRISM_MASTER_KEY_FILE", "")
	panel := isolatedApp(t, "http://127.0.0.1:1")
	snapshotSQL(t, panel.db, `INSERT OR REPLACE INTO kv VALUES
		('auth-session-secret',json_quote(?)),
		('webdav','{"password":"archive"}'),
		('webhook','{"url":"https://example.org/private","secret":"signing"}'),
		('baseline:primary',json_quote('secret: baseline-secret\nrules: ["MATCH,DIRECT"]')),
		('publication:primary','{"Content":"secret: pub-secret\nrules: [\"MATCH,DIRECT\"]","Proof":"p1","Draft":"d1"}')`, strings.Repeat("ab", 32))
	snapshotSQL(t, panel.db, `INSERT INTO revisions VALUES('rev1','primary','2026-01-01T00:00:00Z','{}','secret: rev-secret\nrules: []','{}')`)
	cfg := panel.cfg
	cfg.MasterKey = strings.Repeat("01", 32)
	// Concurrent migration while server holds hoprism.lock must be rejected.
	if err := EncryptCredentials(cfg); err == nil {
		t.Fatal("expected concurrent EncryptCredentials to fail while server lock is held")
	}
	if err := panel.Close(); err != nil {
		t.Fatal(err)
	}
	_ = os.Remove(filepath.Join(cfg.DataDir, "session.key"))
	if err := EncryptCredentials(cfg); err != nil {
		t.Fatal(err)
	}
	wrong := cfg
	wrong.MasterKey = strings.Repeat("02", 32)
	if EncryptCredentials(wrong) == nil {
		t.Fatal("migration accepted a different key")
	}
	if err := EncryptCredentials(cfg); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reopened.Close() }()
	if key, err := loadOrCreateSessionSecret(reopened.db, "", cfg.DataDir, reopened.cipher); err != nil || !bytes.Equal(key, bytes.Repeat([]byte{0xab}, 32)) {
		t.Fatalf("session key did not survive migration: %v", err)
	}
	if ep, err := reopened.endpoint("primary"); err != nil || ep.Secret != "fixture-controller-only" {
		t.Fatalf("controller credential did not survive migration: %v", err)
	}
	if dav, err := reopened.davSettings(); err != nil || ptr(dav.Password) != "archive" {
		t.Fatalf("WebDAV credential did not survive migration: %v", err)
	}
	if hook, err := reopened.loadWebhook(); err != nil || hook.URL != "https://example.org/private" || hook.Secret != "signing" {
		t.Fatalf("webhook credentials did not survive migration: %v", err)
	}
	var rawBase, rawRev string
	if err := reopened.db.QueryRow(`SELECT value FROM kv WHERE k='baseline:primary'`).Scan(&rawBase); err != nil || strings.Contains(rawBase, "baseline-secret") {
		t.Fatalf("baseline not encrypted at rest: %s (%v)", rawBase, err)
	}
	if err := reopened.db.QueryRow(`SELECT config FROM revisions WHERE id='rev1'`).Scan(&rawRev); err != nil || strings.Contains(rawRev, "rev-secret") {
		t.Fatalf("revision config not encrypted at rest: %s (%v)", rawRev, err)
	}
	view, err := reopened.loadInspectView(t.Context(), "primary")
	if err != nil || !strings.Contains(view.Baseline, "baseline-secret") || !strings.Contains(view.Artifact.Content, "pub-secret") {
		t.Fatalf("encrypted baseline/publication did not decrypt cleanly: err=%v view=%+v", err, view)
	}
}

func TestEncryptedCredentialsAndSnapshotsAndMetricsAndFleetOverview(t *testing.T) {
	t.Setenv("HOPRISM_MASTER_KEY", "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff")
	t.Setenv("HOPRISM_METRICS_ENABLED", "true")
	t.Setenv("HOPRISM_METRICS_TOKEN", "prom-secret")

	healthy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/version":
			send(w, 200, object{"version": "v1.19.33"})
		case "/configs":
			send(w, 200, object{"mode": "rule"})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer healthy.Close()

	dashboard := isolatedApp(t, healthy.URL)
	router := dashboard.routes()

	// Verify credential encrypted in SQLite
	var rawStored string
	if err := dashboard.db.QueryRow(`SELECT input FROM backends WHERE id='primary'`).Scan(&rawStored); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(rawStored, "fixture-controller-only") || !strings.Contains(rawStored, "enc:v1:") {
		t.Fatalf("expected encrypted secret in SQLite, got: %s", rawStored)
	}
	ep, err := dashboard.endpoint("primary")
	if err != nil || ep.Secret != "fixture-controller-only" {
		t.Fatalf("decrypted secret mismatch: %q err=%v", ep.Secret, err)
	}

	// Add an unreachable second backend + expiring profile on primary
	addBody, _ := json.Marshal(BackendInput{Name: "OfflineCore", Kind: "mihomo", Url: "http://127.0.0.1:1"})
	recAdd := httptest.NewRecorder()
	router.ServeHTTP(recAdd, newPanelRequest(http.MethodPost, "http://localhost/api/backends", bytes.NewReader(addBody)))
	if recAdd.Code != http.StatusNoContent {
		t.Fatalf("AddBackend failed: %d %s", recAdd.Code, recAdd.Body.String())
	}

	if _, err := dashboard.saveProfile(t.Context(), "p-exp", ProfileInput{
		Name:    "SoonExpiring",
		Content: "proxies: [{name: N1, type: direct}]\nrules: ['MATCH,DIRECT']\n",
	}, false, "offline"); err != nil {
		t.Fatal(err)
	}
	soon := time.Now().Add(48 * time.Hour).Unix()
	_, _ = dashboard.db.Exec(`UPDATE profiles SET summary=json_set(summary,'$.usage',json_object('expire',?)) WHERE id='p-exp'`, soon)

	// Fleet overview isolates failures
	recFleet := httptest.NewRecorder()
	router.ServeHTTP(recFleet, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/overview", nil))
	if recFleet.Code != http.StatusOK {
		t.Fatalf("GET /backends/overview failed: %d %s", recFleet.Code, recFleet.Body.String())
	}
	var fleet []BackendHealth
	_ = json.Unmarshal(recFleet.Body.Bytes(), &fleet)
	if len(fleet) != 2 || !fleet[0].Reachable || fleet[0].ExpiringSoonCount != 1 || fleet[1].Reachable {
		t.Fatalf("unexpected fleet overview: %+v", fleet)
	}

	// Encrypted snapshot export & re-import
	snap := savedSnapshot(t, dashboard, nil)
	reqExp := httptest.NewRequest(http.MethodGet, "http://localhost/api/panel-snapshots/"+snap.Id, nil)
	reqExp.Header.Set("X-Hoprism-Snapshot-Passphrase", "vault-pass")
	recExp := httptest.NewRecorder()
	router.ServeHTTP(recExp, reqExp)
	if recExp.Code != http.StatusOK || !security.IsEncryptedSnapshot(recExp.Body.Bytes()) {
		t.Fatalf("expected encrypted .hprm export, status=%d", recExp.Code)
	}

	// Wrong passphrase rejected
	reqBadImp := newPanelRequest(http.MethodPost, "http://localhost/api/panel-snapshots", bytes.NewReader(recExp.Body.Bytes()))
	reqBadImp.Header.Set("Content-Type", "application/octet-stream")
	reqBadImp.Header.Set("X-Hoprism-Snapshot-Passphrase", "wrong")
	recBadImp := httptest.NewRecorder()
	router.ServeHTTP(recBadImp, reqBadImp)
	if recBadImp.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on wrong snapshot passphrase, got %d", recBadImp.Code)
	}

	// Correct passphrase succeeds
	reqGoodImp := newPanelRequest(http.MethodPost, "http://localhost/api/panel-snapshots", bytes.NewReader(recExp.Body.Bytes()))
	reqGoodImp.Header.Set("Content-Type", "application/octet-stream")
	reqGoodImp.Header.Set("X-Hoprism-Snapshot-Passphrase", "vault-pass")
	recGoodImp := httptest.NewRecorder()
	router.ServeHTTP(recGoodImp, reqGoodImp)
	if recGoodImp.Code != http.StatusCreated {
		t.Fatalf("expected 201 on encrypted snapshot import, got %d %s", recGoodImp.Code, recGoodImp.Body.String())
	}

	// Prometheus metrics token protection & output (checked against real Routes() without cookie injection)
	realRouter := dashboard.Routes()
	recMetricsUnauth := httptest.NewRecorder()
	realRouter.ServeHTTP(recMetricsUnauth, httptest.NewRequest(http.MethodGet, "http://localhost/metrics", nil))
	if recMetricsUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without metrics bearer token, got %d", recMetricsUnauth.Code)
	}
	reqMetrics := httptest.NewRequest(http.MethodGet, "http://localhost/metrics", nil)
	reqMetrics.Header.Set("Authorization", "Bearer prom-secret")
	recMetrics := httptest.NewRecorder()
	realRouter.ServeHTTP(recMetrics, reqMetrics)
	if recMetrics.Code != http.StatusOK || !strings.Contains(recMetrics.Body.String(), "hoprism_http_requests_total") || !strings.Contains(recMetrics.Body.String(), "hoprism_stream_upstream_active") {
		t.Fatalf("unexpected metrics response: %d\n%s", recMetrics.Code, recMetrics.Body.String())
	}
}
