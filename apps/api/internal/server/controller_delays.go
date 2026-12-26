package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/problem"
)

const (
	probeURLCacheTTL     = 30 * time.Second
	coreProxyCacheTTL    = 5 * time.Second
	rulesSummaryCacheTTL = 1 * time.Second
	batchDelayWorkers    = 64
	batchCloseWorkers    = 32
	batchDelayFlushSize  = 32
	batchDelayFlushWait  = 40 * time.Millisecond
	maxBatchCloseIDs     = 20000
)

type probeValidationKey struct {
	seq uint64
	url string
}

type probeValidationEntry struct {
	expiresAt time.Time
	err       error
}

type probeValidationCache struct {
	mu      sync.Mutex
	entries map[probeValidationKey]probeValidationEntry
}

func newProbeValidationCache() *probeValidationCache {
	return &probeValidationCache{entries: make(map[probeValidationKey]probeValidationEntry, 16)}
}

func (s *Server) validateProbeURLCached(ctx context.Context, raw string) error {
	if s.probeURLCache == nil || s.dbWriteSeq == nil {
		return s.validateProbeURL(ctx, raw)
	}
	seq := s.dbWriteSeq.Load()
	key := probeValidationKey{seq: seq, url: raw}
	now := time.Now()
	s.probeURLCache.mu.Lock()
	if entry, ok := s.probeURLCache.entries[key]; ok && now.Before(entry.expiresAt) {
		s.probeURLCache.mu.Unlock()
		return entry.err
	}
	s.probeURLCache.mu.Unlock()

	err := s.validateProbeURL(ctx, raw)
	if err == nil && s.dbWriteSeq.Load() == seq {
		s.probeURLCache.mu.Lock()
		if len(s.probeURLCache.entries) >= 256 {
			clear(s.probeURLCache.entries)
		}
		s.probeURLCache.entries[key] = probeValidationEntry{
			expiresAt: now.Add(probeURLCacheTTL),
			err:       nil,
		}
		s.probeURLCache.mu.Unlock()
	}
	return err
}

type coreProxyEntry struct {
	expiresAt time.Time
	proxy     *url.URL
}

type coreProxyTTLCache struct {
	mu      sync.Mutex
	entries map[string]coreProxyEntry
	flight  singleflight.Group
}

func newCoreProxyTTLCache() *coreProxyTTLCache {
	return &coreProxyTTLCache{entries: make(map[string]coreProxyEntry, 8)}
}

func (s *Server) cachedCoreProxy(ctx context.Context, target coreclient.Endpoint) (*url.URL, error) {
	if s.coreProxyCache == nil {
		return coreclient.CoreProxy(ctx, target)
	}
	key := target.Id + "\x00" + target.SourceVersion + "\x00" + ptr(target.MixedProxyAddress)
	now := time.Now()
	s.coreProxyCache.mu.Lock()
	if entry, ok := s.coreProxyCache.entries[key]; ok && now.Before(entry.expiresAt) {
		s.coreProxyCache.mu.Unlock()
		return entry.proxy, nil
	}
	s.coreProxyCache.mu.Unlock()

	val, err, _ := s.coreProxyCache.flight.Do(key, func() (any, error) {
		proxy, callErr := coreclient.CoreProxy(ctx, target)
		if callErr != nil {
			return nil, callErr
		}
		s.coreProxyCache.mu.Lock()
		if len(s.coreProxyCache.entries) >= 64 {
			clear(s.coreProxyCache.entries)
		}
		s.coreProxyCache.entries[key] = coreProxyEntry{
			expiresAt: time.Now().Add(coreProxyCacheTTL),
			proxy:     proxy,
		}
		s.coreProxyCache.mu.Unlock()
		return proxy, nil
	})
	if err != nil {
		return nil, err
	}
	proxy, _ := val.(*url.URL)
	return proxy, nil
}

type rulesSummaryEntry struct {
	expiresAt time.Time
	encoded   []byte
}

type rulesSummaryFlight struct {
	mu      sync.Mutex
	entries map[string]rulesSummaryEntry
	flight  singleflight.Group
}

func newRulesSummaryFlight() *rulesSummaryFlight {
	return &rulesSummaryFlight{entries: make(map[string]rulesSummaryEntry, 8)}
}

func (s *Server) fetchRulesSummary(ctx context.Context, ep coreclient.Endpoint) ([]byte, int, error) {
	key := ep.Id + "\x00" + ep.SourceVersion
	if s.rulesSummaryCache != nil {
		now := time.Now()
		s.rulesSummaryCache.mu.Lock()
		if entry, ok := s.rulesSummaryCache.entries[key]; ok && now.Before(entry.expiresAt) {
			s.rulesSummaryCache.mu.Unlock()
			return entry.encoded, http.StatusOK, nil
		}
		s.rulesSummaryCache.mu.Unlock()

		var failureStatus int
		val, err, _ := s.rulesSummaryCache.flight.Do(key, func() (any, error) {
			raw, status, callErr := coreclient.Call(ctx, ep, http.MethodGet, "/rules", nil, nil)
			if callErr != nil {
				failureStatus = status
				return nil, callErr
			}
			encoded, sumErr := summarizeRulesJSON(raw)
			if sumErr != nil {
				failureStatus = http.StatusBadGateway
				return nil, sumErr
			}
			s.rulesSummaryCache.mu.Lock()
			if len(s.rulesSummaryCache.entries) >= 32 {
				clear(s.rulesSummaryCache.entries)
			}
			s.rulesSummaryCache.entries[key] = rulesSummaryEntry{
				expiresAt: time.Now().Add(rulesSummaryCacheTTL),
				encoded:   encoded,
			}
			s.rulesSummaryCache.mu.Unlock()
			return encoded, nil
		})
		if err != nil {
			if failureStatus == 0 {
				failureStatus = http.StatusBadGateway
			}
			return nil, failureStatus, err
		}
		encoded, _ := val.([]byte)
		return encoded, http.StatusOK, nil
	}
	raw, status, err := coreclient.Call(ctx, ep, http.MethodGet, "/rules", nil, nil)
	if err != nil {
		return nil, status, err
	}
	encoded, err := summarizeRulesJSON(raw)
	if err != nil {
		return nil, http.StatusBadGateway, err
	}
	return encoded, http.StatusOK, nil
}

func insertTopStat(top []contract.RuleHitStat, cand contract.RuleHitStat) []contract.RuleHitStat {
	const limit = 5
	if len(top) == limit && cand.Count <= top[limit-1].Count {
		return top
	}
	top = append(top, cand)
	sort.Slice(top, func(i, j int) bool {
		if top[i].Count != top[j].Count {
			return top[i].Count > top[j].Count
		}
		return top[i].Index < top[j].Index
	})
	if len(top) > limit {
		top = top[:limit]
	}
	return top
}

func summarizeRulesJSON(raw []byte) ([]byte, error) {
	var payload struct {
		Rules []struct {
			Type    string `json:"type"`
			Payload string `json:"payload"`
			Proxy   string `json:"proxy"`
			Extra   *struct {
				HitCount  *int64 `json:"hitCount"`
				MissCount *int64 `json:"missCount"`
			} `json:"extra"`
		} `json:"rules"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, problem.ControllerIssueLocalized(contract.CoreBadResponse, http.StatusBadGateway, "无法解析内核规则列表。", "Unable to parse core rules response.")
	}
	summary := contract.RulesSummary{
		RulesCount: len(payload.Rules),
		TopHit:     make([]contract.RuleHitStat, 0, 5),
		TopMiss:    make([]contract.RuleHitStat, 0, 5),
	}
	for i, rule := range payload.Rules {
		if rule.Extra == nil {
			continue
		}
		if rule.Extra.HitCount != nil && *rule.Extra.HitCount >= 0 {
			c := *rule.Extra.HitCount
			summary.MeasuredHit++
			summary.TotalHit += c
			summary.TopHit = insertTopStat(summary.TopHit, contract.RuleHitStat{
				Index:   i,
				Type:    rule.Type,
				Payload: rule.Payload,
				Proxy:   rule.Proxy,
				Count:   c,
			})
		}
		if rule.Extra.MissCount != nil && *rule.Extra.MissCount >= 0 {
			c := *rule.Extra.MissCount
			summary.MeasuredMiss++
			summary.TotalMiss += c
			summary.TopMiss = insertTopStat(summary.TopMiss, contract.RuleHitStat{
				Index:   i,
				Type:    rule.Type,
				Payload: rule.Payload,
				Proxy:   rule.Proxy,
				Count:   c,
			})
		}
	}
	return json.Marshal(summary)
}

func (s *Server) handleCloseBatch(w http.ResponseWriter, r *http.Request, ep coreclient.Endpoint, body object) {
	rawIDs, ok := body["ids"].([]any)
	if !ok {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_CORE_QUERY", "ids 必须是字符串数组", "ids must be an array of strings.")
		return
	}
	if len(rawIDs) > maxBatchCloseIDs {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_CORE_QUERY", "单次关闭的连接数超过上限", "Too many connection IDs in one batch.")
		return
	}
	ids := make([]string, 0, len(rawIDs))
	seen := make(map[string]struct{}, len(rawIDs))
	for _, item := range rawIDs {
		cid, isStr := item.(string)
		if !isStr || !coreclient.SafeSegment(cid) {
			problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ITEM_NAME", "连接 ID 无效", "Invalid connection ID.")
			return
		}
		if _, dup := seen[cid]; dup {
			continue
		}
		seen[cid] = struct{}{}
		ids = append(ids, cid)
	}
	ctx := r.Context()
	sem := make(chan struct{}, min(batchCloseWorkers, len(ids)))
	var wg sync.WaitGroup
	var mu sync.Mutex
	var closed, missing, firstStatus int
	var firstErr error
	for _, cid := range ids {
		sem <- struct{}{}
		if ctx.Err() != nil {
			break
		}
		wg.Go(func() {
			defer func() { <-sem }()
			_, status, err := coreclient.Call(ctx, ep, http.MethodDelete, "/connections/"+url.PathEscape(cid), nil, nil)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case status == http.StatusNotFound:
				missing++
			case err == nil:
				closed++
			case firstErr == nil:
				firstErr, firstStatus = err, status
			}
		})
	}
	wg.Wait()
	failed := len(ids) - closed - missing
	counts := map[string]int{"closed": closed, "missing": missing, "failed": failed}
	result := "ok"
	if failed > 0 {
		result = "error"
	}
	detail, _ := json.Marshal(counts)
	s.auditRequest(r, "core.closeBatch", ep.Id, ep.Kind, result, string(detail))
	if ctx.Err() != nil {
		return
	}
	if failed == len(ids) && firstErr != nil {
		problem.WriteControllerError(w, r, firstStatus, firstErr)
		return
	}
	problem.WriteJSON(w, http.StatusOK, counts)
}

func (s *Server) BatchDelays(w http.ResponseWriter, r *http.Request, id string, params contract.BatchDelaysParams) {
	ep, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	principal := requestPrincipal(r.Context())
	if !principal.CanOperateBackend(ep.Id) {
		problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "当前账号对该后端控制器仅有只读权限", "Your account only has read-only access to this backend controller.")
		return
	}
	if ep.Kind == "dae" {
		problem.WriteCoded(w, r, http.StatusBadRequest, "CORE_UNSUPPORTED_OP", "此内核不支持批量测速", "This core does not support batch delay probing.")
		return
	}
	var req contract.BatchDelayRequest
	if !problem.DecodeJSON(w, r, &req, maxInput) {
		return
	}
	if req.Timeout < 1 || req.Timeout > 60000 {
		problem.WriteErr(w, r, http.StatusBadRequest, errInvalidCoreQuery)
		return
	}
	if len(req.Targets) > 10000 {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_CORE_QUERY", "单次测速节点数超过上限", "Too many delay targets in one batch.")
		return
	}
	r = r.WithContext(withRequestEndpoint(r.Context(), ep))
	if err := s.withSource(r.Context(), ep, func() error { return nil }); err != nil {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	if err := s.validateProbeURLCached(r.Context(), req.Url); err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}

	type uniqueProbe struct {
		provider string
		name     string
		keys     []string
	}
	byTarget := make(map[string]*uniqueProbe, len(req.Targets))
	probes := make([]*uniqueProbe, 0, len(req.Targets))
	for _, t := range req.Targets {
		if !coreclient.SafeSegment(t.Name) {
			problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ITEM_NAME", "项目名称无效", "Invalid item name.")
			return
		}
		prov := ptr(t.Provider)
		if prov != "" && !coreclient.SafeSegment(prov) {
			problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ITEM_NAME", "项目名称无效", "Invalid item name.")
			return
		}
		dedupKey := prov + "\x00" + t.Name
		if existing, exists := byTarget[dedupKey]; exists {
			existing.keys = append(existing.keys, t.Key)
			continue
		}
		p := &uniqueProbe{provider: prov, name: t.Name, keys: []string{t.Key}}
		byTarget[dedupKey] = p
		probes = append(probes, p)
	}

	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(5 * time.Minute))
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)

	if len(probes) == 0 {
		return
	}

	flusher, canFlush := w.(http.Flusher)
	query := map[string]string{
		"url":     req.Url,
		"timeout": strconv.Itoa(req.Timeout),
	}

	type probeOutcome struct {
		keys   []string
		result contract.BatchDelayResult
	}
	resultsCh := make(chan probeOutcome, min(len(probes), batchDelayWorkers*2))
	ctx := r.Context()
	sem := make(chan struct{}, min(batchDelayWorkers, len(probes)))
	var wg sync.WaitGroup
	for _, p := range probes {
		wg.Add(1)
		go func(probe *uniqueProbe) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			var targetPath string
			if probe.provider != "" {
				targetPath = "/providers/proxies/" + url.PathEscape(probe.provider) + "/" + url.PathEscape(probe.name) + "/healthcheck"
			} else {
				targetPath = "/proxies/" + url.PathEscape(probe.name) + "/delay"
			}
			probeCtx, cancel := context.WithTimeout(ctx, time.Duration(req.Timeout)*time.Millisecond+3*time.Second)
			raw, status, err := coreclient.Call(probeCtx, ep, http.MethodGet, targetPath, query, nil)
			cancel()
			outcome := probeOutcome{keys: probe.keys}
			if err != nil {
				if errors.Is(probeCtx.Err(), context.DeadlineExceeded) || status == http.StatusGatewayTimeout {
					timedOut := true
					outcome.result.Timeout = &timedOut
				} else {
					msg := problem.LocalizeFromError(r, err)
					outcome.result.Error = &msg
				}
			} else {
				var reply struct {
					Delay *int `json:"delay"`
				}
				if json.Unmarshal(raw, &reply) == nil && reply.Delay != nil && *reply.Delay > 0 {
					d := *reply.Delay
					outcome.result.Delay = &d
				} else {
					msg := problem.LocalizeFromError(r, problem.NewLocalizedError("CORE_DELAY_INVALID", "", "延迟响应无效", "Invalid delay response."))
					outcome.result.Error = &msg
				}
			}
			select {
			case resultsCh <- outcome:
			case <-ctx.Done():
			}
		}(p)
	}
	go func() {
		wg.Wait()
		close(resultsCh)
	}()

	chunk := make(map[string]contract.BatchDelayResult, batchDelayFlushSize)
	flush := func() {
		if len(chunk) == 0 {
			return
		}
		line, err := json.Marshal(contract.BatchDelayChunk{Results: chunk})
		if err == nil {
			_, _ = w.Write(line)
			_, _ = w.Write([]byte{'\n'})
			if canFlush {
				flusher.Flush()
			}
		}
		clear(chunk)
	}

	timer := time.NewTimer(batchDelayFlushWait)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case outcome, open := <-resultsCh:
			if !open {
				flush()
				return
			}
			for _, k := range outcome.keys {
				chunk[k] = outcome.result
			}
			if len(chunk) >= batchDelayFlushSize {
				flush()
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(batchDelayFlushWait)
			}
		case <-timer.C:
			flush()
			timer.Reset(batchDelayFlushWait)
		}
	}
}
