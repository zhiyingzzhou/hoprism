package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestRemoteTunCapabilities(test *testing.T) {
	for _, fixture := range []struct {
		config string
		want   TunStatusAvailability
	}{
		{`{}`, TunUnsupported}, {`{"tun":null}`, TunUnsupported}, {`{"tun":{"enable":"false"}}`, TunUnsupported},
		{`{"tun":{"enable":true}}`, TunReady}, {`{"tun":{"enable":false}}`, TunUnknown}, {`{"tun":{"enable":false,"file-descriptor":8}}`, TunReady},
	} {
		state, err := classifyTun([]byte(fixture.config), nil)
		if err != nil || state.Availability != fixture.want {
			test.Fatal(fixture, state, err)
		}
	}
}

func TestTunWritesVerifyAndRespectSource(test *testing.T) {
	var requests atomic.Int32
	var active, ignore, deny atomic.Bool
	controller := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/configs" {
			http.NotFound(writer, request)
			return
		}
		if deny.Load() {
			writer.WriteHeader(401)
			return
		}
		if request.Method == "PATCH" {
			requests.Add(1)
			var body struct{ Tun struct{ Enable bool } }
			if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
				test.Error(err)
			}
			if !ignore.Load() {
				active.Store(body.Tun.Enable)
			}
			writer.WriteHeader(204)
			return
		}
		_ = json.NewEncoder(writer).Encode(map[string]any{"tun": map[string]bool{"enable": active.Load()}})
	}))
	defer controller.Close()
	dashboard := isolatedApp(test, controller.URL)
	set := func(enabled bool, status int) {
		test.Helper()
		requestWorkspace(test, dashboard, "PUT", "/backends/primary/tun", map[string]bool{"enable": enabled}, "", status)
	}
	set(true, 200)
	set(true, 200)
	if requests.Load() != 1 {
		test.Fatal("unnecessary duplicate write")
	}
	set(false, 200)
	ignore.Store(true)
	set(true, 409)
	if active.Load() {
		test.Fatal("false success")
	}
	requestWorkspace(test, dashboard, "POST", "/backends/primary/core", map[string]any{"op": "patch", "body": map[string]any{"tun": map[string]bool{"enable": true}}}, "", 409)
	before := requests.Load()
	requestWorkspace(test, dashboard, "POST", "/backends/primary/core", map[string]any{"op": "patch", "body": map[string]any{"tun": map[string]bool{"auto-route": true}}}, "", 422)
	requestWorkspace(test, dashboard, "PUT", "/backends/primary/tun", map[string]any{}, "", 400)
	if requests.Load() != before {
		test.Fatal("blocked request reached core")
	}
	target, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	target.Managed = false
	observed, _, err := dashboard.tunStatus(test.Context(), nil, target)
	if err != nil || observed.Availability != TunUnknown {
		test.Fatal("borrowed another backend's report", observed, err)
	}
	active.Store(true)
	ignore.Store(false)
	set(false, 200)
	deny.Store(true)
	reply := requestWorkspace(test, dashboard, "GET", "/backends/primary/tun", nil, "", 502)
	var problem Problem
	if json.Unmarshal(reply.Body.Bytes(), &problem) != nil || problem.Controller == nil || problem.Controller.Reason != CoreAuth || ptr(problem.Controller.Status) != 401 || strings.Contains(problem.Detail, "NET_ADMIN") {
		test.Fatal("confused controller authentication with Linux permissions")
	}
}
