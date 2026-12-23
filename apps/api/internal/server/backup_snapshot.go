package server

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/dae"
	"hoprism/internal/geoip"
	"hoprism/internal/platform/fsutil"
	"hoprism/internal/platform/problem"
	"hoprism/internal/security"
	"hoprism/internal/store"
	"hoprism/internal/subscription"
)

func cleanStaleSnapshotFiles(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	stale := time.Now().Add(-24 * time.Hour)
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, ".hoprism-snapshot-") && !strings.HasPrefix(name, ".hoprism-upload-") && !strings.HasPrefix(name, ".hoprism-export-") {
			continue
		}
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() && info.ModTime().Before(stale) {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
}

func snapshotName(id string) string { return "hoprism-" + id + ".sqlite" }

func (s *Server) snapshots() ([]contract.BackupInfo, error) {
	entries, err := os.ReadDir(s.cfg.BackupDir)
	if errors.Is(err, os.ErrNotExist) {
		return []contract.BackupInfo{}, nil
	}
	if err != nil {
		return nil, err
	}
	result := []contract.BackupInfo{}
	for _, entry := range entries {
		id := strings.TrimSuffix(strings.TrimPrefix(entry.Name(), "hoprism-"), ".sqlite")
		if !snapshotID.MatchString(id) || snapshotName(id) != entry.Name() || !entry.Type().IsRegular() {
			continue
		}
		info, err := entry.Info()
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		result = append(result, contract.BackupInfo{Id: id, Time: info.ModTime().UTC().Format(time.RFC3339Nano), Size: int(info.Size())})
	}
	sort.Slice(result, func(left, right int) bool {
		first, _ := time.Parse(time.RFC3339Nano, result[left].Time)
		second, _ := time.Parse(time.RFC3339Nano, result[right].Time)
		return first.After(second)
	})
	return result, nil
}

func (s *Server) openSnapshot(id string) (*os.File, error) {
	if !snapshotID.MatchString(id) {
		return nil, os.ErrNotExist
	}
	targetPath := filepath.Join(s.cfg.BackupDir, snapshotName(id))
	info, err := os.Lstat(targetPath)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, os.ErrNotExist
	}
	file, err := os.OpenInRoot(s.cfg.BackupDir, snapshotName(id))
	if err != nil {
		return nil, err
	}
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		_ = file.Close()
		return nil, os.ErrNotExist
	}
	return file, nil
}

func snapshotHeader(file *os.File) error {
	_, err := snapshotHeaderVersion(file)
	return err
}

func snapshotHeaderVersion(file *os.File) (uint32, error) {
	info, err := file.Stat()
	if err != nil {
		return 0, err
	}
	if info.Size() > maxPanelSnapshot {
		return 0, errSnapshotLarge
	}
	var header [100]byte
	if _, err := file.ReadAt(header[:], 0); err != nil || string(header[:16]) != "SQLite format 3\x00" || binary.BigEndian.Uint32(header[68:]) != snapshotApplicationID {
		return 0, errSnapshotInvalid
	}
	ver := binary.BigEndian.Uint32(header[60:])
	if ver != snapshotVersion {
		return 0, errSnapshotInvalid
	}
	pageSize := int64(binary.BigEndian.Uint16(header[16:]))
	if pageSize == 1 {
		pageSize = 65536
	}
	if pageSize*int64(binary.BigEndian.Uint32(header[28:])) != info.Size() {
		return 0, errSnapshotInvalid
	}
	return ver, nil
}

var snapshotUserIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func validSnapshotUserID(id string) bool {
	return snapshotUserIDPattern.MatchString(id)
}

func snapshotSchema(ctx context.Context, tx *sql.Tx, schema string, allowedTables []string) ([]string, []string, error) {
	// #nosec G202 -- schema is one of the two fixed attachment names.
	rows, err := tx.QueryContext(ctx, `SELECT type,name,tbl_name,coalesce(sql,'') FROM `+schema+`.sqlite_schema ORDER BY type,name`)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	var tablesList, indexesList []string
	tables := 0
	for rows.Next() {
		var kind, name, table, definition string
		if err := rows.Scan(&kind, &name, &table, &definition); err != nil {
			return nil, nil, err
		}
		if !slices.Contains(allowedTables, table) || (kind != "table" && kind != "index") {
			return nil, nil, errSnapshotInvalid
		}
		normalized := strings.Join(strings.Fields(strings.ToLower(strings.ReplaceAll(definition, `"`, ""))), "")
		entry := kind + "\x00" + name + "\x00" + table + "\x00" + normalized
		if kind == "table" {
			tables++
			tablesList = append(tablesList, entry)
		} else {
			indexesList = append(indexesList, entry)
		}
	}
	if tables != len(allowedTables) {
		return nil, nil, errSnapshotInvalid
	}
	return tablesList, indexesList, rows.Err()
}

func (s *Server) inspectSnapshot(ctx context.Context, database *sql.DB, file *os.File, restore bool) error {
	if _, err := snapshotHeaderVersion(file); err != nil {
		return err
	}
	conn, err := database.Conn(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	if _, err = conn.ExecContext(ctx, `PRAGMA trusted_schema=OFF`); err != nil {
		return err
	}
	if _, err = conn.ExecContext(ctx, `ATTACH DATABASE ? AS snapshot`, store.SQLiteURI(file.Name(), "mode=ro&immutable=1&_pragma=trusted_schema(0)")); err != nil {
		return errSnapshotInvalid
	}
	defer func() {
		if _, err := conn.ExecContext(context.Background(), `DETACH DATABASE snapshot`); err != nil {
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	expectedTables, expectedIndexes, err := snapshotSchema(ctx, tx, "main", snapshotTables)
	if err != nil {
		return err
	}
	foundTables, foundIndexes, err := snapshotSchema(ctx, tx, "snapshot", snapshotTables)
	if err != nil || !slices.Equal(expectedTables, foundTables) {
		return errSnapshotInvalid
	}
	// Restore copies rows into main tables only; allow older snapshots that lack additive secondary indexes.
	for _, idx := range foundIndexes {
		if !slices.Contains(expectedIndexes, idx) {
			return errSnapshotInvalid
		}
	}
	var integrity string
	if err = tx.QueryRowContext(ctx, `PRAGMA snapshot.integrity_check(1)`).Scan(&integrity); err != nil || integrity != "ok" {
		return errSnapshotInvalid
	}
	if err := checkSnapshotForeignKeys(ctx, tx); err != nil {
		return err
	}
	var valid bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM snapshot.kv WHERE k='workspace-seeded' AND value='true')
		AND EXISTS(SELECT 1 FROM snapshot.kv WHERE k='trusted-hosts' AND json_type(value)='array')
		AND NOT EXISTS(SELECT 1 FROM snapshot.user_preferences WHERE length(CAST(value AS BLOB)) > ? OR json_type(value) IS NOT 'object')
		AND NOT EXISTS(SELECT 1 FROM snapshot.backends WHERE id IS NULL OR json_type(input) IS NOT 'object' OR json_type(input,'$.url') IS NOT 'text')
		AND NOT EXISTS(SELECT 1 FROM snapshot.profiles WHERE json_type(input) IS NOT 'object' OR json_type(summary) IS NOT 'object' OR json_type(config) IS NOT 'object')
		AND NOT EXISTS(SELECT 1 FROM snapshot.revisions WHERE json_type(state) IS NOT 'object' OR NOT json_valid(choices))`, settingsLimit).Scan(&valid)
	if err != nil || !valid {
		return errSnapshotInvalid
	}
	if err := validateSnapshotIcons(ctx, tx); err != nil {
		return errSnapshotInvalid
	}
	if err := validateSnapshotGeoIP(ctx, tx); err != nil {
		return errSnapshotInvalid
	}
	floor, err := s.validateSnapshotCredentials(ctx, tx)
	if err != nil {
		return errSnapshotInvalid
	}
	if !restore {
		return nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT id FROM main.backends UNION SELECT id FROM snapshot.backends`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	var affected []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		affected = append(affected, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	deleteOrder := []string{"user_backend_permissions", "user_preferences", "users", "backends", "audit_logs", "backups", "fake_ip_hosts", "geoip_custom", "group_icons", "kv", "metrics_rollups", "profiles", "revisions"}
	for _, table := range deleteOrder {
		// #nosec G202 -- only the application-owned snapshot table allowlist is used.
		if _, err = tx.ExecContext(ctx, `DELETE FROM main.`+table); err != nil {
			return err
		}
	}
	insertOrder := []string{"backends", "users", "user_backend_permissions", "user_preferences", "audit_logs", "backups", "fake_ip_hosts", "geoip_custom", "group_icons", "kv", "metrics_rollups", "profiles", "revisions"}
	for _, table := range insertOrder {
		// #nosec G202 -- only the application-owned snapshot table allowlist is used.
		if _, err = tx.ExecContext(ctx, `INSERT INTO main.`+table+` SELECT * FROM snapshot.`+table); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM main.kv WHERE k IN ('pending','auth-session-secret',?); UPDATE main.backends SET input=json_set(input,'$.sourceVersion',lower(hex(randomblob(24))),'$.metricsEpoch',lower(hex(randomblob(24)))); INSERT OR REPLACE INTO main.kv VALUES('panel-generation',json_quote(lower(hex(randomblob(24)))))`, geoIPMetaKey); err != nil {
		return err
	}
	if err = s.auth.AdvanceEpoch(floor, func(epoch uint64) error {
		encoded, _ := json.Marshal(epoch)
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO kv VALUES('auth-session-epoch',?)`, encoded); err != nil {
			return err
		}
		return tx.Commit()
	}); err != nil {
		return err
	}
	if err = s.reloadAuthSnapshot(); err != nil {
		for _, id := range affected {
			s.streams.Remove(id)
			dae.Auth.Drop(id)
		}
		return err
	}
	for _, id := range affected {
		s.streams.Remove(id)
		dae.Auth.Drop(id)
	}
	return nil
}

var validSnapshotBackendID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

func (s *Server) validateSnapshotCredentials(ctx context.Context, tx *sql.Tx) (uint64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,input FROM snapshot.backends`)
	if err != nil {
		return 0, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		var data []byte
		var input storedBackend
		if rows.Scan(&id, &data) != nil || !validSnapshotBackendID.MatchString(id) || json.Unmarshal(data, &input) != nil || !validController(input.BackendInput) {
			return 0, errSnapshotInvalid
		}
		if _, err := s.decodeConnection(id, input); err != nil {
			return 0, err
		}
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	userRows, err := tx.QueryContext(ctx, `SELECT id,username,password_hash,role,backend_scope,default_permission,disabled,token_version FROM snapshot.users`)
	if err != nil {
		return 0, err
	}
	defer func() { _ = userRows.Close() }()
	userCount := 0
	activeAdmins := 0
	for userRows.Next() {
		var id, username, hash, role, scope, defPerm string
		var disabled int
		var tokenVer uint64
		if userRows.Scan(&id, &username, &hash, &role, &scope, &defPerm, &disabled, &tokenVer) != nil {
			return 0, errSnapshotInvalid
		}
		if !validSnapshotUserID(id) || !validUsername(username) || !security.ValidPasswordHash(hash) || tokenVer == 0 {
			return 0, errSnapshotInvalid
		}
		if (role != "admin" && role != "user") || (scope != "all" && scope != "selected") || (defPerm != "readonly" && defPerm != "operate") || (disabled != 0 && disabled != 1) {
			return 0, errSnapshotInvalid
		}
		userCount++
		if role == "admin" && disabled == 0 {
			activeAdmins++
		}
	}
	if err := userRows.Err(); err != nil {
		return 0, err
	}
	if userCount > 0 && activeAdmins == 0 {
		return 0, errSnapshotInvalid
	}
	var epoch uint64
	var hook storedWebhook
	var dav contract.WebdavSettings
	var trusted []string
	for key, dest := range map[string]any{"webhook": &hook, "webdav": &dav, "auth-session-epoch": &epoch, "trusted-hosts": &trusted} {
		var raw []byte
		err := tx.QueryRowContext(ctx, `SELECT value FROM snapshot.kv WHERE k=?`, key).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) || json.Unmarshal(raw, dest) != nil || epoch == ^uint64(0) {
			return 0, errSnapshotInvalid
		}
	}
	if _, err := subscription.NormalizeHosts(trusted); err != nil {
		return 0, errSnapshotInvalid
	}
	fakeRows, err := tx.QueryContext(ctx, `SELECT host FROM snapshot.fake_ip_hosts`)
	if err != nil {
		return 0, err
	}
	defer func() { _ = fakeRows.Close() }()
	var fakeHosts []string
	for fakeRows.Next() {
		var host string
		if fakeRows.Scan(&host) != nil {
			return 0, errSnapshotInvalid
		}
		fakeHosts = append(fakeHosts, host)
	}
	if err := fakeRows.Err(); err != nil {
		return 0, err
	}
	if _, err := subscription.NormalizeHosts(fakeHosts); err != nil {
		return 0, errSnapshotInvalid
	}
	if s.cipher != nil {
		for _, value := range []string{hook.URL, hook.Secret, ptr(dav.Password)} {
			if value != "" {
				if _, err := s.cipher.DecryptString(value); err != nil {
					return 0, err
				}
			}
		}
		baseRows, err := tx.QueryContext(ctx, `SELECT value FROM snapshot.kv WHERE k LIKE 'baseline:%'`)
		if err != nil {
			return 0, err
		}
		defer func() { _ = baseRows.Close() }()
		for baseRows.Next() {
			var raw []byte
			var textVal string
			if baseRows.Scan(&raw) != nil || json.Unmarshal(raw, &textVal) != nil {
				return 0, errSnapshotInvalid
			}
			if textVal != "" {
				if _, err := s.cipher.DecryptString(textVal); err != nil {
					return 0, err
				}
			}
		}
		if err := baseRows.Err(); err != nil {
			return 0, err
		}
		pubRows, err := tx.QueryContext(ctx, `SELECT value FROM snapshot.kv WHERE k LIKE 'publication:%'`)
		if err != nil {
			return 0, err
		}
		defer func() { _ = pubRows.Close() }()
		for pubRows.Next() {
			var raw []byte
			var pub confirmedPublication
			if pubRows.Scan(&raw) != nil || json.Unmarshal(raw, &pub) != nil {
				return 0, errSnapshotInvalid
			}
			if pub.Content != "" {
				if _, err := s.cipher.DecryptString(pub.Content); err != nil {
					return 0, err
				}
			}
		}
		if err := pubRows.Err(); err != nil {
			return 0, err
		}
		revRows, err := tx.QueryContext(ctx, `SELECT config FROM snapshot.revisions WHERE config != ''`)
		if err != nil {
			return 0, err
		}
		defer func() { _ = revRows.Close() }()
		for revRows.Next() {
			var cfgText string
			if revRows.Scan(&cfgText) != nil {
				return 0, errSnapshotInvalid
			}
			if _, err := s.cipher.DecryptString(cfgText); err != nil {
				return 0, err
			}
		}
		if err := revRows.Err(); err != nil {
			return 0, err
		}
	}
	return epoch, nil
}

func validateSnapshotGeoIP(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `SELECT sha256, data FROM snapshot.geoip_custom`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	count := 0
	for rows.Next() {
		count++
		if count > 1 {
			return errSnapshotInvalid
		}
		var digest string
		var data []byte
		if err := rows.Scan(&digest, &data); err != nil {
			return err
		}
		if len(data) == 0 || len(data) > maxGeoIPUploadBytes || geoip.SHA256Hex(data) != digest {
			return errSnapshotInvalid
		}
		if _, err := geoip.LoadGzip(data); err != nil {
			return errSnapshotInvalid
		}
	}
	return rows.Err()
}

func checkSnapshotForeignKeys(ctx context.Context, tx *sql.Tx) error {
	fkRows, err := tx.QueryContext(ctx, `PRAGMA snapshot.foreign_key_check`)
	if err != nil {
		return errSnapshotInvalid
	}
	defer func() { _ = fkRows.Close() }()
	if fkRows.Next() || fkRows.Err() != nil {
		return errSnapshotInvalid
	}
	return nil
}

func readSnapshotPreferences(ctx context.Context, tx *sql.Tx) ([]string, error) {
	prefRows, err := tx.QueryContext(ctx, `SELECT value FROM snapshot.user_preferences`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = prefRows.Close() }()
	var allSettings []string
	for prefRows.Next() {
		var settings string
		if err := prefRows.Scan(&settings); err != nil {
			return nil, err
		}
		allSettings = append(allSettings, settings)
	}
	if err := prefRows.Err(); err != nil {
		return nil, err
	}
	return allSettings, nil
}

func validateSnapshotIcons(ctx context.Context, tx *sql.Tx) error {
	allSettings, err := readSnapshotPreferences(ctx, tx)
	if err != nil {
		return err
	}
	for _, settings := range allSettings {
		if err := validateGroupIconReferences(ctx, tx, "snapshot", settings); err != nil {
			return err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT digest, media_type, data FROM snapshot.group_icons`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var digest, mediaType string
		var data []byte
		if err := rows.Scan(&digest, &mediaType, &data); err != nil {
			return err
		}
		if groupIconDigest(data) != digest || groupIconType(data) != mediaType {
			return errSnapshotInvalid
		}
	}
	return rows.Err()
}

func (s *Server) saveSnapshot(ctx context.Context, source io.Reader, now time.Time, automatic bool) (contract.BackupInfo, error) {
	items, err := s.snapshots()
	if err != nil {
		return contract.BackupInfo{}, err
	}
	manual := 0
	var autos []string
	for _, item := range items {
		if strings.HasPrefix(item.Id, "auto-") {
			autos = append(autos, item.Id)
		} else {
			manual++
		}
	}
	if !automatic && manual >= 25 {
		return contract.BackupInfo{}, errBackupFull
	}
	if err := os.MkdirAll(s.cfg.BackupDir, 0o700); err != nil {
		return contract.BackupInfo{}, err
	}
	reader, err := sql.Open("sqlite", store.SQLiteURI(s.cfg.DataFile, "mode=ro&_pragma=trusted_schema(0)&_pragma=busy_timeout(5000)"))
	if err != nil {
		return contract.BackupInfo{}, err
	}
	defer func() { _ = reader.Close() }()
	file, err := os.CreateTemp(s.cfg.BackupDir, ".hoprism-snapshot-*")
	if err != nil {
		return contract.BackupInfo{}, err
	}
	defer func() {
		_ = file.Close()
		_ = os.Remove(file.Name())
	}()
	if source != nil {
		size, copyErr := io.Copy(file, io.LimitReader(source, maxPanelSnapshot+1))
		if copyErr != nil {
			return contract.BackupInfo{}, copyErr
		}
		if size > maxPanelSnapshot {
			return contract.BackupInfo{}, errSnapshotLarge
		}
	} else {
		if s.rollup != nil && s.rollup.hasPending() {
			if err := s.flushRollupsLocked(ctx, now, false); err != nil {
				return contract.BackupInfo{}, err
			}
		}
		if _, err = reader.ExecContext(ctx, `VACUUM INTO ?`, file.Name()); err != nil {
			return contract.BackupInfo{}, err
		}
		snapshot, err := sql.Open("sqlite", store.SQLiteURI(file.Name(), "mode=rw&_pragma=trusted_schema(0)"))
		if err != nil {
			return contract.BackupInfo{}, err
		}
		_, err = snapshot.ExecContext(ctx, fmt.Sprintf(`PRAGMA secure_delete=ON; DELETE FROM kv WHERE k='auth-session-secret'; PRAGMA application_id=%d; PRAGMA user_version=%d`, snapshotApplicationID, snapshotVersion))
		if err := errors.Join(err, snapshot.Close()); err != nil {
			return contract.BackupInfo{}, err
		}
	}
	if err = s.inspectSnapshot(ctx, reader, file, false); err != nil {
		return contract.BackupInfo{}, err
	}
	prefix := "panel-"
	if automatic {
		prefix = "auto-"
	}
	id := prefix + key()
	if err = os.Chtimes(file.Name(), now, now); err != nil {
		return contract.BackupInfo{}, err
	}
	if err := file.Sync(); err != nil {
		return contract.BackupInfo{}, err
	}
	info, err := file.Stat()
	if err != nil {
		return contract.BackupInfo{}, err
	}
	if err = file.Close(); err != nil {
		return contract.BackupInfo{}, err
	}
	if err = os.Rename(file.Name(), filepath.Join(s.cfg.BackupDir, snapshotName(id))); err != nil {
		return contract.BackupInfo{}, err
	}
	saved := contract.BackupInfo{Id: id, Time: now.UTC().Format(time.RFC3339Nano), Size: int(info.Size())}
	if err := fsutil.SyncDir(s.cfg.BackupDir); err != nil {
		return saved, err
	}
	if automatic && len(autos) >= 20 {
		for _, expired := range autos[19:] {
			if err := os.Remove(filepath.Join(s.cfg.BackupDir, snapshotName(expired))); err != nil && !errors.Is(err, os.ErrNotExist) {
				return saved, err
			}
		}
		return saved, fsutil.SyncDir(s.cfg.BackupDir)
	}
	return saved, nil
}

type snapshotLimitReader struct {
	r         io.Reader
	remaining int64
	exceeded  bool
}

func (l *snapshotLimitReader) Read(p []byte) (int, error) {
	if l.remaining <= 0 {
		var extra [1]byte
		n, err := l.r.Read(extra[:])
		if n > 0 {
			l.exceeded = true
			return 0, errSnapshotLarge
		}
		if err != nil {
			return 0, err
		}
		return 0, io.EOF
	}
	if int64(len(p)) > l.remaining {
		p = p[:l.remaining]
	}
	n, err := l.r.Read(p)
	l.remaining -= int64(n)
	return n, err
}

func snapshotFailure(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, os.ErrNotExist):
		problem.WriteCoded(w, r, http.StatusNotFound, "SNAPSHOT_NOT_FOUND", "面板快照不存在", "Panel snapshot not found")
	case errors.Is(err, errSnapshotInvalid):
		problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
	case errors.Is(err, errSnapshotLarge):
		problem.WriteErr(w, r, http.StatusRequestEntityTooLarge, err)
	case errors.Is(err, errBackupFull):
		problem.WriteErr(w, r, http.StatusConflict, err)
	default:
		var loc *problem.LocalizedError
		if errors.As(err, &loc) {
			problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
			return
		}
		problem.WriteLocalizedError(
			w,
			r,
			http.StatusInternalServerError,
			"面板快照操作失败，请检查面板数据卷、备份目录的可用空间和权限",
			"Panel snapshot operation failed; check data volume and backup directory permissions and free space",
			err,
		)
	}
}

func (s *Server) ListPanelSnapshots(w http.ResponseWriter, r *http.Request) {
	items, err := s.snapshots()
	if err != nil {
		snapshotFailure(w, r, err)
		return
	}
	problem.WriteJSON(w, http.StatusOK, items)
}

func (s *Server) MakePanelSnapshot(w http.ResponseWriter, r *http.Request, params contract.MakePanelSnapshotParams) {
	if !problem.CheckLength(w, r, "passphrase", ptr(params.XHoprismSnapshotPassphrase), 512) {
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(15 * time.Minute))
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(15 * time.Minute))
	var source io.Reader
	var cleanup func()
	if problem.HasBody(r) || r.Header.Get("Content-Type") != "" {
		typeName, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if typeName != "application/octet-stream" {
			problem.WriteCoded(
				w,
				r,
				http.StatusUnsupportedMediaType,
				"UNSUPPORTED_MEDIA_TYPE",
				"请上传完整的 Hoprism .sqlite 或加密 .hprm 快照",
				"Upload a valid Hoprism .sqlite or encrypted .hprm snapshot",
			)
			return
		}
		const encOverhead = 1 << 20
		if r.ContentLength > maxPanelSnapshot && ptr(params.XHoprismSnapshotPassphrase) == "" {
			snapshotFailure(w, r, errSnapshotLarge)
			return
		}
		if r.ContentLength > maxPanelSnapshot+encOverhead {
			snapshotFailure(w, r, errSnapshotLarge)
			return
		}
		if err := os.MkdirAll(s.cfg.BackupDir, 0o700); err != nil {
			snapshotFailure(w, r, err)
			return
		}
		var head [8]byte
		n, err := io.ReadFull(r.Body, head[:])
		if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
			snapshotFailure(w, r, err)
			return
		}
		if n == len(head) && security.IsEncryptedSnapshot(head[:]) {
			if s.snapshotCryptoSlots != nil {
				select {
				case s.snapshotCryptoSlots <- struct{}{}:
					defer func() { <-s.snapshotCryptoSlots }()
				case <-r.Context().Done():
					snapshotFailure(w, r, r.Context().Err())
					return
				}
			}
			tmpFile, err := os.CreateTemp(s.cfg.BackupDir, ".hoprism-upload-*")
			if err != nil {
				snapshotFailure(w, r, err)
				return
			}
			cleanup = func() {
				_ = tmpFile.Close()
				_ = os.Remove(tmpFile.Name())
			}
			limited := &snapshotLimitReader{r: r.Body, remaining: maxPanelSnapshot + encOverhead - int64(n)}
			streamSrc := io.MultiReader(bytes.NewReader(head[:n]), limited)
			if err := security.DecryptSnapshotStream(tmpFile, streamSrc, ptr(params.XHoprismSnapshotPassphrase), maxPanelSnapshot); err != nil {
				cleanup()
				if limited.exceeded || errors.Is(err, errSnapshotLarge) {
					snapshotFailure(w, r, errSnapshotLarge)
					return
				}
				problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
				return
			}
			if _, err := tmpFile.Seek(0, io.SeekStart); err != nil {
				cleanup()
				snapshotFailure(w, r, err)
				return
			}
			source = tmpFile
		} else {
			if r.ContentLength > maxPanelSnapshot {
				snapshotFailure(w, r, errSnapshotLarge)
				return
			}
			tmp, err := os.CreateTemp(s.cfg.BackupDir, ".hoprism-upload-*")
			if err != nil {
				snapshotFailure(w, r, err)
				return
			}
			defer func() { _ = tmp.Close(); _ = os.Remove(tmp.Name()) }()
			count, err := io.Copy(tmp, io.LimitReader(io.MultiReader(bytes.NewReader(head[:n]), r.Body), maxPanelSnapshot+1))
			if err != nil {
				snapshotFailure(w, r, err)
				return
			}
			if count > maxPanelSnapshot {
				snapshotFailure(w, r, errSnapshotLarge)
				return
			}
			source = io.NewSectionReader(tmp, 0, count)
		}
	}
	if cleanup != nil {
		defer cleanup()
	}
	var info contract.BackupInfo
	err := s.withRequestCommit(r.Context(), func() error {
		s.snapshotMu.Lock()
		defer s.snapshotMu.Unlock()
		var err error
		info, err = s.saveSnapshot(r.Context(), source, time.Now(), false)
		if err == nil {
			s.recordAudit(r, "snapshot.create", "", info.Id, "ok", "{}")
		}
		return err
	})
	if err != nil {
		snapshotFailure(w, r, err)
		return
	}
	problem.WriteJSON(w, http.StatusCreated, info)
}

// Old snapshots may predate external session keys. Never modify the stored
// backup while preparing an export, including a passphrase-protected one.
func sanitizedSnapshot(ctx context.Context, original *os.File) (*os.File, error) {
	db, err := sql.Open("sqlite", store.SQLiteURI(original.Name(), "mode=ro&immutable=1&_pragma=trusted_schema(0)"))
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	var legacy bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM kv WHERE k='auth-session-secret')`).Scan(&legacy); err != nil || !legacy {
		return original, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(original.Name()), ".hoprism-export-*")
	if err != nil {
		return nil, err
	}
	if _, err = io.Copy(tmp, io.NewSectionReader(original, 0, maxPanelSnapshot)); err == nil {
		var writable *sql.DB
		writable, err = sql.Open("sqlite", store.SQLiteURI(tmp.Name(), "mode=rw&_pragma=trusted_schema(0)"))
		if err == nil {
			_, err = writable.ExecContext(ctx, `PRAGMA secure_delete=ON; DELETE FROM kv WHERE k='auth-session-secret'; VACUUM`)
			err = errors.Join(err, writable.Close())
		}
	}
	if err == nil {
		_, err = tmp.Seek(0, io.SeekStart)
	}
	if err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
		return nil, err
	}
	return tmp, nil
}

func (s *Server) snapshotForExport(ctx context.Context, id string) (*os.File, func(), error) {
	s.snapshotMu.Lock()
	original, err := s.openSnapshot(id)
	s.snapshotMu.Unlock()
	if err != nil {
		return nil, nil, err
	}
	if err = snapshotHeader(original); err != nil {
		_ = original.Close()
		return nil, nil, err
	}
	// Release snapshotMu before copying/sanitizing so large exports never block snapshot listing or deletes.
	file, err := sanitizedSnapshot(ctx, original)
	if err != nil || file != original {
		_ = original.Close()
	}
	if err != nil {
		return nil, nil, err
	}
	return file, func() {
		_ = file.Close()
		if file != original {
			_ = os.Remove(file.Name())
		}
	}, nil
}

func (s *Server) ExportPanelSnapshot(w http.ResponseWriter, r *http.Request, id string, params contract.ExportPanelSnapshotParams) {
	if !problem.CheckLength(w, r, "passphrase", ptr(params.XHoprismSnapshotPassphrase), 512) {
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(15 * time.Minute))
	file, cleanup, err := s.snapshotForExport(r.Context(), id)
	if err != nil {
		snapshotFailure(w, r, err)
		return
	}
	defer cleanup()
	if passphrase := ptr(params.XHoprismSnapshotPassphrase); passphrase != "" {
		stat, statErr := file.Stat()
		if statErr != nil {
			snapshotFailure(w, r, statErr)
			return
		}
		if stat.Size() > maxPanelSnapshot {
			snapshotFailure(w, r, errSnapshotLarge)
			return
		}
		if s.snapshotCryptoSlots != nil {
			select {
			case s.snapshotCryptoSlots <- struct{}{}:
				defer func() { <-s.snapshotCryptoSlots }()
			case <-r.Context().Done():
				snapshotFailure(w, r, r.Context().Err())
				return
			}
		}
		if mkErr := os.MkdirAll(s.cfg.BackupDir, 0o700); mkErr != nil {
			snapshotFailure(w, r, mkErr)
			return
		}
		encFile, err := os.CreateTemp(s.cfg.BackupDir, ".hoprism-export-*")
		if err != nil {
			snapshotFailure(w, r, err)
			return
		}
		defer func() {
			_ = encFile.Close()
			_ = os.Remove(encFile.Name())
		}()
		if err := security.EncryptSnapshotStream(encFile, file, passphrase, maxPanelSnapshot); err != nil {
			problem.WriteErr(w, r, http.StatusUnprocessableEntity, err)
			return
		}
		if _, err := encFile.Seek(0, io.SeekStart); err != nil {
			snapshotFailure(w, r, err)
			return
		}
		name := "hoprism-" + id + ".hprm"
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
		http.ServeContent(w, r, name, time.Time{}, encFile)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="`+snapshotName(id)+`"`)
	http.ServeContent(w, r, snapshotName(id), time.Time{}, file)
}

func (s *Server) DeletePanelSnapshot(w http.ResponseWriter, r *http.Request, id string) {
	s.snapshotMu.Lock()
	defer s.snapshotMu.Unlock()
	file, err := s.openSnapshot(id)
	if err == nil {
		err = errors.Join(file.Close(), os.Remove(file.Name()))
	}
	if err != nil {
		snapshotFailure(w, r, err)
		return
	}
	s.recordAudit(r, "snapshot.delete", "", id, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}

func (s *Server) RestorePanelSnapshot(w http.ResponseWriter, r *http.Request, id string) {
	file, err := s.openSnapshot(id)
	if err == nil {
		defer func() { _ = file.Close() }()
		err = s.inspectSnapshot(r.Context(), s.db, file, true)
	}
	if err != nil {
		snapshotFailure(w, r, err)
		return
	}
	if s.rollup != nil {
		if syncErr := s.syncRollupEpochs(true); syncErr != nil {
			s.rollup.flushMu.Lock()
			s.rollup.syncIdentitiesLocked(nil, nil, true)
			s.rollup.flushMu.Unlock()
		}
	}
	s.reloadGeoIPAfterRestore()
	s.notifyLogCollector()
	s.recordAudit(r, "snapshot.restore", "", id, "ok", "{}")
	problem.WriteJSON(w, http.StatusNoContent, nil)
}
