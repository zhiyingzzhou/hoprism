package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"

	"hoprism/internal/contract"
	"hoprism/internal/coreclient"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

const (
	maxProfileTimeoutSeconds = 300
	maxProfileProviders      = 32
	providerConcurrency      = 4
)

// Each download keeps its own timeout. Cap the overall HTTP request and write
// deadline so slow upstream transfers cannot pin goroutines indefinitely.
func profileRequestContext(w http.ResponseWriter, r *http.Request) (context.Context, context.CancelFunc) {
	const budget = 10 * time.Minute
	deadline := time.Now().Add(budget)
	_ = http.NewResponseController(w).SetWriteDeadline(deadline.Add(time.Minute))
	return context.WithDeadline(r.Context(), deadline)
}

type profileRecord struct {
	id, backend            string
	input, summary, config []byte
	enhancementsDigest     string
}

func (entry profileRecord) store(ctx context.Context, db interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}) error {
	_, err := db.ExecContext(ctx,
		`INSERT OR REPLACE INTO profiles(id,input,summary,config,backend) VALUES(?,?,?,?,?)`,
		entry.id, entry.input, entry.summary, entry.config, entry.backend,
	)
	return err
}

func enhancementsDigest(enhancements contract.Enhancements) string {
	digest := sha256.New()
	digest.Write([]byte(enhancements.Merge))
	digest.Write([]byte{0})
	digest.Write([]byte(enhancements.Script))
	return hex.EncodeToString(digest.Sum(nil))
}

func (s *Server) verifyEnhancementsUnchanged(expected string) error {
	if expected == "" {
		return nil
	}
	current, err := s.enhancements()
	if err != nil {
		return err
	}
	if enhancementsDigest(current) != expected {
		return errProfileConflict
	}
	return nil
}

func profileDigest(input, config []byte) string {
	digest := sha256.New()
	digest.Write(input)
	digest.Write([]byte{0})
	digest.Write(config)
	return hex.EncodeToString(digest.Sum(nil))
}

func (s *Server) saveProfile(ctx context.Context, id string, input contract.ProfileInput, fetch bool, via string) (contract.Profile, error) {
	entry, summary, err := s.prepareProfile(ctx, id, input, fetch, via, s)
	if err == nil {
		err = entry.store(ctx, s.db)
	}
	return summary, err
}

func (s *Server) subscriptionProxy(ctx context.Context, address string, options contract.ProfileOptions, via string) (*url.URL, error) {
	if via == "direct" {
		return nil, nil
	}
	if via == "core" || ptr(options.SelfProxy) {
		var target coreclient.Endpoint
		var err error
		if cached, ok := requestEndpoint(ctx); ok && cached.Id == s.instanceID() {
			target = cached
		} else {
			s.withLifecycleRLock(func() {
				if s.bindings != nil {
					s.bindings.RLock()
					defer s.bindings.RUnlock()
				}
				target, err = s.endpoint(s.instanceID())
			})
		}
		if err != nil {
			return nil, problem.NewLocalizedError("CORE_NOT_CONNECTED", "", "未连接内核", "Controller is not connected.")
		}
		return coreclient.CoreProxy(ctx, target)
	}
	if !ptr(options.WithProxy) {
		return nil, nil
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	return http.ProxyFromEnvironment(request)
}

func (s *Server) prepareProfile(ctx context.Context, id string, input contract.ProfileInput, fetch bool, via string, controller *Server) (profileRecord, contract.Profile, error) {
	entry := profileRecord{id: id, backend: controller.instanceID()}
	var summary contract.Profile
	var trusted []string
	var allowed []string
	var global contract.Enhancements
	var previousRaw []byte
	readLocal := func() error {
		var err error
		trusted, allowed, err = controller.sourcePolicy()
		if err != nil {
			return err
		}
		global, err = s.enhancements()
		if err != nil {
			return err
		}
		if input.Url != "" && !fetch {
			_ = s.reader().QueryRow(`SELECT summary FROM profiles WHERE backend=? AND id=? AND json_extract(input,'$.url')=?`, s.instanceID(), id, input.Url).Scan(&previousRaw)
		}
		return nil
	}
	if err := controller.withRequestCommit(ctx, readLocal); err != nil {
		return entry, summary, err
	}
	entry.enhancementsDigest = enhancementsDigest(global)
	if len(input.Name) > 160 || len(ptr(input.Desc)) > 2048 || input.Interval < 0 || input.Interval > 525600 {
		return entry, summary, problem.NewLocalizedError("INVALID_PROFILE_META", "", "名称或更新间隔无效", "Invalid profile name or refresh interval.")
	}
	input.Revision = nil
	input.PreserveContent = nil
	if input.Url != "" && !netutil.ValidHTTPURL(input.Url) {
		return entry, summary, subscription.SourceIssueLocalized(contract.SourceURL, "", "订阅链接无效，请填写完整的 HTTP 或 HTTPS 地址，不带用户名或片段。", "Invalid subscription URL; enter a complete HTTP or HTTPS address without credentials or fragments.")
	}
	options := ptr(input.Option)
	if ptr(options.TimeoutSeconds) < 0 || ptr(options.TimeoutSeconds) > maxProfileTimeoutSeconds || len(ptr(options.UserAgent)) > 512 || strings.ContainsAny(ptr(options.UserAgent), "\r\n") || (ptr(options.WithProxy) && ptr(options.SelfProxy)) {
		return entry, summary, problem.NewLocalizedError("INVALID_FETCH_OPTIONS", "", "订阅下载选项无效（超时范围 1–300 秒；代理选项互斥）", "Invalid subscription fetch options (timeout 1–300s; proxy options are mutually exclusive).")
	}
	var upstream *url.URL
	var fetchErr error
	if input.Url != "" && via != "offline" {
		upstream, fetchErr = controller.subscriptionProxy(ctx, input.Url, options, via)
		if fetchErr != nil {
			return entry, summary, subscription.SourceIssueLocalized(contract.SourceProxy, subscription.SourceHost(input.Url), "无法取得代理地址。使用内核代理时，请检查当前实例的 HTTP 或混合端口。使用系统代理时，请检查管理服务的代理设置。", "Unable to resolve proxy address. Verify the core's HTTP/mixed port or panel proxy configuration.")
		}
	}
	settings := subscription.FetchOptions{
		Options:     options,
		Proxy:       upstream,
		FakeIPHosts: allowed,
		Network:     controller.sourceNetwork,
		Offline:     via == "offline",
	}
	metadata := http.Header{}
	if fetch && input.Url != "" {
		outer := settings
		outer.Metadata = metadata
		raw, err := subscription.ReadSubscription(ctx, input.Url, trusted, outer)
		if err != nil {
			return entry, summary, err
		}
		input.Content = raw
	}
	if strings.TrimSpace(input.Name) == "" {
		input.Name = "local file"
		if input.Url != "" {
			address, _ := url.Parse(input.Url)
			input.Name = address.Hostname()
			if _, params, _ := mime.ParseMediaType(metadata.Get("Content-Disposition")); params["filename"] != "" {
				input.Name = path.Base(params["filename"])
			}
		}
		if len(input.Name) > 160 {
			return entry, summary, problem.NewLocalizedError("PROFILE_NAME_TOO_LONG", "name", "订阅名称过长", "Profile name is too long.")
		}
	}
	if input.Url == "" && strings.TrimSpace(input.Content) == "" {
		input.Content = "proxies: []\nproxy-groups: []\nrules: [\"MATCH,DIRECT\"]\n"
	}
	if input.Option != nil && options.AllowAutoUpdate != nil && input.Interval == 0 {
		input.Interval = 1440
		if hours, err := strconv.Atoi(metadata.Get("Profile-Update-Interval")); err == nil && hours > 0 && hours <= 8760 {
			input.Interval = hours * 60
		}
	}
	source, err := parseProfileSource(input)
	if err != nil {
		return entry, summary, err
	}
	dnsPolicy := providerDNSPolicy(obj(source["dns"]))
	var trace []contract.ScriptEntry
	cfg, err := normalizeProfilePooled(ctx, controller.jsPool, controller.scriptSlots, input, source, trusted, settings, global, &trace)
	if err != nil {
		return entry, summary, err
	}
	if err := reconcileProfileDNS(&input, dnsPolicy); err != nil {
		return entry, summary, err
	}
	updated := time.Now().UTC()
	summary = contract.Profile{
		Id:       id,
		Name:     input.Name,
		Remote:   input.Url != "",
		Interval: input.Interval,
		Nodes:    []string{},
		Groups:   []string{},
		Updated:  updated.Format(time.RFC3339Nano),
		Status:   "ready",
	}
	summary.Desc = input.Desc
	summary.AutoUpdate = options.AllowAutoUpdate
	summary.NextUpdate = profileNextAfter(summary, updated)
	if input.Url != "" {
		address, _ := url.Parse(input.Url)
		host := address.Host
		summary.Host = &host
	}
	usage := map[string]int64{}
	for _, field := range strings.Split(metadata.Get("Subscription-Userinfo"), ";") {
		name, value, ok := strings.Cut(strings.TrimSpace(field), "=")
		if ok && (name == "upload" || name == "download" || name == "total" || name == "expire") {
			if number, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64); err == nil && number >= 0 {
				usage[name] = number
			}
		}
	}
	if len(previousRaw) > 0 {
		var previousInfo contract.Profile
		if json.Unmarshal(previousRaw, &previousInfo) == nil {
			summary.Usage, summary.Home = previousInfo.Usage, previousInfo.Home
		}
	}
	if len(usage) > 0 {
		summary.Usage = &usage
	}
	if home := strings.TrimSpace(metadata.Get("Profile-Web-Page-Url")); len(home) <= 2048 && !strings.Contains(home, `\`) {
		if parsed, err := url.Parse(home); err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Hostname() != "" && parsed.User == nil {
			summary.Home = &home
		}
	}
	for name := range indexNodes(cfg) {
		summary.Nodes = append(summary.Nodes, name)
	}
	sort.Strings(summary.Nodes)
	for _, item := range array(cfg["proxy-groups"]) {
		group := obj(item)
		if text(group["type"]) == "select" || text(group["type"]) == "url-test" {
			summary.Groups = append(summary.Groups, text(group["name"]))
		}
	}
	if entry.input, err = json.Marshal(input); err != nil {
		return entry, summary, err
	}
	if entry.config, err = json.Marshal(cfg); err != nil {
		return entry, summary, problem.NewLocalizedError("PROFILE_UNSUPPORTED_DATA", "", "配置包含不支持的数据", "Configuration contains unsupported data.")
	}
	if entry.summary, err = json.Marshal(storedProfile{
		Profile: summary, Console: trace, DraftHash: profileDigest(entry.input, entry.config), ProviderDNSPolicy: dnsPolicy,
	}); err != nil {
		return entry, summary, err
	}
	return entry, summary, nil
}

func profileNextAfter(profile contract.Profile, at time.Time) *time.Time {
	if at.IsZero() || !profile.Remote || profile.Interval <= 0 || (profile.AutoUpdate != nil && !*profile.AutoUpdate) {
		return nil
	}
	next := at.Add(time.Duration(profile.Interval) * time.Minute)
	return &next
}

func profileSummary(raw []byte) (contract.Profile, error) {
	var profile contract.Profile
	err := json.Unmarshal(raw, &profile)
	if err == nil && profile.NextUpdate == nil {
		updated, _ := time.Parse(time.RFC3339Nano, profile.Updated)
		profile.NextUpdate = profileNextAfter(profile, updated)
	}
	return profile, err
}

func profileDue(profile contract.Profile, at time.Time) bool {
	return profile.NextUpdate != nil && !at.Before(*profile.NextUpdate)
}

func profileFailurePatch(profile contract.Profile, status string) string {
	patch, _ := json.Marshal(map[string]any{"status": status, "nextUpdate": profileNextAfter(profile, time.Now().UTC())})
	return string(patch)
}

func (s *Server) profiles() ([]contract.Profile, error) {
	if ws, err := s.currentWorkspace(); err == nil {
		entry := ws.profilesByBackend[s.instanceID()]
		if entry == nil {
			return []contract.Profile{}, nil
		}
		out := make([]contract.Profile, len(entry.items))
		copy(out, entry.items)
		return out, nil
	}
	out := []contract.Profile{}
	rows, err := s.reader().Query(`SELECT summary, CASE WHEN json_extract(summary,'$.remote') AND json_extract(summary,'$.host') IS NULL THEN coalesce(json_extract(input,'$.url'),'') ELSE '' END FROM profiles LEFT JOIN (SELECT value AS profile_id, MIN(CAST(key AS INTEGER)) AS rank FROM json_each((SELECT value FROM kv WHERE k=?)) WHERE type='text' GROUP BY value) ON profile_id=profiles.id WHERE backend=? ORDER BY rank IS NULL, rank, json_extract(summary,'$.updated') DESC, profiles.id`, s.libraryKey("profile-order"), s.instanceID())
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var raw []byte
		var source string
		if err = rows.Scan(&raw, &source); err != nil {
			return nil, err
		}
		item, err := profileSummary(raw)
		if err != nil {
			return nil, err
		}
		if source != "" {
			if address, parseErr := url.Parse(source); parseErr == nil && address.Host != "" {
				host := address.Host
				item.Host = &host
			}
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Server) ListProfiles(w http.ResponseWriter, r *http.Request, backend string, _ contract.ListProfilesParams) {
	scoped := s.forBackend(backend)
	if ws, err := scoped.currentWorkspace(); err == nil {
		entry := ws.profilesByBackend[scoped.instanceID()]
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		if entry == nil || len(entry.jsonBytes) == 0 {
			_, _ = w.Write([]byte("[]"))
			return
		}
		_, _ = w.Write(entry.jsonBytes)
		return
	}
	out, err := scoped.profiles()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取订阅失败", "Failed to list profiles.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, out)
}

func (s *Server) ImportProfile(w http.ResponseWriter, r *http.Request, backend string, params contract.ImportProfileParams) {
	scoped := s.forBackend(backend)
	var input contract.ProfileInput
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	via := string(ptr(params.Via))
	if params.Via != nil && !params.Via.Valid() {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_PARAM", "不支持的订阅下载方式", "Unsupported profile download mode.")
		return
	}
	ctx, cancel := profileRequestContext(w, r)
	defer cancel()
	id := key()
	entry, summary, err := scoped.prepareProfile(ctx, id, input, input.Content == "", via, scoped)
	if err != nil {
		subscription.WriteFailure(w, r, err)
		return
	}
	expectedGen := requestGeneration(r.Context())
	expectedSource := headerPtr(r, "X-Hoprism-Source")
	if err := scoped.withDBCommitLock(expectedGen, backend, expectedSource, true, func() error {
		if err := scoped.verifyEnhancementsUnchanged(entry.enhancementsDigest); err != nil {
			return err
		}
		if storeErr := entry.store(ctx, scoped.db); storeErr != nil {
			return storeErr
		}
		scoped.recordAudit(r, "profile.import", backend, summary.Id, "ok", "{}")
		return nil
	}); err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		subscription.WriteFailure(w, r, err)
		return
	}
	problem.WriteJSON(w, http.StatusCreated, summary)
}

func headerPtr(r *http.Request, name string) *string {
	val := r.Header.Get(name)
	if val == "" {
		return nil
	}
	return &val
}

var errProfileConflict = problem.NewLocalizedError("PROFILE_CONFLICT", "", "订阅已在其他位置更新，未覆盖最新修改；请刷新后核对草稿并重试", "Profile changed elsewhere; reload and review before saving.")

func (s *Server) profileRow(id string) (contract.ProfileInput, []byte, []byte, error) {
	var rawInput, rawConfig []byte
	var input contract.ProfileInput
	if err := s.reader().QueryRow(`SELECT input, config FROM profiles WHERE backend=? AND id=?`, s.instanceID(), id).Scan(&rawInput, &rawConfig); err != nil {
		return input, nil, nil, err
	}
	if err := json.Unmarshal(rawInput, &input); err != nil {
		return input, nil, nil, err
	}
	return input, rawInput, rawConfig, nil
}

func (s *Server) profileInput(id string) (contract.ProfileInput, error) {
	input, _, _, err := s.profileRow(id)
	return input, err
}

func profileMetadataDigest(input contract.ProfileInput) string {
	type metadataView struct {
		Name     string                   `json:"name"`
		Desc     *string                  `json:"desc,omitempty"`
		Url      string                   `json:"url"`
		Interval int                      `json:"interval"`
		Option   *contract.ProfileOptions `json:"option,omitempty"`
	}
	raw, _ := json.Marshal(metadataView{
		Name:     input.Name,
		Desc:     input.Desc,
		Url:      input.Url,
		Interval: input.Interval,
		Option:   input.Option,
	})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:16])
}

func profileRevisionToken(input contract.ProfileInput, rawInput, rawConfig []byte) string {
	return profileMetadataDigest(input) + "." + profileDigest(rawInput, rawConfig)
}

func applyProfileEditRevision(input *contract.ProfileInput, stored contract.ProfileInput, rawInput, rawConfig []byte) (bool, error) {
	preserveContent := ptr(input.PreserveContent)
	if input.Revision != nil && *input.Revision != "" {
		if preserveContent {
			expMeta, _, ok := strings.Cut(*input.Revision, ".")
			if !ok || expMeta != profileMetadataDigest(stored) {
				return false, errProfileConflict
			}
		} else if *input.Revision != profileRevisionToken(stored, rawInput, rawConfig) {
			return false, errProfileConflict
		}
	}
	fetch := input.Content == "" && !preserveContent
	if preserveContent {
		input.Content = stored.Content
		input.Override = stored.Override
		input.Script = stored.Script
		input.Sequences = stored.Sequences
		fetch = false
	}
	input.Revision = nil
	input.PreserveContent = nil
	input.DnsOverride, input.DnsConfirmation = stored.DnsOverride, stored.DnsConfirmation
	return fetch, nil
}

func (s *Server) ReadProfile(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.ReadProfileParams) {
	input, rawInput, rawConfig, err := s.forBackend(backend).profileRow(id)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "PROFILE_NOT_FOUND", "没有此订阅", "Profile not found.")
		return
	}
	revision := profileRevisionToken(input, rawInput, rawConfig)
	input.Revision = &revision
	input.PreserveContent = nil
	w.Header().Set("Cache-Control", "no-store")
	problem.WriteJSON(w, http.StatusOK, input)
}

func (s *Server) EditProfile(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.EditProfileParams) {
	scoped := s.forBackend(backend)
	var input contract.ProfileInput
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	expectedGen := requestGeneration(r.Context())
	expectedSource := headerPtr(r, "X-Hoprism-Source")

	var stored contract.ProfileInput
	var rawInput, rawConfig []byte
	if err := scoped.withDBCommitLock(expectedGen, backend, expectedSource, true, func() error {
		var loadErr error
		stored, rawInput, rawConfig, loadErr = scoped.profileRow(id)
		return loadErr
	}); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			problem.WriteCoded(w, r, http.StatusNotFound, "PROFILE_NOT_FOUND", "没有此订阅", "Profile not found.")
			return
		}
		if errors.Is(err, errGenerationChanged) || errors.Is(err, problem.ErrSourceChanged) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		subscription.WriteFailure(w, r, err)
		return
	}

	preserveOnly := ptr(input.PreserveContent)
	fetch, revErr := applyProfileEditRevision(&input, stored, rawInput, rawConfig)
	if revErr != nil {
		problem.WriteErr(w, r, http.StatusConflict, revErr)
		return
	}

	baselineToken := profileRevisionToken(stored, rawInput, rawConfig)
	if preserveOnly && !fetch && len(rawConfig) > 0 {
		if fastErr := scoped.tryFastMetadataEdit(r, backend, id, input, rawConfig, baselineToken, expectedGen, expectedSource); fastErr == nil {
			problem.WriteJSON(w, http.StatusNoContent, nil)
			return
		} else if !errors.Is(fastErr, errFastEditSkipped) {
			if errors.Is(fastErr, sql.ErrNoRows) {
				problem.WriteCoded(w, r, http.StatusNotFound, "PROFILE_NOT_FOUND", "没有此订阅", "Profile not found.")
				return
			}
			if errors.Is(fastErr, errProfileConflict) || errors.Is(fastErr, errGenerationChanged) || errors.Is(fastErr, problem.ErrSourceChanged) {
				problem.WriteErr(w, r, http.StatusConflict, fastErr)
				return
			}
			subscription.WriteFailure(w, r, fastErr)
			return
		}
	}

	ctx, cancel := profileRequestContext(w, r)
	defer cancel()
	entry, _, err := scoped.prepareProfile(ctx, id, input, fetch, "configured", scoped)
	if err != nil {
		subscription.WriteFailure(w, r, err)
		return
	}

	if err := scoped.withDBCommitLock(expectedGen, backend, expectedSource, true, func() error {
		if err := scoped.storeProfileRevision(ctx, entry, baselineToken); err != nil {
			return err
		}
		scoped.recordAudit(r, "profile.edit", backend, id, "ok", "{}")
		return nil
	}); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			problem.WriteCoded(w, r, http.StatusNotFound, "PROFILE_NOT_FOUND", "没有此订阅", "Profile not found.")
			return
		}
		if errors.Is(err, errProfileConflict) || errors.Is(err, errGenerationChanged) || errors.Is(err, problem.ErrSourceChanged) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		subscription.WriteFailure(w, r, err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) editProfile(ctx context.Context, id string, input contract.ProfileInput, fetch bool) error {
	var stored contract.ProfileInput
	var rawInput, rawConfig []byte
	err := s.withRequestCommit(ctx, func() error {
		var rowErr error
		stored, rawInput, rawConfig, rowErr = s.profileRow(id)
		return rowErr
	})
	if err != nil {
		return err
	}
	derivedFetch, revErr := applyProfileEditRevision(&input, stored, rawInput, rawConfig)
	if revErr != nil {
		return revErr
	}
	entry, _, err := s.prepareProfile(ctx, id, input, fetch && derivedFetch, "configured", s)
	if err != nil {
		return err
	}
	baseline := profileRevisionToken(stored, rawInput, rawConfig)
	return s.withRequestCommit(ctx, func() error { return s.storeProfileRevision(ctx, entry, baseline) })
}

var errFastEditSkipped = errors.New("fast metadata edit skipped")

func (s *Server) tryFastMetadataEdit(
	r *http.Request,
	backend, id string,
	input contract.ProfileInput,
	rawConfig []byte,
	baselineToken string,
	expectedGen string,
	expectedSource *string,
) error {
	if len(input.Name) > 160 || len(ptr(input.Desc)) > 2048 || input.Interval < 0 || input.Interval > 525600 {
		return problem.NewLocalizedError("INVALID_PROFILE_META", "", "名称或更新间隔无效", "Invalid profile name or refresh interval.")
	}
	if input.Url != "" && !netutil.ValidHTTPURL(input.Url) {
		return subscription.SourceIssueLocalized(contract.SourceURL, "", "订阅链接无效，请填写完整的 HTTP 或 HTTPS 地址，不带用户名或片段。", "Invalid subscription URL; enter a complete HTTP or HTTPS address without credentials or fragments.")
	}
	options := ptr(input.Option)
	if ptr(options.TimeoutSeconds) < 0 || ptr(options.TimeoutSeconds) > maxProfileTimeoutSeconds || len(ptr(options.UserAgent)) > 512 || strings.ContainsAny(ptr(options.UserAgent), "\r\n") || (ptr(options.WithProxy) && ptr(options.SelfProxy)) {
		return problem.NewLocalizedError("INVALID_FETCH_OPTIONS", "", "订阅下载选项无效（超时范围 1–300 秒；代理选项互斥）", "Invalid subscription fetch options (timeout 1–300s; proxy options are mutually exclusive).")
	}
	if strings.TrimSpace(input.Name) == "" {
		return errFastEditSkipped
	}
	if input.Option != nil && options.AllowAutoUpdate != nil && input.Interval == 0 {
		input.Interval = 1440
	}
	newInput, err := json.Marshal(input)
	if err != nil {
		return err
	}
	return s.withDBCommitLock(expectedGen, backend, expectedSource, true, func() error {
		var prevSummaryRaw, prevInputRaw, prevConfigRaw []byte
		if qErr := s.reader().QueryRowContext(r.Context(), `SELECT summary, input, config FROM profiles WHERE backend=? AND id=?`, s.instanceID(), id).Scan(&prevSummaryRaw, &prevInputRaw, &prevConfigRaw); qErr != nil {
			return qErr
		}
		var prevInput contract.ProfileInput
		if json.Unmarshal(prevInputRaw, &prevInput) != nil {
			return errFastEditSkipped
		}
		if profileRevisionToken(prevInput, prevInputRaw, prevConfigRaw) != baselineToken {
			return errProfileConflict
		}
		var meta storedProfile
		if json.Unmarshal(prevSummaryRaw, &meta) != nil {
			return errFastEditSkipped
		}
		updated := time.Now().UTC()
		meta.Name = input.Name
		meta.Desc = input.Desc
		meta.Remote = input.Url != ""
		meta.Interval = input.Interval
		meta.AutoUpdate = options.AllowAutoUpdate
		meta.Updated = updated.Format(time.RFC3339Nano)
		meta.Status = "ready"
		meta.NextUpdate = profileNextAfter(meta.Profile, updated)
		if input.Url != "" {
			if address, parseErr := url.Parse(input.Url); parseErr == nil {
				host := address.Host
				meta.Host = &host
			}
			if prevInput.Url != input.Url {
				meta.Usage = nil
				meta.Home = nil
			}
		} else {
			meta.Host = nil
			meta.Usage = nil
			meta.Home = nil
		}
		meta.DraftHash = profileDigest(newInput, prevConfigRaw)
		newSummary, mErr := json.Marshal(meta)
		if mErr != nil {
			return mErr
		}
		if _, uErr := s.db.ExecContext(r.Context(), `UPDATE profiles SET input=?, summary=? WHERE backend=? AND id=?`, newInput, newSummary, s.instanceID(), id); uErr != nil {
			return uErr
		}
		s.recordAudit(r, "profile.edit", backend, id, "ok", "{}")
		_ = rawConfig
		return nil
	})
}

func (s *Server) storeProfileRevision(ctx context.Context, entry profileRecord, baseline string) error {
	stored, rawInput, rawConfig, err := s.profileRow(entry.id)
	if err != nil {
		return err
	}
	if profileRevisionToken(stored, rawInput, rawConfig) != baseline {
		return errProfileConflict
	}
	if err := s.verifyEnhancementsUnchanged(entry.enhancementsDigest); err != nil {
		return err
	}
	return entry.store(ctx, s.db)
}

func (s *Server) DeleteProfile(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.DeleteProfileParams) {
	s.forBackend(backend).removeProfileSet(w, r, []string{id})
}

func (s *Server) DeleteProfiles(w http.ResponseWriter, r *http.Request, backend string, _ contract.DeleteProfilesParams) {
	var ids []string
	if problem.DecodeJSON(w, r, &ids, maxInput) {
		s.forBackend(backend).removeProfileSet(w, r, ids)
	}
}

func (s *Server) OrderProfiles(w http.ResponseWriter, r *http.Request, backend string, _ contract.OrderProfilesParams) {
	var order []string
	if !problem.DecodeJSON(w, r, &order, maxInput) {
		return
	}
	if order == nil {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_PROFILE_ORDER", "订阅顺序必须是数组", "Profile order must be an array.")
		return
	}
	s = s.forBackend(backend)

	encoded, _ := json.Marshal(order)
	result, err := s.db.Exec(
		`INSERT OR REPLACE INTO kv SELECT ?,? WHERE (SELECT count(*) FROM profiles WHERE backend=?)=json_array_length(?2) AND NOT EXISTS (SELECT value FROM json_each(?2) EXCEPT SELECT id FROM profiles WHERE backend=?3) AND (SELECT count(DISTINCT value) FROM json_each(?2))=json_array_length(?2)`,
		s.libraryKey("profile-order"), string(encoded), backend,
	)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "保存订阅顺序失败", "Failed to save profile order.", err)
		return
	}
	if count, _ := result.RowsAffected(); count != 1 {
		problem.WriteCoded(w, r, http.StatusConflict, "PROFILE_LIST_CHANGED", "订阅列表已变化，请刷新后调整顺序", "Profile list changed; refresh before reordering.")
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) removeProfileSet(w http.ResponseWriter, r *http.Request, ids []string) {

	selected := make(map[string]bool, len(ids))
	for _, id := range ids {
		if id == "" || selected[id] {
			problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_PROFILE_SELECTION", "请选择不同的订阅", "Select distinct profiles.")
			return
		}
		selected[id] = true
	}
	if len(selected) == 0 {
		problem.WriteCoded(w, r, http.StatusBadRequest, "EMPTY_PROFILE_SELECTION", "请选择订阅", "Select at least one profile.")
		return
	}
	profiles, err := s.profiles()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取订阅列表", "Failed to load profile list.", err)
		return
	}
	found := 0
	for _, profile := range profiles {
		if selected[profile.Id] {
			found++
		}
	}
	if found != len(selected) {
		problem.WriteCoded(w, r, http.StatusNotFound, "PROFILE_LIST_CHANGED", "订阅列表已改变，请刷新后重试", "Profile list changed; refresh and retry.")
		return
	}
	selection, _ := json.Marshal(ids)
	commit := func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM profiles WHERE backend=? AND id IN (SELECT value FROM json_each(?))`, s.instanceID(), string(selection)); err != nil {
			return err
		}
		_, err := tx.Exec(`UPDATE kv SET value=(SELECT json_group_array(value) FROM json_each(kv.value) WHERE value NOT IN (SELECT value FROM json_each(?))) WHERE k=?`, string(selection), s.libraryKey("profile-order"))
		return err
	}
	state := s.state(s.instanceID())
	affected := selected[state.Profile]
	for _, hop := range state.Hops {
		affected = affected || selected[hop.Profile]
	}
	if affected {
		problem.WriteCoded(w, r, http.StatusConflict, "PROFILE_IN_USE", "正在使用的订阅不能删除。请先显式切换配置或断开引用它的代理链。", "Active or chained profiles cannot be deleted; switch active profile or remove hops first.")
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err == nil {
		defer func() { _ = tx.Rollback() }()
		if err = commit(tx); err == nil {
			err = tx.Commit()
		}
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusUnprocessableEntity, "删除未提交", "Delete transaction did not commit.", err)
		return
	}
	s.recordAudit(r, "profile.delete", s.instanceID(), strings.Join(ids, ","), "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) config(id string) (object, error) {
	var raw []byte
	var cfg object
	var original, override, script string
	err := s.reader().QueryRow(`SELECT config,
        CASE WHEN json_type(config,'$.dns.proxy-server-nameserver')='array' THEN coalesce(json_extract(input,'$.content'),'') ELSE '' END,
        coalesce(json_extract(input,'$.override'),''), coalesce(json_extract(input,'$.script'),'') FROM profiles WHERE backend=? AND id=?`, s.instanceID(), id).Scan(&raw, &original, &override, &script)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, problem.NewLocalizedError("REFERENCED_PROFILE_NOT_FOUND", "", "找不到引用的订阅", "Referenced profile not found.")
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, (*configWithDNSPolicies)(&cfg)); err != nil {
		return nil, err
	}
	if original != "" && trivialMerge(override) && trivialScript(script) {
		global, err := s.enhancements()
		if err != nil {
			return nil, err
		}
		if !trivialMerge(global.Merge) || !trivialScript(global.Script) {
			return cfg, nil
		}
		var source struct {
			DNS struct {
				Listen string `yaml:"listen"`
			} `yaml:"dns"`
		}
		if yaml.Unmarshal([]byte(original), &source) == nil {
			if err := portableProxyDNS(obj(cfg["dns"]), source.DNS.Listen); err != nil {
				return nil, err
			}
		}
	}
	return cfg, nil
}
