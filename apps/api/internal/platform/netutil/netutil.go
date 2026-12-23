// Package netutil provides URL validation helpers.
package netutil

import (
	"net/url"
	"strings"
)

// ValidHTTPURL reports whether raw is an HTTP or HTTPS URL with a host and no credentials or fragment.
func ValidHTTPURL(raw string) bool {
	parsed, err := url.Parse(raw)
	return err == nil &&
		(parsed.Scheme == "http" || parsed.Scheme == "https") &&
		parsed.Hostname() != "" &&
		parsed.User == nil &&
		parsed.Fragment == ""
}

// IsInternalHostnameSuffix reports whether a lowercase hostname is reserved for local/internal resolution.
func IsInternalHostnameSuffix(host string) bool {
	if host == "localhost" {
		return true
	}
	for _, suffix := range []string{
		".localhost",
		".local",
		".internal",
		".home.arpa",
		".arpa",
		".lan",
		".corp",
		".localdomain",
		".home",
		".invalid",
		".test",
		".example",
		".onion",
	} {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}
