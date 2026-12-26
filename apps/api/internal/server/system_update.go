package server

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/problem"
	"hoprism/internal/systemupdate"
)

type restartController struct {
	mu     sync.Mutex
	cancel context.CancelFunc
}

func (rc *restartController) setCancel(fn context.CancelFunc) {
	rc.mu.Lock()
	rc.cancel = fn
	rc.mu.Unlock()
}

func (rc *restartController) trigger() {
	rc.mu.Lock()
	cancel := rc.cancel
	rc.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// Only the deployment's own controller may relay a panel-wide release check.
// Selecting a different backend in the UI must never change that trust boundary.
func (s *Server) updateCheckProxy(ctx context.Context) *url.URL {
	ep, err := s.streamEndpoint("primary", nil)
	if err != nil || (ep.Kind != "mihomo" && ep.Kind != "smart") ||
		ep.URL != normalizedURL(s.cfg.SuggestedURL) {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	proxy, err := coreclient.CoreProxy(ctx, ep)
	if err != nil {
		return nil
	}
	return proxy
}

// CheckSystemUpdate inspects current build metadata, self-update capability, and latest GitHub Release.
func (s *Server) CheckSystemUpdate(w http.ResponseWriter, r *http.Request, params contract.CheckSystemUpdateParams) {
	force := params.Force != nil && *params.Force
	info, err := s.updater.CheckVersion(r.Context(), force)
	if errors.Is(err, context.Canceled) {
		return
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "检查面板版本更新失败", "Failed to check panel updates.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, contractSystemUpdateInfo(info))
}

// ReadSystemUpdateStatus returns the current self-update operation snapshot and rollback candidates.
func (s *Server) ReadSystemUpdateStatus(w http.ResponseWriter, _ *http.Request) {
	status := s.updater.CurrentStatus()
	problem.WriteJSON(w, http.StatusOK, contractSystemUpdateStatus(status))
}

// StartSystemUpdate begins an asynchronous verified self-update or returns the active operation.
func (s *Server) StartSystemUpdate(w http.ResponseWriter, r *http.Request) {
	status, err := s.updater.StartUpdate()
	if err != nil {
		writeSystemUpdateError(w, r, err, "启动面板自更新失败", "Failed to start self-update.")
		return
	}
	target := ""
	if status.Operation != nil && status.Operation.TargetVersion != nil {
		target = *status.Operation.TargetVersion
	}
	s.auditRequest(r, "system.update.start", "", target, "ok", "{}")
	problem.WriteJSON(w, http.StatusOK, contractSystemUpdateStatus(status))
}

// RollbackSystemUpdate atomically stages a backup or built-in container image version for restart.
func (s *Server) RollbackSystemUpdate(w http.ResponseWriter, r *http.Request) {
	var body contract.RollbackSystemUpdateJSONRequestBody
	if !problem.DecodeJSON(w, r, &body, 16<<10) {
		return
	}
	target := strings.TrimSpace(body.Version)
	var install func() (systemupdate.Status, error)
	err := s.withRequestCommit(r.Context(), func() error {
		var reserveErr error
		install, reserveErr = s.updater.ReserveRollback(target)
		return reserveErr
	})
	if problem.IsConflict(err) {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	var status systemupdate.Status
	if err == nil {
		status, err = install()
	}
	if err != nil {
		s.auditRequest(r, "system.update.rollback", "", target, "failed", "{}")
		writeSystemUpdateError(w, r, err, "回滚面板版本失败", "Failed to rollback panel version.")
		return
	}
	s.auditRequest(r, "system.update.rollback", "", target, "ok", "{}")
	problem.WriteJSON(w, http.StatusOK, contractSystemUpdateStatus(status))
}

// RestartSystemForUpdate consumes the staged restart lease and gracefully restarts the server process.
func (s *Server) RestartSystemForUpdate(w http.ResponseWriter, r *http.Request) {
	if err := s.updater.ReserveRestart(); err != nil {
		writeSystemUpdateError(w, r, err, "触发面板重启失败", "Failed to trigger panel restart.")
		return
	}
	target := ""
	if status := s.updater.CurrentStatus(); status.Operation != nil && status.Operation.TargetVersion != nil {
		target = *status.Operation.TargetVersion
	}
	s.recordAudit(r, "system.update.restart", "", target, "ok", "{}")

	payload, err := json.Marshal(contract.SystemUpdateRestartResponse{Restarting: true})
	if err != nil {
		s.updater.RollbackRestart()
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "序列化重启响应失败", "Failed to encode restart response.", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write(payload); err != nil {
		s.updater.RollbackRestart()
		return
	}
	_ = http.NewResponseController(w).Flush()
	s.updater.ScheduleRestart()
}

func writeSystemUpdateError(w http.ResponseWriter, r *http.Request, err error, zhFallback, enFallback string) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, systemupdate.ErrUnsupported):
		status = http.StatusBadRequest
	case errors.Is(err, systemupdate.ErrNoUpdate),
		errors.Is(err, systemupdate.ErrRestartNotPending),
		errors.Is(err, systemupdate.ErrOperationActive):
		status = http.StatusConflict
	case errors.Is(err, systemupdate.ErrRollbackNotFound):
		status = http.StatusNotFound
	}
	var sysErr systemupdate.Error
	if errors.As(err, &sysErr) {
		problem.WriteCoded(w, r, status, sysErr.Code, sysErr.Message, sysErr.EnMessage)
		return
	}
	problem.WriteLocalizedError(w, r, status, zhFallback, enFallback, err)
}

func contractSystemUpdateInfo(info *systemupdate.VersionInfo) contract.SystemUpdateInfo {
	out := contract.SystemUpdateInfo{
		CurrentVersion:  info.CurrentVersion,
		LatestVersion:   info.LatestVersion,
		Channel:         contract.SystemUpdateInfoChannel(info.Channel),
		HasUpdate:       info.HasUpdate,
		CheckSucceeded:  info.CheckSucceeded,
		Deployment:      contract.SystemUpdateInfoDeployment(info.Deployment),
		UpdateMode:      contract.SystemUpdateInfoUpdateMode(info.UpdateMode),
		RestartMode:     contract.SystemUpdateInfoRestartMode(info.RestartMode),
		UpdateSupported: info.UpdateSupported,
		Cached:          info.Cached,
		Build: contract.SystemBuildInfo{
			Version:   info.Build.Version,
			Commit:    info.Build.Commit,
			BuildTime: info.Build.BuildTime,
			BuildType: info.Build.BuildType,
			Platform:  info.Build.Platform,
			Arch:      info.Build.Arch,
		},
	}
	if info.LastCheckedAt != "" {
		checkedAt := info.LastCheckedAt
		out.LastCheckedAt = &checkedAt
	}
	if info.LastAttemptedAt != "" {
		attemptedAt := info.LastAttemptedAt
		out.LastAttemptedAt = &attemptedAt
	}
	if info.UnsupportedReason != "" {
		reason := info.UnsupportedReason
		out.UnsupportedReason = &reason
	}
	if info.UnsupportedReasonCode != "" {
		code := info.UnsupportedReasonCode
		out.UnsupportedReasonCode = &code
	}
	if info.UnsupportedReasonEn != "" {
		reasonEn := info.UnsupportedReasonEn
		out.UnsupportedReasonEn = &reasonEn
	}
	if len(info.UnsupportedReasonParams) > 0 {
		params := maps.Clone(info.UnsupportedReasonParams)
		out.UnsupportedReasonParams = &params
	}
	if info.Warning != "" {
		warning := info.Warning
		out.Warning = &warning
	}
	if info.WarningCode != "" {
		code := info.WarningCode
		out.WarningCode = &code
	}
	if info.WarningEn != "" {
		warningEn := info.WarningEn
		out.WarningEn = &warningEn
	}
	if len(info.WarningParams) > 0 {
		params := maps.Clone(info.WarningParams)
		out.WarningParams = &params
	}
	if info.ReleaseInfo != nil {
		assets := make([]contract.SystemReleaseAsset, 0, len(info.ReleaseInfo.Assets))
		for _, asset := range info.ReleaseInfo.Assets {
			assets = append(assets, contract.SystemReleaseAsset{
				Name: asset.Name,
				Size: asset.Size,
			})
		}
		out.ReleaseInfo = &contract.SystemReleaseInfo{
			TagName:     info.ReleaseInfo.TagName,
			Version:     info.ReleaseInfo.Version,
			Name:        info.ReleaseInfo.Name,
			Body:        info.ReleaseInfo.Body,
			PublishedAt: info.ReleaseInfo.PublishedAt,
			HtmlUrl:     info.ReleaseInfo.HTMLURL,
			Assets:      assets,
		}
	}
	return out
}

func contractSystemUpdateStatus(status systemupdate.Status) contract.SystemUpdateStatus {
	rollbacks := make([]contract.SystemRollbackVersion, 0, len(status.RollbackVersions))
	for _, item := range status.RollbackVersions {
		rb := contract.SystemRollbackVersion{
			Version: item.Version,
			Source:  contract.SystemRollbackVersionSource(item.Source),
		}
		if item.CreatedAt != "" {
			created := item.CreatedAt
			rb.CreatedAt = &created
		}
		if item.SizeBytes > 0 {
			size := item.SizeBytes
			rb.SizeBytes = &size
		}
		if item.SHA256 != "" {
			sha := item.SHA256
			rb.Sha256 = &sha
		}
		if item.DBSchemaVersion > 0 {
			ver := item.DBSchemaVersion
			rb.DbSchemaVersion = &ver
		}
		if item.SchemaCompatible != nil {
			compat := *item.SchemaCompatible
			rb.SchemaCompatible = &compat
		}
		if item.SchemaCompatibility != "" {
			compatMode := contract.SystemRollbackVersionSchemaCompatibility(item.SchemaCompatibility)
			rb.SchemaCompatibility = &compatMode
		}
		rollbacks = append(rollbacks, rb)
	}
	out := contract.SystemUpdateStatus{
		RollbackVersions: rollbacks,
	}
	if status.Operation != nil {
		op := status.Operation
		mapped := &contract.SystemUpdateOperation{
			Id:             op.ID,
			Action:         contract.SystemUpdateOperationAction(op.Action),
			Status:         contract.SystemUpdateOperationStatus(op.Status),
			Stage:          contract.SystemUpdateOperationStage(op.Stage),
			CurrentVersion: op.CurrentVersion,
			TargetVersion:  op.TargetVersion,
			StartedAt:      op.StartedAt,
			UpdatedAt:      op.UpdatedAt,
			FinishedAt:     op.FinishedAt,
			NeedsRestart:   op.NeedsRestart,
		}
		if op.Progress != nil {
			mapped.Progress = &contract.SystemUpdateProgress{
				DownloadedBytes: op.Progress.DownloadedBytes,
				TotalBytes:      op.Progress.TotalBytes,
				Percent:         op.Progress.Percent,
			}
		}
		if op.Error != nil {
			errDTO := &contract.SystemUpdateOperationError{
				Code:    op.Error.Code,
				Message: op.Error.Message,
			}
			if op.Error.EnMessage != "" {
				enMsg := op.Error.EnMessage
				errDTO.EnMessage = &enMsg
			}
			if len(op.Error.Params) > 0 {
				params := maps.Clone(op.Error.Params)
				errDTO.Params = &params
			}
			mapped.Error = errDTO
		}
		out.Operation = mapped
	}
	return out
}
