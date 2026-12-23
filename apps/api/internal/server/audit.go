package server

import (
	"database/sql"
	"net/http"
	"strings"

	"hoprism/internal/contract"
	"hoprism/internal/platform/logging"
	"hoprism/internal/platform/problem"
)

const (
	maxAuditRows     = 5000
	auditPruneEveryN = 128
)

type sqlExecer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

func insertAuditLog(exec sqlExecer, actor, ip, action, backendID, target, result, detail string) (sql.Result, error) {
	if strings.TrimSpace(detail) == "" {
		detail = "{}"
	}
	return exec.Exec(
		`INSERT INTO audit_logs(ts,actor,ip,action,backend_id,target,result,detail) VALUES(?,?,?,?,?,?,?,?)`,
		stamp(), actor, ip, action, backendID, target, result, detail,
	)
}

func (s *Server) recordAudit(r *http.Request, action, backendID, target, result, detail string) {
	if s == nil || s.db == nil {
		return
	}
	actor := "system"
	ip := ""
	if r != nil {
		actor = requestActor(r.Context())
		if s.auth != nil {
			ip = s.auth.ClientIP(r)
		} else {
			ip = r.RemoteAddr
		}
	}
	res, err := insertAuditLog(s.db, actor, ip, action, backendID, target, result, detail)
	if err != nil {
		logging.Logger().Error("failed to record audit log", "action", action, "error", logging.RedactError(err))
		return
	}
	if lastID, idErr := res.LastInsertId(); idErr == nil && lastID > maxAuditRows && lastID%auditPruneEveryN == 0 {
		_, _ = s.db.Exec(`DELETE FROM audit_logs WHERE id <= ?`, lastID-maxAuditRows)
	} else if idErr != nil {
		_, _ = s.db.Exec(
			`DELETE FROM audit_logs WHERE id <= COALESCE((SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1 OFFSET ?), 0)`,
			maxAuditRows-1,
		)
	}
}

func (s *Server) ListAuditLogs(w http.ResponseWriter, r *http.Request, params contract.ListAuditLogsParams) {
	limit := 50
	if params.Limit != nil {
		if *params.Limit <= 0 || *params.Limit > 200 {
			problem.WriteFieldCoded(w, r, http.StatusBadRequest, "limit", "INVALID_PARAM", "limit 参数必须在 1 到 200 之间。", "limit must be between 1 and 200.")
			return
		}
		limit = *params.Limit
	}
	query := `SELECT id,ts,actor,ip,action,backend_id,target,result,detail FROM audit_logs WHERE 1=1`
	var args []any
	if params.BackendId != nil && *params.BackendId != "" {
		query += ` AND backend_id=?`
		args = append(args, *params.BackendId)
	}
	if params.Action != nil && *params.Action != "" {
		query += ` AND action=?`
		args = append(args, *params.Action)
	}
	if params.Result != nil {
		switch *params.Result {
		case "ok", "error", "denied", "rate_limited", "failed", "up-to-date":
			query += ` AND result=?`
			args = append(args, *params.Result)
		default:
			problem.WriteFieldCoded(w, r, http.StatusBadRequest, "result", "INVALID_PARAM", "无效的审计结果", "Invalid audit result.")
			return
		}
	}
	if params.BeforeId != nil {
		if *params.BeforeId <= 0 {
			problem.WriteFieldCoded(w, r, http.StatusBadRequest, "beforeId", "INVALID_PARAM", "beforeId 参数必须大于 0。", "beforeId must be greater than 0.")
			return
		}
		query += ` AND id<?`
		args = append(args, *params.BeforeId)
	}
	query += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.reader().QueryContext(r.Context(), query, args...)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取审计日志失败", "Failed to read audit logs.", err)
		return
	}
	defer func() { _ = rows.Close() }()

	entries := []contract.AuditLogEntry{}
	for rows.Next() {
		var item contract.AuditLogEntry
		if err := rows.Scan(&item.Id, &item.Ts, &item.Actor, &item.Ip, &item.Action, &item.BackendId, &item.Target, &item.Result, &item.Detail); err != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "审计日志数据异常", "Corrupted audit log entry.", err)
			return
		}
		entries = append(entries, item)
	}
	if err := rows.Err(); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "审计日志未能完整读取", "Incomplete audit log read.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, entries)
}

// auditRequest is for staged handlers outside the lifecycle lock.
func (s *Server) auditRequest(r *http.Request, action, backendID, target, result, detail string) {
	_ = s.withRequestCommit(r.Context(), func() error {
		s.recordAudit(r, action, backendID, target, result, detail)
		return nil
	})
}
