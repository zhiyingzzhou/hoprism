package systemupdate

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"hoprism/internal/platform/logging"
	"hoprism/internal/sysinfo"
)

// Options configures the self-update service from runtime configuration and environment.
type Options struct {
	Enabled                bool
	DisableCheck           bool
	Supervised             *bool
	Repo                   string
	FeedURL                string
	CheckProxy             func(context.Context) *url.URL
	RuntimeDir             string
	BackupDir              string
	BinaryPath             string
	WebDir                 string
	ImageVersion           string
	ImageSHA256            string
	InitCaps               string
	Build                  sysinfo.Snapshot
	Client                 ReleaseClient
	OnRestart              func()
	Exit                   func(int)
	RestartWait            time.Duration
	CurrentDBSchemaVersion func() int
	SupportedDBSchema      int
}

type versionCache struct {
	info      *VersionInfo
	release   *fetchedRelease
	checkedAt time.Time
	expires   time.Time
}

type attemptFailure struct {
	attemptedAt time.Time
	err         error
	code        string
	params      map[string]string
	warning     string
	warningEn   string
}

type fetchedRelease struct {
	dto    *ReleaseInfo
	assets []ReleaseAssetDescriptor
}

// Service manages Hoprism release checks, single-flight updates, rollbacks, and restarts.
type Service struct {
	opts             Options
	build            sysinfo.Snapshot
	imageVersion     string
	imageSHA256      string
	runningImage     bool
	versionedCurrent bool
	client           ReleaseClient
	now              func() time.Time
	onRestart        func()
	exit             func(int)
	restartWait      time.Duration
	operationTimeout time.Duration
	cacheTTL         time.Duration
	negCacheTTL      time.Duration

	cacheMu     sync.Mutex
	cache       *versionCache
	lastFailure *attemptFailure
	checkGroup  singleflight.Group

	opMu             sync.RWMutex
	operation        *Operation
	statePath        string
	shuttingDown     bool
	restartScheduled bool

	rootCtx    context.Context
	rootCancel context.CancelFunc
	opWG       sync.WaitGroup
	shutdownCh chan struct{}
	shutOnce   sync.Once
}

// NewService constructs a Service for the given options.
func NewService(opts Options) *Service {
	build := opts.Build
	if build.Version == "" {
		build = sysinfo.Collect()
	}
	imageVer := strings.TrimSpace(opts.ImageVersion)
	if imageVer == "" {
		imageVer = strings.TrimSpace(os.Getenv("HOPRISM_IMAGE_VERSION"))
	}
	if imageVer == "" && build.RuntimeMode == sysinfo.ModeContainer {
		imageVer = build.Version
	}
	imageSHA := strings.TrimSpace(opts.ImageSHA256)
	if imageSHA == "" {
		imageSHA = strings.TrimSpace(os.Getenv("HOPRISM_IMAGE_SHA256"))
	}
	initCaps := strings.TrimSpace(opts.InitCaps)
	if initCaps == "" {
		initCaps = strings.TrimSpace(os.Getenv("HOPRISM_INIT_CAPS"))
	}

	client := opts.Client
	if client == nil {
		client = NewHTTPReleaseClient(opts.Repo, opts.FeedURL, "Hoprism/"+build.Version)
	}
	exitFn := opts.Exit
	if exitFn == nil {
		exitFn = os.Exit
	}
	restartWait := opts.RestartWait
	if restartWait <= 0 {
		restartWait = defaultRestartWait
	}

	rootCtx, rootCancel := context.WithCancel(context.Background())
	return &Service{
		opts:             opts,
		build:            build,
		imageVersion:     imageVer,
		imageSHA256:      imageSHA,
		runningImage:     hasInitCap(initCaps, InitCapRunningImage),
		versionedCurrent: hasInitCap(initCaps, InitCapVersionedCurrent),
		client:           client,
		now:              time.Now,
		onRestart:        opts.OnRestart,
		exit:             exitFn,
		restartWait:      restartWait,
		operationTimeout: defaultOperationTimeout,
		cacheTTL:         defaultCacheTTL,
		negCacheTTL:      defaultNegCacheTTL,
		rootCtx:          rootCtx,
		rootCancel:       rootCancel,
		shutdownCh:       make(chan struct{}),
	}
}

// CheckVersion returns current build metadata, capability, and latest release comparison.
func (s *Service) CheckVersion(ctx context.Context, force bool) (*VersionInfo, error) {
	if s.opts.DisableCheck {
		resp := s.baseVersionInfo()
		resp.CheckSucceeded = false
		resp.WarningCode = "CHECK_DISABLED"
		resp.Warning = "已禁用版本更新检查（HOPRISM_SELF_UPDATE_CHECK_ENABLED=false）"
		resp.WarningEn = "Release update checks are disabled (HOPRISM_SELF_UPDATE_CHECK_ENABLED=false)."
		return resp, nil
	}
	if !force {
		if cached := s.cachedOrNegativeVersion(); cached != nil {
			return cached, nil
		}
	}

	ch := s.checkGroup.DoChan("check", func() (any, error) {
		if !force {
			if cached := s.cachedOrNegativeVersion(); cached != nil {
				return cached, nil
			}
		}

		resp := s.baseVersionInfo()
		fetchCtx, cancel := context.WithTimeout(s.rootCtx, defaultCheckTimeout)
		defer cancel()
		release, err := s.fetchTargetRelease(fetchCtx, false)
		if err != nil {
			s.recordCheckError(err)
			return s.synthesizedFailureVersion(), nil
		}
		s.clearCheckError()
		resp.CheckSucceeded = true
		resp.LastCheckedAt = s.now().UTC().Format(time.RFC3339)
		if release == nil {
			s.storeVersion(resp, nil)
			return cloneVersionInfo(resp, false), nil
		}

		resp.ReleaseInfo = release.dto
		resp.LatestVersion = release.dto.Version
		resp.HasUpdate = s.isTargetVersionNewer(release.dto.Version)
		if resp.HasUpdate && resp.UpdateSupported {
			if code, params, reason, reasonEn := s.assetsUnsupportedReason(release.assets, release.dto.Version); code != "" {
				resp.UpdateSupported = false
				resp.UnsupportedReasonCode = code
				resp.UnsupportedReasonParams = params
				resp.UnsupportedReason = reason
				resp.UnsupportedReasonEn = reasonEn
			}
		}
		s.storeVersion(resp, release)
		return cloneVersionInfo(resp, false), nil
	})

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case res := <-ch:
		if res.Err != nil {
			return nil, res.Err
		}
		return cloneVersionInfoPreservingFlags(res.Val.(*VersionInfo)), nil
	}
}

func (s *Service) fetchReleaseProof(ctx context.Context, checksumAsset, signatureAsset ReleaseAssetDescriptor) (*ReleaseProof, error) {
	checksumBytes, err := s.client.FetchText(ctx, checksumAsset.BrowserDownloadURL, maxChecksumBytes)
	if err != nil {
		return nil, Error{
			Code:      "UPDATE_CHECKSUM_DOWNLOAD_FAILED",
			Message:   "下载 checksums.txt 校验文件失败，请稍后重试",
			EnMessage: "Failed to download checksums.txt verification file; please retry.",
		}
	}
	if int64(len(checksumBytes)) > maxChecksumBytes {
		return nil, Error{
			Code:      "UPDATE_CHECKSUM_INVALID",
			Message:   "checksums.txt 校验文件超出大小限制，已中止安装",
			EnMessage: "checksums.txt exceeds the allowed size limit; installation aborted.",
		}
	}
	signature, signatureErr := s.client.FetchText(ctx, signatureAsset.BrowserDownloadURL, 64)
	proof := &ReleaseProof{Checksums: string(checksumBytes), Signature: signature}
	if signatureErr != nil || !proof.authentic() {
		return nil, Error{Code: "UPDATE_SIGNATURE_INVALID", Message: "更新签名缺失或无效，已中止安装。", EnMessage: "The release signature is missing or invalid. Installation stopped."}
	}
	return proof, nil
}

// A manually installed release has no local proof until its first update.
func (s *Service) currentReleaseProof(ctx context.Context) *ReleaseProof {
	version, _, ok := ParseVersion(s.build.Version)
	if !ok {
		return nil
	}
	probeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	assets := s.client.ProbeReleaseAssets(probeCtx, version, version)
	_, checksum, signature := s.findAssets(assets, version)
	if checksum == nil || signature == nil {
		return nil
	}
	proof, _ := s.fetchReleaseProof(probeCtx, *checksum, *signature)
	return proof
}

func (s *Service) performUpdate(
	ctx context.Context,
	capInfo capability,
	release *fetchedRelease,
	advance func(stage, targetVersion string) error,
	onProgress func(downloaded, total int64),
) (string, error) {
	var err error
	if release == nil || len(release.assets) == 0 {
		release, err = s.fetchTargetRelease(ctx, true)
	}
	if err != nil {
		return "", err
	}
	if release == nil || !s.isTargetVersionNewer(release.dto.Version) {
		return "", Error{
			Kind:      ErrNoUpdate,
			Code:      "SYSTEM_UPDATE_NO_UPDATE",
			Message:   "当前已是最新版本，无需更新",
			EnMessage: "Already running the latest version; no update available.",
		}
	}

	archiveAsset, checksumAsset, signatureAsset, err := s.selectAssets(release.assets, release.dto.Version)
	if err != nil {
		return "", err
	}
	if err := advance(StageDownloading, release.dto.Version); err != nil {
		return "", err
	}

	proof, err := s.fetchReleaseProof(ctx, checksumAsset, signatureAsset)
	if err != nil {
		return "", err
	}
	expectedSum, err := ChecksumForArchive(archiveAsset.Name, []byte(proof.Checksums))
	if err != nil {
		return "", Error{
			Code:      "UPDATE_CHECKSUM_INVALID",
			Message:   fmt.Sprintf("未能从校验清单中解析 %s 的 SHA-256 摘要，已中止安装", archiveAsset.Name),
			EnMessage: fmt.Sprintf("Could not parse the SHA-256 entry for %s from checksums.txt; installation aborted.", archiveAsset.Name),
			Params:    map[string]string{"asset": archiveAsset.Name},
		}
	}

	stagingRoot := filepath.Dir(capInfo.binaryPath)
	if err := os.MkdirAll(stagingRoot, 0o750); err != nil {
		return "", classifyInstallError(err, false)
	}
	tempDir, err := os.MkdirTemp(stagingRoot, ".hoprism-update-*")
	if err != nil {
		return "", classifyInstallError(err, false)
	}
	defer func() { _ = os.RemoveAll(tempDir) }()

	archivePath := filepath.Join(tempDir, archiveAsset.Name)
	actualSum, err := s.client.DownloadFile(ctx, archiveAsset.BrowserDownloadURL, archivePath, archiveAsset.Size, maxArchiveBytes, onProgress)
	if err != nil {
		return "", Error{
			Code:      "UPDATE_ARCHIVE_DOWNLOAD_FAILED",
			Message:   fmt.Sprintf("下载安装包 %s 失败，当前版本未改变", archiveAsset.Name),
			EnMessage: fmt.Sprintf("Failed to download release archive %s; the active version was not modified.", archiveAsset.Name),
			Params:    map[string]string{"asset": archiveAsset.Name},
		}
	}
	if err := advance(StageVerifying, release.dto.Version); err != nil {
		return "", err
	}
	if !strings.EqualFold(actualSum, expectedSum) {
		return "", Error{
			Code:      "UPDATE_CHECKSUM_MISMATCH",
			Message:   fmt.Sprintf("安装包 %s 的 SHA-256 校验和不匹配，已停止安装，当前版本未被替换", archiveAsset.Name),
			EnMessage: fmt.Sprintf("Downloaded archive %s failed SHA-256 verification; installation stopped and the active binary was not replaced.", archiveAsset.Name),
			Params:    map[string]string{"asset": archiveAsset.Name},
		}
	}

	newBinaryPath := filepath.Join(tempDir, "hoprism.new")
	if err := ExtractHoprismBinary(archivePath, newBinaryPath, maxArchiveBytes); err != nil {
		return "", Error{
			Code:      "UPDATE_ARCHIVE_EXTRACT_FAILED",
			Message:   fmt.Sprintf("解压或读取安装包 %s 中的可执行文件失败，当前版本未改变", archiveAsset.Name),
			EnMessage: fmt.Sprintf("Failed to extract the Hoprism binary from %s; the active version was not modified.", archiveAsset.Name),
			Params:    map[string]string{"asset": archiveAsset.Name},
		}
	}
	if err := advance(StageInstalling, release.dto.Version); err != nil {
		return "", err
	}
	digest, err := fileSHA256(newBinaryPath)
	if err != nil || !proof.Permits(release.dto.Version, s.build.Platform, s.build.Arch, digest) {
		return "", Error{Code: "UPDATE_SIGNATURE_INVALID", Message: "更新程序与签名清单不符，已中止安装。", EnMessage: "The executable does not match the signed release manifest."}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	spec := s.installTarget(release.dto.Version, s.currentDBSchemaVersion())
	spec.proof = proof
	spec.digest = digest
	if capInfo.deployment == DeploymentNative {
		spec.fetchCurrentProof = func() (*ReleaseProof, error) {
			proof := s.currentReleaseProof(ctx)
			return proof, ctx.Err()
		}
	}
	if err := installBinaryAtomic(capInfo, newBinaryPath, spec); err != nil {
		return "", classifyInstallError(err, false)
	}
	return release.dto.Version, nil
}

func (s *Service) installTarget(version string, liveSchema int) installTarget {
	imageSchema := 0
	if s.runningImage && s.build.Version == s.imageVersion {
		imageSchema = s.opts.SupportedDBSchema
	}
	return installTarget{
		targetVersion:    version,
		currentVersion:   s.build.Version,
		imageVersion:     s.imageVersion,
		imageSHA256:      s.imageSHA256,
		imageSchema:      imageSchema,
		dbSchemaVersion:  liveSchema,
		versionedCurrent: s.versionedCurrent,
		now:              s.now(),
	}
}

func hasInitCap(rawCaps, want string) bool {
	for _, token := range strings.FieldsFunc(rawCaps, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\t'
	}) {
		if strings.EqualFold(strings.TrimSpace(token), want) {
			return true
		}
	}
	return false
}

func (s *Service) currentDBSchemaVersion() int {
	if s != nil && s.opts.CurrentDBSchemaVersion != nil {
		return s.opts.CurrentDBSchemaVersion()
	}
	return 0
}

func (s *Service) baseVersionInfo() *VersionInfo {
	capInfo := s.detectCapability()
	return &VersionInfo{
		CurrentVersion:          s.build.Version,
		LatestVersion:           s.build.Version,
		Channel:                 CurrentChannel(s.build.Version),
		HasUpdate:               false,
		CheckSucceeded:          false,
		Deployment:              capInfo.deployment,
		UpdateMode:              capInfo.updateMode,
		RestartMode:             capInfo.restartMode,
		UpdateSupported:         capInfo.supported,
		UnsupportedReason:       capInfo.unsupportedReason,
		UnsupportedReasonCode:   capInfo.unsupportedReasonCode,
		UnsupportedReasonEn:     capInfo.unsupportedReasonEn,
		UnsupportedReasonParams: cloneStringMap(capInfo.unsupportedReasonParams),
		Cached:                  false,
		Build: BuildInfo{
			Version:   s.build.Version,
			Commit:    s.build.Commit,
			BuildTime: s.build.BuildTime,
			BuildType: s.build.BuildType,
			Platform:  s.build.Platform,
			Arch:      s.build.Arch,
		},
	}
}

func (s *Service) detectCapability() capability {
	isContainer := s.build.RuntimeMode == sysinfo.ModeContainer
	isRelease := strings.EqualFold(strings.TrimSpace(s.build.BuildType), "release")
	restartMode := RestartModeManual
	if s.opts.Supervised != nil && *s.opts.Supervised {
		restartMode = RestartModeAutomatic
	}

	deployment := DeploymentSource
	manualMode := UpdateModeSourceManual
	if isRelease {
		if isContainer {
			deployment = DeploymentContainer
			manualMode = UpdateModeDockerCompose
		} else {
			deployment = DeploymentNative
			manualMode = UpdateModeNativeManual
		}
	}

	runtimeDir := strings.TrimSpace(s.opts.RuntimeDir)
	backupDir := strings.TrimSpace(s.opts.BackupDir)
	if backupDir == "" && runtimeDir != "" {
		backupDir = filepath.Join(runtimeDir, "backups")
	}

	if !s.opts.Enabled {
		code := "SELF_UPDATE_DISABLED"
		reason := "应用内自更新未启用（HOPRISM_SELF_UPDATE_ENABLED=false）"
		reasonEn := "In-app self-update is disabled (HOPRISM_SELF_UPDATE_ENABLED=false)."
		if !isRelease {
			code = "DEV_BUILD_UPDATE_DISABLED"
			reason = "当前为开发构建（dev），请使用源码重新构建或切换正式发布镜像更新"
			reasonEn = "Running a development build; rebuild from source or use an official release image."
		}
		return capability{
			deployment:            deployment,
			updateMode:            manualMode,
			restartMode:           restartMode,
			supported:             false,
			unsupportedReason:     reason,
			unsupportedReasonCode: code,
			unsupportedReasonEn:   reasonEn,
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
		}
	}
	if !isRelease {
		return capability{
			deployment:            DeploymentSource,
			updateMode:            UpdateModeSourceManual,
			restartMode:           restartMode,
			supported:             false,
			unsupportedReason:     "当前为开发构建（dev），请使用正式发布版本以启用应用内自更新",
			unsupportedReasonCode: "DEV_BUILD_UPDATE_DISABLED",
			unsupportedReasonEn:   "Running a development build; switch to an official release to enable self-update.",
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
		}
	}
	if releaseKey() == nil {
		return capability{
			deployment:            deployment,
			updateMode:            manualMode,
			restartMode:           restartMode,
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
			unsupportedReasonCode: "RELEASE_KEY_MISSING",
			unsupportedReason:     "当前构建缺少有效的发布公钥，请手动升级",
			unsupportedReasonEn:   "The release verification key is missing or invalid. Upgrade manually.",
		}
	}

	if strings.TrimSpace(s.opts.WebDir) != "" {
		return capability{
			deployment:            deployment,
			updateMode:            manualMode,
			restartMode:           restartMode,
			supported:             false,
			unsupportedReason:     "当前以外部静态目录（HOPRISM_WEB_DIR）运行，为保证前后端版本一致，请同步更新发布包",
			unsupportedReasonCode: "EXTERNAL_WEB_DIR",
			unsupportedReasonEn:   "Serving static assets via HOPRISM_WEB_DIR; update the release bundle together.",
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
		}
	}

	if isContainer {
		if runtimeDir == "" {
			return capability{
				deployment:            DeploymentContainer,
				updateMode:            UpdateModeDockerCompose,
				restartMode:           restartMode,
				supported:             false,
				unsupportedReason:     "未配置可写运行时目录（HOPRISM_SELF_UPDATE_RUNTIME_DIR），请使用 docker compose pull 更新",
				unsupportedReasonCode: "CONTAINER_RUNTIME_DIR_MISSING",
				unsupportedReasonEn:   "No writable runtime directory configured (HOPRISM_SELF_UPDATE_RUNTIME_DIR); update via docker compose pull.",
			}
		}
		if err := ensureWritableDir(runtimeDir); err != nil {
			return capability{
				deployment:            DeploymentContainer,
				updateMode:            UpdateModeDockerCompose,
				restartMode:           restartMode,
				supported:             false,
				unsupportedReason:     "运行时更新目录不可写，请检查容器挂载卷权限或使用 docker compose pull 更新",
				unsupportedReasonCode: "CONTAINER_RUNTIME_DIR_UNWRITABLE",
				unsupportedReasonEn:   "Runtime update directory is not writable; check volume permissions or use docker compose pull.",
				runtimeDir:            runtimeDir,
				backupDir:             backupDir,
			}
		}
		if err := ensureWritableDir(backupDir); err != nil {
			return capability{
				deployment:            DeploymentContainer,
				updateMode:            UpdateModeDockerCompose,
				restartMode:           restartMode,
				supported:             false,
				unsupportedReason:     "更新备份目录不可写，请检查容器挂载卷权限",
				unsupportedReasonCode: "CONTAINER_BACKUP_DIR_UNWRITABLE",
				unsupportedReasonEn:   "Update backup directory is not writable; check container volume permissions.",
				runtimeDir:            runtimeDir,
				backupDir:             backupDir,
			}
		}
		return capability{
			deployment:  DeploymentContainer,
			updateMode:  UpdateModeInApp,
			restartMode: restartMode,
			supported:   true,
			binaryPath:  filepath.Join(runtimeDir, currentDirName, currentBinaryFileName),
			runtimeDir:  runtimeDir,
			backupDir:   backupDir,
		}
	}

	if s.build.Platform == "windows" {
		return capability{deployment: DeploymentNative, updateMode: UpdateModeNativeManual, restartMode: restartMode,
			unsupportedReasonCode: "WINDOWS_MANUAL_UPDATE", unsupportedReason: "请停止服务后手动替换 Windows 可执行文件。", unsupportedReasonEn: "Stop the service and replace the Windows executable manually."}
	}
	binaryPath := strings.TrimSpace(s.opts.BinaryPath)
	if binaryPath == "" {
		exe, err := os.Executable()
		if err == nil {
			binaryPath = exe
		}
	}
	if binaryPath == "" || !filepath.IsAbs(binaryPath) {
		return capability{
			deployment:            DeploymentNative,
			updateMode:            UpdateModeNativeManual,
			restartMode:           restartMode,
			supported:             false,
			unsupportedReason:     "无法解析当前可执行文件路径，请手动替换发布包",
			unsupportedReasonCode: "BINARY_PATH_UNRESOLVED",
			unsupportedReasonEn:   "Could not resolve current executable path; replace the binary manually.",
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
		}
	}
	info, err := os.Lstat(binaryPath)
	if err != nil || !info.Mode().IsRegular() {
		return capability{
			deployment:            DeploymentNative,
			updateMode:            UpdateModeNativeManual,
			restartMode:           restartMode,
			supported:             false,
			unsupportedReason:     "目标程序路径不是可替换的常规文件（不能为符号链接），请手动升级",
			unsupportedReasonCode: "BINARY_NOT_REGULAR_FILE",
			unsupportedReasonEn:   "Executable path is not a regular file (symlinks cannot be replaced); upgrade manually.",
			binaryPath:            binaryPath,
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
		}
	}
	if err := ensureWritableDir(filepath.Dir(binaryPath)); err != nil {
		return capability{
			deployment:            DeploymentNative,
			updateMode:            UpdateModeNativeManual,
			restartMode:           restartMode,
			supported:             false,
			unsupportedReason:     "当前可执行文件所在目录不可写，请调整权限或手动升级",
			unsupportedReasonCode: "BINARY_DIR_UNWRITABLE",
			unsupportedReasonEn:   "Executable directory is not writable; adjust permissions or upgrade manually.",
			binaryPath:            binaryPath,
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
		}
	}
	if backupDir == "" {
		backupDir = filepath.Join(filepath.Dir(binaryPath), "backups")
	}
	if err := ensureWritableDir(backupDir); err != nil {
		return capability{
			deployment:            DeploymentNative,
			updateMode:            UpdateModeNativeManual,
			restartMode:           restartMode,
			supported:             false,
			unsupportedReason:     "更新备份目录不可写，请检查路径权限",
			unsupportedReasonCode: "BACKUP_DIR_UNWRITABLE",
			unsupportedReasonEn:   "Update backup directory is not writable; check path permissions.",
			binaryPath:            binaryPath,
			runtimeDir:            runtimeDir,
			backupDir:             backupDir,
		}
	}
	return capability{
		deployment:  DeploymentNative,
		updateMode:  UpdateModeInApp,
		restartMode: restartMode,
		supported:   true,
		binaryPath:  binaryPath,
		runtimeDir:  runtimeDir,
		backupDir:   backupDir,
	}
}

// rollbackLayout resolves runtimeDir and backupDir read-only for 1s status polling without writing probe files.
func (s *Service) rollbackLayout() (capability, bool) {
	if s.build.Platform == "windows" && s.build.RuntimeMode != sysinfo.ModeContainer {
		return capability{}, false
	}
	if !s.opts.Enabled || !strings.EqualFold(strings.TrimSpace(s.build.BuildType), "release") || strings.TrimSpace(s.opts.WebDir) != "" {
		return capability{}, false
	}
	runtimeDir := strings.TrimSpace(s.opts.RuntimeDir)
	backupDir := strings.TrimSpace(s.opts.BackupDir)
	if backupDir == "" && runtimeDir != "" {
		backupDir = filepath.Join(runtimeDir, "backups")
	}
	if s.build.RuntimeMode == sysinfo.ModeContainer {
		if runtimeDir == "" {
			return capability{}, false
		}
		return capability{
			deployment: DeploymentContainer,
			updateMode: UpdateModeInApp,
			supported:  true,
			binaryPath: filepath.Join(runtimeDir, currentDirName, currentBinaryFileName),
			runtimeDir: runtimeDir,
			backupDir:  backupDir,
		}, true
	}
	binaryPath := strings.TrimSpace(s.opts.BinaryPath)
	if binaryPath == "" {
		if exe, err := os.Executable(); err == nil {
			binaryPath = exe
		}
	}
	if backupDir == "" && binaryPath != "" {
		backupDir = filepath.Join(filepath.Dir(binaryPath), "backups")
	}
	if backupDir == "" {
		return capability{}, false
	}
	return capability{
		deployment: DeploymentNative,
		updateMode: UpdateModeInApp,
		supported:  true,
		binaryPath: binaryPath,
		runtimeDir: runtimeDir,
		backupDir:  backupDir,
	}, true
}

func ensureWritableDir(dir string) error {
	if strings.TrimSpace(dir) == "" {
		return errors.New("empty directory")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	probe, err := os.CreateTemp(dir, ".hoprism-probe-*")
	if err != nil {
		return err
	}
	name := probe.Name()
	_ = probe.Close()
	_ = os.Remove(name)
	return nil
}

func (s *Service) fetchTargetRelease(ctx context.Context, forceProbeAssets bool) (*fetchedRelease, error) {
	client := s.client
	// Custom feeds and installation keep their configured network policy.
	var via *HTTPReleaseClient
	if base, ok := client.(*HTTPReleaseClient); ok && !forceProbeAssets && !base.allowCustomHosts {
		via = base.proxiedCheck(ctx, s.opts.CheckProxy)
	}
	first := ctx
	if via != nil {
		defer via.metaClient.CloseIdleConnections()
		client = via
		var cancel context.CancelFunc
		first, cancel = context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
	}
	releases, err := client.FetchReleases(first)
	// A dropped tunnel can recover before the original proxy deadline.
	if failure, ok := errors.AsType[*releaseCheckError](err); via != nil && ok && failure.status == "connection" && first.Err() == nil {
		releases, err = client.FetchReleases(first)
	}
	if via != nil && retryDirect(err) && ctx.Err() == nil {
		logging.Logger().Info("retrying release check directly", "proxy_failure", err.Error())
		direct := via.withCheckRoute(nil)
		defer direct.metaClient.CloseIdleConnections()
		client = direct
		fallback, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		releases, err = client.FetchReleases(fallback)
	}
	if err != nil {
		return nil, err
	}
	channel := CurrentChannel(s.build.Version)
	var best *ReleaseSummary
	var bestVersion string
	var bestParsed SemanticVersion

	for i := range releases {
		rel := &releases[i]
		ver, parsed, ok := ParseVersion(rel.TagName)
		if !ok {
			continue
		}
		if channel == ChannelStable && parsed.Prerelease != "" {
			continue
		}
		if channel == ChannelRC && parsed.Prerelease != "" && parsed.RC <= 0 {
			continue
		}
		if best == nil || Compare(parsed, bestParsed) > 0 {
			copyRel := *rel
			copyRel.Assets = append([]ReleaseAssetDescriptor(nil), rel.Assets...)
			best = &copyRel
			bestVersion = ver
			bestParsed = parsed
		}
	}
	if best == nil {
		return nil, nil
	}
	shouldProbe := forceProbeAssets || (s.isTargetVersionNewer(bestVersion) && s.detectCapability().supported)
	return hydrateRelease(ctx, client, best, bestVersion, shouldProbe), nil
}

func hydrateRelease(ctx context.Context, client ReleaseClient, rel *ReleaseSummary, version string, probeAssets bool) *fetchedRelease {
	copyRel := *rel
	if len(copyRel.Assets) == 0 {
		if probeAssets {
			if probed := client.ProbeReleaseAssets(ctx, rel.TagName, version); probed != nil {
				copyRel.Assets = probed
			} else {
				copyRel.Assets = []ReleaseAssetDescriptor{}
			}
		} else {
			copyRel.Assets = []ReleaseAssetDescriptor{}
		}
	}
	dtos := make([]ReleaseAsset, 0, len(copyRel.Assets))
	for _, a := range copyRel.Assets {
		dtos = append(dtos, ReleaseAsset{Name: a.Name, Size: a.Size})
	}
	return &fetchedRelease{
		dto: &ReleaseInfo{
			TagName:     copyRel.TagName,
			Version:     version,
			Name:        copyRel.Name,
			Body:        copyRel.Body,
			PublishedAt: copyRel.PublishedAt,
			HTMLURL:     copyRel.HTMLURL,
			Assets:      dtos,
		},
		assets: append([]ReleaseAssetDescriptor(nil), copyRel.Assets...),
	}
}

func (s *Service) isTargetVersionNewer(target string) bool {
	if CurrentChannel(s.build.Version) == ChannelRC {
		return IsNewerRC(s.build.Version, target)
	}
	return IsNewer(s.build.Version, target)
}

func (s *Service) findAssets(assets []ReleaseAssetDescriptor, version string) (*ReleaseAssetDescriptor, *ReleaseAssetDescriptor, *ReleaseAssetDescriptor) {
	wantArchive := ArchiveName(version, s.build.Platform, s.build.Arch)
	var archive, checksum, signature *ReleaseAssetDescriptor
	for i := range assets {
		a := &assets[i]
		switch a.Name {
		case wantArchive:
			archive = a
		case "checksums.txt.sig":
			signature = a
		case "checksums.txt":
			checksum = a
		}
	}
	return archive, checksum, signature
}

func (s *Service) assetsUnsupportedReason(assets []ReleaseAssetDescriptor, version string) (string, map[string]string, string, string) {
	archive, checksum, signature := s.findAssets(assets, version)
	if archive == nil {
		archiveName := ArchiveName(version, s.build.Platform, s.build.Arch)
		return "RELEASE_ASSET_MISSING",
			map[string]string{
				"platform": s.build.Platform,
				"arch":     s.build.Arch,
				"archive":  archiveName,
			},
			fmt.Sprintf("该发布版本暂未包含适用于 %s/%s 的预编译包（%s）", s.build.Platform, s.build.Arch, archiveName),
			fmt.Sprintf("This release does not include a prebuilt archive for %s/%s (%s).", s.build.Platform, s.build.Arch, archiveName)
	}
	if checksum == nil {
		return "RELEASE_CHECKSUM_MISSING",
			nil,
			"该发布版本缺少 checksums.txt 校验文件，无法安全执行应用内更新",
			"This release is missing checksums.txt and cannot be verified safely for in-app update."
	}
	if signature == nil {
		return "RELEASE_SIGNATURE_MISSING", nil, "发布版本缺少 checksums.txt.sig 签名文件", "The release is missing checksums.txt.sig."
	}
	return "", nil, "", ""
}

func (s *Service) selectAssets(assets []ReleaseAssetDescriptor, version string) (ReleaseAssetDescriptor, ReleaseAssetDescriptor, ReleaseAssetDescriptor, error) {
	archive, checksum, signature := s.findAssets(assets, version)
	if archive == nil {
		archiveName := ArchiveName(version, s.build.Platform, s.build.Arch)
		return ReleaseAssetDescriptor{}, ReleaseAssetDescriptor{}, ReleaseAssetDescriptor{}, Error{
			Kind:      ErrUnsupported,
			Code:      "UPDATE_ASSET_NOT_FOUND",
			Message:   fmt.Sprintf("未找到适用于 %s/%s 的安装包（%s）", s.build.Platform, s.build.Arch, archiveName),
			EnMessage: fmt.Sprintf("No release archive found for %s/%s (%s).", s.build.Platform, s.build.Arch, archiveName),
			Params:    map[string]string{"platform": s.build.Platform, "arch": s.build.Arch, "archive": archiveName},
		}
	}
	if checksum == nil {
		return ReleaseAssetDescriptor{}, ReleaseAssetDescriptor{}, ReleaseAssetDescriptor{}, Error{
			Kind:      ErrUnsupported,
			Code:      "RELEASE_CHECKSUM_MISSING",
			Message:   "发布版本缺少 checksums.txt 校验文件，无法安全安装",
			EnMessage: "This release is missing checksums.txt and cannot be verified safely.",
		}
	}
	if signature == nil {
		return ReleaseAssetDescriptor{}, ReleaseAssetDescriptor{}, ReleaseAssetDescriptor{}, Error{Kind: ErrUnsupported, Code: "RELEASE_SIGNATURE_MISSING", Message: "发布版本缺少 checksums.txt.sig 签名文件", EnMessage: "The release is missing checksums.txt.sig."}
	}
	return *archive, *checksum, *signature, nil
}

func (s *Service) cachedOrNegativeVersion() *VersionInfo {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if s.lastFailure != nil {
		if s.now().Before(s.lastFailure.attemptedAt.Add(s.negCacheTTL)) {
			return s.synthesizeVersionLocked()
		}
		return nil
	}
	if s.cache == nil || s.cache.info == nil || !s.now().Before(s.cache.expires) {
		return nil
	}
	return cloneVersionInfo(s.cache.info, true)
}

func (s *Service) synthesizedFailureVersion() *VersionInfo {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	return s.synthesizeVersionLocked()
}

func (s *Service) synthesizeVersionLocked() *VersionInfo {
	var out *VersionInfo
	if s.cache != nil && s.cache.info != nil {
		out = cloneVersionInfo(s.cache.info, true)
	} else {
		out = s.baseVersionInfo()
	}
	if s.lastFailure != nil {
		out.CheckSucceeded = false
		out.WarningCode = s.lastFailure.code
		out.WarningParams = cloneStringMap(s.lastFailure.params)
		out.Warning = s.lastFailure.warning
		out.WarningEn = s.lastFailure.warningEn
		out.LastAttemptedAt = s.lastFailure.attemptedAt.UTC().Format(time.RFC3339)
	}
	return out
}

func (s *Service) recordCheckError(err error) {
	code, params, warning, warningEn := versionCheckWarning(err)
	logging.Logger().Warn("release check failed", "code", code)
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	s.lastFailure = &attemptFailure{
		attemptedAt: s.now(),
		err:         err,
		code:        code,
		params:      params,
		warning:     warning,
		warningEn:   warningEn,
	}
}

func (s *Service) clearCheckError() {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	s.lastFailure = nil
}

func (s *Service) cachedUpdateRelease() *fetchedRelease {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if s.cache == nil || !s.now().Before(s.cache.expires) {
		return nil
	}
	return cloneFetchedRelease(s.cache.release)
}

func (s *Service) storeVersion(info *VersionInfo, release *fetchedRelease) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	now := s.now()
	s.cache = &versionCache{
		info:      cloneVersionInfo(info, false),
		release:   cloneFetchedRelease(release),
		checkedAt: now,
		expires:   now.Add(s.cacheTTL),
	}
}

func (s *Service) clearCache() {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	s.cache = nil
	s.lastFailure = nil
}

func cloneStringMap(src map[string]string) map[string]string {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string]string, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func cloneVersionInfoPreservingFlags(src *VersionInfo) *VersionInfo {
	if src == nil {
		return nil
	}
	return cloneVersionInfo(src, src.Cached)
}

func cloneVersionInfo(src *VersionInfo, cached bool) *VersionInfo {
	if src == nil {
		return nil
	}
	copyInfo := *src
	copyInfo.Cached = cached
	copyInfo.UnsupportedReasonParams = cloneStringMap(src.UnsupportedReasonParams)
	copyInfo.WarningParams = cloneStringMap(src.WarningParams)
	if src.ReleaseInfo != nil {
		rel := *src.ReleaseInfo
		rel.Assets = append([]ReleaseAsset(nil), src.ReleaseInfo.Assets...)
		copyInfo.ReleaseInfo = &rel
	}
	return &copyInfo
}

func cloneFetchedRelease(src *fetchedRelease) *fetchedRelease {
	if src == nil {
		return nil
	}
	out := &fetchedRelease{
		assets: append([]ReleaseAssetDescriptor(nil), src.assets...),
	}
	if src.dto != nil {
		dto := *src.dto
		dto.Assets = append([]ReleaseAsset(nil), src.dto.Assets...)
		out.dto = &dto
	}
	return out
}

func versionCheckWarning(err error) (code string, params map[string]string, zh, en string) {
	var checkErr *releaseCheckError
	if errors.As(err, &checkErr) {
		switch checkErr.statusCode {
		case http.StatusNotFound:
			return "CHECK_NOT_FOUND",
				nil,
				"未找到 GitHub Release 发布记录，请确认仓库已有公开 Release",
				"No GitHub Release found; verify the repository has published a public release."
		case http.StatusForbidden, http.StatusUnauthorized:
			return "CHECK_RATE_LIMITED",
				nil,
				"访问 GitHub Release 受限，请稍后重试",
				"GitHub Release access was rate-limited or unauthorized; retry later."
		case 0:
			switch checkErr.status {
			case "dns":
				return "CHECK_DNS", nil, "更新检查的 DNS 解析失败，请检查面板网络。", "DNS lookup failed. Check the panel's network."
			case "timeout":
				return "CHECK_TIMEOUT", nil, "检查更新超时，请稍后重试。", "Update check timed out. Try again later."
			case "tls":
				return "CHECK_TLS", nil, "更新检查的 TLS 握手或证书校验失败，请检查系统时间和证书。", "TLS verification failed. Check the system clock and certificates."
			}
			return "CHECK_UNREACHABLE",
				nil,
				"无法连接 GitHub 检查新版本，请检查网络或代理环境变量",
				"Unable to reach GitHub to check for updates; verify network or proxy settings."
		default:
			status := fmt.Sprintf("%d", checkErr.statusCode)
			return "CHECK_HTTP_ERROR",
				map[string]string{"status": status},
				fmt.Sprintf("检查 GitHub Release 失败（HTTP %s）", status),
				fmt.Sprintf("Failed to check GitHub Releases (HTTP %s).", status)
		}
	}
	redacted := logging.RedactError(err)
	return "CHECK_FAILED",
		map[string]string{"error": redacted},
		"检查更新失败：" + redacted,
		"Update check failed: " + redacted
}
