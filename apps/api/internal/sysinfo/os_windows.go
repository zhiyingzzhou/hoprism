//go:build windows

package sysinfo

import (
	"fmt"

	"golang.org/x/sys/windows"
)

// verNTWorkstation matches Win32 VER_NT_WORKSTATION from winnt.h.
const verNTWorkstation byte = 1

func detectOSInfo() string {
	v := windows.RtlGetVersion()
	if v == nil || v.MajorVersion == 0 {
		return "Windows"
	}
	if v.MajorVersion == 10 {
		if v.ProductType != verNTWorkstation {
			switch {
			case v.BuildNumber >= 26100:
				return fmt.Sprintf("Windows Server 2025 (Build %d)", v.BuildNumber)
			case v.BuildNumber >= 20348:
				return fmt.Sprintf("Windows Server 2022 (Build %d)", v.BuildNumber)
			case v.BuildNumber >= 17763:
				return fmt.Sprintf("Windows Server 2019 (Build %d)", v.BuildNumber)
			case v.BuildNumber >= 14393:
				return fmt.Sprintf("Windows Server 2016 (Build %d)", v.BuildNumber)
			default:
				return fmt.Sprintf("Windows Server (Build %d)", v.BuildNumber)
			}
		}
		if v.BuildNumber >= 22000 {
			return fmt.Sprintf("Windows 11 (Build %d)", v.BuildNumber)
		}
		return fmt.Sprintf("Windows 10 (Build %d)", v.BuildNumber)
	}
	return fmt.Sprintf("Windows %d.%d (Build %d)", v.MajorVersion, v.MinorVersion, v.BuildNumber)
}
