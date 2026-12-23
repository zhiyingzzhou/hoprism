package observability

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"runtime/metrics"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
)

var latencyBuckets = [11]float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

type StreamCounterSource interface {
	StreamCounts() (frames uint64, dropped uint64, upstream int64, subscribers int64)
}

type Registry struct {
	mu              sync.Mutex
	httpFast        [8][600]atomic.Uint64
	httpRequests    map[string]*atomic.Uint64
	publishResults  map[string]*atomic.Uint64
	refreshResults  map[string]*atomic.Uint64
	latencyBuckets  [11]atomic.Uint64
	latencyCount    atomic.Uint64
	latencySumNanos atomic.Uint64
}

var methodNames = [8]string{
	http.MethodGet,
	http.MethodHead,
	http.MethodPost,
	http.MethodPut,
	http.MethodPatch,
	http.MethodDelete,
	http.MethodOptions,
	"OTHER",
}

func methodIndex(method string) int {
	switch method {
	case http.MethodGet:
		return 0
	case http.MethodHead:
		return 1
	case http.MethodPost:
		return 2
	case http.MethodPut:
		return 3
	case http.MethodPatch:
		return 4
	case http.MethodDelete:
		return 5
	case http.MethodOptions:
		return 6
	default:
		return 7
	}
}

func NewRegistry() *Registry {
	return &Registry{
		httpRequests:   map[string]*atomic.Uint64{},
		publishResults: map[string]*atomic.Uint64{},
		refreshResults: map[string]*atomic.Uint64{},
	}
}

func (r *Registry) counter(m map[string]*atomic.Uint64, key string) *atomic.Uint64 {
	r.mu.Lock()
	c, ok := m[key]
	if !ok {
		c = new(atomic.Uint64)
		m[key] = c
	}
	r.mu.Unlock()
	return c
}

func normalizeMethod(method string) string {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodOptions:
		return method
	default:
		return "OTHER"
	}
}

func (r *Registry) ObserveHTTP(method string, status int, seconds float64) {
	if r == nil {
		return
	}
	if status >= 100 && status < 600 {
		r.httpFast[methodIndex(method)][status].Add(1)
	} else {
		key := normalizeMethod(method) + "|" + strconv.Itoa(status)
		r.counter(r.httpRequests, key).Add(1)
	}
	r.latencyCount.Add(1)
	if seconds > 0 {
		r.latencySumNanos.Add(uint64(seconds * 1e9))
	}
	for idx, bound := range latencyBuckets {
		if seconds <= bound {
			r.latencyBuckets[idx].Add(1)
		}
	}
}

func (r *Registry) ObservePublish(result string) {
	if r == nil {
		return
	}
	r.counter(r.publishResults, result).Add(1)
}

func (r *Registry) ObserveRefresh(result string) {
	if r == nil {
		return
	}
	r.counter(r.refreshResults, result).Add(1)
}

func (r *Registry) snapshotCounters(m map[string]*atomic.Uint64) map[string]uint64 {
	r.mu.Lock()
	out := make(map[string]uint64, len(m))
	for k, v := range m {
		out[k] = v.Load()
	}
	r.mu.Unlock()
	return out
}

func (r *Registry) WritePrometheus(w io.Writer, streams StreamCounterSource, dbBytes func() int64) {
	line := func(s string) { _, _ = fmt.Fprintln(w, s) }
	linef := func(format string, args ...any) { _, _ = fmt.Fprintf(w, format, args...) }

	line("# HELP hoprism_http_requests_total Total HTTP requests handled by Hoprism.")
	line("# TYPE hoprism_http_requests_total counter")
	httpCounts := r.snapshotCounters(r.httpRequests)
	for mIdx, mName := range methodNames {
		for code := 100; code < 600; code++ {
			if n := r.httpFast[mIdx][code].Load(); n > 0 {
				httpCounts[mName+"|"+strconv.Itoa(code)] += n
			}
		}
	}
	for _, k := range sortedKeys(httpCounts) {
		method, status, _ := strings.Cut(k, "|")
		linef("hoprism_http_requests_total{method=%q,status=%q} %d\n", method, status, httpCounts[k])
	}

	line("# HELP hoprism_http_request_duration_seconds HTTP request latency histogram.")
	line("# TYPE hoprism_http_request_duration_seconds histogram")
	for idx, bound := range latencyBuckets {
		linef("hoprism_http_request_duration_seconds_bucket{le=%q} %d\n", strconv.FormatFloat(bound, 'g', -1, 64), r.latencyBuckets[idx].Load())
	}
	totalCount := r.latencyCount.Load()
	linef("hoprism_http_request_duration_seconds_bucket{le=\"+Inf\"} %d\n", totalCount)
	linef("hoprism_http_request_duration_seconds_sum %.6f\n", float64(r.latencySumNanos.Load())/1e9)
	linef("hoprism_http_request_duration_seconds_count %d\n", totalCount)

	if streams != nil {
		frames, dropped, upstream, subs := streams.StreamCounts()
		line("# HELP hoprism_stream_upstream_active Active upstream controller streams.")
		line("# TYPE hoprism_stream_upstream_active gauge")
		linef("hoprism_stream_upstream_active %d\n", upstream)
		line("# HELP hoprism_stream_subscribers Active downstream WebSocket subscribers.")
		line("# TYPE hoprism_stream_subscribers gauge")
		linef("hoprism_stream_subscribers %d\n", subs)
		line("# HELP hoprism_stream_frames_total Total upstream frames fanned out.")
		line("# TYPE hoprism_stream_frames_total counter")
		linef("hoprism_stream_frames_total %d\n", frames)
		line("# HELP hoprism_stream_dropped_frames_total Frames dropped for slow subscribers.")
		line("# TYPE hoprism_stream_dropped_frames_total counter")
		linef("hoprism_stream_dropped_frames_total %d\n", dropped)
	}

	line("# HELP hoprism_publish_total Total configuration publication attempts.")
	line("# TYPE hoprism_publish_total counter")
	pubCounts := r.snapshotCounters(r.publishResults)
	for _, k := range sortedKeys(pubCounts) {
		linef("hoprism_publish_total{result=%q} %d\n", k, pubCounts[k])
	}

	line("# HELP hoprism_profile_refresh_total Total remote profile refreshes.")
	line("# TYPE hoprism_profile_refresh_total counter")
	refCounts := r.snapshotCounters(r.refreshResults)
	for _, k := range sortedKeys(refCounts) {
		linef("hoprism_profile_refresh_total{result=%q} %d\n", k, refCounts[k])
	}

	if dbBytes != nil {
		line("# HELP hoprism_db_size_bytes Current SQLite database file size in bytes.")
		line("# TYPE hoprism_db_size_bytes gauge")
		linef("hoprism_db_size_bytes %d\n", dbBytes())
	}

	samples := []metrics.Sample{{Name: "/sched/goroutines:goroutines"}, {Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(samples)
	line("# HELP go_goroutines Number of goroutines currently running.")
	line("# TYPE go_goroutines gauge")
	linef("go_goroutines %d\n", samples[0].Value.Uint64())
	line("# HELP go_memstats_alloc_bytes Number of bytes allocated and still in use.")
	line("# TYPE go_memstats_alloc_bytes gauge")
	linef("go_memstats_alloc_bytes %d\n", samples[1].Value.Uint64())
}

func writeMetricsProblem(w http.ResponseWriter, status int, code, detail string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"type":   "about:blank",
		"title":  http.StatusText(status),
		"status": status,
		"detail": detail,
		"code":   code,
	})
}

func (r *Registry) Handler(streams StreamCounterSource, dbBytes func() int64, token string) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet {
			writeMetricsProblem(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Method not allowed.")
			return
		}
		if token != "" && subtle.ConstantTimeCompare([]byte(req.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
			writeMetricsProblem(w, http.StatusUnauthorized, "METRICS_UNAUTHORIZED", "Valid metrics bearer token required.")
			return
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		r.WritePrometheus(w, streams, dbBytes)
	}
}

func sortedKeys(m map[string]uint64) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
