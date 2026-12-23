package server

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestTunSettingsCapabilityByBackendKind(test *testing.T) {
	for _, kind := range []string{"smart", "refind"} {
		test.Run(kind, func(test *testing.T) {
			fields := object{"enable": false, "stack": "System", "device": "tun0", "auto-route": false, "auto-detect-interface": false, "mtu": 1400.0}
			var writes atomic.Int32
			var mutex sync.Mutex
			core := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				mutex.Lock()
				defer mutex.Unlock()
				switch {
				case request.URL.Path == "/configs" && request.Method == http.MethodGet:
					send(writer, 200, object{"tun": fields})
				case request.URL.Path == "/configs" && request.Method == http.MethodPatch:
					writes.Add(1)
					var patch struct{ Tun object }
					if json.NewDecoder(request.Body).Decode(&patch) != nil || !reflect.DeepEqual(patch.Tun, object{"enable": false, "mtu": 1420.0}) {
						test.Errorf("unexpected TUN patch: %v", patch.Tun)
						writer.WriteHeader(400)
						return
					}
					maps.Copy(fields, patch.Tun)
					writer.WriteHeader(204)
				default:
					http.NotFound(writer, request)
				}
			}))
			defer core.Close()
			cleanWorkspace(test)
			dashboard := bootWorkspace(test)
			requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Kind: kind, Url: core.URL}, "", 204)
			var backends []Backend
			if err := json.Unmarshal(requestWorkspace(test, dashboard, "GET", "/backends", nil, "", 200).Body.Bytes(), &backends); err != nil || len(backends) != 1 {
				test.Fatalf("could not resolve %s fixture: %v %v", kind, backends, err)
			}
			path := "/backends/" + backends[0].Id + "/tun"
			var status TunStatus
			if err := json.Unmarshal(requestWorkspace(test, dashboard, "GET", path, nil, "", 200).Body.Bytes(), &status); err != nil || status.SettingsAvailable != (kind == "smart") {
				test.Fatalf("unexpected %s TUN capabilities: %+v %v", kind, status, err)
			}
			if kind == "refind" {
				requestWorkspace(test, dashboard, "GET", path+"/settings", nil, "", 422)
				requestWorkspace(test, dashboard, "PATCH", path+"/settings", object{"revision": "test", "changes": object{"mtu": 1420}}, "", 422)
				if writes.Load() != 0 {
					test.Fatal("Refind received a Mihomo parameter write")
				}
				return
			}
			var before, after TunSettings
			if err := json.Unmarshal(requestWorkspace(test, dashboard, "GET", path+"/settings", nil, "", 200).Body.Bytes(), &before); err != nil {
				test.Fatal(err)
			}
			change := object{"revision": before.Revision, "changes": object{"mtu": 1420}}
			if err := json.Unmarshal(requestWorkspace(test, dashboard, "PATCH", path+"/settings", change, "", 200).Body.Bytes(), &after); err != nil {
				test.Fatal(err)
			}
			if before.Enabled || after.Enabled || ptr(before.Fields.Mtu) != 1400 || ptr(after.Fields.Mtu) != 1420 || before.Revision == after.Revision || writes.Load() != 1 {
				test.Fatalf("Smart edit did not preserve disabled TUN and confirm the update: before=%+v after=%+v writes=%d", before, after, writes.Load())
			}
		})
	}
}

func TestTunSettingsApplyToObservedInstance(test *testing.T) {
	initial := object{"enable": false, "stack": "System", "device": "tun0", "auto-route": false, "auto-detect-interface": false, "dns-mode": "", "udp-timeout": 30.0}
	state := maps.Clone(initial)
	var mutex sync.Mutex
	var writes []object
	var failure string
	var dashboard *app
	core := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		mutex.Lock()
		defer mutex.Unlock()
		if request.URL.Path != "/configs" {
			http.NotFound(writer, request)
			return
		}
		if request.Method == http.MethodGet {
			send(writer, 200, object{"tun": state})
			return
		}
		var patch struct{ Tun object }
		if request.Method != http.MethodPatch || json.NewDecoder(request.Body).Decode(&patch) != nil {
			writer.WriteHeader(400)
			return
		}
		if !dashboard.bindings.TryLock() {
			test.Error("network I/O held the global binding lock")
		} else {
			dashboard.bindings.Unlock()
		}
		if guard := dashboard.forBackend("primary").applyMu; guard.TryLock() {
			guard.Unlock()
			test.Error("TUN writes must serialize against edits to the same backend")
		}
		writes = append(writes, patch.Tun)
		if failure != "ignored" {
			maps.Copy(state, patch.Tun)
		}
		switch failure {
		case "stopped":
			state["enable"] = false
		case "interrupted":
			conn, _, err := writer.(http.Hijacker).Hijack()
			if err != nil {
				test.Error(err)
			} else {
				_ = conn.Close()
			}
			return
		}
		writer.WriteHeader(204)
	}))
	defer core.Close()
	dashboard = isolatedApp(test, core.URL)
	const path = "/backends/primary/tun/settings"
	read := func() TunSettings {
		test.Helper()
		reply := requestWorkspace(test, dashboard, "GET", path, nil, "", 200)
		var observed TunSettings
		if err := json.Unmarshal(reply.Body.Bytes(), &observed); err != nil {
			test.Fatal(err)
		}
		return observed
	}
	edit := func(revision string, changes object, status int) string {
		test.Helper()
		return requestWorkspace(test, dashboard, "PATCH", path, object{"revision": revision, "changes": changes}, "", status).Body.String()
	}
	mutate := func(action func()) { mutex.Lock(); defer mutex.Unlock(); action() }
	snapshotWrites := func() []object {
		mutex.Lock()
		defer mutex.Unlock()
		return slices.Clone(writes)
	}

	start := read()
	if start.Enabled || start.Revision == "" || ptr(start.Fields.Stack) != "system" || start.Fields.Mtu == nil || start.Fields.DnsHijack == nil || *start.Fields.DnsHijack == nil {
		test.Fatalf("missing effective defaults: %#v", start)
	}
	for _, bad := range []object{{"device": "invalid\nname"}, {"auto-redirect": true}, {"mtu": 65536}, {"stack": "other"}, {"dns-mode": "other"},
		{"route-exclude-address": []string{"::1"}}, {"dns-hijack": []string{"https://example.com/query"}}} {
		edit(start.Revision, bad, 422)
	}
	edit(start.Revision, object{"enable": true}, 400)
	edit(start.Revision, object{}, 400)
	if len(snapshotWrites()) != 0 {
		test.Fatal("invalid TUN parameters reached controller")
	}
	edit(start.Revision, object{"mtu": 1400}, 200)
	if got := snapshotWrites(); !reflect.DeepEqual(got, []object{{"enable": false, "mtu": 1400.0}}) {
		test.Fatalf("wrote unrelated fields: %v", got)
	}
	edit(start.Revision, object{"mtu": 1500}, 409)
	readBeforeSwitch := read()
	mutate(func() { state["enable"] = true })
	edit(readBeforeSwitch.Revision, object{"mtu": 1480}, 409)
	if len(snapshotWrites()) != 1 {
		test.Fatal("outdated settings reached controller")
	}
	before := read()
	edit(before.Revision, object{"dns-hijack": []string{"tcp://any:53", "any:53"}, "route-exclude-address": []string{"fd00::/8", "10.0.0.0/8"}}, 200)
	got := read()
	if recorded := snapshotWrites(); !got.Enabled || !reflect.DeepEqual(ptr(got.Fields.DnsHijack), []string{"any:53", "tcp://any:53"}) || len(recorded) != 2 || recorded[1]["enable"] != true || len(recorded[1]) != 3 {
		test.Fatal("lost enable or sorted addresses", got, recorded)
	}
	mutate(func() { failure = "ignored" })
	edit(got.Revision, object{"mtu": 1800}, 409)
	mutate(func() { failure = "stopped" })
	edit(got.Revision, object{"mtu": 1800}, 409)
	mutate(func() { failure = "interrupted" })
	result := edit(read().Revision, object{"mtu": 1600}, 502)
	if recorded := snapshotWrites(); !strings.Contains(result, "待确认") || len(recorded) != 5 || ptr(read().Fields.Mtu) != 1600 {
		test.Fatal("ambiguous write was repeated or reported as confirmed", result, recorded)
	}
	mutate(func() { delete(state, "dns-mode") })
	edit(read().Revision, object{"dns-mode": "hijack"}, 422)
	mutate(func() { state = object{"enable": false} })
	requestWorkspace(test, dashboard, "GET", path, nil, "", 422)
	if strings.Contains(requestWorkspace(test, dashboard, "GET", "/backends/primary/tun", nil, "", 200).Body.String(), `"settingsAvailable":true`) {
		test.Fatal("toggle-only controller advertised parameter editing")
	}
}

func TestObservedTunParametersTravelWithConfirmedConfig(test *testing.T) {
	live := coreObservation{General: object{"tun": false}, Tun: object{"enable": false, "stack": "system", "mtu": 1400.0, "route-exclude-address": []any{"10.0.0.0/8", "fd00::/8"}}}
	live.identify()
	initialIdentity, initialVersion := live.configProof, live.runtimeProof
	live.General["tun"], live.Tun["enable"], live.Tun["mtu"] = true, true, 1420.0
	live.identify()
	if !live.confirms(initialIdentity) || live.runtimeProof == initialVersion {
		test.Fatal("a runtime TUN edit must preserve configuration identity and invalidate stale edits")
	}
	boot := object{"tun": object{"enable": false, "mtu": 1400, "udp-timeout": 31}}
	if !live.applyRuntimeSettings(boot) || live.applyRuntimeSettings(boot) || obj(boot["tun"])["udp-timeout"] != 31 {
		test.Fatal("runtime overlay was not idempotent or changed an advanced source field", boot)
	}
	if err := compareCandidate(boot, live); err != nil {
		test.Fatal(err)
	}
	obj(boot["tun"])["mtu"] = 1300
	if err := compareCandidate(boot, live); err == nil {
		test.Fatal("confirmed a candidate with an incorrect MTU")
	}
}

func TestTunAutomaticDeviceReadback(test *testing.T) {
	observed := object{"enable": true, "device": "Meta"}
	if err := checkCandidateTun(object{"device": ""}, observed); err != nil {
		test.Fatalf("automatically assigned device was rejected: %v", err)
	}
	if err := checkCandidateTun(object{"device": "requested0"}, observed); err == nil {
		test.Fatal("an explicit device name must match exactly")
	}
	observed["enable"] = false
	if err := checkCandidateTun(object{"device": ""}, observed); err == nil {
		test.Fatal("a disabled kernel should report the saved device setting")
	}
}
