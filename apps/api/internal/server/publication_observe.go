package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"

	"go.yaml.in/yaml/v3"
	"golang.org/x/sync/errgroup"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/problem"
)

const (
	providerIndexField  = "_hoprism_provider_index"
	flatProviderField   = "_hoprism_flat_provider"
	nativeFormatField   = "_hoprism_native_format"
	nativeFormatVersion = "2"
	maxPreviewTextBytes = 256 << 10
)

var errRemoteUncertain = problem.NewLocalizedError("REMOTE_APPLY_UNCERTAIN", "", "远端应用未能确认。没有重试或自动回滚；请核对远端后重新确认基线", "Remote apply outcome is uncertain; verify the live controller configuration and update baseline.")

type confirmedPublication struct {
	Content    string            `json:"Content"`
	Proof      string            `json:"Proof"`
	Draft      string            `json:"Draft"`
	Selections map[string]string `json:"Selections,omitempty"`
}

func (a confirmedPublication) equal(b confirmedPublication) bool {
	return a.Content == b.Content && a.Proof == b.Proof && a.Draft == b.Draft && maps.Equal(a.Selections, b.Selections)
}

func (s *Server) sealConfigText(plain string) (string, error) {
	if plain == "" || s.cipher == nil {
		return plain, nil
	}
	return s.cipher.EncryptString(plain)
}

func (s *Server) openConfigText(stored string) (string, error) {
	if stored == "" || s.cipher == nil {
		return stored, nil
	}
	return s.cipher.DecryptString(stored)
}

type revisionState struct {
	contract.State
	DraftHash string `json:"draftHash,omitempty"`
}

type publicationView struct {
	State          contract.State
	Baseline       string
	BaselineProof  string
	Artifact       confirmedPublication
	Live           coreObservation
	Uncertain      string
	Drafts         map[string]string
	UnifiedDelay   *bool
	observationErr error
}

type proxySelection struct {
	Type   string
	Now    string
	Fixed  *string
	All    []string
	ID     string
	Dialer string `json:"dialer-proxy"`
}

func (selection proxySelection) configuredMember() (string, bool) {
	switch strings.ToLower(selection.Type) {
	case "selector":
		return selection.Now, selection.Now != ""
	case "urltest", "fallback":
		if selection.Fixed != nil {
			return *selection.Fixed, true
		}
	}
	return "", false
}

type observedRule struct {
	Type, Payload, Proxy string
	Extra                struct{ Disabled bool }
}

type coreObservation struct {
	General      object
	Tun          object
	Proxies      map[string]proxySelection
	Rules        []observedRule
	configProof  string
	runtimeProof string
}

var observedSettings = []string{
	"allow-lan", "bind-address", "port", "socks-port", "mixed-port", "tproxy-port", "redir-port",
	"ipv6", "tcp-concurrent", "unified-delay", "routing-mark", "find-process-mode", "geodata-mode",
	"geosite-matcher", "interface-name", "sniffing", "tun",
}

type runtimeSetting struct {
	name   string
	values []string
}

var runtimeSettings = []runtimeSetting{
	{"mode", []string{"rule", "global", "direct"}},
	{"log-level", []string{"info", "debug", "warning", "error", "silent"}},
}

func (setting runtimeSetting) current(general object) (string, bool) {
	value := strings.ToLower(text(general[setting.name]))
	return value, slices.Contains(setting.values, value)
}

func (live coreObservation) applyRuntimeSettings(cfg object) bool {
	changed := false
	for _, setting := range runtimeSettings {
		value, known := setting.current(live.General)
		previous, present := cfg[setting.name]
		if known && previous != value && (present || value != setting.values[0]) {
			cfg[setting.name] = value
			changed = true
		}
	}
	if len(live.Tun) > 0 {
		tun := obj(cfg["tun"])
		if tun == nil {
			tun = object{}
			cfg["tun"] = tun
		}
		for field, observed := range live.Tun {
			if contentDigest(tun[field]) != contentDigest(observed) {
				tun[field], changed = observed, true
			}
		}
	}
	return changed
}

func observeCore(ctx context.Context, ep coreclient.Endpoint) (coreObservation, error) {
	return observeCoreWithConfig(ctx, ep, nil)
}

func observeCoreWithConfig(ctx context.Context, ep coreclient.Endpoint, preloadedConfig []byte) (coreObservation, error) {
	var live coreObservation
	var general object
	var proxies struct {
		Proxies map[string]proxySelection
	}
	var rules struct{ Rules []observedRule }
	read := func(readCtx context.Context, path string, target any) error {
		raw, _, err := coreclient.Call(readCtx, ep, http.MethodGet, path, nil, nil)
		if err != nil {
			return err
		}
		if json.Unmarshal(raw, target) != nil {
			return problem.NewLocalizedError("CORE_STATE_UNVERIFIED", "", "无法验证目标实例的运行状态", "Unable to verify target backend runtime state.")
		}
		return nil
	}

	if len(preloadedConfig) > 0 {
		if json.Unmarshal(preloadedConfig, &general) != nil {
			return live, problem.NewLocalizedError("CORE_STATE_UNVERIFIED", "", "无法验证目标实例的运行状态", "Unable to verify target backend runtime state.")
		}
		group, groupCtx := errgroup.WithContext(ctx)
		group.Go(func() error {
			return read(groupCtx, "/proxies", &proxies)
		})
		group.Go(func() error {
			return read(groupCtx, "/rules", &rules)
		})
		err := group.Wait()
		live.Proxies = proxies.Proxies
		if err != nil {
			return live, err
		}
	} else {
		group, groupCtx := errgroup.WithContext(ctx)
		var proxiesErr, configsErr error
		group.Go(func() error {
			proxiesErr = read(groupCtx, "/proxies", &proxies)
			return nil
		})
		group.Go(func() error {
			configsErr = read(groupCtx, "/configs", &general)
			return nil
		})
		_ = group.Wait()
		live.Proxies = proxies.Proxies
		if proxiesErr != nil {
			return live, proxiesErr
		}
		if configsErr != nil {
			return live, configsErr
		}
		if err := read(ctx, "/rules", &rules); err != nil {
			return live, err
		}
	}
	if text(general["mode"]) == "" || len(proxies.Proxies) == 0 || rules.Rules == nil {
		return live, problem.NewLocalizedError("CORE_OBSERVATION_INCOMPLETE", "", "控制器没有提供可核实的配置、节点或规则", "Controller did not return verifiable config, proxies, or rules.")
	}
	live.General = object{}
	for _, setting := range runtimeSettings {
		if value, present := general[setting.name]; present {
			live.General[setting.name] = value
		}
	}
	for _, field := range observedSettings {
		if value, ok := general[field]; ok {
			if field == "tun" {
				if ep.Kind == "mihomo" {
					raw, _ := json.Marshal(value)
					if parameters, ok := decodeTunFields(raw); ok {
						live.Tun = tunFieldMap(parameters.TunFields)
						live.Tun["enable"] = *parameters.Enable
					}
				}
				value = obj(value)["enable"]
			}
			live.General[field] = value
		}
	}
	live.Rules = rules.Rules
	live.identify()
	return live, nil
}

func contentDigest(values ...any) string {
	encoded, err := json.Marshal(values)
	if err != nil {
		encoded = []byte(fmt.Sprintf("%#v", values))
	}
	digest := sha256.Sum256(encoded)
	return hex.EncodeToString(digest[:])
}

func isZeroNumber(value any) bool {
	switch v := value.(type) {
	case nil:
		return true
	case int:
		return v == 0
	case int64:
		return v == 0
	case uint64:
		return v == 0
	case float64:
		return v == 0
	case json.Number:
		return v == "0" || v == "0.0"
	default:
		return false
	}
}

func (live coreObservation) selections() map[string]string {
	selected := map[string]string{}
	for name, group := range live.Proxies {
		if member, ok := group.configuredMember(); ok {
			selected[name] = member
		}
	}
	return selected
}

// trimTrailingNL strips the single '\n' appended by json.Encoder.Encode so streamed
// hashes match json.Marshal byte-for-byte with O(1) memory overhead.
type trimTrailingNL struct {
	w       io.Writer
	pending bool
}

func (t *trimTrailingNL) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	origLen := len(p)
	if t.pending {
		if _, err := t.w.Write([]byte{'\n'}); err != nil {
			return 0, err
		}
		t.pending = false
	}
	if p[len(p)-1] == '\n' {
		t.pending = true
		p = p[:len(p)-1]
	}
	if len(p) > 0 {
		if _, err := t.w.Write(p); err != nil {
			return 0, err
		}
	}
	return origLen, nil
}

func writeCanonicalJSON(w io.Writer, v any) error {
	tw := &trimTrailingNL{w: w}
	enc := json.NewEncoder(tw)
	enc.SetEscapeHTML(true)
	return enc.Encode(v)
}

func (live *coreObservation) identify() {
	general := maps.Clone(live.General)
	normalized := false
	if len(live.Tun) > 0 && general["tun"] == true {
		general["tun"], normalized = false, true
	}
	for _, setting := range runtimeSettings {
		if _, known := setting.current(general); known && general[setting.name] != setting.values[0] {
			general[setting.name] = setting.values[0]
			normalized = true
		}
	}

	canonHash := sha256.New()
	rawHash := sha256.New()
	canonEncoded, _ := json.Marshal(general)
	_, _ = canonHash.Write([]byte{'['})
	_, _ = canonHash.Write(canonEncoded)
	_, _ = canonHash.Write([]byte{','})

	var multi io.Writer = canonHash
	if normalized {
		rawEncoded, _ := json.Marshal(live.General)
		_, _ = rawHash.Write([]byte{'['})
		_, _ = rawHash.Write(rawEncoded)
		_, _ = rawHash.Write([]byte{','})
		multi = io.MultiWriter(canonHash, rawHash)
	}

	// Stream sorted structure map and rules directly into SHA-256 to avoid multi-MB json.Marshal allocations.
	keys := make([]string, 0, len(live.Proxies))
	for name := range live.Proxies {
		keys = append(keys, name)
	}
	slices.Sort(keys)
	_, _ = multi.Write([]byte{'{'})
	for i, name := range keys {
		if i > 0 {
			_, _ = multi.Write([]byte{','})
		}
		_ = writeCanonicalJSON(multi, name)
		_, _ = multi.Write([]byte{':'})
		item := live.Proxies[name]
		_ = writeCanonicalJSON(multi, [3]string{item.Type, item.ID, item.Dialer})
	}
	_, _ = multi.Write([]byte{'}', ','})
	if live.Rules == nil {
		_, _ = multi.Write([]byte("null"))
	} else {
		_, _ = multi.Write([]byte{'['})
		for i := range live.Rules {
			if i > 0 {
				_, _ = multi.Write([]byte{','})
			}
			_ = writeCanonicalJSON(multi, live.Rules[i])
		}
		_, _ = multi.Write([]byte{']'})
	}
	_, _ = multi.Write([]byte{']'})

	canonical := hex.EncodeToString(canonHash.Sum(nil))
	live.configProof = "v2:" + canonical
	live.runtimeProof = canonical
	if normalized {
		live.runtimeProof = hex.EncodeToString(rawHash.Sum(nil))
	}
	if len(live.Tun) > 0 {
		live.runtimeProof = contentDigest(live.runtimeProof, live.Tun)
	}
}

func (live coreObservation) confirms(recorded string) bool {
	return recorded != "" && recorded == live.configProof
}

func compareBaseline(cfg object, live coreObservation) error {
	if err := compareConfig(cfg, live, false); err != nil {
		return err
	}
	for _, field := range []string{"port", "socks-port", "mixed-port", "tproxy-port", "redir-port"} {
		if value, exists := live.General[field]; exists && cfg[field] == nil && !isZeroNumber(value) {
			return problem.NewLocalizedError("BASELINE_MISSING_LISTENER", "", "基线缺少当前监听端口", "Baseline is missing active listener ports.")
		}
	}
	if live.General["allow-lan"] == true && cfg["allow-lan"] != true || live.General["tun"] == true && obj(cfg["tun"])["enable"] != true {
		return problem.NewLocalizedError("BASELINE_MISSING_LISTENER", "", "基线缺少当前监听配置", "Baseline is missing active listener settings.")
	}
	for name, proxy := range live.Proxies {
		if proxy.All != nil && name != "GLOBAL" && groupByName(cfg, name) == nil {
			return problem.NewLocalizedError("BASELINE_MISSING_GROUP", "", "基线缺少当前策略组", "Baseline is missing an active proxy group.")
		}
	}
	return nil
}

func formatObservedRuleType(raw string) string {
	switch ruleKind(raw) {
	case "match":
		return "MATCH"
	case "domainsuffix":
		return "DOMAIN-SUFFIX"
	case "domainkeyword":
		return "DOMAIN-KEYWORD"
	case "domainregex":
		return "DOMAIN-REGEX"
	case "ruleset":
		return "RULE-SET"
	case "ipcidr":
		if strings.HasSuffix(strings.TrimSpace(raw), "6") {
			return "IP-CIDR6"
		}
		return "IP-CIDR"
	default:
		return strings.ToUpper(strings.TrimSpace(raw))
	}
}

func synthesizeMinimalBaseline(live coreObservation) (string, object, bool) {
	for name, proxy := range live.Proxies {
		if name != "GLOBAL" && proxy.All != nil {
			return "", nil, false
		}
		if name == "GLOBAL" || builtinOutbound(strings.ToUpper(name)) || strings.EqualFold(name, "dns") {
			continue
		}
		return "", nil, false
	}
	if len(live.Rules) > 8 {
		return "", nil, false
	}
	cfg := object{}
	if mode, ok := runtimeSettings[0].current(live.General); ok {
		cfg["mode"] = mode
	} else {
		cfg["mode"] = "rule"
	}
	if level, ok := runtimeSettings[1].current(live.General); ok {
		cfg["log-level"] = level
	}
	if allowLan, ok := live.General["allow-lan"].(bool); ok {
		cfg["allow-lan"] = allowLan
	}
	for _, field := range []string{"port", "socks-port", "mixed-port", "tproxy-port", "redir-port", "routing-mark"} {
		if value, exists := live.General[field]; exists && value != nil && !isZeroNumber(value) {
			cfg[field] = value
		}
	}
	for _, field := range []string{"ipv6", "tcp-concurrent", "unified-delay", "geodata-mode", "sniffing"} {
		if value, ok := live.General[field].(bool); ok && value {
			cfg[field] = true
		}
	}
	for _, field := range []string{"bind-address", "find-process-mode", "geosite-matcher", "interface-name"} {
		if value, ok := live.General[field].(string); ok && strings.TrimSpace(value) != "" {
			cfg[field] = value
		}
	}
	if len(live.Tun) > 0 && live.Tun["enable"] == true {
		cfg["tun"] = maps.Clone(live.Tun)
	}
	if len(live.Rules) > 0 {
		rules := make([]any, 0, len(live.Rules))
		for _, rule := range live.Rules {
			ruleType := strings.TrimSpace(rule.Type)
			proxy := strings.TrimSpace(rule.Proxy)
			if ruleType == "" || proxy == "" {
				return "", nil, false
			}
			if ruleKind(ruleType) == "match" {
				rules = append(rules, "MATCH,"+proxy)
				continue
			}
			payload := strings.TrimSpace(rule.Payload)
			if payload == "" {
				return "", nil, false
			}
			rules = append(rules, formatObservedRuleType(ruleType)+","+payload+","+proxy)
		}
		cfg["rules"] = rules
	}
	raw, err := yaml.Marshal(cfg)
	if err != nil {
		return "", nil, false
	}
	parsed, err := readNative(string(raw))
	if err != nil || compareBaseline(parsed, live) != nil {
		return "", nil, false
	}
	return string(raw), parsed, true
}

func ruleKind(value string) string {
	value = strings.ToLower(strings.ReplaceAll(value, "-", ""))
	switch value {
	case "ipcidr6":
		return "ipcidr"
	case "subrule":
		return "subrules"
	}
	return value
}

func readbackRule(line string) (kind, payload, target string) {
	parts := strings.Split(line, ",")
	for index := range parts {
		parts[index] = strings.TrimSpace(parts[index])
	}
	kind = strings.ToUpper(parts[0])
	if len(parts) < 2 {
		return
	}
	switch kind {
	case "MATCH":
		target = parts[1]
	case "AND", "OR", "NOT", "SUB-RULE", "DOMAIN-REGEX", "PROCESS-NAME-REGEX", "PROCESS-PATH-REGEX":
		if len(parts) > 2 {
			payload = strings.Join(parts[1:len(parts)-1], ",")
			target = parts[len(parts)-1]
		}
	default:
		if len(parts) > 2 {
			payload, target = parts[1], parts[2]
		}
	}
	return
}

func compareCandidate(cfg object, live coreObservation) error {
	return compareConfig(cfg, live, true)
}

func compareConfig(cfg object, live coreObservation, requireRuntimeValues bool) error {
	for _, setting := range runtimeSettings {
		if _, present := cfg[setting.name]; !present {
			continue
		}
		expected, valid := setting.current(cfg)
		observed, readable := setting.current(live.General)
		if !valid || !readable || (requireRuntimeValues && expected != observed) {
			return problem.NewLocalizedError("READBACK_SETTING_MISMATCH", "", "内核回读的运行设置不符："+setting.name, "Core readback setting mismatch: "+setting.name)
		}
	}
	for _, field := range observedSettings {
		expected, wanted := cfg[field]
		if !wanted {
			continue
		}
		if field == "tun" {
			if requireRuntimeValues {
				if err := checkCandidateTun(obj(expected), live.Tun); err != nil {
					return err
				}
			}
			expected, wanted = obj(expected)["enable"]
			if !wanted {
				continue
			}
		}
		actual, exists := live.General[field]
		if !exists || contentDigest(expected) != contentDigest(actual) {
			return problem.NewLocalizedError("READBACK_SETTING_MISMATCH", "", "内核回读的运行设置不符："+field, "Core readback setting mismatch: "+field)
		}
	}
	rules := array(cfg["rules"])
	if len(rules) != len(live.Rules) {
		return problem.NewLocalizedError("READBACK_RULES_COUNT_MISMATCH", "", "内核回读的规则数不一致", "Core readback rule count mismatch.")
	}
	for index, line := range rules {
		kind, payload, target := readbackRule(text(line))
		observed := live.Rules[index]
		if target == "" || target != observed.Proxy || ruleKind(kind) != ruleKind(observed.Type) || observed.Extra.Disabled {
			return problem.NewLocalizedError("READBACK_RULES_MISMATCH", "", "内核回读的规则顺序、类型或目标不一致", "Core readback rule order, type, or target mismatch.")
		}
		switch kind {
		case "DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "RULE-SET", "MATCH":
			if !strings.EqualFold(payload, observed.Payload) {
				return problem.NewLocalizedError("READBACK_RULE_PAYLOAD_MISMATCH", "", "内核回读的规则内容不一致", "Core readback rule payload mismatch.")
			}
		}
	}
	for _, raw := range array(cfg["proxies"]) {
		node := obj(raw)
		observed, ok := live.Proxies[text(node["name"])]
		if !ok || observed.Dialer != text(node["dialer-proxy"]) {
			return problem.NewLocalizedError("READBACK_PROXY_MISMATCH", "", "内核回读的节点或链路不一致", "Core readback proxy or dialer-proxy chain mismatch.")
		}
	}
	for _, raw := range array(cfg["proxy-groups"]) {
		group := obj(raw)
		observed, ok := live.Proxies[text(group["name"])]
		expected := ruleKind(text(group["type"]))
		if expected == "select" {
			expected = "selector"
		}
		if !ok || expected != ruleKind(observed.Type) {
			return problem.NewLocalizedError("READBACK_GROUP_MISMATCH", "", "内核回读的策略组不一致", "Core readback proxy group mismatch.")
		}
		if text(group["filter"]) == "" && text(group["exclude-filter"]) == "" {
			observedMembers := make(map[string]struct{}, len(observed.All))
			for _, m := range observed.All {
				observedMembers[m] = struct{}{}
			}
			for _, member := range array(group["proxies"]) {
				if _, found := observedMembers[text(member)]; !found {
					return problem.NewLocalizedError("READBACK_GROUP_MEMBER_MISMATCH", "", "内核回读的策略组成员不一致", "Core readback proxy group member mismatch.")
				}
			}
		}
	}
	return nil
}

func (s *Server) state(id string) contract.State {
	result := contract.State{Hops: []contract.Hop{}}
	_ = s.getKV("state:"+id, &result)
	return result
}

func (s *Server) draftDigests() (map[string]string, error) {
	rows, err := s.reader().Query(`SELECT id,COALESCE(json_extract(summary,'$.draftHash'),'') FROM profiles WHERE backend=?`, s.instanceID())
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	result := map[string]string{}
	for rows.Next() {
		var id, digest string
		if err := rows.Scan(&id, &digest); err != nil {
			return nil, err
		}
		result[id] = digest
	}
	return result, rows.Err()
}

func (view publicationView) draft(state contract.State) string {
	parts := []string{state.Profile, view.Drafts[state.Profile], contentDigest(view.Baseline)}
	if view.UnifiedDelay != nil {
		parts = append(parts, contentDigest("unified-delay", *view.UnifiedDelay))
	}
	for _, hop := range state.Hops {
		parts = append(parts, hop.Profile, hop.Node, view.Drafts[hop.Profile])
	}
	return contentDigest(parts)
}

func unifiedDelayMode(override *bool) contract.StatePublishedUnifiedDelay {
	switch {
	case override == nil:
		return contract.StatePublishedUnifiedDelayInherit
	case *override:
		return contract.StatePublishedUnifiedDelayEnabled
	default:
		return contract.StatePublishedUnifiedDelayDisabled
	}
}

func (s *Server) publicationSnapshot(ctx context.Context, ep coreclient.Endpoint) (publicationView, error) {
	var view publicationView
	err := s.withSource(ctx, ep, func() error {
		var loadErr error
		view, loadErr = s.loadInspectView(ctx, ep.Id)
		return loadErr
	})
	return view, err
}

func (s *Server) inspect(ctx context.Context, ep coreclient.Endpoint) (publicationView, error) {
	view, err := s.publicationSnapshot(ctx, ep)
	if err != nil {
		return view, err
	}
	return s.observePublication(ctx, ep, view)
}

func (s *Server) observePublication(ctx context.Context, ep coreclient.Endpoint, view publicationView) (publicationView, error) {
	view.Live, view.observationErr = observeCore(ctx, ep)
	view.applyObservationStatus(ep)
	return view, s.withSource(ctx, ep, func() error { return nil })
}

// decodePublicationKV decodes a publication-related KV record into view,
// decrypting secret-backed fields with the configured master key.
func (s *Server) decodePublicationKV(prefix string, raw []byte, view *publicationView) error {
	switch prefix {
	case "state":
		return json.Unmarshal(raw, &view.State)
	case "baseline":
		if err := json.Unmarshal(raw, &view.Baseline); err != nil {
			return err
		}
		var err error
		view.Baseline, err = s.openConfigText(view.Baseline)
		return err
	case "baseline-proof":
		return json.Unmarshal(raw, &view.BaselineProof)
	case "publication":
		if err := json.Unmarshal(raw, &view.Artifact); err != nil {
			return err
		}
		var err error
		view.Artifact.Content, err = s.openConfigText(view.Artifact.Content)
		return err
	case "uncertain":
		return json.Unmarshal(raw, &view.Uncertain)
	case "profile-enhancements":
		var enh contract.Enhancements
		if err := json.Unmarshal(raw, &enh); err != nil {
			return err
		}
		view.UnifiedDelay = enh.UnifiedDelay
	}
	return nil
}

func (s *Server) loadInspectView(ctx context.Context, backendID string) (publicationView, error) {
	view := publicationView{State: contract.State{Hops: []contract.Hop{}}}
	stateKey := "state:" + backendID
	baselineKey := "baseline:" + backendID
	baselineProofKey := "baseline-proof:" + backendID
	publicationKey := "publication:" + backendID
	uncertainKey := "uncertain:" + backendID
	enhKey := s.libraryKey("profile-enhancements")

	rows, err := s.reader().QueryContext(
		ctx,
		`SELECT k, value FROM kv WHERE k IN (?,?,?,?,?,?)`,
		stateKey, baselineKey, baselineProofKey, publicationKey, uncertainKey, enhKey,
	)
	if err != nil {
		return view, err
	}
	defer func() { _ = rows.Close() }()

	for rows.Next() {
		var k string
		var raw []byte
		if scanErr := rows.Scan(&k, &raw); scanErr != nil {
			return view, scanErr
		}
		prefix, _, ok := strings.Cut(k, ":")
		if !ok {
			continue
		}
		if decErr := s.decodePublicationKV(prefix, raw, &view); decErr != nil {
			return view, decErr
		}
	}
	if err := rows.Err(); err != nil {
		return view, err
	}
	view.Drafts, err = s.draftDigests()
	return view, err
}

func (view publicationView) classifySyncStatus() (string, bool) {
	var status string
	switch {
	case view.Uncertain != "" || view.observationErr != nil:
		status = "unknown"
	case view.Artifact.Proof == "" && view.Baseline != "" && !view.Live.confirms(view.BaselineProof):
		status = "drifted"
	case view.Artifact.Proof == "" && view.State.Applied == "":
		status = "never-applied"
	case view.Artifact.Proof == "":
		status = "unknown"
	case view.Live.confirms(view.Artifact.Proof):
		status = "in-sync"
	default:
		status = "drifted"
	}
	reverted := status == "drifted" &&
		view.Artifact.Content != "" &&
		view.Artifact.Proof != "" &&
		view.matchesBaseline()
	return status, reverted
}

func (view *publicationView) applyObservationStatus(ep coreclient.Endpoint) {
	status, reverted := view.classifySyncStatus()
	view.State.SyncStatus = status
	hasBaseline := view.Baseline != ""
	dirty := view.State.Profile != "" && view.Artifact.Content != "" && view.Artifact.Draft != view.draft(view.State)
	view.State.HasBaseline = &hasBaseline
	view.State.RevertedToBaseline = &reverted
	view.State.PendingChanges = &dirty
	view.State.Version = view.version(ep)
}

func (view publicationView) version(ep coreclient.Endpoint) string {
	fields := []any{ep.Id, ep.SourceVersion, view.State.Applied, view.Artifact.Proof, view.Drafts, view.Baseline, view.BaselineProof, view.Uncertain, view.Live.runtimeProof, view.Live.selections()}
	if view.UnifiedDelay != nil {
		fields = append(fields, *view.UnifiedDelay)
	}
	return contentDigest(fields...)
}

func baselineMatchesLive(baseline string, live coreObservation) bool {
	if baseline == "" {
		return false
	}
	cfg, err := readNative(baseline)
	if err != nil {
		return false
	}
	return compareBaseline(cfg, live) == nil
}

func (view publicationView) revertedToBaseline() bool {
	status, reverted := view.classifySyncStatus()
	return status == "drifted" && reverted
}

func (view publicationView) matchesBaseline() bool {
	if view.observationErr != nil || view.Uncertain != "" {
		return false
	}
	return baselineMatchesLive(view.Baseline, view.Live)
}

func (view publicationView) confirmedContent() string {
	if view.observationErr != nil || view.Uncertain != "" {
		return ""
	}
	if view.Baseline != "" && view.Live.confirms(view.BaselineProof) {
		return view.Baseline
	}
	if view.Live.confirms(view.Artifact.Proof) {
		return view.Artifact.Content
	}
	if view.Artifact.Proof != "" && view.matchesBaseline() {
		return view.Baseline
	}
	return ""
}
