package pac

import (
	"strings"
	"testing"

	"hoprism/internal/contract"
)

func TestMixedPortWithBypassRules(t *testing.T) {
	draft := contract.ProxyPACDraft{
		Proxy:     "http://127.0.0.1:7890",
		MixedPort: true,
		Bypass:    []string{"example.org", " example.org "},
	}
	normalized, source, err := Prepare(t.Context(), make(chan struct{}, 1), draft)
	if err != nil {
		t.Fatal(err)
	}
	if len(normalized.Bypass) != 1 || !strings.Contains(source, "PROXY 127.0.0.1:7890; SOCKS5 127.0.0.1:7890; DIRECT;") {
		t.Fatalf("unexpected PAC: %s", source)
	}
}
