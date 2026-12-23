package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"hoprism/internal/contract"
)

func TestMediaCatalogRequiresReportedHTTPPort(t *testing.T) {
	for _, test := range []struct {
		name       string
		status     int
		config     string
		wantStatus int
		wantBody   string
	}{
		{"no HTTP listener", 200, `{"port":0,"mixed-port":0,"socks-port":7891}`, 200, "[]"},
		{"controller rejected credentials", 401, `{}`, 502, `"controller"`},
		{"invalid port response", 200, `{"mixed-port":"invalid"}`, 502, "无法读取内核代理端口"},
	} {
		t.Run(test.name, func(t *testing.T) {
			controller := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/configs" {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
				}
				w.WriteHeader(test.status)
				_, _ = io.WriteString(w, test.config)
			}))
			defer controller.Close()
			dashboard := isolatedApp(t, controller.URL)
			result := httptest.NewRecorder()
			dashboard.MediaItems(result, httptest.NewRequest(http.MethodGet, "/unlock", nil), "primary", contract.MediaItemsParams{})
			if result.Code != test.wantStatus || !strings.Contains(result.Body.String(), test.wantBody) {
				t.Fatalf("unexpected catalog response: %d %s", result.Code, result.Body.String())
			}
		})
	}
}
