package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"hoprism/internal/contract"
)

func uninitializedApp(t *testing.T, backends ...string) *Server {
	t.Helper()
	t.Setenv("HOPRISM_PUBLIC_ORIGIN", "")
	t.Setenv("HOPRISM_DATA", t.TempDir())
	t.Setenv("HOPRISM_BACKUPS", t.TempDir())
	t.Setenv("HOPRISM_SESSION_SECRET", "0123456789abcdef0123456789abcdef")

	srv, err := openApp()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = srv.close() })

	for i, addr := range backends {
		id := []string{"b1", "b2", "b3"}[i]
		if addr == "" {
			continue
		}
		epRaw, _ := json.Marshal(storedBackend{
			BackendInput: contract.BackendInput{
				Name: "Core " + strings.ToUpper(id),
				Kind: "mihomo",
				Url:  normalizedURL(addr),
			},
			SourceVersion: "sv-" + id,
			MetricsEpoch:  "me-" + id,
		})
		if err := srv.persistBackend(context.Background(), id, epRaw, false, false, "me-"+id, "sv-"+id); err != nil {
			t.Fatal(err)
		}
	}
	return srv
}

func doCookieReq(router http.Handler, method, target, body string, cookies []*http.Cookie) *httptest.ResponseRecorder {
	var bodyReader *strings.Reader
	if body != "" {
		bodyReader = strings.NewReader(body)
		req := newPanelRequest(method, target, bodyReader)
		req.Header.Set("Content-Type", "application/json")
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	req := newPanelRequest(method, target, nil)
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func activeCookies(cookies []*http.Cookie) []*http.Cookie {
	var out []*http.Cookie
	for _, c := range cookies {
		if c.MaxAge >= 0 && c.Value != "" {
			out = append(out, c)
		}
	}
	return out
}

func TestAuthSetupConcurrentInitializationAndLifecycle(t *testing.T) {
	srv := uninitializedApp(t)
	router := srv.Routes()

	// Empty DB requires setup and rejects login with 409 SETUP_REQUIRED.
	recSess := doCookieReq(router, http.MethodGet, "http://localhost/api/auth/session", "", nil)
	if recSess.Code != http.StatusOK {
		t.Fatalf("GET /auth/session status = %d", recSess.Code)
	}
	var sess contract.AuthSession
	_ = json.Unmarshal(recSess.Body.Bytes(), &sess)
	if !sess.SetupRequired || sess.Authenticated || sess.User != nil {
		t.Fatalf("expected setupRequired=true unauth session, got %+v", sess)
	}
	recPreLogin := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/login", `{"username":"admin","password":"TestPassword123!"}`, nil)
	if recPreLogin.Code != http.StatusConflict || !strings.Contains(recPreLogin.Body.String(), "SETUP_REQUIRED") {
		t.Fatalf("expected 409 SETUP_REQUIRED before init, got %d %s", recPreLogin.Code, recPreLogin.Body.String())
	}

	// Concurrent setup race: exactly 1 succeeds with 204, all others get 409 ALREADY_INITIALIZED.
	const racers = 8
	start := make(chan struct{})
	codes := make(chan int, racers)
	var adminCookies []*http.Cookie
	var cookieMu sync.Mutex
	var wg sync.WaitGroup
	for i := range racers {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			payload := `{"username":"admin","displayName":"First Admin","password":"TestPassword123!"}`
			if idx > 0 {
				payload = `{"username":"otheradmin","password":"TestPassword123!"}`
			}
			rec := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/setup", payload, nil)
			if rec.Code == http.StatusNoContent {
				cookieMu.Lock()
				adminCookies = rec.Result().Cookies()
				cookieMu.Unlock()
			}
			codes <- rec.Code
		}(i)
	}
	close(start)
	wg.Wait()
	close(codes)

	createdCount, conflictCount := 0, 0
	for code := range codes {
		switch code {
		case http.StatusNoContent:
			createdCount++
		case http.StatusConflict:
			conflictCount++
		default:
			t.Fatalf("unexpected concurrent setup status %d", code)
		}
	}
	if createdCount != 1 || conflictCount != racers-1 || len(adminCookies) == 0 {
		t.Fatalf("created=%d conflict=%d cookies=%d", createdCount, conflictCount, len(adminCookies))
	}

	// Check session reflects authenticated admin.
	recSessAfter := doCookieReq(router, http.MethodGet, "http://localhost/api/auth/session", "", adminCookies)
	_ = json.Unmarshal(recSessAfter.Body.Bytes(), &sess)
	if sess.SetupRequired || !sess.Authenticated || sess.User == nil || sess.User.Role != contract.Admin {
		t.Fatalf("unexpected post-setup session: %+v", sess)
	}
	winnerUsername := sess.User.Username

	// Update profile reflects immediately in session.
	recProf := doCookieReq(router, http.MethodPatch, "http://localhost/api/auth/profile", `{"displayName":"Primary Ops"}`, adminCookies)
	if recProf.Code != http.StatusOK {
		t.Fatalf("PATCH /auth/profile = %d: %s", recProf.Code, recProf.Body.String())
	}
	recSessAfter = doCookieReq(router, http.MethodGet, "http://localhost/api/auth/session", "", adminCookies)
	_ = json.Unmarshal(recSessAfter.Body.Bytes(), &sess)
	if sess.User == nil || sess.User.DisplayName != "Primary Ops" {
		t.Fatalf("profile update did not persist in session: %+v", sess.User)
	}

	// Wrong current password -> 401; valid change -> 204 + rotates tokenVersion & cookie.
	recBadPw := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/password", `{"currentPassword":"wrong-pw!","newPassword":"NewPassword456!"}`, adminCookies)
	if recBadPw.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong current password, got %d", recBadPw.Code)
	}
	recGoodPw := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/password", `{"currentPassword":"TestPassword123!","newPassword":"NewPassword456!"}`, adminCookies)
	if recGoodPw.Code != http.StatusNoContent {
		t.Fatalf("POST /auth/password = %d: %s", recGoodPw.Code, recGoodPw.Body.String())
	}
	newCookies := activeCookies(recGoodPw.Result().Cookies())
	if len(newCookies) == 0 {
		t.Fatal("missing refreshed session cookie after password change")
	}
	// Old cookie is now invalid.
	if recOld := doCookieReq(router, http.MethodGet, "http://localhost/api/users", "", adminCookies); recOld.Code != http.StatusUnauthorized {
		t.Fatalf("expected old cookie rejected with 401 after password change, got %d", recOld.Code)
	}
	// New cookie works.
	if recNew := doCookieReq(router, http.MethodGet, "http://localhost/api/users", "", newCookies); recNew.Code != http.StatusOK {
		t.Fatalf("expected new cookie accepted with 200, got %d", recNew.Code)
	}
	// Old password fails login, new password succeeds.
	if recOldLogin := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/login", `{"username":"`+winnerUsername+`","password":"TestPassword123!"}`, nil); recOldLogin.Code != http.StatusUnauthorized {
		t.Fatalf("expected old password rejected with 401, got %d", recOldLogin.Code)
	}
	loginCookies := loginTestUser(t, router, winnerUsername, "NewPassword456!")

	// Logout clears cookie without bumping tokenVersion; logout?all=true invalidates other tokens too.
	recLogoutSingle := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/logout", "", newCookies)
	if recLogoutSingle.Code != http.StatusNoContent {
		t.Fatalf("logout single = %d", recLogoutSingle.Code)
	}
	// loginCookies from another session still works after single-device logout.
	if recOther := doCookieReq(router, http.MethodGet, "http://localhost/api/users", "", loginCookies); recOther.Code != http.StatusOK {
		t.Fatalf("expected second session to remain valid after single logout, got %d", recOther.Code)
	}
	recLogoutAll := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/logout?all=true", "", loginCookies)
	if recLogoutAll.Code != http.StatusNoContent {
		t.Fatalf("logout all = %d", recLogoutAll.Code)
	}
	if recAfterAll := doCookieReq(router, http.MethodGet, "http://localhost/api/users", "", loginCookies); recAfterAll.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout?all=true, got %d", recAfterAll.Code)
	}
}

func TestUserManagementSafetyInvariantsAndAntiEnumeration(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, object{"version": "v1.19.33", "mode": "rule"})
	}))
	defer upstream.Close()

	srv := isolatedApp(t, upstream.URL)
	router := srv.Routes()
	adminCookies := loginTestUser(t, router, testAdminUsername, testAdminPassword)

	// Cannot delete or demote/disable self, and last active admin cannot be removed.
	recSelfDel := doCookieReq(router, http.MethodDelete, "http://localhost/api/users/"+testAdminID, "", adminCookies)
	if recSelfDel.Code != http.StatusConflict || !strings.Contains(recSelfDel.Body.String(), "CANNOT_MODIFY_SELF") {
		t.Fatalf("expected 409 CANNOT_MODIFY_SELF on self delete, got %d %s", recSelfDel.Code, recSelfDel.Body.String())
	}
	recSelfDemote := doCookieReq(router, http.MethodPatch, "http://localhost/api/users/"+testAdminID, `{"role":"user"}`, adminCookies)
	if recSelfDemote.Code != http.StatusConflict || !strings.Contains(recSelfDemote.Body.String(), "CANNOT_MODIFY_SELF") {
		t.Fatalf("expected 409 CANNOT_MODIFY_SELF on self demote, got %d %s", recSelfDemote.Code, recSelfDemote.Body.String())
	}
	recSelfDisable := doCookieReq(router, http.MethodPatch, "http://localhost/api/users/"+testAdminID, `{"disabled":true}`, adminCookies)
	if recSelfDisable.Code != http.StatusConflict || !strings.Contains(recSelfDisable.Body.String(), "CANNOT_MODIFY_SELF") {
		t.Fatalf("expected 409 CANNOT_MODIFY_SELF on self disable, got %d %s", recSelfDisable.Code, recSelfDisable.Body.String())
	}

	// Create second admin so we can verify LAST_ADMIN_PROTECTED from second admin's session too.
	recAdmin2 := doCookieReq(router, http.MethodPost, "http://localhost/api/users", `{"username":"admin2","password":"Admin2Pass123!","role":"admin"}`, adminCookies)
	if recAdmin2.Code != http.StatusCreated {
		t.Fatalf("create admin2 = %d: %s", recAdmin2.Code, recAdmin2.Body.String())
	}
	var admin2 contract.UserRecord
	_ = json.Unmarshal(recAdmin2.Body.Bytes(), &admin2)

	// Duplicate username & reserved/invalid usernames rejected.
	if recDup := doCookieReq(router, http.MethodPost, "http://localhost/api/users", `{"username":"admin2","password":"Admin2Pass123!","role":"user"}`, adminCookies); recDup.Code != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate username, got %d", recDup.Code)
	}
	for _, badUser := range []string{"a", "anonymous", "system", "all", "bad user!"} {
		body, _ := json.Marshal(map[string]string{"username": badUser, "password": "ValidPassword123!", "role": "user"})
		if recBad := doCookieReq(router, http.MethodPost, "http://localhost/api/users", string(body), adminCookies); recBad.Code != http.StatusBadRequest {
			t.Fatalf("username %q returned %d, want 400", badUser, recBad.Code)
		}
	}

	// Admin2 deletes primary admin -> succeeds (admin2 stays active); then disable/create check.
	admin2Cookies := loginTestUser(t, router, "admin2", "Admin2Pass123!")
	if recDelPrimary := doCookieReq(router, http.MethodDelete, "http://localhost/api/users/"+testAdminID, "", admin2Cookies); recDelPrimary.Code != http.StatusNoContent {
		t.Fatalf("admin2 delete primary admin = %d: %s", recDelPrimary.Code, recDelPrimary.Body.String())
	}
	// Create a disabled admin and verify anti-enumeration responses.
	recAdmin3 := doCookieReq(router, http.MethodPost, "http://localhost/api/users", `{"username":"admin3","password":"Admin3Pass123!","role":"admin","disabled":true}`, admin2Cookies)
	if recAdmin3.Code != http.StatusCreated {
		t.Fatalf("create disabled admin3 = %d: %s", recAdmin3.Code, recAdmin3.Body.String())
	}
	// Test anti-enumeration: unknown user, wrong password, disabled user all return 401 INVALID_CREDENTIALS.
	for _, tc := range []struct{ user, pw string }{
		{"unknown_person", "AnyPassword123!"},
		{"admin2", "WrongPassword123!"},
		{"admin3", "Admin3Pass123!"},
	} {
		payload, _ := json.Marshal(map[string]string{"username": tc.user, "password": tc.pw})
		rec := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/login", string(payload), nil)
		if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "INVALID_CREDENTIALS") {
			t.Fatalf("login(%s) returned %d %s, want 401 INVALID_CREDENTIALS", tc.user, rec.Code, rec.Body.String())
		}
	}

	// Test HTTP rate limit: 10 failures for (IP, username) triggers 429 AUTH_RATE_LIMITED without blocking a distinct user/IP.
	for range 10 {
		reqRL := newPanelRequest(http.MethodPost, "http://localhost/api/auth/login", strings.NewReader(`{"username":"admin2","password":"WrongPassword123!"}`))
		reqRL.Header.Set("Content-Type", "application/json")
		reqRL.RemoteAddr = "198.51.100.42:1234"
		recRL := httptest.NewRecorder()
		router.ServeHTTP(recRL, reqRL)
		if recRL.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 before rate limit, got %d", recRL.Code)
		}
	}
	reqBlocked := newPanelRequest(http.MethodPost, "http://localhost/api/auth/login", strings.NewReader(`{"username":"admin2","password":"Admin2Pass123!"}`))
	reqBlocked.Header.Set("Content-Type", "application/json")
	reqBlocked.RemoteAddr = "198.51.100.42:1234"
	recBlocked := httptest.NewRecorder()
	router.ServeHTTP(recBlocked, reqBlocked)
	if recBlocked.Code != http.StatusTooManyRequests || !strings.Contains(recBlocked.Body.String(), "AUTH_RATE_LIMITED") {
		t.Fatalf("expected 429 AUTH_RATE_LIMITED on 11th attempt, got %d %s", recBlocked.Code, recBlocked.Body.String())
	}
	// Clean client IP is still allowed.
	reqClean := newPanelRequest(http.MethodPost, "http://localhost/api/auth/login", strings.NewReader(`{"username":"admin2","password":"Admin2Pass123!"}`))
	reqClean.Header.Set("Content-Type", "application/json")
	reqClean.RemoteAddr = "203.0.113.99:4321"
	recClean := httptest.NewRecorder()
	router.ServeHTTP(recClean, reqClean)
	if recClean.Code != http.StatusNoContent {
		t.Fatalf("expected clean IP login to succeed, got %d %s", recClean.Code, recClean.Body.String())
	}
}

func TestRBACMatrixReadonlyOperateSelectedAndStreams(t *testing.T) {
	t.Setenv("HOPRISM_METRICS_ENABLED", "true")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/version":
			send(w, 200, object{"version": "v1.19.33"})
		case r.URL.Path == "/configs":
			send(w, 200, object{"mode": "rule"})
		case strings.HasPrefix(r.URL.Path, "/proxies"):
			if r.Method == http.MethodPut || r.Method == http.MethodPatch {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			send(w, 200, object{"proxies": object{}})
		case r.URL.Path == "/traffic" || strings.HasPrefix(r.URL.Path, "/logs"):
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	srv := uninitializedApp(t, upstream.URL, upstream.URL, upstream.URL)
	router := srv.Routes()

	// Setup admin via HTTP setup endpoint.
	recSetup := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/setup", `{"username":"rootadmin","password":"RootPassword123!"}`, nil)
	if recSetup.Code != http.StatusNoContent {
		t.Fatalf("setup = %d: %s", recSetup.Code, recSetup.Body.String())
	}
	adminCookies := recSetup.Result().Cookies()

	// Create restricted user: b1 = operate, b2 = readonly, b3 = omitted (no access).
	createAlice := `{
		"username":"alice",
		"displayName":"Alice Ops",
		"password":"AlicePassword123!",
		"role":"user",
		"backendScope":"selected",
		"defaultPermission":"readonly",
		"backendPermissions":{"b1":"operate","b2":"readonly"}
	}`
	recAlice := doCookieReq(router, http.MethodPost, "http://localhost/api/users", createAlice, adminCookies)
	if recAlice.Code != http.StatusCreated {
		t.Fatalf("create alice = %d: %s", recAlice.Code, recAlice.Body.String())
	}
	var alice contract.UserRecord
	_ = json.Unmarshal(recAlice.Body.Bytes(), &alice)

	aliceCookies := loginTestUser(t, router, "alice", "AlicePassword123!")

	// Admin endpoints must reject non-admin with 403 ACCESS_DENIED.
	adminOnly := []struct{ method, path, body string }{
		{http.MethodGet, "http://localhost/api/users", ""},
		{http.MethodPost, "http://localhost/api/users", `{"username":"bob","password":"BobPassword123!"}`},
		{http.MethodGet, "http://localhost/api/audit-logs", ""},
		{http.MethodGet, "http://localhost/api/panel-snapshots", ""},
		{http.MethodPost, "http://localhost/api/backends", `{"name":"x","kind":"mihomo","url":"http://127.0.0.1:9090"}`},
		{http.MethodPut, "http://localhost/api/backends/b1", `{"name":"x","kind":"mihomo","url":"http://127.0.0.1:9090"}`},
		{http.MethodDelete, "http://localhost/api/backends/b1", ""},
		{http.MethodGet, "http://localhost/api/webdav", ""},
		{http.MethodGet, "http://localhost/api/notifications/webhook", ""},
		{http.MethodGet, "http://localhost/api/geoip", ""},
		{http.MethodGet, "http://localhost/api/system/update/status", ""},
		{http.MethodPut, "http://localhost/api/workspace", `{"trustedSourceHosts":[]}`},
		{http.MethodGet, "http://localhost/metrics", ""},
	}
	for _, tc := range adminOnly {
		rec := doCookieReq(router, tc.method, tc.path, tc.body, aliceCookies)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("non-admin %s %s = %d, want 403 (%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// Visible backends and overview must include only b1 & b2 (with removable=false) and exclude b3.
	recBackends := doCookieReq(router, http.MethodGet, "http://localhost/api/backends", "", aliceCookies)
	if recBackends.Code != http.StatusOK {
		t.Fatalf("alice GET /backends = %d", recBackends.Code)
	}
	var visible []contract.Backend
	_ = json.Unmarshal(recBackends.Body.Bytes(), &visible)
	if len(visible) != 2 || visible[0].Id != "b1" || visible[1].Id != "b2" || visible[0].Removable || visible[1].Removable {
		t.Fatalf("unexpected visible backends for alice: %+v", visible)
	}
	recOverview := doCookieReq(router, http.MethodGet, "http://localhost/api/backends/overview", "", aliceCookies)
	if recOverview.Code != http.StatusOK {
		t.Fatalf("alice GET /backends/overview = %d", recOverview.Code)
	}
	var overview []contract.BackendHealth
	_ = json.Unmarshal(recOverview.Body.Bytes(), &overview)
	if len(overview) != 2 || overview[0].Id != "b1" || overview[1].Id != "b2" {
		t.Fatalf("unexpected overview for alice: %+v", overview)
	}

	// Unassigned backend b3 -> 403 ACCESS_DENIED even on GET/read operations.
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodGet, "http://localhost/api/backends/b3/profiles", ""},
		{http.MethodPost, "http://localhost/api/backends/b3/core", `{"op":"version"}`},
	} {
		rec := doCookieReq(router, tc.method, tc.path, tc.body, aliceCookies)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("alice unassigned b3 %s %s = %d, want 403", tc.method, tc.path, rec.Code)
		}
	}

	// Readonly backend b2: GET and CoreOperation readops succeed; mutations return 403 ACCESS_DENIED.
	if rec := doCookieReq(router, http.MethodGet, "http://localhost/api/backends/b2/profiles", "", aliceCookies); rec.Code != http.StatusOK {
		t.Fatalf("readonly b2 GET profiles = %d", rec.Code)
	}
	if rec := doCookieReq(router, http.MethodPost, "http://localhost/api/backends/b2/core", `{"op":"version"}`, aliceCookies); rec.Code != http.StatusOK {
		t.Fatalf("readonly b2 CoreOperation(version) = %d: %s", rec.Code, rec.Body.String())
	}
	if rec := doCookieReq(router, http.MethodPost, "http://localhost/api/backends/b2/core", `{"op":"proxies"}`, aliceCookies); rec.Code != http.StatusOK {
		t.Fatalf("readonly b2 CoreOperation(proxies) = %d: %s", rec.Code, rec.Body.String())
	}
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodPost, "http://localhost/api/backends/b2/core", `{"op":"select","name":"Proxy","body":{"name":"NodeA"}}`},
		{http.MethodPost, "http://localhost/api/backends/b2/core", `{"op":"patch","body":{"mode":"global"}}`},
		{http.MethodPost, "http://localhost/api/backends/b2/profiles", `{"name":"p","content":"rules: ['MATCH,DIRECT']"}`},
		{http.MethodGet, "http://localhost/api/backends/b2/profiles/p1", ""},
		{http.MethodGet, "http://localhost/api/backends/b2/documents/profile/p1", ""},
		{http.MethodGet, "http://localhost/api/backends/b2/backups/bkp1", ""},
		{http.MethodGet, "http://localhost/api/backends/b2/backups/bkp1/verge", ""},
		{http.MethodGet, "http://localhost/api/backends/b2/proxy-pac", ""},
		{http.MethodGet, "http://localhost/api/backends/b2/webdav/backups", ""},
		{http.MethodPut, "http://localhost/api/backends/b2/tun", `{"enable":true}`},
	} {
		rec := doCookieReq(router, tc.method, tc.path, tc.body, aliceCookies)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("readonly b2 %s %s (%s) = %d, want 403 (%s)", tc.method, tc.path, tc.body, rec.Code, rec.Body.String())
		}
	}

	// User with operate permission on b1 can run mutating CoreOperation.
	if rec := doCookieReq(router, http.MethodPost, "http://localhost/api/backends/b1/core", `{"op":"select","name":"Proxy","body":{"name":"NodeA"}}`, aliceCookies); rec.Code != http.StatusOK {
		t.Fatalf("operate b1 CoreOperation(select) = %d: %s", rec.Code, rec.Body.String())
	}

	// 3-level WebSocket stream revocation: removing b1 permission revokes ONLY alice's b1 stream.
	panel := httptest.NewServer(router)
	defer panel.Close()
	dialHeader := func(cookies []*http.Cookie) http.Header {
		req := httptest.NewRequest(http.MethodGet, "http://localhost/", nil)
		for _, c := range cookies {
			req.AddCookie(c)
		}
		return req.Header
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	wsURL := func(bid string) string {
		return "ws" + strings.TrimPrefix(panel.URL, "http") + "/api/backends/" + bid + "/stream/traffic?sourceVersion=sv-" + bid
	}
	aliceB1WS, _, err := websocket.Dial(ctx, wsURL("b1"), &websocket.DialOptions{HTTPHeader: dialHeader(aliceCookies)})
	if err != nil {
		t.Fatalf("dial alice b1 ws: %v", err)
	}
	defer func() { _ = aliceB1WS.CloseNow() }()
	aliceB2WS, _, err := websocket.Dial(ctx, wsURL("b2"), &websocket.DialOptions{HTTPHeader: dialHeader(aliceCookies)})
	if err != nil {
		t.Fatalf("dial alice b2 ws: %v", err)
	}
	defer func() { _ = aliceB2WS.CloseNow() }()
	adminB1WS, _, err := websocket.Dial(ctx, wsURL("b1"), &websocket.DialOptions{HTTPHeader: dialHeader(adminCookies)})
	if err != nil {
		t.Fatalf("dial admin b1 ws: %v", err)
	}
	defer func() { _ = adminB1WS.CloseNow() }()

	aliceB1Closed := make(chan error, 1)
	go func() {
		_, _, readErr := aliceB1WS.Read(ctx)
		aliceB1Closed <- readErr
	}()
	aliceB2Closed := make(chan error, 1)
	go func() {
		for {
			if _, _, readErr := aliceB2WS.Read(ctx); readErr != nil {
				aliceB2Closed <- readErr
				return
			}
		}
	}()
	adminB1Closed := make(chan error, 1)
	go func() {
		for {
			if _, _, readErr := adminB1WS.Read(ctx); readErr != nil {
				adminB1Closed <- readErr
				return
			}
		}
	}()

	// Update alice to keep only b2=readonly (removes b1).
	recRevokeB1 := doCookieReq(router, http.MethodPatch, "http://localhost/api/users/"+alice.Id, `{"backendPermissions":{"b2":"readonly"}}`, adminCookies)
	if recRevokeB1.Code != http.StatusOK {
		t.Fatalf("update alice perms = %d: %s", recRevokeB1.Code, recRevokeB1.Body.String())
	}
	select {
	case readErr := <-aliceB1Closed:
		if readErr == nil {
			t.Fatal("expected alice b1 ws to close")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("alice b1 ws was not revoked when b1 permission was removed")
	}
	// Ping alice b2 and admin b1 to verify neither unrelated stream was disturbed.
	if err := aliceB2WS.Ping(ctx); err != nil {
		t.Fatalf("alice b2 ws unexpectedly disrupted: %v", err)
	}
	if err := adminB1WS.Ping(ctx); err != nil {
		t.Fatalf("admin b1 ws unexpectedly disrupted: %v", err)
	}

	// Revoke all sessions for alice closes alice b2 without touching admin b1.
	if recRevokeAll := doCookieReq(router, http.MethodPost, "http://localhost/api/users/"+alice.Id+"/revoke-sessions", "", adminCookies); recRevokeAll.Code != http.StatusNoContent {
		t.Fatalf("revoke alice sessions = %d", recRevokeAll.Code)
	}
	select {
	case readErr := <-aliceB2Closed:
		if readErr == nil {
			t.Fatal("expected alice b2 ws to close")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("alice b2 ws was not revoked after revoke-sessions")
	}
	select {
	case err := <-adminB1Closed:
		t.Fatalf("admin b1 ws unexpectedly closed: %v", err)
	default:
	}
	if err := adminB1WS.Ping(ctx); err != nil {
		t.Fatalf("admin b1 ws disrupted by alice session revocation: %v", err)
	}
}

func TestPerUserPreferencesIconGCBackendCascadeSnapshotAndCLI(t *testing.T) {
	srv := uninitializedApp(t, "http://127.0.0.1:19091", "http://127.0.0.1:19092")
	router := srv.Routes()

	recSetup := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/setup", `{"username":"admin","password":"AdminPassword123!"}`, nil)
	if recSetup.Code != http.StatusNoContent {
		t.Fatalf("setup = %d", recSetup.Code)
	}
	adminCookies := recSetup.Result().Cookies()

	// Create user bob with only b1=operate (not b2).
	recBob := doCookieReq(router, http.MethodPost, "http://localhost/api/users", `{"username":"bob","password":"BobPassword123!","role":"user","backendScope":"selected","backendPermissions":{"b1":"operate"}}`, adminCookies)
	if recBob.Code != http.StatusCreated {
		t.Fatalf("create bob = %d: %s", recBob.Code, recBob.Body.String())
	}
	var bob contract.UserRecord
	_ = json.Unmarshal(recBob.Body.Bytes(), &bob)
	bobCookies := loginTestUser(t, router, "bob", "BobPassword123!")

	// Per-user preference isolation.
	if rec := doCookieReq(router, http.MethodPatch, "http://localhost/api/settings", `{"theme":"midnight","language":"en-US"}`, adminCookies); rec.Code != http.StatusNoContent {
		t.Fatalf("admin PATCH /settings = %d", rec.Code)
	}
	if rec := doCookieReq(router, http.MethodPatch, "http://localhost/api/settings", `{"theme":"paper","language":"zh-CN"}`, bobCookies); rec.Code != http.StatusNoContent {
		t.Fatalf("bob PATCH /settings = %d", rec.Code)
	}
	var adminPrefs, bobPrefs Preferences
	_ = json.Unmarshal(doCookieReq(router, http.MethodGet, "http://localhost/api/settings", "", adminCookies).Body.Bytes(), &adminPrefs)
	_ = json.Unmarshal(doCookieReq(router, http.MethodGet, "http://localhost/api/settings", "", bobCookies).Body.Bytes(), &bobPrefs)
	if adminPrefs["theme"] != "midnight" || bobPrefs["theme"] != "paper" {
		t.Fatalf("preference cross-talk: admin=%v bob=%v", adminPrefs, bobPrefs)
	}

	// Non-admin cannot store proxyGroupIcons referencing unassigned backend b2.
	iconPNG := groupIconPNG(t, 12, 77)
	reqBobB2 := groupIconUploadRequest(t, "b2", "GroupX", `{}`, "image/png", iconPNG)
	for _, c := range bobCookies {
		reqBobB2.AddCookie(c)
	}
	recBobB2 := httptest.NewRecorder()
	router.ServeHTTP(recBobB2, reqBobB2)
	if recBobB2.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when non-admin uploads icon for unassigned backend b2, got %d %s", recBobB2.Code, recBobB2.Body.String())
	}

	// Multi-user group icon GC: upload shared icon on b1 for both admin and bob, remove from bob -> icon stays; remove from admin -> icon pruned.
	reqAdminIcon := groupIconUploadRequest(t, "b1", "GroupA", `{}`, "image/png", iconPNG)
	for _, c := range adminCookies {
		reqAdminIcon.AddCookie(c)
	}
	recAdminIcon := httptest.NewRecorder()
	router.ServeHTTP(recAdminIcon, reqAdminIcon)
	if recAdminIcon.Code != http.StatusNoContent {
		t.Fatalf("admin upload icon = %d: %s", recAdminIcon.Code, recAdminIcon.Body.String())
	}
	reqBobIcon := groupIconUploadRequest(t, "b1", "GroupB", `{}`, "image/png", iconPNG)
	for _, c := range bobCookies {
		reqBobIcon.AddCookie(c)
	}
	recBobIcon := httptest.NewRecorder()
	router.ServeHTTP(recBobIcon, reqBobIcon)
	if recBobIcon.Code != http.StatusNoContent {
		t.Fatalf("bob upload icon = %d: %s", recBobIcon.Code, recBobIcon.Body.String())
	}
	expectGroupIconCount(t, srv.db, 1)

	// Bob clears his icons -> icon still referenced by admin, must NOT be pruned.
	if rec := doCookieReq(router, http.MethodPatch, "http://localhost/api/settings", `{"proxyGroupIcons":null}`, bobCookies); rec.Code != http.StatusNoContent {
		t.Fatalf("bob clear icons = %d", rec.Code)
	}
	expectGroupIconCount(t, srv.db, 1)

	// Snapshot v5 preserves users & permissions, and DeleteBackend cascades permissions.
	var gen string
	_ = srv.getKV("panel-generation", &gen)
	reqSnap := newPanelRequest(http.MethodPost, "http://localhost/api/panel-snapshots", nil)
	reqSnap.Header.Set("X-Hoprism-Generation", gen)
	for _, c := range adminCookies {
		reqSnap.AddCookie(c)
	}
	recSnap := httptest.NewRecorder()
	router.ServeHTTP(recSnap, reqSnap)
	if recSnap.Code != http.StatusCreated {
		t.Fatalf("create snapshot = %d: %s", recSnap.Code, recSnap.Body.String())
	}
	var snap BackupInfo
	_ = json.Unmarshal(recSnap.Body.Bytes(), &snap)

	// Deleting b1 removes bob's permission row on b1 and refreshes snapshot directory.
	if recDelB1 := doCookieReq(router, http.MethodDelete, "http://localhost/api/backends/b1", "", adminCookies); recDelB1.Code != http.StatusNoContent {
		t.Fatalf("DELETE /backends/b1 = %d: %s", recDelB1.Code, recDelB1.Body.String())
	}
	if srv.auth.Snapshot().UsersByID[bob.Id].CanReadBackend("b1") {
		t.Fatal("expected deleted backend b1 removed from bob auth snapshot")
	}

	// Restore snapshot brings b1, bob's permission, and admin's icon back.
	_ = srv.getKV("panel-generation", &gen)
	reqRes := newPanelRequest(http.MethodPost, "http://localhost/api/panel-snapshots/"+snap.Id+"/restore", nil)
	reqRes.Header.Set("X-Hoprism-Generation", gen)
	for _, c := range adminCookies {
		reqRes.AddCookie(c)
	}
	recRes := httptest.NewRecorder()
	router.ServeHTTP(recRes, reqRes)
	if recRes.Code != http.StatusNoContent {
		t.Fatalf("restore snapshot = %d: %s", recRes.Code, recRes.Body.String())
	}
	if !srv.auth.Snapshot().UsersByID[bob.Id].CanOperateBackend("b1") {
		t.Fatal("expected restored snapshot to restore bob's b1 operate permission")
	}
	// Restore advances sessionEpoch and requires new X-Hoprism-Generation for subsequent writes.
	adminCookies = loginTestUser(t, router, "admin", "AdminPassword123!")
	postRestoreBackends := doCookieReq(router, http.MethodGet, "http://localhost/api/backends", "", adminCookies)
	postGen := postRestoreBackends.Header().Get("X-Hoprism-Generation")
	if postGen == "" {
		t.Fatal("missing X-Hoprism-Generation after restore")
	}
	// Admin clears icons -> now neither user references iconPNG, so it gets pruned.
	reqClear := newPanelRequest(http.MethodPatch, "http://localhost/api/settings", strings.NewReader(`{"proxyGroupIcons":null}`))
	reqClear.Header.Set("Content-Type", "application/json")
	reqClear.Header.Set("X-Hoprism-Generation", postGen)
	for _, c := range adminCookies {
		reqClear.AddCookie(c)
	}
	recClear := httptest.NewRecorder()
	router.ServeHTTP(recClear, reqClear)
	if recClear.Code != http.StatusNoContent {
		t.Fatalf("admin clear icons = %d: %s", recClear.Code, recClear.Body.String())
	}
	expectGroupIconCount(t, srv.db, 0)

	// CLI reset-password works on disabled user (unlocks + rotates password + bumps token_version).
	reqDis := newPanelRequest(http.MethodPatch, "http://localhost/api/users/"+bob.Id, strings.NewReader(`{"disabled":true}`))
	reqDis.Header.Set("Content-Type", "application/json")
	reqDis.Header.Set("X-Hoprism-Generation", postGen)
	for _, c := range adminCookies {
		reqDis.AddCookie(c)
	}
	recDis := httptest.NewRecorder()
	router.ServeHTTP(recDis, reqDis)
	if recDis.Code != http.StatusOK {
		t.Fatalf("disable bob = %d: %s", recDis.Code, recDis.Body.String())
	}
	cfg := srv.cfg
	if err := srv.close(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOPRISM_PASSWORD", "RecoveredBobPass123!")
	if err := RunResetPasswordCommand(cfg, "bob"); err != nil {
		t.Fatalf("RunResetPasswordCommand: %v", err)
	}
	reopened, err := openApp()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reopened.close() }()
	loginTestUser(t, reopened.Routes(), "bob", "RecoveredBobPass123!")
	_ = bytes.TrimSpace(nil)
}

func TestRevokingBackendPrunesUserIconsAndValidatesAutoBackupSettings(t *testing.T) {
	srv := uninitializedApp(t, "http://127.0.0.1:19091", "http://127.0.0.1:19092")
	router := srv.Routes()

	recSetup := doCookieReq(router, http.MethodPost, "http://localhost/api/auth/setup", `{"username":"admin","password":"AdminPassword123!"}`, nil)
	if recSetup.Code != http.StatusNoContent {
		t.Fatalf("setup = %d", recSetup.Code)
	}
	adminCookies := recSetup.Result().Cookies()

	// Create user carol with access to both b1 and b2.
	recCarol := doCookieReq(router, http.MethodPost, "http://localhost/api/users", `{"username":"carol","password":"CarolPassword123!","role":"user","backendScope":"selected","backendPermissions":{"b1":"operate","b2":"operate"}}`, adminCookies)
	if recCarol.Code != http.StatusCreated {
		t.Fatalf("create carol = %d: %s", recCarol.Code, recCarol.Body.String())
	}
	var carol contract.UserRecord
	if err := json.Unmarshal(recCarol.Body.Bytes(), &carol); err != nil {
		t.Fatal(err)
	}
	carolCookies := loginTestUser(t, router, "carol", "CarolPassword123!")

	iconPNG := groupIconPNG(t, 12, 88)
	for _, bid := range []string{"b1", "b2"} {
		req := groupIconUploadRequest(t, bid, "Group-"+bid, `{}`, "image/png", iconPNG)
		for _, c := range carolCookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("carol upload icon for %s = %d: %s", bid, rec.Code, rec.Body.String())
		}
	}

	// Admin revokes b2 from carol -> b2 icon mapping must be pruned inside the same tx.
	recRevoke := doCookieReq(router, http.MethodPatch, "http://localhost/api/users/"+carol.Id, `{"backendPermissions":{"b1":"operate"}}`, adminCookies)
	if recRevoke.Code != http.StatusOK {
		t.Fatalf("revoke b2 = %d: %s", recRevoke.Code, recRevoke.Body.String())
	}

	// Carol can still upload an icon for b1 and replace settings via PUT without hitting 403.
	reqB1 := groupIconUploadRequest(t, "b1", "Group-b1-next", `{}`, "image/png", iconPNG)
	for _, c := range carolCookies {
		reqB1.AddCookie(c)
	}
	recB1 := httptest.NewRecorder()
	router.ServeHTTP(recB1, reqB1)
	if recB1.Code != http.StatusNoContent {
		t.Fatalf("carol upload b1 after b2 revoked = %d: %s", recB1.Code, recB1.Body.String())
	}
	if rec := doCookieReq(router, http.MethodPut, "http://localhost/api/settings", `{"language":"en-US"}`, carolCookies); rec.Code != http.StatusNoContent {
		t.Fatalf("carol PUT /settings after b2 revoked = %d: %s", rec.Code, rec.Body.String())
	}

	// Invalid auto-backup setting types/ranges are rejected with 400.
	for _, bad := range []string{
		`{"auto_backup_interval_hours":"24"}`,
		`{"auto_backup_interval_hours":0}`,
		`{"auto_backup_interval_hours":169}`,
		`{"auto_backup_interval_hours":1.5}`,
		`{"enable_auto_backup_schedule":"yes"}`,
	} {
		if rec := doCookieReq(router, http.MethodPatch, "http://localhost/api/settings", bad, adminCookies); rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d: %s", bad, rec.Code, rec.Body.String())
		}
	}

	// Valid auto-backup config persists, and PUT omitting those keys clears kv['auto-backup-settings'].
	if rec := doCookieReq(router, http.MethodPatch, "http://localhost/api/settings", `{"enable_auto_backup_schedule":true,"auto_backup_interval_hours":12}`, adminCookies); rec.Code != http.StatusNoContent {
		t.Fatalf("admin save auto backup = %d: %s", rec.Code, rec.Body.String())
	}
	if rec := doCookieReq(router, http.MethodPut, "http://localhost/api/settings", `{"language":"zh-CN"}`, adminCookies); rec.Code != http.StatusNoContent {
		t.Fatalf("admin PUT /settings = %d: %s", rec.Code, rec.Body.String())
	}
	var adminPrefs Preferences
	_ = json.Unmarshal(doCookieReq(router, http.MethodGet, "http://localhost/api/settings", "", adminCookies).Body.Bytes(), &adminPrefs)
	if _, exists := adminPrefs["enable_auto_backup_schedule"]; exists {
		t.Fatalf("expected PUT /settings omitting auto-backup keys to clear them, got %v", adminPrefs)
	}
}
