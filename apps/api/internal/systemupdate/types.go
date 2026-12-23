// Package systemupdate implements Hoprism's GitHub Release version checking,
// verified atomic binary self-update, one-click rollback, and restart lifecycle.
package systemupdate

import (
	"errors"
	"time"
)

const (
	// DefaultRepository is the canonical GitHub repository for Hoprism releases.
	DefaultRepository = "zhiyingzzhou/hoprism"

	// ChannelStable tracks official non-prerelease tags.
	ChannelStable = "stable"
	// ChannelRC tracks release-candidate tags (-rc.N).
	ChannelRC = "rc"

	DeploymentContainer = "container"
	DeploymentNative    = "native"
	DeploymentSource    = "source"

	UpdateModeInApp         = "in-app-binary"
	UpdateModeDockerCompose = "docker-compose"
	UpdateModeNativeManual  = "native-manual"
	UpdateModeSourceManual  = "source-manual"

	RestartModeAutomatic = "automatic"
	RestartModeManual    = "manual"

	StatusRunning   = "running"
	StatusSucceeded = "succeeded"
	StatusFailed    = "failed"

	ActionUpdate   = "update"
	ActionRollback = "rollback"

	StageChecking       = "checking"
	StageDownloading    = "downloading"
	StageVerifying      = "verifying"
	StageInstalling     = "installing"
	StageRestartPending = "restart-pending"
	StageCompleted      = "completed"

	RollbackSourceBackup = "backup"
	RollbackSourceImage  = "image"

	// InitCapVersionedCurrent indicates hoprism-init supports versioned filenames inside runtime/current.
	InitCapVersionedCurrent = "versioned-current"
	InitCapRunningImage     = "running-image-v1"

	defaultCacheTTL           = 20 * time.Minute
	defaultNegCacheTTL        = 30 * time.Second
	defaultCheckTimeout       = 15 * time.Second
	defaultAssetTimeout       = 30 * time.Second
	defaultDownloadHeaderWait = 30 * time.Second
	defaultDownloadIdleWait   = 60 * time.Second
	defaultOperationTimeout   = 30 * time.Minute

	defaultRestartWait = 800 * time.Millisecond

	maxFeedBytes     = 512 * 1024
	maxChecksumBytes = 2 * 1024 * 1024
	maxArchiveBytes  = 128 * 1024 * 1024
	maxKeptBackups   = 5

	stateFileVersion      = 1
	stateFileName         = "state.json"
	activeManifestName    = "active.json"
	currentDirName        = "current"
	currentBinaryFileName = "hoprism"
)

var (
	// ErrUnsupported indicates self-update or rollback is unavailable in the current deployment.
	ErrUnsupported = errors.New("system update unsupported")
	// ErrNoUpdate indicates the running version is already up to date.
	ErrNoUpdate = errors.New("system update no update")
	// ErrRestartNotPending indicates no staged update or rollback is awaiting restart.
	ErrRestartNotPending = errors.New("system restart not pending")
	// ErrRollbackNotFound indicates the requested rollback target is missing or invalid.
	ErrRollbackNotFound = errors.New("system rollback target not found")
	// ErrOperationActive indicates an update or rollback operation is already in progress.
	ErrOperationActive = errors.New("system update operation already active")
)

// Error pairs a domain sentinel error with a machine code and localized messages.
type Error struct {
	Kind      error
	Code      string
	Message   string
	EnMessage string
	Params    map[string]string
}

func (e Error) Error() string {
	return e.Message
}

func (e Error) Unwrap() error {
	return e.Kind
}

// BuildInfo describes the currently executing Hoprism binary.
type BuildInfo struct {
	Version   string `json:"version"`
	Commit    string `json:"commit"`
	BuildTime string `json:"buildTime"`
	BuildType string `json:"buildType"`
	Platform  string `json:"platform"`
	Arch      string `json:"arch"`
}

// ReleaseAsset describes a verifiable release artifact exposed in GitHub Releases.
type ReleaseAsset struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
}

// ReleaseInfo summarizes the latest matching GitHub Release metadata.
type ReleaseInfo struct {
	TagName     string         `json:"tagName"`
	Version     string         `json:"version"`
	Name        string         `json:"name"`
	Body        string         `json:"body"`
	PublishedAt string         `json:"publishedAt"`
	HTMLURL     string         `json:"htmlUrl"`
	Assets      []ReleaseAsset `json:"assets"`
}

// VersionInfo reports current build metadata, release check status, and update capability.
type VersionInfo struct {
	CurrentVersion          string            `json:"currentVersion"`
	LatestVersion           string            `json:"latestVersion"`
	Channel                 string            `json:"channel"`
	HasUpdate               bool              `json:"hasUpdate"`
	CheckSucceeded          bool              `json:"checkSucceeded"`
	Deployment              string            `json:"deployment"`
	UpdateMode              string            `json:"updateMode"`
	RestartMode             string            `json:"restartMode"`
	UpdateSupported         bool              `json:"updateSupported"`
	UnsupportedReason       string            `json:"unsupportedReason,omitempty"`
	UnsupportedReasonCode   string            `json:"unsupportedReasonCode,omitempty"`
	UnsupportedReasonEn     string            `json:"unsupportedReasonEn,omitempty"`
	UnsupportedReasonParams map[string]string `json:"unsupportedReasonParams,omitempty"`
	ReleaseInfo             *ReleaseInfo      `json:"releaseInfo,omitempty"`
	Cached                  bool              `json:"cached"`
	LastCheckedAt           string            `json:"lastCheckedAt,omitempty"`
	LastAttemptedAt         string            `json:"lastAttemptedAt,omitempty"`
	Warning                 string            `json:"warning,omitempty"`
	WarningCode             string            `json:"warningCode,omitempty"`
	WarningEn               string            `json:"warningEn,omitempty"`
	WarningParams           map[string]string `json:"warningParams,omitempty"`
	Build                   BuildInfo         `json:"build"`
}

// Progress reports byte-level download progress while an update archive is fetching.
type Progress struct {
	DownloadedBytes int64 `json:"downloadedBytes"`
	TotalBytes      int64 `json:"totalBytes"`
	Percent         int   `json:"percent"`
}

// OperationError describes a structured failure on an update or rollback operation.
type OperationError struct {
	Code      string            `json:"code"`
	Message   string            `json:"message"`
	EnMessage string            `json:"enMessage,omitempty"`
	Params    map[string]string `json:"params,omitempty"`
}

// Operation represents the observable state machine of the single-flight update/rollback job.
type Operation struct {
	ID             string          `json:"id"`
	Action         string          `json:"action"`
	Status         string          `json:"status"`
	Stage          string          `json:"stage"`
	CurrentVersion string          `json:"currentVersion"`
	TargetVersion  *string         `json:"targetVersion,omitempty"`
	Progress       *Progress       `json:"progress,omitempty"`
	StartedAt      string          `json:"startedAt"`
	UpdatedAt      string          `json:"updatedAt"`
	FinishedAt     *string         `json:"finishedAt,omitempty"`
	NeedsRestart   bool            `json:"needsRestart"`
	Error          *OperationError `json:"error,omitempty"`
}

const (
	// SchemaCompatibilityCompatible indicates the target supports the active DB schema.
	SchemaCompatibilityCompatible = "compatible"
	// SchemaCompatibilityIncompatible indicates the active DB schema is newer than the target supports.
	SchemaCompatibilityIncompatible = "incompatible"
	// SchemaCompatibilityUnknown indicates the target lacks DB schema metadata to prove compatibility.
	SchemaCompatibilityUnknown = "unknown"
)

// RollbackVersion describes an available local backup or built-in container image target.
type RollbackVersion struct {
	Version             string `json:"version"`
	Source              string `json:"source"`
	CreatedAt           string `json:"createdAt,omitempty"`
	SizeBytes           int64  `json:"sizeBytes,omitempty"`
	SHA256              string `json:"sha256,omitempty"`
	DBSchemaVersion     int    `json:"dbSchemaVersion,omitempty"`
	SchemaCompatible    *bool  `json:"schemaCompatible,omitempty"`
	SchemaCompatibility string `json:"schemaCompatibility,omitempty"`
}

// Status combines the active/latest operation snapshot with available rollback versions.
type Status struct {
	Operation        *Operation        `json:"operation,omitempty"`
	RollbackVersions []RollbackVersion `json:"rollbackVersions"`
}

// ActiveManifest records the currently staged/active runtime binary override for container init.
type ActiveManifest struct {
	Proof                *ReleaseProof `json:"proof,omitempty"`
	Version              string        `json:"version"`
	Binary               string        `json:"binary"`
	ImageVersion         string        `json:"imageVersion,omitempty"`
	ImageSHA256          string        `json:"imageSha256,omitempty"`
	ImageSchemaSource    string        `json:"imageSchemaSource,omitempty"`
	ImageDBSchemaVersion int           `json:"imageDbSchemaVersion,omitempty"`
	SHA256               string        `json:"sha256,omitempty"`
	UpdatedAt            string        `json:"updatedAt"`
}

type capability struct {
	deployment              string
	updateMode              string
	restartMode             string
	supported               bool
	unsupportedReason       string
	unsupportedReasonCode   string
	unsupportedReasonEn     string
	unsupportedReasonParams map[string]string
	binaryPath              string
	runtimeDir              string
	backupDir               string
}
