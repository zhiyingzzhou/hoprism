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
	"slices"
	"strconv"
	"strings"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/dae"
	"hoprism/internal/geoip"
	"hoprism/internal/ipinfo"
	"hoprism/internal/media"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

func (s *Server) coreEndpoint(w http.ResponseWriter, r *http.Request, id string, version *string) (coreclient.Endpoint, bool) {
	if cached, ok := requestEndpoint(r.Context()); ok && cached.Id == id {
		if version == nil || cached.SourceVersion == *version {
			return cached, true
		}
		problem.WriteControllerError(w, r, http.StatusConflict, problem.ErrSourceChanged)
		return coreclient.Endpoint{}, false
	}
	ep, err := s.expectedEndpoint(id, version)
	if err != nil {
		if errors.Is(err, problem.ErrSourceChanged) {
			problem.WriteControllerError(w, r, http.StatusConflict, err)
		} else {
			problem.WriteCoded(w, r, http.StatusNotFound, "BACKEND_NOT_FOUND", "找不到后端", "Backend not found.")
		}
		return coreclient.Endpoint{}, false
	}
	return ep, true
}

func (s *Server) checkSource(w http.ResponseWriter, r *http.Request, id string, expected *string) bool {
	if expected == nil {
		return true
	}
	_, ok := s.coreEndpoint(w, r, id, expected)
	return ok
}

func (s *Server) CoreOperation(w http.ResponseWriter, r *http.Request, id string, params contract.CoreOperationParams) {
	ep, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	var input contract.CoreRequest
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	r = r.WithContext(withRequestEndpoint(r.Context(), ep))
	principal := requestPrincipal(r.Context())
	if ep.Kind == "dae" {
		if dae.RequiresOperate(input.Op) && !principal.CanOperateBackend(ep.Id) {
			problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "当前账号对该后端控制器仅有只读权限", "Your account only has read-only access to this backend controller.")
			return
		}
		if err := s.withSource(r.Context(), ep, func() error { return nil }); err != nil {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		raw, status, err := dae.Operation(r.Context(), ep, input)
		if dae.Mutates(input.Op) {
			result := "ok"
			if err != nil {
				result = "error"
			}
			s.auditRequest(r, "dae."+input.Op, ep.Id, "", result, "{}")
		}
		if err != nil {
			problem.WriteControllerError(w, r, status, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(raw)
		return
	}
	if input.Op == "rulesSummary" {
		encoded, status, err := s.fetchRulesSummary(r.Context(), ep)
		if err != nil {
			problem.WriteControllerError(w, r, status, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(encoded)
		return
	}
	if input.Op == "closeBatch" {
		if !principal.CanOperateBackend(ep.Id) {
			problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "当前账号对该后端控制器仅有只读权限", "Your account only has read-only access to this backend controller.")
			return
		}
		if err := s.withSource(r.Context(), ep, func() error { return nil }); err != nil {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		s.handleCloseBatch(w, r, ep, ptr(input.Body))
		return
	}
	op, ok := coreclient.Commands[input.Op]
	if !ok {
		problem.WriteCoded(w, r, http.StatusBadRequest, "CORE_UNSUPPORTED_OP", "此内核不支持该操作", "This core does not support that operation.")
		return
	}
	isProbeOp := input.Op == "delay" || input.Op == "groupDelay" || input.Op == "providerDelay" || input.Op == "testProvider"
	if (op.Method != http.MethodGet || isProbeOp) && !principal.CanOperateBackend(ep.Id) {
		problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "当前账号对该后端控制器仅有只读权限", "Your account only has read-only access to this backend controller.")
		return
	}
	targetPath := op.Path
	for placeholder, val := range map[string]string{"{name}": ptr(input.Name), "{member}": ptr(input.Member)} {
		if strings.Contains(targetPath, placeholder) {
			if !coreclient.SafeSegment(val) {
				problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_ITEM_NAME", "项目名称无效", "Invalid item name.")
				return
			}
			targetPath = strings.ReplaceAll(targetPath, placeholder, url.PathEscape(val))
		}
	}
	body := ptr(input.Body)
	query := ptr(input.Query)
	if input.Op == "upgradeCore" {
		cleaned, err := sanitizeUpgradeCoreQuery(query)
		if err != nil {
			problem.WriteErr(w, r, http.StatusBadRequest, err)
			return
		}
		query = cleaned
	} else if err := s.validateCoreQuery(r.Context(), input.Op, query); err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}
	mode, _ := body["mode"].(string)
	modePatch := input.Op == "patch" && mode != ""
	sniffing, hasSniffing := body["sniffing"]
	sniffingPatch := input.Op == "patch" && hasSniffing
	requestedSniffing, validSniffing := sniffing.(bool)
	if input.Op == "reload" && ep.Kind != "dae" {
		problem.WriteCoded(w, r, http.StatusConflict, "RELOAD_UNSUPPORTED", "不通过运行操作重载整份配置。请在订阅页明确应用配置，或在设置中选择要回滚的版本。", "Full configuration reload is not performed here. Explicitly apply a profile or restore a revision.")
		return
	}
	var restore *coreRestartRestore
	if input.Op == "upgradeCore" || input.Op == "restart" {
		restore = s.forBackend(id).snapshotForCoreRestart(r.Context(), ep)
	}
	if op.Method != http.MethodGet {
		if err := s.withSource(r.Context(), ep, func() error { return nil }); err != nil {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
	}
	if timeout := coreclient.RequestTimeout(op.Method, op.Path); timeout > time.Minute {
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout + time.Minute))
	}
	if input.Op == "patch" {
		if coreclient.ModeOnlyConfig(ep.Kind) && (!modePatch || len(body) != 1) {
			problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "MODE_ONLY_CONFIG", "此后端仅支持修改代理模式。", "This backend only supports changing the proxy mode.")
			return
		}
		if settings, exists := body["tun"]; exists {
			fields, isObject := settings.(map[string]any)
			enabled, valid := fields["enable"].(bool)
			if !isObject || !valid || len(fields) != 1 || len(body) != 1 {
				problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "INVALID_TUN_PATCH", "虚拟网卡开关需单独设置，且 enable 必须为布尔值。", "TUN toggle must be sent alone with a boolean enable field.")
				return
			}
			scoped := s.forBackend(id)
			scoped.withLockedSourceCheck(w, r, ep, func() {
				scoped.changeTun(w, r, ep, enabled)
			})
			return
		}
		if _, exists := body["unified-delay"]; exists {
			problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "UNIFIED_DELAY_NOT_PATCHABLE", "请在订阅中修改 unified-delay，再显式应用。此字段不支持运行时 PATCH。", "Edit unified-delay in the profile and apply explicitly; runtime PATCH is unsupported.")
			return
		}
		if sniffingPatch && !validSniffing {
			problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "INVALID_SNIFFING", "域名嗅探必须设置为布尔值。", "Domain sniffing must be a boolean.")
			return
		}
		for k := range body {
			switch k {
			case "mode", "log-level", "ipv6", "sniffing", "tcp-concurrent", "find-process-mode", "allow-lan", "port", "socks-port", "mixed-port", "redir-port", "tproxy-port":
			default:
				problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_RUNTIME_FIELD", "不可修改的运行字段", "Runtime field cannot be modified.")
				return
			}
		}
		if modePatch {
			s.patchProxyMode(w, r, ep, mode, body, query)
			return
		}
	}
	scoped := s.forBackend(id)
	raw, status, err := coreclient.Call(r.Context(), ep, op.Method, targetPath, query, body)
	if err != nil {
		switch input.Op {
		case "upgradeCore":
			s.auditRequest(r, "core.upgrade", ep.Id, upgradeAuditTarget(query), "error", "{}")
			if restore != nil && (status == http.StatusBadGateway || status == http.StatusGatewayTimeout) {
				s.launchBackground(func(ctx context.Context) { scoped.restorePublishedAfterDisconnect(ctx, ep, restore) })
			}
		case "restart":
			s.auditRequest(r, "core.restart", ep.Id, ep.Kind, "error", "{}")
			if restore != nil && (status == http.StatusBadGateway || status == http.StatusGatewayTimeout) {
				s.launchBackground(func(ctx context.Context) { scoped.restorePublishedAfterDisconnect(ctx, ep, restore) })
			}
		}
		problem.WriteControllerError(w, r, status, err)
		return
	}
	upToDate := false
	switch input.Op {
	case "upgradeCore":
		result := "ok"
		var reply struct {
			Status string `json:"status"`
		}
		if json.Unmarshal(raw, &reply) == nil && reply.Status == "up-to-date" {
			result = "up-to-date"
			upToDate = true
		}
		s.auditRequest(r, "core.upgrade", ep.Id, upgradeAuditTarget(query), result, "{}")
	case "restart":
		s.auditRequest(r, "core.restart", ep.Id, ep.Kind, "ok", "{}")
	case "patch", "select", "closeAll", "toggleRule", "disableRules", "flushDNS", "geo", "upgradeUI":
		s.auditRequest(r, "core."+input.Op, ep.Id, ep.Kind, "ok", "{}")
	}
	if restore != nil && !upToDate {
		restoreCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
		defer cancel()
		scoped.restorePublishedAfterRestart(restoreCtx, ep, restore)
	}
	if sniffingPatch && !verifySniffingReadback(r.Context(), w, r, ep, requestedSniffing) {
		return
	}
	if input.Op == "config" {
		visible, err := coreclient.VisibleRuntimeConfig(raw, ep.Kind)
		if err != nil {
			problem.WriteControllerError(w, r, http.StatusBadGateway, err)
			return
		}
		problem.WriteJSON(w, http.StatusOK, visible)
		return
	}
	if input.Op == "connections" && s.geo != nil {
		raw = s.geo.EnrichConnections(geoip.LookupEndpoint{
			ID:     ep.Id,
			Kind:   ep.Kind,
			URL:    ep.URL,
			Secret: ep.Secret,
		}, raw)
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func sanitizeUpgradeCoreQuery(query map[string]string) (map[string]string, error) {
	if len(query) == 0 {
		return nil, nil
	}
	cleaned := make(map[string]string, 2)
	for key, val := range query {
		normalized := strings.ToLower(strings.TrimSpace(val))
		switch key {
		case "channel":
			switch normalized {
			case "", "auto":
			case "release", "alpha":
				cleaned["channel"] = normalized
			default:
				return nil, problem.NewLocalizedError("INVALID_UPGRADE_CHANNEL", "", "不支持的内核更新通道，仅支持 auto、release 或 alpha。", "Unsupported core upgrade channel; use auto, release, or alpha.")
			}
		case "force":
			switch normalized {
			case "", "false":
			case "true":
				cleaned["force"] = "true"
			default:
				return nil, problem.NewLocalizedError("INVALID_UPGRADE_FORCE", "", "force 参数必须为 true 或 false。", "The force parameter must be true or false.")
			}
		default:
			return nil, problem.NewLocalizedError("INVALID_UPGRADE_PARAM", "", "不支持的内核升级参数。", "Unsupported core upgrade parameter.")
		}
	}
	if len(cleaned) == 0 {
		return nil, nil
	}
	return cleaned, nil
}

func upgradeAuditTarget(query map[string]string) string {
	target := query["channel"]
	if target == "" {
		target = "auto"
	}
	if query["force"] == "true" {
		target += ":force"
	}
	return target
}

func verifySniffingReadback(ctx context.Context, w http.ResponseWriter, r *http.Request, target coreclient.Endpoint, enabled bool) bool {
	var config object
	if raw, _, err := coreclient.Call(ctx, target, http.MethodGet, "/configs", nil, nil); err == nil {
		config, _ = coreclient.VisibleRuntimeConfig(raw, target.Kind)
	}
	return checkSniffing(w, r, config, enabled)
}

func checkSniffing(w http.ResponseWriter, r *http.Request, config object, enabled bool) bool {
	var active *bool
	value, _ := config["sniffing"].(json.RawMessage)
	if json.Unmarshal(value, &active) != nil || active == nil {
		problem.WriteCoded(w, r, http.StatusBadGateway, "SNIFFING_UNCONFIRMED", "内核已接收请求，暂时无法读回域名嗅探状态。", "Request accepted by core, but sniffing state could not be read back.")
		return false
	}
	if *active == enabled {
		return true
	}
	if enabled {
		problem.WriteCoded(w, r, http.StatusConflict, "SNIFFING_NOT_CONFIGURED", "内核未开启域名嗅探。请在配置中设置 sniffer.enable: true 和 sniffer.sniff 的协议与端口，然后加载该配置。", "Domain sniffing is not configured. Enable sniffer.enable and sniffer.sniff in profile and apply it.")
		return false
	}
	problem.WriteCoded(w, r, http.StatusConflict, "SNIFFING_STILL_ENABLED", "内核仍报告域名嗅探已开启。", "Core still reports domain sniffing as enabled.")
	return false
}

func readProxyMode(ctx context.Context, target coreclient.Endpoint) (object, string, int, error) {
	raw, status, err := coreclient.Call(ctx, target, http.MethodGet, "/configs", nil, nil)
	if err != nil {
		return nil, "", status, err
	}
	config, err := coreclient.VisibleRuntimeConfig(raw, target.Kind)
	if err != nil {
		return nil, "", http.StatusBadGateway, err
	}
	modeJSON, _ := config["mode"].(json.RawMessage)
	var mode string
	if json.Unmarshal(modeJSON, &mode) != nil || mode == "" {
		return nil, "", http.StatusBadGateway, problem.NewLocalizedError("CORE_MODE_MISSING", "", "内核未报告当前代理模式。", "Core did not report the active proxy mode.")
	}
	return config, mode, http.StatusOK, nil
}

func resolveProxyMode(config object, requested string) string {
	modes, _ := config["mode-list"].([]string)
	if slices.Contains(modes, requested) {
		return requested
	}
	for _, mode := range modes {
		if strings.EqualFold(mode, requested) {
			return mode
		}
	}
	return requested
}

func (s *Server) patchProxyMode(w http.ResponseWriter, r *http.Request, target coreclient.Endpoint, requested string, body object, query map[string]string) {
	ctx, cancel := context.WithTimeout(r.Context(), coreclient.HTTPClient().Timeout)
	defer cancel()
	config, before, status, err := readProxyMode(ctx, target)
	if err != nil {
		problem.WriteControllerError(w, r, status, err)
		return
	}
	targetMode := resolveProxyMode(config, requested)
	if before == targetMode && len(body) == 1 {
		problem.WriteJSON(w, http.StatusOK, contract.ProxyModePatchResult{Config: config})
		return
	}
	var settings contract.Preferences
	if before != targetMode {
		principal := requestPrincipal(r.Context())
		if err := s.withSource(ctx, target, func() error {
			if principal == nil || principal.User == nil {
				return nil
			}
			var raw []byte
			err := s.reader().QueryRowContext(ctx, `SELECT value FROM user_preferences WHERE user_id=?`, principal.User.ID).Scan(&raw)
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			return json.Unmarshal(raw, &settings)
		}); err != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取偏好设置失败", "Failed to read preferences.", err)
			return
		}
	}
	body["mode"] = targetMode
	if _, status, err := coreclient.Call(ctx, target, http.MethodPatch, "/configs", query, body); err != nil {
		problem.WriteControllerError(w, r, status, err)
		return
	}
	config, observed, _, err := readProxyMode(ctx, target)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusBadGateway, "SETTINGS_READBACK_UNCONFIRMED", "内核已接收请求，暂时无法读回设置，结果待确认", "Request accepted by core, but updated settings could not be read back yet.")
		return
	}
	result := contract.ProxyModePatchResult{Config: config}
	closeAfterChange, _ := settings["auto_close_connection_on_mode_change"].(bool)
	if closeAfterChange && before != targetMode && observed == targetMode {
		_, _, cleanErr := coreclient.Call(ctx, target, http.MethodDelete, "/connections", nil, nil)
		result.ConnectionCleanupFailed = cleanErr != nil
	}
	if sniffing, ok := body["sniffing"].(bool); ok && !checkSniffing(w, r, config, sniffing) {
		return
	}
	detailBytes, _ := json.Marshal(map[string]any{"mode": observed})
	s.auditRequest(r, "core.patch", target.Id, "mode", "ok", string(detailBytes))
	problem.WriteJSON(w, http.StatusOK, result)
}

func unsupportedOrderStatus(status int) bool {
	return status == http.StatusNotFound || status == http.StatusMethodNotAllowed || status == http.StatusNotImplemented
}

func (s *Server) ProxyGroupOrder(w http.ResponseWriter, r *http.Request, id string, params contract.ProxyGroupOrderParams) {
	target, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	names := []string{}
	seen := map[string]bool{"": true, "GLOBAL": true}
	add := func(name string) {
		if !seen[name] {
			names = append(names, name)
			seen[name] = true
		}
	}
	raw, status, err := coreclient.Call(r.Context(), target, http.MethodGet, "/providers/proxies/default", nil, nil)
	if err == nil {
		var provider struct {
			VehicleType string
			Proxies     []struct {
				Name string
				All  []string
			}
		}
		if err = json.Unmarshal(raw, &provider); err != nil {
			problem.WriteControllerError(w, r, http.StatusBadGateway, problem.ControllerIssueLocalized(contract.CoreBadResponse, status, "无法读取内核返回的默认代理集合。", "Unable to parse the core's default proxy provider."))
			return
		}
		if strings.EqualFold(provider.VehicleType, "Compatible") && provider.Proxies != nil {
			for _, proxy := range provider.Proxies {
				if proxy.All != nil {
					add(proxy.Name)
				}
			}
			problem.WriteJSON(w, http.StatusOK, names)
			return
		}
	} else if !unsupportedOrderStatus(status) {
		problem.WriteControllerError(w, r, status, err)
		return
	}
	s = s.forBackend(id)

	view, err := s.inspect(r.Context(), target)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取本实例的配置记录", "Failed to read backend configuration records.", err)
		return
	}
	if obsErr := view.observationErr; obsErr != nil {
		obsStatus := http.StatusBadGateway
		var failure *problem.ControllerError
		if errors.As(obsErr, &failure) && failure.Problem.Controller != nil && failure.Problem.Controller.Status != nil {
			obsStatus = *failure.Problem.Controller.Status
		}
		if view.Live.Proxies == nil || !unsupportedOrderStatus(obsStatus) {
			problem.WriteControllerError(w, r, obsStatus, obsErr)
			return
		}
	}
	if content := view.confirmedContent(); content != "" {
		if config, err := readNative(content); err == nil {
			for _, group := range array(config["proxy-groups"]) {
				name := text(obj(group)["name"])
				if view.Live.Proxies[name].All != nil {
					add(name)
				}
			}
		}
	}
	for _, name := range view.Live.Proxies["GLOBAL"].All {
		if view.Live.Proxies[name].All != nil {
			add(name)
		}
	}
	problem.WriteJSON(w, http.StatusOK, names)
}

func (s *Server) MediaItems(w http.ResponseWriter, r *http.Request, backend string, _ contract.MediaItemsParams) {
	target, ok := s.coreEndpoint(w, r, backend, nil)
	if !ok {
		return
	}
	if _, err := s.cachedCoreProxy(r.Context(), target); err != nil {
		if errors.Is(err, coreclient.ErrNoHTTPProxy) {
			problem.WriteJSON(w, http.StatusOK, []contract.UnlockItem{})
		} else {
			problem.WriteControllerError(w, r, http.StatusBadGateway, err)
		}
		return
	}
	items, err := media.Items(r.Context())
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusServiceUnavailable, "无法获取流媒体检测列表", "Failed to load media unlock probes.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, items)
}

func (s *Server) MediaCheck(w http.ResponseWriter, r *http.Request, backend string, params contract.MediaCheckParams) {
	target, ok := s.coreEndpoint(w, r, backend, params.XHoprismSource)
	if !ok {
		return
	}
	var input contract.MediaCheckJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	items, err := media.Items(r.Context())
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusServiceUnavailable, "无法获取流媒体检测列表", "Failed to load media unlock probes.", err)
		return
	}
	if !slices.ContainsFunc(items, func(item contract.UnlockItem) bool { return input.Name == item.Name }) {
		problem.WriteCoded(w, r, http.StatusBadRequest, "UNKNOWN_MEDIA_ITEM", "未知的媒体检测项目", "Unknown media check item.")
		return
	}
	if !media.TryAcquireWorker() {
		problem.WriteCoded(w, r, http.StatusTooManyRequests, "MEDIA_CHECK_BUSY", "正在检测其他项目，请稍后重试", "Another media probe is already running; please retry.")
		return
	}
	defer media.ReleaseWorker()
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	proxy, err := s.cachedCoreProxy(ctx, target)
	if err != nil {
		if errors.Is(err, coreclient.ErrNoHTTPProxy) {
			problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		} else {
			problem.WriteControllerError(w, r, http.StatusBadGateway, err)
		}
		return
	}
	item, err := media.Check(ctx, input.Name, proxy)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "流媒体检测失败，请检查代理连通性", "Media unlock probe failed; check controller proxy connectivity.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, item)
}

func (s *Server) BackendIpInfo(w http.ResponseWriter, r *http.Request, backend string, params contract.BackendIpInfoParams) {
	target, ok := s.coreEndpoint(w, r, backend, params.XHoprismSource)
	if !ok {
		return
	}
	if !ipinfo.TryAcquireWorker() {
		problem.WriteCoded(w, r, http.StatusTooManyRequests, "IPINFO_BUSY", "正在查询出口 IP，请稍后重试", "Another egress IP lookup is already running; please retry.")
		return
	}
	defer ipinfo.ReleaseWorker()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	proxy, err := s.cachedCoreProxy(ctx, target)
	if err != nil {
		if errors.Is(err, coreclient.ErrNoHTTPProxy) {
			problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "NO_HTTP_PROXY", "当前后端未开启 HTTP 或混合代理端口，无法查询出口 IP", "The controller has no HTTP or mixed proxy port enabled for egress IP lookup.")
		} else {
			problem.WriteControllerError(w, r, http.StatusBadGateway, err)
		}
		return
	}
	info, err := ipinfo.Fetch(ctx, proxy)
	if err != nil {
		var loc *problem.LocalizedError
		if errors.As(err, &loc) {
			problem.WriteErr(w, r, http.StatusBadGateway, err)
			return
		}
		problem.WriteLocalizedError(w, r, http.StatusBadGateway, "查询出口 IP 失败，请检查代理连通性", "Failed to fetch egress IP info; check proxy connectivity.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, info)
}

var errInvalidCoreQuery = problem.NewLocalizedError("INVALID_CORE_QUERY", "", "此操作的查询参数无效", "Invalid parameters for this operation.")

func (s *Server) validateCoreQuery(ctx context.Context, op string, params map[string]string) error {
	switch op {
	case "delay", "groupDelay", "providerDelay", "testProvider":
		for key, value := range params {
			switch key {
			case "timeout":
				n, err := strconv.Atoi(value)
				if err != nil || n <= 0 || n > 60000 {
					return errInvalidCoreQuery
				}
			case "url":
				if err := s.validateProbeURL(ctx, value); err != nil {
					return err
				}
			default:
				return errInvalidCoreQuery
			}
		}
	case "dns":
		for key, value := range params {
			if (key != "name" && key != "type") || len(value) > 255 || !coreclient.SafeSegment(value) {
				return errInvalidCoreQuery
			}
		}
	default:
		if len(params) > 0 {
			return errInvalidCoreQuery
		}
	}
	return nil
}

func (s *Server) isHostTrusted(ctx context.Context, host string) (bool, error) {
	var trusted []string
	if err := s.withRequestCommit(ctx, func() error { return s.getKV("trusted-hosts", &trusted) }); err != nil {
		return false, err
	}
	return hasTrustedHost(trusted, host), nil
}

func (s *Server) validateProbeURL(ctx context.Context, raw string) error {
	address, err := url.Parse(raw)
	if err != nil || len(raw) > 4096 || address.User != nil || (address.Scheme != "http" && address.Scheme != "https") {
		return errInvalidCoreQuery
	}
	host := subscription.NormalizedSourceHost(address.Hostname())
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return errInvalidCoreQuery
	}
	fakeIP := netip.MustParsePrefix("198.18.0.0/15")
	ip, err := netip.ParseAddr(host)
	if err != nil {
		if numericHostSuffix.MatchString(host) {
			return errInvalidCoreQuery
		}
		trustedHost, trustErr := s.isHostTrusted(ctx, host)
		if trustErr != nil {
			return trustErr
		}
		if !trustedHost && (netutil.IsInternalHostnameSuffix(host) || !strings.Contains(host, ".")) {
			return problem.NewLocalizedError("INVALID_CORE_QUERY", "url", "内网测速地址需要先加入可信来源", "Add the internal probe address to trusted sources first.")
		}
		lookupCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		var addrs []netip.Addr
		var lookupErr error
		if s.sourceNetwork != nil && s.sourceNetwork.Lookup != nil {
			addrs, lookupErr = s.sourceNetwork.Lookup(lookupCtx, "ip", host)
		} else {
			addrs, lookupErr = net.DefaultResolver.LookupNetIP(lookupCtx, "ip", host)
		}
		if lookupErr != nil && !trustedHost {
			return problem.NewLocalizedError("INVALID_CORE_QUERY", "url", "无法解析测速地址，请检查域名或将其加入可信来源", "Could not resolve probe host; verify the hostname or add it to trusted sources.")
		}
		for _, resolved := range addrs {
			unmapped := resolved.Unmap()
			if coreclient.RestrictedAddress(unmapped) {
				return errInvalidCoreQuery
			}
			if !trustedHost && !subscription.PublicAddress(unmapped) && !fakeIP.Contains(unmapped) {
				return problem.NewLocalizedError("INVALID_CORE_QUERY", "url", "内网测速地址需要先加入可信来源", "Add the internal probe address to trusted sources first.")
			}
		}
		return nil
	}
	unmapped := ip.Unmap()
	if coreclient.RestrictedAddress(unmapped) {
		return errInvalidCoreQuery
	}
	if subscription.PublicAddress(unmapped) {
		return nil
	}
	trustedHost, err := s.isHostTrusted(ctx, host)
	if err != nil {
		return err
	}
	if !trustedHost {
		return problem.NewLocalizedError("INVALID_CORE_QUERY", "url", "环回或内网测速地址需要先加入可信来源", "Add the loopback or private probe address to trusted sources first.")
	}
	return nil
}
