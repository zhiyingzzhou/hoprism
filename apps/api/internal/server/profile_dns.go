package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/metacubex/mihomo/common/orderedmap"
	"go.yaml.in/yaml/v3"

	"hoprism/internal/contract"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

type dnsPolicy = orderedmap.OrderedMap[string, any]
type configWithDNSPolicies object

var dnsPolicyFields = [...]string{"nameserver-policy", "proxy-server-nameserver-policy"}

func (config *configWithDNSPolicies) UnmarshalYAML(node *yaml.Node) error {
	var plain object
	if err := node.Decode(&plain); err != nil {
		return err
	}
	*config = plain
	dns := obj(plain["dns"])
	if obj(dns["nameserver-policy"]) == nil && obj(dns["proxy-server-nameserver-policy"]) == nil {
		return nil
	}
	// Decode only the dns child node instead of re-decoding the entire multi-MB YAML tree.
	root := node
	if root.Kind == yaml.DocumentNode && len(root.Content) > 0 {
		root = root.Content[0]
	}
	if root.Kind == yaml.MappingNode {
		for i := 0; i+1 < len(root.Content); i += 2 {
			if root.Content[i].Value == "dns" {
				var dnsDoc struct {
					Nameservers *dnsPolicy `yaml:"nameserver-policy"`
					Proxy       *dnsPolicy `yaml:"proxy-server-nameserver-policy"`
				}
				if err := root.Content[i+1].Decode(&dnsDoc); err != nil {
					return err
				}
				if dnsDoc.Nameservers != nil {
					dns["nameserver-policy"] = dnsDoc.Nameservers
				}
				if dnsDoc.Proxy != nil {
					dns["proxy-server-nameserver-policy"] = dnsDoc.Proxy
				}
				return nil
			}
		}
	}
	return nil
}

func (config *configWithDNSPolicies) UnmarshalJSON(data []byte) error {
	var plain object
	if err := json.Unmarshal(data, &plain); err != nil {
		return err
	}
	*config = plain
	dns := obj(plain["dns"])
	if obj(dns["nameserver-policy"]) == nil && obj(dns["proxy-server-nameserver-policy"]) == nil {
		return nil
	}
	// Skip re-parsing heavy proxies/rules slices by extracting only the dns sub-object.
	var onlyDNS struct {
		DNS json.RawMessage `json:"dns"`
	}
	if err := json.Unmarshal(data, &onlyDNS); err != nil {
		return err
	}
	if len(onlyDNS.DNS) == 0 {
		return nil
	}
	var dnsDoc struct {
		Nameservers *dnsPolicy `json:"nameserver-policy"`
		Proxy       *dnsPolicy `json:"proxy-server-nameserver-policy"`
	}
	if err := json.Unmarshal(onlyDNS.DNS, &dnsDoc); err != nil {
		return err
	}
	if dnsDoc.Nameservers != nil {
		dns["nameserver-policy"] = dnsDoc.Nameservers
	}
	if dnsDoc.Proxy != nil {
		dns["proxy-server-nameserver-policy"] = dnsDoc.Proxy
	}
	return nil
}

func dnsTargets(value any) object {
	policy, ordered := value.(*dnsPolicy)
	if !ordered {
		return obj(value)
	}
	values := make(object, policy.Len())
	for pair := policy.Oldest(); pair != nil; pair = pair.Next() {
		values[pair.Key] = pair.Value
	}
	return values
}

func mergeDNSPolicies(inherited, changes *dnsPolicy) *dnsPolicy {
	result := orderedmap.New[string, any]()
	for pair := changes.Oldest(); pair != nil; pair = pair.Next() {
		if pair.Value != nil {
			result.Set(pair.Key, pair.Value)
		}
	}
	for pair := inherited.Oldest(); pair != nil; pair = pair.Next() {
		if _, mentioned := changes.Get(pair.Key); !mentioned {
			result.Set(pair.Key, pair.Value)
		}
	}
	return result
}

func parseDNSOverride(content string) (object, error) {
	if len(content) > 64<<10 {
		return nil, problem.NewLocalizedError("DNS_OVERRIDE_TOO_LARGE", "dns", "DNS 覆写最多 64 KiB", "DNS override must not exceed 64 KiB.")
	}
	if strings.TrimSpace(content) == "" {
		return nil, nil
	}
	patch, err := readNative(content)
	if err != nil {
		return nil, err
	}
	for field, value := range patch {
		if (field != "dns" && field != "hosts") || obj(value) == nil {
			return nil, problem.NewLocalizedError("DNS_OVERRIDE_INVALID_ROOT", "dns", "DNS 覆写仅接受 dns 和 hosts 两个 YAML 映射", "DNS override only accepts dns and hosts YAML mappings.")
		}
		if field == "dns" {
			for name, setting := range obj(value) {
				if listen, ok := setting.(string); name == "listen" && ok && listen == "" {
					delete(obj(value), name)
					continue
				}
				if strings.Contains(name, ".") {
					return nil, problem.NewLocalizedError("DNS_NESTED_FIELD", "dns", fmt.Sprintf("dns.%s 需要按 YAML 层级嵌套填写", name), fmt.Sprintf("dns.%s must use nested YAML mapping syntax.", name))
				}
				if err := checkDNSField(name, setting); err != nil {
					return nil, err
				}
			}
		} else if err := checkDNSTargets(field, value); err != nil {
			return nil, err
		}
		if len(obj(value)) == 0 {
			delete(patch, field)
		}
	}
	return patch, nil
}

func dnsTextList(value any) bool {
	entries, ok := value.([]any)
	return ok && !slices.ContainsFunc(entries, func(entry any) bool { return strings.TrimSpace(text(entry)) == "" })
}

func checkDNSTargets(field string, value any) error {
	targets := dnsTargets(value)
	if targets == nil {
		return problem.NewLocalizedError("DNS_TARGETS_INVALID", "dns", fmt.Sprintf("%s 需要主机名或匹配规则到地址的映射", field), fmt.Sprintf("%s must map hostnames or patterns to addresses.", field))
	}
	for name, target := range targets {
		if strings.TrimSpace(name) == "" || (strings.TrimSpace(text(target)) == "" && (len(array(target)) == 0 || !dnsTextList(target))) {
			return problem.NewLocalizedError("DNS_TARGET_ENTRY_INVALID", "dns", fmt.Sprintf("%s 每项需填写名称，以及文本地址或非空地址列表", field), fmt.Sprintf("Each entry in %s requires a name and an address string or non-empty list.", field))
		}
		if field == "hosts" && len(array(target)) > 1 {
			for _, address := range array(target) {
				if _, err := netip.ParseAddr(text(address)); err != nil {
					return problem.NewLocalizedError("DNS_HOSTS_ADDR_INVALID", "dns", fmt.Sprintf("hosts 的 %s 有多个地址时，每项都需要是 IPv4 或 IPv6 地址", name), fmt.Sprintf("When hosts entry %s specifies multiple values, each must be an IPv4 or IPv6 address.", name))
				}
			}
		}
	}
	return nil
}

func checkDNSField(name string, value any) error {
	switch name {
	case "listen":
		host, rawPort, err := net.SplitHostPort(text(value))
		port, portErr := strconv.ParseUint(rawPort, 10, 16)
		if err != nil || portErr != nil || port == 0 || (host != "" && subscription.NormalizedSourceHost(host) == "") {
			return problem.NewLocalizedError("DNS_LISTEN_INVALID", "dns", "dns.listen 需要监听地址和 1–65535 的端口，例如 :1053、127.0.0.1:1053 或 [::1]:1053", "dns.listen requires a host and port in 1–65535, such as :1053, 127.0.0.1:1053, or [::1]:1053.")
		}
	case "enable", "ipv6", "use-hosts", "use-system-hosts", "respect-rules", "prefer-h3", "direct-nameserver-follow-policy", "fallback-lazy-query", "fallback-filter.geoip":
		if _, ok := value.(bool); !ok {
			return problem.NewLocalizedError("DNS_BOOL_INVALID", "dns", fmt.Sprintf("dns.%s 需要 true 或 false", name), fmt.Sprintf("dns.%s must be true or false.", name))
		}
	case "ipv6-timeout", "fake-ip-ttl", "cache-max-size", "listen-routing-mark":
		if number, ok := value.(int); !ok || number < 0 {
			return problem.NewLocalizedError("DNS_INT_INVALID", "dns", fmt.Sprintf("dns.%s 需要非负整数", name), fmt.Sprintf("dns.%s must be a non-negative integer.", name))
		}
	case "nameserver", "default-nameserver", "proxy-server-nameserver", "direct-nameserver", "fallback", "fake-ip-filter", "fallback-filter.domain", "fallback-filter.geosite", "fallback-filter.ipcidr":
		if !dnsTextList(value) {
			return problem.NewLocalizedError("DNS_LIST_INVALID", "dns", fmt.Sprintf("dns.%s 需要文本列表，每行一个值", name), fmt.Sprintf("dns.%s must be a list of non-empty strings.", name))
		}
	case "nameserver-policy", "proxy-server-nameserver-policy":
		return checkDNSTargets("dns."+name, value)
	case "fallback-filter":
		if obj(value) == nil {
			return problem.NewLocalizedError("DNS_MAP_INVALID", "dns", "dns.fallback-filter 需要 YAML 映射", "dns.fallback-filter must be a YAML mapping.")
		}
		for field, setting := range obj(value) {
			if err := checkDNSField("fallback-filter."+field, setting); err != nil {
				return err
			}
		}
	case "enhanced-mode":
		if !slices.Contains([]string{"normal", "redir-host", "fake-ip"}, strings.ToLower(text(value))) {
			return problem.NewLocalizedError("DNS_ENHANCED_MODE_INVALID", "dns", "dns.enhanced-mode 可选 normal、redir-host 或 fake-ip", "dns.enhanced-mode must be normal, redir-host, or fake-ip.")
		}
	case "fake-ip-filter-mode":
		if !slices.Contains([]string{"blacklist", "whitelist", "rule"}, strings.ToLower(text(value))) {
			return problem.NewLocalizedError("DNS_FAKEIP_MODE_INVALID", "dns", "dns.fake-ip-filter-mode 可选 blacklist、whitelist 或 rule", "dns.fake-ip-filter-mode must be blacklist, whitelist, or rule.")
		}
	case "fake-ip-range", "fake-ip-range6":
		if address, ok := value.(string); ok && address == "" {
			return nil
		}
		network, err := netip.ParsePrefix(text(value))
		if err != nil || network.Addr().Is6() != (name == "fake-ip-range6") {
			return problem.NewLocalizedError("DNS_CIDR_INVALID", "dns", fmt.Sprintf("dns.%s 需要对应地址族的 CIDR 网段", name), fmt.Sprintf("dns.%s requires a CIDR prefix of the matching IP family.", name))
		}
	case "cache-algorithm":
		if !slices.Contains([]string{"lru", "arc"}, text(value)) {
			return problem.NewLocalizedError("DNS_CACHE_ALG_INVALID", "dns", "dns.cache-algorithm 可选 lru 或 arc", "dns.cache-algorithm must be lru or arc.")
		}
	case "fallback-filter.geoip-code":
		if strings.TrimSpace(text(value)) == "" {
			return problem.NewLocalizedError("DNS_STRING_INVALID", "dns", fmt.Sprintf("dns.%s 需要非空文本", name), fmt.Sprintf("dns.%s must be a non-empty string.", name))
		}
	default:
		return problem.NewLocalizedError("DNS_UNKNOWN_FIELD", "dns", fmt.Sprintf("无法识别 DNS 覆写字段 dns.%s", name), fmt.Sprintf("Unrecognized DNS override field dns.%s.", name))
	}
	return nil
}

func applyDNSOverride(config object, enabled bool, content string) error {
	patch, err := parseDNSOverride(content)
	if err != nil || !enabled {
		return err
	}
	if len(patch) == 0 {
		return problem.NewLocalizedError("DNS_OVERRIDE_EMPTY", "dns", "请先填写需要覆写的 DNS 或 hosts 字段", "Specify at least one dns or hosts field to override.")
	}
	if changes := obj(patch["dns"]); changes != nil {
		next := object{}
		for field, current := range obj(config["dns"]) {
			if updated := obj(changes[field]); updated != nil && obj(current) != nil {
				current = maps.Clone(obj(current))
			}
			next[field] = current
		}
		mergeObjects(next, changes)
		if host, port, err := net.SplitHostPort(text(next["listen"])); err == nil {
			for _, name := range []string{"nameserver", "default-nameserver", "proxy-server-nameserver", "direct-nameserver", "fallback", "nameserver-policy", "proxy-server-nameserver-policy"} {
				if dnsLoopsTo(next[name], host, port) {
					return problem.NewLocalizedError("DNS_LISTEN_LOOP", "dns", fmt.Sprintf("dns.%s 指向了内核自己的 DNS 监听端口 %s，会造成解析循环。请更换上游地址或监听端口", name, port), fmt.Sprintf("dns.%s points back to the core DNS listener port %s, creating a resolution loop.", name, port))
				}
			}
		}
		config["dns"] = next
	}
	if hosts := obj(patch["hosts"]); hosts != nil {
		mergeObjects(config, object{"hosts": hosts})
	}
	return nil
}

func dnsLoopsTo(value any, host, port string) bool {
	switch target := value.(type) {
	case *dnsPolicy:
		for pair := target.Oldest(); pair != nil; pair = pair.Next() {
			if dnsLoopsTo(pair.Value, host, port) {
				return true
			}
		}
	case object:
		for _, addresses := range target {
			if dnsLoopsTo(addresses, host, port) {
				return true
			}
		}
	case []any:
		return slices.ContainsFunc(target, func(address any) bool { return dnsLoopsTo(address, host, port) })
	case string:
		if ip, err := netip.ParseAddr(target); err == nil && ip.Is6() {
			target = "[" + target + "]"
		}
		if !strings.Contains(target, "://") {
			target = "udp://" + target
		}
		address, err := url.Parse(target)
		if err != nil || (address.Scheme != "udp" && address.Scheme != "tcp") || address.User != nil || address.Fragment != "" || address.RawQuery != "" || address.Path != "" {
			return false
		}
		targetHost, targetPort := address.Hostname(), address.Port()
		if targetPort == "" {
			targetPort = "53"
		}
		if targetPort != port || targetHost == "" {
			return false
		}
		if strings.EqualFold(host, targetHost) {
			return true
		}
		bind, _ := netip.ParseAddr(host)
		upstream, _ := netip.ParseAddr(targetHost)
		bind, upstream = bind.Unmap(), upstream.Unmap()
		if bind.IsValid() && bind == upstream {
			return true
		}
		if strings.EqualFold(targetHost, "localhost") {
			return host == "" || bind.IsUnspecified() || bind.String() == "127.0.0.1" || bind == netip.IPv6Loopback()
		}
		return upstream.IsLoopback() && (host == "" || (bind.IsUnspecified() && bind.Is4() == upstream.Is4()))
	}
	return false
}

func portableProxyDNS(dns object, listener string) error {
	bind, _ := netip.ParseAddrPort(listener)
	ip := bind.Addr().Unmap()
	if !bind.IsValid() || (!ip.IsLoopback() && !ip.IsUnspecified()) {
		return nil
	}
	host, port, _ := net.SplitHostPort(listener)
	sources := array(dns["proxy-server-nameserver"])
	matches := 0
	for _, entry := range sources {
		if dnsLoopsTo(entry, host, port) {
			matches++
		}
	}
	if matches == 0 {
		return nil
	}
	if matches != len(sources) || dns["respect-rules"] == true || len(dnsTargets(dns["proxy-server-nameserver-policy"])) != 0 {
		return problem.NewLocalizedError(
			"DNS_PROXY_PORT_LOOP",
			"dns",
			"订阅把节点 DNS 指向自己的监听端口，且有其他节点解析策略。请在订阅覆写中指定服务器可用的 proxy-server-nameserver，再应用。",
			"Profile sets proxy-server-nameserver to its own listener port while using custom DNS policies. Specify a reachable proxy-server-nameserver in DNS override before applying.",
		)
	}
	delete(dns, "proxy-server-nameserver")
	return nil
}

type profileSettingsDraft struct {
	contract.ProfileSettings
	providerDNSPolicy string
}

func providerDNSPolicy(dns object) string {
	policy := object{}
	for _, field := range []string{"proxy-server-nameserver", "proxy-server-nameserver-policy", "nameserver-policy"} {
		value := dns[field]
		if len(array(value)) > 0 || len(dnsTargets(value)) > 0 || strings.TrimSpace(text(value)) != "" {
			policy[field] = value
		}
	}
	if len(policy) == 0 {
		return ""
	}
	return contentDigest(policy)
}

func reconcileProfileDNS(input *contract.ProfileInput, source string) error {
	if input.DnsOverride == nil {
		return nil
	}
	patch, err := parseDNSOverride(input.DnsOverride.Content)
	if err != nil {
		return err
	}
	if !input.DnsOverride.Enabled {
		return nil
	}
	if len(patch) == 0 {
		return problem.NewLocalizedError("DNS_OVERRIDE_EMPTY", "dns", "请先填写需要覆写的 DNS 或 hosts 字段", "Specify at least one dns or hosts field to override.")
	}
	if source == "" {
		input.DnsConfirmation = nil
	} else if source != ptr(input.DnsConfirmation) {
		input.DnsOverride.Enabled = false
		input.DnsConfirmation = &source
	}
	return nil
}

func (s *Server) profileSettings(profileID string) (profileSettingsDraft, error) {
	global, err := s.enhancements()
	result := profileSettingsDraft{ProfileSettings: contract.ProfileSettings{ProfileId: profileID, UnifiedDelay: global.UnifiedDelay}}
	if err != nil {
		return result, err
	}
	var hash string
	if profileID != "" {
		var raw, confirmation, policy, content sql.NullString
		if err := s.reader().QueryRow(`SELECT json_extract(summary,'$.name'), coalesce(json_extract(summary,'$.draftHash'),''),
			json_extract(input,'$.dnsOverride'), json_extract(input,'$.dnsConfirmation'),
			json_extract(summary,'$.providerDNSPolicy'),
			CASE WHEN json_extract(summary,'$.providerDNSPolicy') IS NULL THEN json_extract(input,'$.content') END
			FROM profiles WHERE backend=? AND id=?`, s.instanceID(), profileID).Scan(&result.ProfileName, &hash, &raw, &confirmation, &policy, &content); err != nil {
			return result, err
		}
		result.providerDNSPolicy = policy.String
		if !policy.Valid {
			source, err := parseProfileSource(contract.ProfileInput{Content: content.String})
			if err != nil {
				return result, err
			}
			result.providerDNSPolicy = providerDNSPolicy(obj(source["dns"]))
		}
		if raw.Valid {
			if err := json.Unmarshal([]byte(raw.String), &result.Dns); err != nil {
				return result, err
			}
		}
		if result.providerDNSPolicy != "" {
			if result.Dns.Enabled && result.providerDNSPolicy != confirmation.String {
				result.Dns.Enabled = false
				result.DnsPolicyChanged = true
			}
			result.DnsNeedsConfirmation = !result.Dns.Enabled
			result.DnsPolicyChanged = result.DnsPolicyChanged || (!result.Dns.Enabled && confirmation.Valid)
		}
	}
	result.Version = contentDigest(s.instanceID(), profileID, hash, result.UnifiedDelay)
	return result, nil
}

func (s *Server) activeProfileSettings() (profileSettingsDraft, error) {
	var state contract.State
	if err := s.getKV(s.libraryKey("state"), &state); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return profileSettingsDraft{}, err
	}
	result, err := s.profileSettings(state.Profile)
	// Restoring the library can remove a draft while its publication is still running.
	if errors.Is(err, sql.ErrNoRows) {
		result, err = s.profileSettings("")
	}
	result.Version = contentDigest(result.Version, state.Applied)
	return result, err
}

func (s *Server) ReadProfileSettings(w http.ResponseWriter, r *http.Request, id string, _ contract.ReadProfileSettingsParams) {
	s = s.forBackend(id)

	draft, err := s.activeProfileSettings()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取当前实例的配置草稿", "Failed to read profile draft settings.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, draft.ProfileSettings)
}

func (s *Server) SaveProfileSettings(w http.ResponseWriter, r *http.Request, id string, _ contract.SaveProfileSettingsParams) {
	var change contract.ProfileSettingsChange
	if !problem.DecodeJSON(w, r, &change, maxInput) {
		return
	}
	s = s.forBackend(id)

	draft, err := s.activeProfileSettings()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取当前实例的配置草稿", "Failed to read profile draft settings.", err)
		return
	}
	if change.Version != draft.Version {
		problem.WriteCoded(w, r, http.StatusConflict, "PROFILE_SETTINGS_CONFLICT", "活动订阅或草稿已更改，请重新打开设置后确认", "Active profile or draft changed; reopen settings before confirming.")
		return
	}
	if change.Dns == nil && change.UnifiedDelay == nil {
		problem.WriteCoded(w, r, http.StatusBadRequest, "EMPTY_SETTINGS_CHANGE", "请指定需要修改的设置", "Specify at least one setting to update.")
		return
	}
	if change.Dns != nil {
		if draft.ProfileId == "" {
			problem.WriteCoded(w, r, http.StatusConflict, "NO_ACTIVE_PROFILE", "请先在「订阅」中应用一份配置", "Activate a profile in Profiles first.")
			return
		}
		if change.Dns.Enabled && draft.DnsNeedsConfirmation && !ptr(change.ConfirmDnsPolicy) {
			problem.WriteCoded(w, r, http.StatusConflict, "DNS_POLICY_CONFIRM_REQUIRED", "当前订阅提供了 DNS 策略，请确认后再开启覆写", "The active profile defines DNS policies; confirm before enabling the override.")
			return
		}
		if err := applyDNSOverride(object{}, change.Dns.Enabled, change.Dns.Content); err != nil {
			problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
			return
		}
	}
	global, err := s.enhancements()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取实例覆写", "Failed to load global enhancements.", err)
		return
	}
	if mode := change.UnifiedDelay; mode != nil {
		switch *mode {
		case "inherit":
			global.UnifiedDelay = nil
		case "enabled", "disabled":
			value := *mode == "enabled"
			global.UnifiedDelay = &value
		default:
			problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "INVALID_UNIFIED_DELAY", "无效的统一延迟设置", "Invalid unified-delay setting.")
			return
		}
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err == nil {
		defer func() { _ = tx.Rollback() }()
		if change.Dns != nil {
			err = s.writeDNSDraft(tx, draft, *change.Dns)
		}
		if err == nil && change.UnifiedDelay != nil {
			encoded, _ := json.Marshal(global)
			_, err = tx.Exec(`INSERT OR REPLACE INTO kv VALUES(?,?)`, s.libraryKey("profile-enhancements"), encoded)
		}
		if err == nil {
			err = tx.Commit()
		}
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法保存配置草稿", "Failed to save profile draft settings.", err)
		return
	}
	saved, err := s.activeProfileSettings()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "草稿已保存，无法读取保存结果", "Draft saved, but reloading updated settings failed.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, saved.ProfileSettings)
}

func (s *Server) writeDNSDraft(tx *sql.Tx, draft profileSettingsDraft, dns contract.DNSOverride) error {
	var source, normalized []byte
	if err := tx.QueryRow(`SELECT input,config FROM profiles WHERE backend=? AND id=?`,
		s.instanceID(), draft.ProfileId).Scan(&source, &normalized); err != nil {
		return err
	}
	var input contract.ProfileInput
	if err := json.Unmarshal(source, &input); err != nil {
		return err
	}
	input.DnsOverride, input.DnsConfirmation = &dns, nil
	if dns.Enabled && draft.providerDNSPolicy != "" {
		input.DnsConfirmation = &draft.providerDNSPolicy
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		return err
	}
	_, err = tx.Exec(`UPDATE profiles SET input=?, summary=json_set(summary,'$.draftHash',?,'$.providerDNSPolicy',?)
		WHERE backend=? AND id=?`, encoded, profileDigest(encoded, normalized), draft.providerDNSPolicy, s.instanceID(), draft.ProfileId)
	return err
}
