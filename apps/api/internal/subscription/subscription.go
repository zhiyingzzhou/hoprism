// Package subscription implements SSRF-safe HTTP(S) subscription fetching and host validation.
package subscription

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/net/idna"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/httpclient"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
)

// MaxInputBytes caps subscription downloads and request bodies at 8 MiB.
const MaxInputBytes = 8 << 20

var (
	hostnameLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	fakeIPRange   = netip.MustParsePrefix("198.18.0.0/15")
	reservedRange = []netip.Prefix{
		fakeIPRange,
		netip.MustParsePrefix("100.64.0.0/10"),
		netip.MustParsePrefix("192.0.0.0/24"),
		netip.MustParsePrefix("0.0.0.0/8"),
		netip.MustParsePrefix("240.0.0.0/4"),
		netip.MustParsePrefix("64:ff9b::/96"),
		netip.MustParsePrefix("2001::/32"),
		netip.MustParsePrefix("2002::/16"),
		netip.MustParsePrefix("fec0::/10"), netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("100::/64"), netip.MustParsePrefix("2001:db8::/32"),
	}
)

// ValidURL checks that raw is an HTTP(S) URL with a hostname, no credentials, and no fragment.
func ValidURL(raw string) bool {
	return netutil.ValidHTTPURL(raw)
}

// PublicAddress reports whether address is a globally routable unicast IP outside reserved ranges.
func PublicAddress(address netip.Addr) bool {
	address = address.Unmap()
	return address.IsGlobalUnicast() && !address.IsPrivate() && !slices.ContainsFunc(reservedRange, func(prefix netip.Prefix) bool { return prefix.Contains(address) })
}

// NormalizedSourceHost validates and canonicalizes a DNS hostname or bare IP address.
func NormalizedSourceHost(host string) string {
	if address, err := netip.ParseAddr(host); err == nil && address.Zone() == "" {
		return address.Unmap().String()
	}
	ascii, err := idna.Lookup.ToASCII(strings.TrimSuffix(strings.ToLower(host), "."))
	if err != nil || len(ascii) > 253 || ascii == "" {
		return ""
	}
	for _, label := range strings.Split(ascii, ".") {
		if !hostnameLabel.MatchString(label) {
			return ""
		}
	}
	return ascii
}

// NormalizeHosts validates, deduplicates, and sorts a list of trusted source hostnames or IPs.
func NormalizeHosts(hosts []string) ([]string, error) {
	if len(hosts) > 64 {
		return nil, problem.NewLocalizedError("TOO_MANY_HOSTS", "hosts", "最多允许 64 个主机名", "At most 64 hostnames are allowed.")
	}
	clean := make([]string, 0, len(hosts))
	for _, host := range hosts {
		host = strings.TrimSpace(host)
		if host == "" {
			continue
		}
		normalized := NormalizedSourceHost(host)
		if normalized == "" {
			return nil, problem.NewLocalizedError("INVALID_SOURCE_HOST", "hosts", fmt.Sprintf("无效来源主机 %s", host), fmt.Sprintf("Invalid source host %s.", host))
		}
		if address, err := netip.ParseAddr(normalized); err == nil && coreclient.RestrictedAddress(address) {
			return nil, problem.NewLocalizedError("INVALID_SOURCE_HOST", "hosts", fmt.Sprintf("链路本地、多播或未指定地址 %s 不能加入可信来源", host), fmt.Sprintf("Restricted address %s cannot be trusted.", host))
		}
		clean = append(clean, normalized)
	}
	slices.Sort(clean)
	return slices.Compact(clean), nil
}

// FakeIPDomain reports whether host is a dotted non-localhost domain eligible for Fake-IP allowance.
func FakeIPDomain(host string) bool {
	_, err := netip.ParseAddr(host)
	return host != "" && err != nil && strings.Contains(host, ".") && !strings.HasSuffix(host, ".localhost")
}

// SourceHost extracts and normalizes the hostname from a URL string.
func SourceHost(address string) string {
	parsed, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return NormalizedSourceHost(parsed.Hostname())
}

// SourceError carries a structured source download RFC 9457 Problem payload.
type SourceError struct {
	Problem  contract.Problem
	EnDetail string
}

func (failure *SourceError) Error() string { return failure.Problem.Detail }

// SourceIssue constructs a SourceError with a machine-readable SourceFailure reason.
func SourceIssue(reason contract.SourceFailureReason, host, detail string) *SourceError {
	return SourceIssueLocalized(reason, host, detail, detail)
}

// SourceIssueLocalized constructs a SourceError with localized Chinese and English messages.
func SourceIssueLocalized(reason contract.SourceFailureReason, host, zh, en string) *SourceError {
	if host != "" {
		zh = host + "：" + zh
		en = host + ": " + en
	}
	return &SourceError{
		Problem: contract.Problem{
			Type:   "about:blank",
			Detail: zh,
			Source: &contract.SourceFailure{Reason: reason, Host: host},
		},
		EnDetail: en,
	}
}

// WriteProblem writes the localized RFC 9457 Problem response for this SourceError.
func (failure *SourceError) WriteProblem(w http.ResponseWriter, r *http.Request) {
	p := failure.Problem
	if failure.EnDetail != "" {
		p.Detail = problem.Localized(r, failure.Problem.Detail, failure.EnDetail)
	}
	problem.WriteProblem(w, r, http.StatusUnprocessableEntity, p)
}

// WriteFailure writes a SourceError or plain error as an HTTP 422 RFC 9457 Problem response.
func WriteFailure(w http.ResponseWriter, r *http.Request, err error) {
	var failure *SourceError
	if errors.As(err, &failure) {
		failure.WriteProblem(w, r)
		return
	}
	problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
}

// Network injects DNS lookup, dialer, and root CA overrides for isolated testing.
type Network struct {
	Lookup func(context.Context, string, string) ([]netip.Addr, error)
	Dial   func(context.Context, string, string) (net.Conn, error)
	Roots  *x509.CertPool
}

var defaultNetwork = &Network{
	Lookup: net.DefaultResolver.LookupNetIP,
	Dial:   coreclient.NewControllerDialer(8 * time.Second).DialContext,
}

// FetchOptions configures how ReadSubscription retrieves and validates a remote subscription.
type FetchOptions struct {
	Budget      *atomic.Int64
	Offline     bool
	Options     contract.ProfileOptions
	Headers     http.Header
	Proxy       *url.URL
	Metadata    http.Header
	FakeIPHosts []string
	Network     *Network
}

// NewSourceTransport requires HTTPS for public destinations, even when a
// trusted internal hostname starts resolving to a public address.
func NewSourceTransport(trusted []string, settings FetchOptions) http.RoundTripper {
	return newSourceTransport(trusted, settings, false)
}

func newSourceTransport(trusted []string, settings FetchOptions, allowPublicHTTP bool) *sourceTransport {
	network := settings.Network
	if network == nil {
		network = defaultNetwork
	}
	insecure := settings.Options.DangerAcceptInvalidCerts != nil && *settings.Options.DangerAcceptInvalidCerts
	st := &sourceTransport{
		trusted:         trusted,
		settings:        settings,
		allowPublicHTTP: allowPublicHTTP,
	}
	st.transport = &http.Transport{
		MaxIdleConns:           32,
		MaxIdleConnsPerHost:    8,
		IdleConnTimeout:        30 * time.Second,
		ResponseHeaderTimeout:  30 * time.Second,
		ExpectContinueTimeout:  1 * time.Second,
		MaxResponseHeaderBytes: 128 << 10,
		TLSHandshakeTimeout:    8 * time.Second,
		ForceAttemptHTTP2:      true,
		// #nosec G402 -- explicit subscription-specific user opt-in, disabled by default.
		TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: network.Roots, InsecureSkipVerify: insecure},
		DialContext:     st.dialContext,
	}
	return st
}

type sourceTransport struct {
	trusted         []string
	settings        FetchOptions
	allowPublicHTTP bool
	transport       *http.Transport
}

func (transport *sourceTransport) CloseIdleConnections() {
	if transport != nil && transport.transport != nil {
		transport.transport.CloseIdleConnections()
	}
}

type sourceRequestMeta struct {
	host      string
	scheme    string
	addresses []netip.Addr
}

type sourceSchemeKey struct{}

func (transport *sourceTransport) dialContext(ctx context.Context, protocol, address string) (net.Conn, error) {
	settings := transport.settings
	network := settings.Network
	if network == nil {
		network = defaultNetwork
	}
	addrHost, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, SourceIssueLocalized(contract.SourceURL, addrHost, "订阅地址中的端口无效。", "Subscription URL has an invalid port.")
	}
	lookupHost := NormalizedSourceHost(addrHost)
	if lookupHost == "" {
		return nil, SourceIssueLocalized(contract.SourceURL, "", "订阅地址中的主机名无效。", "Subscription URL has an invalid hostname.")
	}
	var addresses []netip.Addr
	if meta, ok := ctx.Value(sourceSchemeKey{}).(sourceRequestMeta); ok && meta.host == lookupHost && len(meta.addresses) > 0 {
		addresses = meta.addresses
	} else {
		addresses, err = network.Lookup(ctx, "ip", lookupHost)
		if err != nil {
			if timedOut(err) {
				return nil, SourceIssueLocalized(contract.SourceDNS, lookupHost, "DNS 查询超时；请检查管理服务使用的 DNS。", "DNS lookup timed out; check the panel server's DNS.")
			}
			return nil, SourceIssueLocalized(contract.SourceDNS, lookupHost, "DNS 解析失败；请核对域名，以及管理服务使用的 DNS。", "DNS resolution failed; check the domain and panel server DNS.")
		}
		scheme := "https"
		if meta, ok := ctx.Value(sourceSchemeKey{}).(sourceRequestMeta); ok && meta.scheme != "" {
			scheme = meta.scheme
		}
		if err := transport.checkAddresses(lookupHost, scheme, addresses); err != nil {
			return nil, err
		}
	}
	for _, ip := range addresses {
		target := net.JoinHostPort(ip.Unmap().String(), port)
		var conn net.Conn
		if settings.Proxy != nil {
			conn, err = DialSubscriptionProxy(ctx, settings.Proxy, target)
		} else {
			conn, err = network.Dial(ctx, protocol, target)
		}
		if err == nil {
			return conn, nil
		}
		if ctx.Err() != nil {
			break
		}
	}
	if settings.Proxy != nil {
		return nil, SourceIssueLocalized(contract.SourceProxy, lookupHost, "代理连接失败。请核对管理服务到代理的网络、代理端口和凭据。", "Proxy connection failed. Check proxy reachability, port, and credentials.")
	}
	if timedOut(err) {
		return nil, SourceIssueLocalized(contract.SourceTimeout, lookupHost, "连接超时。请检查管理服务的出口网络或订阅的超时设置。", "Connection timed out. Check outbound network or subscription timeout.")
	}
	return nil, SourceIssueLocalized(contract.SourceConnect, lookupHost, "无法建立连接。请核对端口、服务器出口网络和订阅站是否在线。", "Could not establish connection. Check port, outbound network, and upstream availability.")
}

func (transport sourceTransport) checkAddresses(host, scheme string, addresses []netip.Addr) error {
	if len(addresses) == 0 {
		return SourceIssueLocalized(contract.SourceDNS, host, "DNS 没有返回地址；请检查管理服务使用的 DNS。", "DNS returned no addresses; check the DNS configured for the panel server.")
	}
	fakeCount := 0
	for _, address := range addresses {
		if coreclient.RestrictedAddress(address) {
			return SourceIssueLocalized(
				contract.SourcePrivate,
				host,
				"目标解析到了受限或链路本地地址，已拒绝连接。",
				"DNS returned a restricted or link-local address; connection refused.",
			)
		}
		if fakeIPRange.Contains(address.Unmap()) {
			fakeCount++
			continue
		}
		public := PublicAddress(address)
		if public && scheme == "http" && !transport.allowPublicHTTP {
			return SourceIssueLocalized(contract.SourcePrivate, host, "公网地址必须使用 HTTPS。", "Public destinations require HTTPS.")
		}
		if !public && !slices.Contains(transport.trusted, host) {
			return SourceIssueLocalized(
				contract.SourcePrivate,
				host,
				"DNS 返回了内网或保留地址，请核对域名和服务器 DNS。如果是你自己的内网源，可在设置 → 后端管理 → 订阅源中单独允许。",
				"DNS returned a private or reserved address. Verify the domain and server DNS, or allowlist internal hosts under Settings -> Backends -> Sources.",
			)
		}
	}
	if fakeCount == 0 {
		return nil
	}
	if fakeCount != len(addresses) {
		return SourceIssueLocalized(
			contract.SourcePrivate,
			host,
			"DNS 同时返回了 Fake-IP 和其他地址。请让管理服务使用返回一致结果的 DNS。",
			"DNS returned both Fake-IP and non-Fake-IP addresses. Use consistent DNS on the panel server.",
		)
	}
	if scheme != "https" || !FakeIPDomain(host) || (transport.settings.Options.DangerAcceptInvalidCerts != nil && *transport.settings.Options.DangerAcceptInvalidCerts) {
		return SourceIssueLocalized(
			contract.SourcePrivate,
			host,
			"Fake-IP 只允许使用域名、HTTPS 和有效证书。请核对链接，关闭“允许无效证书”。",
			"Fake-IP sources require a domain name, HTTPS, and valid TLS certificates. Disable insecure cert override.",
		)
	}
	if !slices.Contains(transport.settings.FakeIPHosts, host) {
		return SourceIssueLocalized(
			contract.SourceFakeIP,
			host,
			"DNS 返回了 Fake-IP，请求还没发到订阅站。请确认域名再重试，证书仍会校验。",
			"DNS resolved to Fake-IP before reaching upstream. Confirm trusting this host and retry; certificates remain verified.",
		)
	}
	return nil
}

func timedOut(err error) bool {
	var networkError net.Error
	return errors.As(err, &networkError) && networkError.Timeout()
}

// DialSubscriptionProxy opens an HTTP(S) CONNECT tunnel through proxyURL to target.
func DialSubscriptionProxy(ctx context.Context, proxyURL *url.URL, target string) (net.Conn, error) {
	if proxyURL.Scheme != "http" && proxyURL.Scheme != "https" {
		return nil, problem.NewLocalizedError("PROXY_SCHEME", "", "系统代理需要 HTTP(S) CONNECT", "System proxy requires HTTP(S) CONNECT.")
	}
	port := proxyURL.Port()
	if port == "" {
		port = "80"
		if proxyURL.Scheme == "https" {
			port = "443"
		}
	}
	dialer := coreclient.NewControllerDialer(8 * time.Second)
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(proxyURL.Hostname(), port))
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(8 * time.Second)
	if end, ok := ctx.Deadline(); ok && end.Before(deadline) {
		deadline = end
	}
	_ = conn.SetDeadline(deadline)
	if proxyURL.Scheme == "https" {
		secure := tls.Client(conn, &tls.Config{ServerName: proxyURL.Hostname(), MinVersion: tls.VersionTLS12})
		if err = secure.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return nil, err
		}
		conn = secure
	}
	request := &http.Request{Method: http.MethodConnect, URL: &url.URL{Opaque: target}, Host: target, Header: http.Header{}}
	if proxyURL.User != nil {
		password, _ := proxyURL.User.Password()
		request.Header.Set("Proxy-Authorization", "Basic "+basicAuth(proxyURL.User.Username(), password))
	}
	if err = request.Write(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}
	br := bufio.NewReader(io.LimitReader(conn, 64<<10))
	// A successful CONNECT transfers the stream to the caller. Closing its body would consume tunneled bytes.
	reply, err := http.ReadResponse(br, request) //nolint:bodyclose
	if err != nil || reply.StatusCode != http.StatusOK {
		_ = conn.Close()
		return nil, problem.NewLocalizedError("PROXY_REJECTED", "", "代理拒绝订阅连接", "Proxy rejected the subscription connection.")
	}
	_ = conn.SetDeadline(time.Time{})
	if n := br.Buffered(); n > 0 {
		return &bufferedConn{
			Conn:   conn,
			reader: io.MultiReader(io.LimitReader(br, int64(n)), conn),
		}, nil
	}
	return conn, nil
}

type bufferedConn struct {
	net.Conn
	reader io.Reader
}

func (b *bufferedConn) Read(p []byte) (int, error) {
	return b.reader.Read(p)
}

func basicAuth(user, pass string) string {
	return base64.StdEncoding.EncodeToString([]byte(user + ":" + pass))
}

func (transport *sourceTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	settings := transport.settings
	network := settings.Network
	if network == nil {
		network = defaultNetwork
	}
	host := NormalizedSourceHost(request.URL.Hostname())
	if host == "" {
		return nil, SourceIssueLocalized(contract.SourceURL, "", "订阅地址中的主机名无效。", "Subscription URL has an invalid hostname.")
	}
	// Pre-check DNS and SSRF policy on every request (even when reusing a pooled connection).
	addresses, err := network.Lookup(request.Context(), "ip", host)
	if err != nil {
		if timedOut(err) {
			return nil, SourceIssueLocalized(contract.SourceDNS, host, "DNS 查询超时；请检查管理服务使用的 DNS。", "DNS lookup timed out; check the panel server's DNS.")
		}
		return nil, SourceIssueLocalized(contract.SourceDNS, host, "DNS 解析失败；请核对域名，以及管理服务使用的 DNS。", "DNS resolution failed; check the domain and panel server DNS.")
	}
	if err := transport.checkAddresses(host, request.URL.Scheme, addresses); err != nil {
		return nil, err
	}
	reqWithScheme := request.Clone(context.WithValue(request.Context(), sourceSchemeKey{}, sourceRequestMeta{
		host:      host,
		scheme:    request.URL.Scheme,
		addresses: addresses,
	}))
	reply, err := transport.transport.RoundTrip(reqWithScheme)
	if err == nil {
		return reply, nil
	}
	var failure *SourceError
	if errors.As(err, &failure) {
		return nil, failure
	}
	if timedOut(err) {
		return nil, SourceIssueLocalized(contract.SourceTimeout, host, "等待订阅站响应超时。可在新建或编辑订阅中调整 HTTP 请求超时。", "Timed out waiting for response. Adjust request timeout in profile settings.")
	}
	var cert *tls.CertificateVerificationError
	var record tls.RecordHeaderError
	var alert tls.AlertError
	if errors.As(err, &cert) || errors.As(err, &record) || errors.As(err, &alert) || strings.Contains(err.Error(), "tls:") {
		return nil, SourceIssueLocalized(contract.SourceTLS, host, "HTTPS 握手或证书校验失败。请核对域名、服务器时间和证书链，不要关闭证书校验。", "TLS handshake or certificate verification failed. Check domain, system clock, and certificate chain.")
	}
	return nil, SourceIssueLocalized(contract.SourceConnect, host, "连接中断或站点未返回有效的 HTTP 响应。请检查服务器出口网络。", "Connection reset or upstream returned an invalid HTTP response. Check outbound connectivity.")
}

// FetchSource downloads a remote subscription URL with default options and optional trusted hosts.
func FetchSource(ctx context.Context, rawURL string, trusted ...string) (string, error) {
	return ReadSubscription(ctx, rawURL, trusted, FetchOptions{})
}

// ReadSubscription downloads and validates a remote subscription body under SSRF/size/TLS policy.
func ReadSubscription(ctx context.Context, rawURL string, trusted []string, settings FetchOptions) (string, error) {
	if settings.Offline {
		return "", problem.NewLocalizedError("OFFLINE_LIBRARY", "", "此订阅库依赖未打包的远程提供者；请恢复完整面板快照或在订阅页重新导入源地址", "This profile depends on external remote providers; restore a full snapshot or re-import from Profiles.")
	}
	if !ValidURL(rawURL) {
		return "", SourceIssueLocalized(contract.SourceURL, "", "订阅链接无效，请填写完整的 HTTP 或 HTTPS 地址。", "Invalid subscription URL; provide a complete HTTP or HTTPS address.")
	}
	timeout := 0
	if settings.Options.TimeoutSeconds != nil {
		timeout = *settings.Options.TimeoutSeconds
	}
	if timeout <= 0 || timeout > 600 {
		timeout = 60
	}
	initialURL, err := url.Parse(rawURL)
	if err != nil {
		return "", SourceIssueLocalized(contract.SourceURL, "", "订阅链接无效。", "Invalid subscription URL.")
	}
	initialHost := NormalizedSourceHost(initialURL.Hostname())
	var effectiveTrusted []string
	if initialHost != "" && slices.Contains(trusted, initialHost) {
		effectiveTrusted = trusted
	}
	transport := newSourceTransport(effectiveTrusted, settings, true)
	defer transport.CloseIdleConnections()
	client := httpclient.NewWithTransport(time.Duration(timeout)*time.Second, transport, func(request *http.Request, via []*http.Request) error {
		prev := via[len(via)-1].URL
		prevHost := NormalizedSourceHost(prev.Hostname())
		nextHost := NormalizedSourceHost(request.URL.Hostname())
		downgraded := prev.Scheme == "https" && request.URL.Scheme != "https"
		untrustedHTTPJump := prev.Scheme == "http" && request.URL.Scheme == "http" && nextHost != prevHost && !slices.Contains(effectiveTrusted, nextHost)
		untrustedReentry := slices.Contains(effectiveTrusted, nextHost) && !slices.Contains(effectiveTrusted, prevHost)
		if len(via) > 3 || !ValidURL(request.URL.String()) || downgraded || untrustedHTTPJump || untrustedReentry {
			return SourceIssueLocalized(contract.SourceRedirect, prevHost, "已停止不安全或过多的跳转。请使用最终的 HTTPS 订阅链接。", "Stopped unsafe or excessive redirects. Use the final HTTPS subscription URL.")
		}
		request.Header.Del("Referer")
		for header := range settings.Headers {
			request.Header.Del(header)
		}
		return nil
	})
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", SourceIssueLocalized(contract.SourceURL, "", "订阅链接无效。", "Invalid subscription URL.")
	}
	ua := ""
	if settings.Options.UserAgent != nil {
		ua = *settings.Options.UserAgent
	}
	if ua == "" {
		ua = "Hoprism (Mihomo)"
	}
	request.Header.Set("User-Agent", ua)
	for header, values := range settings.Headers {
		request.Header[http.CanonicalHeaderKey(header)] = slices.Clone(values)
	}
	reply, err := client.Do(request)
	if err != nil {
		var failure *SourceError
		if errors.As(err, &failure) {
			return "", failure
		}
		if timedOut(err) {
			return "", SourceIssueLocalized(contract.SourceTimeout, SourceHost(rawURL), "下载超时。请检查管理服务的网络或调整订阅超时。", "Download timed out. Check network or subscription timeout.")
		}
		return "", SourceIssueLocalized(contract.SourceRedirect, SourceHost(rawURL), "未能完成 HTTP 请求或跳转。请核对最终的订阅地址。", "Failed to complete HTTP request or redirects. Verify the final URL.")
	}
	defer func() { _ = reply.Body.Close() }()
	host := NormalizedSourceHost(reply.Request.URL.Hostname())
	if reply.StatusCode/100 != 2 {
		zhHint, enHint := "请核对订阅链接，稍后再试。", "Check the subscription URL and retry later."
		switch reply.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			zhHint = "站点拒绝了请求；请核对订阅凭据、有效期及服务商的访问限制。"
			enHint = "Access denied by upstream; check credentials, expiry, and provider restrictions."
		case http.StatusNotFound, http.StatusGone:
			zhHint = "站点找不到此订阅；请从服务商重新复制订阅链接。"
			enHint = "Subscription not found at upstream; copy the link again from your provider."
		case http.StatusTooManyRequests:
			zhHint = "站点限制了请求频率；请稍后再试。"
			enHint = "Upstream rate limit exceeded; retry later."
		}
		failure := SourceIssueLocalized(
			contract.SourceHTTP,
			host,
			fmt.Sprintf("订阅站返回 HTTP %d。%s", reply.StatusCode, zhHint),
			fmt.Sprintf("Upstream returned HTTP %d. %s", reply.StatusCode, enHint),
		)
		failure.Problem.Source.Status = &reply.StatusCode
		return "", failure
	}
	var body io.Reader = reply.Body
	if settings.Budget != nil {
		body = budgetReader{body, settings.Budget}
	}
	raw, err := io.ReadAll(io.LimitReader(body, MaxInputBytes+1))
	if len(raw) > MaxInputBytes || errors.Is(err, errProviderBudget) {
		return "", SourceIssueLocalized(contract.SourceTooLarge, host, "订阅内容超过 8 MiB，请使用更小的配置。", "Subscription payload exceeds 8 MiB; use a smaller profile.")
	}
	if timedOut(err) {
		return "", SourceIssueLocalized(contract.SourceTimeout, host, "读取订阅内容超时。请检查网络或调整订阅超时。", "Timed out reading subscription body. Check network or subscription timeout.")
	}
	if err != nil {
		return "", SourceIssueLocalized(contract.SourceContent, host, "订阅内容没有完整传回，请重新下载。", "Subscription download was incomplete; please retry.")
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return "", SourceIssueLocalized(contract.SourceContent, host, "订阅站返回了空内容，请核对订阅链接。", "Upstream returned an empty subscription; verify the URL.")
	}
	if settings.Metadata != nil {
		for _, name := range []string{"Content-Disposition", "Subscription-Userinfo", "Profile-Update-Interval", "Profile-Web-Page-Url"} {
			settings.Metadata.Set(name, reply.Header.Get(name))
		}
	}
	return string(raw), nil
}

var errProviderBudget = errors.New("provider download budget exhausted")

type budgetReader struct {
	reader    io.Reader
	remaining *atomic.Int64
}

func (b budgetReader) Read(buf []byte) (int, error) {
	limit := max(0, b.remaining.Load()) + 1
	n, err := b.reader.Read(buf[:min(int64(len(buf)), limit)])
	if b.remaining.Add(-int64(n)) < 0 {
		return 0, errProviderBudget
	}
	return n, err
}
