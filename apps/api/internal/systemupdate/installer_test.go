package systemupdate

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"hoprism/internal/platform/fsutil"
	"hoprism/internal/sysinfo"
)

func buildTestTarGz(t *testing.T, entries map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tr := tar.NewWriter(gz)
	for name, content := range entries {
		hdr := &tar.Header{
			Name:     name,
			Mode:     0o755,
			Size:     int64(len(content)),
			Typeflag: tar.TypeReg,
		}
		if err := tr.WriteHeader(hdr); err != nil {
			t.Fatalf("WriteHeader(%s): %v", name, err)
		}
		if _, err := tr.Write(content); err != nil {
			t.Fatalf("Write(%s): %v", name, err)
		}
	}
	if err := tr.Close(); err != nil {
		t.Fatalf("tar Close: %v", err)
	}
	if err := gz.Close(); err != nil {
		t.Fatalf("gzip Close: %v", err)
	}
	return buf.Bytes()
}

func TestChecksumForArchive(t *testing.T) {
	sum := sha256.Sum256([]byte("archive"))
	hexSum := hex.EncodeToString(sum[:])
	text := []byte(hexSum + "  dist/hoprism_0.2.0_linux_amd64.tar.gz\n")
	got, err := ChecksumForArchive("hoprism_0.2.0_linux_amd64.tar.gz", text)
	if err != nil || got != hexSum {
		t.Fatalf("ChecksumForArchive = (%q, %v), want %q", got, err, hexSum)
	}
	if _, err := ChecksumForArchive("missing.tar.gz", text); err == nil {
		t.Fatal("expected error for missing archive")
	}
	if _, err := ChecksumForArchive("hoprism_0.2.0_linux_amd64.tar.gz", []byte("badsum  hoprism_0.2.0_linux_amd64.tar.gz\n")); err == nil {
		t.Fatal("expected error for invalid checksum")
	}
}

func TestExtractHoprismBinarySecurityAndExtraction(t *testing.T) {
	tmp := t.TempDir()
	goodTar := filepath.Join(tmp, "good.tar.gz")
	if err := os.WriteFile(goodTar, buildTestTarGz(t, map[string][]byte{
		"README.md":            []byte("ignored"),
		"bin/hoprism":          []byte("new-binary-content"),
		"other/something-else": []byte("ignored"),
	}), 0o600); err != nil {
		t.Fatal(err)
	}
	outPath := filepath.Join(tmp, "hoprism.out")
	if err := ExtractHoprismBinary(goodTar, outPath, 1024*1024); err != nil {
		t.Fatalf("ExtractHoprismBinary failed: %v", err)
	}
	got, err := os.ReadFile(outPath)
	if err != nil || string(got) != "new-binary-content" {
		t.Fatalf("extracted content = (%q, %v)", string(got), err)
	}

	traversalTar := filepath.Join(tmp, "evil.tar.gz")
	if err := os.WriteFile(traversalTar, buildTestTarGz(t, map[string][]byte{
		"../hoprism": []byte("evil"),
	}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ExtractHoprismBinary(traversalTar, filepath.Join(tmp, "evil.out"), 1024); err == nil {
		t.Fatal("expected path traversal tar entry to be rejected")
	}

	multiTar := filepath.Join(tmp, "multi.tar.gz")
	if err := os.WriteFile(multiTar, buildTestTarGz(t, map[string][]byte{
		"a/hoprism": []byte("one"),
		"b/hoprism": []byte("two"),
	}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ExtractHoprismBinary(multiTar, filepath.Join(tmp, "multi.out"), 1024); err == nil {
		t.Fatal("expected archive with multiple hoprism binaries to be rejected")
	}
}

func TestInstallAndRollbackContainerAndNative(t *testing.T) {
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	binPath := filepath.Join(runtimeDir, currentDirName, currentBinaryFileName)

	capContainer := capability{
		deployment: DeploymentContainer,
		updateMode: UpdateModeInApp,
		supported:  true,
		binaryPath: binPath,
		runtimeDir: runtimeDir,
		backupDir:  backupDir,
	}

	v2Stage := filepath.Join(tmp, "hoprism.v2")
	if err := os.WriteFile(v2Stage, []byte("binary-v0.2.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	digest, err := fileSHA256(v2Stage)
	if err != nil {
		t.Fatal(err)
	}
	text := "# binary " + ArchiveName("v0.2.0", runtime.GOOS, runtime.GOARCH) + " " + digest + "\n"
	if err := installBinaryAtomic(capContainer, v2Stage, installTarget{
		proof:           &ReleaseProof{Checksums: text, Signature: signTestRelease(t, []byte(text))},
		targetVersion:   "v0.2.0",
		currentVersion:  "v0.1.0",
		imageVersion:    "v0.1.0",
		dbSchemaVersion: 2,
		now:             now,
	}); err != nil {
		t.Fatalf("install v0.2.0: %v", err)
	}

	// Simulate upgraded from v0.2.0 -> v0.3.0 so v0.2.0 is backed up AND v0.1.0 is the image version.
	v3Stage := filepath.Join(tmp, "hoprism.v3")
	if err := os.WriteFile(v3Stage, []byte("binary-v0.3.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := installBinaryAtomic(capContainer, v3Stage, installTarget{
		targetVersion:   "v0.3.0",
		currentVersion:  "v0.2.0",
		imageVersion:    "v0.1.0",
		dbSchemaVersion: 2,
		now:             now.Add(time.Minute),
	}); err != nil {
		t.Fatalf("install v0.3.0: %v", err)
	}

	signBackupFixtures(t, backupDir, "v0.2.0")
	candidates := listRollbackCandidates(capContainer, "v0.3.0", "v0.1.0", "", "", 2)
	if len(candidates) != 2 {
		t.Fatalf("len(candidates) = %d, want 2 (%+v)", len(candidates), candidates)
	}
	if candidates[0].Version != "v0.1.0" || candidates[0].Source != RollbackSourceImage {
		t.Fatalf("first candidate = %+v, want image v0.1.0", candidates[0])
	}
	if candidates[1].Version != "v0.2.0" || candidates[1].Source != RollbackSourceBackup {
		t.Fatalf("second candidate = %+v, want backup v0.2.0", candidates[1])
	}

	// Roll back to backup v0.2.0
	if err := rollbackToVersion(capContainer, candidates[1], installTarget{
		currentVersion:  "v0.3.0",
		imageVersion:    "v0.1.0",
		dbSchemaVersion: 2,
		now:             now.Add(2 * time.Minute),
	}); err != nil {
		t.Fatalf("rollback to v0.2.0: %v", err)
	}
	gotBin, err := os.ReadFile(binPath)
	if err != nil || string(gotBin) != "binary-v0.2.0" {
		t.Fatalf("rolled-back binary = (%q, %v)", string(gotBin), err)
	}

	// Roll back to built-in image v0.1.0 (removes runtime override & manifest)
	if err := rollbackToVersion(capContainer, candidates[0], installTarget{
		currentVersion:  "v0.2.0",
		imageVersion:    "v0.1.0",
		dbSchemaVersion: 2,
		now:             now.Add(3 * time.Minute),
	}); err != nil {
		t.Fatalf("rollback to image v0.1.0: %v", err)
	}
	if _, err := os.Stat(binPath); !os.IsNotExist(err) {
		t.Fatalf("expected runtime binary to be removed on image rollback, got err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(runtimeDir, activeManifestName)); !os.IsNotExist(err) {
		t.Fatalf("expected active.json to be removed on image rollback, got err=%v", err)
	}
}

func TestBackupMetadataRequiresIdenticalExecutable(t *testing.T) {
	root := t.TempDir()
	backupDir := filepath.Join(root, "backups")
	if err := os.Mkdir(backupDir, 0o700); err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(backupDir, "hoprism.v0.1.0")
	source := filepath.Join(root, "hoprism")
	if err := os.WriteFile(backup, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, content := range []string{"rebuilt", "original"} {
		if err := os.WriteFile(source, []byte(content), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := backupBinaryFile(source, backupDir, "v0.1.0", 2, time.Now()); err != nil {
			t.Fatal(err)
		}
		meta, ok := readBackupMeta(backup + ".json")
		if ok != (content == "original") || (ok && meta.DBSchemaVersion != 2) {
			t.Fatalf("unexpected metadata for %s: %+v", content, meta)
		}
		if candidates := listRollbackCandidates(capability{backupDir: backupDir}, "v0.2.0", "", "", "", 2); len(candidates) != 0 {
			t.Fatal("unsigned backup offered for rollback")
		}

	}
}

func TestContainerInstallationCommitBoundary(t *testing.T) {
	for _, scenario := range []struct {
		name                       string
		versioned, first, sameFile bool
		failBeforeManifest         bool
	}{
		{name: "legacy first", first: true},
		{name: "legacy replacement"},
		{name: "versioned first", versioned: true, first: true},
		{name: "versioned replacement", versioned: true},
		{name: "legacy precommit", failBeforeManifest: true},
		{name: "versioned precommit", versioned: true, failBeforeManifest: true},
		{name: "active target", versioned: true, sameFile: true, failBeforeManifest: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			root := t.TempDir()
			current := filepath.Join(root, currentDirName)
			capInfo := capability{
				deployment: DeploymentContainer,
				binaryPath: filepath.Join(current, currentBinaryFileName),
				runtimeDir: root,
				backupDir:  filepath.Join(root, "backups"),
			}
			install := func(from, to string, syncDirectory func(string) error) error {
				stage := filepath.Join(root, "staged")
				if err := os.WriteFile(stage, []byte(to), 0o755); err != nil {
					t.Fatal(err)
				}
				return installContainerBinary(capInfo, stage, installTarget{
					currentVersion:   from,
					targetVersion:    to,
					versionedCurrent: scenario.versioned,
					now:              time.Now(),
				}, syncDirectory)
			}
			from, to := "v0.1.0", "v0.3.0"
			if !scenario.first {
				if err := install(from, "v0.2.0", fsutil.SyncDir); err != nil {
					t.Fatal(err)
				}
				from = "v0.2.0"
			}
			if scenario.sameFile {
				to = from
			}
			failDir := root
			if scenario.failBeforeManifest {
				failDir = current
			}
			failed := false
			err := install(from, to, func(dir string) error {
				if !failed && dir == failDir {
					failed = true
					return os.ErrInvalid
				}
				return fsutil.SyncDir(dir)
			})
			var partial partialInstallError
			if !errors.Is(err, os.ErrInvalid) || errors.As(err, &partial) != !scenario.failBeforeManifest {
				t.Fatalf("unexpected failure classification: %v", err)
			}
			expected := to
			if scenario.failBeforeManifest {
				expected = from
			}
			active, ok := readActiveManifest(filepath.Join(root, activeManifestName))
			if !ok || active.Version != expected {
				t.Fatalf("selected %+v, want %s", active, expected)
			}
			content, err := os.ReadFile(active.Binary)
			if err != nil || string(content) != expected {
				t.Fatalf("selected binary %q, want %s: %v", content, expected, err)
			}
			digest, err := fileSHA256(active.Binary)
			if err != nil || digest != active.SHA256 {
				t.Fatalf("selected digest %q, want %s: %v", digest, active.SHA256, err)
			}
		})
	}
}

func TestRollbackCandidatesClassifySchemaCompatibility(t *testing.T) {
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	binPath := filepath.Join(runtimeDir, currentDirName, "hoprism")
	if err := os.MkdirAll(filepath.Dir(binPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binPath, []byte("current-bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := replaceActiveManifest(filepath.Join(runtimeDir, activeManifestName), ActiveManifest{
		Version:      "v0.3.0",
		Binary:       binPath,
		ImageVersion: "v0.1.0",
		UpdatedAt:    "2026-12-14T00:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}

	// Compatible v2 backup
	v2Bin := filepath.Join(tmp, "v2.bin")
	if err := os.WriteFile(v2Bin, []byte("v2"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := backupBinaryFile(v2Bin, backupDir, "v0.2.0", 2, time.Now().UTC().Add(-1*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Incompatible v1 backup
	v1Bin := filepath.Join(tmp, "v1.bin")
	if err := os.WriteFile(v1Bin, []byte("v1"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := backupBinaryFile(v1Bin, backupDir, "v0.1.5", 1, time.Now().UTC().Add(-2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Legacy backup missing metadata JSON
	if err := os.WriteFile(filepath.Join(backupDir, "hoprism.v0.0.9"), []byte("legacy"), 0o600); err != nil {
		t.Fatal(err)
	}

	capContainer := capability{
		deployment: DeploymentContainer,
		updateMode: UpdateModeInApp,
		supported:  true,
		binaryPath: binPath,
		runtimeDir: runtimeDir,
		backupDir:  backupDir,
	}

	signBackupFixtures(t, backupDir, "v0.2.0", "v0.1.5", "v0.0.9")
	candidates := listRollbackCandidates(capContainer, "v0.3.0", "v0.1.0", "", "", 2)
	byVer := map[string]RollbackVersion{}
	for _, c := range candidates {
		byVer[c.Version] = c
	}
	if got := byVer["v0.1.0"]; got.SchemaCompatibility != SchemaCompatibilityUnknown || got.SchemaCompatible != nil {
		t.Fatalf("image candidate without schema metadata = %+v, want unknown", got)
	}
	if got := byVer["v0.2.0"]; got.SchemaCompatibility != SchemaCompatibilityCompatible || got.SchemaCompatible == nil || !*got.SchemaCompatible {
		t.Fatalf("v0.2.0 candidate = %+v, want compatible", got)
	}
	if got := byVer["v0.1.5"]; got.SchemaCompatibility != SchemaCompatibilityIncompatible || got.SchemaCompatible == nil || *got.SchemaCompatible {
		t.Fatalf("v0.1.5 candidate = %+v, want incompatible", got)
	}
	if got := byVer["v0.0.9"]; got.SchemaCompatibility != SchemaCompatibilityUnknown || got.SchemaCompatible != nil {
		t.Fatalf("v0.0.9 legacy backup = %+v, want unknown", got)
	}
}

func TestInstallManifestFailurePreservesActiveStateAndClassifiesPartialErrors(t *testing.T) {
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	currentDir := filepath.Join(runtimeDir, currentDirName)
	binPath := filepath.Join(currentDir, currentBinaryFileName)

	capContainer := capability{
		deployment: DeploymentContainer,
		updateMode: UpdateModeInApp,
		supported:  true,
		binaryPath: binPath,
		runtimeDir: runtimeDir,
		backupDir:  backupDir,
	}
	now := time.Date(2026, 12, 14, 11, 0, 0, 0, time.UTC)

	// Stage valid v0.1.1 in versioned mode.
	v1Stage := filepath.Join(tmp, "v1")
	if err := os.WriteFile(v1Stage, []byte("binary-v0.1.1-intact"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := installBinaryAtomic(capContainer, v1Stage, installTarget{
		targetVersion:    "v0.1.1",
		currentVersion:   "v0.1.0",
		imageVersion:     "v0.1.0",
		dbSchemaVersion:  2,
		versionedCurrent: true,
		now:              now,
	}); err != nil {
		t.Fatalf("initial install v0.1.1: %v", err)
	}
	prevManifest, ok := readActiveManifest(filepath.Join(runtimeDir, activeManifestName))
	if !ok {
		t.Fatal("expected valid active.json after initial install")
	}

	// Versioned mode: when runtimeDir becomes read-only (active.json cannot be replaced),
	// the newly staged binary is removed and the previous active binary + manifest stay untouched.
	if os.Geteuid() != 0 {
		v2Stage := filepath.Join(tmp, "v2-versioned")
		if err := os.WriteFile(v2Stage, []byte("binary-v0.1.2-new"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(runtimeDir, 0o555); err != nil {
			t.Fatal(err)
		}
		err := installBinaryAtomic(capContainer, v2Stage, installTarget{
			targetVersion:    "v0.1.2",
			currentVersion:   "v0.1.1",
			imageVersion:     "v0.1.0",
			dbSchemaVersion:  2,
			versionedCurrent: true,
			now:              now.Add(time.Minute),
		})
		_ = os.Chmod(runtimeDir, 0o755)
		if err == nil {
			t.Fatal("expected active.json write failure under read-only runtimeDir")
		}
		afterManifest, afterOK := readActiveManifest(filepath.Join(runtimeDir, activeManifestName))
		if !afterOK || afterManifest.Binary != prevManifest.Binary || afterManifest.Version != "v0.1.1" {
			t.Fatalf("active manifest altered on failed versioned install: %+v", afterManifest)
		}
		gotPrev, readErr := os.ReadFile(prevManifest.Binary)
		if readErr != nil || string(gotPrev) != "binary-v0.1.1-intact" {
			t.Fatalf("previous versioned binary altered: (%q, %v)", string(gotPrev), readErr)
		}
		entries, _ := os.ReadDir(currentDir)
		if len(entries) != 1 || entries[0].Name() != filepath.Base(prevManifest.Binary) {
			t.Fatalf("unexpected leftover files in currentDir after failed versioned install: %+v", entries)
		}
	}

	// Legacy fallback mode: when active.json cannot be overwritten, previous current/hoprism is restored.
	manifestPath := filepath.Join(runtimeDir, activeManifestName)
	legacyBin := filepath.Join(currentDir, currentBinaryFileName)
	if err := os.WriteFile(legacyBin, []byte("legacy-v0.1.1"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.Remove(manifestPath)
	if err := os.MkdirAll(filepath.Join(manifestPath, "lock"), 0o755); err != nil {
		t.Fatal(err)
	}
	v2Legacy := filepath.Join(tmp, "v2-legacy")
	if err := os.WriteFile(v2Legacy, []byte("legacy-v0.1.2"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := installBinaryAtomic(capContainer, v2Legacy, installTarget{
		targetVersion:    "v0.1.2",
		currentVersion:   "v0.1.1",
		imageVersion:     "v0.1.0",
		dbSchemaVersion:  2,
		versionedCurrent: false,
		now:              now.Add(2 * time.Minute),
	}); err == nil {
		t.Fatal("expected manifest failure when active.json is a non-empty directory")
	}
	gotLegacy, readErr := os.ReadFile(legacyBin)
	if readErr != nil || string(gotLegacy) != "legacy-v0.1.1" {
		t.Fatalf("legacy active binary after failed manifest write = (%q, %v), want original restored", string(gotLegacy), readErr)
	}

	// Partial install error codes must never falsely claim the binary was unchanged.
	var classifiedUpdate Error
	ok = errors.As(classifyInstallError(partialInstallError{err: os.ErrPermission}, false), &classifiedUpdate)
	if !ok || classifiedUpdate.Code != "UPDATE_INSTALL_PARTIAL_FAILURE" {
		t.Fatalf("partial update classification = (%v, %+v)", ok, classifiedUpdate)
	}
	var classifiedRollback Error
	ok = errors.As(classifyInstallError(partialInstallError{err: os.ErrPermission}, true), &classifiedRollback)
	if !ok || classifiedRollback.Code != "ROLLBACK_INSTALL_PARTIAL_FAILURE" {
		t.Fatalf("partial rollback classification = (%v, %+v)", ok, classifiedRollback)
	}
}

func TestNativeUpgradeAuthenticatesBackupBeforeRollback(t *testing.T) {
	root := t.TempDir()
	native := capability{
		deployment: DeploymentNative,
		binaryPath: filepath.Join(root, "hoprism"),
		backupDir:  filepath.Join(root, "backups"),
	}
	if err := os.WriteFile(native.binaryPath, []byte("initial"), 0o755); err != nil {
		t.Fatal(err)
	}
	versions := []string{"v0.1.0", "v0.2.0", "v0.3.0"}
	hashes := make(map[string]string)
	initial, err := fileSHA256(native.binaryPath)
	if err != nil {
		t.Fatal(err)
	}
	manifest := "# binary " + ArchiveName(versions[0], runtime.GOOS, runtime.GOARCH) + " " + initial + "\n"
	for _, version := range versions[1:] {
		binary := filepath.Join(root, version)
		if err := os.WriteFile(binary, []byte(version), 0o755); err != nil {
			t.Fatal(err)
		}
		digest, err := fileSHA256(binary)
		if err != nil {
			t.Fatal(err)
		}
		hashes[version] = digest
		manifest += "# binary " + ArchiveName(version, runtime.GOOS, runtime.GOARCH) + " " + digest + "\n"
	}
	proof := &ReleaseProof{Checksums: manifest, Signature: signTestRelease(t, []byte(manifest))}
	client := &fakeReleaseClient{
		assets: []ReleaseAssetDescriptor{
			{Name: "checksums.txt", BrowserDownloadURL: "checksums.txt"},
			{Name: "checksums.txt.sig", BrowserDownloadURL: "checksums.txt.sig"},
		},
		checksumTxt: []byte(manifest),
		signature:   proof.Signature,
	}
	svc := NewService(Options{Client: client, Build: sysinfo.Snapshot{Version: versions[0]}})
	defer svc.Shutdown()
	for index, version := range versions[1:] {
		spec := installTarget{
			proof:           proof,
			digest:          hashes[version],
			targetVersion:   version,
			currentVersion:  versions[index],
			dbSchemaVersion: 2,
			now:             time.Now(),
			fetchCurrentProof: func() (*ReleaseProof, error) {
				return svc.currentReleaseProof(t.Context()), nil
			},
		}
		if err := installBinaryAtomic(native, filepath.Join(root, version), spec); err != nil {
			t.Fatal(err)
		}
	}
	candidates := listRollbackCandidates(native, versions[2], "", "", "", 2)
	if len(candidates) != 2 || candidates[0].Version != versions[1] || candidates[1].SHA256 != initial || client.probeCount.Load() != 1 {
		t.Fatalf("expected initial and subsequent backups with one proof lookup: %+v", candidates)
	}
	metaPath := filepath.Join(native.backupDir, "hoprism."+versions[1]+".json")
	meta, ok := readBackupMeta(metaPath)
	if !ok || meta.Proof == nil {
		t.Fatal("missing proof")
	}
	unsigned := meta
	unsigned.Proof = nil
	if err := writeBackupMeta(metaPath, unsigned); err != nil {
		t.Fatal(err)
	}
	if available := listRollbackCandidates(native, versions[2], "", "", "", 2); len(available) != 1 || available[0].SHA256 != initial {
		t.Fatalf("unsigned backup available: %+v", available)
	}
	meta.Proof.Signature[0] ^= 1
	if err := writeBackupMeta(metaPath, meta); err != nil {
		t.Fatal(err)
	}
	rollback := installTarget{currentVersion: versions[2], dbSchemaVersion: 2, now: time.Now()}
	var failure Error
	if err := rollbackToVersion(native, candidates[0], rollback); !errors.As(err, &failure) || failure.Code != "SYSTEM_ROLLBACK_CORRUPT" {
		t.Fatalf("invalid proof: %v", err)
	}
	if digest, err := fileSHA256(native.binaryPath); err != nil || digest != hashes[versions[2]] {
		t.Fatal("failed rollback modified the installed binary")
	}
	meta.Proof = proof
	if err := writeBackupMeta(metaPath, meta); err != nil {
		t.Fatal(err)
	}
	if err := rollbackToVersion(native, candidates[0], rollback); err != nil {
		t.Fatal(err)
	}
	if digest, err := fileSHA256(native.binaryPath); err != nil || digest != hashes[versions[1]] {
		t.Fatal("verified rollback did not restore the signed binary")
	}
}
