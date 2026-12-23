package server

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"net/http"
	"os"
	"slices"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/dae"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
)

func (s *Server) dbSizeBytes() int64 {
	if s == nil || s.cfg.DataFile == "" {
		return 0
	}
	info, err := os.Stat(s.cfg.DataFile)
	if err != nil {
		return 0
	}
	return info.Size()
}

func (s *Server) ReadMetrics(w http.ResponseWriter, r *http.Request) {
	if !s.cfg.MetricsEnabled || s.cfg.MetricsListen != "" {
		problem.WriteCoded(w, r, http.StatusNotFound, "METRICS_DISABLED", "未启用面板指标接口", "Panel metrics are disabled.")
		return
	}
	if r.Method != http.MethodGet {
		problem.WriteCoded(w, r, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "不支持的请求方法", "Method not allowed.")
		return
	}
	if s.cfg.MetricsToken != "" && subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.cfg.MetricsToken)) != 1 {
		problem.WriteCoded(w, r, http.StatusUnauthorized, "METRICS_UNAUTHORIZED", "需要有效的指标访问令牌", "Valid metrics bearer token required.")
		return
	}
	s.metricsHandler().ServeHTTP(w, r)
}

func (s *Server) metricsHandler() http.HandlerFunc {
	return s.metrics.Handler(s.streams, s.dbSizeBytes, s.cfg.MetricsToken)
}

type rollupKey struct {
	backend string
	epoch   string
	bucket  int64
}

type rollupBucket struct {
	upBytes     int64
	downBytes   int64
	upChecks    int64
	totalChecks int64
}

type rollupBatchItem struct {
	key    rollupKey
	bucket rollupBucket
}

type rollupCollector struct {
	flushMu       sync.RWMutex
	mu            sync.Mutex
	generation    uint64
	activeEpochs  map[string]string
	activeSources map[string]string
	pending       map[rollupKey]*rollupBucket
	inFlight      map[rollupKey]*rollupBucket
}

func newRollupCollector() *rollupCollector {
	return &rollupCollector{
		activeEpochs:  map[string]string{},
		activeSources: map[string]string{},
		pending:       map[rollupKey]*rollupBucket{},
		inFlight:      map[rollupKey]*rollupBucket{},
	}
}

func (c *rollupCollector) syncIdentitiesLocked(epochs, sources map[string]string, resetData bool) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if resetData {
		c.generation++
		c.pending = map[rollupKey]*rollupBucket{}
		c.inFlight = map[rollupKey]*rollupBucket{}
	}
	c.activeEpochs = make(map[string]string, len(epochs))
	for k, v := range epochs {
		c.activeEpochs[k] = v
	}
	c.activeSources = make(map[string]string, len(sources))
	for k, v := range sources {
		c.activeSources[k] = v
	}
	c.mu.Unlock()
}

func (c *rollupCollector) setBackendIdentityLocked(backend, epoch, sourceVersion string, clearMetrics bool) {
	if c == nil || backend == "" {
		return
	}
	c.mu.Lock()
	if clearMetrics {
		c.deleteBackendLocked(backend)
	}
	c.activeEpochs[backend] = epoch
	c.activeSources[backend] = sourceVersion
	c.mu.Unlock()
}

func (c *rollupCollector) hasPending() bool {
	if c == nil {
		return false
	}
	c.mu.Lock()
	has := len(c.pending) > 0 || len(c.inFlight) > 0
	c.mu.Unlock()
	return has
}

func (c *rollupCollector) purgeBackend(backend string) {
	if c == nil || backend == "" {
		return
	}
	c.flushMu.Lock()
	c.purgeBackendLocked(backend)
	c.flushMu.Unlock()
}

func (c *rollupCollector) purgeBackendLocked(backend string) {
	if c == nil || backend == "" {
		return
	}
	c.mu.Lock()
	c.deleteBackendLocked(backend)
	delete(c.activeEpochs, backend)
	delete(c.activeSources, backend)
	c.mu.Unlock()
}

func (c *rollupCollector) deleteBackendLocked(backend string) {
	for k := range c.pending {
		if k.backend == backend {
			delete(c.pending, k)
		}
	}
	for k := range c.inFlight {
		if k.backend == backend {
			delete(c.inFlight, k)
		}
	}
}

func (c *rollupCollector) isBatchItemActiveLocked(k rollupKey) bool {
	if k.epoch == "" {
		return true
	}
	return c.activeEpochs[k.backend] == k.epoch
}

func (c *rollupCollector) takeBatch() ([]rollupBatchItem, uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	gen := c.generation
	if len(c.pending) == 0 {
		return nil, gen
	}
	batch := make([]rollupBatchItem, 0, len(c.pending))
	c.inFlight = make(map[rollupKey]*rollupBucket, len(c.pending))
	for k, v := range c.pending {
		if !c.isBatchItemActiveLocked(k) {
			continue
		}
		copied := *v
		c.inFlight[k] = &copied
		batch = append(batch, rollupBatchItem{key: k, bucket: copied})
	}
	c.pending = map[rollupKey]*rollupBucket{}
	return batch, gen
}

func (c *rollupCollector) restoreBatch(batch []rollupBatchItem, gen uint64, now time.Time) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.generation != gen {
		return
	}
	clear(c.inFlight)
	cutoff := now.Add(-30 * 24 * time.Hour).Unix()
	for _, item := range batch {
		if item.key.bucket < cutoff || !c.isBatchItemActiveLocked(item.key) {
			continue
		}
		cur := c.ensureBucketLocked(item.key.backend, item.key.epoch, item.key.bucket)
		cur.upBytes += item.bucket.upBytes
		cur.downBytes += item.bucket.downBytes
		cur.upChecks += item.bucket.upChecks
		cur.totalChecks += item.bucket.totalChecks
	}
}

func (c *rollupCollector) commitInFlight(gen uint64) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if c.generation == gen {
		clear(c.inFlight)
	}
	c.mu.Unlock()
}

func (c *rollupCollector) recordTraffic(backend string, raw []byte, now time.Time) {
	if c == nil || backend == "" {
		return
	}
	c.recordTrafficInternal(backend, "", "", false, raw, now)
}

func (c *rollupCollector) recordTrafficWithIdentity(backend, epoch, sourceVersion string, raw []byte, now time.Time) {
	if c == nil || backend == "" || epoch == "" {
		return
	}
	c.recordTrafficInternal(backend, epoch, sourceVersion, true, raw, now)
}

func (c *rollupCollector) recordTrafficInternal(backend, epoch, sourceVersion string, requireIdentity bool, raw []byte, now time.Time) {
	var sample struct {
		Up   int64 `json:"up"`
		Down int64 `json:"down"`
	}
	if json.Unmarshal(raw, &sample) != nil || (sample.Up <= 0 && sample.Down <= 0) {
		return
	}
	bucket := now.UTC().Truncate(time.Minute).Unix()
	c.mu.Lock()
	defer c.mu.Unlock()
	if requireIdentity {
		if c.activeEpochs[backend] != epoch {
			return
		}
		if sourceVersion != "" && c.activeSources[backend] != sourceVersion {
			return
		}
	} else {
		epoch = c.activeEpochs[backend]
	}
	b := c.ensureBucketLocked(backend, epoch, bucket)
	if sample.Up > 0 {
		b.upBytes += sample.Up
	}
	if sample.Down > 0 {
		b.downBytes += sample.Down
	}
}

func (c *rollupCollector) recordCheck(backend string, up bool, now time.Time) {
	if c == nil || backend == "" {
		return
	}
	c.recordCheckInternal(backend, "", "", false, up, now)
}

func (c *rollupCollector) recordCheckWithIdentity(backend, epoch, sourceVersion string, up bool, now time.Time) {
	if c == nil || backend == "" || epoch == "" {
		return
	}
	c.recordCheckInternal(backend, epoch, sourceVersion, true, up, now)
}

func (c *rollupCollector) recordCheckInternal(backend, epoch, sourceVersion string, requireIdentity, up bool, now time.Time) {
	bucket := now.UTC().Truncate(time.Minute).Unix()
	c.mu.Lock()
	defer c.mu.Unlock()
	if requireIdentity {
		if c.activeEpochs[backend] != epoch {
			return
		}
		if sourceVersion != "" && c.activeSources[backend] != sourceVersion {
			return
		}
	} else {
		epoch = c.activeEpochs[backend]
	}
	b := c.ensureBucketLocked(backend, epoch, bucket)
	b.totalChecks++
	if up {
		b.upChecks++
	}
}

func (c *rollupCollector) ensureBucketLocked(backend, epoch string, bucket int64) *rollupBucket {
	key := rollupKey{backend: backend, epoch: epoch, bucket: bucket}
	b := c.pending[key]
	if b == nil {
		b = &rollupBucket{}
		c.pending[key] = b
	}
	return b
}

func (c *rollupCollector) snapshotForBackend(backend string) map[int64]rollupBucket {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	out := map[int64]rollupBucket{}
	for _, src := range []map[rollupKey]*rollupBucket{c.inFlight, c.pending} {
		for k, v := range src {
			if k.backend == backend && c.isBatchItemActiveLocked(k) {
				cur := out[k.bucket]
				cur.upBytes += v.upBytes
				cur.downBytes += v.downBytes
				cur.upChecks += v.upChecks
				cur.totalChecks += v.totalChecks
				out[k.bucket] = cur
			}
		}
	}
	return out
}

func (s *Server) probeAvailabilityRollup(ctx context.Context, now time.Time) {
	if s.rollup == nil {
		return
	}
	targets := s.loadCollectorTargets(ctx)
	group, probeParent := errgroup.WithContext(ctx)
	group.SetLimit(4)
	for _, ep := range targets {
		group.Go(func() error {
			if ctx.Err() != nil || probeParent.Err() != nil {
				return nil
			}
			probeCtx, cancel := context.WithTimeout(probeParent, 2*time.Second)
			defer cancel()
			var err error
			if ep.Kind == "dae" {
				_, _, err = dae.Operation(probeCtx, ep, contract.CoreRequest{Op: "version"})
			} else {
				_, _, err = coreclient.Call(probeCtx, ep, http.MethodGet, "/version", nil, nil)
			}
			// Parent cancellation/shutdown must not penalize controller availability;
			// only per-probe timeouts and controller/network failures count.
			if ctx.Err() != nil || probeParent.Err() != nil {
				return nil
			}
			s.rollup.recordCheckWithIdentity(ep.Id, ep.MetricsEpoch, ep.SourceVersion, err == nil, now)
			return nil
		})
	}
	_ = group.Wait()
}

func (s *Server) flushRollups(ctx context.Context, now time.Time) error {
	if s.rollup == nil || s.db == nil {
		return nil
	}
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	return s.flushRollupsLocked(ctx, now, true)
}

// flushRollupsLocked persists pending rollups into SQLite.
// Caller must hold s.lifecycle.RLock (or Lock).
func (s *Server) flushRollupsLocked(ctx context.Context, now time.Time, prune bool) (err error) {
	if s.rollup == nil || s.db == nil {
		return nil
	}
	s.rollup.flushMu.Lock()
	defer s.rollup.flushMu.Unlock()

	batch, gen := s.rollup.takeBatch()
	if len(batch) == 0 && !prune {
		return nil
	}

	defer func() {
		if err != nil {
			s.rollup.restoreBatch(batch, gen, now)
		}
	}()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if len(batch) > 0 {
		stmt, err := tx.PrepareContext(ctx, `INSERT INTO metrics_rollups(backend,bucket_ts,granularity,up_bytes,down_bytes,up_checks,total_checks)
			VALUES(?,?,'1m',?,?,?,?)
			ON CONFLICT(backend,granularity,bucket_ts) DO UPDATE SET
			up_bytes=up_bytes+excluded.up_bytes,
			down_bytes=down_bytes+excluded.down_bytes,
			up_checks=up_checks+excluded.up_checks,
			total_checks=total_checks+excluded.total_checks`)
		if err != nil {
			return err
		}
		defer func() { _ = stmt.Close() }()
		for _, item := range batch {
			if _, err := stmt.ExecContext(ctx, item.key.backend, item.key.bucket, item.bucket.upBytes, item.bucket.downBytes, item.bucket.upChecks, item.bucket.totalChecks); err != nil {
				return err
			}
		}
	}

	if prune {
		cutoff1m := now.UTC().Add(-24 * time.Hour).Unix()
		cutoff1h := now.UTC().Add(-30 * 24 * time.Hour).Unix()
		if _, err := tx.ExecContext(ctx, `INSERT INTO metrics_rollups(backend,bucket_ts,granularity,up_bytes,down_bytes,up_checks,total_checks)
			SELECT backend, (bucket_ts/3600)*3600, '1h', sum(up_bytes), sum(down_bytes), sum(up_checks), sum(total_checks)
			FROM metrics_rollups WHERE granularity='1m' AND bucket_ts < ?
			GROUP BY backend, (bucket_ts/3600)*3600
			ON CONFLICT(backend,granularity,bucket_ts) DO UPDATE SET
			up_bytes=up_bytes+excluded.up_bytes,
			down_bytes=down_bytes+excluded.down_bytes,
			up_checks=up_checks+excluded.up_checks,
			total_checks=total_checks+excluded.total_checks`, cutoff1m); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM metrics_rollups WHERE granularity='1m' AND bucket_ts < ?`, cutoff1m); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM metrics_rollups WHERE granularity='1h' AND bucket_ts < ?`, cutoff1h); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.rollup.commitInFlight(gen)
	return nil
}

func (s *Server) runRollupLoop(ctx context.Context) {
	if !s.cfg.MetricsRollupEnabled {
		return
	}
	probeTicker := time.NewTicker(time.Minute)
	flushTicker := time.NewTicker(5 * time.Minute)
	defer probeTicker.Stop()
	defer flushTicker.Stop()
	for {
		select {
		case <-ctx.Done():
			flushCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			_ = s.flushRollups(flushCtx, time.Now().UTC())
			cancel()
			return
		case now := <-probeTicker.C:
			s.probeAvailabilityRollup(ctx, now.UTC())
		case now := <-flushTicker.C:
			if err := s.flushRollups(ctx, now.UTC()); err != nil {
				logging.Logger().Warn("failed to flush metrics rollups", "error", logging.RedactError(err))
			}
		}
	}
}

func (s *Server) ReadMetricsHistory(w http.ResponseWriter, r *http.Request, backend string, params contract.ReadMetricsHistoryParams) {
	rangeOpt := contract.N24h
	if params.Range != nil {
		if !params.Range.Valid() {
			problem.WriteFieldCoded(w, r, http.StatusBadRequest, "range", "INVALID_PARAM", "无效的时间范围参数，仅支持 24h、7d 或 30d。", "Invalid range parameter; expected 24h, 7d, or 30d.")
			return
		}
		rangeOpt = *params.Range
	}
	now := time.Now().UTC()
	granularity := "1m"
	since := (now.Add(-24*time.Hour).Unix() / 60) * 60
	switch rangeOpt {
	case contract.N7d:
		granularity = "1h"
		since = (now.Add(-7*24*time.Hour).Unix() / 3600) * 3600
	case contract.N30d:
		granularity = "1h"
		since = (now.Add(-30*24*time.Hour).Unix() / 3600) * 3600
	}

	merged := map[int64]rollupBucket{}
	readMerged := func() error {
		if s.rollup != nil {
			s.rollup.flushMu.RLock()
			defer s.rollup.flushMu.RUnlock()
		}
		var rows *sql.Rows
		var err error
		if granularity == "1h" {
			rows, err = s.reader().QueryContext(r.Context(),
				`SELECT bucket_ts,up_bytes,down_bytes,up_checks,total_checks FROM metrics_rollups WHERE backend=? AND granularity IN ('1h','1m') AND bucket_ts>=? ORDER BY bucket_ts ASC`,
				backend, since)
		} else {
			rows, err = s.reader().QueryContext(r.Context(),
				`SELECT bucket_ts,up_bytes,down_bytes,up_checks,total_checks FROM metrics_rollups WHERE backend=? AND granularity=? AND bucket_ts>=? ORDER BY bucket_ts ASC`,
				backend, granularity, since)
		}
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var ts int64
			var b rollupBucket
			if err := rows.Scan(&ts, &b.upBytes, &b.downBytes, &b.upChecks, &b.totalChecks); err != nil {
				return err
			}
			keyTs := ts
			if granularity == "1h" {
				keyTs = (ts / 3600) * 3600
			}
			cur := merged[keyTs]
			cur.upBytes += b.upBytes
			cur.downBytes += b.downBytes
			cur.upChecks += b.upChecks
			cur.totalChecks += b.totalChecks
			merged[keyTs] = cur
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for ts, b := range s.rollup.snapshotForBackend(backend) {
			keyTs := ts
			if granularity == "1h" {
				keyTs = (ts / 3600) * 3600
			}
			if keyTs < since {
				continue
			}
			cur := merged[keyTs]
			cur.upBytes += b.upBytes
			cur.downBytes += b.downBytes
			cur.upChecks += b.upChecks
			cur.totalChecks += b.totalChecks
			merged[keyTs] = cur
		}
		return nil
	}
	if err := readMerged(); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取统计历史失败", "Failed to read metrics history.", err)
		return
	}

	keys := make([]int64, 0, len(merged))
	for k := range merged {
		keys = append(keys, k)
	}
	slices.Sort(keys)

	points := make([]contract.MetricsHistoryPoint, 0, len(keys))
	for _, ts := range keys {
		b := merged[ts]
		pt := contract.MetricsHistoryPoint{
			Ts:          ts,
			UpBytes:     b.upBytes,
			DownBytes:   b.downBytes,
			UpChecks:    b.upChecks,
			TotalChecks: b.totalChecks,
		}
		if b.totalChecks > 0 {
			avail := float32(b.upChecks) / float32(b.totalChecks)
			pt.Availability = &avail
		}
		points = append(points, pt)
	}
	problem.WriteJSON(w, http.StatusOK, points)
}
