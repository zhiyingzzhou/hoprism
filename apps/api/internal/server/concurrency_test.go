package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestScheduledRefreshDoesNotBlockSnapshotRestoreAndDiscardsStaleCommit(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		_, _ = w.Write([]byte("proxies: [{name: FreshNode, type: direct}]\nrules: ['MATCH,DIRECT']\n"))
	}))
	defer feedServer.Close()

	t.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	t.Setenv("HOPRISM_DATA", t.TempDir())
	t.Setenv("HOPRISM_BACKUPS", t.TempDir())

	dashboard, err := openApp()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dashboard.close() }()
	seedTestAdmin(t, dashboard)
	seedTrustedHosts(t, dashboard, "127.0.0.1")

	if _, err := dashboard.db.Exec(`INSERT INTO backends(id,input) VALUES('primary',?)`, `{"name":"Mihomo","kind":"mihomo","url":"http://127.0.0.1:9090","sourceVersion":"sv1"}`); err != nil {
		t.Fatal(err)
	}
	if _, err := dashboard.saveProfile(t.Context(), "p1", ProfileInput{
		Name:     "initial",
		Url:      feedServer.URL,
		Interval: 10,
		Content:  "proxies: [{name: OldNode, type: direct}]\nrules: ['MATCH,DIRECT']\n",
	}, false, "offline"); err != nil {
		t.Fatal(err)
	}

	snapshot := savedSnapshot(t, dashboard, nil)
	if _, err := dashboard.db.Exec(`UPDATE profiles SET summary=json_set(summary,'$.nextUpdate','2000-01-01T00:00:00Z') WHERE id='p1'`); err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		dashboard.scheduledWork(t.Context(), time.Now().UTC())
	}()

	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("scheduled refresh did not start HTTP fetch")
	}

	restoreStart := time.Now()
	snapshotRequest(t, dashboard, http.MethodPost, "/"+snapshot.Id+"/restore", nil, http.StatusNoContent)
	if elapsed := time.Since(restoreStart); elapsed > 500*time.Millisecond {
		t.Fatalf("RestorePanelSnapshot blocked for %v while scheduled refresh was downloading", elapsed)
	}

	close(release)
	<-done

	input, err := dashboard.forBackend("primary").profileInput("p1")
	if err != nil {
		t.Fatal(err)
	}
	if input.Content == "" || input.Content != "proxies: [{name: OldNode, type: direct}]\nrules: ['MATCH,DIRECT']\n" {
		t.Fatalf("stale scheduled refresh overwrote restored profile: %q", input.Content)
	}
}

func TestConcurrentCoreOperationsAndBackendEditsHaveNoRaces(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.routes()

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 10; j++ {
				ep, err := dashboard.endpoint("primary")
				if err != nil {
					continue
				}
				body, _ := json.Marshal(CoreRequest{Op: "select", Name: new("PROXY"), Body: &map[string]any{"name": "DIRECT"}})
				req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/core", bytes.NewReader(body))
				req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK && rec.Code != http.StatusNoContent && rec.Code != http.StatusConflict {
					t.Errorf("unexpected core status %d: %s", rec.Code, rec.Body.String())
				}
			}
		}()
	}

	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			ep, err := dashboard.endpoint("primary")
			if err != nil {
				return
			}
			payload, _ := json.Marshal(BackendInput{Name: "Mihomo-" + string(rune('A'+idx)), Kind: "mihomo", Url: upstream.URL})
			req := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary", bytes.NewReader(payload))
			req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusNoContent && rec.Code != http.StatusConflict && rec.Code != http.StatusBadRequest {
				t.Errorf("unexpected edit status %d: %s", rec.Code, rec.Body.String())
			}
		}(i)
	}

	wg.Wait()

	// Ensure reads through readDB work cleanly after concurrent writes.
	req := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /backends failed: %d %s", rec.Code, rec.Body.String())
	}
}

func TestRestoreKeepsPublicationLockAndRejectsOldGeneration(t *testing.T) {
	s := newSnapshotPanel(t)
	snapshotSQL(t, s.db, `INSERT INTO backends(id,input) VALUES('primary',?)`, `{"name":"Mihomo","kind":"mihomo","url":"http://127.0.0.1:9090","sourceVersion":"sv1"}`)
	var generation string
	if err := s.getKV("panel-generation", &generation); err != nil {
		t.Fatal(err)
	}
	ep, err := s.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	snapshot := savedSnapshot(t, s, nil)
	guard := s.forBackend("primary").applyMu
	guard.Lock()
	defer guard.Unlock()
	snapshotRequest(t, s, http.MethodPost, "/"+snapshot.Id+"/restore", nil, http.StatusNoContent)
	if s.forBackend("primary").applyMu != guard {
		t.Fatal("restore replaced an in-flight publication lock")
	}
	err = s.withSource(withRequestGeneration(t.Context(), generation), ep, func() error { t.Fatal("stale publication was committed"); return nil })
	if !errors.Is(err, errGenerationChanged) {
		t.Fatalf("unexpected commit error %v", err)
	}
	if routePolicies["POST /api/notifications/webhook/test"].mode != stagedBoundary {
		t.Fatal("webhook network call holds lifecycle read lock")
	}
	for _, route := range []string{
		"POST /api/auth/logout",
		"PATCH /api/auth/profile",
		"PATCH /api/users/{id}",
		"DELETE /api/users/{id}",
		"POST /api/users/{id}/revoke-sessions",
	} {
		if routePolicies[route].mode != stagedBoundary {
			t.Fatalf("route %s must use stagedBoundary to avoid re-entrant lifecycle RLock deadlock", route)
		}
	}
}

func TestWebhookCompletingAfterRestoreCannotWriteToRestoredPanel(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()

	panel := newSnapshotPanel(t)
	snapshot := savedSnapshot(t, panel, nil)
	seedTrustedHosts(t, panel, "127.0.0.1")
	payload, err := json.Marshal(storedWebhook{Enabled: true, Template: "generic", URL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	snapshotSQL(t, panel.db, `INSERT OR REPLACE INTO kv VALUES('webhook',?)`, payload)
	reply := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		panel.routes().ServeHTTP(reply, newPanelRequest(http.MethodPost, "http://localhost/api/notifications/webhook/test", nil))
	}()
	select {
	case <-started:
	case <-done:
		t.Fatalf("delivery did not start: %d %s", reply.Code, reply.Body.String())
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for webhook delivery")
	}
	if !panel.lifecycle.TryLock() {
		t.Fatal("webhook delivery blocked snapshot restoration")
	}
	panel.lifecycle.Unlock()
	snapshotRequest(t, panel, http.MethodPost, "/"+snapshot.Id+"/restore", nil, http.StatusNoContent)
	unblock()
	<-done
	if reply.Code != http.StatusNoContent {
		t.Fatalf("unexpected delivery result: %d %s", reply.Code, reply.Body.String())
	}
	var count int
	if err := panel.db.QueryRow(`SELECT count(*) FROM audit_logs WHERE action='webhook.test'`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("stale audit entries: %d (%v)", count, err)
	}
}

func TestStagedGenerationConflictUpdatesResponseHeaderAndAbortsPreview(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		_, _ = w.Write([]byte("proxies: [{name: FreshNode, type: direct}]\nrules: ['MATCH,DIRECT']\n"))
	}))
	defer feedServer.Close()
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()

	panel := newSnapshotPanel(t)
	seedTrustedHosts(t, panel, "127.0.0.1")
	snapshotSQL(t, panel.db, `INSERT INTO backends(id,input) VALUES('primary',?)`, `{"name":"Mihomo","kind":"mihomo","url":"http://127.0.0.1:9090","sourceVersion":"sv1"}`)
	var preGen string
	if err := panel.getKV("panel-generation", &preGen); err != nil {
		t.Fatal(err)
	}
	ep, err := panel.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	snapshot := savedSnapshot(t, panel, nil)

	importBody, _ := json.Marshal(ProfileInput{Name: "SlowFeed", Url: feedServer.URL})
	req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/profiles", bytes.NewReader(importBody))
	req.Header.Set("X-Hoprism-Generation", preGen)
	req.Header.Set("X-Hoprism-Source", ep.SourceVersion)

	reply := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		panel.routes().ServeHTTP(reply, req)
	}()

	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for import HTTP request")
	}

	snapshotRequest(t, panel, http.MethodPost, "/"+snapshot.Id+"/restore", nil, http.StatusNoContent)
	var postGen string
	if err := panel.getKV("panel-generation", &postGen); err != nil {
		t.Fatal(err)
	}
	if postGen == preGen {
		t.Fatal("expected snapshot restore to advance panel-generation")
	}

	unblock()
	<-done

	if reply.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict after restore, got %d %s", reply.Code, reply.Body.String())
	}
	if got := reply.Header().Get("X-Hoprism-Generation"); got != postGen {
		t.Fatalf("expected updated X-Hoprism-Generation %q, got %q", postGen, got)
	}
	var prob Problem
	if err := json.Unmarshal(reply.Body.Bytes(), &prob); err != nil {
		t.Fatal(err)
	}
	if prob.Code == nil || *prob.Code != "GENERATION_CHANGED" {
		t.Fatalf("expected GENERATION_CHANGED problem code, got %+v", prob.Code)
	}
}

func TestImportProfileRejectsConcurrentSaveEnhancements(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		_, _ = w.Write([]byte("proxies: [{name: NodeA, type: direct}]\nproxy-groups: [{name: PROXY, type: select, proxies: [NodeA]}]\nrules: ['MATCH,PROXY']\n"))
	}))
	defer feedServer.Close()
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()

	panel := newSnapshotPanel(t)
	seedTrustedHosts(t, panel, "127.0.0.1")
	snapshotSQL(t, panel.db, `INSERT INTO backends(id,input) VALUES('primary',?)`, `{"name":"Mihomo","kind":"mihomo","url":"http://127.0.0.1:9090","sourceVersion":"sv1"}`)
	ep, err := panel.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	router := panel.routes()

	importBody, _ := json.Marshal(ProfileInput{Name: "RaceFeed", Url: feedServer.URL})
	req := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/profiles", bytes.NewReader(importBody))
	req.Header.Set("X-Hoprism-Source", ep.SourceVersion)

	reply := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		router.ServeHTTP(reply, req)
	}()

	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for import HTTP request")
	}

	enhBody, _ := json.Marshal(Enhancements{Merge: "ipv6: true\n", Script: ""})
	enhReq := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/enhancements", bytes.NewReader(enhBody))
	enhReq.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	enhRec := httptest.NewRecorder()
	router.ServeHTTP(enhRec, enhReq)
	if enhRec.Code != http.StatusNoContent {
		t.Fatalf("SaveEnhancements failed: %d %s", enhRec.Code, enhRec.Body.String())
	}

	unblock()
	<-done

	if reply.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict on concurrent SaveEnhancements, got %d %s", reply.Code, reply.Body.String())
	}
	var count int
	if err := panel.db.QueryRow(`SELECT count(*) FROM profiles WHERE backend='primary'`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("stale profile persisted despite concurrent enhancement change: count=%d err=%v", count, err)
	}
}

func TestPreviewActivationDetectsConcurrentRestoreBeforeCompose(t *testing.T) {
	const baselineYAML = "mixed-port: 7890\nallow-lan: false\nmode: rule\nproxies:\n  - name: BaseNode\n    type: direct\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: [BaseNode]\nrules:\n  - MATCH,PROXY\n"

	var currentConfig = baselineYAML
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/configs":
			send(w, 200, object{"mixed-port": 7890, "allow-lan": false, "mode": "rule"})
		case r.Method == http.MethodGet && r.URL.Path == "/proxies":
			send(w, 200, object{
				"proxies": object{
					"BaseNode": object{"name": "BaseNode", "type": "direct"},
					"PROXY":    object{"name": "PROXY", "type": "Selector", "all": []string{"BaseNode"}, "now": "BaseNode"},
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/rules":
			send(w, 200, object{"rules": []object{{"type": "Match", "payload": "", "proxy": "PROXY"}}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()
	_ = currentConfig

	panel := isolatedApp(t, upstream.URL)
	router := panel.routes()
	ep, err := panel.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := panel.saveProfile(t.Context(), "p1", ProfileInput{
		Name:    "Feed 1",
		Content: "proxies:\n  - name: FeedNode\n    type: direct\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: [FeedNode]\nrules:\n  - MATCH,PROXY\n",
	}, false, "offline"); err != nil {
		t.Fatal(err)
	}

	reqState := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/state", nil)
	recState := httptest.NewRecorder()
	router.ServeHTTP(recState, reqState)
	var state0 State
	_ = json.Unmarshal(recState.Body.Bytes(), &state0)

	baseBody, _ := json.Marshal(map[string]string{"content": baselineYAML})
	reqBase := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/baseline", bytes.NewReader(baseBody))
	reqBase.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	reqBase.Header.Set("X-Hoprism-Revision", state0.Version)
	recBase := httptest.NewRecorder()
	router.ServeHTTP(recBase, reqBase)
	if recBase.Code != http.StatusNoContent {
		t.Fatalf("SaveBaseline failed: %d %s", recBase.Code, recBase.Body.String())
	}

	reqState1 := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/state", nil)
	recState1 := httptest.NewRecorder()
	router.ServeHTTP(recState1, reqState1)
	var state1 State
	_ = json.Unmarshal(recState1.Body.Bytes(), &state1)

	snapshot := savedSnapshot(t, panel, nil)
	snapshotRequest(t, panel, http.MethodPost, "/"+snapshot.Id+"/restore", nil, http.StatusNoContent)

	// Calling PreviewActivation with the pre-restore generation/source must fail with 409.
	previewBody, _ := json.Marshal(Activation{Profile: "p1", Group: "", Hops: []Hop{}, ExpectedVersion: state1.Version})
	reqPrev := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/state/preview", bytes.NewReader(previewBody))
	reqPrev.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	recPrev := httptest.NewRecorder()
	router.ServeHTTP(recPrev, reqPrev)
	if recPrev.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict for pre-restore PreviewActivation, got %d %s", recPrev.Code, recPrev.Body.String())
	}
}
