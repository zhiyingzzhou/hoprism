package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"golang.org/x/net/webdav"

	"hoprism/internal/contract"
)

func TestWebdavRoundTrip(test *testing.T) {
	disk := &webdav.Handler{Prefix: "/vault/", FileSystem: webdav.NewMemFS(), LockSystem: webdav.NewMemLS()}
	remote := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		name, password, ok := request.BasicAuth()
		if !ok || name != "fixture" || password != "fixture-only" {
			writer.WriteHeader(401)
			return
		}
		disk.ServeHTTP(writer, request)
	}))
	defer remote.Close()
	dashboard := isolatedApp(test, remote.URL)
	seedTrustedHosts(test, dashboard, "127.0.0.1")
	cookies := loginTestUser(test, dashboard.Routes(), testAdminUsername, testAdminPassword)
	perform := func(method string, input string, handler http.HandlerFunc, expected int) string {
		test.Helper()
		req := newPanelRequest(method, "http://panel.test/", strings.NewReader(input))
		for _, c := range cookies {
			req.AddCookie(c)
		}
		writer := httptest.NewRecorder()
		dashboard.authMiddleware(handler).ServeHTTP(writer, req)
		if writer.Code != expected {
			test.Fatalf("expected %d, got %d: %s", expected, writer.Code, writer.Body.String())
		}
		return writer.Body.String()
	}
	perform("PUT", `{"url":"`+remote.URL+`/vault/","username":"fixture","password":"fixture-only"}`, dashboard.SaveWebdav, 204)
	if strings.Contains(perform("GET", "", dashboard.ReadWebdav, 200), "fixture-only") {
		test.Fatal("returned WebDAV credential")
	}
	perform("PUT", `{"url":"`+remote.URL+`/changed/","username":"fixture"}`, dashboard.SaveWebdav, 422)
	perform("PUT", `{"theme":"dark"}`, dashboard.WriteSettings, 204)
	if _, err := dashboard.saveProfile(test.Context(), "local", ProfileInput{Name: "original", Content: `rules: ["MATCH,DIRECT"]`}, false, "direct"); err != nil {
		test.Fatal(err)
	}
	var saved BackupInfo
	upload := func(w http.ResponseWriter, r *http.Request) {
		dashboard.UploadBackup(w, r, "primary", contract.UploadBackupParams{})
	}
	list := func(backend string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			dashboard.RemoteBackups(w, r, backend, contract.RemoteBackupsParams{})
		}
	}
	_ = json.Unmarshal([]byte(perform("POST", "", upload, 201)), &saved)
	if !strings.Contains(perform("GET", "", list("primary"), 200), saved.Id) {
		test.Fatal("backup absent from remote")
	}
	perform("PUT", `{"theme":"light"}`, dashboard.WriteSettings, 204)
	if _, err := dashboard.db.Exec(`DELETE FROM profiles WHERE backend='primary'`); err != nil {
		test.Fatal(err)
	}
	if strings.Contains(perform("GET", "", list("other"), 200), saved.Id) {
		test.Fatal("leaked primary WebDAV backup")
	}
	perform("POST", "", func(writer http.ResponseWriter, request *http.Request) {
		dashboard.RestoreRemote(writer, request, "other", saved.Id, contract.RestoreRemoteParams{})
	}, 400)
	perform("POST", "", func(writer http.ResponseWriter, request *http.Request) {
		dashboard.RestoreRemote(writer, request, "primary", saved.Id, contract.RestoreRemoteParams{})
	}, 204)
	profiles, err := dashboard.profiles()
	if err != nil || len(profiles) != 1 || profiles[0].Name != "original" || !strings.Contains(perform("GET", "", dashboard.ReadSettings, 200), "light") {
		test.Fatal("restore must replace only this library, not global preferences", err)
	}
	perform("DELETE", "", func(writer http.ResponseWriter, request *http.Request) {
		dashboard.DeleteRemote(writer, request, "primary", saved.Id, contract.DeleteRemoteParams{})
	}, 204)
	if strings.Contains(perform("GET", "", list("primary"), 200), saved.Id) {
		test.Fatal("remote backup was not deleted")
	}
	perform("DELETE", "", dashboard.ClearWebdav, 204)
	if body := perform("GET", "", dashboard.ReadWebdav, 200); strings.Contains(body, remote.URL) {
		test.Fatalf("expected cleared WebDAV settings, got %s", body)
	}
	perform("POST", "", upload, 422)
}
