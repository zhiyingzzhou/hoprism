package server

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"hoprism/internal/coreclient"
	"hoprism/internal/platform/problem"
)

type ctxEndpointKey struct{}
type ctxGenerationKey struct{}

var errGenerationChanged = problem.NewLocalizedError(
	"GENERATION_CHANGED",
	"",
	"面板已从备份恢复，旧请求未执行。请重新打开页面。",
	"The panel was restored from a backup; this stale request was aborted. Please reload.",
)

type generationMismatchError struct {
	current string
}

func (e generationMismatchError) Error() string             { return errGenerationChanged.Error() }
func (e generationMismatchError) Unwrap() error             { return errGenerationChanged }
func (e generationMismatchError) CurrentGeneration() string { return e.current }

func withRequestEndpoint(ctx context.Context, ep coreclient.Endpoint) context.Context {
	return context.WithValue(ctx, ctxEndpointKey{}, ep)
}

func requestEndpoint(ctx context.Context) (coreclient.Endpoint, bool) {
	ep, ok := ctx.Value(ctxEndpointKey{}).(coreclient.Endpoint)
	return ep, ok
}

func withRequestGeneration(ctx context.Context, gen string) context.Context {
	return context.WithValue(ctx, ctxGenerationKey{}, gen)
}

func requestGeneration(ctx context.Context) string {
	gen, _ := ctx.Value(ctxGenerationKey{}).(string)
	return gen
}

type boundaryMode uint8

const (
	localBoundary boundaryMode = iota
	stagedBoundary
	restoreBoundary
	streamBoundary
)

type accessPolicy uint8

const (
	accessPublic accessPolicy = iota
	accessAuthenticated
	accessAdmin
	accessBackendFiltered
	accessBackendReadonly
	accessBackendOperate
)

type routePolicy struct {
	mode      boundaryMode
	serialize bool
	access    accessPolicy
}

// Check generated metadata against the actual mux, including the HTTP method and base path.
type policyMux struct {
	*http.ServeMux
	server     *Server
	registered int
}

func (m *policyMux) HandleFunc(pattern string, handler func(http.ResponseWriter, *http.Request)) {
	policy, ok := routePolicies[pattern]
	if !ok {
		panic("missing route boundary: " + pattern)
	}
	if m.server != nil {
		handler = m.server.wrapAccessPolicy(policy, handler)
	}
	m.ServeMux.HandleFunc(pattern, handler)
	m.registered++
}

// Network and script work may span a restore. Revalidate both identities at each DB boundary.
func (s *Server) withSource(ctx context.Context, ep coreclient.Endpoint, fn func() error) error {
	return s.withDBCommitLock(requestGeneration(ctx), ep.Id, &ep.SourceVersion, false, fn)
}

func (s *Server) withRequestCommit(ctx context.Context, fn func() error) error {
	if ep, ok := requestEndpoint(ctx); ok {
		return s.withSource(ctx, ep, fn)
	}
	return s.withDBCommitLock(requestGeneration(ctx), "", nil, false, fn)
}

func (s *Server) withLifecycleRLock(fn func()) {
	if s == nil || s.lifecycle == nil {
		fn()
		return
	}
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	fn()
}

func (s *Server) withDBCommitLock(expectedGen, backendID string, expectedSource *string, needApply bool, fn func() error) error {
	if needApply && s != nil {
		target := s
		if backendID != "" {
			target = s.forBackend(backendID)
		}
		if target.applyMu != nil {
			target.applyMu.Lock()
			defer target.applyMu.Unlock()
		}
	}
	if s != nil && s.lifecycle != nil {
		s.lifecycle.RLock()
		defer s.lifecycle.RUnlock()
	}
	if backendID != "" && s != nil && s.bindings != nil {
		s.bindings.RLock()
		defer s.bindings.RUnlock()
	}
	if expectedGen != "" {
		var currentGen string
		if err := s.getKV("panel-generation", &currentGen); err != nil {
			return err
		}
		if currentGen != expectedGen {
			return generationMismatchError{current: currentGen}
		}
	}
	if backendID != "" {
		if _, err := s.expectedEndpoint(backendID, expectedSource); err != nil {
			if errors.Is(err, problem.ErrSourceChanged) {
				return err
			}
			return problem.NewLocalizedError("BACKEND_NOT_FOUND", "backend", "找不到后端", "Controller backend not found.")
		}
	}
	return fn()
}

func (s *Server) instanceBoundary(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		policy := routePolicies[r.Pattern]
		if policy.serialize {
			id := r.PathValue("backend")
			guard := s.forBackend(id).applyMu
			guard.Lock()
			defer guard.Unlock()
		}
		switch policy.mode {
		case restoreBoundary:
			s.lifecycle.Lock()
			defer s.lifecycle.Unlock()
		case streamBoundary:
			next.ServeHTTP(w, r)
			return
		case stagedBoundary:
			s.lifecycle.RLock()
			generation, updatedReq, _, ok := s.prepareBoundaryRequest(w, r, false)
			s.lifecycle.RUnlock()
			if !ok {
				return
			}
			r = updatedReq.WithContext(withRequestGeneration(updatedReq.Context(), generation))
			next.ServeHTTP(w, r)
			return
		default:
			s.lifecycle.RLock()
			defer s.lifecycle.RUnlock()
		}
		generation, updatedReq, releaseBindings, ok := s.prepareBoundaryRequest(w, r, true)
		if !ok {
			return
		}
		if releaseBindings != nil {
			defer releaseBindings()
		}
		r = updatedReq.WithContext(withRequestGeneration(updatedReq.Context(), generation))
		next.ServeHTTP(w, r)
	})
}

func writeSourceRequired(w http.ResponseWriter, r *http.Request) {
	problem.WriteCoded(w, r, http.StatusPreconditionRequired, "SOURCE_VERSION_REQUIRED", "请刷新实例信息后重试（缺少来源版本）", "Refresh the controller state and retry (missing X-Hoprism-Source).")
}

func (s *Server) prepareBoundaryRequest(w http.ResponseWriter, r *http.Request, holdBindings bool) (string, *http.Request, func(), bool) {
	id := r.PathValue("backend")
	isAuthAction := r.Pattern == "POST /api/auth/setup" || r.Pattern == "POST /api/auth/login" || r.Pattern == "POST /api/auth/logout"
	write := r.Method != http.MethodGet && r.Method != http.MethodHead && !isAuthAction
	var generation string
	if !isPublicAPIPath(r) {
		if principal := requestPrincipal(r.Context()); principal == nil || principal.User == nil {
			if _, ok := s.auth.Authenticate(r); !ok {
				problem.WriteCoded(w, r, 401, "UNAUTHORIZED", "请重新登录", "Please sign in again.")
				return "", r, nil, false
			}
		}
	}
	if write || r.Pattern == "GET /api/backends" || r.Pattern == "GET /api/workspace" || routePolicies[r.Pattern].mode == stagedBoundary {
		if err := s.getKV("panel-generation", &generation); err != nil {
			problem.WriteCoded(w, r, http.StatusInternalServerError, "GENERATION_READ_FAILED", "无法读取工作区版本", "Unable to read workspace generation.")
			return "", r, nil, false
		}
		w.Header().Set("X-Hoprism-Generation", generation)
		if expected := r.Header.Get("X-Hoprism-Generation"); write {
			if expected != "" && expected != generation {
				problem.WriteErr(w, r, http.StatusConflict, errGenerationChanged)
				return "", r, nil, false
			}
			if expected == "" && !strings.HasPrefix(generation, "new-") && (id == "" || r.Header.Get("X-Hoprism-Source") == "") {
				problem.WriteCoded(w, r, http.StatusPreconditionRequired, "GENERATION_REQUIRED", "恢复后的写入需要当前工作区版本；请重新读取实例列表。", "Writes after snapshot restore require the current workspace generation; reload the controller list.")
				return "", r, nil, false
			}
		}
	}
	var releaseBindings func()
	if id != "" {
		_, tail, hasTail := strings.Cut(r.Pattern, "/backends/{backend}/")
		if hasTail && r.Pattern != "GET /api/backends/{backend}/stream/{topic}" {
			section, _, _ := strings.Cut(tail, "/")
			s.bindings.RLock()
			if !holdBindings {
				defer s.bindings.RUnlock()
			} else {
				releaseBindings = s.bindings.RUnlock
			}
			// Capability URLs must give the same 404 for an unknown backend and a bad token.
			if isPublicPAC(r) {
				return generation, r, releaseBindings, true
			}
			source := r.Header.Get("X-Hoprism-Source")
			var expected *string
			if source != "" {
				expected = &source
			} else if write && section != "core" && section != "tun" && section != "unlock" {
				writeSourceRequired(w, r)
				if releaseBindings != nil {
					releaseBindings()
				}
				return "", r, nil, false
			}
			target, ok := s.coreEndpoint(w, r, id, expected)
			if !ok {
				if releaseBindings != nil {
					releaseBindings()
				}
				return "", r, nil, false
			}
			if section == "profile-settings" && !target.Managed {
				problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "UNSUPPORTED_CORE", "此类型的内核不支持编辑 Mihomo 配置草稿", "This controller type does not support editing Mihomo profile drafts.")
				if releaseBindings != nil {
					releaseBindings()
				}
				return "", r, nil, false
			}
			r = r.WithContext(withRequestEndpoint(r.Context(), target))
		}
	}
	return generation, r, releaseBindings, true
}
