package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"
)

const groupOrderPath = "/primary/proxy-group-order"

func expectGroupOrder(test *testing.T, handler http.Handler, source string, expected ...string) {
	test.Helper()
	response := sourceRequest(test, handler, http.MethodGet, groupOrderPath, nil, source)
	var names []string
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &names) != nil || names == nil || !slices.Equal(names, expected) {
		test.Fatalf("group order returned HTTP %d, %s; want %v", response.Code, response.Body.String(), expected)
	}
}

func TestProxyGroupOrderFromDefaultProvider(test *testing.T) {
	var requests, status atomic.Int32
	status.Store(http.StatusOK)
	upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		requests.Add(1)
		if request.Method != http.MethodGet || request.URL.Path != "/providers/proxies/default" {
			test.Errorf("unexpected controller request %s %s", request.Method, request.URL.Path)
		}
		if code := int(status.Load()); code != http.StatusOK {
			writer.WriteHeader(code)
			return
		}
		send(writer, http.StatusOK, object{"vehicleType": "Compatible", "proxies": []object{
			{"name": "DIRECT"}, {"name": "Zulu", "all": []string{"DIRECT"}},
			{"name": "GLOBAL", "all": []string{"Alpha"}}, {"name": "Alpha", "all": []string{}},
			{"name": "Zulu", "all": []string{"DIRECT"}},
		}})
	}))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	handler := dashboard.routes()
	source := inventorySource(test, dashboard, "primary")
	expectGroupOrder(test, handler, source, "Zulu", "Alpha")
	requireSourceConflict(test, sourceRequest(test, handler, http.MethodGet, groupOrderPath, nil, "stale"))
	if got := requests.Load(); got != 1 {
		test.Fatalf("expected a single read from the captured controller, got %d", got)
	}

	for _, code := range []int{http.StatusUnauthorized, http.StatusInternalServerError} {
		status.Store(int32(code))
		response := sourceRequest(test, handler, http.MethodGet, groupOrderPath, nil, source)
		var problem Problem
		if response.Code != upstreamStatus(code) || json.Unmarshal(response.Body.Bytes(), &problem) != nil || problem.Controller == nil || ptr(problem.Controller.Status) != code {
			test.Fatalf("lost upstream HTTP %d: %s", code, response.Body.String())
		}
	}
}

func TestProxyGroupOrderWithLegacyController(test *testing.T) {
	const content = `mode: rule
proxy-groups:
  - {name: Zulu, type: select, proxies: [DIRECT]}
  - {name: Alpha, type: select, proxies: [DIRECT]}
  - {name: GLOBAL, type: select, proxies: [Alpha, DIRECT]}
rules: ["MATCH,DIRECT"]`
	config, err := readNative(content)
	if err != nil {
		test.Fatal(err)
	}
	fixture := &publicationFixture{document: config, identifier: "initial"}
	upstream := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer upstream.Close()
	dashboard := isolatedApp(test, upstream.URL)
	handler := dashboard.routes()
	source := inventorySource(test, dashboard, "primary")
	expectGroupOrder(test, handler, source, "Alpha")

	var state State
	response := sourceRequest(test, handler, http.MethodGet, "/primary/state", nil, source)
	if err := json.Unmarshal(response.Body.Bytes(), &state); err != nil {
		test.Fatal(err)
	}
	raw, _ := json.Marshal(object{"content": content})
	request := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/baseline", bytes.NewReader(raw))
	request.Header.Set("X-Hoprism-Source", source)
	request.Header.Set("X-Hoprism-Revision", state.Version)
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent {
		test.Fatalf("register baseline: %d %s", response.Code, response.Body.String())
	}
	expectGroupOrder(test, handler, source, "Zulu", "Alpha")

	fixture.mu.Lock()
	fixture.identifier = "replaced"
	fixture.mu.Unlock()
	expectGroupOrder(test, handler, source, "Alpha")
	if _, err = dashboard.db.Exec(`INSERT INTO kv VALUES ('uncertain:primary','"pending"')`); err != nil {
		test.Fatal(err)
	}
	fixture.mu.Lock()
	fixture.identifier = "initial"
	fixture.mu.Unlock()
	expectGroupOrder(test, handler, source, "Alpha")

	fixture.mu.Lock()
	delete(fixture.document, "proxy-groups")
	fixture.mu.Unlock()
	expectGroupOrder(test, handler, source)
}

func TestProxyGroupOrderOnPartialController(test *testing.T) {
	for _, scenario := range []struct {
		name, path string
		code       int
		failure    ControllerFailureReason
	}{
		{"unsupported config", "/configs", http.StatusMethodNotAllowed, ""},
		{"missing rules", "/rules", http.StatusNotFound, ""},
		{"missing proxies", "/proxies", http.StatusNotFound, CoreNotFound},
		{"rejected proxy read", "/proxies", http.StatusUnauthorized, CoreAuth},
		{"rejected rules read", "/rules", http.StatusForbidden, CoreAuth},
		{"disconnected", "/proxies", 0, CoreUnreachable},
	} {
		test.Run(scenario.name, func(test *testing.T) {
			var proxyReads atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				writer.Header().Set("Connection", "close")
				if request.URL.Path == "/proxies" {
					proxyReads.Add(1)
				}
				if request.URL.Path == scenario.path {
					if scenario.code == 0 {
						panic(http.ErrAbortHandler)
					}
					writer.WriteHeader(scenario.code)
					return
				}
				switch request.URL.Path {
				case "/providers/proxies/default":
					writer.WriteHeader(http.StatusNotFound)
				case "/proxies":
					send(writer, http.StatusOK, object{"proxies": object{
						"GLOBAL": object{"all": []string{"DIRECT", "Team"}},
						"Team":   object{"all": []string{"DIRECT"}},
						"DIRECT": object{"type": "Direct"},
					}})
				case "/configs":
					send(writer, http.StatusOK, object{"mode": "rule"})
				default:
					test.Errorf("unexpected upstream request %s %s", request.Method, request.URL.Path)
					writer.WriteHeader(http.StatusInternalServerError)
				}
			}))
			defer upstream.Close()
			dashboard := isolatedApp(test, upstream.URL)
			handler := dashboard.routes()
			source := inventorySource(test, dashboard, "primary")
			if scenario.failure == "" {
				expectGroupOrder(test, handler, source, "Team")
			} else {
				response := sourceRequest(test, handler, http.MethodGet, groupOrderPath, nil, source)
				var problem Problem
				if response.Code != upstreamStatus(scenario.code) || json.Unmarshal(response.Body.Bytes(), &problem) != nil || problem.Controller == nil || problem.Controller.Reason != scenario.failure || ptr(problem.Controller.Status) != scenario.code {
					test.Fatalf("unexpected controller error: HTTP %d %s", response.Code, response.Body.String())
				}
			}
			if got := proxyReads.Load(); got != 1 {
				test.Fatalf("read /proxies %d times, want once", got)
			}
		})
	}
}
