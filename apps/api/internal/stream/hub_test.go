package stream

import (
	"bytes"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"
)

func TestHubAlternatingSummaryAndDetailSubscriptionsDropStaleFrames(t *testing.T) {
	hub := NewHub(&http.Client{}, DaeClient{})
	ep := Endpoint{ID: "primary", Kind: "mihomo", URL: "http://127.0.0.1:1", SourceVersion: "v1"}
	id := FeedKey{Backend: ep.ID, Topic: "connections", SourceVersion: ep.SourceVersion}

	// Pre-register feed without dialing a live upstream server.
	hub.mu.Lock()
	feed, _ := hub.ensureFeedLocked(id, "connections")
	hub.mu.Unlock()

	detailSub, _, leaveDetail := hub.Subscribe(ep, "connections", hub.Revision.Load())
	summarySub, _, leaveSummary := hub.SubscribeSummary(ep, "connections", hub.Revision.Load())

	frame3 := []byte(`{"uploadTotal":10,"downloadTotal":20,"connections":[{"id":"1"},{"id":"2"},{"id":"3"}]}`)
	hub.FanoutConnections(ep, feed, frame3)

	if got := <-detailSub; !bytes.Contains(got, []byte(`"id":"3"`)) {
		t.Fatalf("unexpected initial detail frame: %s", got)
	}
	if got := <-summarySub; string(got) != `{"uploadTotal":10,"downloadTotal":20,"connectionCount":3}` {
		t.Fatalf("unexpected initial summary frame: %s", got)
	}

	// Unsubscribe detail while summary stays connected. Detail cache must be cleared.
	leaveDetail()
	feed.mu.Lock()
	if feed.last != nil {
		feed.mu.Unlock()
		t.Fatal("expected feed.last to be released after last detail subscriber leaves")
	}
	feed.mu.Unlock()

	// Upstream advances to 7 connections while only summary is subscribed.
	frame7 := []byte(`{"uploadTotal":70,"downloadTotal":80,"connections":[{"id":"1"},{"id":"2"},{"id":"3"},{"id":"4"},{"id":"5"},{"id":"6"},{"id":"7"}]}`)
	hub.FanoutConnections(ep, feed, frame7)
	if got := <-summarySub; string(got) != `{"uploadTotal":70,"downloadTotal":80,"connectionCount":7}` {
		t.Fatalf("unexpected summary frame at 7: %s", got)
	}

	// Subscribe seeds the buffered channel synchronously before returning.
	detailSub2, _, leaveDetail2 := hub.Subscribe(ep, "connections", hub.Revision.Load())
	select {
	case stale := <-detailSub2:
		t.Fatalf("expected no stale frame on detail resubscribe, got %s", stale)
	default:
	}

	// Now unsubscribe summary while detail is connected, advance to 19 connections.
	leaveSummary()
	conns19 := make([]map[string]string, 19)
	for i := range conns19 {
		conns19[i] = map[string]string{"id": "c"}
	}
	frame19, _ := json.Marshal(map[string]any{
		"uploadTotal":   190,
		"downloadTotal": 290,
		"connections":   conns19,
	})
	hub.FanoutConnections(ep, feed, frame19)
	if got := <-detailSub2; !bytes.Contains(got, []byte(`"uploadTotal":190`)) {
		t.Fatalf("expected 19-connection detail frame, got %s", got)
	}

	// Re-subscribing summary derives directly from the current frame 19 (never stale 7),
	// and when empty list arrives it emits connectionCount=0.
	summarySub2, _, leaveSummary2 := hub.SubscribeSummary(ep, "connections", hub.Revision.Load())
	if got := <-summarySub2; string(got) != `{"uploadTotal":190,"downloadTotal":290,"connectionCount":19}` {
		t.Fatalf("expected derived summary for 19 connections, got %s", got)
	}

	hub.FanoutConnections(ep, feed, []byte(`{"uploadTotal":200,"downloadTotal":300,"connections":[]}`))
	if got := <-summarySub2; string(got) != `{"uploadTotal":200,"downloadTotal":300,"connectionCount":0}` {
		t.Fatalf("expected empty connections summary, got %s", got)
	}
	<-detailSub2

	leaveDetail2()
	leaveSummary2()
}

func TestHubOnTrafficFrameIncludesIdentity(t *testing.T) {
	hub := NewHub(&http.Client{}, DaeClient{})
	var gotBackend, gotEpoch, gotSource string
	hub.OnTrafficFrame = func(backend, epoch, source string, raw []byte) {
		gotBackend, gotEpoch, gotSource = backend, epoch, source
	}
	hub.OnTrafficFrame("primary", "ep-1", "sv-1", []byte(`{"up":1,"down":2}`))
	if gotBackend != "primary" || gotEpoch != "ep-1" || gotSource != "sv-1" {
		t.Fatalf("unexpected callback args: %q %q %q", gotBackend, gotEpoch, gotSource)
	}
}

func TestHubConcurrentSubscribeSummaryRaceAndDerivation(t *testing.T) {
	hub := NewHub(&http.Client{}, DaeClient{})
	ep := Endpoint{ID: "primary", Kind: "mihomo", URL: "http://127.0.0.1:1", SourceVersion: "v1"}
	id := FeedKey{Backend: ep.ID, Topic: "connections", SourceVersion: ep.SourceVersion}

	hub.mu.Lock()
	feed, _ := hub.ensureFeedLocked(id, "connections")
	hub.mu.Unlock()

	_, _, leaveDetail := hub.Subscribe(ep, "connections", hub.Revision.Load())
	defer leaveDetail()

	// Build a large connections frame so summary derivation exercises concurrent fanout & SubscribeSummary under -race.
	conns := make([]map[string]string, 2500)
	for i := range conns {
		conns[i] = map[string]string{"id": "conn"}
	}
	largeFrame, _ := json.Marshal(map[string]any{
		"uploadTotal":   1234,
		"downloadTotal": 5678,
		"connections":   conns,
	})
	hub.FanoutConnections(ep, feed, largeFrame)

	const readers = 8
	var wg sync.WaitGroup
	wg.Add(readers + 1)
	for range readers {
		go func() {
			defer wg.Done()
			sub, _, leave := hub.SubscribeSummary(ep, "connections", hub.Revision.Load())
			defer leave()
			select {
			case msg := <-sub:
				if !bytes.Contains(msg, []byte(`"connectionCount":2500`)) && !bytes.Contains(msg, []byte(`"uploadTotal":9999`)) {
					t.Errorf("unexpected summary frame: %s", msg)
				}
			case <-time.After(2 * time.Second):
				t.Errorf("timed out waiting for derived summary frame")
			}
		}()
	}
	go func() {
		defer wg.Done()
		_, _, leaveOther := hub.Subscribe(ep, "traffic", hub.Revision.Load())
		leaveOther()
		_ = hub.StreamCounts
	}()
	wg.Wait()

	hub.FanoutConnections(ep, feed, []byte(`{"uploadTotal":9999,"downloadTotal":1111,"connections":[]}`))
}
