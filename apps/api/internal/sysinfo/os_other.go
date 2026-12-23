//go:build !darwin && !linux && !windows

package sysinfo

import (
	"runtime"
	"strings"
)

func detectOSInfo() string {
	if runtime.GOOS == "" {
		return "Unknown"
	}
	return strings.ToUpper(runtime.GOOS[:1]) + runtime.GOOS[1:]
}
