package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestChainHopPreflightPreservesPublishedRoute(test *testing.T) {
	const baseline = `mode: rule
rules: ['MATCH,DIRECT']`
	const profile = `proxies:
  - {name: Entry, type: http, server: 127.0.0.1, port: 18081}
  - {name: Exit, type: http, server: 127.0.0.1, port: 18082}
  - {name: Local, type: direct}
  - {name: Block, type: reject}
  - {name: Resolver, type: dns}
  - {name: Retry, type: rematch, target-rematch-name: again}
proxy-groups: [{name: Pick, type: select, proxies: [Entry, Exit, DIRECT]}]
rules: ['MATCH,Pick']`
	base, err := readNative(baseline)
	if err != nil {
		test.Fatal(err)
	}
	fixture := &publicationFixture{document: base, identifier: "boot"}
	var mutations atomic.Int64
	core := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			mutations.Add(1)
		}
		fixture.serve(writer, request)
	}))
	defer core.Close()
	dashboard := isolatedApp(test, core.URL).forBackend("primary")
	endpoint, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	for id, content := range map[string]string{"main": profile, "external": `proxy-providers: {Feed: {type: inline, payload: [{name: Local, type: direct}]}}`, "native": strings.Replace(profile, "type: direct", "type: direct, dialer-proxy: Entry", 1)} {
		if _, err := dashboard.saveProfile(test.Context(), id, ProfileInput{Name: id, Content: content}, false, "configured"); err != nil {
			test.Fatal(err)
		}
	}
	inspect := func() publicationView {
		test.Helper()
		view, err := dashboard.inspect(test.Context(), endpoint)
		if err != nil {
			test.Fatal(err)
		}
		return view
	}
	raw, err := json.Marshal(object{"content": baseline})
	if err != nil {
		test.Fatal(err)
	}
	saved := httptest.NewRecorder()
	dashboard.SaveBaseline(saved, newPanelRequest("PUT", "/", strings.NewReader(string(raw))), endpoint.Id, SaveBaselineParams{XHoprismSource: endpoint.SourceVersion, XHoprismRevision: inspect().State.Version})
	if saved.Code != 204 {
		test.Fatal(saved.Body.String())
	}
	request := func(id, version string, hops ...Hop) *httptest.ResponseRecorder {
		test.Helper()
		return sourceRequest(test, dashboard.routes(), "PUT", "/primary/state", Activation{Profile: id, Group: "Pick", Hops: hops, ExpectedVersion: version}, endpoint.SourceVersion)
	}
	hop := func(name string) Hop { return Hop{Profile: "main", Node: name} }
	entry, exit := hop("Entry"), hop("Exit")
	if reply := request("main", inspect().State.Version, entry, exit); reply.Code != 200 {
		test.Fatalf("HTTP → HTTP: %d %s", reply.Code, reply.Body.String())
	}
	before, writes := inspect(), mutations.Load()
	preview := sourceRequest(test, dashboard.routes(), "GET", "/primary/runtime-profile", nil, endpoint.SourceVersion)
	var displayed string
	if preview.Code != 200 || json.Unmarshal(preview.Body.Bytes(), &displayed) != nil || !strings.Contains(displayed, "dialer-proxy:") {
		test.Fatal("the runtime viewer omitted the published chain")
	}
	for _, example := range []struct {
		id      string
		hops    []Hop
		message string
	}{
		{"main", []Hop{entry, hop("Local")}, "第 2 跳「Local」（direct）"},
		{"main", []Hop{entry, hop("Block"), exit}, "第 2 跳「Block」（reject）"},
		{"main", []Hop{entry, exit, hop("Resolver")}, "第 3 跳「Resolver」（dns）"},
		{"main", []Hop{entry, hop("Retry")}, "第 2 跳「Retry」（rematch）"},
		{"main", []Hop{entry, {Profile: "external", Node: "Feed / Local"}}, "第 2 跳「Feed / Local」（direct）"},
		{"native", nil, "「Local」（direct）"},
	} {
		reply := request(example.id, before.State.Version, example.hops...)
		if reply.Code != 422 || !strings.Contains(reply.Body.String(), example.message) || !strings.Contains(reply.Body.String(), "不支持 dialer-proxy") {
			test.Fatalf("%s: got %d %s", example.message, reply.Code, reply.Body.String())
		}
	}
	for _, builtin := range []string{"DIRECT", "REJECT", "REJECT-DROP", "COMPATIBLE", "PASS", "PASS-RULE"} {
		reply := request("main", before.State.Version, entry, hop(builtin))
		if reply.Code != 422 || !strings.Contains(reply.Body.String(), fmt.Sprintf("第 2 跳「%s」（内置策略）不支持 dialer-proxy", builtin)) {
			test.Fatalf("%s: got %d %s", builtin, reply.Code, reply.Body.String())
		}
	}
	after := inspect()
	if mutations.Load() != writes || after.State.Version != before.State.Version || after.State.SyncStatus != "in-sync" || !after.Artifact.equal(before.Artifact) || after.Uncertain != "" {
		test.Fatal("a locally rejected hop changed the remote controller or the confirmed publication")
	}
	if reply := request("main", after.State.Version, hop("Local"), exit); reply.Code != 200 {
		test.Fatalf("direct needs no dialer in entry position: %d %s", reply.Code, reply.Body.String())
	}
}

func TestRestorePublishedPreservesChainSelectionAfterBaselineRevert(test *testing.T) {
	const baseline = `mode: rule
proxy-groups: [{name: Pick, type: select, proxies: [DIRECT]}]
rules: ['MATCH,Pick']`
	const profile = `proxies:
  - {name: Entry, type: http, server: 127.0.0.1, port: 18081}
  - {name: Exit, type: http, server: 127.0.0.1, port: 18082}
proxy-groups: [{name: Pick, type: select, proxies: [Entry, Exit, DIRECT]}]
rules: ['MATCH,Pick']`
	base, err := readNative(baseline)
	if err != nil {
		test.Fatal(err)
	}
	fixture := &publicationFixture{document: copyMap(base), selections: map[string]string{"Pick": "DIRECT"}, identifier: "boot"}
	core := httptest.NewServer(http.HandlerFunc(fixture.serve))
	defer core.Close()
	dashboard := isolatedApp(test, core.URL).forBackend("primary")
	endpoint, err := dashboard.endpoint("primary")
	if err != nil {
		test.Fatal(err)
	}
	if _, err := dashboard.saveProfile(test.Context(), "main", ProfileInput{Name: "main", Content: profile}, false, "configured"); err != nil {
		test.Fatal(err)
	}
	inspect := func() publicationView {
		test.Helper()
		view, err := dashboard.inspect(test.Context(), endpoint)
		if err != nil {
			test.Fatal(err)
		}
		return view
	}
	raw, err := json.Marshal(object{"content": baseline})
	if err != nil {
		test.Fatal(err)
	}
	saved := httptest.NewRecorder()
	dashboard.SaveBaseline(saved, newPanelRequest("PUT", "/", strings.NewReader(string(raw))), endpoint.Id, SaveBaselineParams{XHoprismSource: endpoint.SourceVersion, XHoprismRevision: inspect().State.Version})
	if saved.Code != 204 {
		test.Fatal(saved.Body.String())
	}
	reply := sourceRequest(test, dashboard.routes(), "PUT", "/primary/state", Activation{
		Profile:         "main",
		Group:           "Pick",
		Hops:            []Hop{{Profile: "main", Node: "Entry"}, {Profile: "main", Node: "Exit"}},
		ExpectedVersion: inspect().State.Version,
	}, endpoint.SourceVersion)
	if reply.Code != 200 {
		test.Fatalf("chain publish failed: %d %s", reply.Code, reply.Body.String())
	}
	before := inspect()
	if got := before.Live.Proxies["Pick"].Now; got != "HP·2·Exit" {
		test.Fatalf("expected initial chain group Pick to select HP·2·Exit, got %q", got)
	}

	// Simulate an external core restart reverting to baseline where Pick=DIRECT.
	fixture.mu.Lock()
	fixture.document = copyMap(base)
	fixture.selections = map[string]string{"Pick": "DIRECT"}
	fixture.identifier = "restarted-chain"
	fixture.mu.Unlock()

	reverted := inspect()
	if reverted.State.SyncStatus != "drifted" || reverted.State.RevertedToBaseline == nil || !*reverted.State.RevertedToBaseline {
		test.Fatalf("expected reverted to baseline, got %+v", reverted.State)
	}
	restoreReq := newPanelRequest("POST", "http://localhost/api/backends/primary/state/restore", nil)
	restoreReq.Header.Set("X-Hoprism-Source", endpoint.SourceVersion)
	restoreReq.Header.Set("X-Hoprism-Revision", reverted.State.Version)
	recRestore := httptest.NewRecorder()
	dashboard.routes().ServeHTTP(recRestore, restoreReq)
	if recRestore.Code != 200 {
		test.Fatalf("state/restore failed: %d %s", recRestore.Code, recRestore.Body.String())
	}
	afterRestore := inspect()
	if got := afterRestore.Live.Proxies["Pick"].Now; got != "HP·2·Exit" {
		test.Fatalf("expected chain group Pick to be restored to HP·2·Exit, got %q", got)
	}
}
