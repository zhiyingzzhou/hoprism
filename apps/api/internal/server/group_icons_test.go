package server

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"math/rand/v2"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func groupIconPNG(test *testing.T, seed uint64, size int) []byte {
	test.Helper()
	picture := image.NewNRGBA(image.Rect(0, 0, size, size))
	random := rand.New(rand.NewPCG(seed, 0))
	for offset := 0; offset < len(picture.Pix); offset += 4 {
		pixel := random.Uint32()
		picture.Pix[offset] = byte(pixel)
		picture.Pix[offset+1] = byte(pixel >> 8)
		picture.Pix[offset+2] = byte(pixel >> 16)
		picture.Pix[offset+3] = 255
	}
	var data bytes.Buffer
	if err := png.Encode(&data, picture); err != nil {
		test.Fatal(err)
	}
	return data.Bytes()
}

func groupIconPath(data []byte) string {
	return fmt.Sprintf("/api/group-icons/%x", sha256.Sum256(data))
}

func groupIconUploadRequest(test *testing.T, backend, group, settings, contentType string, data []byte) *http.Request {
	test.Helper()
	edit, err := json.Marshal(struct {
		BackendID string          `json:"backendId"`
		Group     string          `json:"group"`
		Settings  json.RawMessage `json:"settings"`
	}{backend, group, json.RawMessage(settings)})
	if err != nil {
		test.Fatal(err)
	}
	return groupIconFormRequest(test,
		groupIconFormPart{name: "edit", data: edit},
		groupIconFormPart{name: "file", filename: "icon.download", mediaType: contentType, data: data},
	)
}

type groupIconFormPart struct {
	name, filename, mediaType string
	data                      []byte
}

func groupIconFormRequest(test *testing.T, parts ...groupIconFormPart) *http.Request {
	test.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for _, part := range parts {
		disposition := fmt.Sprintf("form-data; name=%q", part.name)
		if part.filename != "" {
			disposition += fmt.Sprintf("; filename=%q", part.filename)
		}
		headers := textproto.MIMEHeader{"Content-Disposition": {disposition}}
		if part.mediaType != "" {
			headers.Set("Content-Type", part.mediaType)
		}
		writer, err := form.CreatePart(headers)
		if err != nil {
			test.Fatal(err)
		}
		if _, err := writer.Write(part.data); err != nil {
			test.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		test.Fatal(err)
	}
	request := newPanelRequest(http.MethodPatch, "http://localhost/api/settings", &body)
	request.Header.Set("Content-Type", form.FormDataContentType())
	return request
}

func groupIconRequest(method, path, body string) *http.Request {
	request := newPanelRequest(method, "http://localhost"+path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	return request
}

func groupIconResponse(test *testing.T, handler http.Handler, request *http.Request, status int) *httptest.ResponseRecorder {
	test.Helper()
	reply := httptest.NewRecorder()
	handler.ServeHTTP(reply, request)
	if reply.Code != status {
		test.Fatalf("%s %s returned %d, want %d: %.400s", request.Method, request.URL.Path, reply.Code, status, reply.Body.Bytes())
	}
	return reply
}

func expectGroupIcon(test *testing.T, handler http.Handler, path, contentType string, data []byte) *httptest.ResponseRecorder {
	test.Helper()
	reply := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, path, ""), http.StatusOK)
	if !bytes.Equal(reply.Body.Bytes(), data) || reply.Header().Get("Content-Type") != contentType {
		test.Fatalf("GET %s: body length %d (want %d), content type %q (want %q)", path, reply.Body.Len(), len(data), reply.Header().Get("Content-Type"), contentType)
	}
	return reply
}

func expectGroupIconCount(test *testing.T, database *sql.DB, count int) {
	test.Helper()
	var actual, blobs int
	if err := database.QueryRow(`SELECT count(*), count(*) FILTER (WHERE typeof(data)='blob') FROM group_icons`).Scan(&actual, &blobs); err != nil {
		test.Fatal(err)
	}
	if actual != count || blobs != count {
		test.Fatalf("found %d rows and %d blobs, want %d", actual, blobs, count)
	}
}

func registerGroupIconBackend(test *testing.T, handler http.Handler, name, url string) string {
	test.Helper()
	payload := fmt.Sprintf(`{"kind":"mihomo","name":%q,"url":%q}`, name, url)
	groupIconResponse(test, handler, groupIconRequest(http.MethodPost, "/api/backends", payload), http.StatusNoContent)
	reply := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/backends", ""), http.StatusOK)
	var backends []Backend
	if err := json.Unmarshal(reply.Body.Bytes(), &backends); err != nil {
		test.Fatal(err)
	}
	for _, backend := range backends {
		if backend.Name == name {
			return backend.Id
		}
	}
	test.Fatalf("backend %q was not registered", name)
	return ""
}

func TestGroupIconsStoreBinaryAndCollectUnreferencedContent(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	handler := dashboard.routes()
	first, second := groupIconPNG(test, 1, 95), groupIconPNG(test, 2, 95)
	for _, data := range [][]byte{first, second} {
		if len(data) < 26<<10 || len(data) > 28<<10 {
			test.Fatalf("PNG fixture should be around 27 KiB, got %d bytes", len(data))
		}
	}
	if base64.StdEncoding.EncodedLen(len(first))+base64.StdEncoding.EncodedLen(len(second)) <= 64<<10 {
		test.Fatal("fixtures should exceed the preference-document limit when encoded together")
	}
	firstPath, secondPath := groupIconPath(first), groupIconPath(second)
	secondary := registerGroupIconBackend(test, handler, "secondary", "http://127.0.0.1:2")
	groupIconResponse(test, handler, groupIconUploadRequest(test, "primary", "策略组", `{"proxyGroupIconSize":28,"proxyGroupIconMargin":6}`, "application/octet-stream", first), http.StatusNoContent)
	groupIconResponse(test, handler, groupIconUploadRequest(test, "primary", "Another group", `{}`, "image/png", second), http.StatusNoContent)
	groupIconResponse(test, handler, groupIconUploadRequest(test, secondary, "策略组", `{}`, "image/png", first), http.StatusNoContent)
	expectGroupIconCount(test, dashboard.db, 2)

	settings := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK)
	var metadata struct {
		ProxyGroupIcons      map[string]map[string]string
		ProxyGroupIconSize   int
		ProxyGroupIconMargin int
	}
	if err := json.Unmarshal(settings.Body.Bytes(), &metadata); err != nil {
		test.Fatal(err)
	}
	if settings.Body.Len() > 512 || metadata.ProxyGroupIconSize != 28 || metadata.ProxyGroupIconMargin != 6 ||
		metadata.ProxyGroupIcons["primary"]["策略组"] != firstPath || metadata.ProxyGroupIcons["primary"]["Another group"] != secondPath ||
		metadata.ProxyGroupIcons[secondary]["策略组"] != firstPath {
		test.Fatalf("unexpected preferences (%d bytes): %.400s", settings.Body.Len(), settings.Body.Bytes())
	}

	reply := expectGroupIcon(test, handler, firstPath, "image/png", first)
	expectGroupIcon(test, handler, secondPath, "image/png", second)
	etag := `"` + strings.TrimPrefix(firstPath, "/api/group-icons/") + `"`
	if reply.Header().Get("ETag") != etag ||
		reply.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" ||
		reply.Header().Get("X-Content-Type-Options") != "nosniff" {
		test.Fatalf("unexpected icon cache headers: %v", reply.Header())
	}
	conditional := groupIconRequest(http.MethodGet, firstPath, "")
	conditional.Header.Set("If-None-Match", etag)
	if reply := groupIconResponse(test, handler, conditional, http.StatusNotModified); reply.Body.Len() != 0 {
		test.Fatal("conditional GET returned image bytes")
	}
	groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/group-icons/"+strings.ToUpper(strings.TrimPrefix(firstPath, "/api/group-icons/")), ""), http.StatusNotFound)

	groupIconResponse(test, handler, groupIconRequest(http.MethodPatch, "/api/settings", `{"proxyGroupIcons":{"primary":{"策略组":null}}}`), http.StatusNoContent)
	expectGroupIcon(test, handler, firstPath, "image/png", first)
	groupIconResponse(test, handler, groupIconRequest(http.MethodDelete, "/api/backends/"+secondary, ""), http.StatusNoContent)
	groupIconResponse(test, handler, groupIconRequest(http.MethodGet, firstPath, ""), http.StatusNotFound)
	expectGroupIconCount(test, dashboard.db, 1)

	replacement := fmt.Sprintf(`{"proxyGroupIcons":{"primary":{"Existing":%q,"Remote":"https://images.example.test/icon.png"}}}`, secondPath)
	groupIconResponse(test, handler, groupIconRequest(http.MethodPut, "/api/settings", replacement), http.StatusNoContent)
	expectGroupIcon(test, handler, secondPath, "image/png", second)
	groupIconResponse(test, handler, groupIconRequest(http.MethodPut, "/api/settings", `{"theme":"dark"}`), http.StatusNoContent)
	groupIconResponse(test, handler, groupIconRequest(http.MethodGet, secondPath, ""), http.StatusNotFound)
	expectGroupIconCount(test, dashboard.db, 0)
}

func TestGroupIconUploadUsesDetectedMediaType(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	handler := dashboard.routes()
	sample := image.NewRGBA(image.Rect(0, 0, 4, 4))
	var jpegData, gifData bytes.Buffer
	if err := jpeg.Encode(&jpegData, sample, nil); err != nil {
		test.Fatal(err)
	}
	if err := gif.Encode(&gifData, sample, nil); err != nil {
		test.Fatal(err)
	}
	webpData, err := base64.StdEncoding.DecodeString("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")
	if err != nil {
		test.Fatal(err)
	}
	svgStart, svgEnd := `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><path d="M0 0h4v4z"/>`, `</svg>`
	svgData := []byte(svgStart + strings.Repeat(" ", (32<<10)-len(svgStart)-len(svgEnd)) + svgEnd)
	for _, fixture := range []struct {
		contentType string
		data        []byte
	}{
		{"image/jpeg", jpegData.Bytes()},
		{"image/gif", gifData.Bytes()},
		{"image/webp", webpData},
		{"image/svg+xml", svgData},
	} {
		test.Run(fixture.contentType, func(test *testing.T) {
			groupIconResponse(test, handler, groupIconUploadRequest(test, "primary", fixture.contentType, `{}`, "image/png", fixture.data), http.StatusNoContent)
			reply := expectGroupIcon(test, handler, groupIconPath(fixture.data), fixture.contentType, fixture.data)
			if fixture.contentType == "image/svg+xml" {
				policy := reply.Header().Get("Content-Security-Policy")
				if !strings.Contains(policy, "sandbox") || !strings.Contains(policy, "default-src 'none'") {
					test.Fatalf("unexpected SVG content security policy: %q", policy)
				}
			}
		})
	}
}

func TestGroupIconMultipartPreservesExactGroupNames(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	handler := dashboard.routes()
	data := groupIconPNG(test, 10, 95)
	path := groupIconPath(data)
	const lineBreakName = "策略组\n[日本] \"A & B\""
	groupIconResponse(test, handler, groupIconUploadRequest(test, "primary", lineBreakName, `{"note":"line one\nline two"}`, "image/png", data), http.StatusNoContent)
	groupIconResponse(test, handler, groupIconFormRequest(test,
		groupIconFormPart{name: "file", filename: "icon.png", mediaType: "image/png", data: data},
		groupIconFormPart{name: "edit", filename: "edit.json", mediaType: "application/json", data: []byte(`{"backendId":"primary","group":"__proto__","settings":{}}`)},
	), http.StatusNoContent)

	reply := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK)
	var prefs struct {
		ProxyGroupIcons map[string]map[string]string
		Note            string
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &prefs); err != nil {
		test.Fatal(err)
	}
	mappings := prefs.ProxyGroupIcons["primary"]
	if len(mappings) != 2 || mappings[lineBreakName] != path || mappings["__proto__"] != path || prefs.Note != "line one\nline two" {
		test.Fatalf("group or setting text changed: %s", reply.Body.Bytes())
	}
	expectGroupIconCount(test, dashboard.db, 1)

	remove := fmt.Sprintf(`{"proxyGroupIcons":{"primary":{%q:null}}}`, lineBreakName)
	groupIconResponse(test, handler, groupIconRequest(http.MethodPatch, "/api/settings", remove), http.StatusNoContent)
	expectGroupIcon(test, handler, path, "image/png", data)
	groupIconResponse(test, handler, groupIconRequest(http.MethodPatch, "/api/settings", `{"proxyGroupIcons":{"primary":{"__proto__":null}}}`), http.StatusNoContent)
	groupIconResponse(test, handler, groupIconRequest(http.MethodGet, path, ""), http.StatusNotFound)
	expectGroupIconCount(test, dashboard.db, 0)
}

func TestGroupIconMultipartRejectsMalformedParts(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	handler := dashboard.routes()
	editData := []byte(`{"backendId":"primary","group":"New","settings":{}}`)
	edit := groupIconFormPart{name: "edit", data: editData}
	editFile := groupIconFormPart{name: "edit", filename: "edit.json", mediaType: "application/json", data: editData}
	file := groupIconFormPart{name: "file", filename: "icon.png", mediaType: "image/png", data: groupIconPNG(test, 11, 95)}
	other := groupIconFormPart{name: "extra", data: []byte("ignored?")}
	for _, example := range []struct {
		name  string
		parts []groupIconFormPart
	}{
		{"missing edit", []groupIconFormPart{file}},
		{"missing file", []groupIconFormPart{edit}},
		{"two edit parts", []groupIconFormPart{edit, edit, file}},
		{"two edit parts of different types", []groupIconFormPart{edit, editFile, file}},
		{"two files", []groupIconFormPart{edit, file, file}},
		{"unexpected part", []groupIconFormPart{edit, file, other}},
		{"malformed edit JSON", []groupIconFormPart{{name: "edit", data: []byte(`{"backendId":`)}, file}},
	} {
		test.Run(example.name, func(test *testing.T) {
			groupIconResponse(test, handler, groupIconFormRequest(test, example.parts...), http.StatusBadRequest)
			expectGroupIconCount(test, dashboard.db, 0)
			if result := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK); result.Body.String() != "{}\n" {
				test.Fatalf("malformed multipart changed preferences: %s", result.Body.Bytes())
			}
		})
	}
}

func TestGroupIconInvalidRequestsLeavePreferencesAndBlobsIntact(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	handler := dashboard.routes()
	original, pending := groupIconPNG(test, 3, 95), groupIconPNG(test, 4, 95)
	baseline := fmt.Sprintf(`{"large":%q}`, strings.Repeat("a", 40000))
	groupIconResponse(test, handler, groupIconUploadRequest(test, "primary", "Existing", baseline, "image/png", original), http.StatusNoContent)
	expected := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK).Body.String()
	const referenceDoc = `{"proxyGroupIcons":{"primary":{"Missing":%q}}}`
	missingReference := fmt.Sprintf(referenceDoc, groupIconPath(pending))
	unrelatedReference := fmt.Sprintf(referenceDoc, groupIconPath([]byte("absent")))
	for _, example := range []struct {
		name    string
		request *http.Request
		status  int
	}{
		{"invalid file with image MIME", groupIconUploadRequest(test, "primary", "New", `{}`, "image/png", []byte("not image data")), http.StatusBadRequest},
		{"truncated PNG", groupIconUploadRequest(test, "primary", "New", `{}`, "image/png", pending[:32]), http.StatusBadRequest},
		{"over 32 KiB", groupIconUploadRequest(test, "primary", "New", `{}`, "image/png", groupIconPNG(test, 5, 107)), http.StatusRequestEntityTooLarge},
		{"unknown backend", groupIconUploadRequest(test, "unbound", "New", `{}`, "image/png", pending), http.StatusBadRequest},
		{"invalid settings field", groupIconUploadRequest(test, "primary", "New", `[]`, "image/png", pending), http.StatusBadRequest},
		{"settings after merge exceeds limit", groupIconUploadRequest(test, "primary", "New", fmt.Sprintf(`{"other":%q}`, strings.Repeat("b", 30000)), "image/png", pending), http.StatusBadRequest},
		{"multipart has a missing reference", groupIconUploadRequest(test, "primary", "New", unrelatedReference, "image/png", pending), http.StatusBadRequest},
		{"PATCH has a missing reference", groupIconRequest(http.MethodPatch, "/api/settings", missingReference), http.StatusBadRequest},
		{"PUT has a missing reference", groupIconRequest(http.MethodPut, "/api/settings", missingReference), http.StatusBadRequest},
		{"PUT has null mappings", groupIconRequest(http.MethodPut, "/api/settings", `{"proxyGroupIcons":null}`), http.StatusBadRequest},
		{"PUT has a null backend mapping", groupIconRequest(http.MethodPut, "/api/settings", `{"proxyGroupIcons":{"primary":null}}`), http.StatusBadRequest},
		{"inline data URL", groupIconRequest(http.MethodPatch, "/api/settings", `{"proxyGroupIcons":{"primary":{"New":"data:image/png;base64,AAAA"}}}`), http.StatusBadRequest},
		{"inline SVG", groupIconRequest(http.MethodPut, "/api/settings", `{"proxyGroupIcons":{"primary":{"New":"<svg />"}}}`), http.StatusBadRequest},
	} {
		test.Run(example.name, func(test *testing.T) {
			groupIconResponse(test, handler, example.request, example.status)
			expectGroupIconCount(test, dashboard.db, 1)
			if reply := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK); reply.Body.String() != expected {
				test.Fatal("failed request changed preferences")
			}
		})
	}
	snapshotSQL(test, dashboard.db, `CREATE TRIGGER fail_icon_preferences BEFORE UPDATE ON user_preferences
		BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;
		CREATE TRIGGER fail_icon_preferences_ins BEFORE INSERT ON user_preferences
		BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`)
	groupIconResponse(test, handler, groupIconUploadRequest(test, "primary", "Existing", `{}`, "image/png", pending), http.StatusInternalServerError)
	expectGroupIconCount(test, dashboard.db, 1)
	if reply := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK); reply.Body.String() != expected {
		test.Fatal("failed transaction changed preferences")
	}
	expectGroupIcon(test, handler, groupIconPath(original), "image/png", original)
	groupIconResponse(test, handler, groupIconRequest(http.MethodGet, groupIconPath(pending), ""), http.StatusNotFound)
}

func TestGroupIconConcurrentUploadsMergePreferences(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	handler := dashboard.routes()
	first, second := groupIconPNG(test, 6, 95), groupIconPNG(test, 7, 95)
	requests := []*http.Request{
		groupIconUploadRequest(test, "primary", "Alpha", `{"proxyGroupIconSize":22}`, "image/png", first),
		groupIconUploadRequest(test, "primary", "Beta", `{"proxyGroupIconMargin":5}`, "image/png", second),
		groupIconUploadRequest(test, "primary", "Gamma", `{}`, "image/png", first),
		groupIconRequest(http.MethodPatch, "/api/settings", `{"theme":"dark"}`),
	}
	start := make(chan struct{})
	results := make(chan *httptest.ResponseRecorder, len(requests))
	for _, request := range requests {
		go func() {
			<-start
			reply := httptest.NewRecorder()
			handler.ServeHTTP(reply, request)
			results <- reply
		}()
	}
	close(start)
	for range requests {
		if reply := <-results; reply.Code != http.StatusNoContent {
			test.Errorf("concurrent update returned %d: %.400s", reply.Code, reply.Body.Bytes())
		}
	}
	expectGroupIconCount(test, dashboard.db, 2)
	settings := groupIconResponse(test, handler, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK)
	var metadata struct {
		Theme                string
		ProxyGroupIcons      map[string]map[string]string
		ProxyGroupIconSize   int
		ProxyGroupIconMargin int
	}
	if err := json.Unmarshal(settings.Body.Bytes(), &metadata); err != nil {
		test.Fatal(err)
	}
	mappings := metadata.ProxyGroupIcons["primary"]
	if metadata.Theme != "dark" || metadata.ProxyGroupIconSize != 22 || metadata.ProxyGroupIconMargin != 5 ||
		len(mappings) != 3 || mappings["Alpha"] != groupIconPath(first) || mappings["Beta"] != groupIconPath(second) ||
		mappings["Gamma"] != groupIconPath(first) {
		test.Fatalf("concurrent updates lost preferences: %.400s", settings.Body.Bytes())
	}
}

func TestGroupIconsRoundTripThroughFullPanelBackup(test *testing.T) {
	var controllerCalls atomic.Int32
	controller := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		controllerCalls.Add(1)
		http.Error(writer, "unexpected controller request", http.StatusServiceUnavailable)
	}))
	defer controller.Close()
	original := newSnapshotPanel(test)
	originalAPI := original.routes()
	firstBackend := registerGroupIconBackend(test, originalAPI, "source A", controller.URL+"/a")
	secondBackend := registerGroupIconBackend(test, originalAPI, "source B", controller.URL+"/b")
	first, second := groupIconPNG(test, 8, 95), groupIconPNG(test, 9, 95)
	firstPath, secondPath := groupIconPath(first), groupIconPath(second)
	groupIconResponse(test, originalAPI, groupIconUploadRequest(test, firstBackend, "Shared group", `{"proxyGroupIconSize":30}`, "image/png", first), http.StatusNoContent)
	groupIconResponse(test, originalAPI, groupIconUploadRequest(test, secondBackend, "Shared group", `{"proxyGroupIconMargin":8}`, "image/png", second), http.StatusNoContent)
	expected := groupIconResponse(test, originalAPI, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK).Body.String()
	snapshot := savedSnapshot(test, original, nil)
	download := snapshotRequest(test, original, http.MethodGet, "/"+snapshot.Id, nil, http.StatusOK)

	fresh := newSnapshotPanel(test)
	freshAPI := fresh.routes()
	groupIconResponse(test, freshAPI, groupIconRequest(http.MethodGet, firstPath, ""), http.StatusNotFound)
	for _, modification := range []struct {
		name  string
		query string
		args  []any
	}{
		{"altered bytes", `UPDATE group_icons SET data=? WHERE digest=?`, []any{second, strings.TrimPrefix(firstPath, "/api/group-icons/")}},
		{"altered MIME", `UPDATE group_icons SET media_type='image/jpeg' WHERE digest=?`, []any{strings.TrimPrefix(firstPath, "/api/group-icons/")}},
		{"missing bytes", `DELETE FROM group_icons WHERE digest=?`, []any{strings.TrimPrefix(firstPath, "/api/group-icons/")}},
	} {
		test.Run(modification.name, func(test *testing.T) {
			payload := alterGroupIconSnapshot(test, download.Body.Bytes(), modification.query, modification.args...)
			snapshotRequest(test, fresh, http.MethodPost, "", payload, http.StatusUnprocessableEntity)
			expectGroupIconCount(test, fresh.db, 0)
		})
	}
	staged := savedSnapshot(test, fresh, download.Body.Bytes())
	groupIconResponse(test, freshAPI, groupIconRequest(http.MethodGet, firstPath, ""), http.StatusNotFound)
	snapshotRequest(test, fresh, http.MethodPost, "/"+staged.Id+"/restore", nil, http.StatusNoContent)
	if err := fresh.close(); err != nil {
		test.Fatal(err)
	}
	restarted, err := openApp()
	if err != nil {
		test.Fatal(err)
	}
	defer func() { _ = restarted.close() }()
	restoredAPI := restarted.routes()
	settings := groupIconResponse(test, restoredAPI, groupIconRequest(http.MethodGet, "/api/settings", ""), http.StatusOK)
	if settings.Body.String() != expected {
		test.Fatalf("restored preferences: %.400s", settings.Body.Bytes())
	}
	expectGroupIconCount(test, restarted.db, 2)
	expectGroupIcon(test, restoredAPI, firstPath, "image/png", first)
	expectGroupIcon(test, restoredAPI, secondPath, "image/png", second)
	if count := controllerCalls.Load(); count != 0 {
		test.Fatalf("backup and restore contacted the controller %d times", count)
	}
}

func alterGroupIconSnapshot(test *testing.T, snapshot []byte, query string, args ...any) []byte {
	test.Helper()
	path := filepath.Join(test.TempDir(), "altered.sqlite")
	if err := os.WriteFile(path, snapshot, 0600); err != nil {
		test.Fatal(err)
	}
	database, err := sql.Open("sqlite", sqliteURI(path, ""))
	if err != nil {
		test.Fatal(err)
	}
	result, err := database.Exec(query, args...)
	closeErr := database.Close()
	if err != nil {
		test.Fatal(err)
	}
	if closeErr != nil {
		test.Fatal(closeErr)
	}
	if count, err := result.RowsAffected(); err != nil || count != 1 {
		test.Fatalf("changed %d icon rows: %v", count, err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		test.Fatal(err)
	}
	return data
}
