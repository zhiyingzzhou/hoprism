package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func hasHanRune(s string) bool {
	for _, r := range s {
		if r >= 0x4e00 && r <= 0x9fff {
			return true
		}
	}
	return false
}

func TestBilingualErrorResponses(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	controller := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprintf(w, `{"mixed-port":%d}`, closedPort)
	}))
	defer controller.Close()

	dashboard := isolatedApp(t, controller.URL)
	handler := dashboard.routes()

	var generation string
	if err := dashboard.getKV("panel-generation", &generation); err != nil {
		t.Fatal(err)
	}
	ep, err := dashboard.endpoint("primary")
	if err != nil {
		t.Fatal(err)
	}

	call := func(method, target string, body []byte, lang string) (int, Problem) {
		t.Helper()
		var reader *bytes.Reader
		if body != nil {
			reader = bytes.NewReader(body)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := newPanelRequest(method, "http://localhost"+target, reader)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if method != http.MethodGet && method != http.MethodHead {
			req.Header.Set("Origin", "http://localhost")
			req.Header.Set("X-Hoprism-Generation", generation)
			if strings.HasPrefix(target, "/api/backends/primary/") {
				req.Header.Set("X-Hoprism-Source", ep.SourceVersion)
			}
		}
		if lang != "" {
			req.Header.Set("Accept-Language", lang)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		var p Problem
		if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
			t.Fatalf("%s %s (%s): invalid problem JSON %q: %v", method, target, lang, rec.Body.String(), err)
		}
		return rec.Code, p
	}

	t.Run("backend invalid url field validation", func(t *testing.T) {
		payload := []byte(`{"name":"Test","kind":"mihomo","url":"ftp://example.com"}`)
		enStatus, enProb := call(http.MethodPost, "/api/backends", payload, "en-US")
		zhStatus, zhProb := call(http.MethodPost, "/api/backends", payload, "zh-CN")
		if enStatus != http.StatusBadRequest || zhStatus != http.StatusBadRequest {
			t.Fatalf("unexpected status: en=%d zh=%d", enStatus, zhStatus)
		}
		if ptr(enProb.Field) != "url" || ptr(zhProb.Field) != "url" {
			t.Fatalf("expected field=url, got en=%v zh=%v", enProb.Field, zhProb.Field)
		}
		if ptr(enProb.Code) != "INVALID_CONTROLLER_URL" || ptr(zhProb.Code) != "INVALID_CONTROLLER_URL" {
			t.Fatalf("expected code=INVALID_CONTROLLER_URL, got en=%v zh=%v", enProb.Code, zhProb.Code)
		}
		if hasHanRune(enProb.Detail) || !hasHanRune(zhProb.Detail) {
			t.Fatalf("localization mismatch: en=%q zh=%q", enProb.Detail, zhProb.Detail)
		}
	})

	t.Run("profile invalid url SourceError", func(t *testing.T) {
		payload := []byte(`{"name":"Bad","url":"not-a-url","content":""}`)
		enStatus, enProb := call(http.MethodPost, "/api/backends/primary/profiles", payload, "en-US")
		zhStatus, zhProb := call(http.MethodPost, "/api/backends/primary/profiles", payload, "zh-CN")
		if enStatus != http.StatusUnprocessableEntity || zhStatus != http.StatusUnprocessableEntity {
			t.Fatalf("unexpected status: en=%d zh=%d", enStatus, zhStatus)
		}
		if enProb.Source == nil || enProb.Source.Reason != SourceURL || zhProb.Source == nil || zhProb.Source.Reason != SourceURL {
			t.Fatalf("expected SourceURL, got en=%+v zh=%+v", enProb.Source, zhProb.Source)
		}
		if hasHanRune(enProb.Detail) || !hasHanRune(zhProb.Detail) {
			t.Fatalf("localization mismatch: en=%q zh=%q", enProb.Detail, zhProb.Detail)
		}
	})

	t.Run("metrics history invalid range param", func(t *testing.T) {
		enStatus, enProb := call(http.MethodGet, "/api/backends/primary/metrics/history?range=invalid", nil, "en-US")
		zhStatus, zhProb := call(http.MethodGet, "/api/backends/primary/metrics/history?range=invalid", nil, "zh-CN")
		if enStatus != http.StatusBadRequest || zhStatus != http.StatusBadRequest {
			t.Fatalf("unexpected status: en=%d zh=%d", enStatus, zhStatus)
		}
		if ptr(enProb.Field) != "range" || ptr(enProb.Code) != "INVALID_PARAM" || ptr(zhProb.Code) != "INVALID_PARAM" {
			t.Fatalf("unexpected metadata: en=%+v zh=%+v", enProb, zhProb)
		}
		if hasHanRune(enProb.Detail) || !hasHanRune(zhProb.Detail) {
			t.Fatalf("localization mismatch: en=%q zh=%q", enProb.Detail, zhProb.Detail)
		}
	})

	t.Run("audit logs invalid limit param", func(t *testing.T) {
		enStatus, enProb := call(http.MethodGet, "/api/audit-logs?limit=0", nil, "en-US")
		zhStatus, zhProb := call(http.MethodGet, "/api/audit-logs?limit=0", nil, "zh-CN")
		if enStatus != http.StatusBadRequest || zhStatus != http.StatusBadRequest {
			t.Fatalf("unexpected status: en=%d zh=%d", enStatus, zhStatus)
		}
		if ptr(enProb.Field) != "limit" || ptr(enProb.Code) != "INVALID_PARAM" || ptr(zhProb.Code) != "INVALID_PARAM" {
			t.Fatalf("unexpected metadata: en=%+v zh=%+v", enProb, zhProb)
		}
		if hasHanRune(enProb.Detail) || !hasHanRune(zhProb.Detail) {
			t.Fatalf("localization mismatch: en=%q zh=%q", enProb.Detail, zhProb.Detail)
		}
	})

	t.Run("backend ip-info unreachable proxy port", func(t *testing.T) {
		enStatus, enProb := call(http.MethodGet, "/api/backends/primary/ip-info", nil, "en-US")
		zhStatus, zhProb := call(http.MethodGet, "/api/backends/primary/ip-info", nil, "zh-CN")
		if enStatus != http.StatusBadGateway || zhStatus != http.StatusBadGateway {
			t.Fatalf("unexpected status: en=%d zh=%d", enStatus, zhStatus)
		}
		if ptr(enProb.Code) != "IPINFO_PROXY_UNREACHABLE" || ptr(zhProb.Code) != "IPINFO_PROXY_UNREACHABLE" {
			t.Fatalf("unexpected code: en=%v zh=%v", enProb.Code, zhProb.Code)
		}
		if hasHanRune(enProb.Detail) || !strings.Contains(zhProb.Detail, "无法连接内核代理端口") {
			t.Fatalf("localization mismatch: en=%q zh=%q", enProb.Detail, zhProb.Detail)
		}
	})

	t.Run("webhook field validation", func(t *testing.T) {
		cases := []struct {
			name  string
			body  string
			field string
			code  string
		}{
			{"missing url when enabled", `{"enabled":true,"template":"generic","onRefreshError":true,"expireWarningDays":7,"quotaWarningPercent":90}`, "url", "WEBHOOK_URL_REQUIRED"},
			{"invalid url", `{"enabled":true,"template":"generic","url":"ftp://example.com","onRefreshError":true,"expireWarningDays":7,"quotaWarningPercent":90}`, "url", "INVALID_WEBHOOK_URL"},
			{"expire days range", `{"enabled":false,"template":"generic","onRefreshError":true,"expireWarningDays":91,"quotaWarningPercent":90}`, "expireWarningDays", "INVALID_WEBHOOK_THRESHOLD"},
			{"quota pct range", `{"enabled":false,"template":"generic","onRefreshError":true,"expireWarningDays":7,"quotaWarningPercent":101}`, "quotaWarningPercent", "INVALID_WEBHOOK_THRESHOLD"},
		}
		for _, tc := range cases {
			enStatus, enProb := call(http.MethodPut, "/api/notifications/webhook", []byte(tc.body), "en-US")
			zhStatus, zhProb := call(http.MethodPut, "/api/notifications/webhook", []byte(tc.body), "zh-CN")
			if enStatus != http.StatusBadRequest || zhStatus != http.StatusBadRequest {
				t.Fatalf("%s: unexpected status en=%d zh=%d", tc.name, enStatus, zhStatus)
			}
			if ptr(enProb.Field) != tc.field || ptr(zhProb.Field) != tc.field {
				t.Fatalf("%s: expected field=%s, got en=%v zh=%v", tc.name, tc.field, enProb.Field, zhProb.Field)
			}
			if ptr(enProb.Code) != tc.code || ptr(zhProb.Code) != tc.code {
				t.Fatalf("%s: expected code=%s, got en=%v zh=%v", tc.name, tc.code, enProb.Code, zhProb.Code)
			}
			if hasHanRune(enProb.Detail) || !hasHanRune(zhProb.Detail) {
				t.Fatalf("%s: localization mismatch en=%q zh=%q", tc.name, enProb.Detail, zhProb.Detail)
			}
		}
	})

	t.Run("geoip lookup and custom url field validation", func(t *testing.T) {
		enStatus, enProb := call(http.MethodGet, "/api/geoip/lookup?ip=not-an-ip", nil, "en-US")
		zhStatus, zhProb := call(http.MethodGet, "/api/geoip/lookup?ip=not-an-ip", nil, "zh-CN")
		if enStatus != http.StatusBadRequest || zhStatus != http.StatusBadRequest {
			t.Fatalf("geoip lookup: unexpected status en=%d zh=%d", enStatus, zhStatus)
		}
		if ptr(enProb.Field) != "ip" || ptr(zhProb.Field) != "ip" || ptr(zhProb.Code) != "INVALID_IP" {
			t.Fatalf("geoip lookup: unexpected metadata en=%+v zh=%+v", enProb, zhProb)
		}

		for _, tc := range []struct {
			body  string
			field string
		}{
			{`{"ipv4Url":"ftp://example.com/v4.csv"}`, "ipv4Url"},
			{`{"ipv6Url":"http://insecure.example.com/v6.csv"}`, "ipv6Url"},
		} {
			s, p := call(http.MethodPost, "/api/geoip/update", []byte(tc.body), "zh-CN")
			if s != http.StatusBadRequest || ptr(p.Field) != tc.field {
				t.Fatalf("geoip update %s: status=%d prob=%+v", tc.field, s, p)
			}
		}
	})
}
