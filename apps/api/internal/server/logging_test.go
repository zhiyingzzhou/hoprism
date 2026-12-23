package server

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"hoprism/internal/platform/logging"
)

func TestRequestTelemetryRequestIDAndPanicRecovery(t *testing.T) {
	var buf bytes.Buffer
	restore := logging.SetLogger(logging.New(&buf, "info", "json"))
	defer restore()

	handler := logging.TelemetryMiddleware(nil, func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "internal server error", http.StatusInternalServerError)
	}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/panic" {
			panic("boom Bearer supersecret123")
		}
		if r.URL.Path == "/fail" {
			failErr(w, r, http.StatusInternalServerError, "内部错误", errors.New("Authorization: Bearer topsecret-xyz https://alice:pass@feed.invalid/sub"))
			return
		}
		w.WriteHeader(http.StatusOK)
	}))

	// Safe passthrough
	req := httptest.NewRequest(http.MethodGet, "http://localhost/ok", nil)
	req.Header.Set("X-Request-Id", "req-abc_123")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if got := rec.Header().Get("X-Request-Id"); got != "req-abc_123" {
		t.Fatalf("expected request id passthrough, got %q", got)
	}

	// Reject unsafe request id
	badReq := httptest.NewRequest(http.MethodGet, "http://localhost/ok", nil)
	badReq.Header.Set("X-Request-Id", "bad\ninjection")
	badRec := httptest.NewRecorder()
	handler.ServeHTTP(badRec, badReq)
	generatedID := regexp.MustCompile(`^(?:[0-9a-f]{24}|req-[0-9]+)$`)
	if got := badRec.Header().Get("X-Request-Id"); !generatedID.MatchString(got) {
		t.Fatalf("unsafe request id was not replaced: %q", got)
	}

	// Panic recovery
	panicReq := httptest.NewRequest(http.MethodGet, "http://localhost/panic", nil)
	panicRec := httptest.NewRecorder()
	handler.ServeHTTP(panicRec, panicReq)
	if panicRec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on panic, got %d", panicRec.Code)
	}

	// Error redaction
	failReq := httptest.NewRequest(http.MethodGet, "http://localhost/fail", nil)
	failRec := httptest.NewRecorder()
	handler.ServeHTTP(failRec, failReq)
	if failRec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on failErr, got %d", failRec.Code)
	}

	logged := buf.String()
	if strings.Contains(logged, "topsecret-xyz") || strings.Contains(logged, "alice:pass") {
		t.Fatalf("secret leaked into structured log: %s", logged)
	}
	if !strings.Contains(logged, "[REDACTED]") {
		t.Fatalf("expected redaction marker in log: %s", logged)
	}
}
