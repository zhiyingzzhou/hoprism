package security

import (
	"net/http"
	"strings"
	"testing"
)

func TestClientIPRejectsSpoofedHeadersFromUntrustedPeers(t *testing.T) {
	auth, err := NewAuthenticator(AuthOptions{
		TrustedProxyCIDRs: "127.0.0.1/32",
		SessionSecret:     []byte("0123456789abcdef0123456789abcdef"),
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptestRequest("127.0.0.1:1234", "198.51.100.7")
	if got := auth.ClientIP(req); got != "198.51.100.7" {
		t.Fatalf("trusted proxy ClientIP = %q, want 198.51.100.7", got)
	}
	untrusted := httptestRequest("203.0.113.9:5555", "198.51.100.7")
	if got := auth.ClientIP(untrusted); got != "203.0.113.9" {
		t.Fatalf("untrusted ClientIP = %q, want 203.0.113.9", got)
	}
}

func httptestRequest(remoteAddr, xff string) *http.Request {
	req, _ := http.NewRequest(http.MethodGet, "http://localhost/", nil)
	req.RemoteAddr = remoteAddr
	if xff != "" {
		req.Header.Set("X-Forwarded-For", xff)
	}
	return req
}

func TestUserPermissionScopingAndDisabledUser(t *testing.T) {
	hash, err := HashPassword("s3cr3t-pass!")
	if err != nil {
		t.Fatal(err)
	}
	auth, err := NewAuthenticator(AuthOptions{
		SessionSecret: []byte("0123456789abcdef0123456789abcdef"),
	})
	if err != nil {
		t.Fatal(err)
	}
	disabled := &UserSnapshot{
		ID:           "usr-disabled",
		Username:     "locked",
		PasswordHash: hash,
		Role:         RoleUser,
		BackendScope: ScopeAll,
		Disabled:     true,
		TokenVersion: 1,
	}
	scoped := &UserSnapshot{
		ID:           "usr-scoped",
		Username:     "scoped",
		PasswordHash: hash,
		Role:         RoleUser,
		BackendScope: ScopeSelected,
		BackendPerms: map[string]BackendPerm{"be-read": PermReadonly, "be-op": PermOperate},
		TokenVersion: 1,
	}
	auth.ReplaceSnapshot([]*UserSnapshot{disabled, scoped})

	if _, ok := auth.VerifyCredentials("locked", "s3cr3t-pass!"); ok {
		t.Fatal("disabled user must fail VerifyCredentials")
	}
	if !scoped.CanReadBackend("be-read") || scoped.CanOperateBackend("be-read") {
		t.Fatal("readonly backend perm mismatch")
	}
	if !scoped.CanReadBackend("be-op") || !scoped.CanOperateBackend("be-op") {
		t.Fatal("operate backend perm mismatch")
	}
	if scoped.CanReadBackend("be-other") || scoped.CanOperateBackend("be-other") {
		t.Fatal("unassigned backend must not be accessible")
	}
}

func TestPasswordLimitIsMeasuredInBytes(t *testing.T) {
	if _, err := HashPassword(strings.Repeat("界", maxPasswordBytes/3+1)); err == nil {
		t.Fatal("accepted oversized password")
	}
}
