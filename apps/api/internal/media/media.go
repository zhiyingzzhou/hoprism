// Package media implements built-in streaming and AI unlock probes routed through a core proxy.
// Probe endpoints and status classification are ported to pure Go from Clash Verge Rev
// (crates/clash-verge-media-unlock, GPL-3.0-only) and licensed under GPL-3.0-only.
package media

import (
	"context"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/platform/probehttp"
	"hoprism/internal/platform/problem"
)

const (
	checkTimeout   = 15 * time.Second
	connectTimeout = 5 * time.Second
)

var workerPool = probehttp.NewWorkerPool(4)

type probeEntry struct {
	name string
	run  func(context.Context, *http.Client) contract.UnlockItem
}

var catalog = []probeEntry{
	{name: bilibiliChinaMainlandName, run: checkBilibiliChinaMainland},
	{name: bilibiliHKMCTWName, run: checkBilibiliHKMCTW},
	{name: chatGPTWebName, run: checkChatGPT},
	{name: claudeName, run: checkClaude},
	{name: geminiName, run: checkGemini},
	{name: museAIName, run: checkMuseAI},
	{name: youtubePremiumName, run: checkYouTubePremium},
	{name: bahamutAnimeName, run: checkBahamutAnime},
	{name: netflixName, run: checkNetflix},
	{name: disneyName, run: checkDisneyPlus},
	{name: primeVideoName, run: checkPrimeVideo},
	{name: spotifyName, run: checkSpotify},
	{name: tikTokName, run: checkTikTok},
}

// Items returns the supported unlock probes initialized to Pending.
func Items(_ context.Context) ([]contract.UnlockItem, error) {
	items := make([]contract.UnlockItem, len(catalog))
	for i, entry := range catalog {
		items[i] = pendingItem(entry.name)
	}
	return items, nil
}

// TryAcquireWorker claims one of the bounded unlock probe execution slots.
func TryAcquireWorker() bool { return workerPool.TryAcquire() }

// ReleaseWorker returns a claimed unlock probe execution slot.
func ReleaseWorker() { workerPool.Release() }

func newProbeClient(proxyURL *url.URL) (*http.Client, func()) {
	transport := probehttp.NewHTTP1Transport(proxyURL, connectTimeout)
	jar, _ := cookiejar.New(nil)
	client := &http.Client{
		Transport: probehttp.UserAgentRoundTripper{Base: transport, UserAgent: probehttp.DefaultUserAgent},
		Jar:       jar,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 4 || req.URL.Scheme != "https" || req.URL.User != nil || !strings.EqualFold(req.URL.Host, via[0].URL.Host) {
				return http.ErrUseLastResponse
			}
			return nil
		},
		Timeout: checkTimeout,
	}
	return client, transport.CloseIdleConnections
}

// Check executes a single media unlock probe through the specified HTTP proxy URL.
func Check(ctx context.Context, name string, proxyURL *url.URL) (contract.UnlockItem, error) {
	if proxyURL == nil {
		return contract.UnlockItem{}, problem.NewLocalizedError("MEDIA_NO_PROXY", "", "缺少可用的代理地址", "No usable proxy address available.")
	}
	for _, entry := range catalog {
		if entry.name != name {
			continue
		}
		probeCtx, cancel := context.WithTimeout(ctx, checkTimeout)
		defer cancel()
		client, cleanup := newProbeClient(proxyURL)
		defer cleanup()

		done := make(chan contract.UnlockItem, 1)
		go func() {
			done <- entry.run(probeCtx, client)
		}()
		select {
		case item := <-done:
			return item, nil
		case <-probeCtx.Done():
			if ctx.Err() != nil {
				return contract.UnlockItem{}, ctx.Err()
			}
			return checkedItem(name, "Failed (Timeout)", nil), nil
		}
	}
	return contract.UnlockItem{}, problem.NewLocalizedError("UNKNOWN_MEDIA_ITEM", "", fmt.Sprintf("未知的流媒体检测项目: %s", name), fmt.Sprintf("Unknown media unlock probe: %s", name))
}

func pendingItem(name string) contract.UnlockItem {
	return contract.UnlockItem{
		Name:   name,
		Status: "Pending",
	}
}

func checkedItem(name, status string, region *string) contract.UnlockItem {
	now := time.Now().UTC().Format(time.RFC3339)
	return contract.UnlockItem{
		Name:      name,
		Status:    status,
		Region:    region,
		CheckTime: &now,
	}
}

func checkedRegion(name, status, countryCode string) contract.UnlockItem {
	label := regionLabel(countryCode)
	return checkedItem(name, status, &label)
}

func stringPtr(s string) *string {
	return &s
}
