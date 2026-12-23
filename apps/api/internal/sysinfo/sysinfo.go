// Package sysinfo collects host OS, container runtime mode, and panel build version metadata.
package sysinfo

import (
	"os"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
)

const (
	defaultVersion   = "v0.1.0"
	defaultCommit    = "dev"
	defaultBuildType = "dev"

	// ModeContainer indicates Hoprism is running inside a container runtime.
	ModeContainer = "container"
	// ModeNative indicates Hoprism is running directly on a host OS.
	ModeNative = "native"
)

var (
	// Version holds the Hoprism panel build version; override at link time via -ldflags -X.
	Version = defaultVersion
	// Commit holds the git commit SHA injected at link time via -ldflags -X.
	Commit = defaultCommit
	// BuildTime holds the UTC RFC3339 build timestamp injected at link time via -ldflags -X.
	BuildTime = ""
	// BuildType holds the build channel/type ("dev" or "release") injected at link time via -ldflags -X.
	BuildType = defaultBuildType
)

// Snapshot describes the immutable host environment and panel build metadata.
type Snapshot struct {
	OSInfo      string
	Platform    string
	Arch        string
	RuntimeMode string
	Version     string
	Commit      string
	BuildTime   string
	BuildType   string
}

var (
	cachedOnce sync.Once
	cachedSnap Snapshot
)

// Collect returns a cached Snapshot of the host OS, architecture, runtime mode, and panel version.
func Collect() Snapshot {
	cachedOnce.Do(func() {
		buildVersion := ""
		if info, ok := debug.ReadBuildInfo(); ok {
			buildVersion = info.Main.Version
		}
		cachedSnap = Snapshot{
			OSInfo:      detectOSInfo(),
			Platform:    runtime.GOOS,
			Arch:        runtime.GOARCH,
			RuntimeMode: detectRuntimeMode(fileExists, os.ReadFile, os.Getenv),
			Version:     resolveVersion(Version, buildVersion),
			Commit:      resolveCommit(Commit),
			BuildTime:   strings.TrimSpace(BuildTime),
			BuildType:   resolveBuildType(BuildType),
		}
	})
	return cachedSnap
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func resolveVersion(configured, buildVersion string) string {
	v := strings.TrimSpace(configured)
	bv := strings.TrimSpace(buildVersion)
	if v == "" || v == "dev" {
		if bv != "" && bv != "(devel)" {
			v = bv
		} else {
			v = defaultVersion
		}
	} else if v == defaultVersion && bv != "" && bv != "(devel)" {
		v = bv
	}
	return normalizeVersion(v)
}

func normalizeVersion(v string) string {
	v = strings.TrimSpace(v)
	if v == "" {
		return defaultVersion
	}
	if v[0] >= '0' && v[0] <= '9' {
		return "v" + v
	}
	return v
}

func resolveCommit(configured string) string {
	c := strings.TrimSpace(configured)
	if c == "" {
		return defaultCommit
	}
	return c
}

func resolveBuildType(configured string) string {
	if strings.EqualFold(strings.TrimSpace(configured), "release") {
		return "release"
	}
	return defaultBuildType
}

func detectRuntimeMode(
	exists func(string) bool,
	readFile func(string) ([]byte, error),
	getenv func(string) string,
) string {
	if exists("/.dockerenv") || exists("/run/.containerenv") {
		return ModeContainer
	}
	if strings.TrimSpace(getenv("KUBERNETES_SERVICE_HOST")) != "" {
		return ModeContainer
	}
	containerEnv := strings.ToLower(strings.TrimSpace(getenv("container")))
	for _, marker := range []string{"docker", "podman", "oci", "lxc", "containerd", "kubepods"} {
		if containerEnv == marker {
			return ModeContainer
		}
	}
	if raw, err := readFile("/proc/1/cgroup"); err == nil {
		lower := strings.ToLower(string(raw))
		for _, marker := range []string{"docker", "containerd", "kubepods", "podman", "lxc"} {
			if strings.Contains(lower, marker) {
				return ModeContainer
			}
		}
	}
	return ModeNative
}
