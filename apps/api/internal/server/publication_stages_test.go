package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestPublicationStageFaultInjection(t *testing.T) {
	const baselineYAML = "mixed-port: 7890\nmode: rule\nproxies:\n  - name: BaseNode\n    type: direct\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: [BaseNode]\nrules:\n  - MATCH,PROXY\n"

	var putStatus atomic.Int32
	putStatus.Store(http.StatusBadRequest)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/configs":
			send(w, 200, object{"mixed-port": 7890, "mode": "rule"})
		case r.Method == http.MethodGet && r.URL.Path == "/proxies":
			send(w, 200, object{"proxies": object{
				"BaseNode": object{"name": "BaseNode", "type": "direct"},
				"PROXY":    object{"name": "PROXY", "type": "Selector", "all": []string{"BaseNode"}, "now": "BaseNode"},
			}})
		case r.Method == http.MethodGet && r.URL.Path == "/rules":
			send(w, 200, object{"rules": []object{{"type": "Match", "payload": "", "proxy": "PROXY"}}})
		case r.Method == http.MethodPut && r.URL.Path == "/configs":
			w.WriteHeader(int(putStatus.Load()))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.routes()
	ep, _ := dashboard.endpoint("primary")
	if _, err := dashboard.saveProfile(t.Context(), "p1", ProfileInput{
		Name:    "Feed",
		Content: "proxies:\n  - name: BaseNode\n    type: direct\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: [BaseNode]\nrules:\n  - MATCH,PROXY\n",
	}, false, "offline"); err != nil {
		t.Fatal(err)
	}

	readState := func() State {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/state", nil))
		var s State
		_ = json.Unmarshal(rec.Body.Bytes(), &s)
		return s
	}

	s0 := readState()
	baseBody, _ := json.Marshal(map[string]string{"content": baselineYAML})
	reqBase := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/baseline", bytes.NewReader(baseBody))
	reqBase.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	reqBase.Header.Set("X-Hoprism-Revision", s0.Version)
	recBase := httptest.NewRecorder()
	router.ServeHTTP(recBase, reqBase)
	if recBase.Code != http.StatusNoContent {
		t.Fatalf("SaveBaseline: %d", recBase.Code)
	}

	// Explicit 400 rejection must clean uncertain marker and leave syncStatus not unknown
	s1 := readState()
	actBody, _ := json.Marshal(Activation{Profile: "p1", Group: "", Hops: []Hop{}, ExpectedVersion: s1.Version})
	reqReject := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/state", bytes.NewReader(actBody))
	reqReject.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	recReject := httptest.NewRecorder()
	router.ServeHTTP(recReject, reqReject)
	if recReject.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on explicit core rejection, got %d", recReject.Code)
	}
	sAfterReject := readState()
	if sAfterReject.SyncStatus == "unknown" {
		t.Fatalf("uncertain marker remained after explicit 400 rejection")
	}

	// 500/502 ambiguity must retain uncertain marker and block auto-retry with 409
	putStatus.Store(http.StatusBadGateway)
	actBody2, _ := json.Marshal(Activation{Profile: "p1", Group: "", Hops: []Hop{}, ExpectedVersion: sAfterReject.Version})
	reqAmb := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/state", bytes.NewReader(actBody2))
	reqAmb.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	recAmb := httptest.NewRecorder()
	router.ServeHTTP(recAmb, reqAmb)
	if recAmb.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 on ambiguous failure, got %d", recAmb.Code)
	}
	sUnknown := readState()
	if sUnknown.SyncStatus != "unknown" {
		t.Fatalf("expected unknown syncStatus after ambiguous failure, got %q", sUnknown.SyncStatus)
	}
	actRetry, _ := json.Marshal(Activation{Profile: "p1", Group: "", Hops: []Hop{}, ExpectedVersion: sUnknown.Version})
	reqRetry := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/state", bytes.NewReader(actRetry))
	reqRetry.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	recRetry := httptest.NewRecorder()
	router.ServeHTTP(recRetry, reqRetry)
	if recRetry.Code != http.StatusConflict {
		t.Fatalf("expected 409 blocking retry while uncertain, got %d", recRetry.Code)
	}
}
