package security

import (
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
)

// PanelOrigin parses and validates an optional explicit public origin for the panel.
func PanelOrigin(raw string) (*url.URL, error) {
	if raw == "" {
		return nil, nil
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" || parsed.User != nil || parsed.Path != "" && parsed.Path != "/" || parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" || strings.ContainsAny(parsed.Host, "*%") {
		return nil, errors.New("invalid panel origin: expected an exact http(s) origin without a path")
	}
	return parsed, nil
}

// PanelOrigins parses comma-separated optional explicit public origins for the panel.
func PanelOrigins(raw string) ([]*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	parts := strings.Split(trimmed, ",")
	out := make([]*url.URL, 0, len(parts))
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			return nil, errors.New("invalid panel origin: empty entry in comma-separated list")
		}
		parsed, err := PanelOrigin(item)
		if err != nil {
			return nil, err
		}
		dup := false
		for _, existing := range out {
			if equalAuthority(existing, parsed) {
				dup = true
				break
			}
		}
		if !dup {
			out = append(out, parsed)
		}
	}
	return out, nil
}

// AcceptsPanelRequest checks Host/Origin/Sec-Fetch-Site boundaries against localhost, IP literals, or publicOrigin.
func AcceptsPanelRequest(request *http.Request, publicOrigin *url.URL) bool {
	var origins []*url.URL
	if publicOrigin != nil {
		origins = []*url.URL{publicOrigin}
	}
	return AcceptsPanelRequestWithOptions(request, origins, false)
}

var cgnatPrefix = netip.MustParsePrefix("100.64.0.0/10")

func isLocalOriginHost(host string, allowPublicIP bool) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || cgnatPrefix.Contains(addr) {
		return true
	}
	return allowPublicIP
}

// AcceptsPanelRequestWithOptions validates Host/Origin/Sec-Fetch-Site against localhost, private/CGNAT
// IPs, any configured publicOrigins, and optional trusted proxy HTTPS termination. When publicOrigins
// is explicitly configured, public IP literals must match an entry in publicOrigins.
func AcceptsPanelRequestWithOptions(request *http.Request, publicOrigins []*url.URL, trustedHTTPS bool) bool {
	site := request.Header.Get("Sec-Fetch-Site")
	write := request.Method != http.MethodGet && request.Method != http.MethodHead && request.Method != http.MethodOptions
	if site == "cross-site" || (write && site != "" && site != "same-origin") {
		return false
	}
	host := (&url.URL{Host: request.Host}).Hostname()
	local := isLocalOriginHost(host, len(publicOrigins) == 0)
	scheme := "http"
	if request.TLS != nil || trustedHTTPS {
		scheme = "https"
	}
	var matched *url.URL
	for _, candidate := range publicOrigins {
		if candidate != nil && equalAuthority(candidate, &url.URL{Scheme: candidate.Scheme, Host: request.Host}) {
			matched = candidate
			break
		}
	}
	if matched != nil {
		scheme = matched.Scheme
	} else if !local {
		return false
	}
	origins := request.Header.Values("Origin")
	if len(origins) > 1 {
		return false
	}
	if origin := request.Header.Get("Origin"); origin != "" {
		parsed, err := PanelOrigin(origin)
		return err == nil && parsed != nil && equalAuthority(parsed, &url.URL{Scheme: scheme, Host: request.Host})
	}
	// A browser cannot add the marker to a cross-origin form or simple request.
	return !write || site == "same-origin" || request.Header.Get("X-Hoprism-Request") == "1"
}

func equalAuthority(a, b *url.URL) bool {
	port := func(u *url.URL) string {
		if p := u.Port(); p != "" {
			return p
		}
		if u.Scheme == "https" {
			return "443"
		}
		return "80"
	}
	return a.Scheme == b.Scheme && strings.EqualFold(a.Hostname(), b.Hostname()) && port(a) == port(b)
}
