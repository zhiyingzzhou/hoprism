package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
)

func (s *Server) explicitView(w http.ResponseWriter, r *http.Request, id string, source, expected string) (coreclient.Endpoint, publicationView, bool) {
	ep, ok := s.coreEndpoint(w, r, id, &source)
	if !ok {
		return ep, publicationView{}, false
	}
	if !ep.Managed {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "PUBLICATION_UNSUPPORTED", "此实例不支持 Mihomo 配置发布", "This backend does not support Mihomo configuration publishing.")
		return ep, publicationView{}, false
	}
	view, err := s.inspect(r.Context(), ep)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取本实例发布记录", "Failed to load publication state.", err)
		return ep, view, false
	}
	if expected == "" || expected != view.State.Version {
		problem.WriteCoded(w, r, http.StatusConflict, "PUBLICATION_CONFLICT", "配置草稿、运行态或实例版本已改变。未写入内核，请刷新后重新确认", "Draft, runtime state, or source version changed. Core unchanged; refresh and retry.")
		return ep, view, false
	}
	return ep, view, true
}

func (s *Server) ReadState(w http.ResponseWriter, r *http.Request, id string, _ contract.ReadStateParams) {
	s = s.forBackend(id)

	ep, ok := s.coreEndpoint(w, r, id, nil)
	if !ok {
		return
	}
	if !ep.Managed {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "PUBLICATION_UNSUPPORTED", "此实例不支持 Mihomo 配置发布", "This backend does not support Mihomo configuration publishing.")
		return
	}
	view, err := s.inspect(r.Context(), ep)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取实例发布记录", "Failed to load publication state.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, view.State)
}

func (s *Server) SaveBaseline(w http.ResponseWriter, r *http.Request, id string, params contract.SaveBaselineParams) {
	var input contract.SaveBaselineJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	cfg, err := readNative(input.Content)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	s = s.forBackend(id)

	_, view, ok := s.explicitView(w, r, id, params.XHoprismSource, params.XHoprismRevision)
	if !ok {
		return
	}
	if view.observationErr != nil {
		problem.WriteControllerError(w, r, http.StatusBadGateway, view.observationErr)
		return
	}
	if err := compareBaseline(cfg, view.Live); err != nil {
		problem.WriteCoded(w, r, http.StatusConflict, "BASELINE_MISMATCH", "提供的基线与实例可观察的设置、规则或节点不符；请提供当前配置", "Baseline does not match observable core settings, rules, or nodes; supply the active config.yaml.")
		return
	}
	sealedBaseline, err := s.sealConfigText(input.Content)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "未保存基线", "Failed to encrypt baseline configuration.", err)
		return
	}
	raw, _ := json.Marshal(sealedBaseline)
	err = s.withRequestCommit(r.Context(), func() error {
		tx, err := s.db.BeginTx(r.Context(), nil)
		if err == nil {
			defer func() { _ = tx.Rollback() }()
			proof, _ := json.Marshal(view.Live.configProof)
			_, err = tx.ExecContext(r.Context(), `INSERT OR REPLACE INTO kv VALUES(?,?),(?,?)`, "baseline:"+id, raw, "baseline-proof:"+id, proof)
			if err == nil {
				_, err = tx.ExecContext(r.Context(), `DELETE FROM kv WHERE k=?`, "uncertain:"+id)
			}
			if err == nil {
				err = tx.Commit()
			}
		}
		return err
	})
	if errors.Is(err, errGenerationChanged) || errors.Is(err, problem.ErrSourceChanged) {
		problem.WriteErr(w, r, 409, err)
		return
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "未保存基线", "Failed to save baseline configuration.", err)
		return
	}
	s.auditRequest(r, "publication.baseline", id, id, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) bootstrapMinimalBaseline(ctx context.Context, id string, view *publicationView) (bool, int, error) {
	if view.observationErr != nil || view.Uncertain != "" || view.Baseline != "" || view.Artifact.Content != "" {
		return false, 0, nil //nolint:nilerr // skip bootstrap cleanly when observation is unavailable.
	}
	content, _, ok := synthesizeMinimalBaseline(view.Live)
	if !ok {
		return false, 0, nil
	}
	sealedBaseline, err := s.sealConfigText(content)
	if err != nil {
		return false, http.StatusInternalServerError, problem.NewLocalizedError("BASELINE_SAVE_FAILED", "", "未能自动初始化基线配置", "Failed to encrypt auto-initialized baseline configuration.")
	}
	raw, _ := json.Marshal(sealedBaseline)
	err = s.withRequestCommit(ctx, func() error {
		tx, err := s.db.BeginTx(ctx, nil)
		if err == nil {
			defer func() { _ = tx.Rollback() }()
			proof, _ := json.Marshal(view.Live.configProof)
			_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO kv VALUES(?,?),(?,?)`, "baseline:"+id, raw, "baseline-proof:"+id, proof)
			if err == nil {
				err = tx.Commit()
			}
		}
		return err
	})
	if errors.Is(err, errGenerationChanged) || errors.Is(err, problem.ErrSourceChanged) {
		return false, http.StatusConflict, err
	}
	if err != nil {
		return false, http.StatusInternalServerError, problem.NewLocalizedError("BASELINE_SAVE_FAILED", "", "未能自动初始化基线配置", "Failed to save auto-initialized baseline configuration.")
	}
	view.Baseline = content
	view.BaselineProof = view.Live.configProof
	has := true
	view.State.HasBaseline = &has
	return true, 0, nil
}

func (s *Server) Activate(w http.ResponseWriter, r *http.Request, id string, params contract.ActivateParams) {
	var input contract.Activation
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	s = s.forBackend(id)

	ep, view, ok := s.explicitView(w, r, id, params.XHoprismSource, input.ExpectedVersion)
	if !ok {
		return
	}
	if _, code, err := s.bootstrapMinimalBaseline(r.Context(), id, &view); err != nil {
		problem.WriteErr(w, r, code, err)
		return
	}
	if !publicationReady(w, r, view) {
		return
	}
	base, err := readNative(view.Baseline)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	var cfg object
	var next contract.State
	var selected map[string]string
	if err := s.withSource(r.Context(), ep, func() error {
		var composeErr error
		cfg, next, selected, composeErr = s.composeNative(base, input, view.State, view.Live)
		return composeErr
	}); err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	mode := unifiedDelayMode(view.UnifiedDelay)
	next.PublishedUnifiedDelay = &mode
	next, code, err := s.publishRemote(r.Context(), ep, view, cfg, next, selected, false, view.draft(next))
	if err != nil {
		s.metrics.ObservePublish("error")
		s.auditRequest(r, "publication.activate", id, input.Profile, "error", "{}")
		problem.WriteErr(w, r, code, err)
		return
	}
	s.metrics.ObservePublish("ok")
	s.auditRequest(r, "publication.activate", id, input.Profile, "ok", "{}")
	problem.WriteJSON(w, http.StatusOK, next)
}

func publicationReady(w http.ResponseWriter, r *http.Request, view publicationView) bool {
	switch {
	case view.observationErr != nil:
		problem.WriteControllerError(w, r, http.StatusBadGateway, view.observationErr)
	case view.Uncertain != "":
		problem.WriteCoded(w, r, http.StatusConflict, "PUBLICATION_UNCERTAIN", "上次应用结果不确定；先核对远端当前配置，并重新提交与运行态相符的基线，面板不会重发", "Previous publish result is uncertain; verify live core config and import a matching baseline before reapplying.")
	case view.Baseline == "":
		problem.WriteCoded(w, r, http.StatusConflict, "BASELINE_REQUIRED", "此实例尚无可信完整基线。请先提供正在运行的原生 config.yaml", "This backend lacks a verified baseline. Provide the running native config.yaml first.")
	case view.confirmedContent() == "":
		problem.WriteCoded(w, r, http.StatusConflict, "RUNTIME_DRIFT_DETECTED", "检测到运行态漂移。请核对目标实例并提交与当前运行态相符的完整基线；未写入内核", "Runtime configuration drift detected; verify and import a matching baseline before publishing.")
	default:
		return true
	}
	return false
}

func changeChoice(ctx context.Context, ep coreclient.Endpoint, group, member string) error {
	method := http.MethodPut
	var body any = object{"name": member}
	if member == "" {
		method = http.MethodDelete
		body = nil
	}
	_, _, err := coreclient.Call(ctx, ep, method, "/proxies/"+url.PathEscape(group), nil, body)
	return err
}

func (s *Server) publishRemote(ctx context.Context, ep coreclient.Endpoint, view publicationView, cfg object, next contract.State, requested map[string]string, exact bool, draft string) (contract.State, int, error) {
	prep, code, err := s.preparePublicationPayload(ctx, ep, view, cfg)
	if err != nil {
		return next, code, err
	}
	live, code, err := s.pushAndVerifyCore(ctx, ep, prep.raw, cfg)
	if err != nil {
		return next, code, err
	}
	live, err = reconcileGroupSelections(ctx, ep, prep.before, live, requested, exact)
	if err != nil {
		return next, http.StatusConflict, err
	}
	err = s.withSource(ctx, ep, func() error {
		var commitErr error
		next, code, commitErr = s.commitPublicationState(ctx, ep, view, prep, live, next, draft)
		return commitErr
	})
	if err != nil && code == http.StatusOK {
		code = http.StatusConflict
	}
	return next, code, err
}

func (s *Server) Revisions(w http.ResponseWriter, r *http.Request, id string, _ contract.RevisionsParams) {
	rows, err := s.reader().Query(`SELECT id,time,state FROM revisions WHERE backend=? ORDER BY time DESC`, id)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "版本读取失败", "Failed to load revisions.", err)
		return
	}
	defer func() { _ = rows.Close() }()
	items := []contract.Revision{}
	for rows.Next() {
		var rev contract.Revision
		var raw []byte
		var state contract.State
		if err := rows.Scan(&rev.Id, &rev.Time, &raw); err != nil || json.Unmarshal(raw, &state) != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "版本读取失败", "Failed to read revision record.", err)
			return
		}
		rev.Profile, rev.Group = state.Profile, state.Group
		items = append(items, rev)
	}
	if err := rows.Err(); err != nil {
		problem.WriteLocalizedError(w, r, 500, "版本读取失败", "Failed to load revisions.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, items)
}

func (s *Server) RestoreRevision(w http.ResponseWriter, r *http.Request, id, revision string, params contract.RestoreRevisionParams) {
	s = s.forBackend(id)

	ep, view, ok := s.explicitView(w, r, id, params.XHoprismSource, params.XHoprismRevision)
	if !ok || !publicationReady(w, r, view) {
		return
	}
	var stateRaw, config, choicesRaw []byte
	var next revisionState
	var selections map[string]string
	err := s.withRequestCommit(r.Context(), func() error {
		return s.reader().QueryRowContext(r.Context(), `SELECT state,config,choices FROM revisions WHERE backend=? AND id=?`, id, revision).Scan(&stateRaw, &config, &choicesRaw)
	})
	if problem.IsConflict(err) {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	if err != nil || json.Unmarshal(stateRaw, &next) != nil || json.Unmarshal(choicesRaw, &selections) != nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "REVISION_NOT_FOUND", "没有此实例的版本", "Revision not found for this backend.")
		return
	}
	plainConfig, decErr := s.openConfigText(string(config))
	if decErr != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "版本读取失败", "Failed to decrypt revision configuration.", decErr)
		return
	}
	cfg, err := readNative(plainConfig)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	_, code, err := s.publishRemote(r.Context(), ep, view, cfg, next.State, selections, true, next.DraftHash)
	if err != nil {
		s.metrics.ObservePublish("error")
		s.auditRequest(r, "publication.restore", id, revision, "error", "{}")
		problem.WriteErr(w, r, code, err)
		return
	}
	s.metrics.ObservePublish("ok")
	s.auditRequest(r, "publication.restore", id, revision, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) RestorePublished(w http.ResponseWriter, r *http.Request, id string, params contract.RestorePublishedParams) {
	s = s.forBackend(id)

	ep, view, ok := s.explicitView(w, r, id, params.XHoprismSource, params.XHoprismRevision)
	if !ok || !publicationReady(w, r, view) {
		return
	}
	if !view.revertedToBaseline() {
		problem.WriteCoded(w, r, http.StatusConflict, "NOT_AT_BASELINE", "当前内核未处于已验证的启动基线，无法直接恢复上次发布。请先核对配置并更新基线。", "Core is not at the verified startup baseline; verify runtime config and update baseline first.")
		return
	}
	cfg, err := readNative(view.Artifact.Content)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	next, code, err := s.publishRemote(r.Context(), ep, view, cfg, view.State, restoredSelections(cfg, view), true, view.Artifact.Draft)
	if err != nil {
		s.metrics.ObservePublish("error")
		s.auditRequest(r, "publication.restore_published", id, view.State.Profile, "error", "{}")
		problem.WriteErr(w, r, code, err)
		return
	}
	s.metrics.ObservePublish("ok")
	s.auditRequest(r, "publication.restore_published", id, view.State.Profile, "ok", "{}")
	problem.WriteJSON(w, http.StatusOK, next)
}

func (s *Server) reconcileRestartedBackends(ctx context.Context) {
	var ids []string
	var ok bool
	s.withLifecycleRLock(func() {
		rows, err := s.reader().QueryContext(ctx, `SELECT id FROM backends ORDER BY (id='primary') DESC,rowid`)
		if err != nil {
			return
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil && id != "" {
				ids = append(ids, id)
			}
		}
		ok = rows.Err() == nil
	})
	if !ok {
		return
	}
	for _, id := range ids {
		if ctx.Err() != nil {
			return
		}
		s.reconcileRestartedBackend(ctx, id)
	}
}

func (s *Server) reconcileRestartedBackend(ctx context.Context, id string) {
	scoped := s.forBackend(id)
	scoped.applyMu.Lock()
	defer scoped.applyMu.Unlock()
	var generation string
	var ep coreclient.Endpoint
	var ready bool
	s.withLifecycleRLock(func() {
		s.bindings.RLock()
		defer s.bindings.RUnlock()
		if err := s.getKV("panel-generation", &generation); err != nil {
			return
		}
		loaded, err := s.endpoint(id)
		if err != nil || !loaded.Managed || !ptr(loaded.AutoRestoreOnRestart) {
			return
		}
		var baseline, uncertain string
		var artifact confirmedPublication
		if err := s.getKV("uncertain:"+loaded.Id, &uncertain); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return
		}
		if uncertain != "" {
			return
		}
		if err := s.getKV("baseline:"+loaded.Id, &baseline); err != nil || baseline == "" {
			return
		}
		if err := s.getKV("publication:"+loaded.Id, &artifact); err != nil || artifact.Content == "" || artifact.Proof == "" {
			return
		}
		ep = loaded
		ready = true
	})
	if !ready {
		return
	}

	reconcileCtx, cancel := context.WithTimeout(withRequestGeneration(ctx, generation), 12*time.Second)
	defer cancel()
	view, err := scoped.inspect(reconcileCtx, ep)
	if err != nil || !view.revertedToBaseline() {
		return
	}
	cfg, err := readNative(view.Artifact.Content)
	if err != nil {
		logging.Logger().Warn("skipped auto-restore: invalid stored publication", "backend", ep.Id, "profile", view.State.Profile, "error", logging.RedactError(err))
		return
	}
	if _, _, err := scoped.publishRemote(reconcileCtx, ep, view, cfg, view.State, restoredSelections(cfg, view), true, view.Artifact.Draft); err != nil {
		s.metrics.ObservePublish("error")
		_ = s.withSource(reconcileCtx, ep, func() error {
			s.recordAudit(nil, "publication.auto_restore", ep.Id, view.State.Profile, "error", "{}")
			return nil
		})
		logging.Logger().Warn("failed to auto-restore published config after core restart", "backend", ep.Id, "profile", view.State.Profile, "error", logging.RedactError(err))
		return
	}
	s.metrics.ObservePublish("ok")
	_ = s.withSource(reconcileCtx, ep, func() error {
		s.recordAudit(nil, "publication.auto_restore", ep.Id, view.State.Profile, "ok", "{}")
		return nil
	})
	logging.Logger().Info("auto-restored published config after core restart", "backend", ep.Id, "profile", view.State.Profile)
}

type preparedPublication struct {
	raw      []byte
	priorRaw []byte
	before   coreObservation
}

func (s *Server) preparePublicationPayload(ctx context.Context, ep coreclient.Endpoint, view publicationView, cfg object) (preparedPublication, int, error) {
	for _, raw := range array(cfg["proxies"]) {
		node := obj(raw)
		if text(node["dialer-proxy"]) != "" {
			if err := validateDialerHop(text(node["name"]), node); err != nil {
				return preparedPublication{}, http.StatusUnprocessableEntity, err
			}
		}
	}
	if err := portableDependencies(cfg); err != nil {
		return preparedPublication{}, http.StatusUnprocessableEntity, err
	}
	raw, err := yaml.Marshal(cfg)
	if err != nil || len(raw) > maxInput {
		return preparedPublication{}, http.StatusUnprocessableEntity, problem.NewLocalizedError("CANDIDATE_YAML_TOO_LARGE", "", "完整候选 YAML 过大或无效", "Rendered candidate YAML is invalid or exceeds 8 MiB.")
	}
	priorContent := view.confirmedContent()
	if priorContent == "" {
		return preparedPublication{}, http.StatusConflict, problem.NewLocalizedError("CURRENT_CONFIG_UNCONFIRMED", "", "无法确认当前配置", "Unable to verify current running configuration.")
	}
	priorCfg, err := readNative(priorContent)
	if err != nil {
		return preparedPublication{}, http.StatusUnprocessableEntity, problem.NewLocalizedError("CONFIRMED_CONFIG_UNREADABLE", "", "已确认的配置不能读取", "Confirmed configuration could not be parsed.")
	}
	priorRaw := []byte(priorContent)
	if view.Live.applyRuntimeSettings(priorCfg) {
		priorRaw, err = yaml.Marshal(priorCfg)
		if err != nil || len(priorRaw) > maxInput {
			return preparedPublication{}, http.StatusUnprocessableEntity, problem.NewLocalizedError("REVISION_ENCODE_FAILED", "", "无法保存当前配置版本", "Failed to serialize current configuration revision.")
		}
	}
	before, err := observeCore(ctx, ep)
	if err != nil || before.runtimeProof != view.Live.runtimeProof || !maps.Equal(before.selections(), view.Live.selections()) {
		return preparedPublication{}, http.StatusConflict, problem.NewLocalizedError("TARGET_STATE_CHANGED", "", "确认之后目标实例已变更；未发送配置，请刷新后再试", "Target backend state changed after verification; config not sent.")
	}
	return preparedPublication{raw: raw, priorRaw: priorRaw, before: before}, http.StatusOK, nil
}

func (s *Server) pushAndVerifyCore(ctx context.Context, ep coreclient.Endpoint, raw []byte, cfg object) (coreObservation, int, error) {
	marker, _ := json.Marshal(key())
	if err := s.withSource(ctx, ep, func() error {
		_, err := s.db.Exec(`INSERT OR REPLACE INTO kv VALUES(?,?)`, "uncertain:"+ep.Id, marker)
		return err
	}); err != nil {
		if errors.Is(err, errGenerationChanged) || errors.Is(err, problem.ErrSourceChanged) {
			return coreObservation{}, http.StatusConflict, err
		}
		return coreObservation{}, http.StatusInternalServerError, problem.NewLocalizedError("PUBLISH_INTENT_SAVE_FAILED", "", "未保存发送意图，未写入内核", "Failed to record publish intent; core not modified.")
	}
	_, code, err := coreclient.Call(ctx, ep, http.MethodPut, "/configs", map[string]string{"force": "true"}, object{"payload": string(raw)})
	if err != nil && (code == 400 || code == 401 || code == 403 || code == 404 || code == 405) {
		if clean := s.withSource(ctx, ep, func() error {
			_, err := s.db.Exec(`DELETE FROM kv WHERE k=? AND value=?`, "uncertain:"+ep.Id, marker)
			return err
		}); clean != nil {
			return coreObservation{}, http.StatusInternalServerError, problem.NewLocalizedError("CORE_REJECTED_DIRTY", "", "内核拒绝配置；操作状态未清理", "Core rejected config and cleanup failed.")
		}
		return coreObservation{}, http.StatusUnprocessableEntity, problem.NewLocalizedError("CORE_REJECTED_CONFIG", "", "目标 Mihomo 拒绝候选配置（校验、权限或版本不支持）；面板未推进发布记录", "Mihomo rejected the candidate config (validation, permissions, or unsupported version); publication state unchanged.")
	}
	if err != nil {
		return coreObservation{}, http.StatusBadGateway, errRemoteUncertain
	}
	live, err := observeCore(ctx, ep)
	if err != nil {
		return coreObservation{}, http.StatusBadGateway, errRemoteUncertain
	}
	if err = compareCandidate(cfg, live); err != nil {
		var u *problem.LocalizedError
		errors.As(errRemoteUncertain, &u)
		return coreObservation{}, http.StatusConflict, problem.NewLocalizedError(
			"REMOTE_UNCERTAIN_MISMATCH",
			"",
			u.Zh+"\n"+problem.LocalizeFromError(nil, err),
			u.En+"\n"+problem.LocalizeFromError(&http.Request{Header: http.Header{"Accept-Language": {"en-US"}}}, err),
		)
	}
	return live, http.StatusOK, nil
}

func reconcileGroupSelections(ctx context.Context, ep coreclient.Endpoint, before, live coreObservation, requested map[string]string, exact bool) (coreObservation, error) {
	desired := maps.Clone(requested)
	if desired == nil {
		desired = map[string]string{}
	}
	if !exact {
		for group, member := range before.selections() {
			if _, explicit := desired[group]; explicit {
				continue
			}
			current, exists := live.Proxies[group]
			if exists && before.Proxies[group].Type == current.Type && (slices.Contains(current.All, member) || (member == "" && current.Fixed != nil)) {
				desired[group] = member
			}
		}
	}
	changed := false
	for _, group := range slices.Sorted(maps.Keys(desired)) {
		member := desired[group]
		current, exists := live.Proxies[group]
		if !exists {
			return live, errRemoteUncertain
		}
		if selected, ok := current.configuredMember(); ok && selected == member {
			continue
		}
		if (member != "" && !slices.Contains(current.All, member)) || changeChoice(ctx, ep, group, member) != nil {
			return live, errRemoteUncertain
		}
		changed = true
	}
	if changed {
		proof := live.runtimeProof
		var err error
		live, err = observeCore(ctx, ep)
		if err != nil || live.runtimeProof != proof {
			return live, errRemoteUncertain
		}
	}
	for group, member := range desired {
		if current, ok := live.Proxies[group].configuredMember(); !ok || current != member {
			return live, errRemoteUncertain
		}
	}
	return live, nil
}

func (s *Server) commitPublicationState(ctx context.Context, ep coreclient.Endpoint, view publicationView, prep preparedPublication, live coreObservation, next contract.State, draft string) (contract.State, int, error) {
	priorState := view.State
	priorDraft := view.Artifact.Draft
	if view.Live.confirms(view.BaselineProof) || (view.Artifact.Proof != "" && !view.Live.confirms(view.Artifact.Proof) && view.matchesBaseline()) {
		priorState = contract.State{Hops: []contract.Hop{}}
		priorDraft = ""
	}
	next.Applied = stamp()
	next.SyncStatus = "in-sync"
	next.Version = ""
	next.HasBaseline = nil
	next.RevertedToBaseline = nil
	next.PendingChanges = nil
	stateRaw, _ := json.Marshal(next)
	sealedContent, err := s.sealConfigText(string(prep.raw))
	if err != nil {
		return next, http.StatusInternalServerError, errRemoteUncertain
	}
	sealedPrior, err := s.sealConfigText(string(prep.priorRaw))
	if err != nil {
		return next, http.StatusInternalServerError, errRemoteUncertain
	}
	liveSelections := live.selections()
	artifact := confirmedPublication{Content: string(prep.raw), Proof: live.configProof, Draft: draft, Selections: liveSelections}
	storedArtifact := confirmedPublication{Content: sealedContent, Proof: live.configProof, Draft: draft, Selections: liveSelections}
	encoded, _ := json.Marshal(storedArtifact)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return next, http.StatusInternalServerError, errRemoteUncertain
	}
	defer func() { _ = tx.Rollback() }()
	previous, _ := json.Marshal(revisionState{State: priorState, DraftHash: priorDraft})
	selections, _ := json.Marshal(prep.before.selections())
	_, err = tx.ExecContext(ctx, `INSERT INTO revisions VALUES(?,?,?,?,?,?)`, key(), ep.Id, stamp(), previous, sealedPrior, selections)
	if err == nil {
		_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO kv VALUES(?,?),(?,?)`, "state:"+ep.Id, stateRaw, "publication:"+ep.Id, encoded)
	}
	if err == nil {
		_, err = tx.ExecContext(ctx, `DELETE FROM kv WHERE k IN (?,?)`, "uncertain:"+ep.Id, "baseline-proof:"+ep.Id)
	}
	if err == nil {
		_, err = tx.Exec(`DELETE FROM revisions WHERE backend=? AND id NOT IN (SELECT id FROM revisions WHERE backend=? ORDER BY time DESC LIMIT 25)`, ep.Id, ep.Id)
	}
	if err != nil || tx.Commit() != nil {
		return next, http.StatusInternalServerError, errRemoteUncertain
	}
	view.Artifact = artifact
	view.Live = live
	view.State = next
	hasBase := true
	reverted := false
	dirty := next.Profile != "" && artifact.Draft != view.draft(next)
	next.HasBaseline = &hasBase
	next.RevertedToBaseline = &reverted
	next.PendingChanges = &dirty
	view.Uncertain, view.BaselineProof = "", ""
	next.Version = view.version(ep)
	return next, http.StatusOK, nil
}

type coreRestartRestore struct {
	generation string
	baseline   string
	artifact   confirmedPublication
	state      contract.State
	selections map[string]string
	live       coreObservation
}

func restoredSelections(cfg object, view publicationView) map[string]string {
	if len(view.Artifact.Selections) > 0 {
		return maps.Clone(view.Artifact.Selections)
	}
	if len(view.State.Hops) < 2 || view.State.Group == "" {
		return nil
	}
	suffix := fmt.Sprintf("·%d·%s", len(view.State.Hops), view.State.Hops[len(view.State.Hops)-1].Node)
	proxies := array(cfg["proxies"])
	for i := len(proxies) - 1; i >= 0; i-- {
		node := obj(proxies[i])
		name := text(node["name"])
		if text(node["dialer-proxy"]) != "" && (strings.HasPrefix(name, "HP·") || strings.HasPrefix(name, "RD·")) && strings.HasSuffix(name, suffix) {
			return map[string]string{view.State.Group: name}
		}
	}
	return nil
}

func (s *Server) snapshotForCoreRestart(ctx context.Context, ep coreclient.Endpoint) *coreRestartRestore {
	if !ep.Managed {
		return nil
	}
	view, err := s.publicationSnapshot(ctx, ep)
	if err != nil || view.Uncertain != "" || view.Baseline == "" || view.Artifact.Content == "" || view.Artifact.Proof == "" {
		return nil
	}
	view.Live, view.observationErr = observeCore(ctx, ep)
	view.applyObservationStatus(ep)
	if view.State.SyncStatus != "in-sync" {
		return nil
	}
	return &coreRestartRestore{
		generation: requestGeneration(ctx),
		baseline:   view.Baseline,
		artifact:   view.Artifact,
		state:      view.State,
		selections: view.Live.selections(),
		live:       view.Live,
	}
}

func (s *Server) savePublicationProof(ctx context.Context, id string, artifact confirmedPublication) error {
	sealedContent, err := s.sealConfigText(artifact.Content)
	if err != nil {
		return err
	}
	artifact.Content = sealedContent
	encoded, err := json.Marshal(artifact)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO kv VALUES(?,?)`, "publication:"+id, encoded); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM kv WHERE k=?`, "uncertain:"+id); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Server) restorePublishedAfterRestart(ctx context.Context, ep coreclient.Endpoint, snap *coreRestartRestore) {
	if snap == nil {
		return
	}
	ctx = withRequestGeneration(ctx, snap.generation)
	waitCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	// Poll core readiness without holding applyMu so read-only serialized routes stay responsive.
	restartDeadline := time.Now().Add(4 * time.Second)
	var live coreObservation
	for {
		observed, err := observeCore(waitCtx, ep)
		if err == nil && observed.configProof != snap.live.configProof {
			live = observed
			break
		}
		if err == nil && time.Now().After(restartDeadline) {
			return
		}
		select {
		case <-waitCtx.Done():
			return
		case <-time.After(150 * time.Millisecond):
		}
	}
	s.applyMu.Lock()
	defer s.applyMu.Unlock()
	if err := s.withSource(ctx, ep, func() error {
		var latest confirmedPublication
		if err := s.getKV("publication:"+ep.Id, &latest); err != nil {
			return err
		}
		plain, err := s.openConfigText(latest.Content)
		if err != nil {
			return err
		}
		latest.Content = plain
		if !latest.equal(snap.artifact) {
			return errProfileConflict
		}
		var pending string
		if err := s.getKV("uncertain:"+ep.Id, &pending); !errors.Is(err, sql.ErrNoRows) {
			return errProfileConflict
		}
		return nil
	}); err != nil {
		return
	}
	cfg, err := readNative(snap.artifact.Content)
	if err != nil {
		return
	}
	if compareCandidate(cfg, live) == nil {
		updated := snap.artifact
		updated.Proof = live.configProof
		_ = s.withSource(ctx, ep, func() error {
			return s.savePublicationProof(ctx, ep.Id, updated)
		})
		return
	}
	if !baselineMatchesLive(snap.baseline, live) {
		return
	}
	snap.live.applyRuntimeSettings(cfg)
	raw, err := yaml.Marshal(cfg)
	if err != nil || len(raw) > maxInput {
		return
	}
	pushCtx, pushCancel := context.WithTimeout(ctx, 20*time.Second)
	defer pushCancel()
	newLive, _, err := s.pushAndVerifyCore(pushCtx, ep, raw, cfg)
	if err != nil {
		logging.Logger().Warn("failed to restore published config after core restart", "backend", ep.Id, "profile", snap.state.Profile, "error", logging.RedactError(err))
		return
	}
	reconciled, err := reconcileGroupSelections(pushCtx, ep, live, newLive, snap.selections, true)
	if err != nil {
		logging.Logger().Warn("failed to reconcile proxy selections after core restart", "backend", ep.Id, "profile", snap.state.Profile, "error", logging.RedactError(err))
		return
	}
	newLive = reconciled
	if err := s.withSource(ctx, ep, func() error {
		return s.savePublicationProof(ctx, ep.Id, confirmedPublication{
			Content:    string(raw),
			Proof:      newLive.configProof,
			Draft:      snap.artifact.Draft,
			Selections: newLive.selections(),
		})
	}); err != nil {
		logging.Logger().Warn("failed to persist restored publication proof", "backend", ep.Id, "profile", snap.state.Profile, "error", logging.RedactError(err))
		return
	}
	logging.Logger().Info("restored published config after core restart", "backend", ep.Id, "profile", snap.state.Profile)
}

func (s *Server) restorePublishedAfterDisconnect(parent context.Context, ep coreclient.Endpoint, snap *coreRestartRestore) {
	if snap == nil {
		return
	}
	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	expected := ep.SourceVersion
	var sourceOK bool
	s.withLifecycleRLock(func() {
		s.bindings.RLock()
		defer s.bindings.RUnlock()
		if current, err := s.expectedEndpoint(ep.Id, &expected); err == nil {
			ep = current
			sourceOK = true
		}
	})
	if !sourceOK {
		return
	}
	s.restorePublishedAfterRestart(ctx, ep, snap)
}

func (s *Server) publicationProfile(id string) (object, error) {
	config, err := s.config(id)
	if err != nil {
		return nil, err
	}
	if text(config[nativeFormatField]) != nativeFormatVersion {
		return nil, problem.NewLocalizedError("LEGACY_PROFILE_FORMAT", "", "此订阅使用旧版缓存，部分原生 HTTP 提供者或更新语义可能已丢失；请先重新保存或刷新原订阅", "This profile uses an older cached format; re-save or refresh the profile before publishing.")
	}
	return config, nil
}
