package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func inventorySource(test *testing.T, dashboard *app, id string) string {
	test.Helper()
	var records []Backend
	response := requestWorkspace(test, dashboard, "GET", "/backends", nil, "", http.StatusOK)
	if err := json.Unmarshal(response.Body.Bytes(), &records); err != nil {
		test.Fatal(err)
	}
	for _, record := range records {
		if record.Id == id && record.SourceVersion != "" {
			return record.SourceVersion
		}
	}
	test.Fatalf("no sourceVersion for %q", id)
	return ""
}

func TestBackendSourceVersionPersistenceAndRotation(test *testing.T) {
	cleanWorkspace(test)
	db, err := sql.Open("sqlite", filepath.Join(os.Getenv("HOPRISM_DATA"), "hoprism.db"))
	if err != nil {
		test.Fatal(err)
	}
	secret := "old-credential-fixture"
	input := BackendInput{Name: "Lab", Kind: "mihomo", Url: "http://old.example.test", Secret: &secret}
	legacy, _ := json.Marshal(input)
	_, err = db.Exec(`CREATE TABLE backends(id TEXT PRIMARY KEY,input TEXT NOT NULL); INSERT INTO backends VALUES('primary',?),('other',?)`, legacy, legacy)
	_ = db.Close()
	if err != nil {
		test.Fatal(err)
	}
	dashboard := bootWorkspace(test)
	version := inventorySource(test, dashboard, "primary")
	other := inventorySource(test, dashboard, "other")
	if version == other {
		test.Fatal("identical legacy records shared an identity")
	}
	seen := map[string]bool{version: true, other: true}
	edit := func(rotates bool) {
		test.Helper()
		requestWorkspace(test, dashboard, "PUT", "/backends/primary", input, "", 204)
		current := inventorySource(test, dashboard, "primary")
		if (rotates && seen[current]) || (!rotates && current != version) {
			test.Fatal("unexpected source identity reuse or rotation")
		}
		seen[current], version = true, current
	}
	input.Name, input.Url, input.Secret = "Renamed", "http://OLD.example.test:80/", nil
	edit(false)
	input.Url, input.Secret = "http://new.example.test", &secret
	edit(true)
	input.Kind = "dae"
	edit(true)
	username := "fixture-account"
	input.Username = &username
	edit(true)
	secret = "new-credential-fixture"
	edit(true)
	edit(false)
	body := requestWorkspace(test, dashboard, "GET", "/backends", nil, "", 200).Body.String()
	for _, private := range []string{input.Url, username, secret, "old.example.test", "old-credential-fixture"} {
		if strings.Contains(body, private) {
			test.Fatal("public inventory disclosed private source information")
		}
	}
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", object{"name": "forged", "url": input.Url, "kind": input.Kind, "sourceVersion": version}, "", 400)
	_ = dashboard.close()
	dashboard = bootWorkspace(test)
	if inventorySource(test, dashboard, "primary") != version || inventorySource(test, dashboard, "other") != other {
		test.Fatal("restart changed a migrated or edited source")
	}
	requestWorkspace(test, dashboard, "DELETE", "/backends/primary", nil, "", 204)
	requestWorkspace(test, dashboard, "POST", "/backends", input, "", 204)
	if seen[inventorySource(test, dashboard, "primary")] {
		test.Fatal("re-creating a deleted backend revived a previous source")
	}
}

func sourceRequest(test *testing.T, handler http.Handler, method, path string, data any, version string) *httptest.ResponseRecorder {
	test.Helper()
	var body bytes.Buffer
	if data != nil {
		if err := json.NewEncoder(&body).Encode(data); err != nil {
			test.Fatal(err)
		}
	}
	request := newPanelRequest(method, "http://localhost/api/backends"+path, &body)
	if strings.Contains(path, "/revisions/") {
		request.Header.Set("X-Hoprism-Revision", "previous-revision")
	}
	if version != "" {
		request.Header.Set("X-Hoprism-Source", version)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func requireSourceConflict(test *testing.T, response *httptest.ResponseRecorder, private ...string) {
	test.Helper()
	var problem Problem
	if response.Code != 409 || json.Unmarshal(response.Body.Bytes(), &problem) != nil || problem.Controller == nil || problem.Controller.Reason != CoreSourceChanged || problem.Controller.Status != nil {
		test.Fatalf("expected local source conflict, received %d %s", response.Code, response.Body.String())
	}
	for _, field := range private {
		if strings.Contains(response.Body.String(), field) {
			test.Fatal("source conflict disclosed configuration data")
		}
	}
}

func TestSourceGuardPinsOperationsToCapturedController(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	started, release := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	original := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != "DELETE" || request.URL.Path != "/connections/foo" || request.Header.Get("X-Hoprism-Source") != "" {
			test.Error("incorrect upstream control request")
		}
		close(started)
		select {
		case <-release:
		case <-request.Context().Done():
		}
		writer.WriteHeader(204)
	}))
	test.Cleanup(original.Close)
	defer unblock()
	var visits atomic.Int32
	replacement := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		visits.Add(1)
		if request.Header.Get("X-Hoprism-Source") != "" {
			test.Error("management precondition leaked to the controller")
		}
		if request.URL.Path == "/proxies/group" {
			writer.WriteHeader(http.StatusConflict)
		} else {
			send(writer, 200, object{"version": "fixture"})
		}
	}))
	test.Cleanup(replacement.Close)
	input := BackendInput{Name: "Lab", Kind: "mihomo", Url: original.URL}
	requestWorkspace(test, dashboard, "POST", "/backends", input, "", 204)
	old := inventorySource(test, dashboard, "primary")
	handler := dashboard.routes()
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		done <- sourceRequest(test, handler, "POST", "/primary/core", CoreRequest{Op: "close", Name: new("foo")}, old)
	}()
	awaitStreamTest(test, "in-flight operation reaching original controller", started)
	empty := ""
	input.Url, input.Secret = replacement.URL, &empty
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", input, "", 204)
	unblock()
	if response := awaitStreamTest(test, "original operation", done); response.Code != 200 {
		test.Fatalf("in-flight operation returned %d", response.Code)
	}
	assertChanged := func(response *httptest.ResponseRecorder) {
		test.Helper()
		requireSourceConflict(test, response, old, original.URL, replacement.URL)
	}
	for _, command := range []struct {
		method, path string
		data         any
	}{
		{"POST", "/core", CoreRequest{Op: "closeAll"}}, {"POST", "/core", CoreRequest{Op: "version"}},
		{"GET", "/tun", nil}, {"PUT", "/tun", object{"enable": true}},
		{"GET", "/runtime-profile", nil},
		{"POST", "/unlock", object{"name": "fixture"}}, {"PUT", "/state", object{}}, {"POST", "/revisions/example", object{}},
	} {
		assertChanged(sourceRequest(test, handler, command.method, "/primary"+command.path, command.data, old))
	}
	if visits.Load() != 0 {
		test.Fatal("a stale or in-flight operation reached the replacement")
	}
	current := inventorySource(test, dashboard, "primary")
	for _, expected := range []string{current, ""} {
		if response := sourceRequest(test, handler, "POST", "/primary/core", CoreRequest{Op: "version"}, expected); response.Code != 200 {
			test.Fatalf("current or legacy request returned %d", response.Code)
		}
	}
	native := sourceRequest(test, handler, "POST", "/primary/core", CoreRequest{Op: "select", Name: new("group")}, current)
	var nativeProblem Problem
	if native.Code != 409 || json.Unmarshal(native.Body.Bytes(), &nativeProblem) != nil || nativeProblem.Controller == nil || nativeProblem.Controller.Reason != CoreHTTP {
		test.Fatal("an upstream 409 was mistaken for a changed source")
	}
	requestWorkspace(test, dashboard, "DELETE", "/backends/primary", nil, "", 204)
	assertChanged(sourceRequest(test, handler, "POST", "/primary/core", CoreRequest{Op: "closeAll"}, current))
}

func TestGuardedBackendRecordConcurrentWrites(test *testing.T) {
	for _, includeDelete := range []bool{false, true} {
		test.Run(fmt.Sprintf("delete=%t", includeDelete), func(test *testing.T) {
			cleanWorkspace(test)
			dashboard := bootWorkspace(test)
			handler := dashboard.routes()
			requestWorkspace(test, dashboard, "POST", "/backends", BackendInput{Kind: "mihomo", Url: "http://fixture.invalid/original"}, "", 204)
			old := inventorySource(test, dashboard, "primary")
			type outcome struct {
				method   string
				input    BackendInput
				response *httptest.ResponseRecorder
			}
			const writers = 16
			started := make(chan struct{}, writers)
			results := make(chan outcome, writers)
			dashboard.applyMu.Lock()
			for index := range writers {
				go func() {
					method := "PUT"
					if includeDelete && index%2 == 0 {
						method = "DELETE"
					}
					input := BackendInput{Kind: "mihomo", Url: fmt.Sprintf("http://fixture.invalid/%d", index), Secret: new("")}
					started <- struct{}{}
					results <- outcome{method, input, sourceRequest(test, handler, method, "/primary", input, old)}
				}()
			}
			for range writers {
				<-started
			}
			dashboard.applyMu.Unlock()
			var winner *outcome
			for range writers {
				result := awaitStreamTest(test, "competing backend writes", results)
				if result.response.Code == 204 {
					if winner != nil {
						test.Fatal("more than one writer changed the same source")
					}
					winner = &result
				} else {
					requireSourceConflict(test, result.response, old)
				}
			}
			if winner == nil {
				test.Fatal("no writer committed")
			}
			record, err := dashboard.endpoint("primary")
			if winner.method == "DELETE" {
				if !errors.Is(err, sql.ErrNoRows) {
					test.Fatal("deleted source was recreated")
				}
			} else if err != nil || record.URL != winner.input.Url || record.SourceVersion == old {
				test.Fatal("a losing editor changed the saved record")
			}
			requireSourceConflict(test, sourceRequest(test, handler, "DELETE", "/primary", nil, old), old)
		})
	}
}

func TestExistingBackendProbeAndLegacyForms(test *testing.T) {
	for _, probe := range []string{"draft", "saved"} {
		test.Run(probe, func(test *testing.T) { testExistingBackendProbe(test, probe == "saved") })
	}
}

func testExistingBackendProbe(test *testing.T, saved bool) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	handler := dashboard.routes()
	started, release := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	original := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/version" || request.Header.Get("Authorization") != "Bearer first-fixture" || request.Header.Get("X-Hoprism-Source") != "" {
			test.Error("original probe used unexpected path or credentials")
		}
		close(started)
		select {
		case <-release:
		case <-request.Context().Done():
		}
		send(writer, 200, object{"version": "old"})
	}))
	test.Cleanup(original.Close)
	var visits atomic.Int32
	replacement := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		visits.Add(1)
		if request.URL.Path != "/version" || request.Header.Get("Authorization") != "Bearer next-fixture" || request.Header.Get("X-Hoprism-Source") != "" {
			test.Error("replacement probe used unexpected path or credentials")
		}
		send(writer, 200, object{"version": "replacement"})
	}))
	test.Cleanup(replacement.Close)
	oldInput := BackendInput{Name: "First", Kind: "mihomo", Url: original.URL, Secret: new("first-fixture")}
	requestWorkspace(test, dashboard, "POST", "/backends", oldInput, "", 204)
	old := inventorySource(test, dashboard, "primary")
	oldInput.Secret = nil
	pending := make(chan *httptest.ResponseRecorder, 1)
	probe := func(draft BackendInput, version string) *httptest.ResponseRecorder {
		if saved {
			return sourceRequest(test, handler, "POST", "/probe?id=primary", nil, version)
		}
		return sourceRequest(test, handler, "POST", "/probe?id=primary", draft, version)
	}
	go func() { pending <- probe(oldInput, old) }()
	awaitStreamTest(test, "original probe to start", started)
	next := BackendInput{Name: "Next", Kind: "mihomo", Url: replacement.URL, Secret: new("next-fixture")}
	edited := make(chan *httptest.ResponseRecorder, 1)
	go func() { edited <- sourceRequest(test, handler, "PUT", "/primary", next, old) }()
	if saved := awaitStreamTest(test, "edit to complete while probe is waiting", edited); saved.Code != 204 {
		test.Fatalf("current editor returned %d", saved.Code)
	}
	current := inventorySource(test, dashboard, "primary")
	unblock()
	requireSourceConflict(test, awaitStreamTest(test, "old probe to finish", pending), old, original.URL)
	requireSourceConflict(test, probe(next, old), old, replacement.URL)
	for _, operation := range []struct{ method, path string }{
		{"GET", "/primary"}, {"PUT", "/primary"}, {"DELETE", "/primary"}, {"POST", "/probe?id=primary"},
	} {
		requireSourceConflict(test, sourceRequest(test, handler, operation.method, operation.path, next, old), old, replacement.URL, *next.Secret)
	}
	if visits.Load() != 0 {
		test.Fatal("a stale probe contacted the replacement")
	}
	if response := sourceRequest(test, handler, "POST", "/probe", next, old); response.Code != 400 || visits.Load() != 0 {
		test.Fatal("a source precondition without a saved record was ignored")
	}
	if response := sourceRequest(test, handler, "POST", "/probe", nil, ""); response.Code != 400 {
		test.Fatalf("an empty new connection probe returned %d", response.Code)
	}
	if response := sourceRequest(test, handler, "POST", "/probe", next, ""); response.Code != 200 {
		test.Fatalf("new connection probe returned %d", response.Code)
	}
	next.Secret = nil
	for _, expected := range []string{current, ""} {
		if response := probe(next, expected); response.Code != 200 || !strings.Contains(response.Body.String(), `"version":"replacement"`) {
			test.Fatalf("current or legacy probe returned %d", response.Code)
		}
		if response := sourceRequest(test, handler, "GET", "/primary", nil, expected); response.Code != 200 || strings.Contains(response.Body.String(), "next-fixture") {
			test.Fatal("current or legacy editor could not read the public details")
		}
		next.Name += "-renamed"
		if response := sourceRequest(test, handler, "PUT", "/primary", next, expected); response.Code != 204 || inventorySource(test, dashboard, "primary") != current {
			test.Fatal("current or legacy rename did not preserve the source")
		}
	}
	if visits.Load() != 3 {
		test.Fatalf("replacement received %d probes, want 3", visits.Load())
	}
	requestWorkspace(test, dashboard, "DELETE", "/backends/primary", nil, "", 204)
	requireSourceConflict(test, sourceRequest(test, handler, "POST", "/probe?id=primary", next, current), current)
	requireSourceConflict(test, sourceRequest(test, handler, "DELETE", "/primary", nil, current), current)
	requestWorkspace(test, dashboard, "DELETE", "/backends/primary", nil, "", 204)
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", next, "", 400)
	requestWorkspace(test, dashboard, "POST", "/backends/probe?id=primary", next, "", 400)
}

func TestVersionedStreamLifecycle(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	source := newStreamTestSource(test)
	input := BackendInput{Name: "Lab", Kind: "mihomo", Url: source.ep.URL}
	requestWorkspace(test, dashboard, "POST", "/backends", input, "", 204)
	panel := httptest.NewServer(dashboard.routes())
	test.Cleanup(panel.Close)
	base := "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/primary/stream/"
	ctx, cancel := context.WithTimeout(test.Context(), 8*time.Second)
	defer cancel()
	open := func(topic, version string) *websocket.Conn {
		test.Helper()
		socket, _, err := websocket.Dial(ctx, base+topic+"?sourceVersion="+version, nil)
		if err != nil {
			test.Fatal("versioned client did not receive a WebSocket upgrade:", err)
		}
		test.Cleanup(func() { _ = socket.CloseNow() })
		return socket
	}
	read := func(socket *websocket.Conn, expected []byte) {
		test.Helper()
		_, data, err := socket.Read(ctx)
		if err != nil || !bytes.Equal(data, expected) {
			test.Fatalf("socket did not receive current frame: %v", err)
		}
	}
	closed := func(socket *websocket.Conn, expected websocket.StatusCode) {
		test.Helper()
		_, _, err := socket.Read(ctx)
		if websocket.CloseStatus(err) != expected {
			test.Fatalf("close status %d, want %d", websocket.CloseStatus(err), expected)
		}
	}
	old := inventorySource(test, dashboard, "primary")
	socket := open("connections", old)
	peer := awaitStreamTest(test, "original source connection", source.joins)
	input.Name = "Renamed"
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", input, "", 204)
	frame := []byte(`{"connections":[]}`)
	peer.send(test, frame)
	read(socket, frame)
	_ = peer.socket.CloseNow()
	closed(socket, websocket.StatusTryAgainLater)
	socket = open("connections", old)
	peer = awaitStreamTest(test, "same source after temporary break", source.joins)
	peer.send(test, frame)
	read(socket, frame)
	var contacts atomic.Int32
	incompatible := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		contacts.Add(1)
		w.WriteHeader(503)
	}))
	test.Cleanup(incompatible.Close)
	empty := ""
	input.Url, input.Kind, input.Secret = incompatible.URL, "dae", &empty
	requestWorkspace(test, dashboard, "PUT", "/backends/primary", input, "", 204)
	closed(socket, sourceChangedClose)
	for _, topic := range []string{"connections", "logs"} {
		closed(open(topic, old), sourceChangedClose)
	}
	requestWorkspace(test, dashboard, "DELETE", "/backends/primary", nil, "", 204)
	closed(open("connections", old), sourceChangedClose)
	input.Url, input.Kind = source.ep.URL, "mihomo"
	requestWorkspace(test, dashboard, "POST", "/backends", input, "", 204)
	closed(open("connections", old), sourceChangedClose)
	current := inventorySource(test, dashboard, "primary")
	fresh := open("connections", current)
	peer = awaitStreamTest(test, "recreated source", source.joins)
	peer.send(test, frame)
	read(fresh, frame)
	if contacts.Load() != 0 || source.visits.Load() != 3 {
		test.Fatal("obsolete reconnect contacted a replacement controller")
	}
}

func TestVersionedDaeLoginDuringSourceRecreation(test *testing.T) {
	cleanWorkspace(test)
	dashboard := bootWorkspace(test)
	blocked, release := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	var logins, subscriptions atomic.Int32
	core := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api":
			send(writer, 200, object{"auth": object{"mode": "password"}})
		case "/api/v1/auth/login":
			number := logins.Add(1)
			if number == 1 {
				close(blocked)
				select {
				case <-release:
				case <-request.Context().Done():
					return
				}
			}
			send(writer, 200, object{"token": fmt.Sprintf("fixture-%d", number), "expires_at": time.Now().Add(time.Hour)})
		case "/api/v1/capabilities":
			if request.Header.Get("Authorization") == "Bearer fixture-1" {
				writer.WriteHeader(503)
				return
			}
			send(writer, 200, object{"resources": object{"logs": object{"available": true}}})
		case "/api/v1/logs":
			subscriptions.Add(1)
			writer.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(writer, "event: log\ndata: {\"source\":\"recreated\"}\n\n")
			writer.(http.Flusher).Flush()
			<-request.Context().Done()
		default:
			http.NotFound(writer, request)
		}
	}))
	test.Cleanup(core.Close)
	secret, user := "fixture-password", "fixture-user"
	input := BackendInput{Name: "Lab", Kind: "dae", Url: core.URL, Secret: &secret, Username: &user}
	requestWorkspace(test, dashboard, "POST", "/backends", input, "", 204)
	panel := httptest.NewServer(dashboard.routes())
	test.Cleanup(panel.Close)
	url := "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/primary/stream/logs?sourceVersion="
	read := func(version string) (string, error) {
		ctx, cancel := context.WithTimeout(test.Context(), 4*time.Second)
		defer cancel()
		socket, _, err := websocket.Dial(ctx, url+version, nil)
		if err != nil {
			return "", err
		}
		defer func() { _ = socket.CloseNow() }()
		_, raw, err := socket.Read(ctx)
		return string(raw), err
	}
	old := inventorySource(test, dashboard, "primary")
	pending := make(chan error, 1)
	go func() {
		_, err := read(old)
		pending <- err
	}()
	awaitStreamTest(test, "previous source login to start", blocked)
	requestWorkspace(test, dashboard, "DELETE", "/backends/primary", nil, "", 204)
	requestWorkspace(test, dashboard, "POST", "/backends", input, "", 204)
	current := inventorySource(test, dashboard, "primary")
	if raw, err := read(current); err != nil || !strings.Contains(raw, `"source":"recreated"`) {
		test.Fatalf("recreated source could not subscribe while the previous login was pending: %v", err)
	}
	unblock()
	if err := awaitStreamTest(test, "obsolete admission to close", pending); websocket.CloseStatus(err) != sourceChangedClose {
		test.Fatalf("stale capability failure did not upgrade and close with 4009: %v", err)
	}
	if logins.Load() != 2 || subscriptions.Load() != 1 {
		test.Fatalf("got %d logins and %d subscriptions", logins.Load(), subscriptions.Load())
	}
}
