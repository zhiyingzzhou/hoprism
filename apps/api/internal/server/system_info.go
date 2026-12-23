package server

import (
	"context"
	"database/sql"
	"net/http"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/platform/problem"
	"hoprism/internal/security"
	"hoprism/internal/sysinfo"
)

func (s *Server) visibleBackendCount(ctx context.Context, principal *security.Principal) int {
	rows, err := s.reader().QueryContext(ctx, `SELECT id FROM backends`)
	if err != nil {
		return 0
	}
	defer func() { _ = rows.Close() }()
	count := 0
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil && (principal == nil || principal.CanReadBackend(id)) {
			count++
		}
	}
	if rows.Err() != nil {
		return 0
	}
	return count
}

// ReadSystemInfo reports the Hoprism host OS, runtime mode, visible workspace counts, backup freshness, uptime anchor, and panel version.
func (s *Server) ReadSystemInfo(w http.ResponseWriter, r *http.Request) {
	snap := sysinfo.Collect()
	startedAt := s.startedAt
	if startedAt.IsZero() {
		startedAt = time.Now().UTC()
	}

	principal := requestPrincipal(r.Context())
	var backendCount int
	if s.reader() != nil {
		backendCount = s.visibleBackendCount(r.Context(), principal)
	}

	var userCount *int
	if principal.IsAdmin() && s.reader() != nil {
		var count int
		if err := s.reader().QueryRowContext(r.Context(), `SELECT count(*) FROM users`).Scan(&count); err == nil {
			userCount = &count
		}
	}

	var dbSizeBytes int64
	var lastBackupAt *time.Time
	if principal.IsAdmin() {
		dbSizeBytes = s.dbSizeBytes()
		lastBackupAt = s.latestBackupTime(r)
	}

	problem.WriteJSON(w, http.StatusOK, contract.SystemInfo{
		OsInfo:       snap.OSInfo,
		Platform:     snap.Platform,
		Arch:         snap.Arch,
		RuntimeMode:  contract.SystemInfoRuntimeMode(snap.RuntimeMode),
		StartedAt:    startedAt,
		Version:      snap.Version,
		BackendCount: backendCount,
		UserCount:    userCount,
		DbSizeBytes:  dbSizeBytes,
		LastBackupAt: lastBackupAt,
	})
}

func (s *Server) latestBackupTime(r *http.Request) *time.Time {
	var latest time.Time
	consider := func(raw string) {
		if raw == "" {
			return
		}
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			parsed, err = time.Parse(time.RFC3339, raw)
		}
		if err == nil && (latest.IsZero() || parsed.After(latest)) {
			latest = parsed.UTC()
		}
	}

	if s.reader() != nil {
		var raw sql.NullString
		if err := s.reader().QueryRowContext(r.Context(), `SELECT max(time) FROM backups`).Scan(&raw); err == nil && raw.Valid {
			consider(raw.String)
		}
	}
	if snaps, err := s.snapshots(); err == nil && len(snaps) > 0 {
		consider(snaps[0].Time)
	}
	if latest.IsZero() {
		return nil
	}
	return &latest
}
