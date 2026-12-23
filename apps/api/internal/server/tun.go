package server

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/netip"
	"reflect"
	"slices"
	"strings"
	"time"
	"unicode"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/problem"
)

type observedTun struct {
	contract.TunFields
	Enable *bool `json:"enable"`
}

func supportsTunSettings(kind string) bool {
	return kind == "mihomo" || kind == "smart"
}

func (settings observedTun) editable() bool {
	return settings.Enable != nil && settings.Stack != nil && settings.Device != nil && settings.AutoRoute != nil && settings.AutoDetectInterface != nil
}

func classifyTun(raw []byte, r *http.Request) (contract.TunStatus, error) {
	var config map[string]json.RawMessage
	if json.Unmarshal(raw, &config) != nil || config == nil {
		return contract.TunStatus{}, problem.NewLocalizedError("CORE_CONFIG_INVALID", "", "内核运行配置响应无效。", "Controller runtime config response is invalid.")
	}
	var settings struct {
		Enable         *bool `json:"enable"`
		FileDescriptor int   `json:"file-descriptor"`
	}
	data := config["tun"]
	if len(data) == 0 || json.Unmarshal(data, &settings) != nil || settings.Enable == nil {
		// An omitted or unknown TUN document denotes an unsupported controller capability.
		return contract.TunStatus{Availability: contract.TunUnsupported, Message: problem.Localized(r, "当前内核未提供虚拟网卡开关。", "This core does not expose a TUN toggle.")}, nil //nolint:nilerr
	}
	var parameters observedTun
	state := contract.TunStatus{Enabled: *settings.Enable, SettingsAvailable: json.Unmarshal(data, &parameters) == nil && parameters.editable()}
	if *settings.Enable {
		state.Availability, state.Message = contract.TunReady, problem.Localized(r, "服务器虚拟网卡已开启。", "Server TUN interface is enabled.")
	} else if settings.FileDescriptor > 0 {
		state.Availability, state.Message = contract.TunReady, problem.Localized(r, "内核报告已分配虚拟网卡描述符。", "Core reports an allocated TUN file descriptor.")
	} else {
		state.Availability, state.Message = contract.TunUnknown, problem.Localized(r, "控制器未提供设备和权限检查结果。可手动开启，面板会核实是否生效。", "Controller did not report TUN device capabilities; toggling will verify actual state.")
	}
	return state, nil
}

func (s *Server) tunStatus(ctx context.Context, r *http.Request, target coreclient.Endpoint) (contract.TunStatus, int, error) {
	switch target.Kind {
	case "mihomo", "smart", "refind":
	default:
		return contract.TunStatus{Availability: contract.TunUnsupported, Message: problem.Localized(r, "此后端不提供 Mihomo 虚拟网卡开关。", "This backend does not provide a Mihomo TUN toggle.")}, http.StatusOK, nil
	}
	raw, status, err := coreclient.Call(ctx, target, http.MethodGet, "/configs", nil, nil)
	if err != nil {
		return contract.TunStatus{}, status, err
	}
	observed, err := classifyTun(raw, r)
	if err != nil {
		return contract.TunStatus{}, http.StatusBadGateway, err
	}
	observed.SettingsAvailable = observed.SettingsAvailable && supportsTunSettings(target.Kind)
	return observed, http.StatusOK, nil
}

func (s *Server) ReadTun(w http.ResponseWriter, r *http.Request, id string, params contract.ReadTunParams) {
	target, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	observed, status, err := s.tunStatus(r.Context(), r, target)
	if err != nil {
		problem.WriteControllerError(w, r, status, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, observed)
}

func (s *Server) SetTun(w http.ResponseWriter, r *http.Request, id string, params contract.SetTunParams) {
	target, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	var input struct {
		Enable *bool `json:"enable"`
	}
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	if input.Enable == nil {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_PARAM", "缺少有效的虚拟网卡开关值。", "Missing a valid TUN enable flag.")
		return
	}
	s = s.forBackend(id)
	s.withLockedSourceCheck(w, r, target, func() {
		s.changeTun(w, r, target, *input.Enable)
	})
}

func (s *Server) withLockedSourceCheck(w http.ResponseWriter, r *http.Request, target coreclient.Endpoint, fn func()) {
	s.applyMu.Lock()
	defer s.applyMu.Unlock()
	if err := s.withSource(r.Context(), target, func() error { return nil }); err != nil {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	fn()
}

func (s *Server) changeTun(w http.ResponseWriter, r *http.Request, target coreclient.Endpoint, enabled bool) {
	if target.Kind == "refind" {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "TUN_READ_ONLY", "此后端仅支持读取虚拟网卡状态。", "This backend only supports reading TUN state.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	before, status, err := s.tunStatus(ctx, r, target)
	if err != nil {
		problem.WriteControllerError(w, r, status, err)
		return
	}
	if before.Availability == contract.TunUnsupported || (enabled && before.Availability == contract.TunBlocked) {
		problem.Write(w, r, http.StatusConflict, before.Message)
		return
	}
	if before.Enabled == enabled {
		problem.WriteJSON(w, http.StatusOK, before)
		return
	}
	_, status, err = coreclient.Call(ctx, target, http.MethodPatch, "/configs", nil, map[string]any{"tun": map[string]bool{"enable": enabled}})
	if err != nil {
		problem.WriteControllerError(w, r, status, err)
		return
	}
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				problem.WriteCoded(w, r, http.StatusBadGateway, "TUN_READBACK_TIMEOUT", "未能核实虚拟网卡状态，请重新检测。", "Failed to verify TUN state; re-check status.")
				return
			case <-time.After(150 * time.Millisecond):
			}
		}
		observed, status, err := s.tunStatus(ctx, r, target)
		if err != nil {
			problem.WriteControllerError(w, r, status, err)
			return
		}
		if observed.Availability != contract.TunUnsupported && observed.Enabled == enabled {
			s.auditRequest(r, "tun.toggle", target.Id, target.Id, "ok", "{}")
			problem.WriteJSON(w, http.StatusOK, observed)
			return
		}
	}
	if enabled {
		problem.WriteCoded(w, r, http.StatusConflict, "TUN_ENABLE_UNCONFIRMED", "开启未生效：内核没有报告 TUN 已开启。请检查 Mihomo 日志中的 Start TUN listening error，以及内核的设备、权限和 TUN 配置。", "TUN enable did not take effect: core did not report TUN enabled. Check Mihomo logs, device nodes, and permissions.")
		return
	}
	problem.WriteCoded(w, r, http.StatusConflict, "TUN_DISABLE_UNCONFIRMED", "关闭未生效：内核没有确认 TUN 已关闭，请重新检测并查看 Mihomo 日志。", "TUN disable was not confirmed by core; re-check status and Mihomo logs.")
}

func canonicalTunFields(fields *contract.TunFields) error {
	if fields.Stack != nil {
		fields.Stack = new(strings.ToLower(*fields.Stack))
	}
	if fields.RouteExcludeAddress != nil {
		cidrs := *fields.RouteExcludeAddress
		for index, cidr := range cidrs {
			prefix, err := netip.ParsePrefix(cidr)
			if err != nil {
				return problem.NewLocalizedError("INVALID_ROUTE_EXCLUDE", "route-exclude-address", "路由排除地址须为 IPv4 或 IPv6 CIDR，例如 192.168.0.0/16", "Excluded routes must be valid IPv4 or IPv6 CIDR ranges, e.g. 192.168.0.0/16.")
			}
			cidrs[index] = prefix.String()
		}
		slices.Sort(cidrs)
	}
	if fields.DnsHijack != nil {
		slices.Sort(*fields.DnsHijack)
	}
	return nil
}

func decodeTunFields(raw json.RawMessage) (observedTun, bool) {
	var observed observedTun
	if json.Unmarshal(raw, &observed) != nil || !observed.editable() {
		return observedTun{}, false
	}
	fields := &observed.TunFields
	fields.Mtu = new(ptr(fields.Mtu))
	fields.StrictRoute = new(ptr(fields.StrictRoute))
	fields.AutoRedirect = new(ptr(fields.AutoRedirect))
	fields.RouteExcludeAddress = new(append([]string{}, ptr(fields.RouteExcludeAddress)...))
	fields.DnsHijack = new(append([]string{}, ptr(fields.DnsHijack)...))
	if err := canonicalTunFields(fields); err != nil {
		return observedTun{}, false
	}
	return observed, true
}

func (s *Server) readTunSettings(ctx context.Context, target coreclient.Endpoint) (contract.TunSettings, int, error) {
	if !supportsTunSettings(target.Kind) {
		return contract.TunSettings{}, http.StatusUnprocessableEntity, problem.NewLocalizedError("TUN_SETTINGS_UNSUPPORTED", "", "此后端未提供 Mihomo 虚拟网卡参数", "This backend does not expose Mihomo TUN settings.")
	}
	raw, status, err := coreclient.Call(ctx, target, http.MethodGet, "/configs", nil, nil)
	if err != nil {
		return contract.TunSettings{}, status, err
	}
	var config struct{ Tun json.RawMessage }
	if json.Unmarshal(raw, &config) != nil {
		return contract.TunSettings{}, http.StatusBadGateway, problem.NewLocalizedError("CORE_CONFIG_INVALID", "", "控制器返回的运行配置无效", "Controller runtime configuration response is invalid.")
	}
	observed, ok := decodeTunFields(config.Tun)
	var revisionFields map[string]json.RawMessage
	if !ok || json.Unmarshal(config.Tun, &revisionFields) != nil {
		return contract.TunSettings{}, http.StatusUnprocessableEntity, problem.NewLocalizedError("TUN_SETTINGS_NOT_EDITABLE", "", "控制器没有返回可编辑的虚拟网卡参数", "Controller did not return editable TUN settings.")
	}
	return contract.TunSettings{
		Enabled:  *observed.Enable,
		Fields:   observed.TunFields,
		Revision: contentDigest(target.SourceVersion, revisionFields),
	}, http.StatusOK, nil
}

func (s *Server) ReadTunSettings(w http.ResponseWriter, r *http.Request, id string, params contract.ReadTunSettingsParams) {
	target, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	observed, status, err := s.readTunSettings(r.Context(), target)
	if err != nil {
		problem.WriteControllerError(w, r, status, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, observed)
}

func validateTunChanges(changes *contract.TunFields, current contract.TunFields) error {
	if err := canonicalTunFields(changes); err != nil {
		return err
	}
	if changes.Stack != nil && !slices.Contains([]string{"system", "gvisor", "mixed", "mips"}, *changes.Stack) {
		return problem.NewLocalizedError("INVALID_TUN_STACK", "stack", "请选择有效的 TUN 协议栈", "Choose a valid TUN stack.")
	}
	if changes.DnsMode != nil && (current.DnsMode == nil || !slices.Contains([]string{"", "disabled", "native", "hijack"}, *changes.DnsMode)) {
		return problem.NewLocalizedError("UNSUPPORTED_TUN_DNS_MODE", "dns-mode", "当前内核不支持所选 TUN DNS 模式", "Selected TUN DNS mode is not supported by this core.")
	}
	if changes.Device != nil && strings.IndexFunc(*changes.Device, unicode.IsControl) >= 0 {
		return problem.NewLocalizedError("INVALID_TUN_DEVICE", "device", "网卡名称包含控制字符", "Device name contains control characters.")
	}
	if changes.Mtu != nil && (*changes.Mtu < 0 || *changes.Mtu > 65535) {
		return problem.NewLocalizedError("INVALID_TUN_MTU", "mtu", "MTU 必须是 0 至 65535 的整数，0 表示自动", "MTU must be an integer between 0 and 65535 (0 for auto).")
	}
	autoRoute := current.AutoRoute
	if changes.AutoRoute != nil {
		autoRoute = changes.AutoRoute
	}
	autoRedirect := current.AutoRedirect
	if changes.AutoRedirect != nil {
		autoRedirect = changes.AutoRedirect
	}
	if (changes.AutoRoute != nil || changes.AutoRedirect != nil) && ptr(autoRedirect) && !ptr(autoRoute) {
		return problem.NewLocalizedError("TUN_AUTO_REDIRECT_REQUIRES_ROUTE", "auto-redirect", "自动重定向需要开启自动路由", "auto-redirect requires auto-route to be enabled.")
	}
	if changes.DnsHijack != nil {
		for _, address := range *changes.DnsHijack {
			transport, host, hasTransport := strings.Cut(address, "://")
			if !hasTransport {
				host = address
			} else if transport != "udp" && transport != "tcp" {
				return problem.NewLocalizedError("INVALID_DNS_HIJACK_SCHEME", "dns-hijack", "DNS 劫持地址的协议应为 udp 或 tcp", "DNS hijack transport must be udp or tcp.")
			}
			if after, anyIP := strings.CutPrefix(host, "any:"); anyIP {
				host = "0.0.0.0:" + after
			}
			if _, err := netip.ParseAddrPort(host); err != nil {
				return problem.NewLocalizedError("INVALID_DNS_HIJACK_ADDR", "dns-hijack", "DNS 劫持地址须包含 IP 和端口，例如 any:53 或 tcp://[::1]:53", "DNS hijack entry must include IP and port, e.g. any:53 or tcp://[::1]:53.")
			}
		}
	}
	return nil
}

func (s *Server) EditTunSettings(w http.ResponseWriter, r *http.Request, id string, params contract.EditTunSettingsParams) {
	target, ok := s.coreEndpoint(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	var input contract.EditTunSettingsJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	if input.Revision == "" || input.Changes == (contract.TunFields{}) {
		problem.WriteCoded(w, r, http.StatusBadRequest, "TUN_REVISION_REQUIRED", "请先读取虚拟网卡参数，再提交修改", "Read current TUN parameters before submitting changes.")
		return
	}
	s = s.forBackend(id)
	s.withLockedSourceCheck(w, r, target, func() {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		before, status, err := s.readTunSettings(ctx, target)
		if err != nil {
			problem.WriteControllerError(w, r, status, err)
			return
		}
		if input.Revision != before.Revision {
			problem.WriteCoded(w, r, http.StatusConflict, "TUN_SETTINGS_CONFLICT", "虚拟网卡参数已变化，请重新读取后再修改", "TUN parameters changed; reload before modifying.")
			return
		}
		if err := validateTunChanges(&input.Changes, before.Fields); err != nil {
			problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
			return
		}
		patch := struct {
			contract.TunFields
			Enable bool `json:"enable"`
		}{input.Changes, before.Enabled}
		if _, status, err = coreclient.Call(ctx, target, http.MethodPatch, "/configs", nil, map[string]any{"tun": patch}); err != nil {
			var failure *problem.ControllerError
			if errors.As(err, &failure) && failure.Problem.Controller != nil &&
				(failure.Problem.Controller.Status == nil || failure.Problem.Controller.Reason == contract.CoreBadResponse) {
				problem.WriteCoded(w, r, http.StatusBadGateway, "TUN_WRITE_UNCONFIRMED", "控制器未确认写入，结果待确认。请重新读取虚拟网卡参数", "Controller did not confirm write; reload TUN parameters to verify.")
				return
			}
			problem.WriteControllerError(w, r, status, err)
			return
		}
		after, _, err := s.readTunSettings(ctx, target)
		if err != nil {
			problem.WriteCoded(w, r, http.StatusBadGateway, "TUN_READBACK_FAILED", "写入后无法读取虚拟网卡状态，结果待确认。请重新读取参数", "Write sent, but reading back TUN parameters failed; reload to verify.")
			return
		}
		if after.Enabled != before.Enabled {
			problem.WriteCoded(w, r, http.StatusConflict, "TUN_STATE_CHANGED", "Mihomo 重建虚拟网卡后启停状态发生变化，请查看内核日志并重新读取参数", "TUN enable state changed after recreation; check core logs and reload parameters.")
			return
		}
		expected := tunFieldMap(before.Fields)
		maps.Copy(expected, tunFieldMap(input.Changes))
		observed := tunFieldMap(after.Fields)
		resolveAutomaticTunDevice(expected, observed, after.Enabled)
		if !reflect.DeepEqual(expected, observed) {
			problem.WriteCoded(w, r, http.StatusConflict, "TUN_READBACK_MISMATCH", "Mihomo 回读的虚拟网卡参数与提交值不同，请重新读取实际值", "TUN parameters read back from Mihomo differ from submitted values; reload actual settings.")
			return
		}
		s.auditRequest(r, "tun.settings", target.Id, "tun", "ok", "{}")
		problem.WriteJSON(w, http.StatusOK, after)
	})
}

func anyStrings(items []string) []any {
	out := make([]any, len(items))
	for i, item := range items {
		out[i] = item
	}
	return out
}

func tunFieldMap(fields contract.TunFields) object {
	out := object{}
	if fields.AutoDetectInterface != nil {
		out["auto-detect-interface"] = *fields.AutoDetectInterface
	}
	if fields.AutoRedirect != nil {
		out["auto-redirect"] = *fields.AutoRedirect
	}
	if fields.AutoRoute != nil {
		out["auto-route"] = *fields.AutoRoute
	}
	if fields.Device != nil {
		out["device"] = *fields.Device
	}
	if fields.DnsHijack != nil {
		out["dns-hijack"] = anyStrings(*fields.DnsHijack)
	}
	if fields.DnsMode != nil {
		out["dns-mode"] = *fields.DnsMode
	}
	if fields.Mtu != nil {
		out["mtu"] = float64(*fields.Mtu)
	}
	if fields.RouteExcludeAddress != nil {
		out["route-exclude-address"] = anyStrings(*fields.RouteExcludeAddress)
	}
	if fields.Stack != nil {
		out["stack"] = *fields.Stack
	}
	if fields.StrictRoute != nil {
		out["strict-route"] = *fields.StrictRoute
	}
	return out
}

func resolveAutomaticTunDevice(expected, observed object, enabled bool) {
	if name, ok := observed["device"].(string); enabled && ok && expected["device"] == "" {
		expected["device"] = name
	}
}

func checkCandidateTun(config object, observed object) error {
	encoded, _ := json.Marshal(config)
	var expected contract.TunFields
	if err := json.Unmarshal(encoded, &expected); err != nil {
		return problem.NewLocalizedError("INVALID_TUN_CANDIDATE", "", "候选配置中的虚拟网卡参数格式无效", "Candidate TUN parameters have invalid format.")
	}
	if err := canonicalTunFields(&expected); err != nil {
		return err
	}
	fields := tunFieldMap(expected)
	resolveAutomaticTunDevice(fields, observed, observed["enable"] == true)
	for field, wanted := range fields {
		if !reflect.DeepEqual(observed[field], wanted) {
			return problem.NewLocalizedError("TUN_READBACK_MISMATCH", "", "内核回读的虚拟网卡参数不符："+field, "Observed core TUN field mismatch: "+field)
		}
	}
	return nil
}
