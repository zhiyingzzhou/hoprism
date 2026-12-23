package server

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"hoprism/internal/coreclient"
	"hoprism/internal/dae"
	"hoprism/internal/stream"
)

type collectorTargetKey struct {
	id            string
	sourceVersion string
}

func signalNotify(ch chan struct{}) {
	if ch == nil {
		return
	}
	select {
	case ch <- struct{}{}:
	default:
	}
}

func (s *Server) notifyLogCollector() {
	if s == nil {
		return
	}
	signalNotify(s.logNotify)
	signalNotify(s.trafficNotify)
}

func (s *Server) loadCollectorTargets(ctx context.Context) map[collectorTargetKey]coreclient.Endpoint {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	rows, err := s.reader().QueryContext(ctx, `SELECT id,input FROM backends`)
	if err != nil {
		return nil
	}
	defer func() { _ = rows.Close() }()

	targets := map[collectorTargetKey]coreclient.Endpoint{}
	for rows.Next() {
		var id, raw string
		var input storedBackend
		if rows.Scan(&id, &raw) != nil || json.Unmarshal([]byte(raw), &input) != nil {
			continue
		}
		if ep, decErr := s.decodeConnection(id, input); decErr == nil {
			targets[collectorTargetKey{id: ep.Id, sourceVersion: ep.SourceVersion}] = ep
		}
	}
	if rows.Err() != nil {
		return nil
	}
	return targets
}

func (s *Server) runLogCollector(ctx context.Context) {
	if !s.cfg.BackgroundLogs {
		return
	}
	s.runTopicCollector(ctx, s.logNotify, nil, s.collectBackendLogs)
}

func (s *Server) runTrafficCollector(ctx context.Context) {
	if !s.cfg.MetricsRollupEnabled || s.rollup == nil {
		return
	}
	s.runTopicCollector(ctx, s.trafficNotify, func(ep coreclient.Endpoint) bool {
		return ep.Kind != "dae"
	}, s.collectBackendTraffic)
}

func (s *Server) runTopicCollector(
	ctx context.Context,
	notify chan struct{},
	include func(coreclient.Endpoint) bool,
	worker func(context.Context, coreclient.Endpoint),
) {
	active := map[collectorTargetKey]context.CancelFunc{}
	var wg sync.WaitGroup

	reconcile := func() {
		desired := s.loadCollectorTargets(ctx)
		if desired == nil {
			return
		}
		for key, cancel := range active {
			if _, keep := desired[key]; !keep {
				cancel()
				delete(active, key)
			}
		}
		for key, ep := range desired {
			if include != nil && !include(ep) {
				continue
			}
			if _, exists := active[key]; exists {
				continue
			}
			workerCtx, cancel := context.WithCancel(ctx)
			active[key] = cancel
			wg.Go(func() { worker(workerCtx, ep) })
		}
	}

	reconcile()
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			for _, cancel := range active {
				cancel()
			}
			wg.Wait()
			return
		case <-notify:
			reconcile()
		case <-ticker.C:
			reconcile()
		}
	}
}

func (s *Server) collectBackendLogs(ctx context.Context, ep coreclient.Endpoint) {
	s.collectPinnedFeed(ctx, ep, func(ctx context.Context) bool {
		if ep.Kind != "dae" {
			return true
		}
		capCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		caps, _, err := dae.Capabilities(capCtx, ep)
		cancel()
		return err == nil && caps.Allows("logs", "")
	}, func(revision uint64) (*stream.Feed, func()) {
		return s.streams.PinLogs(streamEndpoint(ep), revision)
	})
}

func (s *Server) collectBackendTraffic(ctx context.Context, ep coreclient.Endpoint) {
	s.collectPinnedFeed(ctx, ep, nil, func(revision uint64) (*stream.Feed, func()) {
		return s.streams.PinTraffic(streamEndpoint(ep), revision)
	})
}

func (s *Server) collectPinnedFeed(
	ctx context.Context,
	ep coreclient.Endpoint,
	preflight func(context.Context) bool,
	pin func(revision uint64) (*stream.Feed, func()),
) {
	const (
		minBackoff = 3 * time.Second
		maxBackoff = 30 * time.Second
	)
	backoff := minBackoff

	for ctx.Err() == nil {
		if preflight != nil && !preflight(ctx) {
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < maxBackoff {
				backoff = min(backoff*2, maxBackoff)
			}
			continue
		}

		revision := s.streams.Revision.Load()
		feed, unpin := pin(revision)
		if feed == nil {
			current, err := s.streamEndpoint(ep.Id, &ep.SourceVersion)
			if err != nil || current.SourceVersion != ep.SourceVersion {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(50 * time.Millisecond):
			}
			continue
		}

		connectedAt := time.Time{}
		select {
		case <-ctx.Done():
			unpin()
			return
		case <-feed.Ready:
			connectedAt = time.Now()
			select {
			case <-ctx.Done():
				unpin()
				return
			case <-feed.Ctx.Done():
			}
		case <-feed.Ctx.Done():
		}
		unpin()

		if ctx.Err() != nil {
			return
		}
		if !connectedAt.IsZero() && time.Since(connectedAt) >= 5*time.Second {
			backoff = minBackoff
		} else if backoff < maxBackoff {
			backoff = min(backoff*2, maxBackoff)
		}

		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
	}
}
