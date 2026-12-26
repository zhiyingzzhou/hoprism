package systemupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/http/httpproxy"

	"hoprism/internal/platform/httpclient"
	"hoprism/internal/platform/strutil"
)

// ReleaseSummary holds raw release metadata returned by a ReleaseClient.
type ReleaseSummary struct {
	TagName     string
	Name        string
	Body        string
	PublishedAt string
	HTMLURL     string
	Assets      []ReleaseAssetDescriptor
}

// ReleaseAssetDescriptor pairs an asset filename with its download URL and expected size.
type ReleaseAssetDescriptor struct {
	Name               string
	BrowserDownloadURL string
	Size               int64
}

// ReleaseClient abstracts GitHub Release feed inspection and verified artifact downloading.
type ReleaseClient interface {
	FetchReleases(ctx context.Context) ([]ReleaseSummary, error)
	ProbeReleaseAssets(ctx context.Context, tagName, version string) []ReleaseAssetDescriptor
	FetchText(ctx context.Context, sourceURL string, maxBytes int64) ([]byte, error)
	DownloadFile(ctx context.Context, sourceURL, targetPath string, expectedSize, maxBytes int64, onProgress func(downloaded, total int64)) (string, error)
}

type releaseCheckError struct {
	statusCode int
	status     string
}

func (e *releaseCheckError) Error() string {
	return "release check failed: " + e.status
}

// Keep URLs and credentials out of update errors. Only transport failures
// qualify for a second route, never certificate or redirect policy errors.
func releaseNetworkError(err error) error {
	var dns *net.DNSError
	var op *net.OpError
	var timeout net.Error
	switch {
	case errors.As(err, &dns):
		return &releaseCheckError{status: "dns"}
	case errors.As(err, &timeout) && timeout.Timeout():
		return &releaseCheckError{status: "timeout"}
	case httpclient.IsTLSError(err):
		return &releaseCheckError{status: "tls"}
	case errors.As(err, &op), errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return &releaseCheckError{status: "connection"}
	default:
		return &releaseCheckError{status: "request"}
	}
}

// HTTPReleaseClient fetches GitHub Release Atom feeds and verifies redirects strictly.
type HTTPReleaseClient struct {
	repo             string
	feedURL          string
	feedErr          error
	allowCustomHosts bool
	customFeedScheme string
	customFeedHost   string
	userAgent        string
	goos             string
	goarch           string
	metaClient       *http.Client
	assetClient      *http.Client
	downloadClient   *http.Client
}

type idleTimeoutConn struct {
	net.Conn
	idle time.Duration
}

func (c *idleTimeoutConn) Read(p []byte) (int, error) {
	if c.idle > 0 {
		_ = c.SetReadDeadline(time.Now().Add(c.idle))
	}
	n, err := c.Conn.Read(p)
	if c.idle > 0 {
		_ = c.SetReadDeadline(time.Time{})
	}
	return n, err
}

// NewHTTPReleaseClient constructs a ReleaseClient for repo (e.g. "zhiyingzzhou/hoprism").
func NewHTTPReleaseClient(repo, feedURL, userAgent string) *HTTPReleaseClient {
	trimmedRepo := strings.Trim(strings.TrimSpace(repo), "/")
	if trimmedRepo == "" {
		trimmedRepo = DefaultRepository
	}
	trimmedFeed := strings.TrimSpace(feedURL)
	allowCustom := trimmedFeed != ""
	if trimmedFeed == "" {
		trimmedFeed = fmt.Sprintf("https://github.com/%s/releases.atom", trimmedRepo)
	}
	if strings.TrimSpace(userAgent) == "" {
		userAgent = "Hoprism/dev"
	}

	c := &HTTPReleaseClient{
		repo:             trimmedRepo,
		feedURL:          trimmedFeed,
		allowCustomHosts: allowCustom,
		userAgent:        userAgent,
		goos:             runtime.GOOS,
		goarch:           runtime.GOARCH,
	}
	if allowCustom {
		if parsedFeed, err := url.Parse(trimmedFeed); err != nil {
			c.feedErr = err
			c.allowCustomHosts = false
		} else {
			scheme := strings.ToLower(parsedFeed.Scheme)
			host := strings.ToLower(parsedFeed.Hostname())
			if parsedFeed.User != nil || host == "" || (scheme != "https" && (scheme != "http" || !isLoopbackHost(host))) {
				c.feedErr = errors.New("custom update feed URL must use https (or http for loopback)")
				c.allowCustomHosts = false
			} else {
				c.customFeedScheme = scheme
				c.customFeedHost = strings.ToLower(parsedFeed.Host)
			}
		}
	}

	redirectCheck := func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("too many redirects")
		}
		return c.validateDownloadURL(req.URL.String())
	}

	c.metaClient = httpclient.NewWithTransport(defaultCheckTimeout, httpclient.NewTransport(), redirectCheck)
	c.assetClient = httpclient.NewWithTransport(defaultAssetTimeout, httpclient.NewTransport(), redirectCheck)

	dlTransport := httpclient.NewTransport()
	dlTransport.ResponseHeaderTimeout = defaultDownloadHeaderWait
	baseDial := dlTransport.DialContext
	dlTransport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := baseDial(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		return &idleTimeoutConn{Conn: conn, idle: defaultDownloadIdleWait}, nil
	}
	c.downloadClient = httpclient.NewWithTransport(0, dlTransport, redirectCheck)
	return c
}

// Close closes idle connections held by the release client's HTTP transports.
func (c *HTTPReleaseClient) Close() {
	if c == nil {
		return
	}
	for _, client := range []*http.Client{c.metaClient, c.assetClient, c.downloadClient} {
		if client != nil {
			client.CloseIdleConnections()
		}
	}
}

func (c *HTTPReleaseClient) validateDownloadURL(rawURL string) error {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	if parsed.User != nil {
		return errors.New("download URL must not contain credentials")
	}
	if c.allowCustomHosts {
		scheme := strings.ToLower(parsed.Scheme)
		host := strings.ToLower(parsed.Host)
		if scheme == c.customFeedScheme && host != "" && host == c.customFeedHost {
			return nil
		}
		return validateTrustedGitHubURL(parsed)
	}
	return validateTrustedGitHubURL(parsed)
}

func validateTrustedGitHubURL(parsed *url.URL) error {
	if parsed.Scheme != "https" || parsed.User != nil {
		return errors.New("download URL must be https without userinfo")
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "github.com" || strings.HasSuffix(host, ".github.com") {
		return nil
	}
	if host == "githubusercontent.com" || strings.HasSuffix(host, ".githubusercontent.com") {
		return nil
	}
	return fmt.Errorf("untrusted download host %q", host)
}

func (c *HTTPReleaseClient) assetDownloadURL(tagName, assetName string) string {
	if c.allowCustomHosts {
		if parsed, err := url.Parse(c.feedURL); err == nil {
			base := *parsed
			base.Path = path.Join(path.Dir(parsed.Path), "download", url.PathEscape(tagName), url.PathEscape(assetName))
			base.RawQuery = ""
			base.Fragment = ""
			return base.String()
		}
	}
	return fmt.Sprintf("https://github.com/%s/releases/download/%s/%s", c.repo, url.PathEscape(tagName), url.PathEscape(assetName))
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	return net.ParseIP(host).IsLoopback()
}

func retryDirect(err error) bool {
	failure, ok := errors.AsType[*releaseCheckError](err)
	return ok && (failure.status == "dns" || failure.status == "timeout" || failure.status == "connection")
}

// Prefer an explicit HTTPS proxy. Apply NO_PROXY to the feed and each redirect.
func (c *HTTPReleaseClient) proxiedCheck(ctx context.Context, resolve func(context.Context) *url.URL) *HTTPReleaseClient {
	feed, err := url.Parse(c.feedURL)
	if err != nil {
		return nil
	}
	env := httpproxy.FromEnvironment()
	if env.HTTPSProxy == "" && resolve != nil {
		// ProxyFunc only evaluates NO_PROXY when a proxy is set. This policy
		// is never used for dialing.
		if env.NoProxy != "" {
			policy := httpproxy.Config{NoProxy: env.NoProxy, HTTPSProxy: "http://proxy.invalid"}
			if target, _ := policy.ProxyFunc()(feed); target == nil {
				return nil
			}
		}
		proxy := resolve(ctx)
		if proxy == nil {
			return nil
		}
		env.HTTPSProxy = proxy.String()
	}
	route := env.ProxyFunc()
	if target, err := route(feed); err != nil || target == nil {
		return nil
	}
	return c.withCheckRoute(func(r *http.Request) (*url.URL, error) { return route(r.URL) })
}

// Only the release feed and its asset probes share this temporary transport.
func (c *HTTPReleaseClient) withCheckRoute(proxy func(*http.Request) (*url.URL, error)) *HTTPReleaseClient {
	t := c.metaClient.Transport.(*http.Transport).Clone()
	t.Proxy = proxy
	via := *c
	via.metaClient = httpclient.NewWithTransport(defaultCheckTimeout, t, c.metaClient.CheckRedirect)
	via.assetClient = via.metaClient
	return &via
}

// FetchReleases reads the GitHub Release Atom feed without requiring an API token.
func (c *HTTPReleaseClient) FetchReleases(ctx context.Context) ([]ReleaseSummary, error) {
	if c.feedErr != nil {
		return nil, c.feedErr
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.feedURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/atom+xml, application/xml, text/xml")
	req.Header.Set("User-Agent", c.userAgent)

	resp, err := c.metaClient.Do(req)
	if err != nil {
		return nil, releaseNetworkError(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, &releaseCheckError{statusCode: resp.StatusCode, status: resp.Status}
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxFeedBytes+1))
	if err != nil {
		return nil, releaseNetworkError(err)
	}
	if len(data) > maxFeedBytes {
		return nil, errors.New("release feed response too large")
	}
	return parseAtomFeed(data)
}

// ProbeReleaseAssets checks availability and content length of the platform tarball, checksum manifest and signature.
func (c *HTTPReleaseClient) ProbeReleaseAssets(ctx context.Context, tagName, version string) []ReleaseAssetDescriptor {
	archive := ArchiveName(version, c.goos, c.goarch)
	candidates := []ReleaseAssetDescriptor{
		{Name: archive, BrowserDownloadURL: c.assetDownloadURL(tagName, archive)},
		{Name: "checksums.txt", BrowserDownloadURL: c.assetDownloadURL(tagName, "checksums.txt")},
		{Name: "checksums.txt.sig", BrowserDownloadURL: c.assetDownloadURL(tagName, "checksums.txt.sig")},
	}
	type probeResult struct {
		size int64
		ok   bool
	}
	results := make([]probeResult, len(candidates))
	var wg sync.WaitGroup
	wg.Add(len(candidates))
	for i := range candidates {
		go func(idx int) {
			defer wg.Done()
			results[idx].size, results[idx].ok = c.probeAsset(ctx, candidates[idx].BrowserDownloadURL)
		}(i)
	}
	wg.Wait()

	out := make([]ReleaseAssetDescriptor, 0, len(candidates))
	for i, cand := range candidates {
		if !results[i].ok {
			continue
		}
		cand.Size = results[i].size
		out = append(out, cand)
	}
	return out
}

func (c *HTTPReleaseClient) probeAsset(ctx context.Context, sourceURL string) (int64, bool) {
	if err := c.validateDownloadURL(sourceURL); err != nil {
		return 0, false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, sourceURL, nil)
	if err != nil {
		return 0, false
	}
	req.Header.Set("User-Agent", c.userAgent)
	resp, err := c.assetClient.Do(req)
	if err != nil {
		return 0, false
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return 0, false
	}
	if resp.ContentLength < 0 {
		return 0, true
	}
	return resp.ContentLength, true
}

// FetchText downloads small release text artifacts such as checksums.txt.
func (c *HTTPReleaseClient) FetchText(ctx context.Context, sourceURL string, maxBytes int64) ([]byte, error) {
	if err := c.validateDownloadURL(sourceURL); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sourceURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	resp, err := c.assetClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("download checksums failed: %s", resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errors.New("downloaded release artifact exceeds size limit")
	}
	return data, nil
}

// DownloadFile streams sourceURL to targetPath with idle timeout protection and returns the SHA-256 hex digest.
func (c *HTTPReleaseClient) DownloadFile(
	ctx context.Context,
	sourceURL string,
	targetPath string,
	expectedSize int64,
	maxBytes int64,
	onProgress func(downloaded, total int64),
) (string, error) {
	if err := c.validateDownloadURL(sourceURL); err != nil {
		return "", err
	}
	if expectedSize > maxBytes {
		return "", errors.New("release archive exceeds size limit")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sourceURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", c.userAgent)

	resp, err := c.downloadClient.Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return "", fmt.Errorf("download archive failed: %s", resp.Status)
	}
	total := expectedSize
	if resp.ContentLength > 0 {
		if resp.ContentLength > maxBytes {
			return "", errors.New("release archive exceeds size limit")
		}
		total = resp.ContentLength
	}

	dir := filepath.Dir(targetPath)
	tmp, err := os.CreateTemp(dir, ".hoprism-dl-*.tmp")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	hasher := sha256.New()
	buf := make([]byte, 32*1024)
	var written int64
	lastReport := time.Time{}

	for {
		if err := ctx.Err(); err != nil {
			_ = tmp.Close()
			return "", err
		}
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			written += int64(n)
			if written > maxBytes {
				_ = tmp.Close()
				return "", errors.New("release archive exceeded max size")
			}
			if _, wErr := tmp.Write(buf[:n]); wErr != nil {
				_ = tmp.Close()
				return "", wErr
			}
			_, _ = hasher.Write(buf[:n])
			if onProgress != nil && (lastReport.IsZero() || time.Since(lastReport) >= 150*time.Millisecond) {
				onProgress(written, total)
				lastReport = time.Now()
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			_ = tmp.Close()
			return "", readErr
		}
	}

	if expectedSize > 0 && written != expectedSize {
		_ = tmp.Close()
		return "", fmt.Errorf("downloaded size %d does not match expected %d", written, expectedSize)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	if onProgress != nil {
		onProgress(written, total)
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return "", err
	}
	cleanupTmp = false
	return hex.EncodeToString(hasher.Sum(nil)), nil
}

type atomFeed struct {
	Entries []atomEntry `xml:"entry"`
}

type atomEntry struct {
	ID      string     `xml:"id"`
	Title   string     `xml:"title"`
	Updated string     `xml:"updated"`
	Content atomText   `xml:"content"`
	Links   []atomLink `xml:"link"`
}

type atomText struct {
	Type string `xml:"type,attr"`
	Body string `xml:",chardata"`
}

type atomLink struct {
	Rel  string `xml:"rel,attr"`
	Href string `xml:"href,attr"`
}

var htmlTagPattern = regexp.MustCompile(`<[^>]+>`)

func parseAtomFeed(data []byte) ([]ReleaseSummary, error) {
	var feed atomFeed
	if err := xml.Unmarshal(data, &feed); err != nil {
		return nil, fmt.Errorf("parse release feed: %w", err)
	}
	out := make([]ReleaseSummary, 0, len(feed.Entries))
	for _, entry := range feed.Entries {
		htmlURL := ""
		for _, link := range entry.Links {
			if link.Rel == "" || link.Rel == "alternate" {
				u, err := url.Parse(strings.TrimSpace(link.Href))
				if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil {
					continue
				}
				htmlURL = u.String()
				break
			}
		}
		tag := extractTagFromEntry(entry.ID, htmlURL, entry.Title)
		if tag == "" {
			continue
		}
		name := strings.TrimSpace(entry.Title)
		if name == "" {
			name = tag
		}
		out = append(out, ReleaseSummary{
			TagName:     tag,
			Name:        name,
			Body:        cleanAtomSummary(entry.Content.Body),
			PublishedAt: strings.TrimSpace(entry.Updated),
			HTMLURL:     htmlURL,
		})
	}
	return out, nil
}

func extractTagFromEntry(id, htmlURL, title string) string {
	for _, raw := range []string{htmlURL, id} {
		if idx := strings.LastIndex(raw, "/"); idx >= 0 && idx+1 < len(raw) {
			candidate := strings.TrimSpace(raw[idx+1:])
			if _, _, ok := ParseVersion(candidate); ok && candidate != "" {
				return candidate
			}
		}
	}
	if _, _, ok := ParseVersion(title); ok {
		return strings.TrimSpace(title)
	}
	return ""
}

func cleanAtomSummary(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	replaced := strings.NewReplacer("<br>", "\n", "<br/>", "\n", "<br />", "\n", "</p>", "\n", "</li>", "\n").Replace(raw)
	stripped := htmlTagPattern.ReplaceAllString(replaced, "")
	unescaped := html.UnescapeString(stripped)
	lines := strings.Split(unescaped, "\n")
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		t := strings.TrimSpace(line)
		if t != "" {
			cleaned = append(cleaned, t)
		}
	}
	text := strings.Join(cleaned, "\n")
	if truncated := strutil.TruncateRunes(text, 4000); len(truncated) < len(text) {
		return truncated + "..."
	}
	return text
}
