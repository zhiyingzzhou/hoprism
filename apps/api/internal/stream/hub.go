package stream

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/tmaxmax/go-sse"
	"golang.org/x/sync/singleflight"
)

const SourceChangedClose websocket.StatusCode = 4009

type Endpoint struct {
	ID            string
	Kind          string
	URL           string
	Secret        string
	Username      string
	SourceVersion string
	MetricsEpoch  string
}

type Feed struct {
	mu             sync.Mutex
	Ctx            context.Context
	stop           context.CancelFunc
	Ready          chan struct{}
	readyOnce      sync.Once
	subs           map[chan []byte]bool
	deltaSubs      map[chan []byte]bool
	deltaReset     map[chan []byte]bool
	summarySubs    map[chan []byte]bool
	logSubs        map[chan LogRecord]bool
	ring           *LogRing
	tracker        *connTracker
	pins           int
	frameSeq       uint64
	last           []byte
	lastSeq        uint64
	lastSummary    []byte
	lastSummarySeq uint64
	summaryFlight  singleflight.Group
}

func (f *Feed) markReady() {
	f.readyOnce.Do(func() {
		close(f.Ready)
	})
}

type FeedKey struct {
	Backend       string
	Topic         string
	SourceVersion string
}

type DaeClient struct {
	Credential func(ctx context.Context, ep Endpoint) (string, error)
	Drop       func(id string)
	StreamHTTP *http.Client
}

// Hub fans out upstream controller streams to browser subscribers.
// Lock order: mu -> feed.mu -> ring.mu.
type Hub struct {
	mu       sync.RWMutex
	closed   bool
	pumpWG   sync.WaitGroup
	Revision atomic.Uint64
	feeds    map[FeedKey]*Feed
	logRings map[FeedKey]*LogRing

	CoreHTTP               *http.Client
	Dae                    DaeClient
	FramesTotal            atomic.Uint64
	DroppedTotal           atomic.Uint64
	UpstreamActive         atomic.Int64
	Subscribers            atomic.Int64
	OnTrafficFrame         func(backend, metricsEpoch, sourceVersion string, raw []byte)
	EnrichConnections      func(ep Endpoint, raw []byte) []byte
	EnrichSingleConnection func(ep Endpoint, item []byte) (enriched []byte, pending bool)
	GeoGeneration          func() uint64
}

func (h *Hub) StreamCounts() (frames uint64, dropped uint64, upstream int64, subscribers int64) {
	return h.FramesTotal.Load(), h.DroppedTotal.Load(), h.UpstreamActive.Load(), h.Subscribers.Load()
}

func NewHub(coreHTTP *http.Client, dae DaeClient) *Hub {
	return &Hub{
		feeds:    map[FeedKey]*Feed{},
		logRings: map[FeedKey]*LogRing{},
		CoreHTTP: coreHTTP,
		Dae:      dae,
	}
}

func (h *Hub) IsClosed() bool {
	if h == nil {
		return true
	}
	h.mu.RLock()
	closed := h.closed
	h.mu.RUnlock()
	return closed
}

func (h *Hub) Close() {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.closed = true
	h.mu.Unlock()
	h.Invalidate("", "")
	h.pumpWG.Wait()
}

func (h *Hub) Remove(backend string) {
	h.Invalidate(backend, "")
}

func (h *Hub) Invalidate(backend, current string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.Revision.Add(1)
	for id, feed := range h.feeds {
		if (backend == "" || id.Backend == backend) && (current == "" || id.SourceVersion != current) {
			delete(h.feeds, id)
			feed.stop()
			feed.mu.Lock()
			for sub := range feed.subs {
				h.Subscribers.Add(-1)
				close(sub)
				for range sub {
				}
			}
			clear(feed.subs)
			for sub := range feed.deltaSubs {
				h.Subscribers.Add(-1)
				close(sub)
				for range sub {
				}
			}
			clear(feed.deltaSubs)
			clear(feed.deltaReset)
			if feed.tracker != nil {
				feed.tracker.reset()
			}
			for sub := range feed.summarySubs {
				h.Subscribers.Add(-1)
				close(sub)
				for range sub {
				}
			}
			clear(feed.summarySubs)
			for sub := range feed.logSubs {
				h.Subscribers.Add(-1)
				close(sub)
				for range sub {
				}
			}
			clear(feed.logSubs)
			feed.last = nil
			feed.lastSeq = 0
			feed.lastSummary = nil
			feed.lastSummarySeq = 0
			feed.mu.Unlock()
		}
	}
	for id := range h.logRings {
		if (backend == "" || id.Backend == backend) && (current == "" || id.SourceVersion != current) {
			delete(h.logRings, id)
		}
	}
}

func (h *Hub) ensureFeedLocked(id FeedKey, topic string) (*Feed, bool) {
	existing := h.feeds[id]
	if existing != nil {
		return existing, false
	}
	var ring *LogRing
	if topic == "logs" {
		ring = h.ensureLogRingLocked(id)
	}
	ctx, cancel := context.WithCancel(context.Background())
	existing = &Feed{
		Ctx:         ctx,
		stop:        cancel,
		Ready:       make(chan struct{}),
		subs:        map[chan []byte]bool{},
		deltaSubs:   map[chan []byte]bool{},
		deltaReset:  map[chan []byte]bool{},
		summarySubs: map[chan []byte]bool{},
		logSubs:     map[chan LogRecord]bool{},
		ring:        ring,
	}
	h.feeds[id] = existing
	return existing, true
}

func (h *Hub) startFeedLocked(id FeedKey, ep Endpoint, topic string, feed *Feed) {
	h.UpstreamActive.Add(1)
	h.pumpWG.Add(1)
	go h.pump(id, ep, topic, feed)
}

func (h *Hub) ensureLogRingLocked(id FeedKey) *LogRing {
	ring := h.logRings[id]
	if ring == nil {
		ring = NewLogRing()
		h.logRings[id] = ring
	}
	return ring
}

func (h *Hub) ensureLogRing(id FeedKey) *LogRing {
	h.mu.RLock()
	ring := h.logRings[id]
	h.mu.RUnlock()
	if ring != nil {
		return ring
	}
	h.mu.Lock()
	ring = h.ensureLogRingLocked(id)
	h.mu.Unlock()
	return ring
}

func (h *Hub) releaseFeedIfUnusedLocked(id FeedKey, feed *Feed) {
	if len(feed.subs) == 0 && len(feed.deltaSubs) == 0 && len(feed.summarySubs) == 0 && len(feed.logSubs) == 0 && feed.pins == 0 && h.feeds[id] == feed {
		feed.stop()
		delete(h.feeds, id)
	}
}

func (h *Hub) Subscribe(ep Endpoint, topic string, revision uint64) (chan []byte, *Feed, func()) {
	h.mu.Lock()
	if h.closed || h.Revision.Load() != revision {
		h.mu.Unlock()
		return nil, nil, nil
	}
	id := FeedKey{Backend: ep.ID, Topic: topic, SourceVersion: ep.SourceVersion}
	size := 1
	if topic == "logs" || topic == "events" {
		size = 64
	}
	sub := make(chan []byte, size)
	existing, created := h.ensureFeedLocked(id, topic)
	existing.mu.Lock()
	existing.subs[sub] = true
	h.Subscribers.Add(1)
	if existing.last != nil && existing.lastSeq == existing.frameSeq {
		sub <- existing.last
	}
	existing.mu.Unlock()
	if created {
		h.startFeedLocked(id, ep, topic, existing)
	}
	h.mu.Unlock()
	return sub, existing, func() {
		h.mu.Lock()
		existing.mu.Lock()
		if existing.subs[sub] {
			delete(existing.subs, sub)
			h.Subscribers.Add(-1)
		}
		if len(existing.subs) == 0 {
			existing.last = nil
			existing.lastSeq = 0
		}
		h.releaseFeedIfUnusedLocked(id, existing)
		existing.mu.Unlock()
		h.mu.Unlock()
	}
}

// SubscribeDelta subscribes to incremental connections delta frames, seeding the client
// with an initial reset snapshot so it starts synchronized with the server tracker.
func (h *Hub) SubscribeDelta(ep Endpoint, topic string, revision uint64) (chan []byte, *Feed, func()) {
	h.mu.Lock()
	if h.closed || h.Revision.Load() != revision {
		h.mu.Unlock()
		return nil, nil, nil
	}
	id := FeedKey{Backend: ep.ID, Topic: topic, SourceVersion: ep.SourceVersion}
	sub := make(chan []byte, 16)
	existing, created := h.ensureFeedLocked(id, topic)
	existing.mu.Lock()
	existing.deltaSubs[sub] = true
	h.Subscribers.Add(1)
	if existing.tracker != nil && existing.tracker.hasState {
		if seed := existing.tracker.buildSeedFrame(existing.frameSeq); seed != nil {
			sub <- seed
		}
	}
	existing.mu.Unlock()
	if created {
		h.startFeedLocked(id, ep, topic, existing)
	}
	h.mu.Unlock()
	return sub, existing, func() {
		h.mu.Lock()
		existing.mu.Lock()
		if existing.deltaSubs[sub] {
			delete(existing.deltaSubs, sub)
			delete(existing.deltaReset, sub)
			h.Subscribers.Add(-1)
		}
		if len(existing.deltaSubs) == 0 && existing.tracker != nil {
			existing.tracker.reset()
		}
		h.releaseFeedIfUnusedLocked(id, existing)
		existing.mu.Unlock()
		h.mu.Unlock()
	}
}

// SubscribeSummary subscribes to lightweight aggregate frames (currently supported on connections).
func (h *Hub) SubscribeSummary(ep Endpoint, topic string, revision uint64) (chan []byte, *Feed, func()) {
	h.mu.Lock()
	if h.closed || h.Revision.Load() != revision {
		h.mu.Unlock()
		return nil, nil, nil
	}
	id := FeedKey{Backend: ep.ID, Topic: topic, SourceVersion: ep.SourceVersion}
	sub := make(chan []byte, 1)
	existing, created := h.ensureFeedLocked(id, topic)
	var (
		seedRaw []byte
		seedSeq uint64
	)
	existing.mu.Lock()
	existing.summarySubs[sub] = true
	h.Subscribers.Add(1)
	if existing.lastSummary != nil && existing.lastSummarySeq == existing.frameSeq {
		sub <- existing.lastSummary
	} else if existing.last != nil && existing.lastSeq == existing.frameSeq {
		seedRaw = existing.last
		seedSeq = existing.frameSeq
	}
	existing.mu.Unlock()
	if created {
		h.startFeedLocked(id, ep, topic, existing)
	}
	h.mu.Unlock()

	if seedRaw != nil {
		res, _, _ := existing.summaryFlight.Do(strconv.FormatUint(seedSeq, 10), func() (any, error) {
			return summarizeConnectionsFrame(seedRaw), nil
		})
		if summary, _ := res.([]byte); summary != nil {
			existing.mu.Lock()
			if existing.Ctx.Err() == nil && existing.frameSeq == seedSeq && len(existing.summarySubs) > 0 {
				existing.lastSummary = summary
				existing.lastSummarySeq = seedSeq
				if existing.summarySubs[sub] {
					sendLatest(sub, summary, &h.DroppedTotal)
				}
			}
			existing.mu.Unlock()
		}
	}
	return sub, existing, func() {
		h.mu.Lock()
		existing.mu.Lock()
		if existing.summarySubs[sub] {
			delete(existing.summarySubs, sub)
			h.Subscribers.Add(-1)
		}
		if len(existing.summarySubs) == 0 {
			existing.lastSummary = nil
			existing.lastSummarySeq = 0
		}
		h.releaseFeedIfUnusedLocked(id, existing)
		existing.mu.Unlock()
		h.mu.Unlock()
	}
}

// SubscribeLogs atomically snapshots buffered log history (after since, up to limit) and subscribes to live records.
func (h *Hub) SubscribeLogs(ep Endpoint, revision uint64, since uint64, limit int, ringID string) ([]LogRecord, chan LogRecord, *Feed, func()) {
	h.mu.Lock()
	if h.closed || h.Revision.Load() != revision {
		h.mu.Unlock()
		return nil, nil, nil, nil
	}
	if limit <= 0 || limit > MaxLogReplayLimit {
		limit = MaxLogReplayLimit
	}
	id := FeedKey{Backend: ep.ID, Topic: "logs", SourceVersion: ep.SourceVersion}
	ring := h.ensureLogRingLocked(id)
	existing, created := h.ensureFeedLocked(id, "logs")
	sub := make(chan LogRecord, 256)
	existing.mu.Lock()
	if ringID != "" && ringID != ring.id {
		since = 0
	}
	history := ring.Snapshot(since, limit)
	existing.logSubs[sub] = true
	h.Subscribers.Add(1)
	existing.mu.Unlock()
	if created {
		h.startFeedLocked(id, ep, "logs", existing)
	}
	h.mu.Unlock()
	return history, sub, existing, func() {
		h.mu.Lock()
		existing.mu.Lock()
		if existing.logSubs[sub] {
			delete(existing.logSubs, sub)
			h.Subscribers.Add(-1)
		}
		h.releaseFeedIfUnusedLocked(id, existing)
		existing.mu.Unlock()
		h.mu.Unlock()
	}
}

// PinTopic keeps the named upstream feed active without a browser subscriber for background collection.
func (h *Hub) PinTopic(ep Endpoint, topic string, revision uint64) (*Feed, func()) {
	h.mu.Lock()
	if h.closed || h.Revision.Load() != revision {
		h.mu.Unlock()
		return nil, nil
	}
	id := FeedKey{Backend: ep.ID, Topic: topic, SourceVersion: ep.SourceVersion}
	if topic == "logs" {
		h.ensureLogRingLocked(id)
	}
	existing, created := h.ensureFeedLocked(id, topic)
	existing.mu.Lock()
	existing.pins++
	existing.mu.Unlock()
	if created {
		h.startFeedLocked(id, ep, topic, existing)
	}
	h.mu.Unlock()
	return existing, sync.OnceFunc(func() {
		h.mu.Lock()
		existing.mu.Lock()
		existing.pins--
		h.releaseFeedIfUnusedLocked(id, existing)
		existing.mu.Unlock()
		h.mu.Unlock()
	})
}

// PinLogs keeps the upstream logs feed active without a browser subscriber for background buffering.
func (h *Hub) PinLogs(ep Endpoint, revision uint64) (*Feed, func()) {
	return h.PinTopic(ep, "logs", revision)
}

// PinTraffic keeps the upstream traffic feed active without a browser subscriber for background rollup collection.
func (h *Hub) PinTraffic(ep Endpoint, revision uint64) (*Feed, func()) {
	return h.PinTopic(ep, "traffic", revision)
}

// ClearLogs clears buffered log entries for the given backend source version.
func (h *Hub) ClearLogs(backend, sourceVersion string) {
	id := FeedKey{Backend: backend, Topic: "logs", SourceVersion: sourceVersion}
	h.mu.RLock()
	ring := h.logRings[id]
	h.mu.RUnlock()
	if ring != nil {
		ring.Clear()
	}
}

func (h *Hub) HasFeedSubscribers(count int) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for _, feed := range h.feeds {
		feed.mu.Lock()
		n := len(feed.subs) + len(feed.deltaSubs) + len(feed.logSubs) + len(feed.summarySubs)
		feed.mu.Unlock()
		if n == count {
			return true
		}
	}
	return false
}

func (h *Hub) pump(id FeedKey, ep Endpoint, topic string, feed *Feed) {
	defer h.pumpWG.Done()
	defer func() {
		h.UpstreamActive.Add(-1)
		h.mu.Lock()
		feed.stop()
		feed.mu.Lock()
		for sub := range feed.subs {
			h.Subscribers.Add(-1)
			close(sub)
		}
		clear(feed.subs)
		for sub := range feed.deltaSubs {
			h.Subscribers.Add(-1)
			close(sub)
		}
		clear(feed.deltaSubs)
		clear(feed.deltaReset)
		for sub := range feed.summarySubs {
			h.Subscribers.Add(-1)
			close(sub)
		}
		clear(feed.summarySubs)
		for sub := range feed.logSubs {
			h.Subscribers.Add(-1)
			close(sub)
		}
		clear(feed.logSubs)
		feed.mu.Unlock()
		if h.feeds[id] == feed {
			delete(h.feeds, id)
		}
		h.mu.Unlock()
	}()
	if ep.Kind == "dae" {
		h.pumpDae(id, ep, topic, feed)
		return
	}
	headers := http.Header{}
	if ep.Secret != "" {
		headers.Set("Authorization", "Bearer "+ep.Secret)
	}
	address := "ws" + strings.TrimPrefix(ep.URL, "http") + "/" + topic
	if topic == "connections" {
		address += "?interval=1000"
	}
	if topic == "logs" {
		if ep.Kind == "honk" {
			address += "?level=trace"
		} else {
			address += "?level=debug"
		}
	}
	ctx, stop := context.WithTimeout(feed.Ctx, 10*time.Second)
	upstream, _, err := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: headers, HTTPClient: h.CoreHTTP})
	stop()
	if err != nil {
		return
	}
	defer func() { _ = upstream.CloseNow() }()
	feed.markReady()
	upstream.SetReadLimit(32 << 20)
	for {
		_, raw, err := upstream.Read(feed.Ctx)
		if err != nil {
			return
		}
		switch topic {
		case "logs":
			h.FanoutLog(id, ep.Kind, feed, raw, true)
		case "connections":
			h.FanoutConnections(ep, feed, raw)
		default:
			h.Fanout(feed, raw, true)
		}
		if topic == "traffic" && h.OnTrafficFrame != nil && feed.Ctx.Err() == nil {
			h.OnTrafficFrame(id.Backend, ep.MetricsEpoch, id.SourceVersion, raw)
		}
	}
}

func (h *Hub) pumpDae(id FeedKey, ep Endpoint, topic string, feed *Feed) {
	cursor := ""
	retry := time.Second
	for feed.Ctx.Err() == nil {
		token, authErr := h.Dae.Credential(feed.Ctx, ep)
		if authErr == nil {
			req, err := http.NewRequestWithContext(feed.Ctx, http.MethodGet, ep.URL+"/api/v1/"+topic, nil)
			if err != nil {
				return
			}
			req.Header.Set("Accept", "text/event-stream")
			if token != "" {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			if cursor != "" {
				req.Header.Set("Last-Event-ID", cursor)
			}
			res, err := h.Dae.StreamHTTP.Do(req)
			if err == nil {
				switch res.StatusCode {
				case http.StatusOK:
					if strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
						feed.markReady()
						for event, err := range sse.Read(res.Body, &sse.ReadConfig{MaxEventSize: 1 << 20}) {
							if err != nil {
								break
							}
							if event.LastEventID != "" && len(event.LastEventID) <= 512 && !hasControlChar(event.LastEventID) {
								cursor = event.LastEventID
							}
							if !json.Valid([]byte(event.Data)) {
								continue
							}
							retry = time.Second
							raw, _ := json.Marshal(struct {
								Event string          `json:"event"`
								ID    string          `json:"id"`
								Data  json.RawMessage `json:"data"`
							}{Event: event.Type, ID: event.LastEventID, Data: json.RawMessage(event.Data)})
							if topic == "logs" {
								h.FanoutLogPreparsed(id, feed, raw, ParseLogFrameMeta(raw, ep.Kind), true)
							} else {
								h.Fanout(feed, raw, false)
							}
						}
					}
				case http.StatusUnauthorized:
					if ep.Username != "" && h.Dae.Drop != nil {
						h.Dae.Drop(ep.ID)
					}
				case http.StatusConflict:
					cursor = ""
				}
				res.Body.Close()
			}
		}
		if feed.Ctx.Err() != nil {
			return
		}
		disconnected := []byte(`{"event":"hoprism.disconnected","data":{},"id":""}`)
		if topic == "logs" {
			h.FanoutLog(id, ep.Kind, feed, disconnected, false)
		} else {
			h.Fanout(feed, disconnected, false)
		}
		select {
		case <-feed.Ctx.Done():
			return
		case <-time.After(retry):
			retry = min(retry*2, 30*time.Second)
		}
	}
}

func hasControlChar(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 {
			return true
		}
	}
	return false
}

func (h *Hub) FanoutLog(id FeedKey, kind string, feed *Feed, raw []byte, store bool) {
	var meta ParsedLogMeta
	if store {
		meta = ParseLogFrameMeta(raw, kind)
	}
	h.FanoutLogPreparsed(id, feed, raw, meta, store)
}

func (h *Hub) FanoutLogPreparsed(id FeedKey, feed *Feed, raw []byte, meta ParsedLogMeta, store bool) {
	if feed.Ctx.Err() != nil {
		return
	}
	var ring *LogRing
	var ts string
	var rawCopy []byte
	if store {
		ring = feed.ring
		if ring == nil {
			ring = h.ensureLogRing(id)
		}
		ts = time.Now().UTC().Format(logTimestampFormat)
		rawCopy = append([]byte(nil), raw...)
	}

	feed.mu.Lock()
	defer feed.mu.Unlock()
	if feed.Ctx.Err() != nil {
		return
	}
	h.FramesTotal.Add(1)
	var rec LogRecord
	if store {
		rec = ring.AppendPreparsed(meta, rawCopy, ts)
	} else {
		rec = LogRecord{Raw: raw, Encoded: raw}
	}
	for sub := range feed.subs {
		sendLatest(sub, raw, &h.DroppedTotal)
	}
	for sub := range feed.logSubs {
		sendLatest(sub, rec, &h.DroppedTotal)
	}
}

func sendLatest[T any](sub chan T, value T, dropped *atomic.Uint64) {
	select {
	case sub <- value:
	default:
		dropped.Add(1)
		select {
		case <-sub:
		default:
		}
		select {
		case sub <- value:
		default:
		}
	}
}

func (h *Hub) FanoutConnections(ep Endpoint, feed *Feed, raw []byte) {
	feed.mu.Lock()
	feed.frameSeq++
	seq := feed.frameSeq
	needFull := len(feed.subs) > 0
	needDelta := len(feed.deltaSubs) > 0
	needSummary := len(feed.summarySubs) > 0
	var tracker *connTracker
	if needDelta {
		if feed.tracker == nil {
			feed.tracker = newConnTracker()
		}
		tracker = feed.tracker
	}
	feed.mu.Unlock()

	var summary []byte
	if needSummary {
		summary = summarizeConnectionsFrame(raw)
	}
	full := raw
	if needFull && h.EnrichConnections != nil {
		full = h.EnrichConnections(ep, raw)
	}

	feed.mu.Lock()
	defer feed.mu.Unlock()
	if feed.Ctx.Err() != nil {
		return
	}
	h.FramesTotal.Add(1)
	if seq < feed.frameSeq {
		return
	}
	if needFull && len(feed.subs) > 0 {
		feed.last = full
		feed.lastSeq = seq
		for sub := range feed.subs {
			sendLatest(sub, full, &h.DroppedTotal)
		}
	} else {
		feed.last = nil
		feed.lastSeq = 0
	}
	if needDelta && len(feed.deltaSubs) > 0 && tracker != nil {
		var geoGen uint64
		if h.GeoGeneration != nil {
			geoGen = h.GeoGeneration()
		}
		var enrichFn func([]byte) ([]byte, bool)
		if h.EnrichSingleConnection != nil {
			enrichFn = func(item []byte) ([]byte, bool) {
				return h.EnrichSingleConnection(ep, item)
			}
		}
		deltaFrame, fallbackFull, needSeed, ok := tracker.process(seq, geoGen, raw, enrichFn)
		if !ok || needSeed {
			tracker.reset()
			out := fallbackFull
			if out == nil {
				out = raw
			}
			if h.EnrichConnections != nil && fallbackFull != nil {
				out = h.EnrichConnections(ep, fallbackFull)
			}
			for sub := range feed.deltaSubs {
				delete(feed.deltaReset, sub)
				sendLatest(sub, out, &h.DroppedTotal)
			}
		} else {
			var seedFrame []byte
			for sub := range feed.deltaSubs {
				if feed.deltaReset[sub] {
					if seedFrame == nil {
						seedFrame = tracker.buildSeedFrame(seq)
					}
					select {
					case sub <- seedFrame:
						delete(feed.deltaReset, sub)
					default:
						h.DroppedTotal.Add(1)
					}
					continue
				}
				select {
				case sub <- deltaFrame:
				default:
					h.DroppedTotal.Add(1)
					// Mark subscriber for a full seed frame on the next tick so it never drifts.
					feed.deltaReset[sub] = true
				}
			}
		}
	}
	if needSummary && summary != nil && len(feed.summarySubs) > 0 {
		feed.lastSummary = summary
		feed.lastSummarySeq = seq
		for sub := range feed.summarySubs {
			sendLatest(sub, summary, &h.DroppedTotal)
		}
	} else {
		feed.lastSummary = nil
		feed.lastSummarySeq = 0
	}
}

func (h *Hub) Fanout(feed *Feed, raw []byte, keep bool) {
	feed.mu.Lock()
	defer feed.mu.Unlock()
	if feed.Ctx.Err() != nil {
		return
	}
	feed.frameSeq++
	h.FramesTotal.Add(1)
	if keep {
		feed.last = raw
		feed.lastSeq = feed.frameSeq
	}
	for sub := range feed.subs {
		sendLatest(sub, raw, &h.DroppedTotal)
	}
}
