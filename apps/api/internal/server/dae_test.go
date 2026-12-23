package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"hoprism/internal/dae"
)

func fixtureDae(t *testing.T, handler http.HandlerFunc) endpoint {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return endpoint{Backend: Backend{Id: t.Name(), Kind: "dae"}, URL: server.URL, Secret: "isolated-test-token"}
}
func daeRequest(op string, name string, body object) CoreRequest {
	return CoreRequest{Op: op, Name: &name, Body: &body}
}

func TestDaeCapabilitiesPreventMutations(t *testing.T) {
	var contacted atomic.Int32
	core := fixtureDae(t, func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path == "/api/v1/capabilities" {
			send(writer, 200, object{"resources": object{"dns_cache": object{"available": true, "read": true, "flush": false}, "config": object{"available": true, "writable": false, "create": true}, "groups": object{"available": true, "selection": true}}})
			return
		}
		if request.URL.Path == "/api/v1/groups/read-only" && request.Method == "GET" {
			send(writer, 200, object{"capabilities": object{"can_select": false}, "members": []object{{"id": "a"}}})
			return
		}
		contacted.Add(1)
		http.Error(writer, "unexpected", 500)
	})
	for _, input := range []CoreRequest{{Op: "flushDNS"}, {Op: "createSource"}, {Op: "deleteDNSName"}, {Op: "reload"}, daeRequest("select", "read-only", object{"member_id": "a", "network": "tcp"})} {
		if _, code, err := daeOperation(t.Context(), core, input); code != 409 || err == nil {
			t.Fatalf("%s: must deny before sending; got %d %v", input.Op, code, err)
		}
	}
	if contacted.Load() != 0 {
		t.Fatal("an unsupported mutation reached the remote handler")
	}
}

func TestDaeNativeRoutesAndConditionalWrite(t *testing.T) {
	var polls atomic.Int32
	core := fixtureDae(t, func(writer http.ResponseWriter, request *http.Request) {
		if request.Header.Get("Authorization") != "Bearer isolated-test-token" {
			t.Error("bearer auth missing")
			http.Error(writer, "unauthorized", http.StatusUnauthorized)
			return
		}
		switch request.URL.Path {
		case "/api/v1/capabilities":
			send(writer, 200, object{"resources": object{"datapath": object{"available": true}, "providers": object{"available": true, "can_refresh": true}, "groups": object{"available": true, "config_patch": true}, "connections": object{"available": true, "can_close": true}}})
		case "/api/v1/datapath":
			if request.Method != "GET" || request.URL.Query().Get("detail") != "full" {
				t.Error("missing full datapath query")
			}
			send(writer, 200, object{"kind": "ebpf"})
		case "/api/v1/providers/id", "/api/v1/providers/inline":
			if request.Method != "GET" {
				t.Error("expected dae provider detail")
			}
			kind := "subscription"
			if strings.HasSuffix(request.URL.Path, "/inline") {
				kind = "inline"
			}
			send(writer, 200, object{"kind": kind})
		case "/api/v1/providers/id/refresh":
			if request.Method != "POST" {
				t.Error("wrong dae provider mutation")
			}
			send(writer, 202, object{"operation_id": "o-1", "href": "https://not-used.invalid", "status": "queued"})
		case "/api/v1/operations/o-1":
			state := "running"
			if polls.Add(1) > 1 {
				state = "succeeded"
			}
			send(writer, 200, object{"operation_id": "o-1", "status": state})
		case "/api/v1/groups/test id":
			send(writer, 200, object{"capabilities": object{"mutable_config": []string{"tolerance"}}})
		case "/api/v1/groups/test id/config":
			if request.Header.Get("If-Match") != `"sha1"` {
				http.Error(writer, "prior", http.StatusPreconditionFailed)
				return
			}
			if request.Method != "PATCH" || request.Header.Get("Content-Type") != "application/json-patch+json" {
				t.Error("wrong patch method or content type")
			}
			var patches []object
			if json.NewDecoder(request.Body).Decode(&patches) != nil || len(patches) != 1 || patches[0]["value"] != float64(300) {
				t.Error("not a native JSON Patch array")
			}
			send(writer, 200, object{"ok": true})
		case "/api/v1/connections":
			if request.Method != "DELETE" || request.URL.Query().Get("type") != "udp" || request.URL.Query().Has("all") {
				t.Error("filtered close must not target all")
			}
			send(writer, 200, object{"closed": 3})
		default:
			t.Errorf("bad upstream resource %s", request.URL.Path)
			http.NotFound(writer, request)
		}
	})
	if raw, _, err := daeOperation(t.Context(), core, CoreRequest{Op: "datapath"}); err != nil || !strings.Contains(string(raw), "ebpf") {
		t.Fatalf("datapath %s %v", raw, err)
	}
	if raw, _, err := daeOperation(t.Context(), core, daeRequest("refreshProvider", "id", nil)); err != nil || !strings.Contains(string(raw), "succeeded") || polls.Load() != 2 {
		t.Fatalf("accepted task was not settled: %s %v", raw, err)
	}
	if _, status, err := daeOperation(t.Context(), core, daeRequest("refreshProvider", "inline", nil)); status != 409 || err == nil || !strings.Contains(err.Error(), "内联提供者") {
		t.Fatalf("inline provider refresh was not rejected locally: %d %v", status, err)
	}
	mutate := daeRequest("patchGroup", "test id", object{"operations": []any{object{"op": "replace", "path": "/config/tolerance", "value": 300}}})
	revision := "sha1"
	mutate.Revision = &revision
	if _, _, err := daeOperation(t.Context(), core, mutate); err != nil {
		t.Fatal(err)
	}
	revision = "obsolete"
	if _, code, err := daeOperation(t.Context(), core, mutate); code != 412 || err == nil {
		t.Fatal("stale revision was not rejected")
	}
	query := map[string]string{"type": "udp"}
	if _, _, err := daeOperation(t.Context(), core, CoreRequest{Op: "closeFiltered", Query: &query}); err != nil {
		t.Fatal(err)
	}
	if _, code, err := daeOperation(t.Context(), core, CoreRequest{Op: "closeFiltered"}); code != 400 || err == nil {
		t.Fatal("ambiguous bulk close accepted")
	}
}

func TestDaeFailedOperationAndCancellation(t *testing.T) {
	core := fixtureDae(t, func(writer http.ResponseWriter, request *http.Request) {
		status := "failed"
		id := "denied"
		if strings.HasSuffix(request.URL.Path, "/long") {
			status = "running"
			id = "long"
		}
		send(writer, 200, object{"status": status, "operation_id": id})
	})
	if _, status, err := daeSettle(t.Context(), core, "denied", "createNode"); err == nil || status != 422 {
		t.Fatal("failed daemon task marked successful")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 70*time.Millisecond)
	defer cancel()
	if _, status, err := daeSettle(ctx, core, "long", "reload"); err == nil || status != 504 {
		t.Fatal("timed out task marked successful")
	}
}

func TestDaeSavedNodeWithUnavailableRuntimeReadback(t *testing.T) {
	core := fixtureDae(t, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api/v1/capabilities":
			send(writer, 200, object{"resources": object{"nodes": object{"available": true, "can_manage": true}}})
		case "/api/v1/nodes":
			send(writer, 202, object{"operation_id": "saved-node"})
		case "/api/v1/operations/saved-node":
			send(writer, 200, object{
				"operation_id": "saved-node",
				"status":       "failed",
				"error": object{
					"code":    "result_unavailable",
					"message": "the write completed but the resource it produced could not be read",
				},
			})
		default:
			t.Errorf("unexpected dae path %s", request.URL.Path)
			http.NotFound(writer, request)
		}
	})
	raw, status, err := daeOperation(t.Context(), core, daeRequest("createNode", "", object{"name": "filtered"}))
	var result struct {
		ID     string `json:"operation_id"`
		Status string
	}
	if err != nil || status != 200 || json.Unmarshal(raw, &result) != nil || result.ID != "saved-node" || result.Status != "saved" {
		t.Fatalf("expected a saved node response, got %d %s %v", status, raw, err)
	}
	if _, status, err := daeSettle(t.Context(), core, "saved-node", "refreshProvider"); status != 422 || err == nil {
		t.Fatalf("unexpected success outside createNode: %d %v", status, err)
	}
}

func TestDaePasswordDiscoveryRenewal(t *testing.T) {
	var count atomic.Int32
	var setup atomic.Bool
	core := fixtureDae(t, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api":
			if request.Header.Get("Authorization") != "" {
				t.Error("discovery unexpectedly received a password or token")
			}
			send(writer, 200, object{"auth": object{"mode": "password", "setup_required": setup.Load()}})
		case "/api/v1/auth/login":
			var body object
			_ = json.NewDecoder(request.Body).Decode(&body)
			if body["username"] != "user" || body["password"] != "isolated-test-token" {
				t.Error("wrong login fields")
			}
			send(writer, 200, object{"token": fmt.Sprintf("token-%d", count.Add(1)), "expires_at": time.Now().Add(time.Hour)})
		case "/api/v1/version":
			if request.Header.Get("Authorization") != "Bearer token-2" {
				http.Error(writer, "expired session", http.StatusUnauthorized)
				return
			}
			send(writer, 200, object{"engine": object{"name": "dae"}})
		default:
			t.Errorf("unexpected bootstrap: %s", request.URL.Path)
			http.NotFound(writer, request)
		}
	})
	core.Username = "user"
	t.Cleanup(func() { dae.Auth.Drop(core.Id) })
	for range 2 {
		if _, _, err := daeOperation(t.Context(), core, CoreRequest{Op: "version"}); err != nil {
			t.Fatal(err)
		}
	}
	if count.Load() != 2 {
		t.Fatalf("login count %d; expected initial + exactly one renewal", count.Load())
	}
	setup.Store(true)
	dae.Auth.Drop(core.Id)
	if _, _, err := daeOperation(t.Context(), core, CoreRequest{Op: "version"}); err == nil || count.Load() != 2 {
		t.Fatal("setup-required daemon should not be initialized by this dashboard")
	}
}

func TestDaeSSEResumeSharedFeed(t *testing.T) {
	var visits atomic.Int32
	start := make(chan struct{})
	done := make(chan struct{})
	core := fixtureDae(t, func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/api/v1/logs" || request.Header.Get("Accept") != "text/event-stream" || request.Header.Get("Authorization") != "Bearer isolated-test-token" {
			t.Error("invalid native stream request")
		}
		attempt := visits.Add(1)
		cursor := request.Header.Get("Last-Event-ID")
		if attempt == 2 {
			if cursor != "event:1" {
				t.Errorf("missing resume cursor: %s", cursor)
			}
			http.Error(writer, "expired", http.StatusConflict)
			return
		}
		if cursor != "" {
			t.Error("did not reset expired Last-Event-ID")
		}
		writer.Header().Set("Content-Type", "text/event-stream")
		writer.WriteHeader(200)
		writer.(http.Flusher).Flush()
		if attempt == 1 {
			<-start
			_, _ = fmt.Fprint(writer, "id: event:1\r\nevent: log\r\ndata: {\"message\":\r\ndata: \"first\"}\r\n\r\n")
			return
		}
		if attempt != 3 {
			t.Error("duplicate upstream subscription")
		}
		_, _ = fmt.Fprint(writer, "id: event:3\nevent: log\ndata: {\"message\":\"after-reset\"}\n\n")
		writer.(http.Flusher).Flush()
		<-request.Context().Done()
		close(done)
	})
	hub := newHub()
	one, _, stopOne := hub.Subscribe(streamEndpoint(core), "logs", hub.Revision.Load())
	two, _, stopTwo := hub.Subscribe(streamEndpoint(core), "logs", hub.Revision.Load())
	defer stopOne()
	defer stopTwo()
	close(start)
	for _, frames := range []chan []byte{one, two} {
		readFirst := false
		deadline := time.After(6 * time.Second)
		waiting := true
		for waiting {
			select {
			case raw := <-frames:
				var frame struct {
					Event string
					Data  struct{ Message string }
				}
				if json.Unmarshal(raw, &frame) != nil {
					t.Fatal("invalid SSE envelope")
				}
				if frame.Event == "log" {
					switch frame.Data.Message {
					case "first":
						readFirst = true
					case "after-reset":
						waiting = false
					}
				}
			case <-deadline:
				t.Fatal("missing resumed SSE")
			}
		}
		if !readFirst {
			t.Fatal("first frame did not reach both subscribers")
		}
	}
	stopOne()
	stopTwo()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("last unsubscription did not close shared upstream")
	}
	if visits.Load() != 3 {
		t.Fatal("wrong number of upstream stream requests")
	}
}
