package systemupdate

import (
	"cmp"
	"fmt"
	"strconv"
	"strings"
)

// SemanticVersion represents a parsed Hoprism vMAJOR.MINOR.PATCH[-rc.N] version.
type SemanticVersion struct {
	Major      int
	Minor      int
	Patch      int
	Prerelease string
	RC         int
}

// ParseVersion parses a semantic version tag into canonical v-prefixed form.
func ParseVersion(raw string) (string, SemanticVersion, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", SemanticVersion{}, false
	}
	trimmed = strings.TrimPrefix(trimmed, "v")
	trimmed = strings.TrimPrefix(trimmed, "V")
	if idx := strings.IndexByte(trimmed, '+'); idx >= 0 {
		trimmed = trimmed[:idx]
	}

	core := trimmed
	pre := ""
	if idx := strings.IndexByte(trimmed, '-'); idx >= 0 {
		core = trimmed[:idx]
		pre = trimmed[idx+1:]
		if pre == "" {
			return "", SemanticVersion{}, false
		}
	}

	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return "", SemanticVersion{}, false
	}
	major, ok1 := parseNonNegativeInt(parts[0])
	minor, ok2 := parseNonNegativeInt(parts[1])
	patch, ok3 := parseNonNegativeInt(parts[2])
	if !ok1 || !ok2 || !ok3 {
		return "", SemanticVersion{}, false
	}

	rc := 0
	if pre != "" {
		if strings.HasPrefix(strings.ToLower(pre), "rc.") {
			num, ok := parseNonNegativeInt(pre[3:])
			if !ok || num <= 0 {
				return "", SemanticVersion{}, false
			}
			rc = num
			pre = fmt.Sprintf("rc.%d", num)
		}
	}

	canonical := fmt.Sprintf("v%d.%d.%d", major, minor, patch)
	if pre != "" {
		canonical += "-" + pre
	}
	return canonical, SemanticVersion{
		Major:      major,
		Minor:      minor,
		Patch:      patch,
		Prerelease: pre,
		RC:         rc,
	}, true
}

func parseNonNegativeInt(raw string) (int, bool) {
	if raw == "" {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < 0 {
		return 0, false
	}
	return v, true
}

// Compare compares two parsed semantic versions, returning -1, 0, or 1.
func Compare(a, b SemanticVersion) int {
	if a.Major != b.Major {
		return cmp.Compare(a.Major, b.Major)
	}
	if a.Minor != b.Minor {
		return cmp.Compare(a.Minor, b.Minor)
	}
	if a.Patch != b.Patch {
		return cmp.Compare(a.Patch, b.Patch)
	}
	if a.Prerelease == "" && b.Prerelease == "" {
		return 0
	}
	if a.Prerelease == "" {
		return 1
	}
	if b.Prerelease == "" {
		return -1
	}
	if a.RC > 0 && b.RC > 0 {
		return cmp.Compare(a.RC, b.RC)
	}
	return strings.Compare(a.Prerelease, b.Prerelease)
}

// CurrentChannel returns ChannelRC when running an -rc.N build, otherwise ChannelStable.
func CurrentChannel(currentVersion string) string {
	_, parsed, ok := ParseVersion(currentVersion)
	if ok && parsed.RC > 0 {
		return ChannelRC
	}
	return ChannelStable
}

// IsNewer returns true when target is strictly newer than current on the stable channel.
func IsNewer(current, target string) bool {
	_, curParsed, curOK := ParseVersion(current)
	_, tgtParsed, tgtOK := ParseVersion(target)
	if !curOK || !tgtOK {
		return false
	}
	if tgtParsed.Prerelease != "" {
		return false
	}
	return Compare(tgtParsed, curParsed) > 0
}

// IsNewerRC returns true when target is a newer release (RC or stable graduation) than current.
func IsNewerRC(current, target string) bool {
	_, curParsed, curOK := ParseVersion(current)
	_, tgtParsed, tgtOK := ParseVersion(target)
	if !curOK || !tgtOK {
		return false
	}
	if tgtParsed.Prerelease != "" && tgtParsed.RC <= 0 {
		return false
	}
	return Compare(tgtParsed, curParsed) > 0
}

// ShouldClearRuntimeOverride reports whether a container image version equals or supersedes
// the persisted runtime override version (supporting both stable and -rc.N releases).
func ShouldClearRuntimeOverride(runtimeVersion, imageVersion string) bool {
	_, rtParsed, rtOK := ParseVersion(runtimeVersion)
	_, imgParsed, imgOK := ParseVersion(imageVersion)
	if !rtOK || !imgOK {
		return false
	}
	return Compare(imgParsed, rtParsed) >= 0
}

// ArchiveName returns the canonical release tarball name for version, OS, and arch.
func ArchiveName(version, goos, goarch string) string {
	clean := strings.TrimPrefix(strings.TrimSpace(version), "v")
	return fmt.Sprintf("hoprism_%s_%s_%s.tar.gz", clean, goos, goarch)
}

// SafeBackupVersion sanitizes a version string for safe use as a backup file suffix.
func SafeBackupVersion(version string) string {
	clean := strings.TrimSpace(version)
	if clean == "" {
		return "unknown"
	}
	var b strings.Builder
	b.Grow(len(clean))
	for i := 0; i < len(clean); i++ {
		ch := clean[i]
		if (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == '_' {
			b.WriteByte(ch)
		} else {
			b.WriteByte('_')
		}
	}
	out := strings.Trim(b.String(), ".")
	if out == "" {
		return "unknown"
	}
	return out
}
