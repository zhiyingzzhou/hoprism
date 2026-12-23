package security

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestCipherRoundTripAndCompatibility(t *testing.T) {
	plainCipher, err := NewCipher("", "")
	if err != nil || plainCipher.Enabled() {
		t.Fatalf("expected disabled cipher, err=%v", err)
	}
	out, err := plainCipher.EncryptString("abc")
	if err != nil || out != "abc" {
		t.Fatalf("unexpected plain encrypt: %q %v", out, err)
	}

	c, err := NewCipher("00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff", "")
	if err != nil || !c.Enabled() {
		t.Fatalf("expected enabled cipher, err=%v", err)
	}
	sealed, err := c.EncryptString("my-controller-secret")
	if err != nil || sealed == "my-controller-secret" {
		t.Fatalf("encrypt failed: %q %v", sealed, err)
	}
	opened, err := c.DecryptString(sealed)
	if err != nil || opened != "my-controller-secret" {
		t.Fatalf("decrypt failed: %q %v", opened, err)
	}
	for _, cipher := range []*Cipher{plainCipher, c} {
		for _, literal := range []string{"enc:v1:secret", "enc:v1:plain:enc:v1:secret", sealed} {
			stored, err := cipher.EncryptString(literal)
			if err != nil || stored == literal {
				t.Fatalf("ambiguous credential encoding: %v", err)
			}
			if restored, err := cipher.DecryptString(stored); err != nil || restored != literal {
				t.Fatalf("literal credential failed to round trip: %v", err)
			}
		}
	}
	// Plaintext fails when key is enabled
	if _, err := c.DecryptString("unencrypted-secret"); err == nil {
		t.Fatal("expected error decrypting unencrypted string when key is enabled")
	}
	// Encrypted string without key must fail
	if _, err := plainCipher.DecryptString(sealed); err == nil {
		t.Fatal("expected error decrypting without key")
	}
}

func TestSnapshotEncryptionRoundTrip(t *testing.T) {
	plain := []byte("SQLite format 3\x00test-payload")
	enc, err := EncryptSnapshot(plain, "correct-horse-battery")
	if err != nil {
		t.Fatal(err)
	}
	if !IsEncryptedSnapshot(enc) {
		t.Fatal("expected HPRMENC2 magic")
	}
	dec, err := DecryptSnapshot(enc, "correct-horse-battery")
	if err != nil || !bytes.Equal(dec, plain) {
		t.Fatalf("decrypt mismatch: err=%v", err)
	}
	if _, err := DecryptSnapshot(enc, "wrong-passphrase"); err == nil {
		t.Fatal("expected error with wrong passphrase")
	}
	corrupted := append([]byte(nil), enc...)
	corrupted[len(corrupted)-1] ^= 0xff
	if _, err := DecryptSnapshot(corrupted, "correct-horse-battery"); err == nil {
		t.Fatal("expected error on tampered ciphertext")
	}
}

func TestAuthenticatorSessionsRateLimitAndRevocation(t *testing.T) {
	hash, err := HashPassword("s3cr3t-pass!")
	if err != nil {
		t.Fatal(err)
	}
	admin := &UserSnapshot{
		ID:           "usr-admin",
		Username:     "admin",
		DisplayName:  "Admin",
		PasswordHash: hash,
		Role:         RoleAdmin,
		BackendScope: ScopeAll,
		TokenVersion: 1,
	}
	alice := &UserSnapshot{
		ID:           "usr-alice",
		Username:     "alice",
		DisplayName:  "Alice",
		PasswordHash: hash,
		Role:         RoleUser,
		BackendScope: ScopeSelected,
		BackendPerms: map[string]BackendPerm{
			"be-1": PermOperate,
			"be-2": PermReadonly,
		},
		TokenVersion: 2,
	}

	auth, err := NewAuthenticator(AuthOptions{
		SessionSecret: []byte("0123456789abcdef0123456789abcdef"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !auth.Snapshot().SetupRequired {
		t.Fatal("expected SetupRequired=true before seeding users")
	}
	auth.ReplaceSnapshot([]*UserSnapshot{admin, alice})
	if auth.Snapshot().SetupRequired {
		t.Fatal("expected SetupRequired=false after seeding users")
	}

	if got, ok := auth.VerifyCredentials("admin", "s3cr3t-pass!"); !ok || got.ID != admin.ID {
		t.Fatalf("VerifyCredentials(admin) failed: ok=%v got=%+v", ok, got)
	}
	if _, ok := auth.VerifyCredentials("admin", "wrong"); ok {
		t.Fatal("expected wrong password to fail")
	}
	if _, ok := auth.VerifyCredentials("nonexistent", "s3cr3t-pass!"); ok {
		t.Fatal("expected missing user to fail")
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "http://localhost/api/auth/login", nil)
	auth.IssueSessionCookie(rec, req, admin)
	authedReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends", nil)
	for _, c := range rec.Result().Cookies() {
		authedReq.AddCookie(c)
	}
	if actor, ok := auth.Authenticate(authedReq); !ok || actor.User.ID != admin.ID || !actor.IsAdmin() {
		t.Fatalf("session auth failed: actor=%+v ok=%v", actor, ok)
	}

	// Rate limit per (ip, username)
	now := time.Now()
	for i := 0; i < rateLimitMax; i++ {
		finish, _ := auth.BeginLogin("1.2.3.4", "alice", now)
		if finish == nil {
			t.Fatalf("blocked prematurely at %d", i)
		}
		finish(false)
	}
	if finish, _ := auth.BeginLogin("1.2.3.4", "alice", now.Add(time.Minute)); finish != nil {
		t.Fatal("expected (IP, username) rate limit block")
	}

	// Granular 3-level stream cancellation
	aliceRec := httptest.NewRecorder()
	auth.IssueSessionCookie(aliceRec, req, alice)
	aliceReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/backends/be-1/ws/traffic", nil)
	for _, c := range aliceRec.Result().Cookies() {
		aliceReq.AddCookie(c)
	}
	aliceB1Ctx, cancelAliceB1 := auth.StreamContext(aliceReq, "be-1")
	defer cancelAliceB1()
	aliceB2Ctx, cancelAliceB2 := auth.StreamContext(aliceReq, "be-2")
	defer cancelAliceB2()
	adminB1Ctx, cancelAdminB1 := auth.StreamContext(authedReq, "be-1")
	defer cancelAdminB1()

	auth.RevokeUserBackend("usr-alice", "be-1")
	select {
	case <-aliceB1Ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("expected alice be-1 stream to be canceled")
	}
	if aliceB2Ctx.Err() != nil {
		t.Fatal("did not expect alice be-2 stream to be canceled")
	}
	if adminB1Ctx.Err() != nil {
		t.Fatal("did not expect admin be-1 stream to be canceled")
	}

	// Per-user tokenVersion bump invalidates alice without invalidating admin
	bumpedAlice := *alice
	bumpedAlice.TokenVersion++
	auth.ReplaceSnapshot([]*UserSnapshot{admin, &bumpedAlice})
	if _, ok := auth.Authenticate(aliceReq); ok {
		t.Fatal("expected bumped user tokenVersion to invalidate old cookie")
	}
	if _, ok := auth.Authenticate(authedReq); !ok {
		t.Fatal("expected other user's session to stay valid")
	}

	// Global epoch revocation invalidates all previously issued cookies
	if err := auth.AdvanceEpoch(0, func(uint64) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, ok := auth.Authenticate(authedReq); ok {
		t.Fatal("revoked session token must be rejected")
	}

	// ClientIP uses rightmost untrusted X-Forwarded-For hop
	authWithProxy, err := NewAuthenticator(AuthOptions{
		SessionSecret:     []byte("0123456789abcdef0123456789abcdef"),
		TrustedProxyCIDRs: "127.0.0.1/32,10.0.0.0/8",
	})
	if err != nil {
		t.Fatal(err)
	}
	authWithProxy.ReplaceSnapshot([]*UserSnapshot{admin})
	xffReq := httptest.NewRequest(http.MethodPost, "http://localhost/api/auth/login", nil)
	xffReq.RemoteAddr = "10.1.2.3:8443"
	xffReq.Header.Set("X-Forwarded-For", "198.51.100.9")
	xffReq.Header.Add("X-Forwarded-For", "203.0.113.42, 10.0.0.5")
	xffReq.Header.Set("X-Forwarded-Proto", "https")
	proxyReply := httptest.NewRecorder()
	authWithProxy.IssueSessionCookie(proxyReply, xffReq, admin)
	cookie := proxyReply.Result().Cookies()[0]
	if !cookie.Secure || cookie.Name != "__Host-hoprism_session" || cookie.Path != "/" {
		t.Fatal("invalid proxy session cookie scope")
	}
	if got := authWithProxy.ClientIP(xffReq); got != "203.0.113.42" {
		t.Fatalf("ClientIP got %q, want 203.0.113.42", got)
	}
}

func TestLoginReservationsAndEpochPersistence(t *testing.T) {
	auth, err := NewAuthenticator(AuthOptions{
		SessionSecret: []byte("0123456789abcdef0123456789abcdef"),
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	const clients = 40
	ready := make(chan func(bool), clients)
	for range clients {
		go func() { finish, _ := auth.BeginLogin("client", "admin", now); ready <- finish }()
	}
	var held []func(bool)
	for range clients {
		if release := <-ready; release != nil {
			held = append(held, release)
		}
	}
	if len(held) != maxPerIPPasswordChecks {
		t.Fatalf("reserved %d per-IP slots, want %d", len(held), maxPerIPPasswordChecks)
	}
	for _, finish := range held {
		finish(false)
	}
	for i := len(held); i < rateLimitMax; i++ {
		finish, _ := auth.BeginLogin("client", "admin", now)
		if finish == nil {
			t.Fatal("attempt refused too early")
		}
		finish(false)
	}
	if finish, retry := auth.BeginLogin("client", "admin", now); finish != nil || retry <= 0 {
		t.Fatal("missing (IP, username) cooldown")
	}
	if err := auth.AdvanceEpoch(42, func(uint64) error { return context.Canceled }); err == nil || auth.SessionEpoch() != 1 {
		t.Fatal("failed write published an epoch")
	}
	if err := auth.AdvanceEpoch(42, func(uint64) error { return nil }); err != nil || auth.SessionEpoch() != 43 {
		t.Fatal("restored epoch was not advanced")
	}
}

func TestOriginEvidence(t *testing.T) {
	public, _ := PanelOrigin("https://panel.example:443")
	r := httptest.NewRequest(http.MethodPatch, "https://panel.example/api/settings", nil)
	r.Header.Set("Origin", "https://panel.example")
	if !AcceptsPanelRequest(r, public) {
		t.Fatal("default HTTPS port was rejected")
	}
	r.Header.Set("Sec-Fetch-Site", "same-site")
	if AcceptsPanelRequest(r, public) {
		t.Fatal("same-site write accepted")
	}
	r.Header.Del("Sec-Fetch-Site")
	r.Header.Del("Origin")
	if AcceptsPanelRequest(r, public) {
		t.Fatal("write accepted without origin or request marker")
	}
	r.Header.Set("X-Hoprism-Request", "1")
	if !AcceptsPanelRequest(r, public) {
		t.Fatal("explicit client request rejected")
	}
	r.Header.Del("X-Hoprism-Request")
	r.Header.Set("Sec-Fetch-Mode", "cors")
	if AcceptsPanelRequest(r, public) {
		t.Fatal("browser write without origin evidence accepted")
	}
}

func TestIPv6PrefixBucketingAndCleanClientHeadroom(t *testing.T) {
	auth, err := NewAuthenticator(AuthOptions{
		SessionSecret: []byte("0123456789abcdef0123456789abcdef"),
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for i := range rateLimitMax {
		ip := fmt.Sprintf("2001:db8:abcd:0001::%x", i+1)
		finish, retry := auth.BeginLogin(ip, "admin", now)
		if finish == nil || retry != 0 {
			t.Fatalf("unexpected early limit on attempt %d: %v", i, retry)
		}
		finish(false)
	}
	if finish, retry := auth.BeginLogin("2001:db8:abcd:0001::ffff", "admin", now); finish != nil || retry <= 0 {
		t.Fatal("expected IPv6 /64 rotation to be rate limited")
	}
	// Clean admin IP must still be allowed even after globalSuspectLimit (80) suspect attempts across other usernames.
	for i := range globalSuspectLimit {
		finish, _ := auth.BeginLogin(fmt.Sprintf("198.51.100.%d", i%20+1), fmt.Sprintf("probe-%d", i%20+1), now)
		if finish != nil {
			finish(false)
		}
	}
	if finish, retry := auth.BeginLogin("203.0.113.10", "admin", now); finish == nil || retry != 0 {
		t.Fatalf("clean client blocked by suspect attempts: retry=%v", retry)
	} else {
		finish(true)
	}
	// Distributed brute force against the same username is bounded by acctRateLimitMax.
	for i := range acctRateLimitMax {
		finish, retry := auth.BeginLogin(fmt.Sprintf("192.0.2.%d", i+1), "targeted", now)
		if finish == nil || retry != 0 {
			t.Fatalf("unexpected early per-account limit on attempt %d: %v", i, retry)
		}
		finish(false)
	}
	if finish, retry := auth.BeginLogin("203.0.113.99", "targeted", now); finish != nil || retry <= 0 {
		t.Fatalf("expected distributed per-account brute force to be limited, got retry=%v", retry)
	}
}

func TestRateLimitEvictionPreservesActiveLockouts(t *testing.T) {
	auth, err := NewAuthenticator(AuthOptions{
		SessionSecret: []byte("0123456789abcdef0123456789abcdef"),
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for range rateLimitMax {
		finish, retry := auth.BeginLogin("198.51.100.77", "victim", now)
		if finish == nil || retry != 0 {
			t.Fatalf("unexpected early limit: %v", retry)
		}
		finish(false)
	}
	// Populate more than maxRateLimitKeys distinct unlocked keys.
	auth.rateMu.Lock()
	for i := range maxRateLimitKeys + 50 {
		auth.failures[fmt.Sprintf("203.0.113.%d|user-%d", i%250, i)] = []time.Time{now}
	}
	auth.rateMu.Unlock()
	if finish, retry := auth.BeginLogin("198.51.100.77", "victim", now); finish != nil || retry <= 0 {
		t.Fatalf("expected active lockout to survive rate-limit eviction, got retry=%v", retry)
	}
}

func TestValidPasswordHashCostBounds(t *testing.T) {
	valid, err := HashPassword("strong-passphrase")
	if err != nil {
		t.Fatal(err)
	}
	if !ValidPasswordHash(valid) {
		t.Fatal("expected generated bcrypt hash to be valid")
	}
	// Cost 04 hash must be rejected.
	if ValidPasswordHash("$2a$04$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy") {
		t.Fatal("expected low-cost bcrypt hash to be rejected")
	}
	// Cost 20 hash must be rejected.
	if ValidPasswordHash("$2a$20$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy") {
		t.Fatal("expected excessive-cost bcrypt hash to be rejected")
	}
}

func TestIsSecureRequestRejectsSpoofedPublicHost(t *testing.T) {
	public, err := PanelOrigin("https://panel.example")
	if err != nil {
		t.Fatal(err)
	}

	authWithProxy, err := NewAuthenticator(AuthOptions{
		SessionSecret:     []byte("0123456789abcdef0123456789abcdef"),
		TrustedProxyCIDRs: "10.0.0.0/8",
		PublicOrigin:      public,
	})
	if err != nil {
		t.Fatal(err)
	}
	untrusted := httptest.NewRequest(http.MethodGet, "http://panel.example/api/auth/session", nil)
	untrusted.RemoteAddr = "203.0.113.5:12345"
	if authWithProxy.IsSecureRequest(untrusted) {
		t.Fatal("untrusted peer spoofing Host must not be treated as HTTPS")
	}
	trusted := httptest.NewRequest(http.MethodGet, "http://panel.example/api/auth/session", nil)
	trusted.RemoteAddr = "10.1.2.3:8443"
	if !authWithProxy.IsSecureRequest(trusted) {
		t.Fatal("trusted proxy matching HTTPS public origin should be treated as HTTPS")
	}

	authNoProxy, err := NewAuthenticator(AuthOptions{
		SessionSecret: []byte("0123456789abcdef0123456789abcdef"),
		PublicOrigin:  public,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, peer := range []string{"127.0.0.1:45678", "172.18.0.2:45678"} {
		r := httptest.NewRequest(http.MethodGet, "http://panel.example/api/auth/session", nil)
		r.RemoteAddr = peer
		if !authNoProxy.IsSecureRequest(r) {
			t.Fatalf("local/private peer %s should be treated as HTTPS for configured HTTPS origin", peer)
		}
	}
	publicPeer := httptest.NewRequest(http.MethodGet, "http://panel.example/api/auth/session", nil)
	publicPeer.RemoteAddr = "203.0.113.5:12345"
	if authNoProxy.IsSecureRequest(publicPeer) {
		t.Fatal("public peer over plain HTTP must not be treated as HTTPS")
	}
}

func TestSuccessfulLoginDoesNotResetIPWideFailures(t *testing.T) {
	auth, err := NewAuthenticator(AuthOptions{
		SessionSecret: []byte("0123456789abcdef0123456789abcdef"),
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	const ip = "198.51.100.50"
	for range rateLimitMax {
		finish, retry := auth.BeginLogin(ip, "victim1", now)
		if finish == nil || retry != 0 {
			t.Fatalf("unexpected limit on victim1: %v", retry)
		}
		finish(false)
	}
	for range rateLimitMax - 1 {
		finish, retry := auth.BeginLogin(ip, "victim2", now)
		if finish == nil || retry != 0 {
			t.Fatalf("unexpected limit on victim2: %v", retry)
		}
		finish(false)
	}
	// A successful login on an attacker-owned account must only remove its own attempt.
	finishAttacker, retry := auth.BeginLogin(ip, "attacker", now.Add(time.Millisecond))
	if finishAttacker == nil || retry != 0 {
		t.Fatalf("expected attacker attempt to succeed within budget, got retry=%v", retry)
	}
	finishAttacker(true)

	finishLast, retry := auth.BeginLogin(ip, "victim2", now.Add(2*time.Millisecond))
	if finishLast == nil || retry != 0 {
		t.Fatalf("expected 1 remaining slot in IP-wide bucket, got retry=%v", retry)
	}
	finishLast(false)

	if finish, retry := auth.BeginLogin(ip, "victim3", now.Add(3*time.Millisecond)); finish != nil || retry <= 0 {
		t.Fatal("expected IP-wide failure bucket to remain enforced after unrelated successful login")
	}
}
