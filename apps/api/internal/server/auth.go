package server

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"hoprism/internal/contract"
	"hoprism/internal/platform/fsutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/security"
)

type principalContextKey struct{}

const (
	maxAuthBodyBytes  = 8 << 10
	minPasswordBytes  = 8
	maxPasswordBytes  = 1024
	maxDisplayNameLen = 64
)

var publicProxyPACPath = regexp.MustCompile(`^/api/backends/[^/]+/proxy-pac/[0-9a-f]{48}/proxy\.pac$`)

// Session signing material belongs to this installation, never to a portable snapshot.
func loadOrCreateSessionSecret(db *sql.DB, configured, dir string, cipher *security.Cipher) ([]byte, error) {
	decode := func(raw string) []byte {
		if decoded, err := hex.DecodeString(raw); err == nil && len(decoded) >= 16 {
			return decoded
		}
		return []byte(raw)
	}
	if trimmed := strings.TrimSpace(configured); configured != "" {
		if trimmed == "" || strings.ContainsAny(trimmed, " \t\r\n") {
			return nil, errors.New("HOPRISM_SESSION_SECRET must not contain whitespace")
		}
		return decode(trimmed), nil
	}
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	path := filepath.Join(dir, "session.key")
	raw, fromFile, err := readSessionKey(tx, path)
	if err != nil {
		return nil, err
	}
	if fromFile {
		raw, err := cipher.DecryptString(raw)
		if err != nil {
			return nil, err
		}
		secret, err := hex.DecodeString(raw)
		if err != nil || len(secret) < 16 {
			return nil, errors.New("invalid session key")
		}
		return secret, tx.Commit()
	}
	if raw == "" {
		var secret [32]byte
		if _, err := rand.Read(secret[:]); err != nil {
			return nil, err
		}
		raw = hex.EncodeToString(secret[:])
	}
	sealed, err := cipher.EncryptString(raw)
	if err != nil {
		return nil, err
	}
	if err := fsutil.WriteAtomic(path, []byte(sealed), 0o700, 0o600); err != nil {
		return nil, err
	}
	return decode(raw), tx.Commit()
}

func readSessionKey(tx *sql.Tx, path string) (string, bool, error) {
	var encoded []byte
	err := tx.QueryRow(`DELETE FROM kv WHERE k='auth-session-secret' RETURNING value`).Scan(&encoded)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", false, err
	}
	stored, err := os.ReadFile(path) // #nosec G304 -- session.key in the configured data directory.
	if !errors.Is(err, os.ErrNotExist) {
		return string(stored), true, err
	}
	var raw string
	if encoded != nil && json.Unmarshal(encoded, &raw) != nil {
		return "", false, errors.New("invalid legacy session key")
	}
	return raw, false, nil
}

func loadOrCreateSessionEpoch(db *sql.DB) (uint64, error) {
	var encoded []byte
	var epoch uint64
	err := db.QueryRow(`SELECT value FROM kv WHERE k='auth-session-epoch'`).Scan(&encoded)
	if err == nil && json.Unmarshal(encoded, &epoch) == nil && epoch > 0 {
		return epoch, nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	epoch = 1
	if saveErr := saveSessionEpoch(db, epoch); saveErr != nil {
		return 0, saveErr
	}
	return epoch, nil
}

func saveSessionEpoch(db *sql.DB, epoch uint64) error {
	if epoch == 0 {
		epoch = 1
	}
	stored, _ := json.Marshal(epoch)
	_, err := db.Exec(`INSERT OR REPLACE INTO kv(k,value) VALUES('auth-session-epoch',?)`, stored)
	return err
}

func (s *Server) reloadAuthSnapshot() error {
	if s == nil || s.auth == nil || s.reader() == nil {
		return nil
	}
	users, byID, err := s.loadSnapshotUsers()
	if err != nil {
		return err
	}
	permRows, err := s.reader().Query(`SELECT user_id,backend_id,permission FROM user_backend_permissions`)
	if err != nil {
		return err
	}
	defer func() { _ = permRows.Close() }()
	for permRows.Next() {
		var uid, bid, perm string
		if err := permRows.Scan(&uid, &bid, &perm); err != nil {
			return err
		}
		if u := byID[uid]; u != nil {
			u.BackendPerms[bid] = security.BackendPerm(perm)
		}
	}
	if err := permRows.Err(); err != nil {
		return err
	}
	s.auth.ReplaceSnapshot(users)
	return nil
}

func (s *Server) loadSnapshotUsers() ([]*security.UserSnapshot, map[string]*security.UserSnapshot, error) {
	rows, err := s.reader().Query(`SELECT id,username,display_name,password_hash,role,backend_scope,default_permission,disabled,token_version FROM users`)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	var users []*security.UserSnapshot
	byID := make(map[string]*security.UserSnapshot)
	for rows.Next() {
		var u security.UserSnapshot
		var role, scope, defPerm string
		var disabled int
		if err := rows.Scan(&u.ID, &u.Username, &u.DisplayName, &u.PasswordHash, &role, &scope, &defPerm, &disabled, &u.TokenVersion); err != nil {
			return nil, nil, err
		}
		u.Role = security.Role(role)
		u.BackendScope = security.BackendScope(scope)
		u.DefaultPermission = security.BackendPerm(defPerm)
		u.Disabled = disabled != 0
		u.BackendPerms = make(map[string]security.BackendPerm)
		users = append(users, &u)
		byID[u.ID] = &u
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	return users, byID, nil
}

func isPublicAPIPath(r *http.Request) bool {
	if r == nil {
		return false
	}
	switch r.URL.Path {
	case "/api/auth/session", "/api/auth/setup", "/api/auth/login":
		return true
	case "/api/health":
		return r.Method == http.MethodGet
	}
	return isPublicPAC(r)
}

func isPublicPAC(r *http.Request) bool {
	return (r.Method == http.MethodGet || r.Method == http.MethodHead) && publicProxyPACPath.MatchString(r.URL.Path)
}

func requestPrincipal(ctx context.Context) *security.Principal {
	p, _ := ctx.Value(principalContextKey{}).(*security.Principal)
	return p
}

func requestActor(ctx context.Context) string {
	if p := requestPrincipal(ctx); p != nil && p.User != nil && p.User.Username != "" {
		return p.User.Username
	}
	return "anonymous"
}

func (s *Server) authMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, ok := s.auth.Authenticate(r)
		if !ok {
			if isPublicAPIPath(r) {
				next.ServeHTTP(w, r)
				return
			}
			problem.WriteCoded(
				w,
				r,
				http.StatusUnauthorized,
				"UNAUTHORIZED",
				"未登录或访问凭据无效，请先完成身份验证。",
				"Authentication required or session expired; please sign in.",
			)
			return
		}
		req := r.WithContext(context.WithValue(r.Context(), principalContextKey{}, principal))
		next.ServeHTTP(w, req)
	})
}

func (s *Server) wrapAccessPolicy(policy routePolicy, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if policy.access == accessPublic {
			next(w, r)
			return
		}
		principal := requestPrincipal(r.Context())
		if principal == nil || principal.User == nil {
			problem.WriteCoded(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "未登录或访问凭据无效，请先完成身份验证。", "Authentication required or session expired; please sign in.")
			return
		}
		switch policy.access {
		case accessAuthenticated, accessBackendFiltered:
			next(w, r)
		case accessAdmin:
			if !principal.IsAdmin() {
				problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "需要管理员权限才能执行此操作", "Administrator privileges are required for this action.")
				return
			}
			next(w, r)
		case accessBackendReadonly:
			backendID := r.PathValue("backend")
			if !principal.CanReadBackend(backendID) {
				problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "无权访问该后端控制器", "You do not have permission to access this backend controller.")
				return
			}
			next(w, r)
		case accessBackendOperate:
			backendID := r.PathValue("backend")
			if !principal.CanOperateBackend(backendID) {
				if !principal.CanReadBackend(backendID) {
					problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "无权访问该后端控制器", "You do not have permission to access this backend controller.")
				} else {
					problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "当前账号对该后端控制器仅有只读权限", "Your account only has read-only access to this backend controller.")
				}
				return
			}
			next(w, r)
		default:
			problem.WriteCoded(w, r, http.StatusForbidden, "ACCESS_DENIED", "访问被拒绝", "Access denied.")
		}
	}
}

func toSessionUser(u *security.UserSnapshot) contract.SessionUser {
	perms := make(map[string]contract.BackendPermission, len(u.BackendPerms))
	for k, v := range u.BackendPerms {
		perms[k] = contract.BackendPermission(v)
	}
	return contract.SessionUser{
		Id:                 u.ID,
		Username:           u.Username,
		DisplayName:        u.DisplayName,
		Role:               contract.UserRole(u.Role),
		BackendScope:       contract.BackendScope(u.BackendScope),
		DefaultPermission:  contract.BackendPermission(u.DefaultPermission),
		BackendPermissions: perms,
	}
}

func (s *Server) AuthSession(w http.ResponseWriter, r *http.Request) {
	snap := s.auth.Snapshot()
	if snap.SetupRequired {
		problem.WriteJSON(w, http.StatusOK, contract.AuthSession{
			SetupRequired: true,
			Authenticated: false,
		})
		return
	}
	principal := requestPrincipal(r.Context())
	ok := principal != nil && principal.User != nil
	if !ok {
		principal, ok = s.auth.Authenticate(r)
	}
	resp := contract.AuthSession{
		SetupRequired: false,
		Authenticated: ok,
	}
	if ok && principal != nil && principal.User != nil {
		u := toSessionUser(principal.User)
		resp.User = &u
	}
	problem.WriteJSON(w, http.StatusOK, resp)
}

func (s *Server) AuthSetup(w http.ResponseWriter, r *http.Request) {
	if s.setupMu != nil {
		s.setupMu.Lock()
		defer s.setupMu.Unlock()
	}
	if !s.auth.Snapshot().SetupRequired {
		problem.WriteCoded(
			w,
			r,
			http.StatusConflict,
			"ALREADY_INITIALIZED",
			"系统已完成初始管理员配置，请直接登录",
			"Initial administrator is already configured; please sign in.",
		)
		return
	}
	var input contract.AuthSetupRequest
	if !problem.DecodeJSON(w, r, &input, maxAuthBodyBytes) {
		return
	}
	username := normalizeUsername(input.Username)
	if !validUsername(username) {
		writeInvalidUsername(w, r)
		return
	}
	displayName := strings.TrimSpace(ptr(input.DisplayName))
	if !validDisplayName(displayName) {
		writeInvalidDisplayName(w, r)
		return
	}
	if !validPasswordInput(input.Password) {
		writeInvalidPassword(w, r, "password")
		return
	}
	nowTime := time.Now()
	finish, retry := s.auth.BeginLogin(s.auth.ClientIP(r), username, nowTime)
	if finish == nil {
		w.Header().Set("Retry-After", strconv.Itoa(int((retry+time.Second-1)/time.Second)))
		problem.WriteCoded(w, r, http.StatusTooManyRequests, "AUTH_RATE_LIMITED", "请求过多，请稍后重试", "Too many attempts. Please try again later.")
		return
	}
	success := false
	defer func() { finish(success) }()
	hash, err := security.HashPassword(input.Password)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密密码", "Failed to hash password.", err)
		return
	}
	now := stamp()
	userID := key()
	var already bool
	if err := s.withRequestCommit(r.Context(), func() error {
		tx, err := s.db.BeginTx(r.Context(), nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		res, err := tx.ExecContext(
			r.Context(),
			`INSERT INTO users(id,username,display_name,password_hash,role,backend_scope,default_permission,disabled,token_version,created_at,updated_at,last_login_at)
			 SELECT ?1,?2,?3,?4,'admin','all','operate',0,1,?5,?5,?5 WHERE NOT EXISTS (SELECT 1 FROM users)`,
			userID, username, displayName, hash, now,
		)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			already = true
			return nil
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		problem.WriteErr(w, r, http.StatusInternalServerError, err)
		return
	}
	success = true
	if already {
		problem.WriteCoded(
			w,
			r,
			http.StatusConflict,
			"ALREADY_INITIALIZED",
			"系统已完成初始管理员配置，请直接登录",
			"Initial administrator is already configured; please sign in.",
		)
		return
	}
	created := s.auth.Snapshot().UsersByID[userID]
	if created != nil {
		s.auth.IssueSessionCookie(w, r, created)
		r = r.WithContext(context.WithValue(r.Context(), principalContextKey{}, &security.Principal{User: created}))
	}
	s.auditRequest(r, "auth.setup", "", username, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) AuthLogin(w http.ResponseWriter, r *http.Request) {
	if s.auth.Snapshot().SetupRequired {
		problem.WriteCoded(
			w,
			r,
			http.StatusConflict,
			"SETUP_REQUIRED",
			"请先完成初始管理员设置",
			"Complete initial administrator setup before signing in.",
		)
		return
	}
	ip := s.auth.ClientIP(r)
	var input contract.AuthLoginRequest
	if !problem.DecodeJSON(w, r, &input, maxAuthBodyBytes) {
		return
	}
	username := normalizeUsername(input.Username)
	if username == "" {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "username", "REQUIRED_FIELD", "请输入用户名", "Enter your username.")
		return
	}
	if input.Password == "" {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "password", "REQUIRED_FIELD", "请输入密码", "Enter your password.")
		return
	}
	now := time.Now()
	releaseSlot, finish, retry := s.auth.BeginLoginCheck(ip, username, now)
	if finish == nil {
		w.Header().Set("Retry-After", strconv.Itoa(int((retry+time.Second-1)/time.Second)))
		if s.auth.ShouldAuditLoginLimit(now) {
			s.auditRequest(r, "auth.login", "", username, "rate_limited", "{}")
		}
		problem.WriteCoded(w, r, http.StatusTooManyRequests, "AUTH_RATE_LIMITED", "登录请求过多，请稍后重试", "Too many login attempts. Please try again later.")
		return
	}
	success := false
	defer func() { finish(success) }()
	user, ok := s.auth.VerifyCredentials(username, input.Password)
	releaseSlot()
	if !ok {
		s.auditRequest(r, "auth.login", "", username, "denied", "{}")
		problem.WriteCoded(
			w,
			r,
			http.StatusUnauthorized,
			"INVALID_CREDENTIALS",
			"用户名或密码错误",
			"Invalid username or password.",
		)
		return
	}
	success = true
	if err := s.withRequestCommit(r.Context(), func() error {
		_, err := s.db.ExecContext(r.Context(), `UPDATE users SET last_login_at=? WHERE id=?`, stamp(), user.ID)
		if err != nil {
			return err
		}
		s.auth.IssueSessionCookie(w, r, user)
		r = r.WithContext(context.WithValue(r.Context(), principalContextKey{}, &security.Principal{User: user}))
		s.recordAudit(r, "auth.login", "", user.Username, "ok", "{}")
		return nil
	}); err != nil {
		problem.WriteErr(w, r, http.StatusInternalServerError, err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) AuthLogout(w http.ResponseWriter, r *http.Request, params contract.AuthLogoutParams) {
	principal := requestPrincipal(r.Context())
	target := "session"
	if ptr(params.All) && principal != nil && principal.User != nil {
		target = "all"
		if err := s.withRequestCommit(r.Context(), func() error {
			if _, err := s.db.ExecContext(r.Context(), `UPDATE users SET token_version=token_version+1, updated_at=? WHERE id=?`, stamp(), principal.User.ID); err != nil {
				return err
			}
			return s.reloadAuthSnapshot()
		}); err != nil {
			if problem.IsConflict(err) {
				problem.WriteErr(w, r, http.StatusConflict, err)
				return
			}
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "注销全部会话失败，请稍后重试", "Failed to revoke all sessions; please retry.", err)
			return
		}
		s.auth.RevokeUser(principal.User.ID)
	}
	s.auth.ClearSessionCookie(w, r)
	s.auditRequest(r, "auth.logout", "", target, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) UpdateOwnProfile(w http.ResponseWriter, r *http.Request) {
	principal := requestPrincipal(r.Context())
	var input contract.UpdateOwnProfileJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxAuthBodyBytes) {
		return
	}
	displayName := strings.TrimSpace(input.DisplayName)
	if !validDisplayName(displayName) {
		writeInvalidDisplayName(w, r)
		return
	}
	var profileMissing bool
	if err := s.withRequestCommit(r.Context(), func() error {
		res, err := s.db.ExecContext(r.Context(), `UPDATE users SET display_name=?, updated_at=? WHERE id=? AND disabled=0`, displayName, stamp(), principal.User.ID)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			profileMissing = true
			return nil
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "更新个人资料失败", "Failed to update profile.", err)
		return
	}
	if profileMissing {
		s.auth.ClearSessionCookie(w, r)
		problem.WriteCoded(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "会话已失效，请重新登录", "Session is no longer valid; please sign in again.")
		return
	}
	updated := s.auth.Snapshot().UsersByID[principal.User.ID]
	if updated == nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "USER_NOT_FOUND", "用户不存在", "User not found.")
		return
	}
	s.auditRequest(r, "auth.profile", "", updated.Username, "ok", "{}")
	problem.WriteJSON(w, http.StatusOK, toSessionUser(updated))
}

func (s *Server) ChangeOwnPassword(w http.ResponseWriter, r *http.Request) {
	principal := requestPrincipal(r.Context())
	var input contract.ChangeOwnPasswordJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxAuthBodyBytes) {
		return
	}
	if input.CurrentPassword == "" {
		problem.WriteFieldCoded(w, r, http.StatusBadRequest, "currentPassword", "REQUIRED_FIELD", "请输入当前密码", "Enter your current password.")
		return
	}
	if !validPasswordInput(input.NewPassword) {
		writeInvalidPassword(w, r, "newPassword")
		return
	}
	now := time.Now()
	releaseSlot, finish, retry := s.auth.BeginLoginCheck(s.auth.ClientIP(r), principal.User.Username, now)
	if finish == nil {
		w.Header().Set("Retry-After", strconv.Itoa(int((retry+time.Second-1)/time.Second)))
		if s.auth.ShouldAuditLoginLimit(now) {
			s.auditRequest(r, "auth.password", "", principal.User.Username, "rate_limited", "{}")
		}
		problem.WriteCoded(w, r, http.StatusTooManyRequests, "AUTH_RATE_LIMITED", "请求过多，请稍后重试", "Too many attempts. Please try again later.")
		return
	}
	success := false
	defer func() { finish(success) }()
	if !security.VerifyPassword(input.CurrentPassword, principal.User.PasswordHash) {
		releaseSlot()
		s.auditRequest(r, "auth.password", "", principal.User.Username, "denied", "{}")
		problem.WriteFieldCoded(w, r, http.StatusUnauthorized, "currentPassword", "INVALID_PASSWORD", "当前密码不正确", "Current password is incorrect.")
		return
	}
	success = true
	newHash, err := security.HashPassword(input.NewPassword)
	releaseSlot()
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密新密码", "Failed to hash new password.", err)
		return
	}
	var passwordMissing bool
	if err := s.withRequestCommit(r.Context(), func() error {
		res, err := s.db.ExecContext(r.Context(), `UPDATE users SET password_hash=?, token_version=token_version+1, updated_at=? WHERE id=? AND disabled=0`, newHash, stamp(), principal.User.ID)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			passwordMissing = true
			return nil
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "修改密码失败", "Failed to update password.", err)
		return
	}
	if passwordMissing {
		s.auth.ClearSessionCookie(w, r)
		problem.WriteCoded(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "会话已失效，请重新登录", "Session is no longer valid; please sign in again.")
		return
	}
	s.auth.RevokeUser(principal.User.ID)
	if updated := s.auth.Snapshot().UsersByID[principal.User.ID]; updated != nil {
		s.auth.IssueSessionCookie(w, r, updated)
	}
	s.auditRequest(r, "auth.password", "", principal.User.Username, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func validDisplayName(name string) bool {
	return utf8.RuneCountInString(name) <= maxDisplayNameLen && !strings.ContainsAny(name, "\r\n\x00")
}

func validPasswordInput(password string) bool {
	return len(password) >= minPasswordBytes && len(password) <= maxPasswordBytes
}

func writeInvalidUsername(w http.ResponseWriter, r *http.Request) {
	problem.WriteFieldCoded(
		w,
		r,
		http.StatusBadRequest,
		"username",
		"INVALID_USERNAME",
		"用户名须为 2-32 位小写字母、数字、点、下划线或连字符，且不能使用保留名称",
		"Username must be 2-32 characters of lowercase letters, digits, '.', '_', or '-' and cannot be a reserved name.",
	)
}

func writeInvalidDisplayName(w http.ResponseWriter, r *http.Request) {
	problem.WriteFieldCoded(
		w,
		r,
		http.StatusBadRequest,
		"displayName",
		"INVALID_DISPLAY_NAME",
		"显示名称长度不能超过 64 个字符",
		"Display name must be at most 64 characters.",
	)
}

func writeInvalidPassword(w http.ResponseWriter, r *http.Request, field string) {
	problem.WriteFieldCoded(
		w,
		r,
		http.StatusBadRequest,
		field,
		"INVALID_PASSWORD_LENGTH",
		"密码长度必须为 8 到 1024 字节",
		"Password must be between 8 and 1024 bytes.",
	)
}
