package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestRollupFailedFlushPreservesAndRetriesWithoutDataLoss(t *testing.T) {
	dashboard := isolatedApp(t, "http://127.0.0.1:9090")
	now := time.Now().UTC().Truncate(time.Minute)

	dashboard.rollup.recordTraffic("primary", []byte(`{"up":900,"down":200}`), now)
	dashboard.rollup.recordCheck("primary", true, now)

	// Fail at BeginTx with canceled context, then retry twice.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := dashboard.flushRollups(ctx, now); err == nil {
		t.Fatal("expected failed flush on canceled context")
	}

	pendingAfterFail := dashboard.rollup.snapshotForBackend("primary")
	if got := pendingAfterFail[now.Unix()].upBytes; got != 900 {
		t.Fatalf("pending upBytes after failed flush = %d, want 900", got)
	}

	// Second failure must also retain pending records.
	if err := dashboard.flushRollups(ctx, now); err == nil {
		t.Fatal("expected second failed flush on canceled context")
	}

	// Successful retry flushes exact totals once, and a second retry is idempotent.
	if err := dashboard.flushRollups(t.Context(), now); err != nil {
		t.Fatal(err)
	}
	if err := dashboard.flushRollups(t.Context(), now); err != nil {
		t.Fatal(err)
	}

	var uploaded, downloaded, upChecks, totalChecks int64
	if err := dashboard.db.QueryRow(
		`SELECT COALESCE(sum(up_bytes),0), COALESCE(sum(down_bytes),0), COALESCE(sum(up_checks),0), COALESCE(sum(total_checks),0) FROM metrics_rollups WHERE backend='primary'`,
	).Scan(&uploaded, &downloaded, &upChecks, &totalChecks); err != nil {
		t.Fatal(err)
	}
	if uploaded != 900 || downloaded != 200 || upChecks != 1 || totalChecks != 1 {
		t.Fatalf("unexpected DB rollup totals: up=%d down=%d upChecks=%d total=%d", uploaded, downloaded, upChecks, totalChecks)
	}

	// Verify history API and panel snapshot match exact numbers.
	rec := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var pts []MetricsHistoryPoint
	if err := json.Unmarshal(rec.Body.Bytes(), &pts); err != nil {
		t.Fatal(err)
	}
	if len(pts) != 1 || pts[0].UpBytes != 900 || pts[0].DownBytes != 200 || pts[0].TotalChecks != 1 {
		t.Fatalf("unexpected history API response: %+v", pts)
	}
}

func TestRollupDropsLateProbesAndTrafficAcrossBackendReplacementAndRestore(t *testing.T) {
	started := make(chan struct{})
	resume := make(chan struct{})
	var closeOnce sync.Once
	previous := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		closeOnce.Do(func() { close(started) })
		<-resume
		send(w, 200, object{"version": "v1.19.33"})
	}))
	defer previous.Close()

	dashboard := isolatedApp(t, previous.URL)
	router := dashboard.routes()

	// Capture old identity before replacement.
	oldEp, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}

	probeDone := make(chan struct{})
	now := time.Now().UTC().Truncate(time.Minute)
	go func() {
		dashboard.probeAvailabilityRollup(t.Context(), now)
		close(probeDone)
	}()

	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("probe did not start")
	}

	// Delete primary and immediately create replacement reusing "primary".
	requestWorkspace(t, dashboard, http.MethodDelete, "/backends/primary", nil, "", http.StatusNoContent)
	requestWorkspace(t, dashboard, http.MethodPost, "/backends", BackendInput{
		Name: "replacement",
		Kind: "mihomo",
		Url:  "http://127.0.0.1:9090",
	}, "", http.StatusNoContent)

	// Unblock late probe response and also deliver a late traffic frame from the old identity.
	close(resume)
	<-probeDone
	dashboard.rollup.recordTrafficWithIdentity("primary", oldEp.MetricsEpoch, oldEp.SourceVersion, []byte(`{"up":1234,"down":5678}`), now)

	if snap := dashboard.rollup.snapshotForBackend("primary"); len(snap) != 0 {
		t.Fatalf("expected no late samples on replacement backend, got %+v", snap)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "[]\n" {
		t.Fatalf("expected empty history for replacement backend, got %d %s", rec.Code, rec.Body.String())
	}

	// Credential rotation preserves existing metrics history while rejecting late old-source samples.
	newEp, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	dashboard.rollup.recordTrafficWithIdentity("primary", newEp.MetricsEpoch, newEp.SourceVersion, []byte(`{"up":500,"down":600}`), now)
	if err := dashboard.flushRollups(t.Context(), now); err != nil {
		t.Fatal(err)
	}
	rotated := "new-secret"
	requestWorkspace(t, dashboard, http.MethodPut, "/backends/primary", BackendInput{
		Name:   "replacement",
		Kind:   "mihomo",
		Url:    "http://127.0.0.1:9090",
		Secret: &rotated,
	}, "", http.StatusNoContent)

	// Old sourceVersion frame must be dropped, while existing 500/600 remains.
	dashboard.rollup.recordCheckWithIdentity("primary", newEp.MetricsEpoch, newEp.SourceVersion, false, now)
	recRot := httptest.NewRecorder()
	router.ServeHTTP(recRot, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var pts []MetricsHistoryPoint
	_ = json.Unmarshal(recRot.Body.Bytes(), &pts)
	if len(pts) != 1 || pts[0].UpBytes != 500 || pts[0].DownBytes != 600 || pts[0].TotalChecks != 0 {
		t.Fatalf("unexpected history after credential rotation: %+v", pts)
	}
}

func TestRollupConcurrentFlushAndPurgeUnderRace(t *testing.T) {
	dashboard := isolatedApp(t, "http://127.0.0.1:9090")
	now := time.Now().UTC().Truncate(time.Minute)

	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		for i := range 20 {
			dashboard.rollup.recordTraffic("primary", []byte(`{"up":100,"down":200}`), now.Add(time.Duration(i)*time.Minute))
		}
	}()
	go func() {
		defer wg.Done()
		for range 20 {
			_ = dashboard.flushRollups(t.Context(), now)
		}
	}()
	go func() {
		defer wg.Done()
		for range 10 {
			dashboard.rollup.purgeBackend("primary")
		}
	}()
	wg.Wait()
}

// Deleting or changing backend URL/kind clears metrics history, while credential rotation preserves it.
func TestMetricsBackendLifecycleDeleteAndCredentialRotation(t *testing.T) {
	upstreamA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33"})
	}))
	defer upstreamA.Close()
	upstreamB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33"})
	}))
	defer upstreamB.Close()

	dashboard := isolatedApp(t, upstreamA.URL)
	router := dashboard.routes()
	now := time.Now().UTC().Truncate(time.Minute)

	dashboard.rollup.recordTraffic("primary", []byte(`{"up":1000,"down":2000}`), now)
	dashboard.rollup.recordCheck("primary", true, now)
	if err := dashboard.flushRollups(t.Context(), now); err != nil {
		t.Fatal(err)
	}

	// 1. Credential rotation + rename on same URL/kind preserves metrics history.
	rotatedSecret := "rotated-secret-123"
	requestWorkspace(t, dashboard, http.MethodPut, "/backends/primary", BackendInput{
		Name:   "Mihomo Rotated",
		Kind:   "mihomo",
		Url:    upstreamA.URL,
		Secret: &rotatedSecret,
	}, "", http.StatusNoContent)

	recHist := httptest.NewRecorder()
	router.ServeHTTP(recHist, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var pts []MetricsHistoryPoint
	_ = json.Unmarshal(recHist.Body.Bytes(), &pts)
	if len(pts) != 1 || pts[0].UpBytes != 1000 || pts[0].DownBytes != 2000 {
		t.Fatalf("expected metrics preserved after credential rotation, got %+v", pts)
	}

	// 2. Changing endpoint URL clears metrics history.
	requestWorkspace(t, dashboard, http.MethodPut, "/backends/primary", BackendInput{
		Name:   "Mihomo Moved",
		Kind:   "mihomo",
		Url:    upstreamB.URL,
		Secret: &rotatedSecret,
	}, "", http.StatusNoContent)
	recAfterMove := httptest.NewRecorder()
	router.ServeHTTP(recAfterMove, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var ptsAfterMove []MetricsHistoryPoint
	_ = json.Unmarshal(recAfterMove.Body.Bytes(), &ptsAfterMove)
	if len(ptsAfterMove) != 0 {
		t.Fatalf("expected metrics cleared after URL change, got %+v", ptsAfterMove)
	}

	// 3. Record fresh metrics, delete backend A, create backend B (reusing "primary") -> empty metrics.
	dashboard.rollup.recordTraffic("primary", []byte(`{"up":500,"down":600}`), now)
	dashboard.rollup.recordCheck("primary", true, now)

	requestWorkspace(t, dashboard, http.MethodDelete, "/backends/primary", nil, "", http.StatusNoContent)

	requestWorkspace(t, dashboard, http.MethodPost, "/backends", BackendInput{
		Name: "Fresh Backend",
		Kind: "mihomo",
		Url:  upstreamA.URL,
	}, "", http.StatusNoContent)
	var backends []Backend
	if err := json.Unmarshal(requestWorkspace(t, dashboard, http.MethodGet, "/backends", nil, "", http.StatusOK).Body.Bytes(), &backends); err != nil || len(backends) != 1 {
		t.Fatalf("expected 1 recreated backend, got %d (%v)", len(backends), err)
	}

	recAfterDel := httptest.NewRecorder()
	router.ServeHTTP(recAfterDel, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/"+backends[0].Id+"/metrics/history?range=24h", nil))
	var ptsAfterDel []MetricsHistoryPoint
	_ = json.Unmarshal(recAfterDel.Body.Bytes(), &ptsAfterDel)
	if len(ptsAfterDel) != 0 {
		t.Fatalf("expected recreated backend to have empty metrics, got %+v", ptsAfterDel)
	}
}

// Parent cancellation must not record a failure, whereas a per-probe error/timeout records total_checks=1, up_checks=0.
func TestProbeAvailabilityRollupDistinguishesParentCancelFromControllerFailure(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var mode int // 0 = block until release (parent cancel), 1 = error 500, 2 = 200 ok
	var modeMu sync.Mutex

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		modeMu.Lock()
		curMode := mode
		modeMu.Unlock()
		switch curMode {
		case 0:
			select {
			case started <- struct{}{}:
			default:
			}
			<-release
			send(w, 200, object{"version": "v1.19.33"})
		case 1:
			http.Error(w, "upstream down", http.StatusBadGateway)
		default:
			send(w, 200, object{"version": "v1.19.33"})
		}
	}))
	defer func() {
		close(release)
		upstream.Close()
	}()

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.routes()
	bucket := time.Now().UTC().Truncate(time.Minute)

	// 1. Cancel parent context while /version is in flight -> total_checks stays 0 even after flush.
	probeCtx, cancelProbe := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		dashboard.probeAvailabilityRollup(probeCtx, bucket)
	}()
	<-started
	cancelProbe()
	<-done
	if err := dashboard.flushRollups(t.Context(), bucket); err != nil {
		t.Fatal(err)
	}
	recCancel := httptest.NewRecorder()
	router.ServeHTTP(recCancel, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var ptsCancel []MetricsHistoryPoint
	_ = json.Unmarshal(recCancel.Body.Bytes(), &ptsCancel)
	if len(ptsCancel) != 0 {
		t.Fatalf("expected 0 rollups after parent cancellation, got %+v", ptsCancel)
	}

	// 2. Real controller error (parent ctx still alive) -> total_checks=1, up_checks=0.
	modeMu.Lock()
	mode = 1
	modeMu.Unlock()
	dashboard.probeAvailabilityRollup(t.Context(), bucket)
	if err := dashboard.flushRollups(t.Context(), bucket); err != nil {
		t.Fatal(err)
	}
	recFail := httptest.NewRecorder()
	router.ServeHTTP(recFail, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var ptsFail []MetricsHistoryPoint
	_ = json.Unmarshal(recFail.Body.Bytes(), &ptsFail)
	if len(ptsFail) != 1 || ptsFail[0].TotalChecks != 1 || ptsFail[0].UpChecks != 0 {
		t.Fatalf("expected total=1 up=0 on controller failure, got %+v", ptsFail)
	}

	// 3. Recovery -> total_checks=2, up_checks=1.
	modeMu.Lock()
	mode = 2
	modeMu.Unlock()
	dashboard.probeAvailabilityRollup(t.Context(), bucket)
	if err := dashboard.flushRollups(t.Context(), bucket); err != nil {
		t.Fatal(err)
	}
	recOK := httptest.NewRecorder()
	router.ServeHTTP(recOK, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var ptsOK []MetricsHistoryPoint
	_ = json.Unmarshal(recOK.Body.Bytes(), &ptsOK)
	if len(ptsOK) != 1 || ptsOK[0].TotalChecks != 2 || ptsOK[0].UpChecks != 1 {
		t.Fatalf("expected total=2 up=1 after recovery, got %+v", ptsOK)
	}
}
