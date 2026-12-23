package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/platform/httpclient"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/netutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

type storedWebhook struct {
	Enabled             bool   `json:"enabled"`
	Template            string `json:"template"`
	URL                 string `json:"url"`
	Secret              string `json:"secret,omitempty"`
	OnRefreshError      bool   `json:"onRefreshError"`
	ExpireWarningDays   int    `json:"expireWarningDays"`
	QuotaWarningPercent int    `json:"quotaWarningPercent"`
}

func (s *Server) loadWebhook() (storedWebhook, error) {
	cfg := storedWebhook{Template: "generic", ExpireWarningDays: 7, QuotaWarningPercent: 85}
	err := s.getKV("webhook", &cfg)
	if errors.Is(err, sql.ErrNoRows) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	if cfg.Template == "" {
		cfg.Template = "generic"
	}
	if s.cipher != nil {
		if cfg.URL != "" {
			plain, decErr := s.cipher.DecryptString(cfg.URL)
			if decErr != nil {
				return cfg, decErr
			}
			cfg.URL = plain
		}
		if cfg.Secret != "" {
			plain, decErr := s.cipher.DecryptString(cfg.Secret)
			if decErr != nil {
				return cfg, decErr
			}
			cfg.Secret = plain
		}
	}
	return cfg, nil
}

func (s *Server) ReadWebhook(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.loadWebhook()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取通知设置失败", "Failed to load webhook settings.", err)
		return
	}
	host := ""
	if cfg.URL != "" {
		host = subscription.SourceHost(cfg.URL)
	}
	problem.WriteJSON(w, http.StatusOK, contract.WebhookSettings{
		Enabled:             cfg.Enabled,
		Template:            contract.WebhookSettingsTemplate(cfg.Template),
		HasUrl:              cfg.URL != "",
		Host:                &host,
		HasSecret:           cfg.Secret != "",
		OnRefreshError:      cfg.OnRefreshError,
		ExpireWarningDays:   cfg.ExpireWarningDays,
		QuotaWarningPercent: cfg.QuotaWarningPercent,
	})
}

func checkWebhookTransport(parsed *url.URL, trusted []string) error {
	if parsed.Scheme == "https" {
		return nil
	}
	host := subscription.NormalizedSourceHost(parsed.Hostname())
	ip, _ := netip.ParseAddr(host)
	if !subscription.PublicAddress(ip) && hasTrustedHost(trusted, host) {
		return nil
	}
	return problem.NewLocalizedError("WEBHOOK_HTTPS_REQUIRED", "url", "公网 Webhook 必须使用 HTTPS；私有 HTTP 需在可信订阅源中放行主机", "Public webhooks require HTTPS; private HTTP requires allowing the host in trusted sources.")
}

func (s *Server) validateWebhookURL(raw string) error {
	if len(raw) > 2048 || !netutil.ValidHTTPURL(raw) {
		return problem.NewLocalizedError("INVALID_WEBHOOK_URL", "url", "Webhook 地址必须是有效的 HTTP(S) URL，不含用户名或片段", "Webhook URL must be a valid HTTP(S) URL without credentials or fragments.")
	}
	parsed, _ := url.Parse(raw)
	host := subscription.NormalizedSourceHost(parsed.Hostname())
	ip, _ := netip.ParseAddr(host)
	// Local endpoints can be saved before trust is granted. Delivery always checks trust.
	if parsed.Scheme == "https" || ip.IsLoopback() || ip.IsPrivate() || host == "localhost" {
		return nil
	}
	var trusted []string
	if err := s.getKV("trusted-hosts", &trusted); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return checkWebhookTransport(parsed, trusted)
}

func (s *Server) SaveWebhook(w http.ResponseWriter, r *http.Request) {
	var input contract.WebhookSettingsInput
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	if !problem.CheckLength(w, r, "secret", ptr(input.Secret), 512) {
		return
	}
	if !input.Template.Valid() {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "template", "INVALID_WEBHOOK_TEMPLATE", "不支持的通知模板", "Unsupported notification template.")
		return
	}
	if input.ExpireWarningDays < 0 || input.ExpireWarningDays > 90 {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "expireWarningDays", "INVALID_WEBHOOK_THRESHOLD", "到期预警天数必须在 0 到 90 之间", "Expiry warning days must be between 0 and 90.")
		return
	}
	if input.QuotaWarningPercent < 0 || input.QuotaWarningPercent > 100 {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "quotaWarningPercent", "INVALID_WEBHOOK_THRESHOLD", "流量预警阈值必须在 0 到 100 之间", "Traffic quota threshold must be between 0 and 100.")
		return
	}
	prev, err := s.loadWebhook()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取原通知设置", "Failed to read existing webhook settings.", err)
		return
	}
	next := storedWebhook{
		Enabled:             input.Enabled,
		Template:            string(input.Template),
		URL:                 prev.URL,
		Secret:              prev.Secret,
		OnRefreshError:      input.OnRefreshError,
		ExpireWarningDays:   input.ExpireWarningDays,
		QuotaWarningPercent: input.QuotaWarningPercent,
	}
	if input.Url != nil {
		next.URL = strings.TrimSpace(*input.Url)
	}
	if next.URL != "" && (next.Enabled || next.URL != prev.URL) {
		if err := s.validateWebhookURL(next.URL); err != nil {
			problem.WriteErr(w, r, http.StatusBadRequest, err)
			return
		}
	}
	if next.Enabled && next.URL == "" {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "url", "WEBHOOK_URL_REQUIRED", "启用通知前请填写 Webhook 地址", "Provide a Webhook URL before enabling notifications.")
		return
	}
	if next.URL != prev.URL {
		next.Secret = ""
	}
	if ptr(input.ClearSecret) {
		next.Secret = ""
	} else if input.Secret != nil && *input.Secret != "" {
		next.Secret = *input.Secret
	}

	toStore := next
	if s.cipher != nil {
		if toStore.URL != "" {
			if toStore.URL, err = s.cipher.EncryptString(toStore.URL); err != nil {
				problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密 Webhook 地址", "Failed to encrypt Webhook URL.", err)
				return
			}
		}
		if toStore.Secret != "" {
			if toStore.Secret, err = s.cipher.EncryptString(toStore.Secret); err != nil {
				problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密 Webhook 密钥", "Failed to encrypt Webhook secret.", err)
				return
			}
		}
	}
	raw, _ := json.Marshal(toStore)
	if _, err := s.db.ExecContext(r.Context(), `INSERT OR REPLACE INTO kv(k,value) VALUES('webhook',?)`, raw); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "保存通知设置失败", "Failed to save webhook settings.", err)
		return
	}
	s.recordAudit(r, "webhook.save", "", string(input.Template), "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) TestWebhook(w http.ResponseWriter, r *http.Request) {
	var body contract.TestWebhookJSONRequestBody
	if problem.HasBody(r) {
		if !problem.DecodeJSON(w, r, &body, maxInput) {
			return
		}
	}
	if !problem.CheckLength(w, r, "message", ptr(body.Message), 500) {
		return
	}
	var cfg storedWebhook
	err := s.withRequestCommit(r.Context(), func() error {
		var err error
		cfg, err = s.loadWebhook()
		return err
	})
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取通知设置失败", "Failed to load webhook settings.", err)
		return
	}
	if cfg.URL == "" {
		problem.WriteCoded(w, r, http.StatusUnprocessableEntity, "WEBHOOK_URL_MISSING", "请先配置并保存 Webhook 地址", "Configure and save a Webhook URL first.")
		return
	}
	msg := strings.TrimSpace(ptr(body.Message))
	if msg == "" {
		msg = problem.Localized(r, "Hoprism 测试通知：订阅告警通道工作正常。", "Hoprism test notification. Subscription alerts are working.")
	}
	if err := s.deliverWebhook(r.Context(), cfg, "webhook.test", problem.Localized(r, "Hoprism 测试通知", "Hoprism test notification"), msg, "", ""); err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		detail := problem.Localized(r, "Webhook 发送失败：", "Webhook delivery failed: ") + problem.LocalizeFromError(r, err)
		problem.WriteCoded(w, r, http.StatusBadGateway, "WEBHOOK_DELIVERY_FAILED", detail, detail)
		return
	}
	s.auditRequest(r, "webhook.test", "", subscription.SourceHost(cfg.URL), "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func formatWebhookPayload(template, event, title, message, backend, profile string) []byte {
	fullText := title + "\n" + message
	var payload any
	switch template {
	case "bark":
		payload = map[string]any{"title": title, "body": message, "group": "Hoprism"}
	case "telegram":
		payload = map[string]any{"text": fullText, "disable_web_page_preview": true}
	case "feishu":
		payload = map[string]any{"msg_type": "text", "content": map[string]string{"text": fullText}}
	case "discord":
		payload = map[string]any{"content": fullText}
	default:
		payload = map[string]any{
			"event":   event,
			"title":   title,
			"message": message,
			"backend": backend,
			"profile": profile,
			"ts":      stamp(),
		}
	}
	raw, _ := json.Marshal(payload)
	return raw
}

// A webhook URL can contain credentials in any path segment. Only expose
// the failure class, never the request, response body or transport error.
func webhookFailure(err error) error {
	var network net.Error
	var dns *net.DNSError
	var cert *tls.CertificateVerificationError
	var record tls.RecordHeaderError
	zh, en := "网络连接失败", "Network connection failed."
	switch {
	case errors.As(err, &network) && network.Timeout():
		zh, en = "请求超时", "Request timed out."
	case errors.As(err, &dns):
		zh, en = "域名解析失败", "DNS lookup failed."
	case errors.As(err, &cert) || errors.As(err, &record):
		zh, en = "TLS 连接失败", "TLS negotiation failed."
	}
	return problem.NewLocalizedError("WEBHOOK_DELIVERY_FAILED", "", zh, en)
}

func (s *Server) deliverWebhook(ctx context.Context, cfg storedWebhook, event, title, message, backend, profile string) error {
	if !netutil.ValidHTTPURL(cfg.URL) {
		return problem.NewLocalizedError("INVALID_WEBHOOK_URL", "url", "无效的 Webhook URL", "Invalid Webhook URL.")
	}
	var trusted, allowed []string
	if err := s.withRequestCommit(ctx, func() error {
		var err error
		trusted, allowed, err = s.sourcePolicy()
		return err
	}); err != nil {
		return err
	}
	parsed, _ := url.Parse(cfg.URL)
	if err := checkWebhookTransport(parsed, trusted); err != nil {
		return err
	}
	body := formatWebhookPayload(cfg.Template, event, title, message, backend, profile)
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, cfg.URL, bytes.NewReader(body))
	if err != nil {
		return webhookFailure(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Hoprism-Webhook/1.0")
	if cfg.Secret != "" {
		mac := hmac.New(sha256.New, []byte(cfg.Secret))
		mac.Write(body)
		req.Header.Set("X-Hoprism-Webhook-Signature", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	}
	transport := subscription.NewSourceTransport(trusted, subscription.FetchOptions{
		FakeIPHosts: allowed,
		Network:     s.sourceNetwork,
	})
	client := httpclient.NewWithTransport(8*time.Second, transport, func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	})
	defer client.CloseIdleConnections()
	resp, err := client.Do(req)
	if err != nil {
		return webhookFailure(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

type subscriptionAlert struct {
	dedupKey, event, title, message, backend, profile string
	refreshErr                                        error
}

func (alert subscriptionAlert) refreshFailureText(english bool) (string, string) {
	zh, en := "请查看服务日志。", "Check the server logs for details."
	if source, ok := errors.AsType[*subscription.SourceError](alert.refreshErr); ok {
		zh, en = source.Problem.Detail, source.EnDetail
	} else if local, ok := errors.AsType[*problem.LocalizedError](alert.refreshErr); ok {
		zh, en = local.Zh, local.En
	}
	if english {
		return "Hoprism scheduled refresh failed", fmt.Sprintf("%s · %s failed to refresh. %s", alert.backend, alert.profile, logging.RedactError(errors.New(en)))
	}
	return "Hoprism 定时订阅更新失败", fmt.Sprintf("实例 %s 的订阅「%s」定时刷新失败：%s", alert.backend, alert.profile, logging.RedactError(errors.New(zh)))
}

func (s *Server) notifyWithDedup(ctx context.Context, alert subscriptionAlert, now time.Time) {
	var cfg storedWebhook
	var send, english bool
	kvKey := "webhook-dedup:" + alert.dedupKey
	cfgErr := s.withRequestCommit(ctx, func() error {
		var err error
		cfg, err = s.loadWebhook()
		if err != nil || !cfg.Enabled || cfg.URL == "" || (alert.refreshErr != nil && !cfg.OnRefreshError) {
			return err
		}
		var lastSent int64
		if err = s.getKV(kvKey, &lastSent); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		send = lastSent == 0 || now.Unix()-lastSent >= 24*3600
		english = send && alert.refreshErr != nil && s.savedPanelLanguage(ctx, "") == "en-US"
		return nil
	})
	if cfgErr != nil || !send {
		return
	}
	if alert.refreshErr != nil {
		alert.title, alert.message = alert.refreshFailureText(english)
	}
	if err := s.deliverWebhook(ctx, cfg, alert.event, alert.title, alert.message, alert.backend, alert.profile); err != nil {
		logging.Logger().Warn("webhook notification failed", "event", alert.event, "backend", alert.backend, "error", logging.RedactError(err))
		return
	}
	encoded, _ := json.Marshal(now.Unix())
	if err := s.withRequestCommit(ctx, func() error {
		if _, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO kv(k,value) VALUES(?,?)`, kvKey, encoded); err != nil {
			return err
		}
		_, err := s.db.ExecContext(ctx, `DELETE FROM kv WHERE k LIKE 'webhook-dedup:%' AND CAST(value AS INTEGER) < ?`, now.Unix()-24*3600)
		return err
	}); err != nil {
		logging.Logger().Warn("webhook delivery receipt discarded", "event", alert.event, "backend", alert.backend, "error", logging.RedactError(err))
	}
}

func (s *Server) checkSubscriptionNotifications(ctx context.Context, now time.Time) {
	var alerts []subscriptionAlert
	var generation string
	s.withLifecycleRLock(func() {
		if err := s.getKV("panel-generation", &generation); err != nil {
			return
		}
		cfg, err := s.loadWebhook()
		if err != nil || !cfg.Enabled || cfg.URL == "" {
			return
		}
		if cfg.ExpireWarningDays <= 0 && cfg.QuotaWarningPercent <= 0 {
			return
		}
		english := s.savedPanelLanguage(ctx, "") == "en-US"
		rows, err := s.reader().QueryContext(ctx, `SELECT profiles.backend, profiles.id, summary, coalesce(json_extract(backends.input,'$.name'),'') FROM profiles JOIN backends ON backends.id = profiles.backend`)
		if err != nil {
			return
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var owner, id, name string
			var raw []byte
			if rows.Scan(&owner, &id, &raw, &name) != nil {
				continue
			}
			var prof contract.Profile
			if json.Unmarshal(raw, &prof) != nil || prof.Usage == nil {
				continue
			}
			if cfg.ExpireWarningDays > 0 {
				if expire, ok := (*prof.Usage)["expire"]; ok && expire > now.Unix() {
					remaining := time.Unix(expire, 0).Sub(now)
					if remaining <= time.Duration(cfg.ExpireWarningDays)*24*time.Hour {
						days := int((remaining-1)/(24*time.Hour)) + 1
						title := "Hoprism 订阅即将到期"
						message := fmt.Sprintf("实例 %s 的订阅「%s」将在约 %d 天内到期。", name, prof.Name, days)
						if english {
							title = "Hoprism subscription expiring"
							message = fmt.Sprintf("%s · %s expires on %s.", name, prof.Name, time.Unix(expire, 0).UTC().Format(time.RFC3339))
						}
						alerts = append(alerts, subscriptionAlert{
							dedupKey: fmt.Sprintf("expire:%s:%s:%d", owner, id, expire),
							event:    "profile.expiring",
							title:    title,
							message:  message,
							backend:  name,
							profile:  prof.Name,
						})
					}
				}
			}
			if cfg.QuotaWarningPercent > 0 {
				total := (*prof.Usage)["total"]
				used := float64((*prof.Usage)["upload"]) + float64((*prof.Usage)["download"])
				if total > 0 && used > 0 {
					pct := int(min(100, used*100/float64(total)))
					if pct >= cfg.QuotaWarningPercent {
						title := "Hoprism 订阅流量预警"
						message := fmt.Sprintf("实例 %s 的订阅「%s」已使用 %d%% 流量额度。", name, prof.Name, pct)
						if english {
							title = "Hoprism subscription usage warning"
							message = fmt.Sprintf("%s · %s has used %d%% of its data allowance.", name, prof.Name, pct)
						}
						alerts = append(alerts, subscriptionAlert{
							dedupKey: fmt.Sprintf("quota:%s:%s:%d", owner, id, cfg.QuotaWarningPercent),
							event:    "profile.quota_high",
							title:    title,
							message:  message,
							backend:  name,
							profile:  prof.Name,
						})
					}
				}
			}
		}
		if rows.Err() != nil {
			alerts = nil
		}
	})

	ctx = withRequestGeneration(ctx, generation)
	for _, item := range alerts {
		s.notifyWithDedup(ctx, item, now)
	}
}
