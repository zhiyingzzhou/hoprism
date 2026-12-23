// Probe definitions adapted to pure Go from Clash Verge Rev (GPL-3.0-only).
package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"hoprism/internal/contract"
)

const (
	bilibiliChinaMainlandName = "哔哩哔哩大陆"
	bilibiliChinaMainlandURL  = "https://api.bilibili.com/pgc/player/web/playurl?avid=82846771&qn=0&type=&otype=json&ep_id=307247&fourk=1&fnver=0&fnval=16&module=bangumi"

	bilibiliHKMCTWName = "哔哩哔哩港澳台"
	bilibiliHKMCTWURL  = "https://api.bilibili.com/pgc/player/web/playurl?avid=18281381&cid=29892777&qn=0&type=&otype=json&ep_id=183799&fourk=1&fnver=0&fnval=16&module=bangumi"

	chatGPTWebName = "ChatGPT Web"
	claudeName     = "Claude"

	geminiName         = "Gemini"
	geminiRegionMarker = `,2,1,200,"`

	museAIName          = "Muse AI"
	museURL             = "https://muse.ai"
	cloudflareTraceURL  = "https://www.cloudflare.com/cdn-cgi/trace"
	youtubePremiumName  = "YouTube Premium"
	bahamutAnimeName    = "Bahamut Anime"
	bahamutUserAgent    = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
	netflixName         = "Netflix"
	netflixTitleTimeout = 5 * time.Second
	netflixCDNTimeout   = 8 * time.Second

	disneyName = "Disney+"
	// #nosec G101 -- Public anonymous web client bearer token embedded in Disney+'s browser app for device registration.
	disneyAuthHeader = "Bearer ZGlzbmV5JmJyb3dzZXImMS4wLjA.Cu56AgSfBTDag5NiRA81oLHkDZfu5L3CKadnefEAY84"
	disneyDeviceURL  = "https://disney.api.edge.bamgrid.com/devices"
	// #nosec G101 -- public API endpoint, no credential material.
	disneyTokenURL   = "https://disney.api.edge.bamgrid.com/token"
	disneyGraphQLURL = "https://disney.api.edge.bamgrid.com/graph/v1/device/graphql"

	primeVideoName = "Prime Video"
	spotifyName    = "Spotify"
	tikTokName     = "TikTok"

	maxProbeBodyBytes = 512 << 10
)

// containsFoldASCII matches needleLower (must be lowercase ASCII) against haystack without allocating.
func containsFoldASCII(haystack, needleLower string) bool {
	n := len(needleLower)
	if n == 0 {
		return true
	}
	limit := len(haystack) - n
	if limit < 0 {
		return false
	}
	first := needleLower[0]
	for i := 0; i <= limit; i++ {
		c := haystack[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if c != first {
			continue
		}
		match := true
		for j := 1; j < n; j++ {
			hc := haystack[i+j]
			if hc >= 'A' && hc <= 'Z' {
				hc += 'a' - 'A'
			}
			if hc != needleLower[j] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

func readLimitedBody(body io.Reader) ([]byte, error) {
	return io.ReadAll(io.LimitReader(body, maxProbeBodyBytes))
}

func doGet(ctx context.Context, client *http.Client, targetURL string, headers map[string]string) (int, *url.URL, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return 0, nil, nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, readErr := readLimitedBody(resp.Body)
	if readErr != nil {
		return resp.StatusCode, resp.Request.URL, nil, readErr
	}
	// Classify the authentication redirect without following it across hosts.
	if targetURL == museURL && resp.StatusCode >= 300 && resp.StatusCode < 400 {
		if target, err := resp.Location(); err == nil && target.Scheme == "https" && strings.EqualFold(target.Hostname(), "auth.muse.ai") {
			return resp.StatusCode, target, raw, nil
		}
	}
	return resp.StatusCode, resp.Request.URL, raw, nil
}

func isHTTPSuccess(status int) bool {
	return status >= 200 && status < 300
}

func extractQuotedField(body, key string) (string, bool) {
	needle := fmt.Sprintf("%q", key)
	_, rest, ok := strings.Cut(body, needle)
	if !ok {
		return "", false
	}
	_, afterColon, ok := strings.Cut(rest, ":")
	if !ok {
		return "", false
	}
	trimmed := strings.TrimLeft(afterColon, " \t\r\n")
	afterQuote, ok := strings.CutPrefix(trimmed, `"`)
	if !ok {
		return "", false
	}
	val, _, ok := strings.Cut(afterQuote, `"`)
	if !ok {
		return "", false
	}
	return val, true
}

func getTraceLocation(ctx context.Context, client *http.Client, targetURL string) (string, bool) {
	status, _, raw, err := doGet(ctx, client, targetURL, nil)
	if err != nil || !isHTTPSuccess(status) {
		return "", false
	}
	for _, line := range strings.Split(string(raw), "\n") {
		code, ok := strings.CutPrefix(line, "loc=")
		if !ok {
			continue
		}
		code = strings.ToUpper(strings.TrimSpace(code))
		if len(code) == 2 && countryCodeToEmoji(code) != "" {
			return code, true
		}
	}
	return "", false
}

// --- Bilibili ---

func checkBilibili(ctx context.Context, client *http.Client, name, targetURL string) contract.UnlockItem {
	statusCode, _, raw, err := doGet(ctx, client, targetURL, nil)
	status := "Failed"
	if err == nil && statusCode > 0 {
		var body struct {
			Code *int64 `json:"code"`
		}
		if json.Unmarshal(raw, &body) == nil && body.Code != nil {
			switch *body.Code {
			case 0:
				status = "Yes"
			case -10403:
				status = "No"
			}
		}
	}
	return checkedItem(name, status, nil)
}

func checkBilibiliChinaMainland(ctx context.Context, client *http.Client) contract.UnlockItem {
	return checkBilibili(ctx, client, bilibiliChinaMainlandName, bilibiliChinaMainlandURL)
}

func checkBilibiliHKMCTW(ctx context.Context, client *http.Client) contract.UnlockItem {
	return checkBilibili(ctx, client, bilibiliHKMCTWName, bilibiliHKMCTWURL)
}

// --- ChatGPT ---

func chatGPTComplianceStatus(status int, body map[string]any) string {
	if body != nil {
		if errObj, ok := body["error"].(map[string]any); ok {
			if code, _ := errObj["code"].(string); code == "unsupported_country" {
				return "Unsupported Country/Region"
			}
		}
	}
	if !isHTTPSuccess(status) {
		return fmt.Sprintf("Failed (HTTP %d)", status)
	}
	if body != nil {
		if _, ok := body["cookie_consent_required"].(bool); ok {
			return "Yes"
		}
	}
	return "Failed (Invalid Compliance Response)"
}

func checkChatGPT(ctx context.Context, client *http.Client) contract.UnlockItem {
	var region *string
	if loc, ok := getTraceLocation(ctx, client, "https://chat.openai.com/cdn-cgi/trace"); ok {
		region = stringPtr(regionLabel(loc))
	}
	status, _, raw, err := doGet(ctx, client, "https://api.openai.com/compliance/cookie_requirements", nil)
	if err != nil {
		return checkedItem(chatGPTWebName, "Failed (Network Connection)", region)
	}
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	return checkedItem(chatGPTWebName, chatGPTComplianceStatus(status, body), region)
}

// --- Claude ---

func checkClaude(ctx context.Context, client *http.Client) contract.UnlockItem {
	code, ok := getTraceLocation(ctx, client, "https://claude.ai/cdn-cgi/trace")
	if !ok {
		return checkedItem(claudeName, "Failed (Edge Probe Invalid)", nil)
	}
	return checkedRegion(claudeName, "Yes", code)
}

// --- Gemini ---

func checkGemini(ctx context.Context, client *http.Client) contract.UnlockItem {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://gemini.google.com", nil)
	if err != nil {
		return checkedItem(geminiName, "Failed (Network Connection)", nil)
	}
	resp, err := client.Do(req)
	if err != nil {
		return checkedItem(geminiName, "Failed (Network Connection)", nil)
	}
	defer func() { _ = resp.Body.Close() }()
	if !isHTTPSuccess(resp.StatusCode) {
		return checkedItem(geminiName, fmt.Sprintf("Failed (HTTP %d)", resp.StatusCode), nil)
	}
	raw, err := readLimitedBody(resp.Body)
	if err != nil {
		return checkedItem(geminiName, "Failed (Read Response Failed)", nil)
	}
	var region *string
	if _, rest, ok := strings.Cut(string(raw), geminiRegionMarker); ok && len(rest) >= 3 {
		code := rest[:3]
		if countryCodeToEmoji(code) != "" {
			region = stringPtr(regionLabel(code))
		}
	}
	return checkedItem(geminiName, "Yes", region)
}

// --- Muse AI ---

var museAntiBotMarkers = []string{
	"Sorry, something went wrong",
	"static.facebook.com/images/logos",
}

func checkMuseAI(ctx context.Context, client *http.Client) contract.UnlockItem {
	status, finalURL, raw, err := doGet(ctx, client, museURL, nil)
	if err != nil {
		return checkedItem(museAIName, "Failed (Network Connection)", nil)
	}
	body := string(raw)
	landedOnAymh := finalURL != nil && strings.EqualFold(finalURL.Hostname(), "auth.muse.ai")
	behindAntiBot := landedOnAymh
	if !behindAntiBot {
		for _, marker := range museAntiBotMarkers {
			if strings.Contains(body, marker) {
				behindAntiBot = true
				break
			}
		}
	}
	var result string
	switch {
	case behindAntiBot:
		result = "Risky"
	case isHTTPSuccess(status):
		result = "Yes"
	default:
		result = fmt.Sprintf("Failed (HTTP %d)", status)
	}
	var region *string
	if code, ok := getTraceLocation(ctx, client, cloudflareTraceURL); ok {
		region = stringPtr(regionLabel(code))
	}
	return checkedItem(museAIName, result, region)
}

// --- YouTube Premium ---

func youtubeDetermineStatus(status int, body string) string {
	for _, phrase := range []string{
		"youtube premium is not available in your country",
		"premium is not available in your country",
		"premium is not available in your region",
	} {
		if containsFoldASCII(body, phrase) {
			return "No"
		}
	}
	if !isHTTPSuccess(status) {
		return "Failed"
	}
	return "Yes"
}

func extractYouTubeRegion(body string) (string, bool) {
	for _, key := range []string{"GL", "countryCode", "country_code"} {
		if code, ok := extractQuotedField(body, key); ok {
			return strings.ToUpper(code), true
		}
	}
	for _, attr := range []string{`id="country-code"`, `id='country-code'`} {
		_, rest, ok := strings.Cut(body, attr)
		if !ok {
			continue
		}
		_, afterOpen, ok := strings.Cut(rest, ">")
		if !ok {
			continue
		}
		val, _, ok := strings.Cut(afterOpen, "<")
		if ok {
			val = strings.TrimSpace(val)
			if val != "" {
				return strings.ToUpper(val), true
			}
		}
	}
	return "", false
}

func checkYouTubePremium(ctx context.Context, client *http.Client) contract.UnlockItem {
	status, _, raw, err := doGet(ctx, client, "https://www.youtube.com/premium?hl=en", nil)
	if err != nil {
		return checkedItem(youtubePremiumName, "Failed", nil)
	}
	body := string(raw)
	var region *string
	if code, ok := extractYouTubeRegion(body); ok {
		region = stringPtr(regionLabel(code))
	}
	return checkedItem(youtubePremiumName, youtubeDetermineStatus(status, body), region)
}

// --- Bahamut Anime ---

type bahamutPlaybackPayload struct {
	AnimeSn int64 `json:"animeSn"`
	Error   *struct {
		Code    int64  `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func bahamutPlaybackStatus(status int, raw []byte) string {
	if status == http.StatusUnavailableForLegalReasons {
		return "No"
	}
	if !isHTTPSuccess(status) {
		return fmt.Sprintf("Failed (HTTP %d)", status)
	}
	var payload bahamutPlaybackPayload
	if len(raw) == 0 || json.Unmarshal(raw, &payload) != nil {
		return "Failed (Invalid Playback Response)"
	}
	if payload.Error != nil {
		for _, reason := range []string{"未在您所在地區提供", "不在授權範圍", "不在授權地區"} {
			if strings.Contains(payload.Error.Message, reason) {
				return "No"
			}
		}
		if payload.Error.Code == 1007 {
			return "Failed (Device Verification Failed)"
		}
		return fmt.Sprintf("Failed (Playback Error %d)", payload.Error.Code)
	}
	if payload.AnimeSn >= 1 {
		return "Yes"
	}
	return "Failed (Invalid Playback Response)"
}

func checkBahamutAnime(ctx context.Context, client *http.Client) contract.UnlockItem {
	headers := map[string]string{"User-Agent": bahamutUserAgent}
	devStatus, _, rawDev, err := doGet(ctx, client, "https://ani.gamer.com.tw/ajax/getdeviceid.php", headers)
	if err != nil {
		return checkedItem(bahamutAnimeName, "Failed (Network Connection)", nil)
	}
	if !isHTTPSuccess(devStatus) {
		return checkedItem(bahamutAnimeName, fmt.Sprintf("Failed (HTTP %d)", devStatus), nil)
	}
	var dev struct {
		DeviceID string `json:"deviceid"`
	}
	if json.Unmarshal(rawDev, &dev) != nil || dev.DeviceID == "" {
		return checkedItem(bahamutAnimeName, "Failed (Invalid Device Response)", nil)
	}

	tokenURL := "https://ani.gamer.com.tw/ajax/token.php?adID=89422&sn=37783&device=" + url.QueryEscape(dev.DeviceID)
	statusCode, _, rawToken, err := doGet(ctx, client, tokenURL, headers)
	var status string
	if err != nil {
		status = "Failed (Network Connection)"
	} else {
		status = bahamutPlaybackStatus(statusCode, rawToken)
	}
	if status != "Yes" {
		return checkedItem(bahamutAnimeName, status, nil)
	}

	var region *string
	if _, _, homeRaw, homeErr := doGet(ctx, client, "https://ani.gamer.com.tw/", headers); homeErr == nil {
		if _, rest, ok := strings.Cut(string(homeRaw), `data-geo="`); ok {
			if code, _, ok := strings.Cut(rest, `"`); ok {
				region = stringPtr(regionLabel(code))
			}
		}
	}
	return checkedItem(bahamutAnimeName, "Yes", region)
}

// --- Netflix ---

func hasNetflixTitleMetadata(body string) bool {
	if strings.Contains(body, "title-info-metadata-wrapper") {
		return true
	}
	rest := body
	for {
		_, afterType, ok := strings.Cut(rest, `"@type"`)
		if !ok {
			return false
		}
		rest = afterType
		trimmed := strings.TrimLeft(afterType, " \t\r\n")
		afterColon, ok := strings.CutPrefix(trimmed, ":")
		if !ok {
			continue
		}
		val := strings.TrimLeft(afterColon, " \t\r\n")
		if strings.HasPrefix(val, `"Movie"`) || strings.HasPrefix(val, `"TVSeries"`) {
			return true
		}
	}
}

func netflixPublicTitle(finalURL *url.URL, id, body string) (contract.UnlockItem, bool) {
	if finalURL == nil || finalURL.Hostname() != "www.netflix.com" ||
		!strings.HasSuffix(finalURL.Path, "/title/"+id) || !hasNetflixTitleMetadata(body) {
		return contract.UnlockItem{}, false
	}
	var region *string
	trimmed := strings.TrimPrefix(finalURL.Path, "/")
	if firstSeg, _, _ := strings.Cut(trimmed, "/"); firstSeg != "" {
		if code, _, _ := strings.Cut(firstSeg, "-"); len(code) == 2 && countryCodeToEmoji(code) != "" {
			region = stringPtr(regionLabel(strings.ToUpper(code)))
		}
	}
	return checkedItem(netflixName, "Yes", region), true
}

func checkNetflixTitle(ctx context.Context, client *http.Client, id string) (contract.UnlockItem, bool) {
	titleCtx, cancel := context.WithTimeout(ctx, netflixTitleTimeout)
	defer cancel()
	status, finalURL, raw, err := doGet(titleCtx, client, "https://www.netflix.com/title/"+id, nil)
	if err != nil || !isHTTPSuccess(status) {
		return contract.UnlockItem{}, false
	}
	return netflixPublicTitle(finalURL, id, string(raw))
}

func checkNetflixCDN(ctx context.Context, client *http.Client) contract.UnlockItem {
	cdnCtx, cancel := context.WithTimeout(ctx, netflixCDNTimeout)
	defer cancel()
	status, _, raw, err := doGet(cdnCtx, client, "https://api.fast.com/netflix/speedtest/v2?https=true&token=YXNkZmFzZGxmbnNkYWZoYXNkZmhrYWxm&urlCount=5", nil)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return checkedItem(netflixName, "Failed (CDN Probe Timeout)", nil)
		}
		return checkedItem(netflixName, "Failed (CDN Probe Connection Failed)", nil)
	}
	if !isHTTPSuccess(status) {
		return checkedItem(netflixName, fmt.Sprintf("Failed (CDN Probe HTTP %d)", status), nil)
	}
	var data struct {
		Targets []struct {
			Location struct {
				Country string `json:"country"`
			} `json:"location"`
		} `json:"targets"`
	}
	if json.Unmarshal(raw, &data) != nil {
		return checkedItem(netflixName, "Failed (CDN Probe Invalid Response)", nil)
	}
	if len(data.Targets) == 0 {
		return checkedItem(netflixName, "Failed (CDN Probe No Nodes)", nil)
	}
	country := data.Targets[0].Location.Country
	var region *string
	if countryCodeToEmoji(country) != "" {
		region = stringPtr(regionLabel(strings.ToUpper(country)))
	}
	return checkedItem(netflixName, "Yes", region)
}

func checkNetflix(ctx context.Context, client *http.Client) contract.UnlockItem {
	type titleResult struct {
		item contract.UnlockItem
		ok   bool
	}
	c1 := make(chan titleResult, 1)
	c2 := make(chan titleResult, 1)
	go func() {
		item, ok := checkNetflixTitle(ctx, client, "81280792")
		c1 <- titleResult{item, ok}
	}()
	go func() {
		item, ok := checkNetflixTitle(ctx, client, "70143836")
		c2 <- titleResult{item, ok}
	}()
	r1, r2 := <-c1, <-c2
	if r1.ok {
		return r1.item
	}
	if r2.ok {
		return r2.item
	}
	return checkNetflixCDN(ctx, client)
}

// --- Disney+ ---

func disneyLocationStatus(supported *bool) string {
	if supported == nil || *supported {
		return "Yes"
	}
	return "No"
}

func disneyFindString(val any, key string) (string, bool) {
	switch node := val.(type) {
	case map[string]any:
		if s, ok := node[key].(string); ok {
			return s, true
		}
		for _, v := range node {
			if s, ok := disneyFindString(v, key); ok {
				return s, true
			}
		}
	case []any:
		for _, v := range node {
			if s, ok := disneyFindString(v, key); ok {
				return s, true
			}
		}
	}
	return "", false
}

func disneyFindBool(val any, key string) *bool {
	switch node := val.(type) {
	case map[string]any:
		if b, ok := node[key].(bool); ok {
			return &b
		}
		for _, v := range node {
			if b := disneyFindBool(v, key); b != nil {
				return b
			}
		}
	case []any:
		for _, v := range node {
			if b := disneyFindBool(v, key); b != nil {
				return b
			}
		}
	}
	return nil
}

func disneyPostJSON(ctx context.Context, client *http.Client, targetURL string, payload any) (int, []byte, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", disneyAuthHeader)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, readErr := readLimitedBody(resp.Body)
	return resp.StatusCode, raw, readErr
}

func disneyFallbackRegion(ctx context.Context, client *http.Client) (contract.UnlockItem, bool) {
	status, finalURL, raw, err := doGet(ctx, client, "https://www.disneyplus.com/", nil)
	if err != nil {
		return contract.UnlockItem{}, false
	}
	if finalURL != nil {
		for _, part := range strings.Split(finalURL.Path, "/") {
			if part == "unavailable" || part == "preview" {
				return checkedItem(disneyName, "No", nil), true
			}
		}
	}
	if !isHTTPSuccess(status) {
		return contract.UnlockItem{}, false
	}
	region, ok := extractQuotedField(string(raw), "region")
	if !ok {
		return contract.UnlockItem{}, false
	}
	return checkedRegion(disneyName, "Yes", region), true
}

func checkDisneyPlus(ctx context.Context, client *http.Client) contract.UnlockItem {
	// 1. Assertion
	status, rawAssertion, err := disneyPostJSON(ctx, client, disneyDeviceURL, map[string]any{
		"deviceFamily":       "browser",
		"applicationRuntime": "chrome",
		"deviceProfile":      "windows",
		"attributes":         map[string]any{},
	})
	if err != nil {
		return checkedItem(disneyName, "Failed (Network Connection)", nil)
	}
	if status == http.StatusForbidden {
		return checkedItem(disneyName, "No (IP Banned By Disney+)", nil)
	}
	var devResp struct {
		Assertion string `json:"assertion"`
	}
	if json.Unmarshal(rawAssertion, &devResp) != nil || devResp.Assertion == "" {
		return checkedItem(disneyName, "Failed (Cannot extract assertion)", nil)
	}

	// 2. Refresh token
	form := url.Values{
		"grant_type":         {"urn:ietf:params:oauth:grant-type:token-exchange"},
		"latitude":           {"0"},
		"longitude":          {"0"},
		"platform":           {"browser"},
		"subject_token":      {devResp.Assertion},
		"subject_token_type": {"urn:bamtech:params:oauth:token-type:device"},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, disneyTokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return checkedItem(disneyName, "Failed (Network Connection)", nil)
	}
	req.Header.Set("Authorization", disneyAuthHeader)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := client.Do(req)
	if err != nil {
		return checkedItem(disneyName, "Failed (Network Connection)", nil)
	}
	tokenStatus := resp.StatusCode
	rawToken, readErr := readLimitedBody(resp.Body)
	_ = resp.Body.Close()
	if readErr != nil {
		return checkedItem(disneyName, "Failed (Cannot read token response)", nil)
	}
	tokenBody := string(rawToken)
	if tokenStatus == http.StatusForbidden || strings.Contains(tokenBody, "forbidden-location") || strings.Contains(tokenBody, "403 ERROR") {
		return checkedItem(disneyName, "No (IP Banned By Disney+)", nil)
	}
	var tokenResp struct {
		RefreshToken string `json:"refresh_token"`
	}
	if json.Unmarshal(rawToken, &tokenResp) != nil || tokenResp.RefreshToken == "" {
		return checkedItem(disneyName, fmt.Sprintf("Failed (Cannot extract refresh token: %d)", tokenStatus), nil)
	}

	// 3. GraphQL location check
	gqlStatus, rawGql, err := disneyPostJSON(ctx, client, disneyGraphQLURL, map[string]any{
		"query": "mutation refreshToken($input: RefreshTokenInput!) { refreshToken(refreshToken: $input) { activeSession { sessionId } } }",
		"variables": map[string]any{
			"input": map[string]any{
				"refreshToken": tokenResp.RefreshToken,
			},
		},
	})
	if err != nil {
		return checkedItem(disneyName, "Failed (Network Connection)", nil)
	}
	if !isHTTPSuccess(gqlStatus) || len(rawGql) == 0 {
		if fb, ok := disneyFallbackRegion(ctx, client); ok {
			return fb
		}
		return checkedItem(disneyName, fmt.Sprintf("Failed (GraphQL: %d)", gqlStatus), nil)
	}
	var data any
	if json.Unmarshal(rawGql, &data) != nil {
		if fb, ok := disneyFallbackRegion(ctx, client); ok {
			return fb
		}
		return checkedItem(disneyName, "Failed (Invalid GraphQL Response)", nil)
	}
	region, ok := disneyFindString(data, "countryCode")
	if !ok {
		if fb, ok := disneyFallbackRegion(ctx, client); ok {
			return fb
		}
		return checkedItem(disneyName, "Failed (Invalid Region Response)", nil)
	}
	return checkedRegion(disneyName, disneyLocationStatus(disneyFindBool(data, "inSupportedLocation")), region)
}

// --- Prime Video ---

func checkPrimeVideo(ctx context.Context, client *http.Client) contract.UnlockItem {
	status, _, raw, err := doGet(ctx, client, "https://www.primevideo.com", nil)
	if err != nil {
		return checkedItem(primeVideoName, "Failed (Network Connection)", nil)
	}
	body := string(raw)
	if _, afterKey, ok := strings.Cut(body, `"isServiceRestricted"`); ok {
		trimmed := strings.TrimLeft(afterKey, " \t\r\n")
		if afterColon, ok := strings.CutPrefix(trimmed, ":"); ok {
			if strings.HasPrefix(strings.TrimLeft(afterColon, " \t\r\n"), "true") {
				return checkedItem(primeVideoName, "No (Service Not Available)", nil)
			}
		}
	}
	if !isHTTPSuccess(status) {
		return checkedItem(primeVideoName, fmt.Sprintf("Failed (HTTP %d)", status), nil)
	}
	if region, ok := extractQuotedField(body, "currentTerritory"); ok && countryCodeToEmoji(region) != "" {
		return checkedRegion(primeVideoName, "Yes", region)
	}
	return checkedItem(primeVideoName, "Yes", nil)
}

// --- Spotify ---

func spotifyDetermineStatus(status int, body string) string {
	if containsFoldASCII(body, "not available in your country") {
		return "No"
	}
	if !isHTTPSuccess(status) {
		return fmt.Sprintf("Failed (HTTP %d)", status)
	}
	return "Yes"
}

func spotifyExtractRegion(finalURL *url.URL, body string) (string, bool) {
	if finalURL == nil || finalURL.Hostname() != "www.spotify.com" {
		return "", false
	}
	var pathRegion string
	trimmed := strings.TrimPrefix(finalURL.Path, "/")
	if firstSeg, _, _ := strings.Cut(trimmed, "/"); firstSeg != "" {
		pathRegion, _, _ = strings.Cut(firstSeg, "-")
	}
	for _, candidate := range []string{pathRegion} {
		if len(candidate) == 2 && countryCodeToEmoji(candidate) != "" {
			return regionLabel(strings.ToUpper(candidate)), true
		}
	}
	if code, ok := extractQuotedField(body, "countryCode"); ok && len(code) == 2 && countryCodeToEmoji(code) != "" {
		return regionLabel(strings.ToUpper(code)), true
	}
	return "", false
}

func checkSpotify(ctx context.Context, client *http.Client) contract.UnlockItem {
	status, finalURL, raw, err := doGet(ctx, client, "https://www.spotify.com/api/content/v1/country-selector?platform=web&format=json", nil)
	if err != nil {
		return checkedItem(spotifyName, "Failed", nil)
	}
	body := string(raw)
	var region *string
	if label, ok := spotifyExtractRegion(finalURL, body); ok {
		region = &label
	}
	return checkedItem(spotifyName, spotifyDetermineStatus(status, body), region)
}

// --- TikTok ---

func tikTokDetermineStatus(status int, body string) string {
	if containsFoldASCII(body, "not available in your region") || containsFoldASCII(body, "tiktok is not available") {
		return "No"
	}
	if !isHTTPSuccess(status) {
		return fmt.Sprintf("Failed (HTTP %d)", status)
	}
	if containsFoldASCII(body, "access denied") {
		return "Risky"
	}
	return "Yes"
}

func tikTokExtractRegion(body string) (string, bool) {
	if !strings.Contains(body, "__UNIVERSAL_DATA_FOR_REHYDRATION__") {
		return "", false
	}
	rawRegion, ok := extractQuotedField(body, "region")
	if !ok {
		return "", false
	}
	firstPart, _, _ := strings.Cut(rawRegion, "-")
	code := strings.ToUpper(firstPart)
	if len(code) == 2 && countryCodeToEmoji(code) != "" {
		return regionLabel(code), true
	}
	return "", false
}

func checkTikTok(ctx context.Context, client *http.Client) contract.UnlockItem {
	status, _, raw, err := doGet(ctx, client, "https://www.tiktok.com/", nil)
	if err != nil {
		return checkedItem(tikTokName, "Failed (Network Connection)", nil)
	}
	body := string(raw)
	var region *string
	if label, ok := tikTokExtractRegion(body); ok {
		region = &label
	}
	return checkedItem(tikTokName, tikTokDetermineStatus(status, body), region)
}
