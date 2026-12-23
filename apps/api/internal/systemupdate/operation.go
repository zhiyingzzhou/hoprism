package systemupdate

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type persistedState struct {
	Version   int                 `json:"version"`
	Operation *persistedOperation `json:"operation"`
}

type persistedOperation struct {
	ID             string            `json:"id"`
	Action         string            `json:"action"`
	Stage          string            `json:"stage"`
	CurrentVersion string            `json:"currentVersion"`
	TargetVersion  *string           `json:"targetVersion"`
	StartedAt      string            `json:"startedAt"`
	UpdatedAt      string            `json:"updatedAt"`
	FinishedAt     *string           `json:"finishedAt"`
	ErrorCode      string            `json:"errorCode,omitempty"`
	ErrorMessage   string            `json:"errorMessage,omitempty"`
	ErrorEnMessage string            `json:"errorEnMessage,omitempty"`
	ErrorParams    map[string]string `json:"errorParams,omitempty"`
}

// InitializeState loads the persisted checkpoint once on startup and reconciles it against the running binary version.
func (s *Service) InitializeState() error {
	runtimeDir := strings.TrimSpace(s.opts.RuntimeDir)
	if runtimeDir == "" {
		return nil
	}
	s.opMu.Lock()
	defer s.opMu.Unlock()
	s.statePath = filepath.Join(runtimeDir, stateFileName)
	cleanDirs := []string{runtimeDir, filepath.Join(runtimeDir, currentDirName), s.opts.BackupDir}
	if s.opts.BackupDir == "" {
		cleanDirs = append(cleanDirs, filepath.Join(runtimeDir, "backups"))
	}
	if binaryPath := strings.TrimSpace(s.opts.BinaryPath); binaryPath != "" {
		cleanDirs = append(cleanDirs, binaryPath, filepath.Dir(binaryPath))
	}
	cleanStaleStagingFiles(cleanDirs...)

	data, err := os.ReadFile(s.statePath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		slog.Warn("system update recovery state ignored", "reason", "read_failed")
		return nil
	}
	var state persistedState
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&state); err != nil || decoder.Decode(&struct{}{}) != io.EOF || state.Version != stateFileVersion {
		slog.Warn("system update recovery state ignored", "reason", "invalid_state")
		return nil
	}

	op := operationFromPersisted(state.Operation)
	if !validOperation(op) {
		s.operation = nil
		slog.Warn("system update recovery state ignored", "reason", "invalid_operation")
		return nil
	}
	s.operation = op
	if !s.reconcileRecoveredOperationLocked() {
		return nil
	}
	if err := s.persistOperationLocked(); err != nil {
		slog.Warn("system update recovery checkpoint failed", "reason", "write_failed")
	}
	return nil
}

// StartUpdate begins an asynchronous verified self-update or returns the currently active operation.
func (s *Service) StartUpdate() (Status, error) {
	s.opMu.Lock()
	if s.shuttingDown {
		s.opMu.Unlock()
		return Status{}, context.Canceled
	}
	if activeOperation(s.operation) {
		s.opMu.Unlock()
		return s.CurrentStatus(), nil
	}
	s.opMu.Unlock()

	capInfo := s.detectCapability()
	if !capInfo.supported {
		return Status{}, Error{
			Kind:      ErrUnsupported,
			Code:      "SYSTEM_UPDATE_UNSUPPORTED",
			Message:   capInfo.unsupportedReason,
			EnMessage: capInfo.unsupportedReasonEn,
		}
	}

	s.opMu.Lock()
	if s.shuttingDown {
		s.opMu.Unlock()
		return Status{}, context.Canceled
	}
	if activeOperation(s.operation) {
		s.opMu.Unlock()
		return s.CurrentStatus(), nil
	}
	id, err := newOperationID()
	if err != nil {
		s.opMu.Unlock()
		return Status{}, err
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	s.operation = &Operation{
		ID:             id,
		Action:         ActionUpdate,
		Status:         StatusRunning,
		Stage:          StageChecking,
		CurrentVersion: s.build.Version,
		StartedAt:      now,
		UpdatedAt:      now,
	}
	if err := s.persistOperationLocked(); err != nil {
		s.operation = nil
		s.opMu.Unlock()
		return Status{}, err
	}
	operation := cloneOperation(s.operation)
	s.opWG.Add(1)
	s.opMu.Unlock()

	go s.runUpdateOperation(id, capInfo)
	return s.statusFor(operation), nil
}

// StartRollback atomically restores the requested backup or built-in image version and stages restart-pending.
func (s *Service) StartRollback(targetVersion string) (Status, error) {
	install, err := s.ReserveRollback(targetVersion)
	if err != nil {
		return Status{}, err
	}
	return install()
}

// ReserveRollback validates the live schema and reserves the operation before
// returning the installation step. The caller must run it after releasing any
// database locks. Snapshot restores preserve the live schema.
func (s *Service) ReserveRollback(targetVersion string) (func() (Status, error), error) {
	targetVersion = strings.TrimSpace(targetVersion)
	if targetVersion == "" {
		return nil, Error{
			Kind:      ErrRollbackNotFound,
			Code:      "SYSTEM_ROLLBACK_VERSION_REQUIRED",
			Message:   "请指定要回滚的目标版本",
			EnMessage: "Specify a target rollback version.",
		}
	}

	s.opMu.Lock()
	if s.shuttingDown {
		s.opMu.Unlock()
		return nil, context.Canceled
	}
	if s.restartScheduled || (s.operation != nil && s.operation.Status == StatusRunning) {
		s.opMu.Unlock()
		return nil, Error{
			Kind:      ErrOperationActive,
			Code:      "SYSTEM_UPDATE_IN_PROGRESS",
			Message:   "当前有更新或重启任务正在执行，请等待完成后再回滚",
			EnMessage: "An update or restart operation is currently running; wait for it to finish before rolling back.",
		}
	}
	s.opMu.Unlock()

	capInfo := s.detectCapability()
	if !capInfo.supported {
		return nil, Error{
			Kind:      ErrUnsupported,
			Code:      "SYSTEM_UPDATE_UNSUPPORTED",
			Message:   capInfo.unsupportedReason,
			EnMessage: capInfo.unsupportedReasonEn,
		}
	}

	liveSchema := s.currentDBSchemaVersion()
	candidates := listRollbackCandidates(capInfo, s.build.Version, s.imageVersion, s.imageSHA256, s.build.BuildTime, liveSchema)
	var chosen *RollbackVersion
	for i := range candidates {
		if candidates[i].Version == targetVersion {
			chosen = &candidates[i]
			break
		}
	}
	if chosen == nil {
		return nil, Error{
			Kind:      ErrRollbackNotFound,
			Code:      "SYSTEM_ROLLBACK_NOT_FOUND",
			Message:   fmt.Sprintf("未找到版本 %s 的可用回滚目标", targetVersion),
			EnMessage: fmt.Sprintf("No rollback target found for version %s.", targetVersion),
		}
	}
	if chosen.SchemaCompatibility != SchemaCompatibilityCompatible {
		if chosen.SchemaCompatibility == SchemaCompatibilityIncompatible {
			return nil, Error{
				Kind: ErrUnsupported,
				Code: "SYSTEM_ROLLBACK_SCHEMA_INCOMPATIBLE",
				Message: fmt.Sprintf(
					"当前数据库架构（v%d）高于目标版本 %s 支持的版本（v%d）；面板快照仅恢复当前架构内的数据，无法降级数据库，请离线恢复升级前的完整数据目录后再切换版本",
					liveSchema,
					targetVersion,
					chosen.DBSchemaVersion,
				),
				EnMessage: fmt.Sprintf(
					"Current database schema (v%d) is newer than %s supports (v%d). Panel snapshots cannot downgrade schema versions; restore a matching pre-upgrade data directory offline before rolling back.",
					liveSchema,
					targetVersion,
					chosen.DBSchemaVersion,
				),
				Params: map[string]string{
					"liveSchema":   fmt.Sprintf("%d", liveSchema),
					"targetSchema": fmt.Sprintf("%d", chosen.DBSchemaVersion),
					"version":      targetVersion,
				},
			}
		}
		return nil, Error{
			Kind:      ErrUnsupported,
			Code:      "SYSTEM_ROLLBACK_SCHEMA_UNKNOWN",
			Message:   fmt.Sprintf("无法确认版本 %s 是否兼容当前数据库，已阻止直接回滚。如需切换，请离线恢复对应版本的数据目录。", targetVersion),
			EnMessage: fmt.Sprintf("Cannot verify database compatibility for %s. Direct rollback is blocked. Restore a matching data directory offline to switch versions.", targetVersion),
			Params:    map[string]string{"version": targetVersion},
		}
	}

	s.opMu.Lock()
	if s.shuttingDown {
		s.opMu.Unlock()
		return nil, context.Canceled
	}
	if s.restartScheduled || (s.operation != nil && s.operation.Status == StatusRunning) {
		s.opMu.Unlock()
		return nil, Error{
			Kind:      ErrOperationActive,
			Code:      "SYSTEM_UPDATE_IN_PROGRESS",
			Message:   "当前有更新或重启任务正在执行，请等待完成后再回滚",
			EnMessage: "An update or restart operation is currently running; wait for it to finish before rolling back.",
		}
	}
	id, err := newOperationID()
	if err != nil {
		s.opMu.Unlock()
		return nil, err
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	targetCopy := chosen.Version
	s.operation = &Operation{
		ID:             id,
		Action:         ActionRollback,
		Status:         StatusRunning,
		Stage:          StageInstalling,
		CurrentVersion: s.build.Version,
		TargetVersion:  &targetCopy,
		StartedAt:      now,
		UpdatedAt:      now,
	}
	if err := s.persistOperationLocked(); err != nil {
		s.operation = nil
		s.opMu.Unlock()
		return nil, err
	}
	s.opWG.Add(1)
	s.opMu.Unlock()
	return func() (Status, error) {
		defer s.opWG.Done()

		if err := rollbackToVersion(capInfo, *chosen, s.installTarget(chosen.Version, liveSchema)); err != nil {
			s.failOperation(id, err)
			return Status{}, err
		}
		s.completeOperation(id)

		return s.CurrentStatus(), nil
	}, nil
}

// CurrentStatus returns the current operation snapshot and available rollback candidates without blocking on upstream I/O.
func (s *Service) CurrentStatus() Status {
	s.opMu.RLock()
	operation := cloneOperation(s.operation)
	s.opMu.RUnlock()
	return s.statusFor(operation)
}

func (s *Service) statusFor(operation *Operation) Status {
	var rollbacks []RollbackVersion
	if capInfo, ok := s.rollbackLayout(); ok {
		rollbacks = listRollbackCandidates(capInfo, s.build.Version, s.imageVersion, s.imageSHA256, s.build.BuildTime, s.currentDBSchemaVersion())
	} else {
		rollbacks = []RollbackVersion{}
	}
	return Status{
		Operation:        operation,
		RollbackVersions: rollbacks,
	}
}

func (s *Service) runUpdateOperation(id string, capInfo capability) {
	defer s.opWG.Done()
	ctx, cancel := context.WithTimeout(s.rootCtx, s.operationTimeout)
	defer cancel()

	release := s.cachedUpdateRelease()
	if _, err := s.performUpdate(ctx, capInfo, release, func(stage, targetVersion string) error {
		return s.advanceOperation(id, stage, targetVersion)
	}, func(downloaded, total int64) {
		s.updateProgress(id, downloaded, total)
	}); err != nil {
		s.failOperation(id, err)
		return
	}
	s.completeOperation(id)
}

func (s *Service) advanceOperation(id, stage, targetVersion string) error {
	s.opMu.Lock()
	defer s.opMu.Unlock()
	if s.operation == nil || s.operation.ID != id || s.operation.Status != StatusRunning {
		return errors.New("system update operation is no longer active")
	}
	if !validStageTransition(s.operation.Stage, stage) {
		return fmt.Errorf("invalid system update stage transition %s -> %s", s.operation.Stage, stage)
	}
	if strings.TrimSpace(targetVersion) == "" {
		return errors.New("system update target version is empty")
	}
	if s.operation.TargetVersion != nil && *s.operation.TargetVersion != targetVersion {
		return errors.New("system update target version changed")
	}
	if s.operation.TargetVersion == nil {
		target := targetVersion
		s.operation.TargetVersion = &target
	}
	s.operation.Stage = stage
	if stage != StageDownloading {
		s.operation.Progress = nil
	}
	s.operation.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
	return s.persistOperationLocked()
}

func (s *Service) updateProgress(id string, downloaded, total int64) {
	s.opMu.Lock()
	defer s.opMu.Unlock()
	if s.operation == nil || s.operation.ID != id || s.operation.Status != StatusRunning || s.operation.Stage != StageDownloading {
		return
	}
	percent := 0
	if total > 0 {
		percent = int((downloaded * 100) / total)
		if percent > 100 {
			percent = 100
		}
	}
	s.operation.Progress = &Progress{
		DownloadedBytes: downloaded,
		TotalBytes:      total,
		Percent:         percent,
	}
	s.operation.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
}

func (s *Service) completeOperation(id string) {
	s.opMu.Lock()
	if s.operation == nil || s.operation.ID != id || s.operation.Status != StatusRunning || s.operation.Stage != StageInstalling {
		s.opMu.Unlock()
		return
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	s.operation.Status = StatusSucceeded
	s.operation.Stage = StageRestartPending
	s.operation.Progress = nil
	s.operation.UpdatedAt = now
	s.operation.FinishedAt = &now
	s.operation.NeedsRestart = true
	s.operation.Error = nil
	if err := s.persistOperationLocked(); err != nil {
		slog.Warn("system update recovery checkpoint failed", "operation", id, "stage", StageRestartPending)
	}
	s.opMu.Unlock()
	s.clearCache()
}

func (s *Service) failOperation(id string, opErr error) {
	s.opMu.Lock()
	defer s.opMu.Unlock()
	if s.operation == nil || s.operation.ID != id || s.operation.Status != StatusRunning {
		return
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	s.operation.Status = StatusFailed
	s.operation.Progress = nil
	s.operation.UpdatedAt = now
	s.operation.FinishedAt = &now
	s.operation.NeedsRestart = false
	s.operation.Error = failureOperationError(opErr)
	if err := s.persistOperationLocked(); err != nil {
		slog.Warn("system update recovery checkpoint failed", "operation", id, "stage", s.operation.Stage)
	}
}

// ReserveRestart consumes the restart-pending lease before writing the HTTP restart response.
func (s *Service) ReserveRestart() error {
	if s.opts.Supervised == nil || !*s.opts.Supervised {
		return Error{
			Kind:      ErrUnsupported,
			Code:      "SYSTEM_RESTART_MANUAL_REQUIRED",
			Message:   "未启用自动重启，请手动重启 Hoprism 后刷新页面",
			EnMessage: "Automatic restart is disabled. Restart Hoprism manually, then reload the page.",
		}
	}
	s.opMu.Lock()
	defer s.opMu.Unlock()
	if s.restartScheduled || !isRestartPending(s.operation) || !s.operation.NeedsRestart {
		return Error{
			Kind:      ErrRestartNotPending,
			Code:      "SYSTEM_RESTART_NOT_PENDING",
			Message:   "当前没有待生效的更新或回滚需要重启",
			EnMessage: "No pending update or rollback requires a restart.",
		}
	}
	s.operation.NeedsRestart = false
	s.restartScheduled = true
	s.operation.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
	return nil
}

// RollbackRestart restores the restart lease if writing the HTTP restart confirmation failed.
func (s *Service) RollbackRestart() {
	s.opMu.Lock()
	defer s.opMu.Unlock()
	s.restartScheduled = false
	if !isRestartPending(s.operation) || s.operation.NeedsRestart {
		return
	}
	s.operation.NeedsRestart = true
	s.operation.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
}

// ScheduleRestart triggers a graceful shutdown after restartWait so the supervisor starts the new binary.
func (s *Service) ScheduleRestart() {
	s.opMu.Lock()
	if s.shuttingDown {
		s.opMu.Unlock()
		return
	}
	s.opWG.Add(1)
	s.opMu.Unlock()
	go func() {
		defer s.opWG.Done()
		select {
		case <-s.shutdownCh:
			return
		case <-time.After(s.restartWait):
		}
		if s.onRestart != nil {
			s.onRestart()
			return
		}
		if s.exit != nil {
			s.exit(0)
			return
		}
		s.opMu.Lock()
		s.restartScheduled = false
		s.opMu.Unlock()
	}()
}

// Shutdown blocks new operations, cancels running downloads, and waits for cleanup before the database closes.
func (s *Service) Shutdown() {
	s.opMu.Lock()
	s.shuttingDown = true
	s.opMu.Unlock()
	s.rootCancel()

	s.shutOnce.Do(func() {
		if s.shutdownCh != nil {
			close(s.shutdownCh)
		}
		s.opWG.Wait()
		if closer, ok := s.client.(interface{ Close() }); ok {
			closer.Close()
		}
	})
}

func (s *Service) reconcileRecoveredOperationLocked() bool {
	op := s.operation
	if op == nil {
		return false
	}
	if op.TargetVersion != nil && *op.TargetVersion == s.build.Version {
		now := s.now().UTC().Format(time.RFC3339Nano)
		op.Status = StatusSucceeded
		op.Stage = StageCompleted
		op.Progress = nil
		op.UpdatedAt = now
		op.FinishedAt = &now
		op.NeedsRestart = false
		op.Error = nil
		return true
	}
	if op.Status == StatusRunning || op.Stage == StageRestartPending {
		now := s.now().UTC().Format(time.RFC3339Nano)
		op.Status = StatusFailed
		op.Progress = nil
		op.UpdatedAt = now
		op.FinishedAt = &now
		op.NeedsRestart = false
		op.Error = &OperationError{
			Code:      "SYSTEM_UPDATE_INTERRUPTED",
			Message:   "更新过程被意外中断或新版本未生效，请重试",
			EnMessage: "The update was interrupted or the new version did not start. Please retry.",
		}
		return true
	}
	if op.CurrentVersion != s.build.Version {
		s.operation = nil
		return true
	}
	return false
}

func (s *Service) persistOperationLocked() error {
	if s.statePath == "" {
		return nil
	}
	state := persistedState{
		Version:   stateFileVersion,
		Operation: operationToPersisted(s.operation),
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return writeAtomicFile(s.statePath, raw, 0o600)
}

func operationToPersisted(op *Operation) *persistedOperation {
	if op == nil {
		return nil
	}
	var target *string
	if op.TargetVersion != nil {
		v := *op.TargetVersion
		target = &v
	}
	var finished *string
	if op.FinishedAt != nil {
		v := *op.FinishedAt
		finished = &v
	}
	errCode := ""
	errMessage := ""
	errEnMessage := ""
	var errParams map[string]string
	if op.Error != nil {
		errCode = op.Error.Code
		errMessage = op.Error.Message
		errEnMessage = op.Error.EnMessage
		errParams = cloneStringMap(op.Error.Params)
	}
	return &persistedOperation{
		ID:             op.ID,
		Action:         op.Action,
		Stage:          op.Stage,
		CurrentVersion: op.CurrentVersion,
		TargetVersion:  target,
		StartedAt:      op.StartedAt,
		UpdatedAt:      op.UpdatedAt,
		FinishedAt:     finished,
		ErrorCode:      errCode,
		ErrorMessage:   errMessage,
		ErrorEnMessage: errEnMessage,
		ErrorParams:    errParams,
	}
}

func operationFromPersisted(p *persistedOperation) *Operation {
	if p == nil {
		return nil
	}
	action := p.Action
	if action == "" {
		action = ActionUpdate
	}
	op := &Operation{
		ID:             p.ID,
		Action:         action,
		Stage:          p.Stage,
		CurrentVersion: p.CurrentVersion,
		StartedAt:      p.StartedAt,
		UpdatedAt:      p.UpdatedAt,
	}
	if p.TargetVersion != nil {
		v := *p.TargetVersion
		op.TargetVersion = &v
	}
	if p.FinishedAt != nil {
		v := *p.FinishedAt
		op.FinishedAt = &v
	}
	switch {
	case p.ErrorCode != "":
		op.Status = StatusFailed
		msg := p.ErrorMessage
		if msg == "" {
			msg = "上次系统更新未完成"
		}
		enMsg := p.ErrorEnMessage
		if enMsg == "" {
			enMsg = "Previous system update did not complete."
		}
		op.Error = &OperationError{
			Code:      p.ErrorCode,
			Message:   msg,
			EnMessage: enMsg,
			Params:    cloneStringMap(p.ErrorParams),
		}
	case p.Stage == StageRestartPending:
		op.Status = StatusSucceeded
		op.NeedsRestart = true
	case p.Stage == StageCompleted:
		op.Status = StatusSucceeded
	default:
		op.Status = StatusRunning
	}
	return op
}

func validOperation(op *Operation) bool {
	if op == nil {
		return true
	}
	if strings.TrimSpace(op.ID) == "" || strings.TrimSpace(op.CurrentVersion) == "" {
		return false
	}
	if op.Action != ActionUpdate && op.Action != ActionRollback {
		return false
	}
	if _, err := time.Parse(time.RFC3339Nano, op.StartedAt); err != nil {
		return false
	}
	if _, err := time.Parse(time.RFC3339Nano, op.UpdatedAt); err != nil {
		return false
	}
	if op.FinishedAt != nil {
		if _, err := time.Parse(time.RFC3339Nano, *op.FinishedAt); err != nil {
			return false
		}
	}
	switch op.Stage {
	case StageChecking, StageDownloading, StageVerifying, StageInstalling, StageRestartPending, StageCompleted:
	default:
		return false
	}
	if op.TargetVersion == nil && op.Stage != StageChecking {
		return false
	}
	switch op.Status {
	case StatusRunning:
		return op.Stage != StageRestartPending && op.Stage != StageCompleted && op.FinishedAt == nil && !op.NeedsRestart && op.Error == nil
	case StatusSucceeded:
		return (op.Stage == StageRestartPending || op.Stage == StageCompleted) && op.FinishedAt != nil && op.Error == nil
	case StatusFailed:
		return op.FinishedAt != nil && !op.NeedsRestart && op.Error != nil && op.Error.Code != ""
	default:
		return false
	}
}

func validStageTransition(from, to string) bool {
	switch from {
	case StageChecking:
		return to == StageDownloading
	case StageDownloading:
		return to == StageVerifying
	case StageVerifying:
		return to == StageInstalling
	default:
		return false
	}
}

func activeOperation(op *Operation) bool {
	return op != nil && (op.Status == StatusRunning || isRestartPending(op))
}

func isRestartPending(op *Operation) bool {
	return op != nil && op.Status == StatusSucceeded && op.Stage == StageRestartPending
}

func cloneOperation(op *Operation) *Operation {
	if op == nil {
		return nil
	}
	copyOp := *op
	if op.TargetVersion != nil {
		v := *op.TargetVersion
		copyOp.TargetVersion = &v
	}
	if op.FinishedAt != nil {
		v := *op.FinishedAt
		copyOp.FinishedAt = &v
	}
	if op.Progress != nil {
		p := *op.Progress
		copyOp.Progress = &p
	}
	if op.Error != nil {
		e := *op.Error
		e.Params = cloneStringMap(op.Error.Params)
		copyOp.Error = &e
	}
	return &copyOp
}

func failureOperationError(err error) *OperationError {
	var domainErr Error
	if errors.As(err, &domainErr) && domainErr.Code != "" {
		msg := domainErr.Message
		if msg == "" {
			msg = "系统更新失败，请重试"
		}
		enMsg := domainErr.EnMessage
		if enMsg == "" {
			enMsg = "System update failed; please retry."
		}
		return &OperationError{
			Code:      domainErr.Code,
			Message:   msg,
			EnMessage: enMsg,
			Params:    cloneStringMap(domainErr.Params),
		}
	}
	return &OperationError{
		Code:      "SYSTEM_UPDATE_FAILED",
		Message:   "系统更新未能完成，请重试或手动替换发布包",
		EnMessage: "System update did not complete; retry or replace the release binary manually.",
	}
}

func newOperationID() (string, error) {
	var buf [12]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf[:]), nil
}
