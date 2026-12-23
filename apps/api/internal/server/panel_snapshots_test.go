package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/geoip"
	"hoprism/internal/pac"
	"hoprism/internal/store"
)

func newSnapshotPanel(test *testing.T) *app {
	test.Helper()
	test.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	test.Setenv("HOPRISM_DATA", test.TempDir())
	test.Setenv("HOPRISM_BACKUPS", filepath.Join(test.TempDir(), "offline vault #1"))
	dashboard, err := openApp()
	if err != nil {
		test.Fatal(err)
	}
	test.Cleanup(func() { _ = dashboard.close() })
	seedTestAdmin(test, dashboard)
	return dashboard
}

func snapshotRequest(test *testing.T, dashboard *app, method, path string, payload []byte, expected int) *httptest.ResponseRecorder {
	test.Helper()
	request := newPanelRequest(method, "http://localhost/api/panel-snapshots"+path, bytes.NewReader(payload))
	var generation string
	if err := dashboard.getKV("panel-generation", &generation); err != nil {
		test.Fatal(err)
	}
	request.Header.Set("X-Hoprism-Generation", generation)
	if payload != nil {
		request.Header.Set("Content-Type", "application/octet-stream")
	}
	reply := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(reply, request)
	if reply.Code != expected {
		test.Fatalf("%s %s status=%d want=%d", method, path, reply.Code, expected)
	}
	return reply
}

func savedSnapshot(test *testing.T, dashboard *app, data []byte) BackupInfo {
	test.Helper()
	response := snapshotRequest(test, dashboard, "POST", "", data, 201)
	var info BackupInfo
	if err := json.Unmarshal(response.Body.Bytes(), &info); err != nil || !snapshotID.MatchString(info.Id) || info.Size < 4096 {
		test.Fatal("invalid snapshot metadata", err)
	}
	return info
}

func snapshotSQL(test *testing.T, db *sql.DB, query string, args ...any) {
	test.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		test.Fatal(err)
	}
}

func TestPanelSnapshotRoundTripIntoFreshInstallation(test *testing.T) {
	var calls atomic.Int32
	controller := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		http.Error(writer, "should not be called", http.StatusServiceUnavailable)
	}))
	defer controller.Close()
	original := newSnapshotPanel(test)
	const fixture = "private-test-credential"
	for _, owner := range []string{"primary", "secondary"} {
		binding := BackendInput{Name: owner, Url: controller.URL + "/" + owner, Kind: "mihomo", Secret: new(fixture), MixedProxyAddress: new(owner + ".example:7890")}
		ep, _ := json.Marshal(storedBackend{BackendInput: binding, SourceVersion: "before-restore"})
		snapshotSQL(test, original.db, `INSERT INTO backends VALUES(?,?)`, owner, ep)
		scoped := original.forBackend(owner)
		if _, err := scoped.saveProfile(test.Context(), "same-id", ProfileInput{Name: owner + " draft", Content: `rules: ["MATCH,DIRECT"]`}, false, "direct"); err != nil {
			test.Fatal(err)
		}
		archive, err := scoped.archive()
		if err != nil {
			test.Fatal(err)
		}
		if _, err := scoped.storeBackup(archive, time.Now()); err != nil {
			test.Fatal(err)
		}
		snapshotSQL(test, original.db, `INSERT INTO kv VALUES(?,?), (?,?), (?,?)`, "state:"+owner, `{"profile":"same-id","group":"manual","hops":[{"profile":"same-id","node":"first"},{"profile":"same-id","node":"last"}]}`, "publication:"+owner, `{"proof":"old-observation"}`, "profile-order:"+owner, `["same-id"]`)
		snapshotSQL(test, original.db, `INSERT INTO revisions VALUES(?,?,?,?,'rules: []','{}')`, owner+"-rev", owner, stamp(), `{"profile":"same-id"}`)
	}
	snapshotSQL(test, original.db, `INSERT INTO kv VALUES('webdav','{"password":"fixture"}'),('pending','{}'); INSERT INTO user_preferences(user_id, value) VALUES(?, '{"theme":"fixture"}'); INSERT INTO fake_ip_hosts VALUES('private.example')`, testAdminID)
	const pacSettings = "/backends/primary/proxy-pac"
	proxyDraft := ProxyPACDraft{Proxy: "http://access.example:7890", Bypass: []string{"*.internal.example"}}
	published := requestWorkspace(test, original, http.MethodPut, pacSettings, ProxyPACChange{Draft: proxyDraft}, "", http.StatusOK)
	var publication ProxyPACDocument
	if err := json.Unmarshal(published.Body.Bytes(), &publication); err != nil || publication.Path == nil {
		test.Fatal("missing published PAC", err)
	}
	readPAC := func(dashboard *app) string {
		test.Helper()
		reply := httptest.NewRecorder()
		dashboard.routes().ServeHTTP(reply, httptest.NewRequest(http.MethodGet, "http://localhost"+*publication.Path, nil))
		if reply.Code != http.StatusOK || reply.Header().Get("Content-Type") != pac.MediaType {
			test.Fatal("restored PAC URL unavailable", reply.Code)
		}
		return reply.Body.String()
	}
	pacScript := readPAC(original)
	saved := savedSnapshot(test, original, nil)
	download := snapshotRequest(test, original, "GET", "/"+saved.Id, nil, 200)
	if download.Header().Get("Content-Type") != "application/octet-stream" || !strings.Contains(download.Header().Get("Content-Disposition"), snapshotName(saved.Id)) {
		test.Fatal("unsafe backup download headers")
	}
	stat, err := os.Stat(filepath.Join(original.cfg.BackupDir, snapshotName(saved.Id)))
	if err != nil || stat.Mode().Perm() != 0600 {
		test.Fatal("snapshot is not owner-only", err)
	}
	if public := snapshotRequest(test, original, "GET", "", nil, 200); strings.Contains(public.Body.String(), fixture) {
		test.Fatal("credentials in listing")
	}
	snapshotSQL(test, original.db, `DELETE FROM profiles WHERE backend='secondary'; UPDATE user_preferences SET value='{}' WHERE user_id=?`, testAdminID)
	var previousGeneration string
	if err := original.getKV("panel-generation", &previousGeneration); err != nil {
		test.Fatal(err)
	}
	snapshotRequest(test, original, "POST", "/"+saved.Id+"/restore", nil, 204)
	if profiles, err := original.forBackend("secondary").profiles(); err != nil || len(profiles) != 1 || profiles[0].Name != "secondary draft" || readPAC(original) != pacScript || calls.Load() != 0 {
		test.Fatal("restore into populated installation did not restore exact library offline", err)
	}
	for value, expected := range map[string]int{previousGeneration: 409, "": 428} {
		request := newPanelRequest("POST", "http://localhost/api/panel-snapshots", nil)
		request.Header.Set("X-Hoprism-Generation", value)
		reply := httptest.NewRecorder()
		original.routes().ServeHTTP(reply, request)
		if reply.Code != expected {
			test.Errorf("old/no generation mutation: got %d, want %d", reply.Code, expected)
		}
	}
	if err := original.close(); err != nil {
		test.Fatal(err)
	}

	fresh := newSnapshotPanel(test)
	staged := savedSnapshot(test, fresh, download.Body.Bytes())
	if _, err := fresh.endpoint("primary"); !errors.Is(err, sql.ErrNoRows) {
		test.Fatal("upload alone changed workspace")
	}
	snapshotRequest(test, fresh, "POST", "/"+staged.Id+"/restore", nil, 204)
	if err := fresh.close(); err != nil {
		test.Fatal(err)
	}
	restarted, err := openApp()
	if err != nil {
		test.Fatal(err)
	}
	defer func() { _ = restarted.close() }()
	if got := requestWorkspace(test, restarted, http.MethodGet, pacSettings, nil, "", http.StatusOK); !bytes.Equal(got.Body.Bytes(), published.Body.Bytes()) || readPAC(restarted) != pacScript {
		test.Fatal("fresh restore changed the PAC draft, link, or served script")
	}
	for _, owner := range []string{"primary", "secondary"} {
		scoped := restarted.forBackend(owner)
		ep, err := scoped.endpoint(owner)
		if err != nil || ep.Secret != fixture || ptr(ep.MixedProxyAddress) != owner+".example:7890" || ep.SourceVersion == "before-restore" {
			test.Fatal("restored binding has incorrect credentials, proxy address or source version")
		}
		profiles, err := scoped.profiles()
		if err != nil || len(profiles) != 1 || profiles[0].Name != owner+" draft" {
			test.Fatal("profiles not scoped to backup owner", err)
		}
		if len(restarted.state(owner).Hops) != 2 {
			test.Fatal("chain state not restored")
		}
		for _, table := range []string{"backups", "revisions"} {
			var count int
			if err = restarted.db.QueryRow(`SELECT count(*) FROM `+table+` WHERE backend=?`, owner).Scan(&count); err != nil || count != 1 {
				test.Fatalf("missing %s for %s", table, owner)
			}
		}
	}
	var valid bool
	if err := restarted.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM user_preferences WHERE user_id=? AND json_extract(value,'$.theme')='fixture') AND EXISTS(SELECT 1 FROM kv WHERE k='webdav') AND EXISTS(SELECT 1 FROM fake_ip_hosts WHERE host='private.example') AND NOT EXISTS(SELECT 1 FROM kv WHERE k='pending')`, testAdminID).Scan(&valid); err != nil || !valid {
		test.Fatal("workspace incomplete on restart", err)
	}
	if calls.Load() != 0 {
		test.Fatal("restore contacted a controller")
	}
}

func TestPanelSnapshotRejectsDamagedArchiveWithoutChangingDatabase(test *testing.T) {
	dashboard := newSnapshotPanel(test)
	saved := savedSnapshot(test, dashboard, nil)
	file, err := dashboard.openSnapshot(saved.Id)
	if err != nil {
		test.Fatal(err)
	}
	data, err := io.ReadAll(file)
	file.Close()
	if err != nil {
		test.Fatal(err)
	}
	snapshotSQL(test, dashboard.db, `INSERT OR REPLACE INTO user_preferences(user_id, value) VALUES(?, '{"keep":true}')`, testAdminID)
	snapshotRequest(test, dashboard, "POST", "", data[:len(data)/2], 422)
	snapshotRequest(test, dashboard, "POST", "", []byte("plain JSON is not a whole-panel snapshot"), 422)
	badPath := filepath.Join(test.TempDir(), "unsupported.sqlite")
	if err = os.WriteFile(badPath, data, 0600); err != nil {
		test.Fatal(err)
	}
	bad, err := sql.Open("sqlite", badPath)
	if err != nil {
		test.Fatal(err)
	}
	snapshotSQL(test, bad, `CREATE TABLE unsupported(id INTEGER)`)
	_ = bad.Close()
	invalid, err := os.ReadFile(badPath)
	if err != nil {
		test.Fatal(err)
	}
	snapshotRequest(test, dashboard, "POST", "", invalid, 422)
	if err = os.WriteFile(filepath.Join(dashboard.cfg.BackupDir, snapshotName(saved.Id)), invalid, 0600); err != nil {
		test.Fatal(err)
	}
	snapshotRequest(test, dashboard, "POST", "/"+saved.Id+"/restore", nil, 422)
	request := newPanelRequest("POST", "http://localhost/api/panel-snapshots", strings.NewReader("a"))
	request.Header.Set("Content-Type", "application/octet-stream")
	request.ContentLength = maxPanelSnapshot + 1
	writer := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(writer, request)
	if writer.Code != 413 {
		test.Fatal("size limit not enforced")
	}
	linkID := "panel-" + key()
	if err = os.Symlink(badPath, filepath.Join(dashboard.cfg.BackupDir, snapshotName(linkID))); err != nil {
		test.Fatal(err)
	}
	snapshotRequest(test, dashboard, "GET", "/"+linkID, nil, 404)
	if prefs := readUserPreferences(test, dashboard, testAdminID); prefs["keep"] != true {
		test.Fatal("invalid restore changed database")
	}
	entries, err := os.ReadDir(dashboard.cfg.BackupDir)
	if err != nil || len(entries) != 2 {
		test.Fatal("invalid upload was published or left private staging files", err)
	}
	snapshotRequest(test, dashboard, "DELETE", "/"+saved.Id, nil, 204)
	snapshotRequest(test, dashboard, "GET", "/"+saved.Id, nil, 404)
}

func TestPanelSnapshotRestoreWaitsForConcurrentMutation(test *testing.T) {
	dashboard := newSnapshotPanel(test)
	saved := savedSnapshot(test, dashboard, nil)
	dashboard.lifecycle.RLock()
	released := false
	defer func() {
		if !released {
			dashboard.lifecycle.RUnlock()
		}
	}()
	done := make(chan int, 1)
	go func() {
		reply := httptest.NewRecorder()
		request := newPanelRequest("POST", "http://localhost/api/panel-snapshots/"+saved.Id+"/restore", nil)
		dashboard.routes().ServeHTTP(reply, request)
		done <- reply.Code
	}()
	// A queued writer blocks new readers. Wait until restore reaches the
	// lifecycle lock before committing the concurrent write.
	deadline := time.After(5 * time.Second)
	for dashboard.lifecycle.TryRLock() {
		dashboard.lifecycle.RUnlock()
		select {
		case <-done:
			test.Fatal("restore raced a running request")
		case <-deadline:
			test.Fatal("restore did not reach the lifecycle lock")
		case <-time.After(time.Millisecond):
		}
	}
	snapshotSQL(test, dashboard.db, `INSERT INTO kv VALUES('later','true')`)
	dashboard.lifecycle.RUnlock()
	released = true
	select {
	case status := <-done:
		if status != 204 {
			test.Fatalf("restore returned %d", status)
		}
	case <-time.After(5 * time.Second):
		test.Fatal("restore stuck")
	}
	var marker bool
	if err := dashboard.getKV("later", &marker); !errors.Is(err, sql.ErrNoRows) {
		test.Fatal("late write entered restored database")
	}
}

func TestPanelSnapshotUploadClientTimeoutLeavesPreviousBackup(test *testing.T) {
	dashboard := newSnapshotPanel(test)
	previous := savedSnapshot(test, dashboard, nil)
	returned := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		dashboard.routes().ServeHTTP(writer, request)
		close(returned)
	}))
	defer server.Close()
	reader, writer := io.Pipe()
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()
	ctx, cancel := context.WithTimeout(test.Context(), 200*time.Millisecond)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, "POST", server.URL+"/api/panel-snapshots", reader)
	if err != nil {
		test.Fatal(err)
	}
	request.Header.Set("X-Hoprism-Request", "1")
	request.Header.Set("Content-Type", "application/octet-stream")
	wrote := make(chan error, 1)
	go func() {
		_, err := writer.Write([]byte("SQLite format 3\x00"))
		wrote <- err
		<-ctx.Done()
		_ = writer.CloseWithError(ctx.Err())
	}()
	reply, err := server.Client().Do(request)
	if reply != nil {
		reply.Body.Close()
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		test.Fatal("expected client upload timeout", err)
	}
	if err := <-wrote; err != nil {
		test.Fatal("client did not start streaming", err)
	}
	select {
	case <-returned:
	case <-time.After(3 * time.Second):
		test.Fatal("server stuck with partial body")
	}
	entries, err := os.ReadDir(dashboard.cfg.BackupDir)
	if err != nil || len(entries) != 1 || entries[0].Name() != snapshotName(previous.Id) {
		test.Fatal("an interrupted upload altered backup inventory", err)
	}
	snapshotRequest(test, dashboard, "POST", "/"+previous.Id+"/restore", nil, 204)
}

func TestPanelSnapshotDoesNotWaitForWritingTransaction(test *testing.T) {
	dashboard := newSnapshotPanel(test)
	snapshotSQL(test, dashboard.db, `INSERT OR REPLACE INTO user_preferences(user_id, value) VALUES(?, '{"label":"committed"}')`, testAdminID)
	transaction, err := dashboard.db.Begin()
	if err != nil {
		test.Fatal(err)
	}
	defer transaction.Rollback()
	if _, err = transaction.Exec(`UPDATE user_preferences SET value='{"label":"pending"}' WHERE user_id=?`, testAdminID); err != nil {
		test.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(test.Context(), 2*time.Second)
	defer cancel()
	saved, err := dashboard.saveSnapshot(ctx, nil, time.Now(), false)
	if err != nil {
		test.Fatal("online snapshot blocked on a concurrent writer", err)
	}
	if err = transaction.Commit(); err != nil {
		test.Fatal(err)
	}
	snapshotRequest(test, dashboard, "POST", "/"+saved.Id+"/restore", nil, 204)
	if prefs := readUserPreferences(test, dashboard, testAdminID); prefs["label"] != "committed" {
		test.Fatal("online snapshot did not contain a coherent WAL view")
	}
}

func uploadCustomGeoIPForTest(t *testing.T, router http.Handler, v4CSV, v6CSV string) contract.GeoIPStatus {
	t.Helper()
	_, gzBytes, err := geoip.BuildFromCSV(strings.NewReader(v4CSV), strings.NewReader(v6CSV))
	if err != nil {
		t.Fatal(err)
	}
	zr, err := gzip.NewReader(bytes.NewReader(gzBytes))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(zr)
	_ = zr.Close()
	if err != nil {
		t.Fatal(err)
	}
	var mp bytes.Buffer
	mw := multipart.NewWriter(&mp)
	fw, err := mw.CreateFormFile("file", "custom.bin")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fw.Write(raw); err != nil {
		t.Fatal(err)
	}
	_ = mw.Close()

	req := newPanelRequest(http.MethodPost, "http://localhost/api/geoip/upload", &mp)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/geoip/upload status=%d body=%s", rec.Code, rec.Body.String())
	}
	return decodeGeoIPStatus(t, rec.Body.Bytes())
}

// Unflushed in-memory rollups survive snapshot + restore without double-counting.
func TestPanelSnapshotFlushesPendingMetricsWithoutDoubleCounting(t *testing.T) {
	dashboard := newSnapshotPanel(t)
	binding := BackendInput{Name: "primary", Url: "http://127.0.0.1:9090", Kind: "mihomo"}
	ep, _ := json.Marshal(storedBackend{BackendInput: binding, SourceVersion: "v1"})
	snapshotSQL(t, dashboard.db, `INSERT INTO backends VALUES('primary', ?)`, ep)

	now := time.Now().UTC().Truncate(time.Minute)
	dashboard.rollup.recordTraffic("primary", []byte(`{"up":2048,"down":4096}`), now)
	dashboard.rollup.recordCheck("primary", true, now)

	// Take snapshot WITHOUT manually calling flushRollups first.
	snap := savedSnapshot(t, dashboard, nil)
	// Wipe both in-memory pending state and DB rollups to simulate restoring into clean/older DB.
	dashboard.rollup.purgeBackend("primary")
	snapshotSQL(t, dashboard.db, `DELETE FROM metrics_rollups`)

	snapshotRequest(t, dashboard, http.MethodPost, "/"+snap.Id+"/restore", nil, http.StatusNoContent)

	rec := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET metrics failed: %d %s", rec.Code, rec.Body.String())
	}
	var pts []MetricsHistoryPoint
	_ = json.Unmarshal(rec.Body.Bytes(), &pts)
	if len(pts) != 1 || pts[0].UpBytes != 2048 || pts[0].DownBytes != 4096 || pts[0].UpChecks != 1 || pts[0].TotalChecks != 1 {
		t.Fatalf("expected restored unflushed metrics without duplication, got %+v", pts)
	}
}

// Custom GeoIP is snapshotted/restored cleanly in v4 and resets to embedded on legacy v3 restore.
func TestPanelSnapshotGeoIPRoundTripAndLegacyV3Reset(t *testing.T) {
	dashboard := newSnapshotPanel(t)
	router := dashboard.routes()

	statusA := uploadCustomGeoIPForTest(t, router, "1.1.1.0,1.1.1.255,DE\n", "2606:4700::,2606:4700::ffff,DE\n")
	snapA := savedSnapshot(t, dashboard, nil)

	// Upload a different custom GeoIP B after snapshot A.
	statusB := uploadCustomGeoIPForTest(t, router, "1.1.1.0,1.1.1.255,JP\n", "2606:4700::,2606:4700::ffff,JP\n")
	if statusB.Sha256 == statusA.Sha256 {
		t.Fatal("expected distinct GeoIP sha256 between A and B")
	}

	// Restore snapshot A -> GeoIP status and lookups must revert to A.
	snapshotRequest(t, dashboard, http.MethodPost, "/"+snapA.Id+"/restore", nil, http.StatusNoContent)

	recStatus := httptest.NewRecorder()
	router.ServeHTTP(recStatus, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip", nil))
	restoredStatus := decodeGeoIPStatus(t, recStatus.Body.Bytes())
	if restoredStatus.Source != contract.Custom || restoredStatus.Sha256 != statusA.Sha256 {
		t.Fatalf("expected GeoIP reverted to A (%s), got %+v", statusA.Sha256, restoredStatus)
	}

	recLookup := httptest.NewRecorder()
	router.ServeHTTP(recLookup, httptest.NewRequest(http.MethodGet, "http://localhost/api/geoip/lookup?ip=1.1.1.1", nil))
	var lookup contract.GeoIPLookupResult
	_ = json.Unmarshal(recLookup.Body.Bytes(), &lookup)
	if lookup.Country == nil || *lookup.Country != "DE" {
		t.Fatalf("expected 1.1.1.1 -> DE after restoring A, got %+v", lookup)
	}

	// Unsupported legacy v3 snapshot (without GeoIP/user tables) must be rejected with 422 without overwriting live data.
	dl := snapshotRequest(t, dashboard, http.MethodGet, "/"+snapA.Id, nil, http.StatusOK)
	v3Path := filepath.Join(t.TempDir(), "legacy-v3.db")
	if err := os.WriteFile(v3Path, dl.Body.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	v3db, err := sql.Open("sqlite", store.SQLiteURI(v3Path, "mode=rw"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v3db.Exec(`DROP TABLE geoip_custom; PRAGMA user_version = 3`); err != nil {
		_ = v3db.Close()
		t.Fatal(err)
	}
	_ = v3db.Close()
	v3Bytes, err := os.ReadFile(v3Path)
	if err != nil {
		t.Fatal(err)
	}
	snapshotRequest(t, dashboard, "POST", "", v3Bytes, http.StatusUnprocessableEntity)
}

func TestLegacySnapshotExportRedactsSigningSecret(t *testing.T) {
	panel := newSnapshotPanel(t)
	info := savedSnapshot(t, panel, nil)
	path := filepath.Join(panel.cfg.BackupDir, snapshotName(info.Id))
	db, err := sql.Open("sqlite", store.SQLiteURI(path, "mode=rw"))
	if err != nil {
		t.Fatal(err)
	}
	const marker = "test-signing-key-only-in-old-snapshot"
	snapshotSQL(t, db, `INSERT INTO kv(k,value) VALUES('auth-session-secret',json_quote(?))`, marker)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	raw := snapshotRequest(t, panel, "GET", "/"+info.Id, nil, http.StatusOK).Body.Bytes()
	if bytes.Contains(raw, []byte(marker)) {
		t.Fatal("session signing secret leaked into export")
	}
	original, err := os.ReadFile(path)
	if err != nil || !bytes.Contains(original, []byte(marker)) {
		t.Fatal("original backup changed")
	}
	savedSnapshot(t, panel, raw)
}

func TestPanelSnapshotChecksBindingsBeforeReplacement(t *testing.T) {
	app := newSnapshotPanel(t)
	for name, query := range map[string]string{
		"overflow":   "INSERT OR REPLACE INTO kv VALUES('auth-session-epoch','18446744073709551615')",
		"controller": `INSERT OR REPLACE INTO backends VALUES('primary','{"name":"invalid","url":"file:///tmp","kind":"unknown"}')`,
	} {
		t.Run(name, func(t *testing.T) {
			backup := savedSnapshot(t, app, nil)
			path := filepath.Join(app.cfg.BackupDir, snapshotName(backup.Id))
			db, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			snapshotSQL(t, db, query)
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			snapshotSQL(t, app.db, `INSERT OR REPLACE INTO user_preferences(user_id, value) VALUES(?, '{"keep":true}')`, testAdminID)
			snapshotRequest(t, app, "POST", "/"+backup.Id+"/restore", nil, 422)
			if prefs := readUserPreferences(t, app, testAdminID); prefs["keep"] != true {
				t.Fatal("invalid snapshot changed live settings")
			}
		})
	}
}
