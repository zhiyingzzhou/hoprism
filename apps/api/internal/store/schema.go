package store

import (
	"database/sql"
	"errors"
	"fmt"
)

// CurrentSchemaVersion is the highest SQLite schema user_version supported by this binary.
const CurrentSchemaVersion = 4

// ErrSchemaTooNew indicates the SQLite database was created or upgraded by a newer Hoprism release.
var ErrSchemaTooNew = errors.New("database schema version is newer than this Hoprism release")

// ReadSchemaVersion returns the database's current SQLite PRAGMA user_version.
func ReadSchemaVersion(db *sql.DB) (int, error) {
	if db == nil {
		return 0, errors.New("nil database handle")
	}
	var version int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return 0, err
	}
	return version, nil
}

// Initialize runs forward SQLite schema migrations and seeds the workspace generation token.
func Initialize(db *sql.DB) error {
	if _, err := db.Exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000`); err != nil {
		return err
	}
	version, err := ReadSchemaVersion(db)
	if err != nil {
		return err
	}
	if version > CurrentSchemaVersion {
		return fmt.Errorf("%w (db=%d, supported=%d): restore a pre-upgrade snapshot or upgrade Hoprism", ErrSchemaTooNew, version, CurrentSchemaVersion)
	}
	if version == CurrentSchemaVersion {
		return nil
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if version < 1 {
		if _, err = tx.Exec(`
		CREATE TABLE IF NOT EXISTS backends(id TEXT PRIMARY KEY, input TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, value TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS profiles(
			id TEXT NOT NULL,
			input TEXT NOT NULL,
			summary TEXT NOT NULL,
			config TEXT NOT NULL,
			backend TEXT NOT NULL DEFAULT 'primary',
			PRIMARY KEY(backend, id)
		);
		CREATE TABLE IF NOT EXISTS backups(
			id TEXT NOT NULL,
			time TEXT NOT NULL,
			data BLOB NOT NULL,
			backend TEXT NOT NULL DEFAULT 'primary',
			PRIMARY KEY(backend, id)
		);
		CREATE TABLE IF NOT EXISTS revisions(
			id TEXT PRIMARY KEY,
			backend TEXT NOT NULL,
			time TEXT NOT NULL,
			state TEXT NOT NULL,
			config BLOB NOT NULL,
			choices TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS fake_ip_hosts(host TEXT PRIMARY KEY NOT NULL);
		CREATE TABLE IF NOT EXISTS group_icons(
			digest TEXT NOT NULL PRIMARY KEY CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
			media_type TEXT NOT NULL CHECK(media_type IN ('image/png','image/jpeg','image/gif','image/webp','image/svg+xml')),
			data BLOB NOT NULL CHECK(typeof(data)='blob' AND length(data) BETWEEN 1 AND 32768)
		);
		CREATE TABLE IF NOT EXISTS audit_logs(
			id INTEGER PRIMARY KEY,
			ts TEXT NOT NULL,
			actor TEXT NOT NULL,
			ip TEXT NOT NULL,
			action TEXT NOT NULL,
			backend_id TEXT NOT NULL DEFAULT '',
			target TEXT NOT NULL DEFAULT '',
			result TEXT NOT NULL,
			detail TEXT NOT NULL DEFAULT '{}'
		);
		CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs(ts DESC);
		CREATE INDEX IF NOT EXISTS idx_audit_logs_backend_action ON audit_logs(backend_id, action, id DESC);
		CREATE INDEX IF NOT EXISTS idx_revisions_backend_time ON revisions(backend, time DESC);
		CREATE TABLE IF NOT EXISTS metrics_rollups(
			backend TEXT NOT NULL,
			bucket_ts INTEGER NOT NULL,
			granularity TEXT NOT NULL,
			up_bytes INTEGER NOT NULL,
			down_bytes INTEGER NOT NULL,
			up_checks INTEGER NOT NULL,
			total_checks INTEGER NOT NULL,
			PRIMARY KEY(backend, granularity, bucket_ts)
		);
		INSERT OR IGNORE INTO kv VALUES('panel-generation', json_quote('new-'||lower(hex(randomblob(24)))));
	`); err != nil {
			return err
		}
	}
	if version < 2 {
		if _, err = tx.Exec(`
		CREATE TABLE IF NOT EXISTS geoip_custom(
			id INTEGER PRIMARY KEY CHECK(id=1),
			sha256 TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			ipv4_url TEXT NOT NULL DEFAULT '',
			ipv6_url TEXT NOT NULL DEFAULT '',
			data BLOB NOT NULL CHECK(typeof(data)='blob' AND length(data) BETWEEN 1 AND 8388608)
		);
	`); err != nil {
			return err
		}
	}
	if version < 3 {
		if _, err = tx.Exec(`
		CREATE TABLE IF NOT EXISTS users(
			id TEXT PRIMARY KEY,
			username TEXT NOT NULL UNIQUE,
			display_name TEXT NOT NULL DEFAULT '',
			password_hash TEXT NOT NULL,
			role TEXT NOT NULL CHECK(role IN ('admin','user')),
			backend_scope TEXT NOT NULL DEFAULT 'selected' CHECK(backend_scope IN ('all','selected')),
			default_permission TEXT NOT NULL DEFAULT 'operate' CHECK(default_permission IN ('readonly','operate')),
			disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
			token_version INTEGER NOT NULL DEFAULT 1 CHECK(token_version >= 1),
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			last_login_at TEXT NOT NULL DEFAULT ''
		);
		CREATE TABLE IF NOT EXISTS user_backend_permissions(
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			backend_id TEXT NOT NULL REFERENCES backends(id) ON DELETE CASCADE,
			permission TEXT NOT NULL CHECK(permission IN ('readonly','operate')),
			PRIMARY KEY(user_id, backend_id)
		);
		CREATE INDEX IF NOT EXISTS idx_ubp_backend ON user_backend_permissions(backend_id);
		CREATE TABLE IF NOT EXISTS user_preferences(
			user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			value TEXT NOT NULL CHECK(json_type(value)='object')
		);
	`); err != nil {
			return err
		}
	}
	if version < 4 {
		if _, err = tx.Exec(`CREATE INDEX IF NOT EXISTS idx_metrics_rollups_granularity_ts ON metrics_rollups(granularity, bucket_ts)`); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(fmt.Sprintf(`PRAGMA user_version = %d`, CurrentSchemaVersion)); err != nil {
		return err
	}
	return tx.Commit()
}
