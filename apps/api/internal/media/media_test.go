package media

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestCatalogItemsAndCheckValidation(t *testing.T) {
	items, err := Items(t.Context())
	if err != nil {
		t.Fatalf("Items returned error: %v", err)
	}
	if len(items) != 13 {
		t.Fatalf("expected 13 items, got %d", len(items))
	}
	wantNames := []string{
		"哔哩哔哩大陆", "哔哩哔哩港澳台", "ChatGPT Web", "Claude", "Gemini",
		"Muse AI", "YouTube Premium", "Bahamut Anime", "Netflix", "Disney+",
		"Prime Video", "Spotify", "TikTok",
	}
	for i, want := range wantNames {
		if items[i].Name != want || items[i].Status != "Pending" {
			t.Fatalf("item %d mismatch: got %+v, want name=%q Pending", i, items[i], want)
		}
	}

	proxyURL, _ := url.Parse("http://127.0.0.1:7890")
	if _, err := Check(t.Context(), "Unknown Service", proxyURL); err == nil {
		t.Fatal("expected error for unknown service")
	}
	if _, err := Check(t.Context(), "Claude", nil); err == nil {
		t.Fatal("expected error for nil proxy URL")
	}
}

func TestCountryCodeToEmoji(t *testing.T) {
	if got := countryCodeToEmoji("us"); got != "🇺🇸" {
		t.Fatalf("alpha-2 us = %q, want 🇺🇸", got)
	}
	if got := countryCodeToEmoji("USA"); got != "🇺🇸" {
		t.Fatalf("alpha-3 USA = %q, want 🇺🇸", got)
	}
	if got := countryCodeToEmoji("hk"); got != "🇭🇰" {
		t.Fatalf("alpha-2 hk = %q, want 🇭🇰", got)
	}
	if got := countryCodeToEmoji("ZZ"); got != "" {
		t.Fatalf("invalid alpha-2 ZZ = %q, want empty", got)
	}
	if got := countryCodeToEmoji("U"); got != "" {
		t.Fatalf("invalid len = %q, want empty", got)
	}
}

func TestExtractQuotedField(t *testing.T) {
	val, ok := extractQuotedField(`{"countryCode" : "US", "region": "JP"}`, "countryCode")
	if !ok || val != "US" {
		t.Fatalf("got (%q, %v), want (\"US\", true)", val, ok)
	}
	if _, ok := extractQuotedField(`{"count": 1}`, "count"); ok {
		t.Fatal("non-string field should return false")
	}
}

func TestBahamutPlaybackStatus(t *testing.T) {
	if got := bahamutPlaybackStatus(http.StatusOK, []byte(`{"animeSn":113514}`)); got != "Yes" {
		t.Fatalf("got %q, want Yes", got)
	}
	if got := bahamutPlaybackStatus(http.StatusOK, []byte(`{"error":{"code":1007,"message":"裝置驗證異常！"}}`)); got != "Failed (Device Verification Failed)" {
		t.Fatalf("got %q", got)
	}
	if got := bahamutPlaybackStatus(http.StatusOK, []byte(`{"error":{"code":-1,"message":"本內容未在您所在地區提供"}}`)); got != "No" {
		t.Fatalf("got %q, want No", got)
	}
	if got := bahamutPlaybackStatus(http.StatusOK, []byte(`{"message":"missing animeSn"}`)); got == "Yes" {
		t.Fatalf("missing animeSn should not be Yes")
	}
	if got := bahamutPlaybackStatus(http.StatusBadGateway, nil); got != "Failed (HTTP 502)" {
		t.Fatalf("got %q, want Failed (HTTP 502)", got)
	}
}

func TestChatGPTComplianceStatus(t *testing.T) {
	var consent map[string]any
	_ = json.Unmarshal([]byte(`{"cookie_consent_required":false}`), &consent)
	if got := chatGPTComplianceStatus(http.StatusOK, consent); got != "Yes" {
		t.Fatalf("got %q, want Yes", got)
	}
	if got := chatGPTComplianceStatus(http.StatusForbidden, nil); got != "Failed (HTTP 403)" {
		t.Fatalf("got %q, want Failed (HTTP 403)", got)
	}
	if got := chatGPTComplianceStatus(http.StatusOK, nil); got != "Failed (Invalid Compliance Response)" {
		t.Fatalf("got %q", got)
	}
	var unsupported map[string]any
	_ = json.Unmarshal([]byte(`{"error":{"code":"unsupported_country"}}`), &unsupported)
	if got := chatGPTComplianceStatus(http.StatusForbidden, unsupported); got != "Unsupported Country/Region" {
		t.Fatalf("got %q", got)
	}
}

func TestDisneyLocationStatus(t *testing.T) {
	yes, no := true, false
	if got := disneyLocationStatus(&yes); got != "Yes" {
		t.Fatalf("true -> %q", got)
	}
	if got := disneyLocationStatus(&no); got != "No" {
		t.Fatalf("false -> %q", got)
	}
	if got := disneyLocationStatus(nil); got != "Yes" {
		t.Fatalf("nil -> %q", got)
	}
}

func TestNetflixPublicTitle(t *testing.T) {
	localized, _ := url.Parse("https://www.netflix.com/hk-en/title/81280792")
	canonical, _ := url.Parse("https://www.netflix.com/title/81280792")
	home, _ := url.Parse("https://www.netflix.com/hk-en/")
	body := `<script type="application/ld+json">{"@type" : "TVSeries"}</script>`

	item, ok := netflixPublicTitle(localized, "81280792", body)
	if !ok || item.Status != "Yes" || item.Region == nil || *item.Region != "🇭🇰HK" {
		t.Fatalf("got (%+v, %v)", item, ok)
	}
	item, ok = netflixPublicTitle(canonical, "81280792", body)
	if !ok || item.Region != nil {
		t.Fatalf("canonical got (%+v, %v)", item, ok)
	}
	if _, ok := netflixPublicTitle(home, "81280792", body); ok {
		t.Fatal("home path should not match title")
	}
	if _, ok := netflixPublicTitle(localized, "81280792", "challenge"); ok {
		t.Fatal("challenge body should not match")
	}
}

func TestSpotifyDetermineStatusAndRegion(t *testing.T) {
	localized, _ := url.Parse("https://www.spotify.com/hk-zh/")
	account, _ := url.Parse("https://www.spotify.com/account/")
	if label, ok := spotifyExtractRegion(localized, ""); !ok || label != "🇭🇰HK" {
		t.Fatalf("got (%q, %v)", label, ok)
	}
	if _, ok := spotifyExtractRegion(account, ""); ok {
		t.Fatal("account URL should have no region")
	}
	if got := spotifyDetermineStatus(http.StatusOK, "Spotify"); got != "Yes" {
		t.Fatalf("got %q", got)
	}
	if got := spotifyDetermineStatus(http.StatusForbidden, ""); got != "Failed (HTTP 403)" {
		t.Fatalf("got %q", got)
	}
	if got := spotifyDetermineStatus(http.StatusOK, "not available in your country"); got != "No" {
		t.Fatalf("got %q", got)
	}
}

func TestTikTokDetermineStatusAndRegion(t *testing.T) {
	generic := `<title>TikTok</title><script>{"region":"SG"}</script>`
	if got := tikTokDetermineStatus(http.StatusOK, generic); got != "Yes" {
		t.Fatalf("got %q", got)
	}
	if _, ok := tikTokExtractRegion(generic); ok {
		t.Fatal("generic page without rehydration marker should not extract region")
	}
	if got := tikTokDetermineStatus(http.StatusOK, "TikTok is not available in your region"); got != "No" {
		t.Fatalf("got %q", got)
	}
	rehydrated := `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{"region":"JP"}</script>`
	if label, ok := tikTokExtractRegion(rehydrated); !ok || label != "🇯🇵JP" {
		t.Fatalf("got (%q, %v)", label, ok)
	}
}

func TestYouTubeDetermineStatus(t *testing.T) {
	if got := youtubeDetermineStatus(http.StatusOK, "<title>YouTube Premium</title>"); got != "Yes" {
		t.Fatalf("got %q", got)
	}
	if got := youtubeDetermineStatus(http.StatusBadGateway, "ok"); got != "Failed" {
		t.Fatalf("got %q", got)
	}
	if got := youtubeDetermineStatus(http.StatusOK, "Premium is not available in your region"); got != "No" {
		t.Fatalf("got %q", got)
	}
}

func TestCheckedItemProducesUTCAndBahamutReportsHTTPStatus(t *testing.T) {
	item := checkedItem("Claude", "Yes", nil)
	if item.CheckTime == nil {
		t.Fatal("expected check time")
	}
	parsed, err := time.Parse(time.RFC3339, *item.CheckTime)
	if err != nil {
		t.Fatalf("check_time %q is not RFC3339: %v", *item.CheckTime, err)
	}
	if _, offset := parsed.Zone(); offset != 0 {
		t.Fatalf("expected UTC offset 0, got %d", offset)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	defer srv.Close()
	res := func() string {
		// Verify status formatting via client transport override
		client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusForbidden, Body: http.NoBody, Header: make(http.Header), Request: req}, nil
		})}
		return checkBahamutAnime(t.Context(), client).Status
	}()
	if !strings.Contains(res, "HTTP 403") {
		t.Fatalf("expected HTTP 403 detail in Bahamut status, got %q", res)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCheckRoutesThroughExplicitHTTPProxy(t *testing.T) {
	var seenHost, seenUA string
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenHost = r.URL.Host
		seenUA = r.Header.Get("User-Agent")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("loc=us\n"))
	}))
	defer proxy.Close()

	proxyURL, err := url.Parse(proxy.URL)
	if err != nil {
		t.Fatal(err)
	}
	// Test that checkClaude's HTTPS transport routes CONNECT through the configured HTTP proxy.
	_, err = Check(t.Context(), "Claude", proxyURL)
	if err != nil {
		t.Fatalf("Check returned unexpected error: %v", err)
	}
	// On HTTPS CONNECT, net/http sends CONNECT claude.ai:443 to proxy; proxy's Handler sees r.Method == CONNECT.
	if seenHost != "claude.ai:443" {
		t.Fatalf("proxy did not receive CONNECT for claude.ai:443, got host=%q ua=%q", seenHost, seenUA)
	}
}
