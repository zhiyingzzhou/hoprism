//go:build darwin

package sysinfo

import "os"

func detectOSInfo() string {
	raw, err := os.ReadFile("/System/Library/CoreServices/SystemVersion.plist")
	if err != nil {
		return "Darwin"
	}
	return parseDarwinSystemVersionPlist(string(raw))
}
