package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestWebhookSSRFProtectionConfigTestAndDedup(t *testing.T) {
	t.Setenv("HOPRISM_MASTER_KEY", "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff")

	var hits atomic.Int32
	var lastSig, lastBody string
	hookServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		lastSig = r.Header.Get("X-Hoprism-Webhook-Signature")
		raw, _ := io.ReadAll(r.Body)
		lastBody = string(raw)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer hookServer.Close()

	dashboard := isolatedApp(t, "http://127.0.0.1:1")
	router := dashboard.routes()

	publicHTTP := httptest.NewRecorder()
	router.ServeHTTP(publicHTTP, newPanelRequest(http.MethodPut, "http://localhost/api/notifications/webhook",
		strings.NewReader(`{"enabled":true,"template":"generic","url":"http://example.org/hook"}`)))
	if publicHTTP.Code != http.StatusBadRequest || !strings.Contains(publicHTTP.Body.String(), "WEBHOOK_HTTPS_REQUIRED") {
		t.Fatalf("public HTTP webhook: %d %s", publicHTTP.Code, publicHTTP.Body.String())
	}

	// Save webhook targeting loopback before trusting 127.0.0.1
	payload, _ := json.Marshal(WebhookSettingsInput{
		Enabled:             true,
		Template:            WebhookSettingsInputTemplateGeneric,
		Url:                 &hookServer.URL,
		Secret:              new("hook-secret"),
		OnRefreshError:      true,
		ExpireWarningDays:   7,
		QuotaWarningPercent: 80,
	})
	recSave := httptest.NewRecorder()
	router.ServeHTTP(recSave, newPanelRequest(http.MethodPut, "http://localhost/api/notifications/webhook", bytes.NewReader(payload)))
	if recSave.Code != http.StatusNoContent {
		t.Fatalf("SaveWebhook failed: %d %s", recSave.Code, recSave.Body.String())
	}

	// ReadWebhook must not echo secret or full URL
	recRead := httptest.NewRecorder()
	router.ServeHTTP(recRead, httptest.NewRequest(http.MethodGet, "http://localhost/api/notifications/webhook", nil))
	if strings.Contains(recRead.Body.String(), "hook-secret") || strings.Contains(recRead.Body.String(), hookServer.URL) {
		t.Fatalf("ReadWebhook leaked secret or full URL: %s", recRead.Body.String())
	}

	// TestWebhook must block private/HTTP loopback until trusted
	recTestBlocked := httptest.NewRecorder()
	router.ServeHTTP(recTestBlocked, newPanelRequest(http.MethodPost, "http://localhost/api/notifications/webhook/test", nil))
	if recTestBlocked.Code != http.StatusBadGateway {
		t.Fatalf("expected SSRF block on untrusted loopback webhook, got %d", recTestBlocked.Code)
	}

	// Allow 127.0.0.1 in trusted source hosts and wire loopback lookup
	_, _ = dashboard.db.Exec(`INSERT OR REPLACE INTO kv VALUES('trusted-hosts','["127.0.0.1"]')`)
	dashboard.sourceNetwork = &sourceNetwork{
		Lookup: func(context.Context, string, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
		Dial: (&net.Dialer{Timeout: 8 * time.Second}).DialContext,
	}

	recTestOK := httptest.NewRecorder()
	router.ServeHTTP(recTestOK, newPanelRequest(http.MethodPost, "http://localhost/api/notifications/webhook/test", strings.NewReader(`{"message":"hello hook"}`)))
	if recTestOK.Code != http.StatusNoContent || hits.Load() != 1 {
		t.Fatalf("TestWebhook failed: code=%d hits=%d body=%s", recTestOK.Code, hits.Load(), recTestOK.Body.String())
	}
	mac := hmac.New(sha256.New, []byte("hook-secret"))
	mac.Write([]byte(lastBody))
	wantSig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	if lastSig != wantSig {
		t.Fatalf("webhook signature mismatch: got %q want %q", lastSig, wantSig)
	}

	// Check 24h dedup on expiring & quota alerts
	if _, err := dashboard.saveProfile(t.Context(), "p1", ProfileInput{
		Name:    "VIP",
		Content: "proxies: [{name: N1, type: direct}]\nrules: ['MATCH,DIRECT']\n",
	}, false, "offline"); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	_, _ = dashboard.db.Exec(`UPDATE profiles SET summary=json_set(summary,'$.usage',json_object('expire',?,'upload',450,'download',450,'total',1000)) WHERE id='p1'`, now.Add(48*time.Hour).Unix())

	dashboard.checkSubscriptionNotifications(t.Context(), now)
	dashboard.checkSubscriptionNotifications(t.Context(), now.Add(10*time.Minute))
	// 1 test + 1 expire + 1 quota = 3 total hits (second run deduplicated)
	if hits.Load() != 3 {
		t.Fatalf("expected 3 webhook hits after dedup, got %d", hits.Load())
	}
	var alert struct{ Backend string }
	if json.Unmarshal([]byte(lastBody), &alert) != nil || alert.Backend != "Mihomo" {
		t.Fatal("subscription alert must identify the controller by its display name")
	}
}

func TestWebhookRedactsTransportErrorsAndResetsCredentials(t *testing.T) {
	sensitive := "https://example.org/bot-private-token/message?key=private-key"
	for _, cause := range []error{context.DeadlineExceeded, &net.DNSError{Name: sensitive, Err: "unknown host"}, &url.Error{Op: "send", URL: sensitive, Err: context.Canceled}} {
		safe := webhookFailure(&url.Error{Op: "Post", URL: sensitive, Err: cause})
		if safe == nil || strings.Contains(safe.Error(), "private-") {
			t.Fatalf("unexpected webhook result: %v", safe)
		}
	}
	app := isolatedApp(t, "http://127.0.0.1:1")
	router := app.routes()
	save := func(target string, secret *string) {
		payload, err := json.Marshal(WebhookSettingsInput{Enabled: true, Template: WebhookSettingsInputTemplateGeneric, Url: &target, Secret: secret, ExpireWarningDays: 7, QuotaWarningPercent: 80})
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, newPanelRequest(http.MethodPut, "http://localhost/api/notifications/webhook", bytes.NewReader(payload)))
		if rec.Code != http.StatusNoContent {
			t.Fatalf("save status %d", rec.Code)
		}
	}
	save(sensitive, new("private-secret"))
	save(sensitive, nil)
	if cfg, err := app.loadWebhook(); err != nil || cfg.Secret == "" {
		t.Fatal("unchanged destination lost its secret")
	}
	save("https://example.org/new", nil)
	if cfg, err := app.loadWebhook(); err != nil || cfg.Secret != "" {
		t.Fatal("new destination inherited the previous secret")
	}
}
