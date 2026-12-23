package server

import (
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/pac"
	"hoprism/internal/platform/problem"
)

func (s *Server) loadProxyPAC() (pac.Stored, error) {
	if ws, err := s.currentWorkspace(); err == nil {
		if entry, ok := ws.pacByBackend[s.instanceID()]; ok {
			return entry.stored, nil
		}
		return pac.Stored{Draft: contract.ProxyPACDraft{Bypass: []string{}}}, nil
	}
	var entry pac.Stored
	err := s.getKV(s.libraryKey("proxy-pac"), &entry)
	if errors.Is(err, sql.ErrNoRows) {
		return pac.Stored{Draft: contract.ProxyPACDraft{Bypass: []string{}}}, nil
	}
	return entry, err
}

func (s *Server) proxyPACSource(w http.ResponseWriter, r *http.Request, id string, expected *string, write bool) (coreclient.Endpoint, bool) {
	if write && (expected == nil || *expected == "") {
		problem.WriteCoded(w, r, http.StatusPreconditionRequired, "SOURCE_VERSION_REQUIRED", "请刷新实例信息后重试（缺少来源版本）", "Reload backend state and retry (missing source version).")
		return coreclient.Endpoint{}, false
	}
	target, ok := s.coreEndpoint(w, r, id, expected)
	if ok && target.Kind != "mihomo" && target.Kind != "smart" {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "PAC_UNSUPPORTED", "此内核不提供 Mihomo 代理接入设置", "This core does not support Mihomo proxy PAC configuration.")
		return coreclient.Endpoint{}, false
	}
	return target, ok
}

func (s *Server) ReadProxyPAC(w http.ResponseWriter, r *http.Request, id string, params contract.ReadProxyPACParams) {
	if _, ok := s.proxyPACSource(w, r, id, params.XHoprismSource, false); !ok {
		return
	}
	entry, err := s.forBackend(id).loadProxyPAC()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取 PAC 设置", "Failed to load PAC settings.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, entry.Document(id))
}

func (s *Server) PreviewProxyPAC(w http.ResponseWriter, r *http.Request, id string, params contract.PreviewProxyPACParams) {
	if _, ok := s.proxyPACSource(w, r, id, &params.XHoprismSource, true); !ok {
		return
	}
	var draft contract.ProxyPACDraft
	if !problem.DecodeJSON(w, r, &draft, 512<<10) {
		return
	}
	_, text, err := pac.Prepare(r.Context(), s.scriptSlots, draft)
	if err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, object{"text": text})
}

func (s *Server) PublishProxyPAC(w http.ResponseWriter, r *http.Request, id string, params contract.PublishProxyPACParams) {
	target, ok := s.proxyPACSource(w, r, id, &params.XHoprismSource, true)
	if !ok {
		return
	}
	var change contract.ProxyPACChange
	if !problem.DecodeJSON(w, r, &change, 512<<10) {
		return
	}
	draft, text, err := pac.Prepare(r.Context(), s.scriptSlots, change.Draft)
	if err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}
	s.forBackend(id).writeProxyPAC(w, r, target, change.Revision, &draft, text)
}

func (s *Server) RevokeProxyPAC(w http.ResponseWriter, r *http.Request, id string, params contract.RevokeProxyPACParams) {
	target, ok := s.proxyPACSource(w, r, id, &params.XHoprismSource, true)
	if !ok {
		return
	}
	s.forBackend(id).writeProxyPAC(w, r, target, params.XHoprismRevision, nil, "")
}

func (s *Server) writeProxyPAC(w http.ResponseWriter, r *http.Request, target coreclient.Endpoint, revision string, draft *contract.ProxyPACDraft, text string) {
	var entry pac.Stored
	err := s.withSource(r.Context(), target, func() error {
		var err error
		entry, err = s.loadProxyPAC()
		if err != nil {
			return err
		}
		if entry.Revision != revision {
			return problem.NewLocalizedError("PAC_CONFLICT", "", "PAC 设置已在其他页面变更，请重新读取后再保存", "PAC settings changed elsewhere; reload before saving.")
		}
		entry.Revision = key()
		entry.Text = text
		if draft == nil {
			entry.Token = ""
		} else {
			entry.Draft = *draft
			if entry.Token == "" {
				entry.Token = key()
			}
		}
		raw, err := json.Marshal(entry)
		if err != nil {
			return err
		}
		_, err = s.db.ExecContext(r.Context(), `INSERT OR REPLACE INTO kv VALUES(?,?)`, s.libraryKey("proxy-pac"), string(raw))
		return err
	})
	if err != nil {
		var conflict *problem.LocalizedError
		if errors.As(err, &conflict) || errors.Is(err, problem.ErrSourceChanged) {
			problem.WriteErr(w, r, http.StatusConflict, err)
		} else {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "PAC 设置未保存", "Failed to save PAC settings.", err)
		}
		return
	}
	problem.WriteJSON(w, http.StatusOK, entry.Document(target.Id))
}

func (s *Server) ServeProxyPAC(w http.ResponseWriter, r *http.Request, id, token string) {
	if len(token) != 48 {
		problem.WriteCoded(w, r, http.StatusNotFound, "PAC_NOT_FOUND", "找不到代理配置", "Proxy configuration not found.")
		return
	}
	if ws, err := s.currentWorkspace(); err == nil {
		if _, epErr := ws.expectedEndpoint(id, nil); epErr != nil {
			problem.WriteCoded(w, r, http.StatusNotFound, "PAC_NOT_FOUND", "找不到代理配置", "Proxy configuration not found.")
			return
		}
		cached, ok := ws.pacByBackend[id]
		if !ok || len(cached.body) == 0 || subtle.ConstantTimeCompare([]byte(cached.stored.Token), []byte(token)) != 1 {
			problem.WriteCoded(w, r, http.StatusNotFound, "PAC_NOT_FOUND", "找不到代理配置", "Proxy configuration not found.")
			return
		}
		w.Header().Set("Content-Type", pac.MediaType)
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		w.Header().Set("ETag", cached.etag)
		if r.Header.Get("If-None-Match") == cached.etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(cached.body)))
		if r.Method != http.MethodHead {
			_, _ = w.Write(cached.body)
		}
		return
	}
	if _, err := s.endpoint(id); err != nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "PAC_NOT_FOUND", "找不到代理配置", "Proxy configuration not found.")
		return
	}
	entry, err := s.forBackend(id).loadProxyPAC()
	if err != nil || entry.Text == "" || subtle.ConstantTimeCompare([]byte(entry.Token), []byte(token)) != 1 {
		problem.WriteCoded(w, r, http.StatusNotFound, "PAC_NOT_FOUND", "找不到代理配置", "Proxy configuration not found.")
		return
	}
	w.Header().Set("Content-Type", pac.MediaType)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Length", strconv.Itoa(len(entry.Text)))
	if r.Method != http.MethodHead {
		_, _ = w.Write([]byte(entry.Text))
	}
}
