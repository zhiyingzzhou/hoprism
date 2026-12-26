package server

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
	"golang.org/x/net/http/httpguts"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/diff"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

func providerRequest(parent string, definition object) (string, http.Header, error) {
	address := text(definition["url"])
	if !netutil.ValidHTTPURL(address) && parent != "" && address != "" {
		base, baseErr := url.Parse(parent)
		relative, relErr := url.Parse(address)
		if baseErr == nil && relErr == nil {
			address = base.ResolveReference(relative).String()
		}
	}
	if !netutil.ValidHTTPURL(address) {
		return "", nil, problem.NewLocalizedError("INVALID_PROVIDER_URL", "", "提供者需要有效的 HTTP(S) 地址", "Provider requires a valid HTTP(S) URL.")
	}
	headers := http.Header{}
	if value, exists := definition["header"]; exists && obj(value) == nil {
		return "", nil, problem.NewLocalizedError("INVALID_PROVIDER_HEADERS", "", "提供者请求头必须是映射", "Provider headers must be a mapping.")
	}
	for name, entry := range obj(definition["header"]) {
		name = http.CanonicalHeaderKey(name)
		if !httpguts.ValidHeaderFieldName(name) ||
			strings.HasPrefix(name, "X-Hoprism-") ||
			slices.Contains([]string{"Connection", "Cookie", "Host", "Origin", "Referer", "Content-Length", "Transfer-Encoding", "Proxy-Authorization", "Proxy-Connection", "Upgrade", "Trailer", "Te"}, name) {
			return "", nil, problem.NewLocalizedError("UNSUPPORTED_PROVIDER_HEADER", "", "提供者请求头不受支持", "Unsupported provider header.")
		}
		values := array(entry)
		if scalar, ok := entry.(string); ok {
			values = []any{scalar}
		}
		if len(values) == 0 || len(values) > 16 || len(headers) > 64 {
			return "", nil, problem.NewLocalizedError("INVALID_PROVIDER_HEADERS", "", "提供者请求头格式无效", "Invalid provider header format.")
		}
		for _, value := range values {
			line, ok := value.(string)
			if !ok || len(line) > 8192 || !httpguts.ValidHeaderFieldValue(line) {
				return "", nil, problem.NewLocalizedError("INVALID_PROVIDER_HEADERS", "", "提供者请求头格式无效", "Invalid provider header format.")
			}
			headers.Add(name, line)
		}
	}
	return address, headers, nil
}

func fetchProvider(ctx context.Context, parent string, definition object, trusted []string, settings subscription.FetchOptions) (string, string, error) {
	address, headers, err := providerRequest(parent, definition)
	if err != nil {
		return "", "", err
	}
	settings.Headers = headers
	content, err := subscription.ReadSubscription(ctx, address, trusted, settings)
	return address, content, err
}

func readNative(content string) (object, error) {
	if !utf8.ValidString(content) || len(content) > maxInput || strings.TrimSpace(content) == "" {
		return nil, problem.NewLocalizedError("INVALID_NATIVE_YAML", "", "需要不超过 8 MiB 的 UTF-8 Mihomo YAML", "Expected UTF-8 Mihomo YAML up to 8 MiB.")
	}
	decoder := yaml.NewDecoder(strings.NewReader(content))
	var cfg object
	if decoder.Decode((*configWithDNSPolicies)(&cfg)) != nil || len(cfg) == 0 || !errors.Is(decoder.Decode(&yaml.Node{}), io.EOF) {
		return nil, problem.NewLocalizedError("INVALID_NATIVE_YAML", "", "需要单个有效的 Mihomo YAML 映射（不得含有重复字段或第二份文档）", "Expected a single valid Mihomo YAML mapping without duplicate keys or extra documents.")
	}
	return cfg, nil
}

func portableDependencies(cfg object) error {
	for _, field := range []string{"proxy-providers", "rule-providers"} {
		for _, raw := range obj(cfg[field]) {
			provider := obj(raw)
			switch text(provider["type"]) {
			case "inline":
			case "http":
				if _, _, err := providerRequest("", provider); err != nil {
					return err
				}
			default:
				return problem.NewLocalizedError("NON_PORTABLE_PROVIDER", "", "存在本地文件或不支持的提供者。单文件迁移需要 HTTP(S) 或 inline 提供者", "Local or unsupported providers detected; portable publishing requires HTTP(S) or inline providers.")
			}
			delete(provider, "path")
			if text(provider["path-in-bundle"]) != "" {
				return problem.NewLocalizedError("NON_PORTABLE_BUNDLE_PROVIDER", "", "提供者依赖外部资源包，不能单文件迁移", "Provider depends on an external resource bundle and cannot be exported standalone.")
			}
		}
	}
	var walk func(any) error
	walk = func(value any) error {
		switch node := value.(type) {
		case map[string]any:
			for name, child := range node {
				switch name {
				case "certificate", "private-key", "client-auth-cert", "ca-cert", "ca", "client-cert", "client-key", "certificate-path", "key-path", "private-key-path", "ech-key", "custom-certificates", "custom-certifactes":
					values := []any{child}
					if list, ok := child.([]any); ok {
						values = list
					}
					for _, v := range values {
						s := text(v)
						decoded, _ := base64.StdEncoding.DecodeString(s)
						if s != "" && !strings.Contains(s, "-----BEGIN ") && (name != "private-key" || len(decoded) != 32) {
							return problem.NewLocalizedError("NON_PORTABLE_TLS_ASSET", "", "配置引用本地证书、密钥或其他文件；请先将依赖转换为可内嵌形式", "Configuration references local certificates or key files; inline them before publishing.")
						}
					}
				case "private-key-file", "rule-file", "mmdb-file", "geoip-file", "geosite-file":
					if text(child) != "" {
						return problem.NewLocalizedError("NON_PORTABLE_EXTERNAL_FILE", "", "配置引用外部文件，不满足单文件迁移要求", "Configuration references external files and cannot be deployed standalone.")
					}
				}
				if err := walk(child); err != nil {
					return err
				}
			}
		case []any:
			for _, v := range node {
				if err := walk(v); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return walk(cfg)
}

func allowedOverlay(base, profile object) object {
	result := copyMap(base)
	listen, hasListen := obj(result["dns"])["listen"]
	for _, field := range allowedProfileFields {
		if value, exists := profile[field]; exists {
			result[field] = value
			continue
		}
		switch field {
		case "proxies", "proxy-groups", "proxy-providers", "rules", "rule-providers", "sub-rules":
			delete(result, field)
		}
	}
	if hasListen {
		if obj(result["dns"]) == nil {
			result["dns"] = object{}
		}
		obj(result["dns"])["listen"] = listen
	}
	return result
}

func groupByName(cfg object, name string) object {
	for _, raw := range array(cfg["proxy-groups"]) {
		if group := obj(raw); text(group["name"]) == name {
			return group
		}
	}
	return nil
}

func builtinOutbound(name string) bool {
	switch name {
	case "DIRECT", "REJECT", "REJECT-DROP", "COMPATIBLE", "PASS", "PASS-RULE":
		return true
	}
	return false
}

func validateDialerHop(name string, node object) error {
	kind := text(node["type"])
	kindEn := kind
	if node == nil {
		if !builtinOutbound(name) {
			return nil
		}
		kind = "内置策略"
		kindEn = "built-in policy"
	} else if !builtinOutbound(strings.ToUpper(kind)) && !strings.EqualFold(kind, "dns") && !strings.EqualFold(kind, "rematch") {
		return nil
	}
	return problem.NewLocalizedError(
		"CHAIN_UNSUPPORTED_DIALER_HOP",
		"",
		fmt.Sprintf("「%s」（%s）不支持 dialer-proxy，不能通过上一跳连接。请更换节点；未写入内核", name, kind),
		fmt.Sprintf("%q (%s) does not support dialer-proxy for chaining. Choose another node; core unchanged.", name, kindEn),
	)
}

func (s *Server) composeNative(base object, input contract.Activation, previous contract.State, live coreObservation) (object, contract.State, map[string]string, error) {
	next := contract.State{Profile: input.Profile, Group: input.Group, Hops: input.Hops}
	if next.Hops == nil {
		next.Hops = []contract.Hop{}
	}
	if len(next.Hops) == 1 || len(next.Hops) > 8 {
		return nil, next, nil, problem.NewLocalizedError("INVALID_CHAIN_LENGTH", "", "代理链需要 2–8 个不同节点", "Proxy chains require 2–8 distinct hops.")
	}
	profile, err := s.publicationProfile(input.Profile)
	if err != nil {
		return nil, next, nil, err
	}
	cfg := allowedOverlay(base, profile)
	selected := map[string]string{}
	if previous.Profile == next.Profile && (len(previous.Hops) > 0 || len(next.Hops) > 0) {
		live.applyRuntimeSettings(cfg)
	}
	settings, err := s.profileSettings(input.Profile)
	if err != nil {
		return nil, next, nil, err
	}
	if settings.UnifiedDelay != nil {
		cfg["unified-delay"] = *settings.UnifiedDelay
	}
	if err := applyDNSOverride(cfg, settings.Dns.Enabled, settings.Dns.Content); err != nil {
		return nil, next, nil, err
	}
	if len(next.Hops) == 0 {
		next.Group = ""
	} else {
		group := groupByName(cfg, next.Group)
		if (group == nil && next.Group != "GLOBAL") || (group != nil && !slices.Contains([]string{"select", "url-test", "fallback"}, text(group["type"]))) {
			return nil, next, nil, problem.NewLocalizedError("INVALID_CHAIN_GROUP", "", "请选择可手动指定节点的策略组", "Select a policy group that supports manual node selection.")
		}
		prefix := "HP·"
		used := map[string]bool{}
		for _, source := range array(cfg["proxies"]) {
			used[text(obj(source)["name"])] = true
		}
		for _, source := range array(cfg["proxy-groups"]) {
			used[text(obj(source)["name"])] = true
		}
		for _, node := range indexNodes(profile) {
			used[text(node["name"])] = true
		}
		for {
			collision := false
			for name := range used {
				if strings.HasPrefix(name, prefix) {
					collision = true
					break
				}
			}
			if !collision {
				break
			}
			prefix += "·"
		}
		for _, raw := range array(cfg["proxy-groups"]) {
			sibling := obj(raw)
			if text(sibling["name"]) == next.Group || (sibling["include-all"] != true && sibling["include-all-proxies"] != true) {
				continue
			}
			exclude := "^" + regexp.QuoteMeta(prefix)
			if original := text(sibling["exclude-filter"]); original != "" {
				exclude = original + "`" + exclude
			}
			sibling["exclude-filter"] = exclude
		}
		seen := map[contract.Hop]bool{}
		previousHop := ""
		cache := map[string]map[string]object{next.Profile: indexNodes(profile)}
		for position, hop := range next.Hops {
			if seen[hop] {
				return nil, next, nil, problem.NewLocalizedError("DUPLICATE_CHAIN_HOP", "", "同一节点不能在代理链重复", "The same node cannot appear twice in a proxy chain.")
			}
			seen[hop] = true
			if _, exists := cache[hop.Profile]; !exists {
				source, err := s.publicationProfile(hop.Profile)
				if err != nil {
					return nil, next, nil, err
				}
				cache[hop.Profile] = indexNodes(source)
			}
			node := cache[hop.Profile][hop.Node]
			if previousHop != "" {
				if err := validateDialerHop(hop.Node, node); err != nil {
					var loc *problem.LocalizedError
					if errors.As(err, &loc) {
						return nil, next, nil, problem.NewLocalizedError(loc.Code, "", fmt.Sprintf("第 %d 跳%s", position+1, loc.Zh), fmt.Sprintf("Hop #%d: %s", position+1, loc.En))
					}
					return nil, next, nil, err
				}
			}
			if node == nil {
				return nil, next, nil, problem.NewLocalizedError("CHAIN_HOP_NOT_FOUND", "", fmt.Sprintf("第 %d 跳「%s」不在所选订阅中", position+1, hop.Node), fmt.Sprintf("Hop #%d (%s) was not found in the selected profile.", position+1, hop.Node))
			}
			clone := copyMap(node)
			if text(clone["dialer-proxy"]) != "" {
				return nil, next, nil, problem.NewLocalizedError("CHAIN_NODE_HAS_DIALER", "", "此节点已有 dialer-proxy 链，不能无损拼接", "This node already defines a dialer-proxy chain and cannot be chained losslessly.")
			}
			name := fmt.Sprintf("%s%d·%s", prefix, position+1, hop.Node)
			clone["name"] = name
			if previousHop != "" {
				clone["dialer-proxy"] = previousHop
			}
			previousHop = name
			cfg["proxies"] = append(array(cfg["proxies"]), clone)
		}
		if old := live.Proxies[next.Group]; previous.Profile == next.Profile && previous.Group == next.Group && len(previous.Hops) > 0 {
			next.Previous = previous.Previous
		} else if member, ok := old.configuredMember(); ok && previous.Profile == next.Profile {
			next.Previous = member
		} else if group == nil {
			next.Previous = "DIRECT"
		} else if text(group["type"]) == "select" {
			if name := text(group["default-selected"]); name != "" {
				next.Previous = name
			} else if names := array(group["proxies"]); len(names) > 0 {
				next.Previous = text(names[0])
			}
		}
		if group != nil {
			group["proxies"] = append([]any{previousHop}, array(group["proxies"])...)
			if text(group["type"]) == "select" {
				group["default-selected"] = previousHop
			}
		}
		selected[next.Group] = previousHop
	}
	if previous.Profile == next.Profile && len(previous.Hops) > 0 && previous.Group != next.Group {
		if previous.Previous != "" || live.Proxies[previous.Group].Fixed != nil {
			selected[previous.Group] = previous.Previous
		}
	}
	if err := portableDependencies(cfg); err != nil {
		return nil, next, nil, err
	}
	return cfg, next, selected, nil
}

func sanitizePreviewConfig(cfg object) object {
	cloned := maps.Clone(cfg)
	delete(cloned, "secret")
	delete(cloned, "authentication")
	return cloned
}

func truncatePreviewText(rawText string) (string, bool) {
	if len(rawText) <= maxPreviewTextBytes {
		return rawText, false
	}
	end := maxPreviewTextBytes
	for end > 0 && !utf8.RuneStart(rawText[end]) {
		end--
	}
	return rawText[:end] + "\n# ... (预览已截断，完整内容请导出原生配置)\n", true
}

func buildPublicationPreviewWithOptions(currentCfg, candidateCfg object, omitFullYaml bool) (contract.PublicationPreview, error) {
	currentSanitized := sanitizePreviewConfig(currentCfg)
	candidateSanitized := sanitizePreviewConfig(candidateCfg)

	currentRaw, err := yaml.Marshal(currentSanitized)
	if err != nil {
		return contract.PublicationPreview{}, problem.NewLocalizedError("PREVIEW_ENCODE_FAILED", "", "无法序列化当前配置", "Failed to serialize current configuration.")
	}
	candidateRaw, err := yaml.Marshal(candidateSanitized)
	if err != nil {
		return contract.PublicationPreview{}, problem.NewLocalizedError("PREVIEW_ENCODE_FAILED", "", "无法序列化候选配置", "Failed to serialize candidate configuration.")
	}

	currentText := string(currentRaw)
	candidateText := string(candidateRaw)
	unified, added, removed, diffTruncated := diff.Unified("running/config.yaml", "candidate/config.yaml", currentText, candidateText, 3, maxPreviewTextBytes)

	var curOut, candOut string
	var curTrunc, candTrunc bool
	if !omitFullYaml {
		curOut, curTrunc = truncatePreviewText(currentText)
		candOut, candTrunc = truncatePreviewText(candidateText)
	} else {
		curTrunc = len(currentText) > maxPreviewTextBytes
		candTrunc = len(candidateText) > maxPreviewTextBytes
	}

	return contract.PublicationPreview{
		CurrentYaml:   curOut,
		CandidateYaml: candOut,
		UnifiedDiff:   unified,
		Truncated:     diffTruncated || curTrunc || candTrunc,
		Summary: contract.PublicationDiffSummary{
			AddedLines:          added,
			RemovedLines:        removed,
			ProxiesDelta:        len(array(candidateSanitized["proxies"])) - len(array(currentSanitized["proxies"])),
			GroupsDelta:         len(array(candidateSanitized["proxy-groups"])) - len(array(currentSanitized["proxy-groups"])),
			RulesDelta:          len(array(candidateSanitized["rules"])) - len(array(currentSanitized["rules"])),
			DnsChanged:          !reflect.DeepEqual(currentSanitized["dns"], candidateSanitized["dns"]),
			UnifiedDelayChanged: !reflect.DeepEqual(currentSanitized["unified-delay"], candidateSanitized["unified-delay"]),
		},
	}, nil
}

func (s *Server) currentConfirmedConfig(view publicationView) (object, error) {
	priorContent := view.confirmedContent()
	if priorContent == "" {
		return nil, problem.NewLocalizedError("CURRENT_CONFIG_UNCONFIRMED", "", "无法确认当前配置", "Unable to verify current running configuration.")
	}
	priorCfg, err := readNative(priorContent)
	if err != nil {
		return nil, problem.NewLocalizedError("CONFIRMED_CONFIG_UNREADABLE", "", "已确认的配置不能读取", "Confirmed configuration could not be parsed.")
	}
	view.Live.applyRuntimeSettings(priorCfg)
	return priorCfg, nil
}

func (s *Server) PreviewActivation(w http.ResponseWriter, r *http.Request, id string, params contract.PreviewActivationParams) {
	var input contract.Activation
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	s = s.forBackend(id)

	ep, view, ok := s.explicitView(w, r, id, params.XHoprismSource, input.ExpectedVersion)
	if !ok {
		return
	}
	if view.observationErr == nil && view.Uncertain == "" && view.Baseline == "" && view.Artifact.Content == "" {
		if content, _, synthesized := synthesizeMinimalBaseline(view.Live); synthesized {
			view.Baseline = content
			view.BaselineProof = view.Live.configProof
		}
	}
	if !publicationReady(w, r, view) {
		return
	}
	base, err := readNative(view.Baseline)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	var candidateCfg object
	if err := s.withSource(r.Context(), ep, func() error {
		var composeErr error
		candidateCfg, _, _, composeErr = s.composeNative(base, input, view.State, view.Live)
		return composeErr
	}); err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	currentCfg, err := s.currentConfirmedConfig(view)
	if err != nil {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	preview, err := buildPublicationPreviewWithOptions(currentCfg, candidateCfg, ptr(params.OmitFullYaml))
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, preview)
}

func (s *Server) PreviewRevision(w http.ResponseWriter, r *http.Request, id, revision string, params contract.PreviewRevisionParams) {
	s = s.forBackend(id)

	_, view, ok := s.explicitView(w, r, id, params.XHoprismSource, params.XHoprismRevision)
	if !ok || !publicationReady(w, r, view) {
		return
	}
	var rawConfig []byte
	err := s.withRequestCommit(r.Context(), func() error {
		return s.reader().QueryRowContext(r.Context(), `SELECT config FROM revisions WHERE backend=? AND id=?`, id, revision).Scan(&rawConfig)
	})
	if problem.IsConflict(err) {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	if err != nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "REVISION_NOT_FOUND", "没有此实例的版本", "Revision not found for this backend.")
		return
	}
	plainConfig, decErr := s.openConfigText(string(rawConfig))
	if decErr != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "版本读取失败", "Failed to decrypt revision configuration.", decErr)
		return
	}
	candidateCfg, err := readNative(plainConfig)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	currentCfg, err := s.currentConfirmedConfig(view)
	if err != nil {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return
	}
	preview, err := buildPublicationPreviewWithOptions(currentCfg, candidateCfg, ptr(params.OmitFullYaml))
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, preview)
}

func portableSelections(cfg object, live coreObservation) error {
	for name, proxy := range live.Proxies {
		if proxy.All == nil {
			continue
		}
		group := groupByName(cfg, name)
		kind := strings.ToLower(proxy.Type)
		if kind != "selector" {
			if proxy.Fixed != nil && *proxy.Fixed != "" {
				return problem.NewLocalizedError("NON_PORTABLE_FIXED_GROUP", "", "当前 URLTest/Fallback 有手动固定选择，原生 YAML 无法无损表达；请先恢复自动选择再导出", "URLTest/Fallback group has a fixed override; reset to automatic selection before exporting native YAML.")
			}
			continue
		}
		if !slices.Contains(proxy.All, proxy.Now) {
			return problem.NewLocalizedError("GROUP_SELECTION_UNVERIFIED", "", "无法确认策略组的当前成员", "Unable to verify current selection of proxy group.")
		}
		if group == nil {
			if name != "GLOBAL" {
				return problem.NewLocalizedError("UNKNOWN_RUNTIME_GROUP", "", "存在不属于已确认配置的策略组", "Runtime contains a proxy group absent from the confirmed configuration.")
			}
			if len(proxy.All) > 0 && proxy.Now == proxy.All[0] {
				continue
			}
			for _, member := range proxy.All {
				if _, known := live.Proxies[member]; !known {
					return problem.NewLocalizedError("NON_PORTABLE_GLOBAL_GROUP", "", "无法以原生 YAML 表示 GLOBAL 的动态成员", "Cannot represent dynamic GLOBAL members in portable YAML.")
				}
			}
			group = object{"name": name, "type": "select", "proxies": proxy.All}
			cfg["proxy-groups"] = append(array(cfg["proxy-groups"]), group)
		}
		group["default-selected"] = proxy.Now
	}
	return nil
}

func (s *Server) configSnapshot(w http.ResponseWriter, r *http.Request, id string, expected *string) (coreclient.Endpoint, publicationView, bool) {
	ep, ok := s.coreEndpoint(w, r, id, expected)
	if !ok {
		return ep, publicationView{}, false
	}
	if !ep.Managed {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "PUBLICATION_UNSUPPORTED", "此实例不支持 Mihomo 配置发布", "This backend does not support Mihomo configuration publishing.")
		return ep, publicationView{}, false
	}
	view, err := s.publicationSnapshot(r.Context(), ep)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取本实例的发布记录", "Failed to load publication state.", err)
		return ep, view, false
	}
	return ep, view, true
}

func (s *Server) verifiedConfig(w http.ResponseWriter, r *http.Request, ep coreclient.Endpoint, view publicationView) (object, coreObservation, bool) {
	view, err := s.observePublication(r.Context(), ep, view)
	if err != nil {
		problem.WriteErr(w, r, http.StatusConflict, err)
		return nil, view.Live, false
	}
	content := view.confirmedContent()
	if content == "" {
		switch {
		case view.observationErr != nil:
			problem.WriteControllerError(w, r, http.StatusBadGateway, view.observationErr)
		case view.Uncertain != "":
			problem.WriteCoded(w, r, http.StatusConflict, "PUBLICATION_UNCERTAIN", "上次应用的结果待确认。请核对这台 Mihomo 正在使用的 config.yaml，再点「导入启动配置」。", "Previous apply outcome is uncertain; check running config.yaml and re-import baseline.")
		case view.Artifact.Content == "" && view.Baseline == "":
			problem.WriteCoded(w, r, http.StatusConflict, "BASELINE_REQUIRED", "还没有这台 Mihomo 的配置原文。请先点「导入启动配置」，选择它正在使用的 config.yaml。", "No baseline config yet; import the running config.yaml first.")
		default:
			problem.WriteCoded(w, r, http.StatusConflict, "RUNTIME_DRIFT_DETECTED", "这台 Mihomo 的运行配置已变更。请点「导入启动配置」，重新提供它正在使用的 config.yaml。", "Runtime config drifted; re-import the active config.yaml baseline.")
		}
		return nil, view.Live, false
	}
	cfg, err := readNative(content)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "CONFIRMED_CONFIG_UNREADABLE", "已保存配置不能读取", "Saved configuration could not be parsed.")
		return nil, view.Live, false
	}
	view.Live.applyRuntimeSettings(cfg)
	return cfg, view.Live, true
}

func (s *Server) ExportMihomo(w http.ResponseWriter, r *http.Request, id string, params contract.ExportMihomoParams) {
	s = s.forBackend(id)

	ep, view, ok := s.configSnapshot(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	cfg, live, ok := s.verifiedConfig(w, r, ep, view)
	if !ok {
		return
	}
	if err := portableDependencies(cfg); err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	if err := portableSelections(cfg, live); err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	content, err := yaml.Marshal(func() object {
		if !requestPrincipal(r.Context()).IsAdmin() {
			return sanitizePreviewConfig(cfg)
		}
		return cfg
	}())
	if err != nil || len(content) > maxInput {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "EXPORT_TOO_LARGE", "完整文件过大或无法生成", "Full exported file exceeds limit or failed to marshal.")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="config.yaml"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(content)
}

func (s *Server) RuntimeProfile(w http.ResponseWriter, r *http.Request, id string, params contract.RuntimeProfileParams) {
	s = s.forBackend(id)

	w.Header().Set("Cache-Control", "no-store")
	ep, view, ok := s.configSnapshot(w, r, id, params.XHoprismSource)
	if !ok {
		return
	}
	// Without a document there is nothing to verify against /proxies and /rules.
	if view.Baseline == "" && view.Artifact.Content == "" && view.State.Applied == "" && view.Uncertain == "" {
		runtime, _, _, err := readProxyMode(r.Context(), ep)
		if err != nil {
			problem.WriteControllerError(w, r, http.StatusBadGateway, err)
			return
		}
		if err := s.withSource(r.Context(), ep, func() error { return nil }); err != nil {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteJSON(w, http.StatusOK, object{"runtime": runtime})
		return
	}
	document, live, ok := s.verifiedConfig(w, r, ep, view)
	if !ok {
		return
	}
	visible := object{}
	for _, fields := range [][]string{allowedProfileFields, coreclient.PublicRuntimeFields, {"log-level", "interface-name"}} {
		for _, field := range fields {
			if value, exists := document[field]; exists {
				visible[field] = value
			}
		}
	}
	if len(live.Tun) > 0 {
		visible["tun"] = live.Tun
	} else if enabled, exists := obj(document["tun"])["enable"].(bool); exists {
		visible["tun"] = object{"enable": enabled}
	}
	result, err := yaml.Marshal(visible)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "INVALID_CONFIG_FORMAT", "配置格式无效", "Invalid configuration format.")
		return
	}
	problem.WriteJSON(w, http.StatusOK, string(result))
}
