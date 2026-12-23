package server

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"hoprism/internal/config"
	"hoprism/internal/contract"
	"hoprism/internal/platform/fsutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/security"
	"hoprism/internal/store"
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,31}$`)

func normalizeUsername(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func validUsername(name string) bool {
	if !usernamePattern.MatchString(name) {
		return false
	}
	switch name {
	case "anonymous", "system", "all":
		return false
	default:
		return true
	}
}

func (s *Server) scanUserRecords(ctx context.Context) ([]contract.UserRecord, map[string]int, error) {
	rows, err := s.reader().QueryContext(ctx, `SELECT id,username,display_name,role,backend_scope,default_permission,disabled,created_at,updated_at,last_login_at FROM users ORDER BY (role='admin') DESC, created_at ASC`)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	records := []contract.UserRecord{}
	byID := make(map[string]int)
	for rows.Next() {
		var item contract.UserRecord
		var role, scope, defPerm string
		var disabled int
		if err := rows.Scan(&item.Id, &item.Username, &item.DisplayName, &role, &scope, &defPerm, &disabled, &item.CreatedAt, &item.UpdatedAt, &item.LastLoginAt); err != nil {
			return nil, nil, err
		}
		item.Role = contract.UserRole(role)
		item.BackendScope = contract.BackendScope(scope)
		item.DefaultPermission = contract.BackendPermission(defPerm)
		item.Disabled = disabled != 0
		item.BackendPermissions = map[string]contract.BackendPermission{}
		byID[item.Id] = len(records)
		records = append(records, item)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	return records, byID, nil
}

func (s *Server) fetchUserRecords(ctx context.Context) ([]contract.UserRecord, error) {
	records, byID, err := s.scanUserRecords(ctx)
	if err != nil {
		return nil, err
	}

	permRows, err := s.reader().QueryContext(ctx, `SELECT user_id,backend_id,permission FROM user_backend_permissions ORDER BY backend_id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = permRows.Close() }()
	for permRows.Next() {
		var uid, bid, perm string
		if err := permRows.Scan(&uid, &bid, &perm); err != nil {
			return nil, err
		}
		if idx, ok := byID[uid]; ok {
			records[idx].BackendPermissions[bid] = contract.BackendPermission(perm)
		}
	}
	return records, permRows.Err()
}

func (s *Server) fetchUserRecord(ctx context.Context, id string) (contract.UserRecord, error) {
	var item contract.UserRecord
	var role, scope, defPerm string
	var disabled int
	err := s.reader().QueryRowContext(
		ctx,
		`SELECT id,username,display_name,role,backend_scope,default_permission,disabled,created_at,updated_at,last_login_at FROM users WHERE id=?`,
		id,
	).Scan(&item.Id, &item.Username, &item.DisplayName, &role, &scope, &defPerm, &disabled, &item.CreatedAt, &item.UpdatedAt, &item.LastLoginAt)
	if err != nil {
		return item, err
	}
	item.Role = contract.UserRole(role)
	item.BackendScope = contract.BackendScope(scope)
	item.DefaultPermission = contract.BackendPermission(defPerm)
	item.Disabled = disabled != 0
	item.BackendPermissions = map[string]contract.BackendPermission{}

	permRows, err := s.reader().QueryContext(ctx, `SELECT backend_id,permission FROM user_backend_permissions WHERE user_id=? ORDER BY backend_id`, id)
	if err != nil {
		return item, err
	}
	defer func() { _ = permRows.Close() }()
	for permRows.Next() {
		var bid, perm string
		if err := permRows.Scan(&bid, &perm); err != nil {
			return item, err
		}
		item.BackendPermissions[bid] = contract.BackendPermission(perm)
	}
	return item, permRows.Err()
}

func (s *Server) ListUsers(w http.ResponseWriter, r *http.Request) {
	records, err := s.fetchUserRecords(r.Context())
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取用户列表失败", "Failed to load users.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, records)
}

func validateRoleScopePerms(role contract.UserRole, scope contract.BackendScope, defPerm contract.BackendPermission, perms map[string]contract.BackendPermission) error {
	if role != contract.Admin && role != contract.User {
		return problem.NewLocalizedError("INVALID_USER_ROLE", "role", "用户角色无效", "Invalid user role.")
	}
	if scope != contract.All && scope != contract.Selected {
		return problem.NewLocalizedError("INVALID_BACKEND_SCOPE", "backendScope", "后端授权范围无效", "Invalid backend access scope.")
	}
	if defPerm != contract.Readonly && defPerm != contract.Operate {
		return problem.NewLocalizedError("INVALID_BACKEND_PERMISSION", "defaultPermission", "默认权限级别无效", "Invalid default backend permission.")
	}
	for bid, p := range perms {
		if strings.TrimSpace(bid) == "" {
			return problem.NewLocalizedError("INVALID_BACKEND_PERMISSION", "backendPermissions", "后端标识不能为空", "Backend ID cannot be empty.")
		}
		if p != contract.Readonly && p != contract.Operate {
			return problem.NewLocalizedError("INVALID_BACKEND_PERMISSION", "backendPermissions", "控制器权限级别无效", "Invalid controller permission level.")
		}
	}
	return nil
}

func loadKnownBackendsTx(ctx context.Context, tx *sql.Tx) (map[string]struct{}, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM backends`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	known := make(map[string]struct{})
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		known[id] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return known, nil
}

func validateKnownBackends(ctx context.Context, tx *sql.Tx, perms map[string]contract.BackendPermission) error {
	if len(perms) == 0 {
		return nil
	}
	known, err := loadKnownBackendsTx(ctx, tx)
	if err != nil {
		return err
	}
	for bid := range perms {
		if _, ok := known[bid]; !ok {
			return problem.NewLocalizedError("BACKEND_NOT_FOUND", "backendPermissions", "包含不存在的后端控制器", "Contains an unknown backend controller.")
		}
	}
	return nil
}

func (s *Server) CreateUser(w http.ResponseWriter, r *http.Request) {
	var input contract.CreateUserRequest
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
	if input.Role == "" {
		input.Role = contract.User
	}
	if input.BackendScope == "" {
		if input.Role == contract.Admin {
			input.BackendScope = contract.All
		} else {
			input.BackendScope = contract.Selected
		}
	}
	defPerm := contract.Operate
	if input.DefaultPermission != nil {
		defPerm = *input.DefaultPermission
	}
	perms := ptr(input.BackendPermissions)
	if perms == nil {
		perms = map[string]contract.BackendPermission{}
	}
	if err := validateRoleScopePerms(input.Role, input.BackendScope, defPerm, perms); err != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, err)
		return
	}
	if input.Role == contract.Admin {
		input.BackendScope = contract.All
		defPerm = contract.Operate
		perms = map[string]contract.BackendPermission{}
	} else if input.BackendScope == contract.All {
		perms = map[string]contract.BackendPermission{}
	}
	hash, err := security.HashPassword(input.Password)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密密码", "Failed to hash password.", err)
		return
	}

	userID := key()
	now := stamp()
	disabledInt := 0
	if ptr(input.Disabled) {
		disabledInt = 1
	}

	var duplicate bool
	var validationErr error
	if err := s.withRequestCommit(r.Context(), func() error {
		tx, err := s.db.BeginTx(r.Context(), nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		if err := validateKnownBackends(r.Context(), tx, perms); err != nil {
			validationErr = err
			return nil
		}
		var exists bool
		if err := tx.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM users WHERE username=?)`, username).Scan(&exists); err != nil {
			return err
		}
		if exists {
			duplicate = true
			return nil
		}
		if _, err := tx.ExecContext(
			r.Context(),
			`INSERT INTO users(id,username,display_name,password_hash,role,backend_scope,default_permission,disabled,token_version,created_at,updated_at,last_login_at)
			 VALUES(?,?,?,?,?,?,?, ?,1,?,?,'')`,
			userID, username, displayName, hash, string(input.Role), string(input.BackendScope), string(defPerm), disabledInt, now, now,
		); err != nil {
			return err
		}
		for bid, p := range perms {
			if _, err := tx.ExecContext(r.Context(), `INSERT INTO user_backend_permissions(user_id,backend_id,permission) VALUES(?,?,?)`, userID, bid, string(p)); err != nil {
				return err
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "创建用户失败", "Failed to create user.", err)
		return
	}
	if validationErr != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, validationErr)
		return
	}
	if duplicate {
		problem.WriteFieldCoded(w, r, http.StatusConflict, "username", "USERNAME_EXISTS", "该用户名已存在", "Username already exists.")
		return
	}
	record, err := s.fetchUserRecord(r.Context(), userID)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取新建用户失败", "Failed to load created user.", err)
		return
	}
	s.auditRequest(r, "user.create", "", username, "ok", "{}")
	problem.WriteJSON(w, http.StatusCreated, record)
}

func loadUserBackendPermsTx(ctx context.Context, tx *sql.Tx, userID string) (map[string]contract.BackendPermission, error) {
	pRows, err := tx.QueryContext(ctx, `SELECT backend_id,permission FROM user_backend_permissions WHERE user_id=?`, userID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = pRows.Close() }()
	perms := map[string]contract.BackendPermission{}
	for pRows.Next() {
		var bid, perm string
		if err := pRows.Scan(&bid, &perm); err != nil {
			return nil, err
		}
		perms[bid] = contract.BackendPermission(perm)
	}
	if err := pRows.Err(); err != nil {
		return nil, err
	}
	return perms, nil
}

func (s *Server) UpdateUser(w http.ResponseWriter, r *http.Request, id contract.Id) {
	actor := requestPrincipal(r.Context())
	var input contract.UpdateUserRequest
	if !problem.DecodeJSON(w, r, &input, maxAuthBodyBytes) {
		return
	}
	if input.DisplayName != nil && !validDisplayName(strings.TrimSpace(*input.DisplayName)) {
		writeInvalidDisplayName(w, r)
		return
	}

	var (
		notFound       bool
		conflictErr    error
		validationErr  error
		targetUsername string
		revokeUser     bool
		revokeBackends []string
	)
	if err := s.withRequestCommit(r.Context(), func() error {
		tx, err := s.db.BeginTx(r.Context(), nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		var (
			username, displayName, roleStr, scopeStr, defPermStr string
			disabledInt                                          int
			tokenVer                                             uint64
		)
		err = tx.QueryRowContext(
			r.Context(),
			`SELECT username,display_name,role,backend_scope,default_permission,disabled,token_version FROM users WHERE id=?`,
			id,
		).Scan(&username, &displayName, &roleStr, &scopeStr, &defPermStr, &disabledInt, &tokenVer)
		if errors.Is(err, sql.ErrNoRows) {
			notFound = true
			return nil
		}
		if err != nil {
			return err
		}
		targetUsername = username

		oldRole := contract.UserRole(roleStr)
		oldDisabled := disabledInt != 0
		newDisplayName := displayName
		if input.DisplayName != nil {
			newDisplayName = strings.TrimSpace(*input.DisplayName)
		}
		newRole := oldRole
		if input.Role != nil {
			newRole = *input.Role
		}
		newScope := contract.BackendScope(scopeStr)
		if input.BackendScope != nil {
			newScope = *input.BackendScope
		}
		newDefPerm := contract.BackendPermission(defPermStr)
		if input.DefaultPermission != nil {
			newDefPerm = *input.DefaultPermission
		}
		newDisabled := oldDisabled
		if input.Disabled != nil {
			newDisabled = *input.Disabled
		}

		// Load current per-backend permissions for diffing & partial updates.
		oldPerms, err := loadUserBackendPermsTx(r.Context(), tx, id)
		if err != nil {
			return err
		}

		newPerms := oldPerms
		if input.BackendPermissions != nil {
			newPerms = *input.BackendPermissions
		}
		if err := validateRoleScopePerms(newRole, newScope, newDefPerm, newPerms); err != nil {
			validationErr = err
			return nil
		}
		if newRole == contract.Admin {
			newScope = contract.All
			newDefPerm = contract.Operate
			newPerms = map[string]contract.BackendPermission{}
		} else if newScope == contract.All {
			newPerms = map[string]contract.BackendPermission{}
		}
		if err := validateKnownBackends(r.Context(), tx, newPerms); err != nil {
			validationErr = err
			return nil
		}

		if actor != nil && actor.User != nil && id == actor.User.ID && (newDisabled || newRole != contract.Admin) {
			conflictErr = problem.NewLocalizedError("CANNOT_MODIFY_SELF", "", "不能禁用或降级当前登录的管理员账号", "Cannot disable or demote your own administrator account.")
			return nil
		}
		if oldRole == contract.Admin && !oldDisabled && (newDisabled || newRole != contract.Admin) {
			var activeAdmins int
			if err := tx.QueryRowContext(r.Context(), `SELECT count(*) FROM users WHERE role='admin' AND disabled=0`).Scan(&activeAdmins); err != nil {
				return err
			}
			if activeAdmins <= 1 {
				conflictErr = problem.NewLocalizedError("LAST_ADMIN_PROTECTED", "", "必须至少保留一个启用的管理员账号", "At least one active administrator account must remain.")
				return nil
			}
		}

		nextTokenVer := tokenVer
		if (!oldDisabled && newDisabled) || (oldRole == contract.Admin && newRole != contract.Admin) {
			nextTokenVer++
			revokeUser = true
		}

		disabledOut := 0
		if newDisabled {
			disabledOut = 1
		}
		if _, err := tx.ExecContext(
			r.Context(),
			`UPDATE users SET display_name=?,role=?,backend_scope=?,default_permission=?,disabled=?,token_version=?,updated_at=? WHERE id=?`,
			newDisplayName, string(newRole), string(newScope), string(newDefPerm), disabledOut, nextTokenVer, stamp(), id,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM user_backend_permissions WHERE user_id=?`, id); err != nil {
			return err
		}
		for bid, p := range newPerms {
			if _, err := tx.ExecContext(r.Context(), `INSERT INTO user_backend_permissions(user_id,backend_id,permission) VALUES(?,?,?)`, id, bid, string(p)); err != nil {
				return err
			}
		}

		// Determine which backend permissions were revoked so stale icons and streams are cleaned up.
		var prunedIconBackends []string
		if oldRole == contract.Admin && newRole == contract.User && newScope == contract.Selected {
			knownBackends, err := loadKnownBackendsTx(r.Context(), tx)
			if err != nil {
				return err
			}
			for bid := range knownBackends {
				if newPerms[bid] == "" {
					prunedIconBackends = append(prunedIconBackends, bid)
				}
			}
		} else if !revokeUser && oldRole == contract.User && newRole == contract.User {
			knownBackends, err := loadKnownBackendsTx(r.Context(), tx)
			if err != nil {
				return err
			}
			for bid := range knownBackends {
				hadRead := scopeStr == string(contract.All) || oldPerms[bid] != ""
				hasRead := newScope == contract.All || newPerms[bid] != ""
				if hadRead && !hasRead {
					revokeBackends = append(revokeBackends, bid)
					prunedIconBackends = append(prunedIconBackends, bid)
				}
			}
		}
		if len(prunedIconBackends) > 0 {
			for _, bid := range prunedIconBackends {
				if _, err := tx.ExecContext(
					r.Context(),
					`UPDATE user_preferences SET value=json_patch(value,json_object('proxyGroupIcons',json_object(?1,null)))
					 WHERE user_id=?2 AND EXISTS(SELECT 1 FROM json_each(user_preferences.value,'$.proxyGroupIcons') WHERE key=?1)`,
					bid, id,
				); err != nil {
					return err
				}
			}
			if err := pruneGroupIcons(r.Context(), tx); err != nil {
				return err
			}
		}

		if err := tx.Commit(); err != nil {
			return err
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "更新用户失败", "Failed to update user.", err)
		return
	}
	if notFound {
		problem.WriteCoded(w, r, http.StatusNotFound, "USER_NOT_FOUND", "用户不存在", "User not found.")
		return
	}
	if validationErr != nil {
		problem.WriteErr(w, r, http.StatusBadRequest, validationErr)
		return
	}
	if conflictErr != nil {
		problem.WriteErr(w, r, http.StatusConflict, conflictErr)
		return
	}
	if revokeUser {
		s.auth.RevokeUser(id)
	} else {
		for _, bid := range revokeBackends {
			s.auth.RevokeUserBackend(id, bid)
		}
	}
	record, err := s.fetchUserRecord(r.Context(), id)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取用户失败", "Failed to load user.", err)
		return
	}
	s.auditRequest(r, "user.update", "", targetUsername, "ok", "{}")
	problem.WriteJSON(w, http.StatusOK, record)
}

func (s *Server) ResetUserPassword(w http.ResponseWriter, r *http.Request, id contract.Id) {
	var input contract.ResetUserPasswordJSONRequestBody
	if !problem.DecodeJSON(w, r, &input, maxAuthBodyBytes) {
		return
	}
	if !validPasswordInput(input.Password) {
		writeInvalidPassword(w, r, "password")
		return
	}
	hash, err := security.HashPassword(input.Password)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "无法加密密码", "Failed to hash password.", err)
		return
	}
	var username string
	var notFound bool
	if err := s.withRequestCommit(r.Context(), func() error {
		err := s.db.QueryRowContext(
			r.Context(),
			`UPDATE users SET password_hash=?, token_version=token_version+1, updated_at=? WHERE id=? RETURNING username`,
			hash, stamp(), id,
		).Scan(&username)
		if errors.Is(err, sql.ErrNoRows) {
			notFound = true
			return nil
		}
		if err != nil {
			return err
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "重置密码失败", "Failed to reset password.", err)
		return
	}
	if notFound {
		problem.WriteCoded(w, r, http.StatusNotFound, "USER_NOT_FOUND", "用户不存在", "User not found.")
		return
	}
	s.auth.RevokeUser(id)
	s.auditRequest(r, "user.reset_password", "", username, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) RevokeUserSessions(w http.ResponseWriter, r *http.Request, id contract.Id) {
	var username string
	var notFound bool
	if err := s.withRequestCommit(r.Context(), func() error {
		err := s.db.QueryRowContext(
			r.Context(),
			`UPDATE users SET token_version=token_version+1, updated_at=? WHERE id=? RETURNING username`,
			stamp(), id,
		).Scan(&username)
		if errors.Is(err, sql.ErrNoRows) {
			notFound = true
			return nil
		}
		if err != nil {
			return err
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "强制下线失败", "Failed to revoke user sessions.", err)
		return
	}
	if notFound {
		problem.WriteCoded(w, r, http.StatusNotFound, "USER_NOT_FOUND", "用户不存在", "User not found.")
		return
	}
	s.auth.RevokeUser(id)
	s.auditRequest(r, "user.revoke_sessions", "", username, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) DeleteUser(w http.ResponseWriter, r *http.Request, id contract.Id) {
	actor := requestPrincipal(r.Context())
	if actor != nil && actor.User != nil && id == actor.User.ID {
		problem.WriteCoded(w, r, http.StatusConflict, "CANNOT_MODIFY_SELF", "不能删除当前登录的管理员账号", "Cannot delete your own administrator account.")
		return
	}
	var (
		notFound    bool
		conflictErr error
		username    string
	)
	if err := s.withRequestCommit(r.Context(), func() error {
		tx, err := s.db.BeginTx(r.Context(), nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		var role string
		var disabled int
		err = tx.QueryRowContext(r.Context(), `SELECT username,role,disabled FROM users WHERE id=?`, id).Scan(&username, &role, &disabled)
		if errors.Is(err, sql.ErrNoRows) {
			notFound = true
			return nil
		}
		if err != nil {
			return err
		}
		if role == "admin" && disabled == 0 {
			var activeAdmins int
			if err := tx.QueryRowContext(r.Context(), `SELECT count(*) FROM users WHERE role='admin' AND disabled=0`).Scan(&activeAdmins); err != nil {
				return err
			}
			if activeAdmins <= 1 {
				conflictErr = problem.NewLocalizedError("LAST_ADMIN_PROTECTED", "", "必须至少保留一个启用的管理员账号", "At least one active administrator account must remain.")
				return nil
			}
		}
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM users WHERE id=?`, id); err != nil {
			return err
		}
		if err := pruneGroupIcons(r.Context(), tx); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		return s.reloadAuthSnapshot()
	}); err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "删除用户失败", "Failed to delete user.", err)
		return
	}
	if notFound {
		problem.WriteCoded(w, r, http.StatusNotFound, "USER_NOT_FOUND", "用户不存在", "User not found.")
		return
	}
	if conflictErr != nil {
		problem.WriteErr(w, r, http.StatusConflict, conflictErr)
		return
	}
	s.auth.RevokeUser(id)
	s.auditRequest(r, "user.delete", "", username, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

// RunResetPasswordCommand resets and unlocks a local user account via CLI from HOPRISM_PASSWORD or stdin.
func RunResetPasswordCommand(cfg config.Config, rawUsername string) error {
	username := normalizeUsername(rawUsername)
	if !validUsername(username) {
		return fmt.Errorf("invalid username %q", rawUsername)
	}
	password := os.Getenv("HOPRISM_PASSWORD")
	info, err := os.Stdin.Stat()
	if password == "" || (err == nil && info.Mode()&os.ModeCharDevice == 0) {
		reader := bufio.NewReader(os.Stdin)
		line, err := reader.ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return err
		}
		if len(line) > 0 {
			password = strings.TrimRight(line, "\r\n")
		}
	}
	if !validPasswordInput(password) {
		return fmt.Errorf("password must be between %d and %d bytes", minPasswordBytes, maxPasswordBytes)
	}
	hash, err := security.HashPassword(password)
	if err != nil {
		return err
	}
	lock, err := fsutil.AcquireProcessLock(filepath.Join(cfg.DataDir, "hoprism.lock"))
	if err != nil {
		return fmt.Errorf("stop the running Hoprism service before resetting passwords: %w", err)
	}
	defer func() { _ = lock.Close() }()
	db, readDB, err := store.OpenPair(cfg.DataFile)
	if err != nil {
		return err
	}
	defer func() { _ = errors.Join(readDB.Close(), db.Close()) }()
	if err := store.Initialize(db); err != nil {
		return err
	}
	res, err := db.Exec(
		`UPDATE users SET password_hash=?, disabled=0, token_version=token_version+1, updated_at=? WHERE username=?`,
		hash, stamp(), username,
	)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return fmt.Errorf("user %q not found", username)
	}
	if _, err := insertAuditLog(db, "cli", "local", "user.reset_password_cli", "", username, "ok", "{}"); err != nil {
		return fmt.Errorf("record audit log: %w", err)
	}
	fmt.Printf("Password reset and account unlocked for %q.\n", username)
	return nil
}
