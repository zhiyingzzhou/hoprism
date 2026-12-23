package sysinfo

import (
	"errors"
	"runtime"
	"testing"
)

func TestParseDarwinSystemVersionPlist(t *testing.T) {
	sample := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>ProductBuildVersion</key>
	<string>26A100</string>
	<key>ProductName</key>
	<string>macOS</string>
	<key>ProductVersion</key>
	<string>27.2</string>
</dict>
</plist>`
	if got := parseDarwinSystemVersionPlist(sample); got != "Darwin macOS 27.2" {
		t.Fatalf("got %q, want %q", got, "Darwin macOS 27.2")
	}

	onlyVersion := `<plist><dict><key>ProductVersion</key><string>15.3.1</string></dict></plist>`
	if got := parseDarwinSystemVersionPlist(onlyVersion); got != "Darwin macOS 15.3.1" {
		t.Fatalf("got %q, want %q", got, "Darwin macOS 15.3.1")
	}

	if got := parseDarwinSystemVersionPlist("not xml"); got != "Darwin" {
		t.Fatalf("got %q, want %q", got, "Darwin")
	}
}

func TestParseLinuxOSRelease(t *testing.T) {
	alpine := `NAME="Alpine Linux"
ID=alpine
VERSION_ID=3.23.0
PRETTY_NAME="Alpine Linux v3.23"`
	if got := parseLinuxOSRelease(alpine); got != "Alpine Linux v3.23" {
		t.Fatalf("got %q, want %q", got, "Alpine Linux v3.23")
	}

	ubuntu := `NAME="Ubuntu"
VERSION_ID="24.04"`
	if got := parseLinuxOSRelease(ubuntu); got != "Linux Ubuntu 24.04" {
		t.Fatalf("got %q, want %q", got, "Linux Ubuntu 24.04")
	}

	alreadyPrefixed := `PRETTY_NAME="Linux Mint 22"`
	if got := parseLinuxOSRelease(alreadyPrefixed); got != "Linux Mint 22" {
		t.Fatalf("got %q, want %q", got, "Linux Mint 22")
	}

	if got := parseLinuxOSRelease(""); got != "Linux" {
		t.Fatalf("got %q, want %q", got, "Linux")
	}
}

func TestDetectRuntimeMode(t *testing.T) {
	noFile := func(string) bool { return false }
	noRead := func(string) ([]byte, error) { return nil, errors.New("missing") }
	noEnv := func(string) string { return "" }

	if got := detectRuntimeMode(noFile, noRead, noEnv); got != ModeNative {
		t.Fatalf("expected native, got %q", got)
	}
	if got := detectRuntimeMode(func(p string) bool { return p == "/.dockerenv" }, noRead, noEnv); got != ModeContainer {
		t.Fatalf("expected container for /.dockerenv, got %q", got)
	}
	if got := detectRuntimeMode(func(p string) bool { return p == "/run/.containerenv" }, noRead, noEnv); got != ModeContainer {
		t.Fatalf("expected container for /run/.containerenv, got %q", got)
	}
	if got := detectRuntimeMode(noFile, noRead, func(k string) string {
		if k == "KUBERNETES_SERVICE_HOST" {
			return "10.96.0.1"
		}
		return ""
	}); got != ModeContainer {
		t.Fatalf("expected container for kubernetes env, got %q", got)
	}
	if got := detectRuntimeMode(noFile, noRead, func(k string) string {
		if k == "container" {
			return "podman"
		}
		return ""
	}); got != ModeContainer {
		t.Fatalf("expected container for container=podman, got %q", got)
	}
	if got := detectRuntimeMode(noFile, func(p string) ([]byte, error) {
		if p == "/proc/1/cgroup" {
			return []byte("0::/system.slice/containerd.service\n"), nil
		}
		return nil, errors.New("missing")
	}, noEnv); got != ModeContainer {
		t.Fatalf("expected container for cgroup, got %q", got)
	}
}

func TestResolveVersion(t *testing.T) {
	cases := []struct {
		configured string
		build      string
		want       string
	}{
		{defaultVersion, "", defaultVersion},
		{defaultVersion, "(devel)", defaultVersion},
		{defaultVersion, "v1.4.2", "v1.4.2"},
		{"1.2.3", "(devel)", "v1.2.3"},
		{"v2.0.0", "v1.4.2", "v2.0.0"},
		{"dev", "v1.5.0", "v1.5.0"},
		{"dev", "(devel)", defaultVersion},
	}
	for _, tc := range cases {
		if got := resolveVersion(tc.configured, tc.build); got != tc.want {
			t.Errorf("resolveVersion(%q, %q) = %q, want %q", tc.configured, tc.build, got, tc.want)
		}
	}
}

func TestResolveCommitAndBuildType(t *testing.T) {
	if got := resolveCommit(""); got != "dev" {
		t.Fatalf("resolveCommit(\"\") = %q, want %q", got, "dev")
	}
	if got := resolveCommit(" abc1234 "); got != "abc1234" {
		t.Fatalf("resolveCommit(\" abc1234 \") = %q, want %q", got, "abc1234")
	}
	if got := resolveBuildType(""); got != "dev" {
		t.Fatalf("resolveBuildType(\"\") = %q, want %q", got, "dev")
	}
	if got := resolveBuildType("release"); got != "release" {
		t.Fatalf("resolveBuildType(\"release\") = %q, want %q", got, "release")
	}
	if got := resolveBuildType("RELEASE"); got != "release" {
		t.Fatalf("resolveBuildType(\"RELEASE\") = %q, want %q", got, "release")
	}
	if got := resolveBuildType("staging"); got != "dev" {
		t.Fatalf("resolveBuildType(\"staging\") = %q, want %q", got, "dev")
	}
}

func TestCollect(t *testing.T) {
	snap := Collect()
	if snap.OSInfo == "" {
		t.Fatal("expected non-empty OSInfo")
	}
	if snap.Platform != runtime.GOOS {
		t.Fatalf("got platform %q, want %q", snap.Platform, runtime.GOOS)
	}
	if snap.Arch != runtime.GOARCH {
		t.Fatalf("got arch %q, want %q", snap.Arch, runtime.GOARCH)
	}
	if snap.RuntimeMode != ModeNative && snap.RuntimeMode != ModeContainer {
		t.Fatalf("unexpected runtime mode %q", snap.RuntimeMode)
	}
	if snap.Version == "" {
		t.Fatal("expected non-empty Version")
	}
	if snap.Commit == "" {
		t.Fatal("expected non-empty Commit")
	}
	if snap.BuildType != "dev" && snap.BuildType != "release" {
		t.Fatalf("unexpected build type %q", snap.BuildType)
	}
}
