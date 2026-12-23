package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"hoprism/internal/systemupdate"
)

func TestVerifiedExecutableSurvivesReplacement(t *testing.T) {
	key, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	previous := systemupdate.ReleasePublicKey
	systemupdate.ReleasePublicKey = base64.StdEncoding.EncodeToString(key)
	t.Cleanup(func() { systemupdate.ReleasePublicKey = previous })

	payload, err := os.ReadFile("/proc/self/exe")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "current", "hoprism")
	if err := os.Mkdir(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, payload, 0o700); err != nil {
		t.Fatal(err)
	}
	version := "v0.2.0"
	digest := sha256Hex(payload)
	text := "# binary " + systemupdate.ArchiveName(version, runtime.GOOS, runtime.GOARCH) + " " + digest + "\n"
	manifest, err := json.Marshal(systemupdate.ActiveManifest{
		Version: version, Binary: path, SHA256: digest,
		Proof: &systemupdate.ReleaseProof{Checksums: text, Signature: ed25519.Sign(private, []byte(text))},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "active.json"), manifest, 0o600); err != nil {
		t.Fatal(err)
	}
	_, binary := selectTargetBinary(dir, defaultImageBinary, "v0.1.0")
	if binary == nil {
		t.Fatal("signed update rejected")
	}
	defer func() { _ = binary.Close() }()
	if err := os.WriteFile(path, []byte("replaced"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := binary.WriteAt([]byte("x"), 0); err == nil {
		t.Fatal("verified copy remained writable")
	}
	// Run just one ordinary test in the sealed copy to prove the kernel can execute it.
	// #nosec G204 -- execute this test binary through its sealed descriptor.
	cmd := exec.CommandContext(t.Context(), descriptorPath(binary), "-test.run=^TestWithEnvVar$")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("exec verified copy: %v: %s", err, out)
	}
}
