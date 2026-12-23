package observability

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMetricsBearerAuthentication(t *testing.T) {
	handler := NewRegistry().Handler(nil, func() int64 { return 123 }, "metrics-test")
	for _, tc := range []struct {
		method, auth string
		status       int
	}{
		{"GET", "", http.StatusUnauthorized},
		{"GET", "Bearer wrong", http.StatusUnauthorized},
		{"POST", "Bearer metrics-test", http.StatusMethodNotAllowed},
		{"GET", "Bearer metrics-test", http.StatusOK},
	} {
		req := httptest.NewRequest(tc.method, "/metrics", nil)
		req.Header.Set("Authorization", tc.auth)
		response := httptest.NewRecorder()
		handler(response, req)
		if response.Code != tc.status || strings.Contains(response.Body.String(), "hoprism_db_size_bytes 123") != (tc.status == http.StatusOK) {
			t.Fatalf("%s: expected %d, got %d", tc.method, tc.status, response.Code)
		}
	}
}
