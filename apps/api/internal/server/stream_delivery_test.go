package server

import (
	"bytes"
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type streamTestPeer struct {
	socket *websocket.Conn
	path   string
	closed chan struct{}
}

type streamTestSource struct {
	ep     endpoint
	joins  chan streamTestPeer
	visits atomic.Int32
}

func newStreamTestSource(test *testing.T) *streamTestSource {
	test.Helper()
	source := &streamTestSource{joins: make(chan streamTestPeer, 4)}
	core := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		socket, err := websocket.Accept(writer, request, nil)
		if err != nil {
			return
		}
		defer func() { _ = socket.CloseNow() }()
		peer := streamTestPeer{socket: socket, path: request.URL.RequestURI(), closed: make(chan struct{})}
		defer close(peer.closed)
		source.visits.Add(1)
		ctx := socket.CloseRead(request.Context())
		select {
		case source.joins <- peer:
		case <-test.Context().Done():
			return
		}
		select {
		case <-ctx.Done():
		case <-test.Context().Done():
		}
	}))
	test.Cleanup(core.Close)
	source.ep = endpoint{Backend: Backend{Id: "lab", Kind: "mihomo"}, URL: core.URL}
	return source
}

func awaitStreamTest[Value any](test *testing.T, description string, messages <-chan Value) Value {
	test.Helper()
	select {
	case value := <-messages:
		return value
	case <-time.After(4 * time.Second):
		test.Fatal("timed out waiting for " + description)
		var empty Value
		return empty
	}
}

func (peer streamTestPeer) send(test *testing.T, frame []byte) {
	test.Helper()
	ctx, stop := context.WithTimeout(test.Context(), 4*time.Second)
	defer stop()
	if err := peer.socket.Write(ctx, websocket.MessageText, frame); err != nil {
		test.Fatal("write fixture snapshot:", err)
	}
}

func TestStreamLatestSnapshotAndBoundedEventQueue(test *testing.T) {
	for _, topic := range []string{"connections", "logs"} {
		test.Run(topic, func(test *testing.T) {
			broker := newHub()
			source := newStreamTestSource(test)
			stalled, _, stopStalled := broker.Subscribe(streamEndpoint(source.ep), topic, broker.Revision.Load())
			defer stopStalled()
			witness, _, stopWitness := broker.Subscribe(streamEndpoint(source.ep), topic, broker.Revision.Load())
			defer stopWitness()
			peer := awaitStreamTest(test, "upstream", source.joins)
			const count = 85
			for sequence := 1; sequence <= count; sequence++ {
				peer.send(test, []byte(strconv.Itoa(sequence)))
			}
			for {
				last := awaitStreamTest(test, "final upstream frame", witness)
				if len(last) == 0 {
					test.Fatal("upstream closed before final frame")
				}
				if string(last) == strconv.Itoa(count) {
					break
				}
			}
			next, _, stopNext := broker.Subscribe(streamEndpoint(source.ep), topic, broker.Revision.Load())
			defer stopNext()
			retained := 1
			if topic == "logs" {
				retained = 64
			}
			if len(stalled) != retained {
				test.Fatalf("stalled subscriber retained %d frames, want %d", len(stalled), retained)
			}
			for sequence := count - retained + 1; sequence <= count; sequence++ {
				if raw := <-stalled; string(raw) != strconv.Itoa(sequence) {
					test.Fatalf("received %q, want sequence %d", raw, sequence)
				}
			}
			if topic == "logs" {
				select {
				case <-next:
					test.Fatal("a new log subscriber received historical events")
				default:
				}
			} else if raw := awaitStreamTest(test, "current snapshot for late subscriber", next); string(raw) != strconv.Itoa(count) {
				test.Fatalf("latest snapshot: %s", raw)
			}
			stopStalled()
			stopWitness()
			peer.send(test, []byte("live"))
			if raw := awaitStreamTest(test, "remaining subscriber", next); string(raw) != "live" {
				test.Fatal("remaining subscriber lost its source")
			}
			stopNext()
			awaitStreamTest(test, "last subscriber to release upstream", peer.closed)
			if source.visits.Load() != 1 {
				test.Fatal("duplicate upstream subscriptions")
			}
		})
	}
}

func TestStreamRemovalDiscardsQueuedFrames(test *testing.T) {
	broker := newHub()
	source := newStreamTestSource(test)
	stalled, _, stopStalled := broker.Subscribe(streamEndpoint(source.ep), "logs", broker.Revision.Load())
	defer stopStalled()
	witness, _, stopWitness := broker.Subscribe(streamEndpoint(source.ep), "logs", broker.Revision.Load())
	defer stopWitness()
	peer := awaitStreamTest(test, "source to remove", source.joins)
	old := []byte(`{"generation":"old"}`)
	peer.send(test, old)
	if raw := awaitStreamTest(test, "old frame for active subscriber", witness); !bytes.Equal(raw, old) {
		test.Fatal("fixture did not deliver the expected frame")
	}
	stopWitness()
	if len(stalled) != 1 {
		test.Fatal("fixture did not enqueue the unread frame")
	}
	broker.Remove(source.ep.Id)
	awaitStreamTest(test, "upstream to stop after removal", peer.closed)
	select {
	case raw, open := <-stalled:
		if open {
			test.Fatalf("removed controller still delivers an unsent frame: %s", raw)
		}
	case <-time.After(4 * time.Second):
		test.Fatal("removed controller retained its subscription")
	}
}

func TestStreamRepeatedSubscriptionRelease(test *testing.T) {
	broker := newHub()
	source := newStreamTestSource(test)
	const cycles = 10
	for generation := 1; generation <= cycles; generation++ {
		first, _, leaveFirst := broker.Subscribe(streamEndpoint(source.ep), "connections", broker.Revision.Load())
		second, _, leaveSecond := broker.Subscribe(streamEndpoint(source.ep), "connections", broker.Revision.Load())
		peer := awaitStreamTest(test, "new upstream generation", source.joins)
		frame := []byte(strconv.Itoa(generation))
		peer.send(test, frame)
		for _, sub := range []chan []byte{first, second} {
			if received := awaitStreamTest(test, "current generation", sub); !bytes.Equal(received, frame) {
				test.Fatalf("previous generation delivered %q, want %q", received, frame)
			}
		}
		if generation%2 == 0 {
			broker.Remove(source.ep.Id)
		}
		leaveFirst()
		leaveSecond()
		awaitStreamTest(test, "release between generations", peer.closed)
	}
	if source.visits.Load() != cycles {
		test.Fatalf("%d connections for %d generations", source.visits.Load(), cycles)
	}
}

func TestStreamSlowWebSocketDoesNotBlockHealthyReaders(test *testing.T) {
	source := newStreamTestSource(test)
	dashboard := isolatedApp(test, source.ep.URL)
	handlers := dashboard.routes()
	slowClosed := make(chan time.Time, 1)
	api := httptest.NewUnstartedServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		handlers.ServeHTTP(writer, request)
		if request.Header.Get("X-Test-Reader") == "stalled" {
			slowClosed <- time.Now()
		}
	}))
	api.Config.ConnContext = func(ctx context.Context, connection net.Conn) context.Context {
		if err := connection.(*net.TCPConn).SetWriteBuffer(32 << 10); err != nil {
			test.Error(err)
		}
		return ctx
	}
	api.Start()
	test.Cleanup(api.Close)
	address := "ws" + strings.TrimPrefix(api.URL, "http") + "/api/backends/primary/stream/connections"
	open := func(stalled bool) *websocket.Conn {
		test.Helper()
		opts := &websocket.DialOptions{}
		if stalled {
			transport := &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				connection, err := (&net.Dialer{}).DialContext(ctx, network, address)
				if err == nil {
					if err := connection.(*net.TCPConn).SetReadBuffer(8 << 10); err != nil {
						_ = connection.Close()
						return nil, err
					}
				}
				return connection, err
			}}
			test.Cleanup(transport.CloseIdleConnections)
			opts.HTTPClient = &http.Client{Transport: transport}
			opts.HTTPHeader = http.Header{"X-Test-Reader": {"stalled"}}
		}
		client, _, err := websocket.Dial(test.Context(), address, opts)
		if err != nil {
			test.Fatal(err)
		}
		test.Cleanup(func() { _ = client.CloseNow() })
		client.SetReadLimit(32 << 20)
		return client
	}
	healthyA, healthyB := open(false), open(false)
	open(true)
	peer := awaitStreamTest(test, "shared connections stream", source.joins)
	if peer.path != "/connections?interval=1000" {
		test.Fatalf("upstream request: %s", peer.path)
	}
	for deadline := time.Now().Add(4 * time.Second); ; {
		if dashboard.streams.HasFeedSubscribers(3) {
			break
		}
		if time.Now().After(deadline) {
			test.Fatal("three readers did not attach to the shared upstream")
		}
		time.Sleep(time.Millisecond)
	}
	var rows bytes.Buffer
	for index := 0; index < 10_000; index++ {
		if index > 0 {
			rows.WriteByte(',')
		}
		fmt.Fprintf(&rows, `{"id":"flow-%05d","metadata":{"network":"tcp","host":"host-%05d.example.invalid","sourceIP":"192.0.2.1","destinationIP":"198.51.100.10","destinationPort":"443"},"chains":["LAB"],"rule":"Match","upload":11,"download":42}`, index, index)
	}
	frame := func(sequence int) []byte {
		raw := fmt.Appendf(make([]byte, 0, rows.Len()+70), `{"uploadTotal":%d,"downloadTotal":42,"connections":[`, sequence)
		raw = append(raw, rows.Bytes()...)
		return append(raw, ']', '}')
	}
	read := func(client *websocket.Conn, expected []byte) {
		test.Helper()
		ctx, stop := context.WithTimeout(test.Context(), 4*time.Second)
		defer stop()
		_, raw, err := client.Read(ctx)
		if err != nil || !bytes.Equal(raw, expected) {
			test.Fatalf("healthy reader did not receive complete current snapshot: %v", err)
		}
	}
	const samples = 8
	ticks := time.NewTicker(time.Second)
	defer ticks.Stop()
	first := time.Now()
	deliveryMs := make([]int64, 0, samples)
	for sequence := 1; sequence <= samples; sequence++ {
		if sequence > 1 {
			<-ticks.C
		}
		result := frame(sequence)
		emitted := time.Now()
		peer.send(test, result)
		read(healthyA, result)
		read(healthyB, result)
		deliveryMs = append(deliveryMs, time.Since(emitted).Milliseconds())
	}
	terminated := awaitStreamTest(test, "unread socket writer to exit", slowClosed)
	_ = healthyA.CloseNow()
	final := frame(samples + 1)
	peer.send(test, final)
	read(healthyB, final)
	if source.visits.Load() != 1 {
		test.Fatalf("opened %d upstreams for three clients", source.visits.Load())
	}
	_ = healthyB.CloseNow()
	awaitStreamTest(test, "last healthy socket to release upstream", peer.closed)
	reconnected := open(false)
	next := awaitStreamTest(test, "reconnect after teardown", source.joins)
	newFrame := frame(samples + 2)
	next.send(test, newFrame)
	read(reconnected, newFrame)
	_ = reconnected.CloseNow()
	awaitStreamTest(test, "reconnected socket to release upstream", next.closed)
	if source.visits.Load() != 2 {
		test.Fatalf("opened %d upstreams across two connection lifetimes", source.visits.Load())
	}
	test.Logf("STREAM_DELIVERY rows=10000 bytes=%d samples=%d readers=3 stalledExitMs=%d healthyBothMs=%v upstreamsBeforeReconnect=1 upstreamsTotal=%d", len(final), samples, terminated.Sub(first).Milliseconds(), deliveryMs, source.visits.Load())
}

func TestHubCloseReleasesAllFeedsAndSubscribers(test *testing.T) {
	broker := newHub()
	source := newStreamTestSource(test)
	subA, _, _ := broker.Subscribe(streamEndpoint(source.ep), "logs", broker.Revision.Load())
	subB, _, _ := broker.Subscribe(streamEndpoint(source.ep), "traffic", broker.Revision.Load())
	peerA := awaitStreamTest(test, "logs upstream", source.joins)
	peerB := awaitStreamTest(test, "traffic upstream", source.joins)

	broker.Close()

	awaitStreamTest(test, "logs upstream closed on hub close", peerA.closed)
	awaitStreamTest(test, "traffic upstream closed on hub close", peerB.closed)
	for _, ch := range []chan []byte{subA, subB} {
		select {
		case _, open := <-ch:
			if open {
				test.Fatal("expected closed subscriber channel after Hub.Close")
			}
		case <-time.After(4 * time.Second):
			test.Fatal("subscriber channel not closed on Hub.Close")
		}
	}
	if _, _, _, subscribers := broker.StreamCounts(); subscribers != 0 {
		test.Fatalf("expected 0 subscribers after Hub.Close, got %d", subscribers)
	}
}
