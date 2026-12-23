package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPreviewActivationAndRevisionAreReadOnlyAndRedacted(t *testing.T) {
	const baselineYAML = "mixed-port: 7890\nallow-lan: false\nmode: rule\nsecret: super-secret-key\nauthentication:\n  - alice:password123\ndns:\n  enable: true\n  nameserver:\n    - 223.5.5.5\nproxies:\n  - name: BaseNode\n    type: direct\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: [BaseNode]\nrules:\n  - MATCH,PROXY\n"

	var writeCount atomic.Int64
	var currentConfig = baselineYAML
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeCount.Add(1)
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/configs":
			send(w, 200, object{
				"mixed-port": 7890,
				"allow-lan":  false,
				"mode":       "rule",
				"log-level":  "info",
				"ipv6":       false,
			})
		case r.Method == http.MethodGet && r.URL.Path == "/proxies":
			if strings.Contains(currentConfig, "FeedNode") {
				send(w, 200, object{
					"proxies": object{
						"FeedNode":   object{"name": "FeedNode", "type": "direct"},
						"BackupNode": object{"name": "BackupNode", "type": "direct"},
						"PROXY":      object{"name": "PROXY", "type": "Selector", "all": []string{"FeedNode", "BackupNode"}, "now": "FeedNode"},
					},
				})
				return
			}
			send(w, 200, object{
				"proxies": object{
					"BaseNode": object{"name": "BaseNode", "type": "direct"},
					"PROXY":    object{"name": "PROXY", "type": "Selector", "all": []string{"BaseNode"}, "now": "BaseNode"},
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/rules":
			if strings.Contains(currentConfig, "example.com") {
				send(w, 200, object{"rules": []object{
					{"type": "Domain", "payload": "example.com", "proxy": "PROXY"},
					{"type": "Match", "payload": "", "proxy": "PROXY"},
				}})
				return
			}
			send(w, 200, object{"rules": []object{{"type": "Match", "payload": "", "proxy": "PROXY"}}})
		case r.Method == http.MethodPut && r.URL.Path == "/configs":
			var body struct {
				Payload string `json:"payload"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			currentConfig = body.Payload
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/proxies/"):
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	dashboard := isolatedApp(t, upstream.URL)
	router := dashboard.routes()

	ep, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := dashboard.saveProfile(t.Context(), "p1", ProfileInput{
		Name:    "Feed 1",
		Content: "proxies:\n  - name: FeedNode\n    type: direct\n  - name: BackupNode\n    type: direct\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: [FeedNode, BackupNode]\nrules:\n  - DOMAIN,example.com,PROXY\n  - MATCH,PROXY\n",
	}, false, "offline"); err != nil {
		t.Fatal(err)
	}

	readState := func() State {
		req := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/state", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET state failed: %d %s", rec.Code, rec.Body.String())
		}
		var s State
		_ = json.Unmarshal(rec.Body.Bytes(), &s)
		return s
	}

	state0 := readState()
	baseBody, _ := json.Marshal(map[string]string{"content": baselineYAML})
	reqBase := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/baseline", bytes.NewReader(baseBody))
	reqBase.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	reqBase.Header.Set("X-Hoprism-Revision", state0.Version)
	recBase := httptest.NewRecorder()
	router.ServeHTTP(recBase, reqBase)
	if recBase.Code != http.StatusNoContent {
		t.Fatalf("SaveBaseline failed: %d %s", recBase.Code, recBase.Body.String())
	}

	state1 := readState()
	previewBody, _ := json.Marshal(Activation{Profile: "p1", Group: "", Hops: []Hop{}, ExpectedVersion: state1.Version})
	reqPrev := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/state/preview", bytes.NewReader(previewBody))
	reqPrev.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	recPrev := httptest.NewRecorder()
	router.ServeHTTP(recPrev, reqPrev)
	if recPrev.Code != http.StatusOK {
		t.Fatalf("PreviewActivation failed: %d %s", recPrev.Code, recPrev.Body.String())
	}
	if writeCount.Load() != 0 {
		t.Fatalf("PreviewActivation issued %d write requests to controller, expected 0", writeCount.Load())
	}

	var prev PublicationPreview
	if err := json.Unmarshal(recPrev.Body.Bytes(), &prev); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(prev.CurrentYaml, "super-secret-key") || strings.Contains(prev.CandidateYaml, "password123") {
		t.Fatalf("preview leaked sensitive host credentials")
	}
	if prev.Summary.ProxiesDelta != 1 || prev.Summary.RulesDelta != 1 || prev.Summary.AddedLines == 0 {
		t.Fatalf("unexpected diff summary: %+v", prev.Summary)
	}
	if !strings.Contains(prev.UnifiedDiff, "+    - DOMAIN,example.com,PROXY") {
		t.Fatalf("expected added rule in unified diff:\n%s", prev.UnifiedDiff)
	}

	// Stale version must return 409
	staleBody, _ := json.Marshal(Activation{Profile: "p1", Group: "", Hops: []Hop{}, ExpectedVersion: "stale"})
	reqStale := newPanelRequest(http.MethodPost, "http://localhost/api/backends/primary/state/preview", bytes.NewReader(staleBody))
	reqStale.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	recStale := httptest.NewRecorder()
	router.ServeHTTP(recStale, reqStale)
	if recStale.Code != http.StatusConflict {
		t.Fatalf("expected 409 on stale revision, got %d", recStale.Code)
	}

	// Now actually activate p1 so a revision is stored, then test PreviewRevision
	reqAct := newPanelRequest(http.MethodPut, "http://localhost/api/backends/primary/state", bytes.NewReader(previewBody))
	reqAct.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	recAct := httptest.NewRecorder()
	router.ServeHTTP(recAct, reqAct)
	if recAct.Code != http.StatusOK {
		t.Fatalf("Activate failed: %d %s", recAct.Code, recAct.Body.String())
	}
	var state2 State
	_ = json.Unmarshal(recAct.Body.Bytes(), &state2)

	reqRevs := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/revisions", nil)
	recRevs := httptest.NewRecorder()
	router.ServeHTTP(recRevs, reqRevs)
	var revs []Revision
	_ = json.Unmarshal(recRevs.Body.Bytes(), &revs)
	if len(revs) != 1 {
		t.Fatalf("expected 1 revision, got %d", len(revs))
	}

	beforeWrites := writeCount.Load()
	reqRevPrev := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/primary/revisions/"+revs[0].Id+"/preview", nil)
	reqRevPrev.Header.Set("X-Hoprism-Source", ep.SourceVersion)
	reqRevPrev.Header.Set("X-Hoprism-Revision", state2.Version)
	recRevPrev := httptest.NewRecorder()
	router.ServeHTTP(recRevPrev, reqRevPrev)
	if recRevPrev.Code != http.StatusOK {
		t.Fatalf("PreviewRevision failed: %d %s", recRevPrev.Code, recRevPrev.Body.String())
	}
	if writeCount.Load() != beforeWrites {
		t.Fatalf("PreviewRevision issued write requests to controller")
	}
	var revPrev PublicationPreview
	_ = json.Unmarshal(recRevPrev.Body.Bytes(), &revPrev)
	if revPrev.Summary.ProxiesDelta != -1 || revPrev.Summary.RulesDelta != -1 {
		t.Fatalf("unexpected revision diff summary: %+v", revPrev.Summary)
	}
}
