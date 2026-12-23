// Package strutil provides UTF-8-safe string truncation helpers.
package strutil

import "strings"

// TruncateRunes trims whitespace and truncates s to at most maxRunes Unicode code points.
func TruncateRunes(s string, maxRunes int) string {
	trimmed := strings.TrimSpace(s)
	if maxRunes <= 0 || trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= maxRunes {
		return trimmed
	}
	return string(runes[:maxRunes])
}
