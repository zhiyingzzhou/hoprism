package systemupdate

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"hoprism/internal/sysinfo"
)

type fakeReleaseClient struct {
	releases    []ReleaseSummary
	fetchErr    error
	fetchDelay  time.Duration
	fetchCount  atomic.Int32
	probeCount  atomic.Int32
	assets      []ReleaseAssetDescriptor
	checksumTxt []byte
	signature   []byte
	archiveData []byte
	archiveErr  error
}

func (f *fakeReleaseClient) FetchReleases(context.Context) ([]ReleaseSummary, error) {
	f.fetchCount.Add(1)
	if f.fetchDelay > 0 {
		time.Sleep(f.fetchDelay)
	}
	if f.fetchErr != nil {
		return nil, f.fetchErr
	}
	return f.releases, nil
}

func (f *fakeReleaseClient) ProbeReleaseAssets(context.Context, string, string) []ReleaseAssetDescriptor {
	f.probeCount.Add(1)
	return f.assets
}

func (f *fakeReleaseClient) FetchText(_ context.Context, url string, _ int64) ([]byte, error) {
	if strings.HasSuffix(url, ".sig") {
		return f.signature, nil
	}
	return f.checksumTxt, nil
}

func (f *fakeReleaseClient) DownloadFile(_ context.Context, _ string, targetPath string, expectedSize, _ int64, onProgress func(downloaded, total int64)) (string, error) {
	if f.archiveErr != nil {
		return "", f.archiveErr
	}
	if err := os.WriteFile(targetPath, f.archiveData, 0o600); err != nil {
		return "", err
	}
	if onProgress != nil {
		onProgress(int64(len(f.archiveData)), expectedSize)
	}
	sum := sha256.Sum256(f.archiveData)
	return hex.EncodeToString(sum[:]), nil
}

func TestServiceCheckUpdateRollbackRestartAndRecovery(t *testing.T) {
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	archiveName := ArchiveName("v0.2.0", "linux", "amd64")
	archiveBytes := buildTestTarGz(t, map[string][]byte{
		"hoprism": []byte("hoprism-v0.2.0-binary"),
	})
	archiveSum := sha256.Sum256(archiveBytes)
	binarySum := sha256.Sum256([]byte("hoprism-v0.2.0-binary"))
	checksumTxt := []byte(hex.EncodeToString(archiveSum[:]) + "  " + archiveName + "\n# binary " + archiveName + " " + hex.EncodeToString(binarySum[:]) + "\n")

	client := &fakeReleaseClient{
		releases: []ReleaseSummary{
			{TagName: "v0.3.0-rc.1", Name: "RC", HTMLURL: "https://github.com/zhiyingzzhou/hoprism/releases/tag/v0.3.0-rc.1"},
			{TagName: "v0.2.0", Name: "Hoprism v0.2.0", Body: "New release", PublishedAt: "2026-12-13T12:00:00Z", HTMLURL: "https://github.com/zhiyingzzhou/hoprism/releases/tag/v0.2.0"},
		},
		assets: []ReleaseAssetDescriptor{
			{Name: archiveName, BrowserDownloadURL: "https://github.com/zhiyingzzhou/hoprism/releases/download/v0.2.0/" + archiveName, Size: int64(len(archiveBytes))},
			{Name: "checksums.txt.sig", BrowserDownloadURL: "https://github.com/zhiyingzzhou/hoprism/releases/download/v0.2.0/checksums.txt.sig", Size: 64},
			{Name: "checksums.txt", BrowserDownloadURL: "https://github.com/zhiyingzzhou/hoprism/releases/download/v0.2.0/checksums.txt", Size: int64(len(checksumTxt))},
		},
		checksumTxt: checksumTxt,
		signature:   signTestRelease(t, checksumTxt),
		archiveData: archiveBytes,
	}

	restarted := make(chan struct{})
	svc := NewService(Options{
		Enabled:                true,
		Supervised:             new(true),
		RuntimeDir:             runtimeDir,
		BackupDir:              backupDir,
		ImageVersion:           "v0.1.0",
		ImageSHA256:            strings.Repeat("a", 64),
		InitCaps:               InitCapVersionedCurrent + "," + InitCapRunningImage,
		SupportedDBSchema:      2,
		CurrentDBSchemaVersion: func() int { return 2 },
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			Commit:      "abc1234",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client:      client,
		OnRestart:   func() { close(restarted) },
		Exit:        func(int) {},
		RestartWait: 10 * time.Millisecond,
	})
	if err := svc.InitializeState(); err != nil {
		t.Fatalf("InitializeState: %v", err)
	}
	defer svc.Shutdown()

	info, err := svc.CheckVersion(context.Background(), false)
	if err != nil {
		t.Fatalf("CheckVersion: %v", err)
	}
	if !info.CheckSucceeded || !info.HasUpdate || info.LatestVersion != "v0.2.0" || !info.UpdateSupported {
		t.Fatalf("unexpected VersionInfo: %+v", info)
	}
	cachedInfo, err := svc.CheckVersion(context.Background(), false)
	if err != nil || !cachedInfo.Cached || client.fetchCount.Load() != 1 {
		t.Fatalf("expected cached check result, fetchCount=%d cached=%v err=%v", client.fetchCount.Load(), cachedInfo.Cached, err)
	}

	startStatus, err := svc.StartUpdate()
	if err != nil || startStatus.Operation == nil {
		t.Fatalf("StartUpdate = (%+v, %v)", startStatus, err)
	}
	// Duplicate StartUpdate returns existing active operation idempotently.
	dupStatus, err := svc.StartUpdate()
	if err != nil || dupStatus.Operation == nil || dupStatus.Operation.ID != startStatus.Operation.ID {
		t.Fatalf("duplicate StartUpdate mismatch: (%+v, %v)", dupStatus, err)
	}

	deadline := time.Now().Add(3 * time.Second)
	var finalStatus Status
	for time.Now().Before(deadline) {
		finalStatus = svc.CurrentStatus()
		if finalStatus.Operation != nil && finalStatus.Operation.Status != StatusRunning {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if finalStatus.Operation == nil || finalStatus.Operation.Status != StatusSucceeded || finalStatus.Operation.Stage != StageRestartPending || !finalStatus.Operation.NeedsRestart {
		t.Fatalf("unexpected completed update status: %+v", finalStatus.Operation)
	}

	// ReserveRestart -> RollbackRestart -> ReserveRestart -> ScheduleRestart
	if err := svc.ReserveRestart(); err != nil {
		t.Fatalf("ReserveRestart: %v", err)
	}
	if err := svc.ReserveRestart(); !errors.Is(err, ErrRestartNotPending) {
		t.Fatalf("second ReserveRestart = %v, want ErrRestartNotPending", err)
	}
	svc.RollbackRestart()
	if err := svc.ReserveRestart(); err != nil {
		t.Fatalf("ReserveRestart after RollbackRestart: %v", err)
	}
	svc.ScheduleRestart()
	select {
	case <-restarted:
	case <-time.After(3 * time.Second):
		t.Fatal("expected OnRestart callback to run")
	}

	// Simulate new container process booting as v0.2.0: InitializeState reconciles restart-pending -> completed.
	svc2 := NewService(Options{
		Enabled:                true,
		RuntimeDir:             runtimeDir,
		BackupDir:              backupDir,
		ImageVersion:           "v0.1.0",
		ImageSHA256:            strings.Repeat("a", 64),
		InitCaps:               InitCapVersionedCurrent,
		CurrentDBSchemaVersion: func() int { return 2 },
		Build: sysinfo.Snapshot{
			Version:     "v0.2.0",
			Commit:      "def5678",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: client,
	})
	if err := svc2.InitializeState(); err != nil {
		t.Fatalf("svc2 InitializeState: %v", err)
	}
	defer svc2.Shutdown()

	rec := svc2.CurrentStatus()
	if rec.Operation == nil || rec.Operation.Stage != StageCompleted || rec.Operation.NeedsRestart {
		t.Fatalf("expected reconciled completed operation, got %+v", rec.Operation)
	}
	if len(rec.RollbackVersions) != 1 || rec.RollbackVersions[0].Version != "v0.1.0" {
		t.Fatalf("expected rollback to v0.1.0 image, got %+v", rec.RollbackVersions)
	}

	// Roll back to v0.1.0
	rbStatus, err := svc2.StartRollback("v0.1.0")
	if err != nil {
		t.Fatalf("StartRollback: %v", err)
	}
	if rbStatus.Operation == nil || rbStatus.Operation.Action != ActionRollback || rbStatus.Operation.Stage != StageRestartPending || !rbStatus.Operation.NeedsRestart {
		t.Fatalf("unexpected rollback status: %+v", rbStatus.Operation)
	}
}

func TestServiceCheckWarningAndChecksumFailure(t *testing.T) {
	tmp := t.TempDir()
	client := &fakeReleaseClient{
		fetchErr: &releaseCheckError{statusCode: 503, status: "503 Service Unavailable"},
	}
	svc := NewService(Options{
		Enabled:    true,
		RuntimeDir: tmp,
		BackupDir:  filepath.Join(tmp, "backups"),
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: client,
	})
	defer svc.Shutdown()

	info, err := svc.CheckVersion(context.Background(), true)
	if err != nil {
		t.Fatalf("CheckVersion: %v", err)
	}
	if info.CheckSucceeded || info.Warning == "" {
		t.Fatalf("expected CheckSucceeded=false with warning, got %+v", info)
	}
}

func TestServiceSingleflightNegativeCacheStaleWarningAndConditionalProbe(t *testing.T) {
	tmp := t.TempDir()
	client := &fakeReleaseClient{
		fetchDelay: 30 * time.Millisecond,
		releases: []ReleaseSummary{{
			TagName: "v0.1.0",
			Name:    "v0.1.0",
		}},
	}
	svc := NewService(Options{
		Enabled:    true,
		RuntimeDir: tmp,
		BackupDir:  filepath.Join(tmp, "backups"),
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: client,
	})
	defer svc.Shutdown()
	svc.clearCache()

	// Concurrent CheckVersion calls deduplicate via singleflight, and ProbeReleaseAssets is skipped when not newer.
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			info, err := svc.CheckVersion(context.Background(), true)
			if err != nil || !info.CheckSucceeded || info.LastCheckedAt == "" {
				t.Errorf("concurrent CheckVersion failed: info=%+v err=%v", info, err)
			}
		}()
	}
	wg.Wait()
	if got := client.fetchCount.Load(); got != 1 {
		t.Fatalf("singleflight fetchCount = %d, want 1", got)
	}
	if got := client.probeCount.Load(); got != 0 {
		t.Fatalf("probeCount when up to date = %d, want 0", got)
	}

	// Expire cache and simulate upstream error -> stale cache returned with CheckSucceeded=false + Warning, plus 30s negative cache.
	client.fetchErr = &releaseCheckError{statusCode: 503, status: "503 Service Unavailable"}
	svc.cacheMu.Lock()
	svc.cache.expires = time.Now().Add(-time.Minute)
	svc.cacheMu.Unlock()

	staleWarn, err := svc.CheckVersion(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	if staleWarn.CheckSucceeded || staleWarn.Warning == "" || !staleWarn.Cached || staleWarn.LatestVersion != "v0.1.0" {
		t.Fatalf("expected stale cache warning with CheckSucceeded=false, got %+v", staleWarn)
	}
	// Second non-force call hits negative cache instead of hammering upstream.
	if _, err := svc.CheckVersion(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	if got := client.fetchCount.Load(); got != 2 {
		t.Fatalf("expected negative cache to suppress fetch, fetchCount=%d want 2", got)
	}

	// DisableCheck skips outbound requests altogether.
	disabledSvc := NewService(Options{
		DisableCheck: true,
		Client:       client,
	})
	defer disabledSvc.Shutdown()
	disInfo, err := disabledSvc.CheckVersion(context.Background(), true)
	if err != nil || disInfo.CheckSucceeded || disInfo.Warning == "" || disInfo.WarningEn == "" || disInfo.WarningCode != "CHECK_DISABLED" || client.fetchCount.Load() != 2 {
		t.Fatalf("expected disabled check without upstream call, got %+v (fetchCount=%d, err=%v)", disInfo, client.fetchCount.Load(), err)
	}
}

func TestServiceForceFailurePersistsAcrossPlainReadsUntilSuccess(t *testing.T) {
	tmp := t.TempDir()
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	client := &fakeReleaseClient{
		releases: []ReleaseSummary{{TagName: "v0.1.0", Name: "v0.1.0"}},
	}
	svc := NewService(Options{
		Enabled:    true,
		RuntimeDir: tmp,
		BackupDir:  filepath.Join(tmp, "backups"),
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: client,
	})
	svc.now = func() time.Time { return now }
	defer svc.Shutdown()

	// 1. Initial check succeeds.
	okInfo, err := svc.CheckVersion(context.Background(), false)
	if err != nil || !okInfo.CheckSucceeded || okInfo.Warning != "" {
		t.Fatalf("initial check = (%+v, %v)", okInfo, err)
	}

	// 2. Forced re-check fails with 503 shortly after.
	now = now.Add(5 * time.Second)
	client.fetchErr = &releaseCheckError{statusCode: 503, status: "503 Service Unavailable"}
	forcedFail, err := svc.CheckVersion(context.Background(), true)
	if err != nil || forcedFail.CheckSucceeded || forcedFail.Warning == "" || forcedFail.WarningEn == "" || forcedFail.LastAttemptedAt == "" {
		t.Fatalf("expected failed forced check with bilingual warning and lastAttemptedAt, got %+v (err=%v)", forcedFail, err)
	}

	// 3. Subsequent plain GET (e.g. page refresh or new tab) must retain the exact same failure & timestamp, not mask it with cached success!
	now = now.Add(2 * time.Second)
	plainAfterFail, err := svc.CheckVersion(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	if plainAfterFail.CheckSucceeded || plainAfterFail.Warning != forcedFail.Warning || plainAfterFail.LastAttemptedAt != forcedFail.LastAttemptedAt || plainAfterFail.LatestVersion != "v0.1.0" {
		t.Fatalf("plain GET masked recent forced failure: got %+v, want match with %+v", plainAfterFail, forcedFail)
	}

	// 4. Only a real subsequent success clears the warning.
	now = now.Add(time.Minute)
	client.fetchErr = nil
	recovered, err := svc.CheckVersion(context.Background(), false)
	if err != nil || !recovered.CheckSucceeded || recovered.Warning != "" || recovered.LastAttemptedAt != "" {
		t.Fatalf("expected cleared warning after upstream recovery, got %+v (err=%v)", recovered, err)
	}
}

func TestContainerRestartRequiresSupervisor(t *testing.T) {
	for _, supervised := range []*bool{nil, new(false), new(true)} {
		svc := NewService(Options{
			Supervised: supervised,
			RuntimeDir: t.TempDir(),
			Build:      sysinfo.Snapshot{Version: "v0.1.0", BuildType: "release", RuntimeMode: sysinfo.ModeContainer},
		})
		t.Cleanup(svc.Shutdown)
		if supervised != nil && *supervised {
			if svc.detectCapability().restartMode != RestartModeAutomatic {
				t.Fatal("supervised container requires automatic restart")
			}
			continue
		}
		if svc.detectCapability().restartMode != RestartModeManual || !errors.Is(svc.ReserveRestart(), ErrUnsupported) {
			t.Fatal("unsupervised container must reject automatic restart")
		}
	}
}

func TestServiceSupervisedModeRespectsExplicitFalseOverInvocationID(t *testing.T) {
	t.Setenv("INVOCATION_ID", "unit-invocation-123")

	boolPtr := func(b bool) *bool { return &b }
	nativeBuild := sysinfo.Snapshot{
		Version:     "v0.1.0",
		BuildType:   "release",
		RuntimeMode: sysinfo.ModeNative,
		Platform:    "linux",
		Arch:        "amd64",
	}

	// Unset supervised + INVOCATION_ID present -> must remain manual for native binary.
	svcUnset := NewService(Options{Enabled: true, Build: nativeBuild})
	defer svcUnset.Shutdown()
	if got := svcUnset.detectCapability().restartMode; got != RestartModeManual {
		t.Fatalf("unset Supervised with INVOCATION_ID restartMode = %q, want manual", got)
	}

	// Explicit false + INVOCATION_ID present -> must remain manual.
	svcFalse := NewService(Options{Enabled: true, Supervised: boolPtr(false), Build: nativeBuild})
	defer svcFalse.Shutdown()
	if got := svcFalse.detectCapability().restartMode; got != RestartModeManual {
		t.Fatalf("explicit false Supervised restartMode = %q, want manual", got)
	}

	// Explicit true -> automatic.
	svcTrue := NewService(Options{Enabled: true, Supervised: boolPtr(true), Build: nativeBuild})
	defer svcTrue.Shutdown()
	if got := svcTrue.detectCapability().restartMode; got != RestartModeAutomatic {
		t.Fatalf("explicit true Supervised restartMode = %q, want automatic", got)
	}
}

func signBackupFixtures(t *testing.T, dir string, versions ...string) {
	t.Helper()
	var checksums string
	metas := map[string]backupMetadata{}
	for _, version := range versions {
		path := filepath.Join(dir, "hoprism."+version)
		meta, _ := readBackupMeta(path + ".json")
		digest, err := fileSHA256(path)
		if err != nil {
			t.Fatal(err)
		}
		meta.Version, meta.SHA256 = version, digest
		checksums += "# binary " + ArchiveName(version, runtime.GOOS, runtime.GOARCH) + " " + digest + "\n"
		metas[path] = meta
	}
	proof := &ReleaseProof{Checksums: checksums, Signature: signTestRelease(t, []byte(checksums))}
	for path, meta := range metas {
		meta.Proof = proof
		if err := writeBackupMeta(path+".json", meta); err != nil {
			t.Fatal(err)
		}
	}
}

func TestServiceRollbackBlocksIncompatibleSchemaBeforeReplacingBinary(t *testing.T) {
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	binPath := filepath.Join(tmp, "hoprism")
	if err := os.WriteFile(binPath, []byte("current-v0.2.0-binary"), 0o755); err != nil {
		t.Fatal(err)
	}

	// Stage a v0.1.0 backup whose DB schema was v1.
	v1Bin := filepath.Join(tmp, "hoprism.v1")
	if err := os.WriteFile(v1Bin, []byte("old-v0.1.0-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := backupBinaryFile(v1Bin, backupDir, "v0.1.0", 1, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}

	signBackupFixtures(t, backupDir, "v0.1.0")
	svc := NewService(Options{
		Enabled:                true,
		RuntimeDir:             runtimeDir,
		BackupDir:              backupDir,
		BinaryPath:             binPath,
		CurrentDBSchemaVersion: func() int { return 2 },
		Build: sysinfo.Snapshot{
			Version:     "v0.2.0",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeNative,
			Platform:    "linux",
			Arch:        "amd64",
		},
	})
	defer svc.Shutdown()

	status := svc.CurrentStatus()
	if len(status.RollbackVersions) != 1 || status.RollbackVersions[0].SchemaCompatible == nil || *status.RollbackVersions[0].SchemaCompatible {
		t.Fatalf("expected incompatible rollback candidate metadata, got %+v", status.RollbackVersions)
	}

	_, err := svc.StartRollback("v0.1.0")
	var sysErr Error
	if !errors.As(err, &sysErr) || sysErr.Code != "SYSTEM_ROLLBACK_SCHEMA_INCOMPATIBLE" {
		t.Fatalf("StartRollback err = %v, want SYSTEM_ROLLBACK_SCHEMA_INCOMPATIBLE", err)
	}
	// Verify current binary was NOT touched.
	gotBin, readErr := os.ReadFile(binPath)
	if readErr != nil || string(gotBin) != "current-v0.2.0-binary" {
		t.Fatalf("binary modified on blocked rollback: %q (%v)", string(gotBin), readErr)
	}
}

func TestRollbackRejectsUnknownSchemaMetadataWithoutTouch(t *testing.T) {
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	binDir := filepath.Join(tmp, "bin")
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	binPath := filepath.Join(binDir, "hoprism")
	if err := os.WriteFile(binPath, []byte("current-v0.2.0-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Backup without .json metadata (simulates backup created before dbSchemaVersion existed)
	if err := os.WriteFile(filepath.Join(backupDir, "hoprism.v0.0.9"), []byte("legacy-v0.0.9-binary"), 0o600); err != nil {
		t.Fatal(err)
	}

	signBackupFixtures(t, backupDir, "v0.0.9")
	svc := NewService(Options{
		Enabled:                true,
		RuntimeDir:             runtimeDir,
		BackupDir:              backupDir,
		BinaryPath:             binPath,
		CurrentDBSchemaVersion: func() int { return 2 },
		Build: sysinfo.Snapshot{
			Version:     "v0.2.0",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeNative,
			Platform:    "linux",
			Arch:        "amd64",
		},
	})
	defer svc.Shutdown()

	status := svc.CurrentStatus()
	if len(status.RollbackVersions) != 1 || status.RollbackVersions[0].SchemaCompatibility != SchemaCompatibilityUnknown {
		t.Fatalf("expected unknown rollback candidate, got %+v", status.RollbackVersions)
	}

	_, err := svc.StartRollback("v0.0.9")
	var sysErr Error
	if !errors.As(err, &sysErr) || sysErr.Code != "SYSTEM_ROLLBACK_SCHEMA_UNKNOWN" {
		t.Fatalf("StartRollback err = %v, want SYSTEM_ROLLBACK_SCHEMA_UNKNOWN", err)
	}
	gotBin, readErr := os.ReadFile(binPath)
	if readErr != nil || string(gotBin) != "current-v0.2.0-binary" {
		t.Fatalf("binary modified on blocked unknown rollback: %q (%v)", string(gotBin), readErr)
	}
}

func TestUpdateChecksumMismatchAndDownloadFailurePersistStructuredErrors(t *testing.T) {
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	binDir := filepath.Join(tmp, "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	binPath := filepath.Join(binDir, "hoprism")
	if err := os.WriteFile(binPath, []byte("original-v0.1.0-binary"), 0o755); err != nil {
		t.Fatal(err)
	}

	archiveName := ArchiveName("v0.2.0", "linux", "amd64")
	archiveBytes := buildTestTarGz(t, map[string][]byte{
		"hoprism": []byte("tampered-v0.2.0-binary"),
	})
	wrongChecksum := "0000000000000000000000000000000000000000000000000000000000000000"
	client := &fakeReleaseClient{
		releases: []ReleaseSummary{
			{TagName: "v0.2.0", Name: "Hoprism v0.2.0", HTMLURL: "https://example.invalid/v0.2.0"},
		},
		assets: []ReleaseAssetDescriptor{
			{Name: archiveName, BrowserDownloadURL: "https://example.invalid/" + archiveName, Size: int64(len(archiveBytes))},
			{Name: "checksums.txt.sig", BrowserDownloadURL: "https://example.invalid/checksums.txt.sig", Size: 64},
			{Name: "checksums.txt", BrowserDownloadURL: "https://example.invalid/checksums.txt", Size: 80},
		},
		checksumTxt: []byte(wrongChecksum + "  " + archiveName + "\n"),
		signature:   signTestRelease(t, []byte(wrongChecksum+"  "+archiveName+"\n")),
		archiveData: archiveBytes,
	}

	svc := NewService(Options{
		Enabled:    true,
		RuntimeDir: runtimeDir,
		BackupDir:  backupDir,
		BinaryPath: binPath,
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeNative,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: client,
	})
	if err := svc.InitializeState(); err != nil {
		t.Fatalf("InitializeState: %v", err)
	}
	defer svc.Shutdown()

	if _, err := svc.StartUpdate(); err != nil {
		t.Fatalf("StartUpdate: %v", err)
	}

	var failedOp *Operation
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st := svc.CurrentStatus()
		if st.Operation != nil && st.Operation.Status == StatusFailed {
			failedOp = st.Operation
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if failedOp == nil || failedOp.Error == nil {
		t.Fatalf("expected failed operation after checksum mismatch")
	}
	if failedOp.Error.Code != "UPDATE_CHECKSUM_MISMATCH" {
		t.Fatalf("Error.Code = %q, want UPDATE_CHECKSUM_MISMATCH", failedOp.Error.Code)
	}
	if failedOp.Error.Params["asset"] != archiveName || failedOp.Error.EnMessage == "" || failedOp.Error.Message == "" {
		t.Fatalf("expected structured params and bilingual error messages, got %+v", failedOp.Error)
	}
	gotBin, readErr := os.ReadFile(binPath)
	if readErr != nil || string(gotBin) != "original-v0.1.0-binary" {
		t.Fatalf("binary modified on checksum mismatch: %q (%v)", string(gotBin), readErr)
	}

	// Reload persisted failure into a fresh service instance (simulates restart).
	svc2 := NewService(Options{
		Enabled:    true,
		RuntimeDir: runtimeDir,
		BackupDir:  backupDir,
		BinaryPath: binPath,
		Build: sysinfo.Snapshot{
			Version:     "v0.1.0",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeNative,
			Platform:    "linux",
			Arch:        "amd64",
		},
		Client: client,
	})
	if err := svc2.InitializeState(); err != nil {
		t.Fatalf("svc2 InitializeState: %v", err)
	}
	defer svc2.Shutdown()
	st2 := svc2.CurrentStatus()
	if st2.Operation == nil || st2.Operation.Error == nil || st2.Operation.Error.Code != "UPDATE_CHECKSUM_MISMATCH" || st2.Operation.Error.Params["asset"] != archiveName {
		t.Fatalf("reloaded failure error lost metadata: %+v", st2.Operation)
	}

	// Download failure should yield UPDATE_ARCHIVE_DOWNLOAD_FAILED cleanly.
	client.archiveErr = errors.New("dial tcp 127.0.0.1:1: connection refused")
	if _, err := svc2.StartUpdate(); err != nil {
		t.Fatalf("svc2 StartUpdate: %v", err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st := svc2.CurrentStatus()
		if st.Operation != nil && st.Operation.ID != failedOp.ID && st.Operation.Status == StatusFailed {
			if st.Operation.Error == nil || st.Operation.Error.Code != "UPDATE_ARCHIVE_DOWNLOAD_FAILED" {
				t.Fatalf("download error = %+v, want UPDATE_ARCHIVE_DOWNLOAD_FAILED", st.Operation.Error)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for download failure operation")
}

func TestBackToBackContainerUpgradesPreserveImageSchemaCompatibility(t *testing.T) {
	signTestRelease(t, nil)
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")
	backupDir := filepath.Join(runtimeDir, "backups")
	currentDir := filepath.Join(runtimeDir, currentDirName)
	binPath := filepath.Join(currentDir, currentBinaryFileName)
	if err := os.MkdirAll(currentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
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
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)

	// 1. Legacy v0.1.0 base image upgraded once to v0.1.1 before ImageDBSchemaVersion existed (0 = unknown).
	v1Stage := filepath.Join(tmp, "hoprism.v0.1.1")
	if err := os.WriteFile(v1Stage, []byte("binary-v0.1.1"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := installBinaryAtomic(capContainer, v1Stage, installTarget{
		targetVersion:    "v0.1.1",
		currentVersion:   "v0.1.0",
		imageVersion:     "v0.1.0",
		imageSHA256:      strings.Repeat("1", 64),
		dbSchemaVersion:  0,
		versionedCurrent: true,
		now:              now,
	}); err != nil {
		t.Fatalf("install v0.1.1: %v", err)
	}

	// 2. Second in-app upgrade v0.1.1 -> v0.1.2 where live DB schema is now v2.
	// v0.1.0 base image metadata MUST stay unknown (0), NEVER overwritten with 2.
	v2Stage := filepath.Join(tmp, "hoprism.v0.1.2")
	if err := os.WriteFile(v2Stage, []byte("binary-v0.1.2"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := installBinaryAtomic(capContainer, v2Stage, installTarget{
		targetVersion:    "v0.1.2",
		currentVersion:   "v0.1.1",
		imageVersion:     "v0.1.0",
		imageSHA256:      strings.Repeat("1", 64),
		dbSchemaVersion:  2,
		versionedCurrent: true,
		now:              now.Add(time.Minute),
	}); err != nil {
		t.Fatalf("install v0.1.2: %v", err)
	}

	manifest, ok := readActiveManifest(filepath.Join(runtimeDir, activeManifestName))
	if !ok {
		t.Fatal("expected active manifest after v0.1.2 install")
	}
	if manifest.ImageDBSchemaVersion != 0 {
		t.Fatalf("ImageDBSchemaVersion = %d, want 0 (unknown preserved)", manifest.ImageDBSchemaVersion)
	}

	// Verify Service blocks rollback to v0.1.0 with SYSTEM_ROLLBACK_SCHEMA_UNKNOWN.
	svc := NewService(Options{
		Enabled:                true,
		RuntimeDir:             runtimeDir,
		BackupDir:              backupDir,
		ImageVersion:           "v0.1.0",
		ImageSHA256:            strings.Repeat("1", 64),
		InitCaps:               InitCapVersionedCurrent,
		CurrentDBSchemaVersion: func() int { return 2 },
		Build: sysinfo.Snapshot{
			Version:     "v0.1.2",
			BuildType:   "release",
			RuntimeMode: sysinfo.ModeContainer,
			Platform:    "linux",
			Arch:        "amd64",
		},
	})
	defer svc.Shutdown()

	status := svc.CurrentStatus()
	if len(status.RollbackVersions) == 0 || status.RollbackVersions[0].Version != "v0.1.0" || status.RollbackVersions[0].SchemaCompatibility != SchemaCompatibilityUnknown {
		t.Fatalf("expected unknown schema compatibility for v0.1.0 image, got %+v", status.RollbackVersions)
	}
	_, err := svc.StartRollback("v0.1.0")
	var sysErr Error
	if !errors.As(err, &sysErr) || sysErr.Code != "SYSTEM_ROLLBACK_SCHEMA_UNKNOWN" {
		t.Fatalf("StartRollback(v0.1.0) err = %v, want SYSTEM_ROLLBACK_SCHEMA_UNKNOWN", err)
	}

	// 3. Rebuilt container image with different SHA must invalidate prior ImageDBSchemaVersion.
	candidates := listRollbackCandidates(capContainer, "v0.1.2", "v0.1.0", strings.Repeat("2", 64), "", 2)
	if len(candidates) == 0 || candidates[0].SchemaCompatibility != SchemaCompatibilityUnknown {
		t.Fatalf("expected unknown schema on image SHA change, got %+v", candidates)
	}

	// 4. Known base-image schema (v1) is preserved across v0.1.0 -> v0.1.1 -> v0.1.2 and blocks v2 -> v0.1.0 as incompatible.
	runtimeKnown := filepath.Join(tmp, "runtime-known")
	backupKnown := filepath.Join(runtimeKnown, "backups")
	capKnown := capability{
		deployment: DeploymentContainer,
		updateMode: UpdateModeInApp,
		supported:  true,
		binaryPath: filepath.Join(runtimeKnown, currentDirName, currentBinaryFileName),
		runtimeDir: runtimeKnown,
		backupDir:  backupKnown,
	}
	v1Known := filepath.Join(tmp, "known.v0.1.1")
	_ = os.WriteFile(v1Known, []byte("known-v0.1.1"), 0o755)
	if err := installBinaryAtomic(capKnown, v1Known, installTarget{
		targetVersion:    "v0.1.1",
		currentVersion:   "v0.1.0",
		imageVersion:     "v0.1.0",
		imageSHA256:      strings.Repeat("a", 64),
		imageSchema:      1,
		dbSchemaVersion:  1,
		versionedCurrent: true,
		now:              now,
	}); err != nil {
		t.Fatalf("known install v0.1.1: %v", err)
	}
	v2Known := filepath.Join(tmp, "known.v0.1.2")
	_ = os.WriteFile(v2Known, []byte("known-v0.1.2"), 0o755)
	if err := installBinaryAtomic(capKnown, v2Known, installTarget{
		targetVersion:    "v0.1.2",
		currentVersion:   "v0.1.1",
		imageVersion:     "v0.1.0",
		imageSHA256:      strings.Repeat("a", 64),
		dbSchemaVersion:  2,
		versionedCurrent: true,
		now:              now.Add(time.Minute),
	}); err != nil {
		t.Fatalf("known install v0.1.2: %v", err)
	}
	knownCands := listRollbackCandidates(capKnown, "v0.1.2", "v0.1.0", strings.Repeat("a", 64), "", 2)
	if len(knownCands) == 0 || knownCands[0].DBSchemaVersion != 1 || knownCands[0].SchemaCompatibility != SchemaCompatibilityIncompatible {
		t.Fatalf("expected preserved schema v1 (incompatible with live v2), got %+v", knownCands)
	}
}

func TestUnverifiedImageSchemaCannotSurviveAnUpgrade(t *testing.T) {
	signTestRelease(t, nil)
	digest := strings.Repeat("a", 64)
	for _, sample := range []struct {
		name, source, savedDigest, imageDigest string
	}{
		{"legacy", "", "", ""},
		{"unattributed", "", digest, digest},
		{"missing stored digest", InitCapRunningImage, "", digest},
		{"missing launcher digest", InitCapRunningImage, digest, ""},
		{"rebuilt image", InitCapRunningImage, digest, strings.Repeat("b", 64)},
		{"invalid digest", InitCapRunningImage, "bad", "bad"},
	} {
		t.Run(sample.name, func(t *testing.T) {
			root := t.TempDir()
			manifestPath := filepath.Join(root, activeManifestName)
			existing := ActiveManifest{
				Version:              "v0.1.2",
				Binary:               filepath.Join(root, currentDirName, currentBinaryFileName),
				ImageVersion:         "v0.1.0",
				ImageSHA256:          sample.savedDigest,
				ImageSchemaSource:    sample.source,
				ImageDBSchemaVersion: 2,
			}
			if err := replaceActiveManifest(manifestPath, existing); err != nil {
				t.Fatal(err)
			}
			t.Setenv("HOPRISM_IMAGE_SHA256", sample.imageDigest)
			svc := NewService(Options{
				Enabled:                true,
				RuntimeDir:             root,
				BackupDir:              filepath.Join(root, "backups"),
				ImageVersion:           existing.ImageVersion,
				InitCaps:               InitCapVersionedCurrent,
				SupportedDBSchema:      2,
				CurrentDBSchemaVersion: func() int { return 2 },
				Build:                  sysinfo.Snapshot{Version: existing.Version, BuildType: "release", RuntimeMode: sysinfo.ModeContainer, Platform: "linux", Arch: "arm64"},
			})
			t.Cleanup(svc.Shutdown)
			var failure Error
			if _, err := svc.StartRollback(existing.ImageVersion); !errors.As(err, &failure) || failure.Code != "SYSTEM_ROLLBACK_SCHEMA_UNKNOWN" {
				t.Fatalf("rollback with unverified image schema: %v", err)
			}
			staged := filepath.Join(root, "next")
			if err := os.WriteFile(staged, []byte("v0.1.3"), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := installBinaryAtomic(svc.detectCapability(), staged, svc.installTarget("v0.1.3", 2)); err != nil {
				t.Fatal(err)
			}
			updated, ok := readActiveManifest(manifestPath)
			if !ok || updated.ImageDBSchemaVersion != 0 || updated.ImageSchemaSource != "" {
				t.Fatalf("unverified schema persisted: %+v", updated)
			}
			if targets := svc.CurrentStatus().RollbackVersions; len(targets) == 0 || targets[0].SchemaCompatibility != SchemaCompatibilityUnknown {
				t.Fatalf("expected unknown image compatibility: %+v", targets)
			}
		})
	}
}

func signTestRelease(t *testing.T, manifest []byte) []byte {
	t.Helper()
	key, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	original := ReleasePublicKey
	ReleasePublicKey = base64.StdEncoding.EncodeToString(key)
	t.Cleanup(func() { ReleasePublicKey = original })
	return ed25519.Sign(private, manifest)
}

func TestReleaseProofBindsBinaryToPlatformAndVersion(t *testing.T) {
	digest := strings.Repeat("a", 64)
	text := "# binary hoprism_0.2.0_linux_amd64.tar.gz " + digest + "\n"
	proof := &ReleaseProof{Checksums: text, Signature: signTestRelease(t, []byte(text))}
	if !proof.Permits("v0.2.0", "linux", "amd64", digest) {
		t.Fatal("valid signature rejected")
	}
	if proof.Permits("v0.2.1", "linux", "amd64", digest) || proof.Permits("v0.2.0", "linux", "arm64", digest) || proof.Permits("v0.2.0", "linux", "amd64", strings.Repeat("b", 64)) {
		t.Fatal("proof accepted an unrelated binary")
	}
	proof.Checksums += "\n"
	if proof.Permits("v0.2.0", "linux", "amd64", digest) {
		t.Fatal("changed manifest passed verification")
	}
}

func TestUpdateCapabilityRequiresPublicKeyAndSignedManifest(t *testing.T) {
	original := ReleasePublicKey
	t.Cleanup(func() { ReleasePublicKey = original })
	ReleasePublicKey = ""
	svc := NewService(Options{
		Enabled: true,
		Build:   sysinfo.Snapshot{Version: "v0.1.0", BuildType: "release", Platform: "linux", Arch: "amd64"},
	})
	defer svc.Shutdown()
	if capability := svc.detectCapability(); capability.supported || capability.unsupportedReasonCode != "RELEASE_KEY_MISSING" {
		t.Fatalf("unexpected capability: %+v", capability)
	}
	signTestRelease(t, nil)
	assets := []ReleaseAssetDescriptor{{Name: ArchiveName("v0.2.0", "linux", "amd64")}, {Name: "checksums.txt"}}
	if code, _, _, _ := svc.assetsUnsupportedReason(assets, "v0.2.0"); code != "RELEASE_SIGNATURE_MISSING" {
		t.Fatalf("unexpected reason: %q", code)
	}
	assets = append(assets, ReleaseAssetDescriptor{Name: "checksums.txt.sig"})
	if code, _, _, _ := svc.assetsUnsupportedReason(assets, "v0.2.0"); code != "" {
		t.Fatalf("complete assets rejected: %s", code)
	}
}
