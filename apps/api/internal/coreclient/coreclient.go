// Package coreclient provides HTTP client helpers and shared types for talking to proxy controllers.
package coreclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/platform/httpclient"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
	"hoprism/internal/platform/strutil"
)

// Endpoint describes a resolved proxy controller connection with decrypted credentials.
type Endpoint struct {
	contract.Backend
	URL               string
	Secret            string
	Username          string
	MixedProxyAddress *string
	MetricsEpoch      string
}

// Route maps an operation name to a controller HTTP method and path template.
type Route struct {
	Method string
	Path   string
}

// ErrNoHTTPProxy indicates the controller did not report a usable HTTP or mixed proxy port.
var ErrNoHTTPProxy = problem.NewLocalizedError("NO_HTTP_PROXY", "", "内核未报告可用的 HTTP 或混合代理端口", "The controller has no HTTP or mixed proxy port enabled.")

var (
	httpClient              = ControllerClient(25 * time.Second)
	longOpHTTPClient        = ControllerClient(5 * time.Minute)
	safeSegmentPattern      = regexp.MustCompile(`[\x00-\x1f]`)
	installedUpgradeVersion = regexp.MustCompile(`^(?:update error:\s*)?already using latest version ([[:alnum:]][[:alnum:].+_-]{0,95})$`)
)

func clientForRequest(method, path string) *http.Client {
	if method == http.MethodPost && (path == "/upgrade" || path == "/upgrade/ui" || path == "/configs/geo" || path == "/upgrade/geo") {
		return longOpHTTPClient
	}
	return httpClient
}

// RequestTimeout returns the outbound deadline for a controller operation.
func RequestTimeout(method, path string) time.Duration {
	return clientForRequest(method, path).Timeout
}

// Commands lists supported Mihomo-compatible controller operations.
var Commands = map[string]Route{
	"version":             {"GET", "/version"},
	"config":              {"GET", "/configs"},
	"proxies":             {"GET", "/proxies"},
	"group":               {"GET", "/proxies/{name}"},
	"select":              {"PUT", "/proxies/{name}"},
	"unfix":               {"DELETE", "/proxies/{name}"},
	"delay":               {"GET", "/proxies/{name}/delay"},
	"groupDelay":          {"GET", "/group/{name}/delay"},
	"providers":           {"GET", "/providers/proxies"},
	"refreshProvider":     {"PUT", "/providers/proxies/{name}"},
	"testProvider":        {"GET", "/providers/proxies/{name}/healthcheck"},
	"providerDelay":       {"GET", "/providers/proxies/{name}/{member}/healthcheck"},
	"rules":               {"GET", "/rules"},
	"ruleProviders":       {"GET", "/providers/rules"},
	"refreshRuleProvider": {"PUT", "/providers/rules/{name}"},
	"disableRules":        {"PATCH", "/rules/disable"},
	"connections":         {"GET", "/connections"},
	"close":               {"DELETE", "/connections/{name}"},
	"closeAll":            {"DELETE", "/connections"},
	"dns":                 {"GET", "/dns/query"},
	"flushDNS":            {"POST", "/cache/dns/flush"},
	"flushFakeIP":         {"POST", "/cache/fakeip/flush"},
	"patch":               {"PATCH", "/configs"},
	"reload":              {"PUT", "/configs"},
	"restart":             {"POST", "/restart"},
	"geo":                 {"POST", "/configs/geo"},
	"upgradeCore":         {"POST", "/upgrade"},
	"upgradeUI":           {"POST", "/upgrade/ui"},
	"weights":             {"GET", "/group/weights"},
	"flushWeights":        {"POST", "/cache/smart/flush"},
	"block":               {"DELETE", "/connections/smart/{name}"},
	"stats":               {"GET", "/stats"},
	"toggleRule":          {"PUT", "/rules/{name}"},
}

// HTTPClient returns the shared no-redirect HTTP client for controller calls.
func HTTPClient() *http.Client { return httpClient }

// PublicRuntimeFields lists controller /configs keys safe for UI exposure and runtime profile output.
var PublicRuntimeFields = []string{
	"ipv6", "sniffing", "tcp-concurrent", "find-process-mode", "allow-lan",
	"bind-address", "port", "socks-port", "mixed-port", "redir-port", "tproxy-port", "unified-delay",
}

// Ptr dereferences value or returns the zero value of T when nil.
func Ptr[T any](value *T) (out T) {
	if value != nil {
		return *value
	}
	return out
}

func truncateRunes(s string, maxRunes int) string {
	return strutil.TruncateRunes(s, maxRunes)
}

// SafeSegment checks whether val is a safe path/identifier segment without control characters.
func SafeSegment(val string) bool {
	return val != "" && len(val) <= 512 && val != "." && val != ".." && !safeSegmentPattern.MatchString(val)
}

// ModeOnlyConfig reports whether the backend kind only exposes proxy mode configuration.
func ModeOnlyConfig(kind string) bool {
	return kind == "honk" || kind == "refind"
}

// Call executes an HTTP request against ep using Bearer authentication.
func Call(ctx context.Context, ep Endpoint, method, path string, params map[string]string, body any) ([]byte, int, error) {
	return NativeCall(ctx, ep, method, path, params, body, nil)
}

// NativeCall executes an HTTP request against ep with optional custom headers.
func NativeCall(ctx context.Context, ep Endpoint, method, path string, params map[string]string, body any, headers map[string]string) ([]byte, int, error) {
	var content io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		content = bytes.NewReader(raw)
	}
	query := url.Values{}
	for k, v := range params {
		query.Set(k, v)
	}
	address := ep.URL + path
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, address, content)
	if err != nil {
		return nil, http.StatusBadRequest, problem.NewLocalizedError("INVALID_REQUEST", "", "请求格式错误", "Invalid controller request.")
	}
	if ep.Secret != "" {
		req.Header.Set("Authorization", "Bearer "+ep.Secret)
	}
	req.Header.Set("Content-Type", "application/json")
	for field, value := range headers {
		req.Header.Set(field, value)
	}
	res, err := clientForRequest(method, path).Do(req)
	if err != nil {
		if method == http.MethodPost && path == "/upgrade" {
			var netErr net.Error
			if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
				return nil, http.StatusGatewayTimeout, problem.ControllerIssueLocalized(contract.CoreUnreachable, 0, "内核升级等待超时，内核可能仍在下载或重启中，请稍候检查当前版本。", "Core upgrade timed out; it may still be downloading or restarting.")
			}
			return nil, http.StatusBadGateway, problem.ControllerIssueLocalized(contract.CoreUnreachable, 0, "升级请求连接中断，内核可能正在重启或控制器不可达。", "Upgrade request interrupted; the core may be restarting or unreachable.")
		}
		return nil, http.StatusBadGateway, problem.ControllerIssueLocalized(contract.CoreUnreachable, 0, "管理服务未能连接控制器；请检查控制器地址和容器网络。", "Management service could not connect to the controller; check URL and container network.")
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		if method == http.MethodPost && path == "/upgrade" {
			if res.StatusCode == http.StatusInternalServerError {
				if version := InstalledCoreUpgradeVersion(raw); version != "" {
					result, err := json.Marshal(map[string]string{"status": "up-to-date", "version": version})
					return result, http.StatusOK, err
				}
			}
			var reply struct {
				Message string `json:"message"`
			}
			msg := strings.TrimSpace(string(raw))
			if json.Unmarshal(raw, &reply) == nil && strings.TrimSpace(reply.Message) != "" {
				msg = strings.TrimSpace(reply.Message)
			}
			msg = truncateRunes(msg, 256)
			logging.Logger().Warn("core upgrade upstream error", "backend", ep.Id, "status", res.StatusCode, "detail", logging.RedactError(errors.New(msg)))
		}
		return nil, res.StatusCode, problem.ResponseIssue(method, path, res.StatusCode, raw)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, (32<<20)+1))
	if err != nil || len(raw) > 32<<20 {
		return nil, http.StatusBadGateway, problem.ControllerIssueLocalized(contract.CoreBadResponse, res.StatusCode, "无法完整读取控制器响应。", "Could not read full controller response.")
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return []byte(`{}`), res.StatusCode, nil
	}
	if !json.Valid(raw) {
		return nil, http.StatusBadGateway, problem.ControllerIssueLocalized(contract.CoreBadResponse, res.StatusCode, "控制器未返回 JSON。", "Controller did not return valid JSON.")
	}
	return raw, res.StatusCode, nil
}

// InstalledCoreUpgradeVersion extracts the version from Mihomo's "already using latest version" message.
func InstalledCoreUpgradeVersion(raw []byte) string {
	var reply struct{ Message string }
	if json.Unmarshal(raw, &reply) != nil {
		return ""
	}
	match := installedUpgradeVersion.FindStringSubmatch(strings.TrimSpace(reply.Message))
	if len(match) != 2 {
		return ""
	}
	return match[1]
}

// CoreProxy resolves the HTTP/mixed proxy URL advertised by a controller's /configs endpoint.
func CoreProxy(ctx context.Context, target Endpoint) (*url.URL, error) {
	if target.Kind == "dae" {
		return nil, ErrNoHTTPProxy
	}
	raw, _, err := Call(ctx, target, http.MethodGet, "/configs", nil, nil)
	if err != nil {
		return nil, err
	}
	var ports struct {
		Mixed int `json:"mixed-port"`
		HTTP  int `json:"port"`
	}
	if json.Unmarshal(raw, &ports) != nil {
		return nil, problem.NewLocalizedError("CORE_PROXY_PARSE", "", "无法读取内核代理端口", "Unable to read controller proxy ports.")
	}
	port := ports.Mixed
	if port == 0 {
		port = ports.HTTP
	}
	if port < 1 || port > 65535 {
		return nil, ErrNoHTTPProxy
	}
	controller, err := url.Parse(target.URL)
	if err != nil || controller.Hostname() == "" {
		return nil, ErrNoHTTPProxy
	}
	return &url.URL{Scheme: "http", Host: net.JoinHostPort(controller.Hostname(), strconv.Itoa(port))}, nil
}

// VisibleRuntimeConfig filters a raw controller /configs response down to panel-supported fields.
func VisibleRuntimeConfig(raw []byte, kind string) (map[string]any, error) {
	var incoming map[string]json.RawMessage
	if err := json.Unmarshal(raw, &incoming); err != nil {
		return nil, problem.NewLocalizedError("CORE_CONFIG_INVALID", "", "内核配置响应无效", "Controller runtime configuration response is invalid.")
	}
	visible := make(map[string]any)
	fields := []string{"mode", "log-level"}
	if !ModeOnlyConfig(kind) {
		fields = append(fields, PublicRuntimeFields...)
	}
	for _, field := range fields {
		if data, ok := incoming[field]; ok {
			visible[field] = data
		}
	}
	if ModeOnlyConfig(kind) {
		for _, field := range []string{"mode-list", "modes"} {
			var modes []string
			if json.Unmarshal(incoming[field], &modes) == nil && len(modes) > 0 {
				visible["mode-list"] = modes
				break
			}
		}
		return visible, nil
	}
	if settings, ok := incoming["tun"]; ok {
		var tun struct {
			Enable bool `json:"enable"`
		}
		if json.Unmarshal(settings, &tun) == nil {
			visible["tun"] = tun
		}
	}
	return visible, nil
}

// NewControllerDialer checks each resolved controller or proxy address before connecting.
func NewControllerDialer(timeout time.Duration) *net.Dialer {
	return &net.Dialer{Timeout: timeout, Control: func(_, address string, _ syscall.RawConn) error {
		addr, err := netip.ParseAddrPort(address)
		if err != nil {
			return err
		}
		if RestrictedAddress(addr.Addr()) {
			return errors.New("controller address is restricted")
		}
		return nil
	}}
}

func ControllerClient(timeout time.Duration) *http.Client {
	transport := httpclient.NewTransport()
	transport.Proxy = nil
	dialer := NewControllerDialer(10 * time.Second)
	dialer.KeepAlive = 30 * time.Second
	transport.DialContext = dialer.DialContext
	return httpclient.NewWithTransport(timeout, transport, func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse })
}
func RestrictedAddress(address netip.Addr) bool {
	ip := address.Unmap().WithZone("")
	return ip.IsLinkLocalUnicast() || ip.IsMulticast() || ip.IsUnspecified() ||
		ip == netip.MustParseAddr("fd00:ec2::254") ||
		ip == netip.MustParseAddr("100.100.100.200")
}
