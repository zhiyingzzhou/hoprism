package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"mime"
	"net/http"

	"hoprism/internal/contract"
	"hoprism/internal/platform/problem"
	"hoprism/internal/subscription"
)

// Call under the same lifecycle lock as the credentials used for this request.
func (s *Server) sourcePolicy() (trusted, allowed []string, err error) {
	if err := s.getKV("trusted-hosts", &trusted); err != nil {
		return nil, nil, problem.NewLocalizedError("SOURCE_POLICY_READ_FAILED", "", "无法读取订阅源访问策略", "Failed to read source access policy.")
	}
	// Older policies may contain IPv4-mapped IPv6 literals.
	trusted, err = subscription.NormalizeHosts(trusted)
	if err != nil {
		return nil, nil, err
	}
	allowed, err = s.fakeIPHosts()
	if err != nil {
		return nil, nil, problem.NewLocalizedError("SOURCE_AUTH_READ_FAILED", "", "无法读取订阅源授权", "Failed to read allowed Fake-IP hosts.")
	}
	return trusted, allowed, nil
}

var autoBackupSettingKeys = []string{"enable_auto_backup_schedule", "auto_backup_interval_hours", "auto_backup_on_change"}

func validateAutoBackupSettings(document contract.Preferences) error {
	for _, key := range []string{"enable_auto_backup_schedule", "auto_backup_on_change"} {
		val, exists := document[key]
		if !exists || val == nil {
			continue
		}
		if _, ok := val.(bool); !ok {
			return problem.NewLocalizedError("INVALID_SETTINGS", key, "自动备份开关必须是布尔值", "Auto-backup toggle must be a boolean.")
		}
	}
	if val, exists := document["auto_backup_interval_hours"]; exists && val != nil {
		num, ok := val.(float64)
		if !ok || math.IsNaN(num) || math.IsInf(num, 0) || math.Trunc(num) != num || num < 1 || num > 168 {
			return problem.NewLocalizedError("INVALID_SETTINGS", "auto_backup_interval_hours", "自动备份间隔必须是 1–168 之间的整数小时", "Auto-backup interval must be an integer between 1 and 168 hours.")
		}
	}
	return nil
}

func (s *Server) ReadWorkspace(w http.ResponseWriter, r *http.Request) {
	if !requestPrincipal(r.Context()).IsAdmin() {
		problem.WriteJSON(w, http.StatusOK, contract.Workspace{
			SuggestedUrl:       s.cfg.SuggestedURL,
			TrustedSourceHosts: []string{},
			FakeIPHosts:        []string{},
		})
		return
	}
	hosts, allowed, err := s.sourcePolicy()
	if err != nil {
		problem.WriteErr(w, r, http.StatusInternalServerError, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, contract.Workspace{
		SuggestedUrl:       s.cfg.SuggestedURL,
		TrustedSourceHosts: hosts,
		FakeIPHosts:        allowed,
	})
}

func (s *Server) fakeIPHosts() ([]string, error) {
	rows, err := s.reader().Query(`SELECT host FROM fake_ip_hosts ORDER BY host`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	hosts := []string{}
	for rows.Next() {
		var host string
		if err := rows.Scan(&host); err != nil {
			return nil, err
		}
		hosts = append(hosts, host)
	}
	return hosts, rows.Err()
}

func (s *Server) AllowFakeIPHost(w http.ResponseWriter, r *http.Request, host string) {
	host = subscription.NormalizedSourceHost(host)
	if !subscription.FakeIPDomain(host) {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_FAKEIP_HOST", "请填写精确域名，不含协议、IP、通配符、端口或路径。", "Enter an exact domain name without scheme, IP, wildcard, port, or path.")
		return
	}
	result, err := s.db.Exec(`INSERT OR REPLACE INTO fake_ip_hosts SELECT ? WHERE EXISTS(SELECT 1 FROM fake_ip_hosts WHERE host=?) OR (SELECT count(*) FROM fake_ip_hosts)<64`, host, host)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "未保存 Fake-IP 域名授权", "Failed to allow Fake-IP host.", err)
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		problem.WriteCoded(w, r, http.StatusConflict, "TOO_MANY_FAKEIP_HOSTS", "最多允许 64 个 Fake-IP 域名，请先撤销不再使用的授权。", "At most 64 Fake-IP domains are allowed; revoke unused ones first.")
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) RevokeFakeIPHost(w http.ResponseWriter, r *http.Request, host string) {
	host = subscription.NormalizedSourceHost(host)
	if !subscription.FakeIPDomain(host) {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_FAKEIP_HOST", "无效的域名", "Invalid domain name.")
		return
	}
	if _, err := s.db.Exec(`DELETE FROM fake_ip_hosts WHERE host=?`, host); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "未撤销 Fake-IP 域名授权", "Failed to revoke Fake-IP host.", err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) SaveSourcePolicy(w http.ResponseWriter, r *http.Request) {
	var input contract.SaveSourcePolicyJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxInput) {
		return
	}
	hosts, err := subscription.NormalizeHosts(input.TrustedSourceHosts)
	if err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}
	encoded, _ := json.Marshal(hosts)
	if _, err = s.db.Exec(`INSERT OR REPLACE INTO kv VALUES('trusted-hosts',?)`, encoded); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "未保存", "Failed to save source policy.", err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) ReadSettings(w http.ResponseWriter, r *http.Request) {
	principal := requestPrincipal(r.Context())
	out := contract.Preferences{}
	if principal != nil && principal.User != nil {
		var raw []byte
		err := s.reader().QueryRowContext(r.Context(), `SELECT value FROM user_preferences WHERE user_id=?`, principal.User.ID).Scan(&raw)
		if err == nil {
			err = json.Unmarshal(raw, &out)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取偏好设置失败", "Failed to read preferences.", err)
			return
		}
		if principal.IsAdmin() {
			var globalRaw []byte
			if gErr := s.reader().QueryRowContext(r.Context(), `SELECT value FROM kv WHERE k='auto-backup-settings'`).Scan(&globalRaw); gErr == nil {
				var globalMap map[string]any
				if json.Unmarshal(globalRaw, &globalMap) == nil {
					for _, k := range autoBackupSettingKeys {
						if v, ok := globalMap[k]; ok {
							out[k] = v
						}
					}
				}
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	problem.WriteJSON(w, http.StatusOK, out)
}

func (s *Server) WriteSettings(w http.ResponseWriter, r *http.Request) {
	s.saveSettings(w, r, false)
}

func (s *Server) UpdateSettings(w http.ResponseWriter, r *http.Request) {
	s.saveSettings(w, r, true)
}

func (s *Server) saveSettings(w http.ResponseWriter, r *http.Request, merge bool) {
	var document contract.Preferences
	var upload *groupIconUpload
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if merge && mediaType == "multipart/form-data" {
		var ok bool
		document, upload, ok = readGroupIconUpload(w, r)
		if !ok {
			return
		}
	} else if !problem.DecodeJSON(w, r, &document, settingsLimit) {
		return
	}
	if document == nil {
		problem.WriteCoded(w, r, http.StatusBadRequest, "INVALID_SETTINGS", "偏好设置必须是 JSON 对象", "Preferences must be a JSON object.")
		return
	}
	principal := requestPrincipal(r.Context())
	if principal == nil || principal.User == nil {
		problem.WriteCoded(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "未登录或访问凭据无效，请先完成身份验证。", "Authentication required or session expired; please sign in.")
		return
	}
	globalPatch := map[string]any{}
	if principal.IsAdmin() {
		if err := validateAutoBackupSettings(document); err != nil {
			problem.WriteErr(w, r, http.StatusBadRequest, err)
			return
		}
		for _, k := range autoBackupSettingKeys {
			if v, ok := document[k]; ok {
				globalPatch[k] = v
			}
		}
	} else {
		for _, k := range autoBackupSettingKeys {
			delete(document, k)
		}
	}
	raw, err := json.Marshal(document)
	if err != nil || len(raw) > settingsLimit {
		problem.WriteCoded(w, r, http.StatusBadRequest, "SETTINGS_TOO_LARGE", "偏好设置超过 64 KiB", "Preferences payload exceeds 64 KiB.")
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法打开偏好设置", "Failed to open preferences transaction.", err)
		return
	}
	defer func() { _ = tx.Rollback() }()
	next := string(raw)
	if merge {
		err = tx.QueryRowContext(ctx, `SELECT json_patch(COALESCE((SELECT value FROM user_preferences WHERE user_id=?),'{}'),?)`, principal.User.ID, next).Scan(&next)
	}
	if err == nil && upload != nil {
		if !principal.CanReadBackend(upload.backend) {
			problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "无权访问该后端控制器", "You do not have permission to access this backend controller.")
			return
		}
		next, err = upload.store(ctx, tx, next)
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法保存偏好设置", "Failed to prepare preferences.", err)
		return
	}
	if len(next) > settingsLimit {
		problem.WriteCoded(w, r, http.StatusBadRequest, "SETTINGS_TOO_LARGE", "合并后的偏好设置超过 64 KiB，未保存", "Merged preferences exceed 64 KiB; not saved.")
		return
	}
	_, changesMappings := document["proxyGroupIcons"]
	changesIcons := changesMappings || upload != nil || !merge
	if changesIcons {
		if !principal.IsAdmin() {
			var doc struct {
				Icons map[string]json.RawMessage `json:"proxyGroupIcons"`
			}
			if json.Unmarshal([]byte(next), &doc) == nil {
				var stale []string
				for bid := range doc.Icons {
					if !principal.CanReadBackend(bid) {
						if changesMappings || !merge {
							problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "无权访问图标对应的后端控制器", "You do not have permission to access the backend referenced by group icons.")
							return
						}
						stale = append(stale, bid)
					}
				}
				for _, bid := range stale {
					if err = tx.QueryRowContext(ctx, `SELECT json_patch(?,json_object('proxyGroupIcons',json_object(?,null)))`, next, bid).Scan(&next); err != nil {
						problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法保存偏好设置", "Failed to prepare preferences.", err)
						return
					}
				}
			}
		}
		if err = validateGroupIconReferences(ctx, tx, "main", next); err != nil {
			var invalid invalidIconSettings
			if errors.As(err, &invalid) {
				problem.WriteErr(w, r, http.StatusBadRequest, err)
			} else {
				problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法读取图标设置", "Failed to validate icon settings.", err)
			}
			return
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO user_preferences(user_id,value) VALUES(?,?)`, principal.User.ID, next)
	if err == nil && principal.IsAdmin() {
		if !merge {
			if len(globalPatch) == 0 {
				_, err = tx.ExecContext(ctx, `DELETE FROM kv WHERE k='auto-backup-settings'`)
			} else {
				patchBytes, mErr := json.Marshal(globalPatch)
				if mErr != nil {
					err = mErr
				} else {
					_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO kv(k,value) VALUES('auto-backup-settings',?)`, string(patchBytes))
				}
			}
		} else if len(globalPatch) > 0 {
			patchBytes, mErr := json.Marshal(globalPatch)
			if mErr != nil {
				err = mErr
			} else {
				var mergedGlobal string
				err = tx.QueryRowContext(ctx, `SELECT json_patch(COALESCE((SELECT value FROM kv WHERE k='auto-backup-settings'),'{}'),?)`, string(patchBytes)).Scan(&mergedGlobal)
				if err == nil {
					_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO kv(k,value) VALUES('auto-backup-settings',?)`, mergedGlobal)
				}
			}
		}
	}
	if err == nil && changesIcons {
		err = pruneGroupIcons(ctx, tx)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "偏好设置未保存", "Failed to save preferences.", err)
		return
	}
	if !merge {
		s.recordAudit(r, "settings.replace", "", "settings", "ok", "{}")
	} else if len(globalPatch) > 0 {
		s.recordAudit(r, "settings.update", "", "settings", "ok", "{}")
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}
