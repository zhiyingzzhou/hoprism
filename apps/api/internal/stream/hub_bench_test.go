package stream

import (
	"net/http"
	"testing"
	"time"
)

func BenchmarkLogRingAppendAndMarshal(b *testing.B) {
	ring := NewLogRing()
	raw := []byte(`{"type":"info","payload":"[TCP] 192.168.1.10:54321 --> api.github.com:443 match DomainSuffix(github.com) using Proxy"}`)
	now := time.Unix(1700000000, 0).UTC()

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rec := ring.Append(raw, now, "mihomo")
		for s := 0; s < 5; s++ {
			out := MarshalEnrichedLogFrame(rec)
			if len(out) == 0 {
				b.Fatal("empty")
			}
		}
	}
}

func BenchmarkHubFanoutLog(b *testing.B) {
	hub := NewHub(&http.Client{}, DaeClient{})
	ep := Endpoint{ID: "primary", Kind: "mihomo", URL: "http://127.0.0.1:1", SourceVersion: "v1"}
	id := FeedKey{Backend: ep.ID, Topic: "logs", SourceVersion: ep.SourceVersion}

	// Pre-populate feed and 10 log subscribers without dialing upstream.
	hub.mu.Lock()
	feed := &Feed{
		Ctx:     b.Context(),
		stop:    func() {},
		Ready:   make(chan struct{}),
		subs:    map[chan []byte]bool{},
		logSubs: map[chan LogRecord]bool{},
	}
	hub.feeds[id] = feed
	subs := make([]chan LogRecord, 10)
	for i := range subs {
		ch := make(chan LogRecord, 256)
		subs[i] = ch
		feed.logSubs[ch] = true
	}
	hub.mu.Unlock()

	raw := []byte(`{"type":"info","payload":"[TCP] 192.168.1.10:54321 --> example.com:443"}`)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		hub.FanoutLog(id, ep.Kind, feed, raw, true)
		for _, ch := range subs {
			select {
			case rec := <-ch:
				_ = MarshalEnrichedLogFrame(rec)
			default:
			}
		}
	}
}
