package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestMetricsRollupAggregationRetentionAndHistory(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33"})
	}))
	defer upstream.Close()

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.routes()

	now := time.Now().UTC().Truncate(time.Hour).Add(-30 * time.Minute)
	dashboard.rollup.recordTraffic("primary", []byte(`{"up":1024,"down":2048}`), now)
	dashboard.rollup.recordTraffic("primary", []byte(`{"up":512,"down":1024}`), now)
	dashboard.probeAvailabilityRollup(t.Context(), now)

	// Unflushed data appears immediately in 24h query
	recLive := httptest.NewRecorder()
	router.ServeHTTP(recLive, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	if recLive.Code != http.StatusOK {
		t.Fatalf("GET history failed: %d %s", recLive.Code, recLive.Body.String())
	}
	var pts []MetricsHistoryPoint
	_ = json.Unmarshal(recLive.Body.Bytes(), &pts)
	if len(pts) != 1 || pts[0].UpBytes != 1536 || pts[0].DownBytes != 3072 || pts[0].UpChecks != 1 || pts[0].TotalChecks != 1 || pts[0].Availability == nil || *pts[0].Availability != 1 {
		t.Fatalf("unexpected unflushed rollup points: %+v", pts)
	}

	// Unprobed bucket must omit availability instead of reporting 100%.
	unprobedBucket := now.Add(-2 * time.Minute)
	dashboard.rollup.recordTraffic("primary", []byte(`{"up":100,"down":200}`), unprobedBucket)
	recUnprobed := httptest.NewRecorder()
	router.ServeHTTP(recUnprobed, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=24h", nil))
	var ptsUnprobed []MetricsHistoryPoint
	_ = json.Unmarshal(recUnprobed.Body.Bytes(), &ptsUnprobed)
	if len(ptsUnprobed) != 2 || ptsUnprobed[0].TotalChecks != 0 || ptsUnprobed[0].Availability != nil {
		t.Fatalf("expected unprobed bucket to omit availability, got %+v", ptsUnprobed)
	}

	// Record an older >24h bucket to test 1m -> 1h rollup and pruning
	oldBucket := now.Add(-48 * time.Hour)
	dashboard.rollup.recordTraffic("primary", []byte(`{"up":4000,"down":8000}`), oldBucket)
	dashboard.rollup.recordCheck("primary", false, oldBucket)
	if err := dashboard.flushRollups(t.Context(), now); err != nil {
		t.Fatal(err)
	}

	var count1m int
	_ = dashboard.db.QueryRow(`SELECT count(*) FROM metrics_rollups WHERE granularity='1m'`).Scan(&count1m)
	if count1m != 2 {
		t.Fatalf("expected 2 retained 1m buckets, got %d", count1m)
	}

	rec7d := httptest.NewRecorder()
	router.ServeHTTP(rec7d, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/metrics/history?range=7d", nil))
	if rec7d.Code != http.StatusOK {
		t.Fatalf("GET 7d history failed: %d %s", rec7d.Code, rec7d.Body.String())
	}
	var pts7d []MetricsHistoryPoint
	_ = json.Unmarshal(rec7d.Body.Bytes(), &pts7d)
	if len(pts7d) != 2 || pts7d[1].UpBytes != 1636 || pts7d[1].DownBytes != 3272 || pts7d[0].UpBytes != 4000 || pts7d[0].TotalChecks != 1 || pts7d[0].UpChecks != 0 || pts7d[0].Availability == nil || *pts7d[0].Availability != 0 {
		t.Fatalf("unexpected 7d rollup points: %+v", pts7d)
	}
}
