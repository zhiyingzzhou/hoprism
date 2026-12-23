// Package pac validates, generates, and formats Proxy Auto-Config (PAC) scripts.
package pac

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/fastschema/qjs"

	"hoprism/internal/contract"
	"hoprism/internal/platform/jsbox"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

// MediaType is the MIME content type served for PAC files.
const MediaType = "application/x-ns-proxy-autoconfig"

// Stored holds the persisted PAC script revision, token, draft, and compiled output.
type Stored struct {
	Revision string                 `json:"revision"`
	Draft    contract.ProxyPACDraft `json:"draft"`
	Token    string                 `json:"token"`
	Text     string                 `json:"text"`
}

// Document builds the API representation of Stored for the specified backend ID.
func (entry Stored) Document(id string) contract.ProxyPACDocument {
	const address = "%proxy_host%:%mixed-port%"
	document := contract.ProxyPACDocument{Revision: entry.Revision, Draft: entry.Draft}
	document.DefaultScripts.Mixed = defaultScript(mixedDirective(address))
	document.DefaultScripts.Http = defaultScript("PROXY " + address)
	document.DefaultScripts.Socks5 = defaultScript("SOCKS5 " + address)
	if entry.Token != "" {
		path := "/api/backends/" + url.PathEscape(id) + "/proxy-pac/" + entry.Token + "/proxy.pac"
		document.Path = &path
	}
	return document
}

func defaultScript(directive string) string {
	return "function FindProxyForURL(url, host) {\n  return " + strconv.Quote(directive) + ";\n}\n"
}

func mixedDirective(address string) string {
	return "PROXY " + address + "; SOCKS5 " + address + "; DIRECT;"
}

// Prepare validates draft, normalizes bypass rules, validates custom QuickJS PAC scripts,
// and returns the normalized draft along with the rendered PAC JavaScript source.
func Prepare(ctx context.Context, scriptSlots chan struct{}, draft contract.ProxyPACDraft) (contract.ProxyPACDraft, string, error) {
	if len(draft.Script) > 65536 || strings.ContainsRune(draft.Script, 0) || len(draft.Bypass) > 128 {
		return draft, "", problem.NewLocalizedError("PAC_LIMIT_EXCEEDED", "script", "PAC 脚本不得超过 64 KiB，绕过规则最多 128 条", "PAC script cannot exceed 64 KiB and bypass rules cannot exceed 128 entries.")
	}
	proxy, directive, err := parseAddress(draft.Proxy)
	if err != nil {
		return draft, "", err
	}
	draft.Proxy = proxy
	if draft.MixedPort && !strings.HasPrefix(proxy, "http://") {
		return draft, "", problem.NewLocalizedError("PAC_MIXED_SCHEME", "proxy", "混合端口使用 HTTP 地址；单独的 SOCKS5 地址仅使用 SOCKS5", "Mixed port requires an http:// proxy URL; use standalone mode for socks5://.")
	}
	clean := make([]string, 0, len(draft.Bypass))
	var checks []string
	seen := make(map[string]bool)
	for index, rule := range draft.Bypass {
		normalized, check := parseRule(strings.TrimSpace(rule))
		if normalized == "" {
			return draft, "", problem.NewLocalizedError("PAC_INVALID_BYPASS", "bypass", fmt.Sprintf("第 %d 条绕过规则无效：请填写主机、域名通配、IPv4 网段或 <local>", index+1), fmt.Sprintf("Bypass rule #%d is invalid; specify a host, wildcard domain, IPv4 CIDR, or <local>.", index+1))
		}
		if seen[normalized] {
			continue
		}
		seen[normalized] = true
		clean = append(clean, normalized)
		checks = append(checks, "  if ("+check+") return \"DIRECT\";\n")
	}
	draft.Bypass = clean
	if draft.MixedPort {
		directive = mixedDirective(strings.TrimPrefix(proxy, "http://"))
	}
	source := draft.Script
	complete := false
	if strings.TrimSpace(source) != "" {
		_, authority, _ := strings.Cut(proxy, "://")
		portStart := strings.LastIndexByte(authority, ':')
		source = strings.NewReplacer("%proxy_host%", authority[:portStart], "%mixed-port%", authority[portStart+1:]).Replace(source)
		complete, err = validateScript(ctx, scriptSlots, source)
		if err != nil {
			return draft, "", err
		}
	} else {
		source = ""
		draft.Script = ""
		if len(checks) == 0 {
			return draft, defaultScript(directive), nil
		}
	}
	var script strings.Builder
	if complete {
		script.WriteString("var hoprismProxyForURL = (function () {\n")
		script.WriteString(source)
		script.WriteString("\n  return FindProxyForURL;\n})();\n\n")
	}
	script.WriteString("function FindProxyForURL(url, host) {\n  var hostname = host.toLowerCase().replace(/^\\[|\\]$|\\.$/g, \"\");\n")
	script.WriteString(strings.Join(checks, ""))
	switch {
	case complete:
		script.WriteString("  return hoprismProxyForURL(url, host);\n")
	case source != "":
		fmt.Fprintf(&script, "  var proxy = %s;\n", strconv.Quote(directive))
		script.WriteString("  return (function (url, host, proxy) {\n")
		script.WriteString(source)
		script.WriteString("\n    return proxy;\n  })(url, host, proxy);\n")
	default:
		fmt.Fprintf(&script, "  return %s;\n", strconv.Quote(directive))
	}
	script.WriteString("}\n")
	return draft, script.String(), nil
}

func parseAddress(raw string) (string, string, error) {
	if len(raw) <= 300 {
		value, err := url.Parse(strings.TrimSpace(raw))
		if err == nil && value.User == nil && value.Path == "" && value.RawQuery == "" && !value.ForceQuery && value.Fragment == "" {
			host := subscription.NormalizedSourceHost(value.Hostname())
			port, portErr := strconv.ParseUint(value.Port(), 10, 16)
			scheme := strings.ToLower(value.Scheme)
			if host != "" && host != "0.0.0.0" && host != "::" && portErr == nil && port > 0 && (scheme == "http" || scheme == "socks5") {
				address := net.JoinHostPort(host, strconv.FormatUint(port, 10))
				protocol := "PROXY"
				if scheme == "socks5" {
					protocol = "SOCKS5"
				}
				return scheme + "://" + address, protocol + " " + address, nil
			}
		}
	}
	return "", "", problem.NewLocalizedError("PAC_INVALID_PROXY", "proxy", "PAC 代理地址需要带端口的 HTTP 或 SOCKS5 地址，不能包含凭据、路径或参数", "PAC proxy URL must be http:// or socks5:// with a port and without credentials, paths, or query parameters.")
}

func parseRule(rule string) (string, string) {
	if len(rule) > 255 {
		return "", ""
	}
	if strings.EqualFold(rule, "<local>") {
		return "<local>", `hostname.indexOf(".") < 0 && hostname.indexOf(":") < 0`
	}
	if prefix, err := netip.ParsePrefix(rule); err == nil && prefix.Addr().Is4() {
		return ipv4Rule(prefix)
	}
	if suffix, found := strings.CutPrefix(rule, "*."); found {
		host := subscription.NormalizedSourceHost(suffix)
		if _, err := netip.ParseAddr(host); err != nil && host != "" {
			return "*." + host, fmt.Sprintf("hostname.slice(-%d) === %s", len(host)+1, strconv.Quote("."+host))
		}
		return "", ""
	}
	if prefix, found := strings.CutSuffix(rule, ".*"); found {
		octets := strings.Split(prefix, ".")
		if len(octets) <= 3 {
			address, err := netip.ParseAddr(prefix + strings.Repeat(".0", 4-len(octets)))
			if err == nil && address.Is4() {
				return ipv4Rule(netip.PrefixFrom(address, len(octets)*8))
			}
		}
		return "", ""
	}
	if strings.HasPrefix(rule, "[") || strings.HasSuffix(rule, "]") {
		address, err := netip.ParseAddr(strings.TrimSuffix(strings.TrimPrefix(rule, "["), "]"))
		if err != nil || !address.Is6() || !strings.HasPrefix(rule, "[") || !strings.HasSuffix(rule, "]") {
			return "", ""
		}
		rule = address.String()
	}
	host := subscription.NormalizedSourceHost(rule)
	if host == "" {
		return "", ""
	}
	return host, "hostname === " + strconv.Quote(host)
}

func ipv4Rule(prefix netip.Prefix) (string, string) {
	prefix = prefix.Masked()
	mask := net.IP(net.CIDRMask(prefix.Bits(), 32)).String()
	return prefix.String(), fmt.Sprintf(`/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) && isInNet(hostname, "%s", "%s")`, prefix.Addr(), mask)
}

func validateScript(ctx context.Context, scriptSlots chan struct{}, script string) (complete bool, err error) {
	lifetime, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	timeoutErr := problem.NewLocalizedError("PAC_SCRIPT_TIMEOUT", "script", "PAC 脚本校验超时，请重试", "PAC script validation timed out; please retry.")
	err = jsbox.Run(lifetime, jsbox.Options{
		Slots:            scriptSlots,
		MemoryLimit:      16 << 20,
		MaxStackSize:     1 << 20,
		ExecutionTimeout: 1500 * time.Millisecond,
		SlotTimeoutError: timeoutErr,
		TimeoutError:     timeoutErr,
		InitError:        problem.NewLocalizedError("PAC_SCRIPT_INIT_FAILED", "script", "暂时无法校验 PAC 脚本，请重试", "Unable to initialize PAC script validator; please retry."),
		PanicError:       problem.NewLocalizedError("PAC_SCRIPT_SYNTAX", "script", "PAC 脚本语法无效，请检查 FindProxyForURL", "Invalid PAC script syntax; check FindProxyForURL."),
	}, func(runtime *qjs.Runtime) error {
		_, scriptErr := runtime.Compile("proxy-pac.js", qjs.Code(script), qjs.TypeGlobal())
		parameters := ""
		if scriptErr != nil {
			parameters = `"url", "host", "proxy", `
		}
		hoistedEntry := "return typeof FindProxyForURL === \"function\" ? FindProxyForURL : null;\n"
		body, _ := json.Marshal(hoistedEntry + script)
		entry, evalErr := runtime.Eval("proxy-pac-entry.js", qjs.Code(`new Function(`+parameters+string(body)+`)()`), qjs.TypeGlobal())
		if evalErr != nil {
			return problem.NewLocalizedError("PAC_SCRIPT_SYNTAX", "script", "PAC 脚本语法无效，请检查 FindProxyForURL", "Invalid PAC script syntax; check FindProxyForURL.")
		}
		defer entry.Free()
		if entry.IsFunction() && entry.IsConstructor() && scriptErr == nil {
			complete = true
			return nil
		}
		if entry.IsNull() && scriptErr != nil {
			complete = false
			return nil
		}
		return problem.NewLocalizedError("PAC_SCRIPT_ENTRYPOINT", "script", "完整 PAC 脚本需要声明顶层同步函数 FindProxyForURL(url, host)", "A standalone PAC script must declare a top-level synchronous FindProxyForURL(url, host) function.")
	})
	return complete, err
}
