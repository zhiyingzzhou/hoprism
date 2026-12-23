//go:build linux

package sysinfo

import "os"

func detectOSInfo() string {
	for _, path := range []string{"/etc/os-release", "/usr/lib/os-release"} {
		if raw, err := os.ReadFile(path); err == nil { // #nosec G304 -- both paths are fixed OS release files.
			if info := parseLinuxOSRelease(string(raw)); info != "Linux" {
				return info
			}
		}
	}
	return "Linux"
}
