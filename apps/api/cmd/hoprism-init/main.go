// Command hoprism-init is the minimal static PID 1 launcher for containerized Hoprism.
// It validates any staged self-update binary under /data/.hoprism-update, self-heals when a
// newer container image is deployed, and hands PID 1 directly to Hoprism via execve.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"hoprism/internal/systemupdate"
)

const defaultImageBinary = "/usr/local/bin/hoprism"

// ImageVersion is injected at container build time via -ldflags -X main.ImageVersion.
var ImageVersion = "v0.1.0"

func main() {
	log.SetFlags(0)
	args := os.Args[1:]
	runtimeDir := resolveRuntimeDir(os.Getenv)
	imageSHA, _ := imageBinarySHA256()
	target, binary := selectTargetBinary(runtimeDir, defaultImageBinary, ImageVersion)
	executable := target
	if binary != nil {
		executable = descriptorPath(binary)
	}
	env := launchEnv(os.Environ(), imageSHA, target)
	argv := append([]string{target}, args...)

	err := execProcess(executable, argv, env)
	if binary != nil {
		_ = binary.Close()
	}
	if err != nil {
		if target != defaultImageBinary {
			log.Printf("hoprism-init: fallback to %s after exec error on %s: %v", defaultImageBinary, target, err)
			fallbackArgv := append([]string{defaultImageBinary}, args...)
			if fallbackErr := execProcess(defaultImageBinary, fallbackArgv, launchEnv(env, imageSHA, defaultImageBinary)); fallbackErr != nil {
				log.Fatalf("hoprism-init fallback exec %s: %v", defaultImageBinary, fallbackErr)
			}
			return
		}
		log.Fatalf("hoprism-init exec %s: %v", target, err)
	}
}

func launchEnv(env []string, imageSHA, target string) []string {
	caps := systemupdate.InitCapVersionedCurrent
	if target == defaultImageBinary && imageSHA != "" {
		caps += "," + systemupdate.InitCapRunningImage
	}
	env = withEnvVar(env, "HOPRISM_IMAGE_VERSION", ImageVersion)
	env = withEnvVar(env, "HOPRISM_IMAGE_SHA256", imageSHA)
	return withEnvVar(env, "HOPRISM_INIT_CAPS", caps)
}

func resolveRuntimeDir(getenv func(string) string) string {
	if raw := strings.TrimSpace(getenv("HOPRISM_SELF_UPDATE_RUNTIME_DIR")); raw != "" {
		if abs, err := filepath.Abs(raw); err == nil {
			return abs
		}
		return raw
	}
	dataDir := strings.TrimSpace(getenv("HOPRISM_DATA"))
	if dataDir == "" {
		dataDir = "/data"
	}
	dir := filepath.Join(dataDir, ".hoprism-update")
	if abs, err := filepath.Abs(dir); err == nil {
		return abs
	}
	return dir
}

func selectTargetBinary(runtimeDir, imageBinary, imageVersion string) (string, *os.File) {
	root, err := os.OpenRoot(runtimeDir)
	if err != nil {
		return imageBinary, nil
	}
	defer func() { _ = root.Close() }()
	manifestFile, err := openRegular(root, "active.json")
	if err != nil {
		return imageBinary, nil
	}
	defer func() { _ = manifestFile.Close() }()
	const maxManifestBytes = 4 << 20
	raw, err := io.ReadAll(io.LimitReader(manifestFile, maxManifestBytes+1))
	if err != nil || len(raw) > maxManifestBytes {
		return imageBinary, nil
	}

	var manifest systemupdate.ActiveManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		log.Printf("hoprism-init: ignoring invalid manifest: %v", err)
		return imageBinary, nil
	}

	expectedCurrentDir := filepath.Clean(filepath.Join(runtimeDir, "current"))
	candidate := filepath.Clean(strings.TrimSpace(manifest.Binary))
	if candidate == "" || !filepath.IsAbs(candidate) || filepath.Dir(candidate) != expectedCurrentDir || !isAllowedRuntimeBinaryName(filepath.Base(candidate)) {
		log.Printf("hoprism-init: rejecting untrusted runtime binary path %q", manifest.Binary)
		return imageBinary, nil
	}

	// Anchor reads and cleanup to the same directory, including across renames.
	info, err := root.Lstat("current")
	if err != nil || !info.IsDir() {
		return imageBinary, nil
	}
	current, err := root.OpenRoot("current")
	if err != nil {
		return imageBinary, nil
	}
	defer func() { _ = current.Close() }()
	if opened, err := current.Stat("."); err != nil || !os.SameFile(info, opened) {
		return imageBinary, nil
	}
	name := filepath.Base(candidate)
	clearOverride := func() {
		_ = root.Remove("active.json")
		_ = current.Remove(name)
	}

	// Self-heal when the user pulls/rebuilds a newer or matching container image over a persisted runtime override.
	if manifest.ImageVersion != "" && manifest.ImageVersion != imageVersion && systemupdate.ShouldClearRuntimeOverride(manifest.Version, imageVersion) {
		log.Printf("hoprism-init: container image %s supersedes runtime %s; clearing override", imageVersion, manifest.Version)
		clearOverride()
		return imageBinary, nil
	}

	binary, err := openRuntimeBinary(current, name)
	if err != nil {
		log.Printf("hoprism-init: runtime binary %s is missing or not executable; using image binary", candidate)
		return imageBinary, nil
	}

	expectedSHA := strings.TrimSpace(manifest.SHA256)
	actualSHA, sumErr := digestFile(binary)
	if sumErr != nil || actualSHA != expectedSHA || !manifest.Proof.Permits(manifest.Version, runtime.GOOS, runtime.GOARCH, actualSHA) {
		_ = binary.Close()
		log.Printf("hoprism-init: runtime binary %s failed release verification; clearing override", candidate)
		clearOverride()
		return imageBinary, nil
	}
	return candidate, binary
}

func isAllowedRuntimeBinaryName(base string) bool {
	if base == "hoprism" {
		return true
	}
	return strings.HasPrefix(base, "hoprism.") && len(base) > len("hoprism.") && !strings.Contains(base, "..")
}

func imageBinarySHA256() (string, error) {
	f, err := os.Open(defaultImageBinary)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	return digestFile(f)
}
func digestFile(f *os.File) (string, error) {
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func withEnvVar(env []string, key, value string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env)+1)
	replaced := false
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			if !replaced {
				out = append(out, prefix+value)
				replaced = true
			}
			continue
		}
		out = append(out, entry)
	}
	if !replaced {
		out = append(out, prefix+value)
	}
	return out
}
