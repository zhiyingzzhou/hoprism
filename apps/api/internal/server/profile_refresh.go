package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"golang.org/x/sync/errgroup"

	"hoprism/internal/contract"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

func (s *Server) refreshVia(ctx context.Context, id, via string, scheduledAt *time.Time) error {
	owner := s.instanceID()
	generation := requestGeneration(ctx)
	ep, haveEndpoint := requestEndpoint(ctx)
	var expected *string
	if haveEndpoint {
		expected = &ep.SourceVersion
	}
	var previousInput, previousSummary []byte
	readProfile := func(input, summary *[]byte) error {
		return s.reader().QueryRowContext(ctx, `SELECT input,summary FROM profiles WHERE backend=? AND id=?`, owner, id).Scan(input, summary)
	}
	err := s.withDBCommitLock(generation, owner, expected, true, func() error {
		if generation == "" {
			if err := s.getKV("panel-generation", &generation); err != nil {
				return err
			}
		}
		if !haveEndpoint {
			var err error
			ep, err = s.endpoint(owner)
			if err != nil {
				return err
			}
		}
		return readProfile(&previousInput, &previousSummary)
	})
	if err != nil {
		return err
	}
	previous, err := profileSummary(previousSummary)
	if err != nil || (scheduledAt != nil && !profileDue(previous, *scheduledAt)) {
		return err
	}
	var input contract.ProfileInput
	if err := json.Unmarshal(previousInput, &input); err != nil {
		return err
	}
	if input.Url == "" {
		return problem.NewLocalizedError("NO_PROFILE_URL", "url", "本地配置没有订阅 URL", "Local profile has no subscription URL.")
	}

	// Download and render outside the locks. Both refresh paths must still own
	// the same source and profile when the result or retry schedule is saved.
	ctx = withRequestEndpoint(withRequestGeneration(ctx, generation), ep)
	entry, _, prepareErr := s.prepareProfile(ctx, id, input, true, via, s, nil)
	err = s.withDBCommitLock(generation, owner, &ep.SourceVersion, true, func() error {
		var currentInput, currentSummary []byte
		if err := readProfile(&currentInput, &currentSummary); err != nil {
			return err
		}
		if !bytes.Equal(currentInput, previousInput) || !bytes.Equal(currentSummary, previousSummary) {
			return errProfileConflict
		}
		if prepareErr == nil {
			if err := s.verifyEnhancementsUnchanged(entry.enhancementsDigest); err != nil {
				return err
			}
			return entry.store(ctx, s.db)
		}
		_, saveErr := s.db.ExecContext(ctx, `UPDATE profiles SET summary=json_patch(summary,?) WHERE backend=? AND id=?`, profileFailurePatch(previous, "refresh-error"), owner, id)
		if saveErr != nil {
			return problem.NewLocalizedError("REFRESH_RETRY_SAVE_FAILED", "", "订阅更新失败，未能保存重试计划", "Profile refresh failed and retry schedule could not be saved.")
		}
		return nil
	})
	if scheduledAt != nil && ctx.Err() == nil && !problem.IsConflict(err) {
		if err != nil || prepareErr != nil {
			s.metrics.ObserveRefresh("error")
		} else {
			s.metrics.ObserveRefresh("ok")
		}
	}
	if err != nil {
		return err
	}
	if scheduledAt != nil && prepareErr != nil && ctx.Err() == nil {
		s.notifyWithDedup(ctx, subscriptionAlert{
			dedupKey:   "refresh-err:" + owner + ":" + id,
			event:      "profile.refresh_error",
			backend:    ep.Name,
			profile:    previous.Name,
			refreshErr: prepareErr,
		}, *scheduledAt)
	}
	return prepareErr
}

func (s *Server) RefreshProfile(w http.ResponseWriter, r *http.Request, backend, id string, params contract.RefreshProfileParams) {
	if params.Via != nil && !params.Via.Valid() {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_PARAM", "不支持的订阅下载方式", "Unsupported profile download mode.")
		return
	}
	ctx, cancel := profileRequestContext(w, r)
	defer cancel()
	if err := s.forBackend(backend).refreshVia(ctx, id, string(ptr(params.Via)), nil); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			problem.WriteCoded(w, r, http.StatusNotFound, "PROFILE_NOT_FOUND", "没有此订阅", "Profile not found.")
			return
		}
		s.metrics.ObserveRefresh("error")
		s.auditRequest(r, "profile.refresh", backend, id, "error", "{}")
		subscription.WriteFailure(w, r, err)
		return
	}
	s.metrics.ObserveRefresh("ok")
	s.auditRequest(r, "profile.refresh", backend, id, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) schedule(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			s.scheduledWork(ctx, now)
		}
	}
}

type dueProfile struct{ owner, id string }

func (s *Server) collectScheduledWork(ctx context.Context, now time.Time) []dueProfile {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if err := s.autoBackup(now, false); err != nil {
		logging.Logger().Error("scheduled backup failed", "error", logging.RedactError(err))
	}
	rows, err := s.reader().QueryContext(ctx, `SELECT profiles.backend,profiles.id,summary FROM profiles JOIN backends ON backends.id=profiles.backend WHERE json_extract(summary,'$.remote')`)
	if err != nil {
		return nil
	}
	defer func() { _ = rows.Close() }()
	var due []dueProfile
	for rows.Next() {
		var row dueProfile
		var raw []byte
		if err = rows.Scan(&row.owner, &row.id, &raw); err != nil {
			break
		}
		profile, parseErr := profileSummary(raw)
		if parseErr == nil && profileDue(profile, now) {
			due = append(due, row)
		}
	}
	if rows.Err() != nil {
		return nil
	}
	return due
}

func (s *Server) scheduledWork(ctx context.Context, now time.Time) {
	var refreshes errgroup.Group
	refreshes.SetLimit(4)
	for _, row := range s.collectScheduledWork(ctx, now) {
		if ctx.Err() != nil {
			break
		}
		refreshes.Go(func() error {
			err := s.forBackend(row.owner).refreshVia(ctx, row.id, "configured", &now)
			if err != nil && ctx.Err() == nil && !problem.IsConflict(err) {
				logging.Logger().Warn("scheduled subscription refresh failed", "backend", row.owner, "profile", row.id, "error", logging.RedactError(err))
			}
			return nil
		})
	}
	_ = refreshes.Wait()
	if ctx.Err() != nil {
		return
	}
	s.checkSubscriptionNotifications(ctx, now)
	s.reconcileRestartedBackends(ctx)
}
