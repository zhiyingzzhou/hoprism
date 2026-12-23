package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/dae"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

type storedBackend struct {
	contract.BackendInput
	SourceVersion string `json:"sourceVersion"`
	MetricsEpoch  string `json:"metricsEpoch,omitempty"`
}

func (s *Server) syncRollupEpochs(resetData bool) error {
	if s == nil || s.rollup == nil || s.db == nil {
		return nil
	}
	rows, err := s.db.Query(`SELECT id,input FROM backends`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	epochs := map[string]string{}
	sources := map[string]string{}
	for rows.Next() {
		var id, raw string
		var input storedBackend
		if rows.Scan(&id, &raw) != nil || json.Unmarshal([]byte(raw), &input) != nil {
			continue
		}
		epochs[id] = input.MetricsEpoch
		sources[id] = input.SourceVersion
	}
	if err := rows.Err(); err != nil {
		return err
	}
	s.rollup.flushMu.Lock()
	s.rollup.syncIdentitiesLocked(epochs, sources, resetData)
	s.rollup.flushMu.Unlock()
	return nil
}

func (s *Server) prepareWorkspace() error {
	var initialized bool
	if err := s.getKV("workspace-seeded", &initialized); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if !initialized {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		if _, err = tx.Exec(`INSERT OR IGNORE INTO kv VALUES('trusted-hosts','[]')`); err != nil {
			return err
		}
		if _, err = tx.Exec(`INSERT OR REPLACE INTO kv VALUES('workspace-seeded','true')`); err != nil {
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
	}
	if _, err := s.db.Exec(`UPDATE backends SET input=json_set(input,'$.sourceVersion',lower(hex(randomblob(24)))) WHERE coalesce(json_extract(input,'$.sourceVersion'),'')=''`); err != nil {
		return err
	}
	if _, err := s.db.Exec(`UPDATE backends SET input=json_set(input,'$.metricsEpoch',lower(hex(randomblob(24)))) WHERE coalesce(json_extract(input,'$.metricsEpoch'),'')=''`); err != nil {
		return err
	}
	return s.syncRollupEpochs(false)
}

func normalizedURL(raw string) string {
	address := strings.TrimRight(strings.TrimSpace(raw), "/")
	parsed, err := url.Parse(address)
	if err != nil || !controllerURL(address) {
		return address
	}
	host, port := strings.ToLower(parsed.Hostname()), parsed.Port()
	if port != "" && (port != "80" || parsed.Scheme != "http") && (port != "443" || parsed.Scheme != "https") {
		parsed.Host = net.JoinHostPort(host, port)
	} else if strings.Contains(host, ":") {
		parsed.Host = "[" + host + "]"
	} else {
		parsed.Host = host
	}
	return parsed.String()
}

func controllerURL(address string) bool {
	parsed, err := url.Parse(address)
	return err == nil && netutil.ValidHTTPURL(address) && parsed.RawQuery == "" && !parsed.ForceQuery
}

func hasTrustedHost(trusted []string, host string) bool {
	target := subscription.NormalizedSourceHost(host)
	if target == "" {
		return false
	}
	for _, entry := range trusted {
		if subscription.NormalizedSourceHost(entry) == target {
			return true
		}
	}
	return false
}

var numericHostSuffix = regexp.MustCompile(`(^|\.)([0-9]+|0x[0-9a-f]*)$`)

func normalizedMixedProxyAddress(raw string) string {
	host, portText, err := net.SplitHostPort(raw)
	if err != nil || len(portText) > 5 {
		return ""
	}
	port, portErr := strconv.ParseUint(portText, 10, 16)
	if portErr != nil || port == 0 {
		return ""
	}
	if strings.HasPrefix(raw, "[") != strings.Contains(host, ":") {
		return ""
	}
	host = subscription.NormalizedSourceHost(host)
	address, ipErr := netip.ParseAddr(host)
	if host == "" || address.IsUnspecified() ||
		(ipErr != nil && numericHostSuffix.MatchString(host)) {
		return ""
	}
	return net.JoinHostPort(host, strconv.FormatUint(port, 10))
}

func (s *Server) decodeConnection(id string, input storedBackend) (coreclient.Endpoint, error) {
	if input.Secret != nil && *input.Secret != "" && s.cipher != nil {
		plain, err := s.cipher.DecryptString(*input.Secret)
		if err != nil {
			return coreclient.Endpoint{}, err
		}
		input.Secret = &plain
	}
	return s.connection(id, input), nil
}

func (s *Server) connection(id string, input storedBackend) coreclient.Endpoint {
	var autoRestore *bool
	if input.Kind == "mihomo" && ptr(input.AutoRestoreOnRestart) {
		enabled := true
		autoRestore = &enabled
	}
	return coreclient.Endpoint{
		Backend: contract.Backend{
			Id:                   id,
			Name:                 input.Name,
			Kind:                 input.Kind,
			Managed:              input.Kind == "mihomo",
			Removable:            true,
			AutoRestoreOnRestart: autoRestore,
			SourceVersion:        input.SourceVersion,
		},
		URL:               normalizedURL(input.Url),
		Username:          ptr(input.Username),
		Secret:            ptr(input.Secret),
		MixedProxyAddress: input.MixedProxyAddress,
		MetricsEpoch:      input.MetricsEpoch,
	}
}

func (s *Server) endpoint(id string) (coreclient.Endpoint, error) {
	if ws, err := s.currentWorkspace(); err == nil {
		return ws.expectedEndpoint(id, nil)
	}
	var raw string
	var input storedBackend
	if err := s.reader().QueryRow(`SELECT input FROM backends WHERE id=?`, id).Scan(&raw); err != nil {
		return coreclient.Endpoint{}, err
	}
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return coreclient.Endpoint{}, err
	}
	return s.decodeConnection(id, input)
}

func (s *Server) expectedEndpoint(id string, version *string) (coreclient.Endpoint, error) {
	if ws, err := s.currentWorkspace(); err == nil {
		return ws.expectedEndpoint(id, version)
	}
	target, err := s.endpoint(id)
	if version != nil && (errors.Is(err, sql.ErrNoRows) || (err == nil && target.SourceVersion != *version)) {
		return coreclient.Endpoint{}, problem.ErrSourceChanged
	}
	return target, err
}

func libraryProtectedSQL(id string) string {
	return `EXISTS(SELECT 1 FROM profiles WHERE backend=` + id + `) OR EXISTS(SELECT 1 FROM backups WHERE backend=` + id + `) OR EXISTS(SELECT 1 FROM revisions WHERE backend=` + id + `) OR EXISTS(SELECT 1 FROM kv WHERE k IN ('state:'||` + id + `,'publication:'||` + id + `,'baseline:'||` + id + `,'profile-enhancements:'||` + id + `))`
}

func (s *Server) libraryExists(id string) bool {
	if ws, err := s.currentWorkspace(); err == nil {
		if prot, ok := ws.protected[id]; ok {
			return prot
		}
	}
	var exists bool
	err := s.reader().QueryRow(`SELECT `+libraryProtectedSQL("?1"), id).Scan(&exists)
	return err != nil || exists
}

func (s *Server) ListBackends(w http.ResponseWriter, r *http.Request) {
	principal := requestPrincipal(r.Context())
	if ws, err := s.currentWorkspace(); err == nil {
		out := make([]contract.Backend, 0, len(ws.backendsOrder))
		for _, id := range ws.backendsOrder {
			rec := ws.backends[id]
			if rec == nil || rec.corruptErr {
				problem.WriteCoded(w, r, http.StatusInternalServerError, "BACKEND_RECORD_CORRUPT", "实例记录无法读取", "Failed to decode backend record.")
				return
			}
			if principal != nil && !principal.CanReadBackend(id) {
				continue
			}
			if rec.decodeErr != nil {
				problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法解密实例凭据", "Failed to decrypt backend credentials.", rec.decodeErr)
				return
			}
			backend := rec.ep.Backend
			backend.Removable = !ws.protected[id] && principal.IsAdmin()
			out = append(out, backend)
		}
		problem.WriteJSON(w, http.StatusOK, out)
		return
	}
	out := []contract.Backend{}
	rows, err := s.reader().Query(`SELECT id,input, (` + libraryProtectedSQL("backends.id") + `) FROM backends ORDER BY (id='primary') DESC,rowid`)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取后端失败", "Failed to load backends.", err)
		return
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, raw string
		var input storedBackend
		var protected bool
		if rows.Scan(&id, &raw, &protected) != nil || json.Unmarshal([]byte(raw), &input) != nil {
			problem.WriteCoded(w, r, http.StatusInternalServerError, "BACKEND_RECORD_CORRUPT", "实例记录无法读取", "Failed to decode backend record.")
			return
		}
		if principal != nil && !principal.CanReadBackend(id) {
			continue
		}
		conn, err := s.decodeConnection(id, input)
		if err != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法解密实例凭据", "Failed to decrypt backend credentials.", err)
			return
		}
		backend := conn.Backend
		backend.Removable = !protected && principal.IsAdmin()
		out = append(out, backend)
	}
	if err := rows.Err(); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "实例列表未能完整读取", "Incomplete backend listing.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, out)
}

func (s *Server) AddBackend(w http.ResponseWriter, r *http.Request) {
	s.storeBackend(w, r, "", nil)
}

func (s *Server) DescribeBackend(w http.ResponseWriter, r *http.Request, id string, params contract.DescribeBackendParams) {
	ep, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	problem.WriteJSON(w, http.StatusOK, contract.BackendInput{
		Name:                 ep.Name,
		Kind:                 ep.Kind,
		Url:                  ep.URL,
		Username:             &ep.Username,
		MixedProxyAddress:    ep.MixedProxyAddress,
		AutoRestoreOnRestart: ep.AutoRestoreOnRestart,
	})
}

func (s *Server) EditBackend(w http.ResponseWriter, r *http.Request, id string, params contract.EditBackendParams) {
	s.storeBackend(w, r, id, params.XHoprismSource)
}

func validController(input contract.BackendInput) bool {
	return len(input.Url) <= 2048 && controllerURL(input.Url) && slices.Contains([]string{"mihomo", "smart", "honk", "dae", "refind"}, input.Kind)
}

func (s *Server) prepareConnection(id string, expected *string, input *contract.BackendInput) (coreclient.Endpoint, error) {
	var saved coreclient.Endpoint
	if id == "" && expected != nil {
		return coreclient.Endpoint{}, problem.NewLocalizedError("CONTROLLER_ID_REQUIRED", "", "检查已有连接时请指定控制器 ID", "Controller ID is required when checking an existing binding.")
	}
	if id != "" {
		var err error
		saved, err = s.expectedEndpoint(id, expected)
		if errors.Is(err, problem.ErrSourceChanged) {
			return coreclient.Endpoint{}, err
		}
		if err != nil {
			return coreclient.Endpoint{}, problem.NewLocalizedError("BACKEND_NOT_FOUND", "", "没有此控制器", "Controller not found.")
		}
	}
	input.Url = normalizedURL(input.Url)
	input.Name = strings.TrimSpace(input.Name)
	if !validController(*input) {
		return coreclient.Endpoint{}, problem.FieldIssueLocalized("url", "INVALID_CONTROLLER_URL", "请输入有效的 HTTP(S) 控制器地址，不带账号、密钥、查询参数或片段", "Enter a valid HTTP(S) controller URL without credentials, query parameters, or fragments.")
	}
	if input.Name == "" {
		parsed, _ := url.Parse(input.Url)
		input.Name = parsed.Host
	}
	if len(input.Name) > 160 {
		return coreclient.Endpoint{}, problem.FieldIssueLocalized("name", "CONTROLLER_NAME_TOO_LONG", "名称过长", "Name is too long.")
	}
	if input.MixedProxyAddress != nil && *input.MixedProxyAddress != "" {
		if input.Kind != "mihomo" && input.Kind != "smart" {
			return coreclient.Endpoint{}, problem.FieldIssueLocalized("mixedProxyAddress", "MIXED_PROXY_UNSUPPORTED", "此后端不提供混合端口", "This backend does not provide a mixed proxy port.")
		}
		address := normalizedMixedProxyAddress(*input.MixedProxyAddress)
		if address == "" {
			return coreclient.Endpoint{}, problem.FieldIssueLocalized("mixedProxyAddress", "INVALID_MIXED_PROXY", "混合代理地址请填写主机和端口，例如 proxy.example.com:7890 或 [::1]:7890", "Mixed proxy address must include host and port, e.g. proxy.example.com:7890 or [::1]:7890.")
		}
		input.MixedProxyAddress = &address
	}
	if id != "" {
		if input.Secret == nil {
			if saved.URL != input.Url || saved.Username != ptr(input.Username) || saved.Kind != input.Kind {
				return coreclient.Endpoint{}, problem.FieldIssueLocalized("secret", "SECRET_REQUIRED_ON_CHANGE", "更换地址、类型或账号时，请重新输入密钥（无密钥可明确选择清除）", "Re-enter the secret when changing URL, kind, or username (or explicitly clear it).")
			}
			input.Secret = &saved.Secret
		}
		if (saved.URL != input.Url || saved.Kind != input.Kind) && s.libraryExists(id) {
			return coreclient.Endpoint{}, problem.NewLocalizedError("BACKEND_HAS_DATA", "", "此实例已有配置数据；连接其他内核请使用添加后端，不会把订阅或历史转给新地址", "This backend already owns profiles or history; add a new backend to connect a different core.")
		}
	}
	if input.Kind != "mihomo" {
		input.AutoRestoreOnRestart = nil
	} else if id != "" && input.AutoRestoreOnRestart == nil && saved.AutoRestoreOnRestart != nil {
		keep := *saved.AutoRestoreOnRestart
		input.AutoRestoreOnRestart = &keep
	}
	if input.AutoRestoreOnRestart != nil && !*input.AutoRestoreOnRestart {
		input.AutoRestoreOnRestart = nil
	}
	return saved, nil
}

func (s *Server) storeBackend(w http.ResponseWriter, r *http.Request, id string, expected *string) {
	var input contract.BackendInput
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	s.bindings.Lock()
	previous, err := s.prepareConnection(id, expected, &input)
	if err != nil {
		s.bindings.Unlock()
		problem.WriteControllerError(w, r, http.StatusBadRequest, err)
		return
	}
	version := previous.SourceVersion
	metricsEpoch := previous.MetricsEpoch
	endpointChanged := version == "" || previous.URL != input.Url || previous.Kind != input.Kind
	authChanged := previous.Username != ptr(input.Username) || previous.Secret != ptr(input.Secret)
	changed := endpointChanged || authChanged
	if changed {
		version = key()
	}
	if endpointChanged || metricsEpoch == "" {
		metricsEpoch = key()
	}
	if !endpointChanged && input.MixedProxyAddress == nil && (input.Kind == "mihomo" || input.Kind == "smart") {
		input.MixedProxyAddress = previous.MixedProxyAddress
	}
	if input.MixedProxyAddress != nil && *input.MixedProxyAddress == "" {
		input.MixedProxyAddress = nil
	}
	storedInput := input
	if storedInput.Secret != nil && *storedInput.Secret != "" && s.cipher != nil {
		sealed, encErr := s.cipher.EncryptString(*storedInput.Secret)
		if encErr != nil {
			s.bindings.Unlock()
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密控制器密钥", "Failed to encrypt controller secret.", encErr)
			return
		}
		storedInput.Secret = &sealed
	}
	raw, _ := json.Marshal(storedBackend{
		BackendInput:  storedInput,
		SourceVersion: version,
		MetricsEpoch:  metricsEpoch,
	})
	actionName := "backend.edit"
	isAdd := id == ""
	if isAdd {
		actionName = "backend.add"
		var count int
		if err := s.db.QueryRow(`SELECT count(*) FROM backends WHERE id='primary'`).Scan(&count); err != nil {
			s.bindings.Unlock()
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取控制器", "Failed to query backends.", err)
			return
		}
		if count == 0 && !s.libraryExists("primary") {
			id = "primary"
		} else {
			id = key()
		}
	}
	clearMetrics := !isAdd && endpointChanged
	if err := s.persistBackend(r.Context(), id, raw, changed, clearMetrics, metricsEpoch, version); err != nil {
		s.bindings.Unlock()
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "未保存", "Failed to save backend.", err)
		return
	}
	s.bindings.Unlock()
	if changed {
		s.streams.Invalidate(id, version)
		dae.Auth.Drop(id)
	}
	s.notifyLogCollector()
	s.recordAudit(r, actionName, id, input.Name, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) persistBackend(ctx context.Context, id string, raw []byte, sourceChanged, clearMetrics bool, metricsEpoch, sourceVersion string) error {
	if s.rollup != nil {
		s.rollup.flushMu.Lock()
		defer s.rollup.flushMu.Unlock()
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `INSERT INTO backends(id,input) VALUES(?,?)
		ON CONFLICT(id) DO UPDATE SET input=excluded.input`, id, raw); err != nil {
		return err
	}
	if sourceChanged {
		if _, err := tx.ExecContext(ctx, `DELETE FROM kv WHERE k=?`, s.forBackend(id).libraryKey("proxy-pac")); err != nil {
			return err
		}
	}
	if clearMetrics {
		if _, err := tx.ExecContext(ctx, `DELETE FROM metrics_rollups WHERE backend=?`, id); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if s.rollup != nil {
		s.rollup.setBackendIdentityLocked(id, metricsEpoch, sourceVersion, clearMetrics)
	}
	return nil
}

func (s *Server) DeleteBackend(w http.ResponseWriter, r *http.Request, id string, params contract.DeleteBackendParams) {
	s.bindings.Lock()
	if !s.checkSource(w, r, id, params.XHoprismSource) {
		s.bindings.Unlock()
		return
	}
	if s.libraryExists(id) {
		s.bindings.Unlock()
		problem.WriteCoded(w, r, http.StatusConflict, "BACKEND_HAS_DATA", "此实例还有订阅、备份或配置记录，未删除。要接入另一台内核，请添加实例。", "Backend still has profiles, backups, or history; delete is blocked.")
		return
	}
	if err := s.deleteBackendData(r.Context(), id); err != nil {
		s.bindings.Unlock()
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "未保存", "Failed to delete backend.", err)
		return
	}
	s.bindings.Unlock()
	if s.auth != nil {
		s.auth.RevokeBackend(id)
	}
	s.streams.Remove(id)
	dae.Auth.Drop(id)
	if err := s.reloadAuthSnapshot(); err != nil {
		s.notifyLogCollector()
		s.recordAudit(r, "backend.delete", id, id, "ok", "{}")
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "实例已删除，但刷新权限快照失败", "Backend deleted, but reloading auth snapshot failed.", err)
		return
	}
	s.notifyLogCollector()
	s.recordAudit(r, "backend.delete", id, id, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) deleteBackendData(ctx context.Context, id string) error {
	if s.rollup != nil {
		s.rollup.flushMu.Lock()
		defer s.rollup.flushMu.Unlock()
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `DELETE FROM backends WHERE id=?`, id); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM kv WHERE k=?`, s.forBackend(id).libraryKey("proxy-pac")); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM metrics_rollups WHERE backend=?`, id); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE user_preferences SET value=json_patch(value,json_object('proxyGroupIcons',json_object(?1,null)))
		WHERE EXISTS(SELECT 1 FROM json_each(user_preferences.value,'$.proxyGroupIcons') WHERE key=?1)`, id); err != nil {
		return err
	}
	if err = pruneGroupIcons(ctx, tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if s.rollup != nil {
		s.rollup.purgeBackendLocked(id)
	}
	return nil
}

func (s *Server) ProbeBackend(w http.ResponseWriter, r *http.Request, params contract.ProbeBackendParams) {
	id := ptr(params.Id)
	var target coreclient.Endpoint
	if id != "" && !problem.HasBody(r) {
		var ok bool
		s.withLifecycleRLock(func() {
			s.bindings.RLock()
			defer s.bindings.RUnlock()
			target, ok = s.coreEndpoint(w, r, id, params.XHoprismSource)
		})
		if !ok {
			return
		}
		params.XHoprismSource = &target.SourceVersion
	} else {
		var input contract.BackendInput
		if !problem.DecodeJSON(w, r, &input, maxInput) {
			return
		}
		var prepErr error
		s.withLifecycleRLock(func() {
			s.bindings.RLock()
			defer s.bindings.RUnlock()
			_, prepErr = s.prepareConnection(id, params.XHoprismSource, &input)
		})
		if prepErr != nil {
			problem.WriteControllerError(w, r, http.StatusBadRequest, prepErr)
			return
		}
		target = s.connection("probe-"+key(), storedBackend{BackendInput: input})
		defer dae.Auth.Drop(target.Id)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
	defer cancel()
	var data []byte
	var status int
	var err error
	if target.Kind == "dae" {
		data, status, err = dae.Operation(ctx, target, contract.CoreRequest{Op: "version"})
	} else {
		data, status, err = coreclient.Call(ctx, target, http.MethodGet, "/version", nil, nil)
	}
	var sourceOK bool
	s.withLifecycleRLock(func() {
		s.bindings.RLock()
		defer s.bindings.RUnlock()
		sourceOK = s.checkSource(w, r, id, params.XHoprismSource)
	})
	if !sourceOK {
		return
	}
	if err != nil {
		var diagnostic *problem.LocalizedError
		if target.Kind == "dae" && errors.As(err, &diagnostic) {
			if diagnostic.Field != "" || diagnostic.Code == "DAE_NOT_INITIALIZED" {
				status = http.StatusUnprocessableEntity
			}
			problem.WriteErr(w, r, status, err)
		} else if status == http.StatusUnauthorized || status == http.StatusForbidden {
			problem.WriteFieldCoded(w, r, http.StatusUnprocessableEntity, "secret", "CORE_AUTH_FAILED", "内核拒绝凭据，请核对控制密钥或账号", "Controller rejected credentials; verify secret or username.")
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			problem.WriteCoded(w, r, http.StatusBadGateway, "CORE_PROBE_TIMEOUT", "连接超时，请检查地址及容器网络", "Connection timed out; verify controller URL and container network.")
		} else {
			problem.WriteCoded(w, r, http.StatusBadGateway, "CORE_PROBE_FAILED", "无法读取控制器版本，请检查地址、网络、后端类型及凭据", "Unable to query controller version; check URL, network, backend kind, and credentials.")
		}
		return
	}
	var reply struct {
		Version      string `json:"version"`
		CoreVersion  string `json:"core_version"`
		BuildVersion string `json:"build_version"`
	}
	if json.Unmarshal(data, &reply) != nil {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "CORE_VERSION_MISSING", "此地址未返回内核版本", "Endpoint did not return a core version.")
		return
	}
	version := reply.Version
	if version == "" {
		version = reply.CoreVersion
	}
	if version == "" {
		version = reply.BuildVersion
	}
	if version == "" && target.Kind == "dae" {
		var identity struct {
			Daemon string `json:"daemon_version"`
			Name   string `json:"name"`
			Engine struct {
				Version string `json:"version"`
			} `json:"engine"`
		}
		_ = json.Unmarshal(data, &identity)
		version = identity.Engine.Version
		if version == "" {
			version = identity.Daemon
		}
		if version == "" {
			version = identity.Name
		}
	}
	if version == "" || len(version) > 256 {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "CORE_VERSION_UNRECOGNIZED", "此地址未返回可识别的内核版本", "Endpoint did not return a recognized core version.")
		return
	}
	problem.WriteJSON(w, http.StatusOK, map[string]string{"version": version})
}
