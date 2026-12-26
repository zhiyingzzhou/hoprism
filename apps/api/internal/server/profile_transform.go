package server

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync/atomic"

	"github.com/metacubex/mihomo/common/convert"
	"github.com/metacubex/mihomo/common/orderedmap"
	"go.yaml.in/yaml/v3"
	"golang.org/x/sync/errgroup"

	"hoprism/internal/contract"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

var allowedProfileFields = []string{
	"proxies", "proxy-groups", "proxy-providers", "rules", "rule-providers", "sub-rules",
	"dns", "hosts", "sniffer", "mode", "ipv6", "routing-mark", "tcp-concurrent",
	"unified-delay", "geodata-mode", "geosite-matcher", "global-client-fingerprint", "find-process-mode",
}

func copyMap(value object) object {
	if value == nil {
		return object{}
	}
	result := make(object, len(value))
	for k, v := range value {
		result[k] = cloneValue(v)
	}
	return result
}

func cloneValue(v any) any {
	switch typed := v.(type) {
	case map[string]any:
		if typed == nil {
			return nil
		}
		out := make(object, len(typed))
		for k, item := range typed {
			out[k] = cloneValue(item)
		}
		return out
	case []any:
		if typed == nil {
			return nil
		}
		out := make([]any, len(typed))
		for i, item := range typed {
			out[i] = cloneValue(item)
		}
		return out
	case *dnsPolicy:
		if typed == nil {
			return nil
		}
		out := orderedmap.New[string, any]()
		for pair := typed.Oldest(); pair != nil; pair = pair.Next() {
			out.Set(pair.Key, cloneValue(pair.Value))
		}
		return out
	case map[string]string:
		if typed == nil {
			return nil
		}
		out := make(map[string]string, len(typed))
		maps.Copy(out, typed)
		return out
	case []string:
		if typed == nil {
			return nil
		}
		out := make([]string, len(typed))
		copy(out, typed)
		return out
	default:
		return v
	}
}

func mergeObjects(dst, src object) {
	for k, v := range src {
		if policy, ok := v.(*dnsPolicy); ok {
			previous, _ := dst[k].(*dnsPolicy)
			dst[k] = mergeDNSPolicies(previous, policy)
		} else if obj(v) != nil && obj(dst[k]) != nil {
			mergeObjects(obj(dst[k]), obj(v))
		} else if v == nil {
			delete(dst, k)
		} else {
			dst[k] = v
		}
	}
}

func parseNodes(raw string) ([]any, error) {
	list, err := convert.ConvertsV2Ray([]byte(raw))
	if err != nil || len(list) == 0 {
		return nil, problem.NewLocalizedError("NO_USABLE_NODES", "", "没有找到可用节点；需要 Clash YAML、Base64 或节点分享链接", "No usable nodes found; expected Clash YAML, Base64, or share links.")
	}
	out := make([]any, len(list))
	for i, node := range list {
		out[i] = node
	}
	return out, nil
}

func indexNodes(cfg object) map[string]object {
	out := map[string]object{}
	for _, item := range array(cfg["proxies"]) {
		node := obj(item)
		out[text(node["name"])] = node
	}
	for provider, item := range obj(cfg["proxy-providers"]) {
		details := obj(item)
		override := obj(details["override"])
		payload := array(details["payload"])
		if snapshot := obj(cfg[providerIndexField])[provider]; snapshot != nil {
			payload = array(snapshot)
		}
		for _, entry := range payload {
			node := copyMap(obj(entry))
			name := text(node["name"])
			if len(array(override["proxy-name"])) > 0 || len(array(override["override-expr"])) > 0 {
				continue
			}
			if dialer := text(details["dialer-proxy"]); dialer != "" {
				node["dialer-proxy"] = dialer
			}
			for _, field := range []string{"udp", "tfo", "mptcp", "udp-over-tcp", "up", "down", "name-cert-verify", "interface-name", "routing-mark", "skip-cert-verify", "ip-version", "dialer-proxy"} {
				if value, ok := override[field]; ok {
					node[field] = value
				}
			}
			effective := text(override["additional-prefix"]) + name + text(override["additional-suffix"])
			node["name"] = effective
			if text(cfg[flatProviderField]) == provider {
				out[effective] = node
			} else {
				out[provider+" / "+effective] = node
			}
		}
	}
	return out
}

func (s *Server) ConvertNodeLinks(w http.ResponseWriter, r *http.Request) {
	var input contract.ConvertNodeLinksJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	nodes, err := parseNodes(input.Content)
	if err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, nodes)
}

func looksLikeYAML(raw string) bool {
	for line := range strings.SplitSeq(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || trimmed == "---" {
			continue
		}
		if strings.HasPrefix(trimmed, "-") {
			return true
		}
		if key, _, hasColon := strings.Cut(trimmed, ":"); hasColon {
			if key != "" && !strings.ContainsAny(key, " \t/\\?=&") {
				return true
			}
		}
		break
	}
	return false
}

func parseProfileSource(input contract.ProfileInput) (object, error) {
	raw := strings.TrimSpace(strings.TrimPrefix(input.Content, "\ufeff"))
	if raw == "" {
		return nil, problem.NewLocalizedError("PROFILE_EMPTY", "", "订阅内容为空", "Profile content is empty.")
	}
	src := object{}
	yamlErr := yaml.Unmarshal([]byte(raw), (*configWithDNSPolicies)(&src))
	if yamlErr != nil || src == nil || (src["proxies"] == nil && src["proxy-providers"] == nil && src["proxy-groups"] == nil && src["rules"] == nil) {
		nodes, err := parseNodes(raw)
		if err != nil {
			if yamlErr != nil && looksLikeYAML(raw) {
				redacted := logging.RedactError(yamlErr)
				if input.Url != "" {
					return nil, subscription.SourceIssueLocalized(contract.SourceContent, subscription.SourceHost(input.Url), "YAML 格式错误："+redacted, "Invalid YAML syntax: "+redacted)
				}
				return nil, problem.NewLocalizedError("INVALID_YAML", "", "YAML 格式错误："+redacted, "Invalid YAML syntax: "+redacted)
			}
			if input.Url != "" {
				return nil, subscription.SourceIssueLocalized(contract.SourceContent, subscription.SourceHost(input.Url), err.Error(), problem.LocalizeFromError(&http.Request{Header: http.Header{"Accept-Language": {"en-US"}}}, err))
			}
			return nil, err
		}
		src = object{"proxies": nodes}
	}
	return src, nil
}

func applyProfileSequences(config object, sequences map[string]contract.Sequence) error {
	for field := range sequences {
		if field != "rules" && field != "proxies" && field != "proxy-groups" {
			return problem.NewLocalizedError("INVALID_SEQUENCE_TARGET", "", "无效的编辑目标", "Invalid sequence target.")
		}
	}
	for _, field := range []string{"rules", "proxies", "proxy-groups"} {
		sequence, ok := sequences[field]
		if !ok || len(sequence.Prepend)+len(sequence.Append)+len(sequence.Delete) == 0 {
			continue
		}
		removed := map[string]bool{}
		for _, entry := range sequence.Delete {
			removed[entry] = true
		}
		entries := append([]any{}, sequence.Prepend...)
		for _, entry := range array(config[field]) {
			name := text(entry)
			if field != "rules" {
				name = text(obj(entry)["name"])
			}
			if !removed[name] {
				entries = append(entries, entry)
			}
		}
		config[field] = append(entries, sequence.Append...)
		if field != "proxies" {
			continue
		}
		newNames := []any{}
		added := map[string]bool{}
		for _, part := range [][]any{sequence.Prepend, sequence.Append} {
			for _, entry := range part {
				name := text(obj(entry)["name"])
				if name != "" && !added[name] {
					newNames = append(newNames, name)
					added[name] = true
				}
			}
		}
		first := true
		for _, entry := range array(config["proxy-groups"]) {
			group := obj(entry)
			kind := text(group["type"])
			include := first && len(newNames) > 0 && (kind == "select" || kind == "selector")
			members, hasList := group["proxies"].([]any)
			if !hasList && !include {
				continue
			}
			next := []any{}
			if include {
				next = append(next, newNames...)
				first = false
			}
			for _, member := range members {
				name := text(member)
				if !removed[name] && (!include || !added[name]) {
					next = append(next, member)
					if include {
						added[name] = true
					}
				}
			}
			group["proxies"] = next
		}
	}
	return nil
}

func normalizeProfile(ctx context.Context, scriptSlots chan struct{}, input contract.ProfileInput, src object, trusted []string, fetch subscription.FetchOptions, global contract.Enhancements, trace *[]contract.ScriptEntry, snapshot []byte) (object, error) {
	flat := input.Url != "" && netutil.ValidHTTPURL(input.Url) && len(src) == 1 && len(array(src["proxies"])) > 0
	var flatNodes string
	if flat {
		flatNodes = contentDigest(src["proxies"])
	}
	if err := applyProfileSequences(src, ptr(input.Sequences)); err != nil {
		return nil, err
	}
	src, err := enhanceProfile(ctx, scriptSlots, src, input.Name, trace, global, contract.Enhancements{Merge: input.Override, Script: ptr(input.Script)})
	if err != nil {
		return nil, err
	}
	cfg := object{}
	for _, field := range allowedProfileFields {
		if val, exists := src[field]; exists {
			cfg[field] = val
		}
	}
	if dns := obj(cfg["dns"]); dns != nil {
		if err := portableProxyDNS(dns, text(dns["listen"])); err != nil {
			return nil, err
		}
		delete(dns, "listen")
	}
	seen := map[string]bool{}
	for _, value := range array(cfg["proxies"]) {
		node := obj(value)
		name := text(node["name"])
		if name == "" || seen[name] || text(node["type"]) == "" {
			return nil, problem.NewLocalizedError("INVALID_PROXY_NODE", "", "节点缺少名称、类型或存在重复名称", "Proxy node is missing name/type or has a duplicate name.")
		}
		seen[name] = true
	}
	providers := obj(cfg["proxy-providers"])
	if len(providers) > maxProfileProviders {
		return nil, problem.NewLocalizedError("TOO_MANY_PROXY_PROVIDERS", "", "单份配置最多支持 32 个节点提供者", "At most 32 proxy-providers are allowed per profile.")
	}
	providerNames := make([]string, 0, len(providers))
	for name := range providers {
		providerNames = append(providerNames, name)
	}
	sort.Strings(providerNames)

	type httpProviderJob struct {
		name     string
		provider object
	}
	var httpJobs []httpProviderJob
	var saved object
	for _, name := range providerNames {
		provider := obj(providers[name])
		switch text(provider["type"]) {
		case "inline":
		case "http":
			if snapshot == nil {
				httpJobs = append(httpJobs, httpProviderJob{name: name, provider: provider})
				continue
			}
			// Metadata edits must never download providers or use nodes from a different source.
			if saved == nil {
				if err := json.Unmarshal(snapshot, &saved); err != nil {
					return nil, err
				}
				cfg[providerIndexField] = object{}
			}
			link, _, err := providerRequest(input.Url, provider)
			if err != nil {
				return nil, err
			}
			prev := obj(obj(saved["proxy-providers"])[name])
			nodes := obj(saved[providerIndexField])[name]
			if nodes == nil || prev["url"] != link || !reflect.DeepEqual(prev["header"], provider["header"]) {
				return nil, problem.NewLocalizedError("PROVIDER_CHANGED", "", "代理集合来源已变更，请更新订阅后重试。", "The provider source changed. Refresh the subscription and retry.")
			}
			obj(cfg[providerIndexField])[name] = nodes
			provider["url"] = link
			delete(provider, "path")
		default:
			return nil, problem.NewLocalizedError("UNSUPPORTED_FILE_PROVIDER", "", "订阅中的文件型节点提供者不读取服务器文件；请改为 HTTP 或 inline", "File-based proxy-providers are disallowed; use HTTP or inline.")
		}
	}
	if len(httpJobs) > 0 {
		type fetchedProvider struct {
			link string

			proxies any
		}
		fetched := make([]fetchedProvider, len(httpJobs))
		group, gCtx := errgroup.WithContext(ctx)
		fetch.Budget = new(atomic.Int64)
		fetch.Budget.Store(maxInput)
		group.SetLimit(providerConcurrency)
		providerTrusted := trusted
		if strings.TrimSpace(input.Url) != "" {
			parentHost := subscription.SourceHost(input.Url)
			if parentHost == "" || !slices.Contains(trusted, parentHost) {
				providerTrusted = nil
			}
		}
		for idx, job := range httpJobs {
			group.Go(func() error {
				link, content, err := fetchProvider(gCtx, input.Url, job.provider, providerTrusted, fetch)
				if err != nil {
					return err
				}
				data := object{}
				if yaml.Unmarshal([]byte(content), &data) != nil || len(array(data["proxies"])) == 0 {
					proxies, parseErr := parseNodes(content)
					if parseErr != nil {
						var loc *problem.LocalizedError
						enMsg := logging.RedactError(parseErr)
						if errors.As(parseErr, &loc) {
							enMsg = loc.En
						}
						return subscription.SourceIssueLocalized(contract.SourceContent, subscription.SourceHost(link), parseErr.Error(), enMsg)
					}
					data["proxies"] = proxies
				}
				fetched[idx] = fetchedProvider{
					link: link,

					proxies: data["proxies"],
				}
				return nil
			})
		}
		if err := group.Wait(); err != nil {
			return nil, err
		}
		for idx, job := range httpJobs {
			res := fetched[idx]
			if cfg[providerIndexField] == nil {
				cfg[providerIndexField] = object{}
			}
			obj(cfg[providerIndexField])[job.name] = res.proxies
			job.provider["url"] = res.link
			delete(job.provider, "path")
		}
	}
	if len(obj(cfg["rule-providers"])) > 128 {
		return nil, problem.NewLocalizedError("TOO_MANY_RULE_PROVIDERS", "", "单份配置最多支持 128 个规则提供者", "At most 128 rule-providers are allowed per profile.")
	}
	for _, v := range obj(cfg["rule-providers"]) {
		source := obj(v)
		switch text(source["type"]) {
		case "inline":
		case "http":
			link, _, err := providerRequest(input.Url, source)
			if err != nil {
				return nil, err
			}
			source["url"] = link
		default:
			return nil, problem.NewLocalizedError("UNSUPPORTED_FILE_RULE_PROVIDER", "", "文件型规则源须提供可独立迁移的 HTTP 或 inline 内容", "File-based rule-providers must use portable HTTP or inline sources.")
		}
		delete(source, "path")
	}
	nodes := indexNodes(cfg)
	if len(nodes) == 0 && len(array(cfg["rules"])) == 0 && len(array(cfg["proxy-groups"])) == 0 {
		return nil, problem.NewLocalizedError("PROFILE_NO_NODES", "", "配置没有可用的节点", "Configuration has no usable nodes, rules, or groups.")
	}
	if len(nodes) > 10000 {
		return nil, problem.NewLocalizedError("TOO_MANY_NODES", "", "单份配置超过 10000 个节点", "Profile exceeds the 10,000 node limit.")
	}
	for _, node := range nodes {
		if text(node["name"]) == "" || text(node["type"]) == "" {
			return nil, problem.NewLocalizedError("INVALID_PROVIDER_NODE", "", "无效提供者节点", "Invalid provider node.")
		}
	}
	if len(nodes) > 0 && len(array(cfg["proxy-groups"])) == 0 {
		names := []any{}
		for _, n := range array(cfg["proxies"]) {
			names = append(names, obj(n)["name"])
		}
		use := make([]string, 0, len(providers))
		for name := range providers {
			use = append(use, name)
		}
		sort.Strings(use)
		group := object{"name": "PROXY", "type": "select"}
		if len(names) > 0 {
			group["proxies"] = names
		}
		if len(use) > 0 {
			group["use"] = use
		}
		if seen["PROXY"] {
			return nil, problem.NewLocalizedError("PROXY_GROUP_CONFLICT", "", "PROXY 名称冲突，请指定策略组", "PROXY group name conflict; define proxy-groups explicitly.")
		}
		cfg["proxy-groups"] = []any{group}
	}
	if len(array(cfg["rules"])) == 0 && len(array(cfg["proxy-groups"])) > 0 {
		cfg["rules"] = []any{"MATCH," + text(obj(array(cfg["proxy-groups"])[0])["name"])}
	}
	if flat && flatNodes == contentDigest(cfg["proxies"]) && src["proxy-providers"] == nil && src["proxy-groups"] == nil && src["rules"] == nil && src["sub-rules"] == nil && len(ptr(input.Sequences)) == 0 && trivialScript(ptr(input.Script)) && trivialScript(global.Script) && !ptr(ptr(input.Option).DangerAcceptInvalidCerts) && !ptr(ptr(input.Option).WithProxy) && !ptr(ptr(input.Option).SelfProxy) && (input.Option == nil || input.Option.AllowAutoUpdate == nil || *input.Option.AllowAutoUpdate) {
		const name = "subscription-nodes"
		interval := input.Interval
		if interval <= 0 {
			interval = 1440
		}
		provider := object{"type": "http", "url": input.Url, "interval": interval * 60}
		if ua := ptr(ptr(input.Option).UserAgent); ua != "" {
			provider["header"] = object{"User-Agent": []any{ua}}
		}
		cfg[providerIndexField] = object{name: cfg["proxies"]}
		cfg[flatProviderField] = name
		delete(cfg, "proxies")
		cfg["proxy-providers"] = object{name: provider}
		group := obj(array(cfg["proxy-groups"])[0])
		delete(group, "proxies")
		group["use"] = []any{name}
	}
	cfg[nativeFormatField] = nativeFormatVersion
	return cfg, nil
}

type storedProfile struct {
	contract.Profile
	Console           []contract.ScriptEntry `json:"console,omitempty"`
	DraftHash         string                 `json:"draftHash,omitempty"`
	ProviderDNSPolicy string                 `json:"providerDNSPolicy"`
}
