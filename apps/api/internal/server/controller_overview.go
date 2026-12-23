package server

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/dae"
	"hoprism/internal/platform/problem"
)

type overviewBackendSnapshot struct {
	ep                   coreclient.Endpoint
	profileCount         int
	refreshErrorCount    int
	expiringSoonCount    int
	drafts               map[string]string
	state                contract.State
	baseline             string
	artifact             confirmedPublication
	uncertain            string
	baselineProof        string
	baselineProofInvalid bool
	unifiedDelay         *bool
}

func (s *Server) BackendsOverview(w http.ResponseWriter, r *http.Request) {
	now := time.Now().UTC()
	nowUnix := now.Unix()
	soonCutoff := now.Add(7 * 24 * time.Hour).Unix()

	snapshots, code, localizedErr := s.loadOverviewSnapshots(r.Context(), nowUnix, soonCutoff)
	if localizedErr != nil {
		problem.WriteErr(w, r, code, localizedErr)
		return
	}

	results := make([]contract.BackendHealth, len(snapshots))
	var group errgroup.Group
	group.SetLimit(5)

	for idx, snap := range snapshots {
		group.Go(func() error {
			results[idx] = s.inspectBackendHealth(r, snap)
			return nil
		})
	}
	_ = group.Wait()
	problem.WriteJSON(w, http.StatusOK, results)
}

func (s *Server) loadOverviewSnapshots(ctx context.Context, nowUnix, soonCutoff int64) ([]*overviewBackendSnapshot, int, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	s.bindings.RLock()
	defer s.bindings.RUnlock()

	rows, err := s.reader().QueryContext(ctx, `SELECT id,input FROM backends ORDER BY (id='primary') DESC,rowid`)
	if err != nil {
		return nil, http.StatusInternalServerError, problem.NewLocalizedError("BACKEND_LIST_FAILED", "", "读取后端失败", "Failed to read controller backends.")
	}
	defer func() { _ = rows.Close() }()

	principal := requestPrincipal(ctx)
	var snapshots []*overviewBackendSnapshot
	byID := make(map[string]*overviewBackendSnapshot)
	for rows.Next() {
		var id, raw string
		var input storedBackend
		if rows.Scan(&id, &raw) != nil || json.Unmarshal([]byte(raw), &input) != nil {
			return nil, http.StatusInternalServerError, problem.NewLocalizedError("BACKEND_CORRUPT", "", "实例记录无法读取", "Stored controller record could not be parsed.")
		}
		if principal != nil && !principal.CanReadBackend(id) {
			continue
		}
		ep, decErr := s.decodeConnection(id, input)
		if decErr != nil {
			return nil, http.StatusInternalServerError, problem.NewLocalizedError("CREDENTIALS_DECRYPT_FAILED", "", "无法解密实例凭据", "Failed to decrypt controller credentials.")
		}
		snap := &overviewBackendSnapshot{
			ep:     ep,
			drafts: make(map[string]string),
			state:  contract.State{Hops: []contract.Hop{}},
		}
		snapshots = append(snapshots, snap)
		byID[id] = snap
	}
	if err := rows.Err(); err != nil {
		return nil, http.StatusInternalServerError, problem.NewLocalizedError("BACKEND_LIST_FAILED", "", "实例列表未能完整读取", "Failed to read complete controller list.")
	}
	if len(snapshots) == 0 {
		return snapshots, http.StatusOK, nil
	}

	if profRows, profErr := s.reader().QueryContext(ctx, `SELECT backend, id, summary FROM profiles`); profErr == nil {
		defer func() { _ = profRows.Close() }()
		for profRows.Next() {
			var backendID, profID string
			var raw []byte
			if profRows.Scan(&backendID, &profID, &raw) != nil {
				continue
			}
			snap := byID[backendID]
			if snap == nil {
				continue
			}
			snap.profileCount++
			var meta struct {
				contract.Profile
				DraftHash string `json:"draftHash"`
			}
			if json.Unmarshal(raw, &meta) != nil {
				continue
			}
			if meta.Status == "refresh-error" {
				snap.refreshErrorCount++
			}
			if meta.Usage != nil {
				if expire, ok := (*meta.Usage)["expire"]; ok && expire > nowUnix && expire <= soonCutoff {
					snap.expiringSoonCount++
				}
			}
			snap.drafts[profID] = meta.DraftHash
		}
		if err := profRows.Err(); err != nil {
			return nil, http.StatusInternalServerError, err
		}
	} else {
		return nil, http.StatusInternalServerError, profErr
	}

	kvKeys := make([]any, 0, len(snapshots)*6)
	placeholders := make([]string, 0, len(snapshots)*6)
	for _, snap := range snapshots {
		id := snap.ep.Id
		for _, prefix := range []string{"state:", "uncertain:", "baseline-proof:", "profile-enhancements:"} {
			kvKeys = append(kvKeys, prefix+id)
			placeholders = append(placeholders, "?")
		}
		if snap.ep.Managed {
			for _, prefix := range []string{"baseline:", "publication:"} {
				kvKeys = append(kvKeys, prefix+id)
				placeholders = append(placeholders, "?")
			}
		}
	}
	if len(kvKeys) > 0 {
		// #nosec G202 -- placeholders contains only generated "?" tokens bound via kvKeys.
		kvQuery := `SELECT k, value FROM kv WHERE k IN (` + strings.Join(placeholders, ",") + `)`
		if kvRows, kvErr := s.reader().QueryContext(ctx, kvQuery, kvKeys...); kvErr == nil {
			defer func() { _ = kvRows.Close() }()
			for kvRows.Next() {
				var k string
				var raw []byte
				if kvRows.Scan(&k, &raw) != nil {
					continue
				}
				prefix, backendID, ok := strings.Cut(k, ":")
				if !ok {
					continue
				}
				snap := byID[backendID]
				if snap == nil {
					continue
				}
				switch prefix {
				case "baseline-proof":
					if json.Unmarshal(raw, &snap.baselineProof) != nil {
						snap.baselineProofInvalid = true
					}
				case "baseline", "publication":
					view := publicationView{}
					if err := s.decodePublicationKV(prefix, raw, &view); err != nil {
						return nil, http.StatusInternalServerError, problem.NewLocalizedError("CREDENTIALS_DECRYPT_FAILED", "", "无法解密实例配置", "Failed to decrypt controller configuration.")
					}
					if prefix == "baseline" {
						snap.baseline = view.Baseline
					} else {
						snap.artifact = view.Artifact
					}
				case "state", "uncertain", "profile-enhancements":
					view := publicationView{State: snap.state, UnifiedDelay: snap.unifiedDelay}
					if s.decodePublicationKV(prefix, raw, &view) == nil {
						snap.state = view.State
						switch prefix {
						case "uncertain":
							snap.uncertain = view.Uncertain
						case "profile-enhancements":
							snap.unifiedDelay = view.UnifiedDelay
						}
					}
				}
			}
			if err := kvRows.Err(); err != nil {
				return nil, http.StatusInternalServerError, err
			}
		} else {
			return nil, http.StatusInternalServerError, kvErr
		}
	}

	return snapshots, http.StatusOK, nil
}

func (s *Server) inspectBackendHealth(r *http.Request, snap *overviewBackendSnapshot) contract.BackendHealth {
	ep := snap.ep
	syncStatus := "never-applied"
	if !ep.Managed {
		syncStatus = "unmanaged"
	}
	item := contract.BackendHealth{
		Id:                   ep.Id,
		Name:                 ep.Name,
		Kind:                 ep.Kind,
		SourceVersion:        ep.SourceVersion,
		Managed:              ep.Managed,
		AutoRestoreOnRestart: ep.AutoRestoreOnRestart,
		SyncStatus:           syncStatus,
		ProfileCount:         snap.profileCount,
		RefreshErrorCount:    snap.refreshErrorCount,
		ExpiringSoonCount:    snap.expiringSoonCount,
	}

	state := snap.state
	baseline := snap.baseline
	uncertain := snap.uncertain
	baselineProof := snap.baselineProof
	artifact := snap.artifact
	baselineProofInvalid := snap.baselineProofInvalid

	if state.Profile != "" && artifact.Content != "" {
		view := publicationView{State: state, Baseline: baseline, Artifact: artifact, Drafts: snap.drafts, UnifiedDelay: snap.unifiedDelay}
		item.PendingChanges = artifact.Draft != view.draft(state)
	}
	snap.baseline = ""
	snap.artifact.Content = ""

	probeCtx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	var verRaw, cfgRaw []byte
	var verErr, cfgErr error
	if ep.Kind == "dae" {
		start := time.Now()
		verRaw, _, verErr = dae.Operation(probeCtx, ep, contract.CoreRequest{Op: "version"})
		item.LatencyMs = int(time.Since(start).Milliseconds())
	} else {
		probeGroup, gCtx := errgroup.WithContext(probeCtx)
		probeGroup.Go(func() error {
			start := time.Now()
			verRaw, _, verErr = coreclient.Call(gCtx, ep, http.MethodGet, "/version", nil, nil)
			item.LatencyMs = int(time.Since(start).Milliseconds())
			return verErr
		})
		probeGroup.Go(func() error {
			cfgRaw, _, cfgErr = coreclient.Call(gCtx, ep, http.MethodGet, "/configs", nil, nil)
			return nil
		})
		_ = probeGroup.Wait()
	}
	if verErr != nil {
		msg := problem.LocalizeFromError(r, verErr)
		item.Error = &msg
		if ep.Managed && (uncertain != "" || state.Applied != "" || baseline != "" || baselineProofInvalid) {
			item.SyncStatus = "unknown"
		}
		return item
	}

	item.Reachable = true
	var verReply struct {
		Version      string `json:"version"`
		CoreVersion  string `json:"core_version"`
		BuildVersion string `json:"build_version"`
		Daemon       string `json:"daemon_version"`
		Engine       struct {
			Version string `json:"version"`
		} `json:"engine"`
	}
	if json.Unmarshal(verRaw, &verReply) == nil {
		for _, candidate := range []string{verReply.Version, verReply.CoreVersion, verReply.BuildVersion, verReply.Engine.Version, verReply.Daemon} {
			if candidate != "" {
				item.CoreVersion = &candidate
				break
			}
		}
	}

	if ep.Kind != "dae" && cfgErr == nil {
		var cfg struct {
			Mode string `json:"mode"`
		}
		if json.Unmarshal(cfgRaw, &cfg) == nil && cfg.Mode != "" {
			item.Mode = &cfg.Mode
		}
	}

	if !ep.Managed {
		item.SyncStatus = "unmanaged"
		return item
	}
	if baselineProofInvalid {
		item.SyncStatus = "unknown"
		return item
	}
	switch {
	case uncertain != "":
		item.SyncStatus = "unknown"
	case artifact.Proof == "" && baseline == "" && state.Applied == "":
		item.SyncStatus = "never-applied"
	default:
		var preloaded []byte
		if cfgErr == nil {
			preloaded = cfgRaw
		}
		if live, obsErr := observeCoreWithConfig(probeCtx, ep, preloaded); obsErr == nil {
			view := publicationView{
				State:         state,
				Baseline:      baseline,
				BaselineProof: baselineProof,
				Artifact:      artifact,
				Uncertain:     uncertain,
				Live:          live,
			}
			status, reverted := view.classifySyncStatus()
			item.SyncStatus = status
			if reverted {
				item.RevertedToBaseline = &reverted
			}
		} else {
			item.SyncStatus = "unknown"
		}
	}
	return item
}
