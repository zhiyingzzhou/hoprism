package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestLogStreamWaitsForUpstreamUpgrade(test *testing.T) {
	var allow atomic.Bool
	upgrading, release := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.RequestURI() != "/logs?level=debug" || request.Header.Get("Authorization") != "Bearer fixture-controller-only" {
			test.Error("logs handshake did not use the legacy log level and controller authorization")
			http.Error(writer, "unexpected subscription", http.StatusBadRequest)
			return
		}
		if !allow.Load() {
			http.Error(writer, "controller unavailable", http.StatusServiceUnavailable)
			return
		}
		close(upgrading)
		select {
		case <-release:
		case <-request.Context().Done():
			return
		}
		peer, err := websocket.Accept(writer, request, nil)
		if err != nil {
			test.Error(err)
			return
		}
		defer func() { _ = peer.CloseNow() }()
		if err := peer.Write(request.Context(), websocket.MessageText, []byte(`{"type":"info","payload":"new event"}`)); err != nil {
			test.Error(err)
			return
		}
		<-peer.CloseRead(request.Context()).Done()
	}))
	test.Cleanup(upstream.Close)
	dashboard := isolatedApp(test, upstream.URL)
	panel := httptest.NewServer(dashboard.routes())
	test.Cleanup(panel.Close)
	address := "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/primary/stream/logs"
	ctx, cancel := context.WithTimeout(test.Context(), 6*time.Second)
	defer cancel()
	socket, response, err := websocket.Dial(ctx, address, nil)
	if socket != nil {
		_ = socket.CloseNow()
	}
	if err == nil || response == nil || response.StatusCode != http.StatusServiceUnavailable {
		test.Fatalf("unavailable log upstream reported connected: status %v, error %v", response, err)
	}

	allow.Store(true)
	type outcome struct {
		socket *websocket.Conn
		err    error
	}
	result := make(chan outcome, 1)
	go func() {
		socket, _, err := websocket.Dial(ctx, address, nil)
		result <- outcome{socket, err}
	}()
	awaitStreamTest(test, "upstream handshake to begin", upgrading)
	select {
	case premature := <-result:
		if premature.socket != nil {
			_ = premature.socket.CloseNow()
		}
		test.Fatal("log client completed before the upstream handshake")
	case <-time.After(150 * time.Millisecond):
	}
	close(release)
	connected := awaitStreamTest(test, "successful downstream log handshake", result)
	if connected.err != nil {
		test.Fatal(connected.err)
	}
	defer func() { _ = connected.socket.CloseNow() }()
	_, raw, err := connected.socket.Read(ctx)
	if err != nil || !bytes.Equal(raw, []byte(`{"type":"info","payload":"new event"}`)) {
		test.Fatalf("new log event %q, error %v", raw, err)
	}
}

func TestLogStreamReplayAndIncrementalResume(t *testing.T) {
	var upstreamVisits atomic.Int32
	var mu sync.Mutex
	var pushLog func(typeName, payload string)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		peer, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer func() { _ = peer.CloseNow() }()
		upstreamVisits.Add(1)

		mu.Lock()
		pushLog = func(typeName, payload string) {
			raw, _ := json.Marshal(map[string]string{"type": typeName, "payload": payload})
			_ = peer.Write(r.Context(), websocket.MessageText, raw)
		}
		mu.Unlock()

		<-peer.CloseRead(r.Context()).Done()
	}))
	t.Cleanup(upstream.Close)

	dashboard := isolatedApp(t, upstream.URL)
	collectorCtx, stopCollector := context.WithCancel(t.Context())
	var collectorWG sync.WaitGroup
	collectorWG.Go(func() { dashboard.runLogCollector(collectorCtx) })
	t.Cleanup(func() {
		stopCollector()
		collectorWG.Wait()
		dashboard.streams.Close()
	})

	// Wait until background collector establishes the upstream WebSocket with zero browser clients connected.
	deadline := time.Now().Add(4 * time.Second)
	for {
		mu.Lock()
		ready := pushLog != nil
		mu.Unlock()
		if ready {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("background collector did not attach to upstream")
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Emit logs while NO WebSocket client is connected.
	pushLog("info", "bg-1")
	pushLog("debug", "bg-debug-2")
	pushLog("warning", "bg-3")

	panel := httptest.NewServer(dashboard.routes())
	t.Cleanup(panel.Close)

	ep, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}

	// Poll until the ring buffer receives all 3 background frames.
	for time.Now().Before(deadline) {
		hist, _, _, leave := dashboard.streams.SubscribeLogs(streamEndpoint(ep), dashboard.streams.Revision.Load(), 0, 50, "")
		if leave != nil {
			leave()
		}
		if len(hist) >= 3 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	// 1) First replay client receives chunked replay envelope + live updates without opening a second upstream.
	wsURL := "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/primary/stream/logs?replay=1&sourceVersion=" + ep.SourceVersion
	ws1, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ws1.CloseNow() }()

	_, replayRaw, err := ws1.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var replayFrame struct {
		Replay  bool `json:"replay"`
		Entries []struct {
			Seq     uint64 `json:"seq"`
			Time    string `json:"time"`
			Type    string `json:"type"`
			Payload string `json:"payload"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(replayRaw, &replayFrame); err != nil {
		t.Fatalf("invalid replay frame: %v (%s)", err, replayRaw)
	}
	if !replayFrame.Replay || len(replayFrame.Entries) != 3 {
		t.Fatalf("expected 3 replayed entries, got %+v", replayFrame)
	}
	if replayFrame.Entries[0].Payload != "bg-1" || replayFrame.Entries[1].Payload != "bg-debug-2" || replayFrame.Entries[2].Payload != "bg-3" {
		t.Fatalf("unexpected replay order/payloads: %+v", replayFrame.Entries)
	}
	for _, entry := range replayFrame.Entries {
		if entry.Seq == 0 || entry.Time == "" {
			t.Fatalf("missing server seq/time in replayed entry: %+v", entry)
		}
	}

	pushLog("error", "live-4")
	_, liveRaw, err := ws1.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var liveEntry struct {
		Seq     uint64 `json:"seq"`
		Time    string `json:"time"`
		Type    string `json:"type"`
		Payload string `json:"payload"`
	}
	if err := json.Unmarshal(liveRaw, &liveEntry); err != nil {
		t.Fatalf("invalid live frame: %v", err)
	}
	if liveEntry.Payload != "live-4" || liveEntry.Seq != 4 || liveEntry.Time == "" {
		t.Fatalf("unexpected live entry: %+v", liveEntry)
	}
	_ = ws1.CloseNow()

	// 2) Second client resuming from since=2 only gets seq 3 and 4.
	ws2, _, err := websocket.Dial(ctx, wsURL+"&since=2", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ws2.CloseNow() }()
	_, resumeRaw, err := ws2.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(resumeRaw, &replayFrame); err != nil {
		t.Fatal(err)
	}
	if len(replayFrame.Entries) != 2 || replayFrame.Entries[0].Seq != 3 || replayFrame.Entries[1].Seq != 4 {
		t.Fatalf("unexpected incremental resume entries: %+v", replayFrame.Entries)
	}
	_ = ws2.CloseNow()

	if upstreamVisits.Load() != 1 {
		t.Fatalf("expected single shared upstream connection, got %d", upstreamVisits.Load())
	}

	// 3) DELETE /api/backends/primary/logs rejects stale sourceVersion with 409 and clears on current sourceVersion.
	reqBad, _ := http.NewRequestWithContext(ctx, http.MethodDelete, panel.URL+"/api/backends/primary/logs", nil)
	reqBad.Header.Set("X-Hoprism-Request", "1")
	reqBad.Header.Set("X-Hoprism-Source", "stale-version")
	respBad, err := http.DefaultClient.Do(reqBad)
	if err != nil {
		t.Fatal(err)
	}
	respBad.Body.Close()
	if respBad.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 for stale sourceVersion, got %d", respBad.StatusCode)
	}

	reqClear, _ := http.NewRequestWithContext(ctx, http.MethodDelete, panel.URL+"/api/backends/primary/logs", nil)
	reqClear.Header.Set("X-Hoprism-Request", "1")
	reqClear.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	respClear, err := http.DefaultClient.Do(reqClear)
	if err != nil {
		t.Fatal(err)
	}
	respClear.Body.Close()
	if respClear.StatusCode != http.StatusNoContent {
		t.Fatalf("expected 204 for ClearBackendLogs, got %d", respClear.StatusCode)
	}

	// Subsequent replay client sees zero old entries, only logs emitted after clear.
	pushLog("info", "after-clear-5")
	ws3, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ws3.CloseNow() }()
	_, afterClearRaw, err := ws3.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var afterReplay struct {
		Replay  bool `json:"replay"`
		Entries []struct {
			Seq     uint64 `json:"seq"`
			Payload string `json:"payload"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(afterClearRaw, &afterReplay); err == nil && afterReplay.Replay {
		if len(afterReplay.Entries) != 1 || afterReplay.Entries[0].Payload != "after-clear-5" || afterReplay.Entries[0].Seq != 5 {
			t.Fatalf("unexpected post-clear replay: %+v", afterReplay)
		}
	} else {
		var single struct {
			Seq     uint64 `json:"seq"`
			Payload string `json:"payload"`
		}
		if err := json.Unmarshal(afterClearRaw, &single); err != nil {
			t.Fatal(err)
		}
		if single.Payload != "after-clear-5" || single.Seq != 5 {
			t.Fatalf("unexpected post-clear single frame: %+v", single)
		}
	}
}

func TestLogStreamOverridesUpstreamSeqOnReplayAndResume(t *testing.T) {
	var pushRaw func(raw string)
	var mu sync.Mutex

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		peer, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer func() { _ = peer.CloseNow() }()
		mu.Lock()
		pushRaw = func(raw string) {
			_ = peer.Write(r.Context(), websocket.MessageText, []byte(raw))
		}
		mu.Unlock()
		<-peer.CloseRead(r.Context()).Done()
	}))
	t.Cleanup(upstream.Close)

	dashboard := isolatedApp(t, upstream.URL)
	collectorCtx, stopCollector := context.WithCancel(t.Context())
	var wg sync.WaitGroup
	wg.Go(func() { dashboard.runLogCollector(collectorCtx) })
	t.Cleanup(func() {
		stopCollector()
		wg.Wait()
		dashboard.streams.Close()
	})

	deadline := time.Now().Add(4 * time.Second)
	for {
		mu.Lock()
		ready := pushRaw != nil
		mu.Unlock()
		if ready {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("collector did not attach")
		}
		time.Sleep(10 * time.Millisecond)
	}

	pushRaw(`{"type":"info","seq":1000000,"payload":"UPSTREAM-SEQ-1000000"}`)
	pushRaw(`{"type":"info","seq":10,"payload":"UPSTREAM-SEQ-10"}`)
	pushRaw(`{"type":"info","payload":"UPSTREAM-SEQ-OMITTED"}`)

	ep, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	for time.Now().Before(deadline) {
		hist, _, _, leave := dashboard.streams.SubscribeLogs(streamEndpoint(ep), dashboard.streams.Revision.Load(), 0, 50, "")
		if leave != nil {
			leave()
		}
		if len(hist) >= 3 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	panel := httptest.NewServer(dashboard.routes())
	t.Cleanup(panel.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	wsURL := "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/primary/stream/logs?replay=1&sourceVersion=" + ep.SourceVersion
	ws1, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ws1.CloseNow() }()

	_, raw1, err := ws1.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var batch struct {
		Replay  bool `json:"replay"`
		Entries []struct {
			Seq     uint64 `json:"seq"`
			Payload string `json:"payload"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(raw1, &batch); err != nil {
		t.Fatal(err)
	}
	if !batch.Replay || len(batch.Entries) != 3 {
		t.Fatalf("expected 3 replayed entries, got %+v", batch)
	}
	if batch.Entries[0].Seq != 1 || batch.Entries[1].Seq != 2 || batch.Entries[2].Seq != 3 {
		t.Fatalf("expected server monotonic seq [1,2,3], got %+v", batch.Entries)
	}
	_ = ws1.CloseNow()

	pushRaw(`{"type":"info","payload":"AFTER-FIRST-CURSOR"}`)
	ws2, _, err := websocket.Dial(ctx, wsURL+"&since=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ws2.CloseNow() }()
	_, raw2, err := ws2.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw2, &batch); err != nil {
		t.Fatal(err)
	}
	if len(batch.Entries) < 2 || batch.Entries[0].Seq != 2 || batch.Entries[1].Seq != 3 {
		t.Fatalf("expected resumed entries starting at seq 2, got %+v", batch.Entries)
	}
}
