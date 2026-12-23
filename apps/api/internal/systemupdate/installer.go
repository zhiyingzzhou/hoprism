package systemupdate

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"hoprism/internal/platform/fsutil"
)

type backupMetadata struct {
	Proof           *ReleaseProof `json:"proof,omitempty"`
	Version         string        `json:"version"`
	SHA256          string        `json:"sha256"`
	CreatedAt       string        `json:"createdAt"`
	SizeBytes       int64         `json:"sizeBytes"`
	DBSchemaVersion int           `json:"dbSchemaVersion,omitempty"`
}

// ChecksumForArchive locates and validates the SHA-256 hex digest for archiveName inside checksums.txt.
func ChecksumForArchive(archiveName string, checksumText []byte) (string, error) {
	scanner := bufio.NewScanner(bytes.NewReader(checksumText))
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		hash := strings.ToLower(strings.TrimSpace(fields[0]))
		name := strings.TrimPrefix(strings.TrimSpace(fields[len(fields)-1]), "*")
		name = filepath.Base(name)
		if name != archiveName {
			continue
		}
		if len(hash) != sha256.Size*2 {
			return "", fmt.Errorf("invalid checksum length for %s", archiveName)
		}
		if _, err := hex.DecodeString(hash); err != nil {
			return "", fmt.Errorf("invalid checksum encoding for %s", archiveName)
		}
		return hash, nil
	}
	if err := scanner.Err(); err != nil {
		return "", err
	}
	return "", fmt.Errorf("checksum for %s not found", archiveName)
}

// ExtractHoprismBinary unpacks the single hoprism executable from archivePath to targetPath.
func ExtractHoprismBinary(archivePath, targetPath string, maxBytes int64) error {
	f, err := os.Open(archivePath) // #nosec G304 -- the updater selects the archive inside its private staging directory.
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("open gzip archive: %w", err)
	}
	defer func() { _ = gz.Close() }()

	// Limit the entire tar stream, including headers and discarded entries.
	limited := &io.LimitedReader{R: gz, N: maxBytes + (16 << 20) + 1}
	tr := tar.NewReader(limited)
	found := false
	for {
		hdr, err := tr.Next()
		if limited.N == 0 {
			return errors.New("uncompressed release exceeds the size limit")
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("read tar archive: %w", err)
		}
		clean := filepath.Clean(hdr.Name)
		if filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
			return fmt.Errorf("unsafe archive path %q", hdr.Name)
		}
		if hdr.Typeflag != tar.TypeReg || filepath.Base(clean) != currentBinaryFileName {
			continue
		}
		if found {
			return errors.New("release archive contains multiple hoprism binaries")
		}
		out, err := os.OpenFile(targetPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600) // #nosec G304 -- fixed staging destination independent of the tar header.
		if err != nil {
			return err
		}
		if _, err := copyLimited(out, tr, maxBytes); err != nil {
			_ = out.Close()
			return err
		}
		if err := out.Chmod(0o755); err != nil {
			_ = out.Close()
			return err
		}
		if err := out.Sync(); err != nil {
			_ = out.Close()
			return err
		}
		if err := out.Close(); err != nil {
			return err
		}
		found = true
	}
	if !found {
		return errors.New("hoprism binary not found in release archive")
	}
	return nil
}

func copyLimited(w io.Writer, r io.Reader, maxBytes int64) (int64, error) {
	written, err := io.Copy(w, io.LimitReader(r, maxBytes+1))
	if err != nil {
		return written, err
	}
	if written > maxBytes {
		return written, errors.New("extracted binary exceeds size limit")
	}
	return written, nil
}

func backupBinaryFile(sourceBinary, backupDir, currentVersion string, dbSchemaVersion int, now time.Time) error {
	info, err := os.Lstat(sourceBinary)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("backup source must be a regular file")
	}
	if err := os.MkdirAll(backupDir, 0o700); err != nil {
		return err
	}

	safeVer := SafeBackupVersion(currentVersion)
	backupPath := filepath.Join(backupDir, "hoprism."+safeVer)
	metaPath := backupPath + ".json"

	if existing, statErr := os.Lstat(backupPath); statErr == nil {
		if !existing.Mode().IsRegular() {
			return errors.New("existing backup path is not a regular file")
		}
		if _, metaErr := os.Stat(metaPath); !errors.Is(metaErr, os.ErrNotExist) {
			return metaErr
		}
		digest, err := fileSHA256(backupPath)
		if err != nil {
			return err
		}
		currentDigest, err := fileSHA256(sourceBinary)
		if err != nil {
			return err
		}
		if currentDigest != digest {
			return nil
		}
		return writeBackupMeta(metaPath, backupMetadata{
			Version:         currentVersion,
			SHA256:          digest,
			CreatedAt:       existing.ModTime().UTC().Format(time.RFC3339),
			SizeBytes:       existing.Size(),
			DBSchemaVersion: dbSchemaVersion,
		})
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return statErr
	}

	digest, err := fileSHA256(sourceBinary)
	if err != nil {
		return err
	}

	tmpFile, err := os.CreateTemp(backupDir, ".hoprism-backup-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	_ = tmpFile.Close()
	defer func() { _ = os.Remove(tmpPath) }()

	if copyErr := copyFile(sourceBinary, tmpPath, 0o600); copyErr != nil {
		return fmt.Errorf("backup current binary: %w", copyErr)
	}
	if err := os.Rename(tmpPath, backupPath); err != nil {
		return fmt.Errorf("publish binary backup: %w", err)
	}
	if err := writeBackupMeta(metaPath, backupMetadata{
		Version:         currentVersion,
		SHA256:          digest,
		CreatedAt:       now.UTC().Format(time.RFC3339),
		SizeBytes:       info.Size(),
		DBSchemaVersion: dbSchemaVersion,
	}); err != nil {
		return err
	}
	pruneOldBackups(backupDir, maxKeptBackups)
	return nil
}

type installTarget struct {
	fetchCurrentProof func() (*ReleaseProof, error)
	proof             *ReleaseProof
	digest            string
	targetVersion     string
	currentVersion    string
	imageVersion      string
	imageSHA256       string
	imageSchema       int
	dbSchemaVersion   int
	versionedCurrent  bool
	now               time.Time
}

type partialInstallError struct {
	err error
}

func (e partialInstallError) Error() string {
	return e.err.Error()
}

func (e partialInstallError) Unwrap() error {
	return e.err
}

func (manifest ActiveManifest) imageSchema(version, digest string) int {
	if manifest.ImageSchemaSource != InitCapRunningImage || manifest.ImageDBSchemaVersion <= 0 ||
		manifest.ImageVersion != version || !strings.EqualFold(manifest.ImageSHA256, digest) ||
		!validImageIdentity(version, digest) {
		return 0
	}
	return manifest.ImageDBSchemaVersion
}

func validImageIdentity(version, digest string) bool {
	decoded, err := hex.DecodeString(digest)
	return version != "" && err == nil && len(decoded) == sha256.Size
}

func (spec installTarget) manifest(existing ActiveManifest, binary, digest string) ActiveManifest {
	manifest := ActiveManifest{
		Proof:        spec.proof,
		Version:      spec.targetVersion,
		Binary:       binary,
		ImageVersion: spec.imageVersion,
		ImageSHA256:  spec.imageSHA256,
		SHA256:       digest,
		UpdatedAt:    spec.now.UTC().Format(time.RFC3339),
	}
	schema := existing.imageSchema(spec.imageVersion, spec.imageSHA256)
	if spec.imageSchema > 0 && validImageIdentity(spec.imageVersion, spec.imageSHA256) {
		schema = spec.imageSchema
	}
	if schema > 0 {
		manifest.ImageSchemaSource = InitCapRunningImage
		manifest.ImageDBSchemaVersion = schema
	}
	return manifest
}

func resolveContainerBackupSource(capInfo capability, hasExisting bool, existing ActiveManifest) string {
	if hasExisting && strings.TrimSpace(existing.Binary) != "" {
		currentDir := filepath.Clean(filepath.Dir(capInfo.binaryPath))
		candidate := filepath.Clean(strings.TrimSpace(existing.Binary))
		if filepath.IsAbs(candidate) && filepath.Dir(candidate) == currentDir {
			if info, err := os.Lstat(candidate); err == nil && info.Mode().IsRegular() {
				return candidate
			}
		}
	}
	return capInfo.binaryPath
}

func cleanupStaleCurrentBinaries(currentDir, keepPath string) {
	entries, err := os.ReadDir(currentDir)
	if err != nil {
		return
	}
	cleanKeep := filepath.Clean(keepPath)
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || (!strings.HasPrefix(name, "hoprism") && !strings.HasPrefix(name, ".hoprism-prev-")) {
			continue
		}
		full := filepath.Clean(filepath.Join(currentDir, name))
		if cleanKeep != "" && full == cleanKeep {
			continue
		}
		_ = os.Remove(full)
	}
}

func stageTempExecutable(newBinaryPath, dir, pattern string) (string, error) {
	stageFile, err := os.CreateTemp(dir, pattern)
	if err != nil {
		return "", err
	}
	stagePath := stageFile.Name()
	_ = stageFile.Close()
	if err := os.Rename(newBinaryPath, stagePath); err != nil {
		if copyErr := copyExecutableFile(newBinaryPath, stagePath); copyErr != nil {
			_ = os.Remove(stagePath)
			return "", fmt.Errorf("stage replacement binary: %w", copyErr)
		}
	}
	if err := os.Chmod(stagePath, 0o755); err != nil { // #nosec G302 -- executable replacement, not a credentials file.
		_ = os.Remove(stagePath)
		return "", err
	}
	staged, err := os.OpenFile(stagePath, os.O_RDWR, 0) // #nosec G304 -- path returned by CreateTemp above.
	if err == nil {
		err = errors.Join(staged.Sync(), staged.Close())
	}
	if err != nil {
		_ = os.Remove(stagePath)
		return "", err
	}
	return stagePath, nil
}

// Native installations have no active manifest. Key their proof by the executable
// digest so a failed replacement cannot invalidate the running version's proof.
func nativeProofPath(dir, digest string) string {
	return filepath.Join(dir, "proof-"+digest+".json")
}

func attachBackupProof(dir string, spec installTarget, proof *ReleaseProof) error {
	version := spec.currentVersion
	path := filepath.Join(dir, "hoprism."+SafeBackupVersion(version)+".json")
	meta, ok := readBackupMeta(path)
	if !ok || meta.Version != version || !validImageIdentity(version, meta.SHA256) {
		return nil
	}
	if meta.Proof.Permits(version, runtime.GOOS, runtime.GOARCH, meta.SHA256) {
		return nil
	}
	if proof == nil {
		active, _ := readBackupMeta(nativeProofPath(dir, meta.SHA256))
		proof = active.Proof
	}
	if !proof.Permits(version, runtime.GOOS, runtime.GOARCH, meta.SHA256) {
		if spec.fetchCurrentProof == nil {
			return nil
		}
		recovered, err := spec.fetchCurrentProof()
		if err != nil || !recovered.Permits(version, runtime.GOOS, runtime.GOARCH, meta.SHA256) {
			return err
		}
		proof = recovered
	}
	meta.Proof = proof
	return writeBackupMeta(path, meta)
}

func installBinaryAtomic(capInfo capability, newBinaryPath string, spec installTarget) error {
	if !filepath.IsAbs(capInfo.binaryPath) || !filepath.IsAbs(capInfo.backupDir) {
		return errors.New("self-update paths must be absolute")
	}

	if capInfo.deployment == DeploymentContainer {
		return installContainerBinary(capInfo, newBinaryPath, spec, fsutil.SyncDir)
	}

	info, err := os.Lstat(capInfo.binaryPath)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("target binary must be a regular file, not a symlink or directory")
	}
	if err := backupBinaryFile(capInfo.binaryPath, capInfo.backupDir, spec.currentVersion, spec.dbSchemaVersion, spec.now); err != nil {
		return err
	}

	if err := attachBackupProof(capInfo.backupDir, spec, nil); err != nil {
		return err
	}
	stagePath, err := stageTempExecutable(newBinaryPath, filepath.Dir(capInfo.binaryPath), ".hoprism-stage-*.tmp")
	if err != nil {
		return err
	}
	if spec.digest != "" {
		if actual, err := fileSHA256(stagePath); err != nil || actual != spec.digest {
			_ = os.Remove(stagePath)
			return errors.New("staged executable changed before install")
		}
	}
	if spec.proof != nil {
		if err := writeBackupMeta(nativeProofPath(capInfo.backupDir, spec.digest), backupMetadata{
			Version: spec.targetVersion,
			SHA256:  spec.digest,
			Proof:   spec.proof,
		}); err != nil {
			_ = os.Remove(stagePath)
			return err
		}
	}
	if err := os.Rename(stagePath, capInfo.binaryPath); err != nil {
		_ = os.Remove(stagePath)
		return fmt.Errorf("replace binary: %w", err)
	}
	if err := fsutil.SyncDir(filepath.Dir(capInfo.binaryPath)); err != nil {
		return partialInstallError{err: err}
	}
	return nil
}

func installContainerBinary(capInfo capability, newBinaryPath string, spec installTarget, syncDirectory func(string) error) error {
	if !filepath.IsAbs(capInfo.runtimeDir) {
		return errors.New("runtime directory is unavailable")
	}
	currentDir := filepath.Dir(capInfo.binaryPath)
	if err := os.MkdirAll(currentDir, 0o750); err != nil {
		return err
	}
	manifestPath := filepath.Join(capInfo.runtimeDir, activeManifestName)
	existing, hasExisting := readActiveManifest(manifestPath)
	if !hasExisting || existing.Version == spec.currentVersion {
		source := resolveContainerBackupSource(capInfo, hasExisting, existing)
		if _, err := os.Lstat(source); err == nil {
			if err := backupBinaryFile(source, capInfo.backupDir, spec.currentVersion, spec.dbSchemaVersion, spec.now); err != nil {
				return err
			}
			if err := attachBackupProof(capInfo.backupDir, spec, existing.Proof); err != nil {
				return err
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	stage, err := stageTempExecutable(newBinaryPath, currentDir, ".hoprism-stage-*.tmp")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(stage) }()
	digest, err := fileSHA256(stage)
	if err != nil {
		return err
	}
	if spec.digest != "" && digest != spec.digest {
		return errors.New("staged executable changed before install")
	}
	target := capInfo.binaryPath
	var previous string
	if spec.versionedCurrent {
		target = filepath.Join(currentDir, "hoprism."+SafeBackupVersion(spec.targetVersion)+"."+digest)
	} else {
		previous, err = preserveLegacyBinary(target)
		if err != nil {
			return err
		}
	}
	if err := os.Rename(stage, target); err != nil {
		if previous != "" {
			_ = os.Remove(previous)
		}
		return fmt.Errorf("publish staged binary: %w", err)
	}
	err = syncDirectory(currentDir)
	if err == nil {
		err = replaceActiveManifest(manifestPath, spec.manifest(existing, target, digest))
	}
	if err != nil {
		if spec.versionedCurrent && hasExisting && filepath.Clean(existing.Binary) == target {
			return err
		}
		var restoreErr error
		if previous != "" {
			restoreErr = os.Rename(previous, target)
		} else {
			restoreErr = os.Remove(target)
		}
		if restoreErr == nil {
			restoreErr = syncDirectory(currentDir)
		}
		if restoreErr != nil {
			return partialInstallError{err: errors.Join(err, restoreErr)}
		}
		return err
	}
	if err := syncDirectory(capInfo.runtimeDir); err != nil {
		return partialInstallError{err: fmt.Errorf("sync active manifest: %w", err)}
	}
	cleanupStaleCurrentBinaries(currentDir, target)
	return nil
}

func preserveLegacyBinary(target string) (string, error) {
	info, err := os.Lstat(target)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("runtime binary must be a regular file")
	}
	previous, err := os.CreateTemp(filepath.Dir(target), ".hoprism-prev-*.tmp")
	if err != nil {
		return "", err
	}
	path := previous.Name()
	err = previous.Close()
	if err == nil {
		err = copyExecutableFile(target, path)
	}
	if err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return path, nil
}

func rollbackToVersion(capInfo capability, target RollbackVersion, spec installTarget) error {
	if capInfo.deployment == DeploymentContainer && target.Source == RollbackSourceImage {
		if capInfo.runtimeDir == "" {
			return errors.New("runtime directory is unavailable")
		}
		manifestPath := filepath.Join(capInfo.runtimeDir, activeManifestName)
		if err := os.Remove(manifestPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("remove active manifest: %w", err)
		}
		if err := fsutil.SyncDir(capInfo.runtimeDir); err != nil {
			return classifyInstallError(partialInstallError{err: err}, true)
		}
		cleanupStaleCurrentBinaries(filepath.Join(capInfo.runtimeDir, currentDirName), "")
		return nil
	}

	backupPath := filepath.Join(capInfo.backupDir, "hoprism."+SafeBackupVersion(target.Version))
	info, err := os.Lstat(backupPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Error{Kind: ErrRollbackNotFound, Code: "SYSTEM_ROLLBACK_NOT_FOUND", Message: "所选回滚版本备份不存在", EnMessage: "Selected rollback backup does not exist."}
		}
		return err
	}
	if !info.Mode().IsRegular() {
		return Error{Kind: ErrRollbackNotFound, Code: "SYSTEM_ROLLBACK_INVALID", Message: "回滚备份文件无效", EnMessage: "Rollback backup file is invalid."}
	}
	if strings.TrimSpace(target.SHA256) == "" {
		return Error{Kind: ErrRollbackNotFound, Code: "SYSTEM_ROLLBACK_CORRUPT", Message: "回滚备份缺少 SHA-256 校验摘要", EnMessage: "Rollback backup is missing a SHA-256 checksum."}
	}
	actual, sumErr := fileSHA256(backupPath)
	if sumErr != nil {
		return sumErr
	}
	if !strings.EqualFold(actual, target.SHA256) {
		return Error{Kind: ErrRollbackNotFound, Code: "SYSTEM_ROLLBACK_CORRUPT", Message: "回滚备份 SHA-256 校验失败", EnMessage: "Rollback backup failed SHA-256 verification."}
	}

	if err := os.MkdirAll(filepath.Dir(capInfo.binaryPath), 0o750); err != nil {
		return err
	}
	stageFile, err := os.CreateTemp(filepath.Dir(capInfo.binaryPath), ".hoprism-rollback-*.tmp")
	if err != nil {
		return err
	}
	stagePath := stageFile.Name()
	_ = stageFile.Close()
	defer func() { _ = os.Remove(stagePath) }()
	if err := copyExecutableFile(backupPath, stagePath); err != nil {
		return classifyInstallError(fmt.Errorf("stage rollback binary: %w", err), true)
	}
	spec.targetVersion = target.Version
	spec.digest = actual
	meta, _ := readBackupMeta(backupPath + ".json")
	spec.proof = meta.Proof
	if !spec.proof.Permits(target.Version, runtime.GOOS, runtime.GOARCH, actual) {
		return Error{Code: "SYSTEM_ROLLBACK_CORRUPT", Message: "回滚备份签名校验失败", EnMessage: "Rollback signature verification failed."}
	}
	if err := installBinaryAtomic(capInfo, stagePath, spec); err != nil {
		return classifyInstallError(err, true)
	}
	return nil
}

func classifyInstallError(err error, isRollback bool) error {
	if err == nil {
		return nil
	}
	var sysErr Error
	if errors.As(err, &sysErr) {
		return err
	}
	var partialErr partialInstallError
	if errors.As(err, &partialErr) {
		if isRollback {
			return Error{
				Code:      "ROLLBACK_INSTALL_PARTIAL_FAILURE",
				Message:   "回滚已改动磁盘上的文件。当前进程仍在运行，请在重启前核对下次启动的版本和文件校验和。",
				EnMessage: "Rollback changed files on disk. Hoprism is still running. Verify the selected version and checksum before restarting.",
			}
		}
		return Error{
			Code:      "UPDATE_INSTALL_PARTIAL_FAILURE",
			Message:   "更新已改动磁盘上的文件。当前进程仍在运行，请在重启前核对下次启动的版本和文件校验和。",
			EnMessage: "The update changed files on disk. Hoprism is still running. Verify the selected version and checksum before restarting.",
		}
	}
	if errors.Is(err, os.ErrPermission) {
		return Error{
			Code:      "UPDATE_INSTALL_PERMISSION_DENIED",
			Message:   "更新目标目录或备份目录缺少写入权限，请检查文件权限",
			EnMessage: "Permission denied while writing the update binary or backup directory.",
		}
	}
	if isRollback {
		return Error{
			Code:      "ROLLBACK_INSTALL_FAILED",
			Message:   "替换回滚程序文件失败，当前版本未改变",
			EnMessage: "Failed to replace the binary during rollback; the active binary was not modified.",
		}
	}
	return Error{
		Code:      "UPDATE_INSTALL_FAILED",
		Message:   "写入并替换新版本程序文件失败，当前版本未改变",
		EnMessage: "Failed to stage and replace the updated binary; the active binary was not modified.",
	}
}

func evaluateSchemaCompatibility(targetSchema, liveSchema int) (string, *bool) {
	if targetSchema <= 0 || liveSchema <= 0 {
		return SchemaCompatibilityUnknown, nil
	}
	compat := targetSchema >= liveSchema
	if compat {
		return SchemaCompatibilityCompatible, &compat
	}
	return SchemaCompatibilityIncompatible, &compat
}

func listRollbackCandidates(capInfo capability, currentVersion, imageVersion, imageSHA256, imageBuildTime string, liveDBSchemaVersion int) []RollbackVersion {
	out := make([]RollbackVersion, 0)
	seen := make(map[string]struct{})

	if capInfo.deployment == DeploymentContainer && capInfo.runtimeDir != "" && imageVersion != "" && imageVersion != currentVersion {
		manifestPath := filepath.Join(capInfo.runtimeDir, activeManifestName)
		if _, err := os.Stat(manifestPath); err == nil {
			seen[imageVersion] = struct{}{}
			cand := RollbackVersion{
				Version:             imageVersion,
				Source:              RollbackSourceImage,
				CreatedAt:           imageBuildTime,
				SchemaCompatibility: SchemaCompatibilityUnknown,
			}
			if manifest, ok := readActiveManifest(manifestPath); ok {
				cand.DBSchemaVersion = manifest.imageSchema(imageVersion, imageSHA256)
				cand.SchemaCompatibility, cand.SchemaCompatible = evaluateSchemaCompatibility(cand.DBSchemaVersion, liveDBSchemaVersion)
			}
			out = append(out, cand)
		}
	}

	if capInfo.backupDir != "" {
		entries, err := os.ReadDir(capInfo.backupDir)
		if err == nil {
			backups := make([]RollbackVersion, 0)
			for _, entry := range entries {
				name := entry.Name()
				if entry.IsDir() || !strings.HasPrefix(name, "hoprism.") || strings.HasSuffix(name, ".json") {
					continue
				}
				fullPath := filepath.Join(capInfo.backupDir, name)
				info, statErr := os.Lstat(fullPath)
				if statErr != nil || !info.Mode().IsRegular() {
					continue
				}
				ver := strings.TrimPrefix(name, "hoprism.")
				createdAt := info.ModTime().UTC().Format(time.RFC3339)
				sizeBytes := info.Size()
				meta, ok := readBackupMeta(fullPath + ".json")
				if !ok || SafeBackupVersion(meta.Version) != ver || !meta.Proof.Permits(meta.Version, runtime.GOOS, runtime.GOARCH, meta.SHA256) {
					continue
				}
				ver = meta.Version
				if meta.CreatedAt != "" {
					createdAt = meta.CreatedAt
				}
				if meta.SizeBytes > 0 {
					sizeBytes = meta.SizeBytes
				}
				if ver == "" || ver == currentVersion {
					continue
				}
				if _, dup := seen[ver]; dup {
					continue
				}
				seen[ver] = struct{}{}
				compatStatus, compatBool := evaluateSchemaCompatibility(meta.DBSchemaVersion, liveDBSchemaVersion)
				cand := RollbackVersion{
					Version:             ver,
					Source:              RollbackSourceBackup,
					CreatedAt:           createdAt,
					SizeBytes:           sizeBytes,
					SHA256:              meta.SHA256,
					DBSchemaVersion:     meta.DBSchemaVersion,
					SchemaCompatible:    compatBool,
					SchemaCompatibility: compatStatus,
				}
				backups = append(backups, cand)
			}
			sort.Slice(backups, func(i, j int) bool {
				if backups[i].CreatedAt != backups[j].CreatedAt {
					return backups[i].CreatedAt > backups[j].CreatedAt
				}
				_, pi, oki := ParseVersion(backups[i].Version)
				_, pj, okj := ParseVersion(backups[j].Version)
				if oki && okj {
					return Compare(pi, pj) > 0
				}
				return backups[i].Version > backups[j].Version
			})
			out = append(out, backups...)
		}
	}
	return out
}

func pruneOldBackups(backupDir string, keep int) {
	if keep <= 0 {
		return
	}
	entries, err := os.ReadDir(backupDir)
	if err != nil {
		return
	}
	type item struct {
		path      string
		createdAt time.Time
	}
	var items []item
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasPrefix(name, "hoprism.") || strings.HasSuffix(name, ".json") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		fullPath := filepath.Join(backupDir, name)
		createdAt := info.ModTime().UTC()
		if meta, ok := readBackupMeta(fullPath + ".json"); ok && meta.CreatedAt != "" {
			if parsed, parseErr := time.Parse(time.RFC3339, meta.CreatedAt); parseErr == nil {
				createdAt = parsed
			}
		}
		items = append(items, item{
			path:      fullPath,
			createdAt: createdAt,
		})
	}
	if len(items) <= keep {
		return
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].createdAt.After(items[j].createdAt)
	})
	for _, stale := range items[keep:] {
		_ = os.Remove(stale.path)
		_ = os.Remove(stale.path + ".json")
	}
	// Clean orphaned native proof manifests no longer referenced by any remaining backup.
	keptDigests := make(map[string]struct{}, len(items))
	if len(items) > keep {
		items = items[:keep]
	}
	for _, item := range items {
		if meta, ok := readBackupMeta(item.path + ".json"); ok && meta.SHA256 != "" {
			keptDigests[strings.ToLower(meta.SHA256)] = struct{}{}
		}
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasPrefix(name, "proof-") || !strings.HasSuffix(name, ".json") {
			continue
		}
		digest := strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(name, "proof-"), ".json"))
		if _, alive := keptDigests[digest]; !alive {
			_ = os.Remove(filepath.Join(backupDir, name))
		}
	}
}

func cleanStaleStagingFiles(dirs ...string) {
	seen := make(map[string]struct{}, len(dirs))
	for _, dir := range dirs {
		dir = strings.TrimSpace(dir)
		if dir == "" {
			continue
		}
		if _, ok := seen[dir]; ok {
			continue
		}
		seen[dir] = struct{}{}
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			name := entry.Name()
			if entry.IsDir() && strings.HasPrefix(name, ".hoprism-update-") {
				_ = os.RemoveAll(filepath.Join(dir, name))
			} else if !entry.IsDir() && (strings.HasPrefix(name, ".hoprism-stage-") || strings.HasPrefix(name, ".hoprism-rollback-") || strings.HasPrefix(name, ".hoprism-backup-") || name == ".hoprism-stage.tmp" || name == ".hoprism-rollback.tmp") {
				_ = os.Remove(filepath.Join(dir, name))
			}
		}
	}
}

func writeBackupMeta(path string, meta backupMetadata) error {
	raw, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	return writeAtomicFile(path, raw, 0o600)
}

func readBackupMeta(path string) (backupMetadata, bool) {
	raw, err := os.ReadFile(path) // #nosec G304 -- metadata paths are built from the local backup directory and safe version names.
	if err != nil {
		return backupMetadata{}, false
	}
	var meta backupMetadata
	if err := json.Unmarshal(raw, &meta); err != nil {
		return backupMetadata{}, false
	}
	return meta, true
}

func readActiveManifest(path string) (ActiveManifest, bool) {
	raw, err := os.ReadFile(path) // #nosec G304 -- fixed manifest name in the configured runtime directory.
	if err != nil {
		return ActiveManifest{}, false
	}
	var manifest ActiveManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return ActiveManifest{}, false
	}
	return manifest, true
}

func replaceActiveManifest(path string, manifest ActiveManifest) error {
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	return fsutil.ReplaceAtomic(path, raw, 0o700, 0o600)
}

func writeAtomicFile(targetPath string, data []byte, perm os.FileMode) error {
	return fsutil.WriteAtomic(targetPath, data, 0o700, perm)
}

func copyExecutableFile(srcPath, dstPath string) error {
	return copyFile(srcPath, dstPath, 0o755)
}

func copyFile(srcPath, dstPath string, mode os.FileMode) error {
	src, err := os.Open(srcPath) // #nosec G304 -- local executable or validated backup path.
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()

	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode) // #nosec G304 -- updater-owned staging path.
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		return err
	}
	if err := dst.Chmod(mode); err != nil {
		_ = dst.Close()
		return err
	}
	if err := dst.Sync(); err != nil {
		_ = dst.Close()
		return err
	}
	return dst.Close()
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path) // #nosec G304 -- local executable, staging file or validated backup.
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
