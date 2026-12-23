package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"slices"
	"strings"

	"github.com/metacubex/mihomo/common/utils"
	"go.yaml.in/yaml/v3"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

type ruleFile struct {
	profile  contract.ProfileInput
	document yaml.Node
	list     *yaml.Node
	source   contract.RuleSource
}

func localRules(input contract.ProfileInput, enhancements contract.Enhancements) *ruleFile {
	sequence := ptr(input.Sequences)["rules"]
	if input.Url != "" || len(sequence.Prepend)+len(sequence.Append)+len(sequence.Delete) > 0 {
		return nil
	}
	for _, stage := range []contract.Enhancements{enhancements, {Merge: input.Override, Script: ptr(input.Script)}} {
		if !trivialScript(stage.Script) {
			return nil
		}
		if patch := strings.TrimSpace(stage.Merge); patch != "" {
			var overrides object
			if yaml.Unmarshal([]byte(patch), &overrides) != nil {
				return nil
			}
			if _, exists := overrides["rules"]; exists {
				return nil
			}
		}
	}
	file := &ruleFile{profile: input}
	decoder := yaml.NewDecoder(strings.NewReader(input.Content))
	if decoder.Decode(&file.document) != nil || len(file.document.Content) != 1 || !errors.Is(decoder.Decode(&yaml.Node{}), io.EOF) {
		return nil
	}
	root := file.document.Content[0]
	if root.Kind != yaml.MappingNode {
		return nil
	}
	for index := 0; index+1 < len(root.Content); index += 2 {
		key, entry := root.Content[index], root.Content[index+1]
		if key.Value != "rules" {
			continue
		}
		if file.list != nil || entry.Kind != yaml.SequenceNode || entry.Anchor != "" {
			return nil
		}
		file.list = entry
		for _, scalar := range entry.Content {
			if scalar.Kind != yaml.ScalarNode || scalar.ShortTag() != "!!str" || scalar.Anchor != "" {
				return nil
			}
			file.source.Rules = append(file.source.Rules, scalar.Value)
		}
	}
	if file.list == nil || len(file.source.Rules) == 0 {
		return nil
	}
	file.source.Revision = versionedText(input.Content).Revision
	return file
}

func (s *Server) activeRuleFile(backend string) (*ruleFile, error) {
	s = s.forBackend(backend)
	profile := s.state(backend).Profile
	if profile == "" {
		return nil, nil
	}
	input, err := s.profileInput(profile)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	stages, err := s.enhancements()
	if err != nil {
		return nil, err
	}
	file := localRules(input, stages)
	if file == nil {
		return nil, nil
	}
	file.source.Profile = profile
	return file, nil
}

func (s *Server) ReadRuleSource(w http.ResponseWriter, r *http.Request, backend string, params contract.ReadRuleSourceParams) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.checkSource(w, r, backend, params.XHoprismSource) {
		return
	}
	file, err := s.activeRuleFile(backend)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法核实活动订阅中的规则来源", "Failed to verify rule source in active profile.", err)
		return
	}
	if file == nil {
		problem.WriteJSON(w, http.StatusOK, contract.RuleSource{Rules: []string{}})
		return
	}
	for index, rule := range file.source.Rules {
		if _, _, _, ok := sourceRuleParts(rule); !ok {
			file.source.Rules[index] = ""
		}
	}
	problem.WriteJSON(w, http.StatusOK, file.source)
}

func sourceRuleParts(raw string) (string, string, string, bool) {
	parts := strings.Split(raw, ",")
	for index := range parts {
		parts[index] = strings.TrimSpace(parts[index])
	}
	parts[0] = strings.ToUpper(parts[0])
	if len(parts) == 2 && parts[0] == "MATCH" {
		return "Match", "", parts[1], true
	}
	if len(parts) != 3 || !slices.Contains([]string{"DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "IP-CIDR", "IP-CIDR6", "DST-PORT", "SRC-PORT", "PROCESS-NAME"}, parts[0]) {
		return "", "", "", false
	}
	return strings.ReplaceAll(parts[0], "-", ""), parts[1], parts[2], true
}

func canMatchSource(raw string, rule contract.Rule) bool {
	kind, payload, policy, ok := sourceRuleParts(raw)
	return ok && strings.EqualFold(kind, rule.Type) && payload == ptr(rule.Payload) && policy == rule.Proxy
}

func validateSourceRule(raw string) error {
	if raw == "" || len(raw) > 8192 || strings.ContainsAny(raw, "\r\n\x00") {
		return problem.NewLocalizedError("INVALID_RULE_LINE", "rule", "请输入一条有效的单行规则", "Enter a valid single-line rule.")
	}
	fields := strings.Split(raw, ",")
	for index := range fields {
		fields[index] = strings.TrimSpace(fields[index])
	}
	kind := strings.ToUpper(fields[0])
	if !contract.NativeRuleKind(kind).Valid() {
		return problem.NewLocalizedError("UNSUPPORTED_RULE_TYPE", "rule", fmt.Sprintf("不支持的规则类型 %q，请检查第一个逗号前的类型", fields[0]), fmt.Sprintf("Unsupported rule type %q; check the rule kind before the first comma.", fields[0]))
	}
	if kind == "MATCH" {
		if len(fields) != 2 || fields[1] == "" {
			return problem.NewLocalizedError("INVALID_MATCH_RULE", "rule", "MATCH 规则需要一个目标策略，例如 MATCH,DIRECT", "MATCH rules require a target policy, e.g. MATCH,DIRECT.")
		}
		return nil
	}
	if len(fields) < 3 {
		return problem.NewLocalizedError("INCOMPLETE_RULE", "rule", "规则需要填写匹配条件和目标策略", "Rule must specify both match criteria and target policy.")
	}
	payload, target := fields[1], fields[2]
	switch kind {
	case "AND", "OR", "NOT", "SUB-RULE", "DOMAIN-REGEX", "PROCESS-NAME-REGEX", "PROCESS-PATH-REGEX":
		payload, target = strings.Join(fields[1:len(fields)-1], ","), fields[len(fields)-1]
	case "IP-CIDR", "IP-CIDR6", "SRC-IP-CIDR":
		if _, err := netip.ParsePrefix(payload); err != nil {
			return problem.NewLocalizedError("INVALID_RULE_CIDR", "rule", "请输入有效的 CIDR 网段，例如 192.0.2.0/24", "Enter a valid CIDR prefix, e.g. 192.0.2.0/24.")
		}
	case "SRC-PORT", "DST-PORT", "IN-PORT":
		ranges, err := utils.NewUnsignedRanges[uint64](payload)
		if err != nil || len(ranges) == 0 || slices.ContainsFunc(ranges, func(entry utils.Range[uint64]) bool { return entry.End() > 65535 }) {
			return problem.NewLocalizedError("INVALID_RULE_PORT", "rule", "请输入有效的端口或端口范围", "Enter a valid port number or range.")
		}
	}
	if payload == "" || target == "" {
		return problem.NewLocalizedError("INCOMPLETE_RULE", "rule", "规则需要填写匹配条件和目标策略", "Rule must specify both match criteria and target policy.")
	}
	return nil
}

func (s *Server) ChangeSourceRule(w http.ResponseWriter, r *http.Request, backend string, params contract.ChangeSourceRuleParams) {
	s = s.forBackend(backend)
	var change contract.SourceRuleChange
	if !problem.DecodeJSON(w, r, &change, maxInput) {
		return
	}

	ep, ok := s.coreEndpoint(w, r, backend, &params.XHoprismSource)
	if !ok {
		return
	}
	var file *ruleFile
	err := s.withSource(r.Context(), ep, func() error {
		var loadErr error
		file, loadErr = s.activeRuleFile(backend)
		return loadErr
	})
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法核实活动订阅中的规则来源", "Failed to verify rule source in active profile.", err)
		return
	}
	conflict := func() {
		problem.WriteCoded(w, r, http.StatusConflict, "RULE_SOURCE_CHANGED", "活动配置或规则已变化，未更改任何规则。请刷新规则列表。", "Active profile or rules changed; no rules updated. Reload the rule list.")
	}
	index := change.Index
	if file == nil || file.source.Profile != change.Profile || file.source.Revision != change.Revision || index < 0 || index >= len(file.source.Rules) || change.Original != file.source.Rules[index] {
		conflict()
		return
	}
	raw, _, err := coreclient.Call(r.Context(), ep, http.MethodGet, "/rules", nil, nil)
	if err != nil {
		problem.WriteControllerError(w, r, http.StatusBadGateway, err)
		return
	}
	var live struct{ Rules []contract.Rule }
	if json.Unmarshal(raw, &live) != nil || len(live.Rules) != len(file.source.Rules) || (live.Rules[index].Index != nil && *live.Rules[index].Index != index) || !canMatchSource(change.Original, live.Rules[index]) {
		conflict()
		return
	}
	if change.Replacement == nil {
		if len(file.list.Content) == 1 {
			problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "MIN_RULE_REQUIRED", "至少保留一条规则，以免内核生成其他默认策略", "At least one rule must remain to prevent default core fallbacks.")
			return
		}
		file.list.Content = slices.Delete(file.list.Content, index, index+1)
	} else {
		replacement := strings.TrimSpace(*change.Replacement)
		if err := validateSourceRule(replacement); err != nil {
			problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
			return
		}
		if replacement == change.Original {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		file.list.Content[index].Value = replacement
	}
	content, err := yaml.Marshal(&file.document)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "RULE_SAVE_FAILED", "无法保存规则文档", "Failed to serialize updated rule document.")
		return
	}
	file.profile.Content = string(content)
	ctx, cancel := profileRequestContext(w, r)
	defer cancel()
	if err = s.editProfile(ctx, file.source.Profile, file.profile, false); err != nil {
		subscription.WriteFailure(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
