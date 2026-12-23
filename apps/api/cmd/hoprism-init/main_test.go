package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"hoprism/internal/systemupdate"
)

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestSelectTargetBinary(t *testing.T) {
	key, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	systemupdate.ReleasePublicKey = base64.StdEncoding.EncodeToString(key)
	t.Cleanup(func() { systemupdate.ReleasePublicKey = "" })
	selectTargetBinary := func(dir, image, version string) string {
		target, file := selectTargetBinary(dir, image, version)
		if file != nil {
			_ = file.Close()
		}
		return target
	}
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, ".hoprism-update")
	currentDir := filepath.Join(runtimeDir, "current")
	if err := os.MkdirAll(currentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	imageBin := "/usr/local/bin/hoprism"

	// 1. Fresh container without active.json boots image binary.
	if got := selectTargetBinary(runtimeDir, imageBin, "v0.1.0"); got != imageBin {
		t.Fatalf("fresh boot = %q, want %q", got, imageBin)
	}

	// 2. Valid runtime override with matching SHA-256 boots current/hoprism.
	overridePayload := []byte("#!/bin/sh\necho override\n")
	overrideBin := filepath.Join(currentDir, "hoprism")
	if err := os.WriteFile(overrideBin, overridePayload, 0o755); err != nil {
		t.Fatal(err)
	}
	writeManifest := func(m systemupdate.ActiveManifest) {
		t.Helper()
		text := "# binary " + systemupdate.ArchiveName(m.Version, runtime.GOOS, runtime.GOARCH) + " " + m.SHA256 + "\n"
		m.Proof = &systemupdate.ReleaseProof{Checksums: text, Signature: ed25519.Sign(private, []byte(text))}
		raw, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(runtimeDir, "active.json"), raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	writeManifest(systemupdate.ActiveManifest{
		Version:      "v0.2.0",
		Binary:       overrideBin,
		ImageVersion: "v0.1.0",
		SHA256:       sha256Hex(overridePayload),
	})
	if got := selectTargetBinary(runtimeDir, imageBin, "v0.1.0"); got != overrideBin {
		t.Fatalf("override boot = %q, want %q", got, overrideBin)
	}

	// 2b. Versioned runtime override binary under runtimeDir/current is accepted when SHA-256 matches.
	versionedBin := filepath.Join(currentDir, "hoprism.v0.2.0.0123456789ab")
	if err := os.WriteFile(versionedBin, overridePayload, 0o755); err != nil {
		t.Fatal(err)
	}
	writeManifest(systemupdate.ActiveManifest{
		Version:      "v0.2.0",
		Binary:       versionedBin,
		ImageVersion: "v0.1.0",
		SHA256:       sha256Hex(overridePayload),
	})
	if got := selectTargetBinary(runtimeDir, imageBin, "v0.1.0"); got != versionedBin {
		t.Fatalf("versioned override boot = %q, want %q", got, versionedBin)
	}
	_ = os.Remove(versionedBin)

	// 2c. Malformed versioned filename with traversal dots is rejected.
	dottedBin := filepath.Join(currentDir, "hoprism..bad")
	if err := os.WriteFile(dottedBin, overridePayload, 0o755); err != nil {
		t.Fatal(err)
	}
	writeManifest(systemupdate.ActiveManifest{
		Version:      "v0.2.0",
		Binary:       dottedBin,
		ImageVersion: "v0.1.0",
		SHA256:       sha256Hex(overridePayload),
	})
	if got := selectTargetBinary(runtimeDir, imageBin, "v0.1.0"); got != imageBin {
		t.Fatalf("malformed dotted runtime binary = %q, want fallback %q", got, imageBin)
	}
	_ = os.Remove(dottedBin)

	// 3. Mismatched or missing SHA-256 clears override and falls back to image binary.
	writeManifest(systemupdate.ActiveManifest{
		Version:      "v0.2.0",
		Binary:       overrideBin,
		ImageVersion: "v0.1.0",
		SHA256:       "0000000000000000000000000000000000000000000000000000000000000000",
	})
	if got := selectTargetBinary(runtimeDir, imageBin, "v0.1.0"); got != imageBin {
		t.Fatalf("sha256 mismatch = %q, want fallback %q", got, imageBin)
	}
	if _, err := os.Stat(overrideBin); !os.IsNotExist(err) {
		t.Fatalf("expected tampered override binary to be removed, got %v", err)
	}

	// 4. Symlink override is rejected.
	symlinkPath := filepath.Join(currentDir, "hoprism")
	_ = os.Remove(symlinkPath)
	realTarget := filepath.Join(tmp, "outside")
	_ = os.WriteFile(realTarget, []byte("x"), 0o755)
	if err := os.Symlink(realTarget, symlinkPath); err != nil {
		t.Fatal(err)
	}
	writeManifest(systemupdate.ActiveManifest{
		Version:      "v0.2.0",
		Binary:       overrideBin,
		ImageVersion: "v0.1.0",
		SHA256:       sha256Hex([]byte("x")),
	})
	if got := selectTargetBinary(runtimeDir, imageBin, "v0.1.0"); got != imageBin {
		t.Fatalf("symlink override = %q, want fallback %q", got, imageBin)
	}

	// 5. Path escape outside runtimeDir/current is rejected.
	writeManifest(systemupdate.ActiveManifest{
		Version:      "v0.2.0",
		Binary:       realTarget,
		ImageVersion: "v0.1.0",
		SHA256:       sha256Hex([]byte("x")),
	})
	if got := selectTargetBinary(runtimeDir, imageBin, "v0.1.0"); got != imageBin {
		t.Fatalf("escaped path = %q, want fallback %q", got, imageBin)
	}

	// 6. Image upgrade (including equal version or newer RC) supersedes runtime override and cleans up.
	for _, tc := range []struct {
		name       string
		runtimeVer string
		prevImgVer string
		newImgVer  string
	}{
		{"newer-stable", "v0.2.0", "v0.1.0", "v0.3.0"},
		{"equal-version", "v0.2.0", "v0.1.0", "v0.2.0"},
		{"newer-rc", "v0.3.0-rc.1", "v0.2.0", "v0.3.0-rc.2"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_ = os.Remove(overrideBin)
			payload := []byte("old-runtime")
			if err := os.WriteFile(overrideBin, payload, 0o755); err != nil {
				t.Fatal(err)
			}
			writeManifest(systemupdate.ActiveManifest{
				Version:      tc.runtimeVer,
				Binary:       overrideBin,
				ImageVersion: tc.prevImgVer,
				SHA256:       sha256Hex(payload),
			})
			if got := selectTargetBinary(runtimeDir, imageBin, tc.newImgVer); got != imageBin {
				t.Fatalf("superseded override = %q, want %q", got, imageBin)
			}
			if _, err := os.Stat(overrideBin); !os.IsNotExist(err) {
				t.Fatalf("expected superseded override binary to be removed, got %v", err)
			}
			if _, err := os.Stat(filepath.Join(runtimeDir, "active.json")); !os.IsNotExist(err) {
				t.Fatalf("expected superseded active.json to be removed, got %v", err)
			}
		})
	}
}

func TestWithEnvVar(t *testing.T) {
	env := withEnvVar([]string{"A=1", "HOPRISM_IMAGE_VERSION=old", "B=2"}, "HOPRISM_IMAGE_VERSION", "v0.2.0")
	want := []string{"A=1", "HOPRISM_IMAGE_VERSION=v0.2.0", "B=2"}
	if len(env) != len(want) {
		t.Fatalf("len=%d, want %d: %v", len(env), len(want), env)
	}
	for i := range want {
		if env[i] != want[i] {
			t.Fatalf("env[%d] = %q, want %q", i, env[i], want[i])
		}
	}
}

func TestLaunchEnvIdentifiesOnlyTheBundledExecutable(t *testing.T) {
	digest := sha256Hex([]byte("bundled"))
	bundled := launchEnv(nil, digest, defaultImageBinary)
	if !slices.Contains(bundled, "HOPRISM_INIT_CAPS="+systemupdate.InitCapVersionedCurrent+","+systemupdate.InitCapRunningImage) {
		t.Fatalf("missing image identity: %v", bundled)
	}
	for _, env := range [][]string{
		launchEnv(bundled, digest, "/data/.hoprism-update/current/hoprism"),
		launchEnv(bundled, "", defaultImageBinary),
	} {
		if !slices.Contains(env, "HOPRISM_INIT_CAPS="+systemupdate.InitCapVersionedCurrent) {
			t.Fatalf("inherited image identity: %v", env)
		}
	}
}
