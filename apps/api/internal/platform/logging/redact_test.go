package logging

import (
	"errors"
	"net/url"
	"strings"
	"testing"
)

func TestRedactPACPath(t *testing.T) {
	path := "/proxy-pac/private-token/proxy.pac"
	if strings.Contains(RedactPath(path), "private-token") || RedactPath("/api/backends") != "/api/backends" {
		t.Fatal("unexpected request path redaction")
	}
}

func TestRedactURLErrorStripsPathAndQueryTokens(t *testing.T) {
	err := &url.Error{
		Op:  "Get",
		URL: "https://user:pass@feed.example.com/private/secret-path?sig=abc123&X-Amz-Signature=xyz",
		Err: errors.New("connection refused"),
	}
	redacted := RedactError(err)
	for _, sensitive := range []string{"user", "pass", "secret-path", "abc123", "xyz"} {
		if strings.Contains(redacted, sensitive) {
			t.Fatalf("RedactError leaked %q in %q", sensitive, redacted)
		}
	}
	if !strings.Contains(redacted, "https://feed.example.com") {
		t.Fatalf("expected scheme://host preserved in %q", redacted)
	}
}
