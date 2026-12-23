package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
)

func TestRuntimeSniffingPatch(test *testing.T) {
	for _, scenario := range []struct {
		name        string
		request     object
		observed    any
		configError bool
		status      int
		message     string
		calls       []string
	}{
		{
			name: "boolean required", request: object{"sniffing": "true"},
			status: 422, message: "布尔值",
		},
		{
			name: "kernel ignored enable", request: object{"sniffing": true}, observed: false,
			status: 409, message: "sniffer.enable: true", calls: []string{"PATCH /configs", "GET /configs"},
		},
		{
			name: "kernel ignored disable", request: object{"sniffing": false}, observed: true,
			status: 409, message: "内核仍报告域名嗅探已开启", calls: []string{"PATCH /configs", "GET /configs"},
		},
		{
			name: "readback failed", request: object{"sniffing": true}, configError: true,
			status: 502, message: "无法读回", calls: []string{"PATCH /configs", "GET /configs"},
		},
		{
			name: "readback missing field", request: object{"sniffing": true},
			status: 502, message: "无法读回", calls: []string{"PATCH /configs", "GET /configs"},
		},
		{
			name: "verified enable", request: object{"sniffing": true}, observed: true,
			status: 200, calls: []string{"PATCH /configs", "GET /configs"},
		},
		{
			name: "verified disable", request: object{"sniffing": false}, observed: false,
			status: 200, calls: []string{"PATCH /configs", "GET /configs"},
		},
		{
			name: "combined mode patch", request: object{"mode": "rule", "sniffing": true}, observed: false,
			status: 409, message: "sniffer.enable: true", calls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
	} {
		test.Run(scenario.name, func(test *testing.T) {
			cleanWorkspace(test)
			dashboard := bootWorkspace(test)
			var guard sync.Mutex
			var calls []string
			controller := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				guard.Lock()
				defer guard.Unlock()
				call := request.Method + " " + request.URL.Path
				calls = append(calls, call)
				switch call {
				case "PATCH /configs":
					var payload object
					if json.NewDecoder(request.Body).Decode(&payload) != nil || payload["sniffing"] != scenario.request["sniffing"] {
						test.Errorf("unexpected patch: %v", payload)
						writer.WriteHeader(http.StatusBadRequest)
						return
					}
					writer.WriteHeader(http.StatusNoContent)
				case "GET /configs":
					if scenario.configError {
						writer.WriteHeader(http.StatusServiceUnavailable)
						return
					}
					config := object{"mode": "rule"}
					if scenario.observed != nil {
						config["sniffing"] = scenario.observed
					}
					send(writer, http.StatusOK, config)
				default:
					test.Errorf("unexpected upstream call: %s", call)
					writer.WriteHeader(http.StatusNotFound)
				}
			}))
			test.Cleanup(controller.Close)
			requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Kind: "mihomo", Url: controller.URL}, "", 204)
			response := requestWorkspace(test, dashboard, "POST", "/backends/primary/core", CoreRequest{Op: "patch", Body: &scenario.request}, "", scenario.status)
			if scenario.message != "" {
				var result Problem
				if json.Unmarshal(response.Body.Bytes(), &result) != nil || !strings.Contains(result.Detail, scenario.message) {
					test.Errorf("unexpected sniffing receipt: %s", response.Body.String())
				}
			}
			guard.Lock()
			defer guard.Unlock()
			if !slices.Equal(calls, scenario.calls) {
				test.Errorf("upstream calls = %v, want %v", calls, scenario.calls)
			}
		})
	}
}
