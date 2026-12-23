// Package dae implements native dae controller authentication, routing, and async settling.
package dae

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
)

type route struct{ method, path, resource, flag string }

var routes = map[string]route{
	"version":         {"GET", "/version", "", ""},
	"capabilities":    {"GET", "/capabilities", "", ""},
	"runtime":         {"GET", "/runtime", "runtime", ""},
	"outbounds":       {"GET", "/runtime/outbounds", "runtime_outbounds", ""},
	"memory":          {"GET", "/runtime/memory", "runtime_memory", ""},
	"trafficHistory":  {"GET", "/runtime/traffic/history", "traffic_history", ""},
	"memoryHistory":   {"GET", "/runtime/memory/history", "memory_history", ""},
	"datapath":        {"GET", "/datapath", "datapath", ""},
	"runtimeSettings": {"GET", "/runtime/settings", "runtime_settings", ""},
	"patchRuntime":    {"PATCH", "/runtime/settings", "runtime_settings", ""},
	"groups":          {"GET", "/groups", "groups", ""},
	"group":           {"GET", "/groups/{name}", "groups", ""},
	"select":          {"PUT", "/groups/{name}/selection", "groups", "selection"},
	"patchGroup":      {"PATCH", "/groups/{name}/config", "groups", "config_patch"},
	"nodes":           {"GET", "/nodes", "nodes", ""},
	"node":            {"GET", "/nodes/{name}", "nodes", ""},
	"createNode":      {"POST", "/nodes", "nodes", "can_manage"},
	"deleteNode":      {"DELETE", "/nodes/{name}", "nodes", "can_manage"},
	"providers":       {"GET", "/providers", "providers", ""},
	"provider":        {"GET", "/providers/{name}", "providers", ""},
	"refreshProvider": {"POST", "/providers/{name}/refresh", "providers", "can_refresh"},
	"createProvider":  {"POST", "/providers", "providers", "can_manage"},
	"deleteProvider":  {"DELETE", "/providers/{name}", "providers", "can_manage"},
	"probe":           {"POST", "/probes", "probes", ""},
	"rules":           {"GET", "/rules", "rules", ""},
	"trace":           {"POST", "/routing/trace", "routing_trace", ""},
	"connections":     {"GET", "/connections", "connections", ""},
	"close":           {"DELETE", "/connections/{name}", "connections", "can_close"},
	"closeFiltered":   {"DELETE", "/connections", "connections", "can_close"},
	"flows":           {"GET", "/flows", "flows", ""},
	"flow":            {"GET", "/flows/{name}", "flows", ""},
	"dns":             {"POST", "/dns/query", "dns_query", ""},
	"dnsRules":        {"GET", "/dns/rules", "dns_rules", ""},
	"dnsLog":          {"GET", "/dns/log", "dns_log", ""},
	"dnsCache":        {"GET", "/dns/cache", "dns_cache", "read"},
	"deleteDNS":       {"DELETE", "/dns/cache/{name}", "dns_cache", "delete_entry"},
	"deleteDNSName":   {"DELETE", "/dns/cache", "dns_cache", "delete_name"},
	"flushDNS":        {"POST", "/dns/cache/flush", "dns_cache", "flush"},
	"config":          {"GET", "/config", "config", ""},
	"source":          {"GET", "/config/sources/{name}", "config", ""},
	"saveSource":      {"PUT", "/config/sources/{name}", "config", "writable"},
	"createSource":    {"POST", "/config/sources", "config", "create"},
	"validate":        {"POST", "/config/validate", "config_validate", ""},
	"geo":             {"GET", "/geodata", "geodata", ""},
	"updateGeo":       {"POST", "/geodata/update", "geodata", "can_update"},
	"reload":          {"POST", "/operations/reload", "reload", ""},
	"resume":          {"POST", "/operations/resume", "resume", ""},
	"suspend":         {"POST", "/operations/suspend", "suspend", ""},
}

// Mutates reports whether a command changes the managed core.
func Mutates(op string) bool {
	r, ok := routes[op]
	return ok && r.method != http.MethodGet && op != "trace" && op != "dns" && op != "validate"
}

// RequiresOperate reports whether a command mutates the core or returns raw config/source secrets.
func RequiresOperate(op string) bool {
	return Mutates(op) || op == "config" || op == "source"
}

type session struct {
	Token   string    `json:"token"`
	Expires time.Time `json:"expires_at"`
	source  [32]byte
}

const (
	maxCachedSessions = 128
	capabilitiesTTL   = 60 * time.Second
)

type cachedCaps struct {
	resources Resources
	source    [32]byte
	expires   time.Time
}

// SessionStore caches bearer tokens acquired via dae password authentication.
type SessionStore struct {
	mu       sync.Mutex
	sessions map[string]session
	caps     map[string]cachedCaps
	pending  singleflight.Group
	capsSF   singleflight.Group
}

// Auth is the shared dae session store used across REST and stream handlers.
var Auth = SessionStore{
	sessions: map[string]session{},
	caps:     map[string]cachedCaps{},
}

func isProbeEndpointID(id string) bool {
	return strings.HasPrefix(id, "probe-")
}

func endpointCacheHash(ep coreclient.Endpoint) [32]byte {
	return sha256.Sum256([]byte(ep.SourceVersion + "\x00" + ep.URL + "\x00" + ep.Username + "\x00" + ep.Secret))
}

// Drop removes any cached session and capabilities entry for the given backend ID.
func (s *SessionStore) Drop(id string) {
	s.mu.Lock()
	delete(s.sessions, id)
	delete(s.caps, id)
	s.mu.Unlock()
}

// Credential returns a valid token for ep, performing password discovery/login when Username is set.
func (s *SessionStore) Credential(ctx context.Context, ep coreclient.Endpoint) (string, error) {
	if ep.Username == "" {
		return ep.Secret, nil
	}
	ephemeral := isProbeEndpointID(ep.Id)
	source := endpointCacheHash(ep)
	if !ephemeral {
		s.mu.Lock()
		current := s.sessions[ep.Id]
		s.mu.Unlock()
		if current.source == source && current.Expires.After(time.Now().Add(15*time.Second)) {
			return current.Token, nil
		}
	}
	sfKey := fmt.Sprintf("%s:%x", ep.Id, source)
	if ephemeral {
		sfKey = fmt.Sprintf("probe:%x:%d", source, time.Now().UnixNano())
	}
	result := s.pending.DoChan(sfKey, func() (any, error) {
		parent := ctx
		if !ephemeral {
			parent = context.WithoutCancel(ctx)
		}
		loginCtx, cancel := context.WithTimeout(parent, 15*time.Second)
		defer cancel()
		plain := ep
		plain.Secret = ""
		raw, _, err := coreclient.Call(loginCtx, plain, http.MethodGet, "/api", nil, nil)
		if err != nil {
			return nil, err
		}
		var discovery struct {
			Auth struct {
				Mode  string
				Setup bool `json:"setup_required"`
			}
		}
		if json.Unmarshal(raw, &discovery) != nil || discovery.Auth.Mode != "password" {
			return nil, problem.NewLocalizedError("DAE_AUTH_MODE", "username", "dae 未报告密码模式；令牌模式请清空用户名", "dae did not advertise password authentication; clear the username to use token mode.")
		}
		if discovery.Auth.Setup {
			return nil, problem.NewLocalizedError("DAE_NOT_INITIALIZED", "", "此 dae 尚未初始化，请先在可信环境设置管理员；面板不会自动创建账户", "This dae instance is not initialized yet; configure an admin account first in a trusted environment.")
		}
		raw, status, err := coreclient.Call(loginCtx, plain, http.MethodPost, "/api/v1/auth/login", nil, map[string]any{
			"username": ep.Username,
			"password": ep.Secret,
		})
		if err != nil {
			if status == http.StatusUnauthorized || status == http.StatusForbidden {
				return nil, problem.NewLocalizedError("DAE_LOGIN_FAILED", "secret", "dae 登录失败，请检查用户名和口令", "dae login failed; check username and secret.")
			}
			return nil, err
		}
		var next session
		if json.Unmarshal(raw, &next) != nil || next.Token == "" || !next.Expires.After(time.Now()) {
			return nil, problem.NewLocalizedError("DAE_INVALID_SESSION", "", "dae 登录响应缺少有效会话", "dae login response did not contain a valid session.")
		}
		if !ephemeral {
			next.source = source
			s.mu.Lock()
			now := time.Now()
			for k, v := range s.sessions {
				if !v.Expires.After(now) {
					delete(s.sessions, k)
				}
			}
			for len(s.sessions) >= maxCachedSessions {
				var evictID string
				var earliest time.Time
				for k, v := range s.sessions {
					if evictID == "" || v.Expires.Before(earliest) {
						evictID = k
						earliest = v.Expires
					}
				}
				if evictID == "" {
					break
				}
				delete(s.sessions, evictID)
			}
			s.sessions[ep.Id] = next
			s.mu.Unlock()
		}
		return next.Token, nil
	})
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case response := <-result:
		if response.Err != nil {
			return "", response.Err
		}
		return response.Val.(string), nil
	}
}

func call(ctx context.Context, ep coreclient.Endpoint, method, path string, query map[string]string, body any, headers map[string]string) ([]byte, int, error) {
	for attempt := 0; ; attempt++ {
		token, err := Auth.Credential(ctx, ep)
		if err != nil {
			return nil, http.StatusBadGateway, err
		}
		secured := ep
		secured.Secret = token
		raw, status, err := coreclient.NativeCall(ctx, secured, method, "/api/v1"+path, query, body, headers)
		if status != http.StatusUnauthorized || ep.Username == "" || attempt != 0 {
			return raw, status, err
		}
		Auth.Drop(ep.Id)
	}
}

// Resources maps dae capability resource names to feature/permission maps.
type Resources map[string]map[string]any

// Allows reports whether resource is marked available and optional flag is enabled.
func (caps Resources) Allows(resource, flag string) bool {
	return caps[resource]["available"] == true && (flag == "" || caps[resource][flag] == true)
}

// Capabilities queries and decodes the controller's /capabilities matrix, caching per endpoint for 60s.
func Capabilities(ctx context.Context, ep coreclient.Endpoint) (Resources, int, error) {
	ephemeral := isProbeEndpointID(ep.Id)
	source := endpointCacheHash(ep)
	now := time.Now()
	if !ephemeral && ep.Id != "" {
		Auth.mu.Lock()
		cached, ok := Auth.caps[ep.Id]
		Auth.mu.Unlock()
		if ok && cached.source == source && now.Before(cached.expires) {
			return cached.resources, http.StatusOK, nil
		}
	}

	type capsResult struct {
		res    Resources
		status int
	}
	sfKey := fmt.Sprintf("caps:%s:%x", ep.Id, source)
	if ephemeral || ep.Id == "" {
		sfKey = fmt.Sprintf("caps-probe:%x:%d", source, now.UnixNano())
	}
	ch := Auth.capsSF.DoChan(sfKey, func() (any, error) {
		probe, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		raw, status, err := call(probe, ep, http.MethodGet, "/capabilities", nil, nil, nil)
		if err != nil {
			return capsResult{status: status}, err
		}
		var caps struct{ Resources Resources }
		if json.Unmarshal(raw, &caps) != nil || caps.Resources == nil {
			return capsResult{status: http.StatusBadGateway}, problem.NewLocalizedError("DAE_CAPABILITIES_MISSING", "", "dae 未声明 resources 能力表", "dae did not advertise a resources capability table.")
		}
		if !ephemeral && ep.Id != "" {
			Auth.mu.Lock()
			t := time.Now()
			for k, v := range Auth.caps {
				if !t.Before(v.expires) {
					delete(Auth.caps, k)
				}
			}
			for len(Auth.caps) >= maxCachedSessions {
				var evictID string
				var earliest time.Time
				for k, v := range Auth.caps {
					if evictID == "" || v.expires.Before(earliest) {
						evictID = k
						earliest = v.expires
					}
				}
				if evictID == "" {
					break
				}
				delete(Auth.caps, evictID)
			}
			Auth.caps[ep.Id] = cachedCaps{
				resources: caps.Resources,
				source:    source,
				expires:   t.Add(capabilitiesTTL),
			}
			Auth.mu.Unlock()
		}
		return capsResult{res: caps.Resources, status: http.StatusOK}, nil
	})
	select {
	case <-ctx.Done():
		return nil, http.StatusGatewayTimeout, ctx.Err()
	case out := <-ch:
		res, _ := out.Val.(capsResult)
		if out.Err != nil {
			if res.status == 0 {
				res.status = http.StatusBadGateway
			}
			return nil, res.status, out.Err
		}
		return res.res, res.status, nil
	}
}

func containsString(value any, needle string) bool {
	items, _ := value.([]any)
	return slices.ContainsFunc(items, func(item any) bool {
		s, _ := item.(string)
		return s == needle
	})
}

func asMap(value any) map[string]any { m, _ := value.(map[string]any); return m }
func asSlice(value any) []any        { s, _ := value.([]any); return s }
func asString(value any) string      { s, _ := value.(string); return s }

var operationQueries = map[string][]string{
	"nodes": {"limit", "cursor"}, "providers": {"limit", "cursor"}, "flows": {"limit", "cursor"}, "dnsLog": {"limit", "cursor"}, "dnsCache": {"limit", "cursor"},
	"trafficHistory": {"window_seconds", "max_points"}, "memoryHistory": {"window_seconds", "max_points"},
	"closeFiltered": {"src", "type", "all"}, "deleteDNSName": {"name", "type"},
}

// Operation validates capabilities/inputs and executes a native dae control operation.
func Operation(ctx context.Context, ep coreclient.Endpoint, input contract.CoreRequest) ([]byte, int, error) {
	op, ok := routes[input.Op]
	if !ok {
		return nil, http.StatusBadRequest, problem.NewLocalizedError("DAE_UNKNOWN_OP", "", "dae 不存在此操作", "Unsupported dae operation.")
	}
	path := op.path
	if strings.Contains(path, "{name}") {
		id := coreclient.Ptr(input.Name)
		if !coreclient.SafeSegment(id) {
			return nil, http.StatusBadRequest, problem.NewLocalizedError("DAE_INVALID_NAME", "name", "无效的 dae 项目标识", "Invalid dae item identifier.")
		}
		path = strings.Replace(path, "{name}", url.PathEscape(id), 1)
	}
	if op.resource == "" {
		return call(ctx, ep, op.method, path, nil, nil, nil)
	}
	caps, status, err := Capabilities(ctx, ep)
	if err != nil {
		return nil, status, err
	}
	if !caps.Allows(op.resource, op.flag) || (input.Op == "createSource" && !caps.Allows("config", "writable")) {
		return nil, http.StatusConflict, problem.NewLocalizedError("DAE_CAPABILITY_DISABLED", "", "后端未声明此能力，未发送操作", "Backend does not advertise this capability; operation not sent.")
	}
	query := map[string]string{}
	for _, key := range operationQueries[input.Op] {
		if v, ok := coreclient.Ptr(input.Query)[key]; ok {
			query[key] = v
		}
	}
	body := coreclient.Ptr(input.Body)
	var payload any
	if body != nil {
		payload = body
	}
	headers := map[string]string{}
	if op.method == http.MethodGet || op.method == http.MethodDelete {
		payload = nil
	}
	switch input.Op {
	case "connections", "datapath", "dnsCache":
		query["detail"] = "full"
	case "closeFiltered":
		if query["type"] != "" && query["type"] != "tcp" && query["type"] != "udp" {
			return nil, http.StatusBadRequest, problem.NewLocalizedError("DAE_INVALID_CONN_TYPE", "", "无效连接类型", "Invalid connection type.")
		}
		filtered := query["src"] != "" || query["type"] != ""
		if filtered == (query["all"] == "true") {
			return nil, http.StatusBadRequest, problem.NewLocalizedError("DAE_FILTER_REQUIRED", "", "断开连接需要指定过滤条件，或显式选择全部", "Closing connections requires a filter or explicitly selecting all.")
		}
	case "deleteDNSName":
		if strings.TrimSpace(query["name"]) == "" {
			return nil, http.StatusBadRequest, problem.NewLocalizedError("DAE_DNS_DOMAIN_REQUIRED", "", "未指定缓存域名", "Missing cached DNS domain.")
		}
	case "refreshProvider":
		raw, code, err := call(ctx, ep, http.MethodGet, strings.TrimSuffix(path, "/refresh"), nil, nil, nil)
		if err != nil {
			return nil, code, err
		}
		var provider struct{ Kind string }
		if json.Unmarshal(raw, &provider) != nil {
			return nil, http.StatusBadGateway, problem.NewLocalizedError("DAE_INVALID_PROVIDER", "", "无效提供者详情", "Invalid provider details.")
		}
		if provider.Kind == "inline" {
			return nil, http.StatusConflict, problem.NewLocalizedError("DAE_INLINE_PROVIDER", "", "内联提供者随配置生效，无需单独更新。", "Inline providers take effect with configuration and do not support standalone refresh.")
		}
	case "trafficHistory", "memoryHistory":
		for arg, capKey := range map[string]string{"window_seconds": "max_window_seconds", "max_points": "max_points"} {
			if query[arg] != "" {
				requested, parseErr := strconv.Atoi(query[arg])
				maxValue, _ := caps[op.resource][capKey].(float64)
				if parseErr != nil || requested < 1 || (maxValue > 0 && requested > int(maxValue)) {
					return nil, http.StatusBadRequest, problem.NewLocalizedError("DAE_RANGE_EXCEEDED", "", "回放范围超出后端限制", "Replay window exceeds backend limits.")
				}
			}
		}
	case "select", "patchGroup":
		raw, code, err := call(ctx, ep, http.MethodGet, "/groups/"+url.PathEscape(coreclient.Ptr(input.Name)), nil, nil, nil)
		if err != nil {
			return nil, code, err
		}
		var detail struct {
			Capabilities struct {
				Select  bool     `json:"can_select"`
				Mutable []string `json:"mutable_config"`
			}
			Members []struct{ ID string }
		}
		if json.Unmarshal(raw, &detail) != nil {
			return nil, http.StatusBadGateway, problem.NewLocalizedError("DAE_INVALID_GROUP", "", "无效策略组详情", "Invalid policy group details.")
		}
		if input.Op == "select" && (!detail.Capabilities.Select || !slices.ContainsFunc(detail.Members, func(member struct{ ID string }) bool { return member.ID == asString(body["member_id"]) })) {
			return nil, http.StatusConflict, problem.NewLocalizedError("DAE_MEMBER_DISALLOWED", "", "此组不允许所请求的成员选择", "Requested member selection is not allowed in this group.")
		}
		if input.Op == "patchGroup" {
			ops := asSlice(body["operations"])
			if len(ops) == 0 || len(detail.Capabilities.Mutable) == 0 {
				return nil, http.StatusConflict, problem.NewLocalizedError("DAE_GROUP_IMMUTABLE", "", "此组没有可编辑字段", "This group has no editable fields.")
			}
			for _, item := range ops {
				itemPath := asString(asMap(item)["path"])
				field := strings.TrimPrefix(itemPath, "/config/")
				if itemPath == "/policy" {
					field = "policy"
				}
				if (itemPath != "/policy" && !strings.HasPrefix(itemPath, "/config/")) || !slices.Contains(detail.Capabilities.Mutable, field) {
					return nil, http.StatusConflict, problem.NewLocalizedError("DAE_FIELD_IMMUTABLE", "", "此组未声明目标配置字段可修改", "Target group field is not declared mutable.")
				}
			}
			payload = ops
			headers["Content-Type"] = "application/json-patch+json"
		}
	case "patchRuntime":
		for field, val := range body {
			keys := []string{field}
			if field == "log" || field == "dns_log" || field == "flows" {
				if len(asMap(val)) == 0 {
					return nil, http.StatusBadRequest, problem.NewLocalizedError("INVALID_RUNTIME_FIELD", field, "运行设置必须是非空对象", "Runtime settings must be a non-empty object.")
				}
				keys = nil
				for inner := range asMap(val) {
					keys = append(keys, field+"."+inner)
				}
			}
			for _, key := range keys {
				if !containsString(caps[op.resource]["fields"], key) {
					return nil, http.StatusConflict, problem.NewLocalizedError("DAE_RUNTIME_FIELD_IMMUTABLE", "", "后端未声明此运行字段可修改", "Backend does not allow modifying this runtime field.")
				}
			}
			if field == "geodata" && !caps.Allows("geodata", "configurable_sources") {
				return nil, http.StatusConflict, problem.NewLocalizedError("DAE_GEODATA_IMMUTABLE", "", "后端未开放 geodata 源配置", "Backend does not expose configurable geodata sources.")
			}
		}
	case "probe":
		target := asString(asMap(body["target"])["type"])
		if !containsString(caps[op.resource]["targets"], target) || !containsString(caps[op.resource]["kinds"], asString(body["kind"])) || !containsString(caps[op.resource]["ip_versions"], asString(body["ip_version"])) {
			return nil, http.StatusConflict, problem.NewLocalizedError("DAE_UNSUPPORTED_PROBE", "", "后端不支持此探测目标或类型", "Backend does not support this probe target or kind.")
		}
		transports := asSlice(body["transport"])
		if len(transports) == 0 || slices.ContainsFunc(transports, func(value any) bool { return !containsString(caps[op.resource]["transports"], asString(value)) }) {
			return nil, http.StatusConflict, problem.NewLocalizedError("DAE_UNSUPPORTED_TRANSPORT", "", "后端不支持此探测协议", "Backend does not support this probe transport.")
		}
	case "dns":
		if kinds := asSlice(caps[op.resource]["record_types"]); len(kinds) > 0 && slices.ContainsFunc(asSlice(body["type"]), func(item any) bool { return !containsString(kinds, asString(item)) }) {
			return nil, http.StatusConflict, problem.NewLocalizedError("DAE_UNSUPPORTED_DNS_TYPE", "", "后端不支持此 DNS 记录类型", "Backend does not support this DNS record type.")
		}
	case "validate":
		if !containsString(caps[op.resource]["modes"], asString(body["mode"])) {
			return nil, http.StatusConflict, problem.NewLocalizedError("DAE_UNSUPPORTED_VALIDATE_MODE", "", "后端不支持此校验模式", "Backend does not support this validation mode.")
		}
	}
	if input.Op == "saveSource" || input.Op == "patchGroup" {
		rev := coreclient.Ptr(input.Revision)
		if !coreclient.SafeSegment(rev) || strings.ContainsAny(rev, `"\`) {
			return nil, http.StatusBadRequest, problem.NewLocalizedError("DAE_REVISION_REQUIRED", "", "条件写入需要有效版本，请重新读取", "Conditional write requires a valid revision; reload and retry.")
		}
		headers["If-Match"] = `"` + rev + `"`
	}
	raw, status, err := call(ctx, ep, op.method, path, query, payload, headers)
	if err != nil || status != http.StatusAccepted {
		return raw, status, err
	}
	var accepted struct {
		ID string `json:"operation_id"`
	}
	if json.Unmarshal(raw, &accepted) != nil || !coreclient.SafeSegment(accepted.ID) {
		return nil, http.StatusBadGateway, problem.NewLocalizedError("DAE_MISSING_OP_ID", "", "dae 接受了操作但未返回可跟踪的编号", "dae accepted the operation without returning a trackable operation ID.")
	}
	return Settle(ctx, ep, accepted.ID, input.Op)
}

// Settle polls an asynchronous dae operation until it succeeds, fails, or times out.
func Settle(ctx context.Context, ep coreclient.Endpoint, id, op string) ([]byte, int, error) {
	wait, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	for {
		raw, status, err := call(wait, ep, http.MethodGet, "/operations/"+url.PathEscape(id), nil, nil, nil)
		if err != nil {
			if errors.Is(wait.Err(), context.DeadlineExceeded) && ctx.Err() == nil {
				return nil, http.StatusGatewayTimeout, problem.NewLocalizedError("DAE_OP_TIMEOUT", "", fmt.Sprintf("等待 dae 任务 %s 超时；操作可能仍在执行", id), fmt.Sprintf("Timed out waiting for dae operation %s; it may still be running.", id))
			}
			return nil, status, err
		}
		var operation struct {
			Status string
			ID     string `json:"operation_id"`
			Error  struct{ Code, Message string }
		}
		if json.Unmarshal(raw, &operation) != nil || operation.ID != id {
			return nil, http.StatusBadGateway, problem.NewLocalizedError("DAE_OP_ID_MISMATCH", "", "无法确认异步任务编号", "Unable to verify async operation ID.")
		}
		switch operation.Status {
		case "succeeded":
			return raw, http.StatusOK, nil
		case "failed":
			if op == "createNode" && operation.Error.Code == "result_unavailable" &&
				operation.Error.Message == "the write completed but the resource it produced could not be read" {
				result, err := json.Marshal(map[string]any{
					"operation_id": id,
					"status":       "saved",
					"result":       map[string]any{"runtime_readback": "unavailable"},
				})
				return result, http.StatusOK, err
			}
			msg := strings.TrimSpace(logging.RedactError(errors.New(operation.Error.Message)))
			if len(msg) > 240 {
				msg = strings.ToValidUTF8(msg[:240], "") + "..."
			}
			if msg != "" {
				return nil, http.StatusUnprocessableEntity, problem.NewLocalizedError("DAE_OP_FAILED", "", fmt.Sprintf("dae 任务 %s 执行失败：%s", id, msg), fmt.Sprintf("dae operation %s failed: %s", id, msg))
			}
			return nil, http.StatusUnprocessableEntity, problem.NewLocalizedError("DAE_OP_FAILED", "", fmt.Sprintf("dae 任务 %s 执行失败", id), fmt.Sprintf("dae operation %s failed.", id))
		case "queued", "running":
		default:
			return nil, http.StatusBadGateway, problem.NewLocalizedError("DAE_OP_UNKNOWN_STATE", "", "未知的 dae 任务状态", "Unknown dae operation state.")
		}
		select {
		case <-wait.Done():
			return nil, http.StatusGatewayTimeout, problem.NewLocalizedError("DAE_OP_TIMEOUT", "", fmt.Sprintf("等待 dae 任务 %s 超时；操作可能仍在执行", id), fmt.Sprintf("Timed out waiting for dae operation %s; it may still be running.", id))
		case <-time.After(400 * time.Millisecond):
		}
	}
}
