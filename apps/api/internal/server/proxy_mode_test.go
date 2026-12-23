package server

import (
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestProxyModeConnectionCleanup(test *testing.T) {
	enabled := object{"auto_close_connection_on_mode_change": true}
	titleModes := []string{"Rule", "Global", "Direct"}
	customModes := []string{"Rule", "Work", "work"}
	for _, scenario := range []struct {
		name, kind, observed, wantMode         string
		settings, body, initial                object
		rejectPatch, failReadback, failCleanup bool
		wantWarning                            bool
		wantStatus                             int
		wantCalls                              []string
		wantModeList                           []string
	}{
		{
			name: "default off", body: object{"mode": "global"}, observed: "global",
			wantStatus: 200, wantMode: "global", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
		{
			name: "legacy node preference alone", settings: object{"auto_close_connection": true}, body: object{"mode": "global"}, observed: "global",
			wantStatus: 200, wantMode: "global", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
		{
			name: "confirmed change", settings: enabled, body: object{"mode": "global"}, observed: "global",
			wantStatus: 200, wantMode: "global", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs", "DELETE /connections"},
		},
		{
			name: "unchanged mode", settings: enabled, body: object{"mode": "rule"},
			wantStatus: 200, wantMode: "rule", wantCalls: []string{"GET /configs"},
		},
		{
			name: "unchanged mode with other fields", settings: enabled, body: object{"mode": "rule", "ipv6": true}, observed: "rule",
			wantStatus: 200, wantMode: "rule", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
		{
			name: "other fields", settings: enabled, body: object{"ipv6": true},
			wantStatus: 200, wantCalls: []string{"PATCH /configs"},
		},
		{
			name: "rejected patch", settings: enabled, body: object{"mode": "global"}, rejectPatch: true,
			wantStatus: 422, wantCalls: []string{"GET /configs", "PATCH /configs"},
		},
		{
			name: "different readback", settings: enabled, body: object{"mode": "global"}, observed: "direct",
			wantStatus: 200, wantMode: "direct", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
		{
			name: "unavailable readback", settings: enabled, body: object{"mode": "global"}, observed: "global", failReadback: true,
			wantStatus: 502, wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
		{
			name: "cleanup failed", settings: enabled, body: object{"mode": "global"}, observed: "global", failCleanup: true,
			wantStatus: 200, wantMode: "global", wantWarning: true, wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs", "DELETE /connections"},
		},
		{
			name: "refind title case", kind: "refind", settings: enabled,
			initial: object{"mode": "Rule", "mode-list": titleModes}, body: object{"mode": "global"}, observed: "Global",
			wantStatus: 200, wantMode: "Global", wantModeList: titleModes,
			wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs", "DELETE /connections"},
		},
		{
			name: "refind repeated alias", kind: "refind", settings: enabled,
			initial: object{"mode": "Global", "mode-list": titleModes}, body: object{"mode": "global"},
			wantStatus: 200, wantMode: "Global", wantCalls: []string{"GET /configs"},
		},
		{
			name: "honk confirms title case and closes old connections", kind: "honk", settings: enabled,
			initial: object{"mode": "Rule", "mode-list": titleModes}, body: object{"mode": "direct"}, observed: "Direct",
			wantStatus: 200, wantMode: "Direct", wantModeList: titleModes,
			wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs", "DELETE /connections"},
		},
		{
			name: "honk skips unchanged alias", kind: "honk", settings: enabled,
			initial: object{"mode": "Global", "mode-list": titleModes}, body: object{"mode": "global"},
			wantStatus: 200, wantMode: "Global", wantCalls: []string{"GET /configs"},
		},
		{
			name: "honk rejects ignored settings before writing", kind: "honk",
			body: object{"mode": "Direct", "ipv6": true}, wantStatus: 422,
		},
		{
			name: "honk rejects non-mode patches before writing", kind: "honk",
			body: object{"log-level": "debug"}, wantStatus: 422,
		},
		{
			name: "refind prefers exact custom name", kind: "refind", settings: enabled,
			initial: object{"mode": "Work", "mode-list": customModes}, body: object{"mode": "work"}, observed: "work",
			wantStatus: 200, wantMode: "work", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs", "DELETE /connections"},
		},
		{
			name: "refind picks first advertised alias", kind: "refind", settings: enabled,
			initial: object{"mode": "work", "mode-list": customModes}, body: object{"mode": "WORK"}, observed: "Work",
			wantStatus: 200, wantMode: "Work", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs", "DELETE /connections"},
		},
		{
			name: "refind readback for wrong custom name", kind: "refind", settings: enabled,
			initial: object{"mode": "Rule", "mode-list": customModes}, body: object{"mode": "WORK"}, observed: "work",
			wantStatus: 200, wantMode: "work", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
		{
			name: "refind alternate mode list", kind: "refind", settings: enabled,
			initial: object{"mode": "Rule", "mode-list": []any{"invalid", true}, "modes": titleModes},
			body:    object{"mode": "global"}, observed: "Global", wantStatus: 200, wantMode: "Global", wantModeList: titleModes,
			wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs", "DELETE /connections"},
		},
		{
			name: "refind without advertised names uses exact readback", kind: "refind", settings: enabled,
			initial: object{"mode": "Rule"}, body: object{"mode": "global"}, observed: "Global",
			wantStatus: 200, wantMode: "Global", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
		{
			name: "mihomo retains exact readback semantics", settings: enabled,
			initial: object{"mode": "Rule", "mode-list": titleModes}, body: object{"mode": "global"}, observed: "Global",
			wantStatus: 200, wantMode: "Global", wantCalls: []string{"GET /configs", "PATCH /configs", "GET /configs"},
		},
	} {
		test.Run(scenario.name, func(test *testing.T) {
			cleanWorkspace(test)
			dashboard := bootWorkspace(test)
			var mutex sync.Mutex
			var calls []string
			config := object{"mode": "rule", "ipv6": false, "secret": "fixture-secret"}
			maps.Copy(config, scenario.initial)
			patched := false
			controller := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				mutex.Lock()
				defer mutex.Unlock()
				call := request.Method + " " + request.URL.Path
				calls = append(calls, call)
				switch call {
				case "GET /configs":
					if patched && scenario.failReadback {
						writer.WriteHeader(503)
						return
					}
					send(writer, 200, config)
				case "PATCH /configs":
					if scenario.rejectPatch {
						writer.WriteHeader(422)
						return
					}
					var body object
					if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
						test.Error(err)
						writer.WriteHeader(400)
						return
					}
					patched = true
					if _, exists := body["mode"]; exists {
						wantSent := scenario.body["mode"].(string)
						modeList := scenario.wantModeList
						if len(modeList) == 0 && (scenario.kind == "refind" || scenario.kind == "honk") {
							if ml, ok := config["mode-list"].([]string); ok {
								modeList = ml
							}
						}
						if len(modeList) > 0 && !slices.Contains(modeList, wantSent) {
							for _, m := range modeList {
								if strings.EqualFold(m, wantSent) {
									wantSent = m
									break
								}
							}
						}
						if body["mode"] != wantSent {
							test.Errorf("mode PATCH sent %v instead of %v", body["mode"], wantSent)
						}
						config["mode"] = scenario.observed
					}
					if value, ok := body["ipv6"].(bool); ok {
						config["ipv6"] = value
					}
					writer.WriteHeader(204)
				case "DELETE /connections":
					if scenario.failCleanup {
						writer.WriteHeader(503)
						return
					}
					writer.WriteHeader(204)
				default:
					test.Errorf("unexpected upstream call %s", call)
					writer.WriteHeader(404)
				}
			}))
			test.Cleanup(controller.Close)
			kind := scenario.kind
			if kind == "" {
				kind = "mihomo"
			}
			requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Kind: kind, Url: controller.URL}, "", 204)
			if scenario.settings != nil {
				requestWorkspace(test, dashboard, "PATCH", "/settings", scenario.settings, "", 204)
			}
			response := requestWorkspace(test, dashboard, "POST", "/backends/primary/core", CoreRequest{Op: "patch", Body: &scenario.body}, "", scenario.wantStatus)
			mutex.Lock()
			actualCalls := slices.Clone(calls)
			mutex.Unlock()
			if !slices.Equal(actualCalls, scenario.wantCalls) {
				test.Errorf("upstream calls = %v, want %v", actualCalls, scenario.wantCalls)
			}
			if scenario.wantMode != "" {
				var result ProxyModePatchResult
				if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
					test.Fatal(err)
				}
				if result.Config["mode"] != scenario.wantMode || result.ConnectionCleanupFailed != scenario.wantWarning {
					test.Errorf("unexpected mode patch result: %+v", result)
				}
				if _, exposed := result.Config["secret"]; exposed {
					test.Error("mode patch exposed controller settings outside the public config fields")
				}
				if _, exposed := result.Config["ipv6"]; kind == "honk" && exposed {
					test.Error("Honk's static compatibility field was reported as a runtime setting")
				}
				if scenario.body["ipv6"] == true && result.Config["ipv6"] != true {
					test.Error("other runtime changes were lost when the mode was unchanged")
				}
				if scenario.wantModeList != nil {
					listed, _ := result.Config["mode-list"].([]any)
					if !slices.EqualFunc(listed, scenario.wantModeList, func(value any, name string) bool { return value == name }) {
						test.Errorf("unexpected mode list from PATCH: %v", listed)
					}
					configResponse := requestWorkspace(test, dashboard, "POST", "/backends/primary/core", CoreRequest{Op: "config"}, "", 200)
					var visible struct {
						ModeList []string `json:"mode-list"`
					}
					if json.Unmarshal(configResponse.Body.Bytes(), &visible) != nil || !slices.Equal(visible.ModeList, scenario.wantModeList) {
						test.Errorf("unexpected mode list from config: %s", configResponse.Body.String())
					}
				}
			}
		})
	}
}

type modeRequestBody struct {
	io.Reader
	started func()
}

func (body modeRequestBody) Read(content []byte) (int, error) {
	body.started()
	return body.Reader.Read(content)
}

func TestProxyModeRejectsBindingChangedWhileReceivingRequest(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	var visits atomic.Int32
	controller := http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		visits.Add(1)
		send(writer, 200, object{"mode": "rule"})
	})
	old, replacement := httptest.NewServer(controller), httptest.NewServer(controller)
	test.Cleanup(old.Close)
	test.Cleanup(replacement.Close)
	requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Kind: "mihomo", Url: old.URL}, "", 204)
	requestWorkspace(test, dashboard, "PATCH", "/settings", object{"auto_close_connection_on_mode_change": true}, "", 204)

	reader, writer := io.Pipe()
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()
	started := make(chan struct{})
	request := newPanelRequest("POST", "http://localhost/api/backends/primary/core", modeRequestBody{
		Reader: reader, started: sync.OnceFunc(func() { close(started) }),
	})
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		response := httptest.NewRecorder()
		dashboard.routes().ServeHTTP(response, request)
		result <- response
	}()
	awaitStreamTest(test, "mode operation capturing its source", started)
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", BackendInput{Kind: "mihomo", Url: replacement.URL, Secret: new("")}, "", 204)
	_, err := io.Copy(writer, strings.NewReader(`{"op":"patch","body":{"mode":"global"}}`))
	_ = writer.Close()
	if err != nil {
		test.Fatal(err)
	}
	requireSourceConflict(test, awaitStreamTest(test, "mode source conflict", result), old.URL, replacement.URL)
	if visits.Load() != 0 {
		test.Fatal("mode request reached a controller across a binding change")
	}
}

func TestRefindRuntimeConfigCapabilities(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	var reads, writes atomic.Int32
	controller := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			writes.Add(1)
			writer.WriteHeader(204)
			return
		}
		reads.Add(1)
		send(writer, 200, object{
			"mode": "Rule", "mode-list": []string{"Rule", "Global", "Direct"}, "log-level": "warn",
			"ipv6": false, "allow-lan": true, "bind-address": "*", "mixed-port": 0, "tun": object{"enable": false},
		})
	}))
	test.Cleanup(controller.Close)
	requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Kind: "refind", Url: controller.URL}, "", 204)

	response := requestWorkspace(test, dashboard, "POST", "/backends/primary/core", CoreRequest{Op: "config"}, "", 200)
	var config object
	if err := json.Unmarshal(response.Body.Bytes(), &config); err != nil {
		test.Fatal(err)
	}
	if len(config) != 3 || config["mode"] != "Rule" || config["log-level"] != "warn" || config["mode-list"] == nil {
		test.Errorf("unexpected public Refind config: %v", config)
	}
	response = requestWorkspace(test, dashboard, "GET", "/backends/primary/tun", nil, "", 200)
	var tun TunStatus
	if json.Unmarshal(response.Body.Bytes(), &tun) != nil || tun.Enabled || tun.SettingsAvailable || tun.Availability != TunUnknown {
		test.Errorf("unexpected Refind TUN status: %s", response.Body.String())
	}

	for _, body := range []object{
		{"log-level": "info"}, {"ipv6": true}, {"allow-lan": false}, {"mixed-port": 7890},
		{"mode": "global", "log-level": "debug"}, {"mode": false}, {"tun": object{"enable": true}},
	} {
		requestWorkspace(test, dashboard, "POST", "/backends/primary/core", CoreRequest{Op: "patch", Body: &body}, "", 422)
	}
	requestWorkspace(test, dashboard, "PUT", "/backends/primary/tun", object{"enable": true}, "", 422)
	if reads.Load() != 2 || writes.Load() != 0 {
		test.Errorf("unsupported runtime mutations reached Refind: reads=%d, writes=%d", reads.Load(), writes.Load())
	}
}
