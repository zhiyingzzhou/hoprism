package server

import (
	"net/http/httptest"
	"testing"

	"hoprism/internal/config"
	"hoprism/internal/security"
)

func TestDirectEntryOriginBoundary(test *testing.T) {
	public, err := security.PanelOrigin("https://panel.example:8443")
	if err != nil {
		test.Fatal(err)
	}
	dashboard := &app{cfg: config.Config{PublicOrigin: public}}
	for _, sample := range []struct {
		host, origin, site string
		allowed            bool
	}{
		{"localhost:9280", "http://localhost:9280", "same-origin", true},
		{"127.0.0.1:9280", "", "", true},
		{"[::1]:9280", "http://[::1]:9280", "", true},
		{"192.168.1.10:9280", "http://192.168.1.10:9280", "same-origin", true},
		{"100.64.1.2:9280", "http://100.64.1.2:9280", "same-origin", true},
		{"203.0.113.5:9280", "http://203.0.113.5:9280", "same-origin", false},
		{"192.168.1.10:9280", "http://evil.example", "", false},
		{"192.168.1.10:9280", "", "cross-site", false},
		{"other.example", "http://other.example", "same-origin", false},
		{"localhost:9280", "https://localhost:9280", "", false},
		{"localhost:9280", "", "cross-site", false},
		{"localhost:9280", "null", "", false},
		{"panel.example:8443", "https://panel.example:8443", "same-origin", true},
		{"panel.example:8443", "http://panel.example:8443", "", false},
	} {
		request := httptest.NewRequest("GET", "http://"+sample.host+"/api/backends", nil)
		request.Header.Set("Origin", sample.origin)
		request.Header.Set("Sec-Fetch-Site", sample.site)
		if dashboard.acceptsPanelRequest(request) != sample.allowed {
			test.Errorf("unexpected decision for %+v", sample)
		}
	}
	for _, raw := range []string{"null", "https://*.example", "https://u@panel.example", "https://panel.example/settings", "https://panel.example?a=1"} {
		if _, err := security.PanelOrigin(raw); err == nil {
			test.Errorf("unexpected valid origin %q", raw)
		}
	}
	multi, err := security.PanelOrigins("https://panel.example, http://nas.local:9280")
	if err != nil || len(multi) != 2 {
		test.Fatalf("expected 2 valid origins, got %v (err=%v)", multi, err)
	}
	multiSrv := &app{cfg: config.Config{PublicOrigins: multi}}
	req := httptest.NewRequest("POST", "http://nas.local:9280/api/auth/login", nil)
	req.Header.Set("Origin", "http://nas.local:9280")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if !multiSrv.acceptsPanelRequest(req) {
		test.Errorf("expected secondary configured origin to be accepted")
	}
	httpsIPReq := httptest.NewRequest("POST", "http://192.168.1.10:9280/api/auth/login", nil)
	httpsIPReq.Header.Set("Origin", "https://192.168.1.10:9280")
	httpsIPReq.Header.Set("Sec-Fetch-Site", "same-origin")
	if !security.AcceptsPanelRequestWithOptions(httpsIPReq, nil, true) {
		test.Errorf("expected trusted-proxy HTTPS literal IP origin to be accepted")
	}
	if _, err := security.PanelOrigins("https://panel.example,"); err == nil {
		test.Errorf("expected trailing comma in PanelOrigins to fail")
	}
}
