package coreclient

import (
	"encoding/json"
	"testing"
)

func TestVisibleRuntimeConfigWhitelistsPublicFields(t *testing.T) {
	raw := []byte(`{"mode":"rule","secret":"private","authentication":["user:pass"],"tun":{"enable":true,"dns-hijack":["any:53"]}}`)
	visible, err := VisibleRuntimeConfig(raw, "mihomo")
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(visible)
	if err != nil || string(data) != `{"mode":"rule","tun":{"enable":true}}` {
		t.Fatalf("unexpected public config %s: %v", data, err)
	}
	if _, err := VisibleRuntimeConfig([]byte("[]"), "mihomo"); err == nil {
		t.Fatal("accepted array as runtime config")
	}
}
