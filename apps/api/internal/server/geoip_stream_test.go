package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestGeoIPStreamAndCoreConnectionsEnrichment(test *testing.T) {
	joins := make(chan streamTestPeer, 2)
	snapshotPayload := []byte(`{
		"uploadTotal": 100,
		"downloadTotal": 200,
		"connections": [
			{
				"id": "by-dst-ip",
				"metadata": {
					"sourceIP": "192.168.107.1",
					"destinationIP": "202.214.238.85",
					"sourceGeoIP": null,
					"destinationGeoIP": null
				},
				"chains": ["🇯🇵 日本节点"]
			},
			{
				"id": "by-direct-remote",
				"metadata": {
					"sourceIP": "10.0.0.2",
					"destinationIP": "",
					"remoteDestination": "114.114.114.114",
					"sourceGeoIP": null,
					"destinationGeoIP": null
				},
				"chains": ["DIRECT"]
			},
			{
				"id": "by-host-dns",
				"metadata": {
					"sourceIP": "192.168.107.1",
					"destinationIP": "",
					"remoteDestination": "82.110.128.61",
					"host": "video.example.org",
					"sourceGeoIP": null,
					"destinationGeoIP": null
				},
				"chains": ["Proxy"]
			},
			{
				"id": "kernel-kept",
				"metadata": {
					"sourceIP": "192.168.107.1",
					"destinationIP": "8.8.8.8",
					"sourceGeoIP": null,
					"destinationGeoIP": ["DE"]
				},
				"chains": ["Proxy"]
			},
			{
				"id": "non-public-untouched",
				"metadata": {
					"sourceIP": "127.8.21.1",
					"destinationIP": "198.18.0.5",
					"host": "fixture.invalid",
					"sourceGeoIP": null,
					"destinationGeoIP": null
				},
				"chains": ["Proxy"]
			}
		]
	}`)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/connections":
			if websocketHeader := r.Header.Get("Upgrade"); strings.EqualFold(websocketHeader, "websocket") {
				socket, err := websocket.Accept(w, r, nil)
				if err != nil {
					return
				}
				defer func() { _ = socket.CloseNow() }()
				peer := streamTestPeer{socket: socket, path: r.URL.RequestURI(), closed: make(chan struct{})}
				defer close(peer.closed)
				ctx := socket.CloseRead(r.Context())
				select {
				case joins <- peer:
				case <-test.Context().Done():
					return
				}
				select {
				case <-ctx.Done():
				case <-test.Context().Done():
				}
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(snapshotPayload)
		case "/dns/query":
			if r.URL.Query().Get("name") == "video.example.org" && r.URL.Query().Get("type") == "A" {
				send(w, http.StatusOK, object{
					"Status": 0,
					"Answer": []object{
						{"type": 1, "data": "8.8.8.8"},
					},
				})
				return
			}
			send(w, http.StatusOK, object{"Status": 3})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	test.Cleanup(upstream.Close)

	dashboard := isolatedApp(test, upstream.URL)
	dashboard.geo.SetLocalIPDetector(func(_ context.Context) (netip.Addr, error) {
		return netip.MustParseAddr("180.164.65.14"), nil
	})
	api := httptest.NewServer(dashboard.routes())
	test.Cleanup(api.Close)

	// 1. Test WebSocket /api/backends/primary/stream/connections
	wsURL := "ws" + strings.TrimPrefix(api.URL, "http") + "/api/backends/primary/stream/connections"
	client, _, err := websocket.Dial(test.Context(), wsURL, nil)
	if err != nil {
		test.Fatalf("dial ws: %v", err)
	}
	test.Cleanup(func() { _ = client.CloseNow() })
	client.SetReadLimit(1 << 20)

	peer := awaitStreamTest(test, "upstream connections socket", joins)
	peer.send(test, snapshotPayload)

	_, firstFrame, err := client.Read(test.Context())
	if err != nil {
		test.Fatalf("read first ws frame: %v", err)
	}
	assertEnriched := func(raw []byte, wantHostGeo string) {
		test.Helper()
		var parsed struct {
			Connections []struct {
				ID       string `json:"id"`
				Metadata struct {
					SourceGeoIP      []string `json:"sourceGeoIP"`
					DestinationGeoIP []string `json:"destinationGeoIP"`
					RelayGeoIP       []string `json:"relayGeoIP"`
				} `json:"metadata"`
			} `json:"connections"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			test.Fatalf("unmarshal frame: %v", err)
		}
		byID := make(map[string][]string, len(parsed.Connections))
		srcByID := make(map[string][]string, len(parsed.Connections))
		relayByID := make(map[string][]string, len(parsed.Connections))
		for _, c := range parsed.Connections {
			byID[c.ID] = c.Metadata.DestinationGeoIP
			srcByID[c.ID] = c.Metadata.SourceGeoIP
			relayByID[c.ID] = c.Metadata.RelayGeoIP
		}
		if got := byID["by-dst-ip"]; len(got) != 1 || got[0] != "JP" {
			test.Fatalf("by-dst-ip destinationGeoIP = %v, want [JP]", got)
		}
		if got := byID["by-direct-remote"]; len(got) != 1 || got[0] != "CN" {
			test.Fatalf("by-direct-remote destinationGeoIP = %v, want [CN]", got)
		}
		if got := byID["kernel-kept"]; len(got) != 1 || got[0] != "DE" {
			test.Fatalf("kernel-kept destinationGeoIP = %v, want [DE]", got)
		}
		if got := byID["non-public-untouched"]; len(got) != 0 {
			test.Fatalf("non-public-untouched destinationGeoIP = %v, want empty", got)
		}
		if got := srcByID["non-public-untouched"]; len(got) != 0 {
			test.Fatalf("non-public-untouched sourceGeoIP = %v, want empty", got)
		}
		if wantHostGeo != "" {
			if got := byID["by-host-dns"]; len(got) != 1 || got[0] != wantHostGeo {
				test.Fatalf("by-host-dns destinationGeoIP = %v, want [%s]", got, wantHostGeo)
			}
			if got := srcByID["by-host-dns"]; len(got) != 1 || got[0] != "CN" {
				test.Fatalf("by-host-dns sourceGeoIP = %v, want [CN]", got)
			}
			if got := relayByID["by-host-dns"]; len(got) != 1 || got[0] != "GB" {
				test.Fatalf("by-host-dns relayGeoIP = %v, want [GB]", got)
			}
		}
	}
	assertEnriched(firstFrame, "")

	// Wait briefly for async /dns/query to populate cache, then verify second WS frame + POST /core
	deadline := time.Now().Add(2 * time.Second)
	var secondFrame []byte
	for time.Now().Before(deadline) {
		peer.send(test, snapshotPayload)
		_, frame, err := client.Read(test.Context())
		if err != nil {
			test.Fatalf("read ws frame: %v", err)
		}
		if bytes.Contains(frame, []byte(`"US"`)) {
			secondFrame = frame
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if len(secondFrame) == 0 {
		test.Fatal("async core /dns/query never populated US destinationGeoIP for video.example.org")
	}
	assertEnriched(secondFrame, "US")

	// 2. Test POST /api/backends/primary/core {"op":"connections"}
	req, err := http.NewRequestWithContext(test.Context(), http.MethodPost, api.URL+"/api/backends/primary/core", strings.NewReader(`{"op":"connections"}`))
	if err != nil {
		test.Fatal(err)
	}
	req.Header.Set("X-Hoprism-Request", "1")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		test.Fatalf("POST /core: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		test.Fatalf("POST /core status = %d", resp.StatusCode)
	}
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(resp.Body); err != nil {
		test.Fatal(err)
	}
	assertEnriched(buf.Bytes(), "US")
}
