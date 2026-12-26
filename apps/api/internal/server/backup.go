package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/platform/problem"
	"hoprism/internal/store"
)

const (
	archiveFormat         = "hoprism-backup/v1"
	vergeLibraryFormat    = "verge-profile-library/v1"
	maxVergeFiles         = 2048*6 + 8
	maxVergeIndex         = 1 << 20
	maxPanelSnapshot      = 256 << 20
	snapshotApplicationID = 0x4850524d
	snapshotVersion       = 5
)

var (
	profileID          = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	davSuffix          = regexp.MustCompile(`^[0-9a-f]{48}\.json$`)
	snapshotID         = regexp.MustCompile(`^(panel|auto)-[0-9a-f]{48}$`)
	errBackupFull      = problem.NewLocalizedError("BACKUP_FULL", "", "最多保留 25 个手动备份，请先删除不需要的备份", "Maximum of 25 manual backups reached; delete unneeded backups first.")
	errBackupSize      = problem.NewLocalizedError("BACKUP_TOO_LARGE", "", "备份超过 8 MiB", "Backup exceeds 8 MiB size limit.")
	errSnapshotInvalid = problem.NewLocalizedError("SNAPSHOT_INVALID", "", "不是本版本支持的完整 Hoprism 快照，或文件已损坏；原数据未更改", "Not a supported Hoprism snapshot archive, or the file is corrupted; existing data is unchanged.")
	errSnapshotLarge   = problem.NewLocalizedError("SNAPSHOT_TOO_LARGE", "", "完整面板快照超过 256 MiB，请改用停机整卷备份", "Full panel snapshot exceeds 256 MiB; use an offline volume backup instead.")
	snapshotTables     = []string{"audit_logs", "backends", "backups", "fake_ip_hosts", "geoip_custom", "group_icons", "kv", "metrics_rollups", "profiles", "revisions", "user_backend_permissions", "user_preferences", "users"}
)

func (s *Server) archive() (contract.Archive, error) {
	archive := contract.Archive{
		Format:   archiveFormat,
		Profiles: map[string]contract.ProfileInput{},
		Settings: contract.Preferences{},
		State:    s.state(s.instanceID()),
	}
	var err error
	if archive.Enhancements, err = s.enhancements(); err != nil {
		return archive, err
	}
	var order []string
	if err = s.getKV(s.libraryKey("profile-order"), &order); err == nil {
		archive.Settings["profileOrder"] = order
	} else if !errors.Is(err, sql.ErrNoRows) {
		return archive, err
	}
	rows, err := s.db.Query(`SELECT id,input FROM profiles WHERE backend=?`, s.instanceID())
	if err != nil {
		return archive, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		var raw []byte
		var profile contract.ProfileInput
		if err = rows.Scan(&id, &raw); err != nil {
			return archive, err
		}
		if err = json.Unmarshal(raw, &profile); err != nil {
			return archive, err
		}
		archive.Profiles[id] = profile
	}
	if _, ok := archive.Profiles[archive.State.Profile]; !ok {
		archive.State = contract.State{Hops: []contract.Hop{}}
	}
	return archive, rows.Err()
}

func validateArchive(archive contract.Archive) error {
	if (archive.Format != archiveFormat && archive.Format != vergeLibraryFormat) || archive.Profiles == nil || len(archive.Profiles) > 2048 {
		return problem.NewLocalizedError("INVALID_BACKUP_ARCHIVE", "", "不是有效的面板本地备份", "Not a valid local panel backup.")
	}
	if _, _, err := parseOverrideMapping(archive.Enhancements.Merge, "override"); err != nil {
		return err
	}
	for id, profile := range archive.Profiles {
		if !profileID.MatchString(id) {
			return problem.NewLocalizedError("INVALID_BACKUP_PROFILE_ID", "", "备份含有无效订阅标识", "Backup contains an invalid profile ID.")
		}
		if _, _, err := parseOverrideMapping(profile.Override, "override"); err != nil {
			return err
		}
	}
	if archive.State.Profile != "" {
		if _, ok := archive.Profiles[archive.State.Profile]; !ok {
			return problem.NewLocalizedError("MISSING_ACTIVE_BACKUP_PROFILE", "", "找不到备份中的活动订阅", "Active profile referenced by backup is missing.")
		}
	}
	raw, _ := json.Marshal(archive.Settings)
	if len(raw) > 65536 {
		return problem.NewLocalizedError("BACKUP_SETTINGS_TOO_LARGE", "", "偏好设置过大", "Preferences payload in backup is too large.")
	}
	return nil
}

func (s *Server) MakeBackup(w http.ResponseWriter, r *http.Request, backend string, _ contract.MakeBackupParams) {
	s = s.forBackend(backend)
	var archive contract.Archive
	var err error
	if problem.HasBody(r) {
		if !problem.DecodeJSON(w, r, &archive, maxInput) {
			return
		}
	} else {
		err = s.withRequestCommit(r.Context(), func() error {
			var readErr error
			archive, readErr = s.archive()
			return readErr
		})
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
			return
		}
		if err != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "备份读取失败", "Failed to read backup archive.", err)
			return
		}
	}
	if err = validateArchive(archive); err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	s.saveImportedBackup(w, r, archive)
}

func (s *Server) saveImportedBackup(w http.ResponseWriter, r *http.Request, archive contract.Archive) {
	var info contract.BackupInfo
	err := s.withRequestCommit(r.Context(), func() error {
		var saveErr error
		info, saveErr = s.storeBackup(archive, time.Now())
		return saveErr
	})
	switch {
	case errors.Is(err, errBackupFull) || problem.IsConflict(err):
		problem.WriteErr(w, r, http.StatusConflict, err)
	case errors.Is(err, errBackupSize):
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
	case err != nil:
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "备份保存失败", "Failed to save backup archive.", err)
	default:
		problem.WriteJSON(w, http.StatusCreated, info)
	}
}

func (s *Server) storeBackup(archive contract.Archive, now time.Time) (contract.BackupInfo, error) {
	raw, err := json.Marshal(archive)
	if err != nil || len(raw) > maxInput {
		return contract.BackupInfo{}, errBackupSize
	}
	info := contract.BackupInfo{Id: key(), Time: now.UTC().Format(time.RFC3339Nano), Size: len(raw)}
	if archive.Format == vergeLibraryFormat {
		info.Id = "verge-" + info.Id
		library := true
		info.ProfilesOnly = &library
	}
	result, err := s.db.Exec(
		`INSERT INTO backups(id,time,data,backend) SELECT ?1,?2,?3,?4 WHERE (SELECT count(*) FROM backups WHERE backend=?4 AND id NOT LIKE 'auto-%') < 25`,
		info.Id, info.Time, raw, s.instanceID(),
	)
	if err != nil {
		return info, err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		err = errBackupFull
	}
	return info, err
}

func (s *Server) autoBackup(now time.Time, changed bool) error {
	s.snapshotMu.Lock()
	defer s.snapshotMu.Unlock()
	var settings struct {
		Schedule bool  `json:"enable_auto_backup_schedule"`
		Interval int   `json:"auto_backup_interval_hours"`
		Change   *bool `json:"auto_backup_on_change"`
	}
	var rawSettings []byte
	err := s.reader().QueryRow(`SELECT value FROM kv WHERE k='auto-backup-settings'`).Scan(&rawSettings)
	if errors.Is(err, sql.ErrNoRows) {
		err = s.reader().QueryRow(`SELECT up.value FROM user_preferences up JOIN users u ON u.id = up.user_id WHERE u.role='admin' AND u.disabled=0 ORDER BY u.created_at ASC LIMIT 1`).Scan(&rawSettings)
	}
	if err == nil {
		err = json.Unmarshal(rawSettings, &settings)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if (changed && settings.Change != nil && !*settings.Change) || (!changed && !settings.Schedule) {
		return nil
	}
	var last int64
	err = s.getKV("auto-backup-clock", &last)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if !changed && last == 0 {
		_, err = s.db.Exec(`INSERT OR REPLACE INTO kv VALUES('auto-backup-clock',?)`, now.Unix())
		return err
	}
	if settings.Interval == 0 {
		settings.Interval = 24
	}
	minimum := time.Hour * time.Duration(max(1, min(168, settings.Interval)))
	if changed {
		minimum = time.Minute
	}
	if last != 0 && now.Sub(time.Unix(last, 0)) < minimum {
		return nil
	}
	saved, saveErr := s.saveSnapshot(context.Background(), nil, now, true)
	if saved.Id == "" {
		return saveErr
	}
	// A failure after rename must not trigger a fresh snapshot on every tick.
	_, err = s.db.Exec(`INSERT OR REPLACE INTO kv VALUES('auto-backup-clock',?)`, now.Unix())
	return errors.Join(saveErr, err)
}

func (s *Server) ListBackups(w http.ResponseWriter, r *http.Request, backend string, _ contract.ListBackupsParams) {
	rows, err := s.reader().Query(`SELECT id,time,length(data) FROM backups WHERE backend=? ORDER BY time DESC`, backend)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取备份失败", "Failed to list backups.", err)
		return
	}
	defer func() { _ = rows.Close() }()
	items := []contract.BackupInfo{}
	for rows.Next() {
		var item contract.BackupInfo
		if err = rows.Scan(&item.Id, &item.Time, &item.Size); err != nil {
			problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取备份失败", "Failed to list backups.", err)
			return
		}
		if strings.HasPrefix(item.Id, "verge-") {
			library := true
			item.ProfilesOnly = &library
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "读取备份失败", "Failed to list backups.", err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, items)
}

func (s *Server) getArchive(id string) (contract.Archive, error) {
	var archive contract.Archive
	var raw []byte
	err := s.reader().QueryRow(`SELECT data FROM backups WHERE backend=? AND id=?`, s.instanceID(), id).Scan(&raw)
	if err == nil {
		err = json.Unmarshal(raw, &archive)
	}
	return archive, err
}

func (s *Server) ExportBackup(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.ExportBackupParams) {
	archive, err := s.forBackend(backend).getArchive(id)
	if err != nil {
		problem.WriteCoded(w, r, http.StatusNotFound, "BACKUP_NOT_FOUND", "备份不存在", "Backup not found.")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	problem.WriteJSON(w, http.StatusOK, archive)
}

func (s *Server) DeleteBackup(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.DeleteBackupParams) {
	result, err := s.db.Exec(`DELETE FROM backups WHERE backend=? AND id=?`, backend, id)
	if err != nil {
		problem.WriteLocalizedError(w, r, http.StatusInternalServerError, "删除失败", "Failed to delete backup.", err)
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		problem.WriteCoded(w, r, http.StatusNotFound, "BACKUP_NOT_FOUND", "备份不存在", "Backup not found.")
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) restoreArchive(ctx context.Context, archive contract.Archive) error {
	return s.stageArchive(ctx, archive, false)
}

func (s *Server) stageArchive(ctx context.Context, archive contract.Archive, enhancementsOnly bool) error {
	if err := validateArchive(archive); err != nil {
		return err
	}
	memory, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return err
	}
	defer func() { _ = memory.Close() }()
	memory.SetMaxOpenConns(1)
	if err = store.Initialize(memory); err != nil {
		return err
	}
	enhance, _ := json.Marshal(archive.Enhancements)
	if _, err = memory.Exec(`INSERT INTO kv VALUES(?,?)`, s.libraryKey("profile-enhancements"), enhance); err != nil {
		return err
	}
	stage := &Server{
		db:          memory,
		instance:    s.instanceID(),
		scriptSlots: s.scriptSlots,
	}
	via := "offline"
	if enhancementsOnly {
		via = "configured"
	}
	entries := make([]profileRecord, 0, len(archive.Profiles))
	var existingSummaries map[string][]byte
	if enhancementsOnly {
		existingSummaries = make(map[string][]byte, len(archive.Profiles))
		if err := s.withRequestCommit(ctx, func() error {
			rows, queryErr := s.db.QueryContext(ctx, `SELECT id, summary FROM profiles WHERE backend=?`, s.instanceID())
			if queryErr != nil {
				return queryErr
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var pid string
				var raw []byte
				if scanErr := rows.Scan(&pid, &raw); scanErr != nil {
					return scanErr
				}
				existingSummaries[pid] = append([]byte(nil), raw...)
			}
			return rows.Err()
		}); err != nil {
			return err
		}
	}
	for id, input := range archive.Profiles {
		entry, _, err := stage.prepareProfile(ctx, id, input, false, via, s, nil)
		if err != nil {
			return err
		}
		if enhancementsOnly {
			var previous contract.Profile
			var current storedProfile
			summary, ok := existingSummaries[id]
			if !ok {
				return sql.ErrNoRows
			}
			if err = json.Unmarshal(summary, &previous); err != nil {
				return err
			}
			if err = json.Unmarshal(entry.summary, &current); err != nil {
				return err
			}
			previous.Nodes, previous.Groups = current.Nodes, current.Groups
			current.Profile = previous
			entry.summary, err = json.Marshal(current)
			if err != nil {
				return err
			}
		}
		entries = append(entries, entry)
	}
	commit := func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM profiles WHERE backend=?`, s.instanceID()); err != nil {
			return err
		}
		for _, entry := range entries {
			if err := entry.store(ctx, tx); err != nil {
				return err
			}
		}
		if !enhancementsOnly {
			order, err := json.Marshal(archive.Settings["profileOrder"])
			var ids []string
			if err != nil || json.Unmarshal(order, &ids) != nil {
				return problem.NewLocalizedError("INVALID_BACKUP_ORDER", "", "备份中的订阅顺序无效", "Profile order inside backup is invalid.")
			}
			if ids == nil {
				order = []byte("[]")
			}
			if _, err = tx.Exec(`INSERT OR REPLACE INTO kv VALUES(?,?)`, s.libraryKey("profile-order"), order); err != nil {
				return err
			}
		}
		_, err := tx.Exec(`INSERT OR REPLACE INTO kv VALUES(?,?)`, s.libraryKey("profile-enhancements"), enhance)
		return err
	}
	if enhancementsOnly {
		s.applyMu.Lock()
		defer s.applyMu.Unlock()
	}
	return s.withRequestCommit(ctx, func() error {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		if err = commit(tx); err != nil {
			return err
		}
		return tx.Commit()
	})
}

func (s *Server) RestoreBackup(w http.ResponseWriter, r *http.Request, backend, id string, _ contract.RestoreBackupParams) {
	s = s.forBackend(backend)

	var archive contract.Archive
	err := s.withRequestCommit(r.Context(), func() error {
		var readErr error
		archive, readErr = s.getArchive(id)
		return readErr
	})
	if err != nil {
		if problem.IsConflict(err) {
			problem.WriteErr(w, r, http.StatusConflict, err)
		} else {
			problem.WriteCoded(w, r, http.StatusNotFound, "BACKUP_NOT_FOUND", "备份不存在", "Backup not found.")
		}
		return
	}
	if err = s.restoreArchive(r.Context(), archive); err != nil {
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
		return
	}
	problem.WriteJSON(w, http.StatusNoContent, nil)
}
