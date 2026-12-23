package server

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestStreamAdmissionDuringBackendChange(t *testing.T) {
	for _, change := range []string{"replace", "delete", "unrelated"} {
		t.Run(change, func(t *testing.T) {
			cleanWorkspace(t)
			dashboard := bootWorkspace(t)
			started, release := make(chan struct{}), make(chan struct{})
			unblock := sync.OnceFunc(func() { close(release) })
			defer unblock()
			var oldSubscriptions atomic.Int32
			controller := func(name string, hold bool) *httptest.Server {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch r.URL.Path {
					case "/api/v1/capabilities":
						if hold {
							close(started)
							select {
							case <-release:
							case <-r.Context().Done():
								return
							}
						}
						send(w, 200, object{"resources": object{"logs": object{"available": true}}})
					case "/api/v1/logs":
						if hold {
							oldSubscriptions.Add(1)
						}
						w.Header().Set("Content-Type", "text/event-stream")
						_, _ = fmt.Fprintf(w, "event: log\ndata: {\"source\":%q}\n\n", name)
						w.(http.Flusher).Flush()
						<-r.Context().Done()
					default:
						http.NotFound(w, r)
					}
				}))
				t.Cleanup(server.Close)
				return server
			}
			old, current := controller("first", true), controller("second", false)
			input := BackendInput{Kind: "dae", Url: old.URL}
			requestWorkspace(t, dashboard, "POST", "/backends", input, "", 204)
			panel := httptest.NewServer(dashboard.routes())
			t.Cleanup(panel.Close)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			address := "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/primary/stream/logs"
			firstFrame := func() (string, error) {
				socket, _, err := websocket.Dial(ctx, address, nil)
				if err != nil {
					return "", err
				}
				defer func() { _ = socket.CloseNow() }()
				_, raw, err := socket.Read(ctx)
				return string(raw), err
			}
			type result struct {
				data string
				err  error
			}
			pending := make(chan result, 1)
			go func() {
				data, err := firstFrame()
				pending <- result{data, err}
			}()
			select {
			case <-started:
			case <-ctx.Done():
				t.Fatal("initial capability read did not start")
			}
			empty := ""
			input.Url, input.Secret = current.URL, &empty
			switch change {
			case "replace":
				requestWorkspace(t, dashboard, "PUT", "/backends/primary", input, "", 204)
			case "delete":
				requestWorkspace(t, dashboard, "DELETE", "/backends/primary", nil, "", 204)
			case "unrelated":
				requestWorkspace(t, dashboard, "POST", "/backends", input, "", 204)
			}
			unblock()
			response := <-pending
			if change == "unrelated" {
				if response.err != nil || !strings.Contains(response.data, `"source":"first"`) || oldSubscriptions.Load() != 1 {
					t.Fatal("editing a different backend interrupted the pending subscription")
				}
				return
			}
			if websocket.CloseStatus(response.err) != websocket.StatusTryAgainLater || oldSubscriptions.Load() != 0 {
				t.Fatalf("obsolete controller received %d subscriptions, client close status %d: %v", oldSubscriptions.Load(), websocket.CloseStatus(response.err), response.err)
			}
			if change == "replace" {
				data, err := firstFrame()
				if err != nil || !strings.Contains(data, `"source":"second"`) {
					t.Fatal("reconnection did not reach the current controller")
				}
			} else {
				requestWorkspace(t, dashboard, "GET", "/backends/primary", nil, "", 404)
			}
		})
	}
}
