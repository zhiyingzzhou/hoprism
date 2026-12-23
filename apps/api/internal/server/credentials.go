package server

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"hoprism/internal/config"
	"hoprism/internal/platform/fsutil"
	"hoprism/internal/security"
	"hoprism/internal/store"
)

// EncryptCredentials migrates a stopped installation. Each stored value is
// authenticated on retry, including a key file published after a DB commit.
func EncryptCredentials(cfg config.Config) error {
	cipher, err := security.NewCipher(cfg.MasterKey, cfg.MasterKeyFile)
	if err != nil {
		return err
	}
	if !cipher.Enabled() {
		return errors.New("set HOPRISM_MASTER_KEY_FILE or HOPRISM_MASTER_KEY before migrating credentials")
	}
	if _, err := os.Stat(cfg.DataFile); err != nil {
		return err
	}
	lock, err := fsutil.AcquireProcessLock(filepath.Join(cfg.DataDir, "hoprism.lock"))
	if err != nil {
		return err
	}
	defer func() { _ = lock.Close() }()

	db, reader, err := store.OpenPair(cfg.DataFile)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	readerClosed := false
	defer func() {
		if !readerClosed {
			_ = reader.Close()
		}
	}()
	if err := store.Initialize(db); err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`PRAGMA secure_delete=ON`); err != nil {
		return err
	}
	path := filepath.Join(cfg.DataDir, "session.key")
	key, fromFile, err := readSessionKey(tx, path)
	if err != nil {
		return err
	}
	sealed, err := cipher.EncryptExisting(key)
	if err != nil {
		return err
	}
	rows, err := tx.Query(`SELECT 1, id, '$.secret', json_extract(input,'$.secret') FROM backends
		UNION ALL SELECT 0, k, '$.password', json_extract(value,'$.password') FROM kv WHERE k='webdav'
		UNION ALL SELECT 0, k, '$.secret', json_extract(value,'$.secret') FROM kv WHERE k='webhook'
		UNION ALL SELECT 0, k, '$.url', json_extract(value,'$.url') FROM kv WHERE k='webhook'
		UNION ALL SELECT 0, k, '$.Content', json_extract(value,'$.Content') FROM kv WHERE k LIKE 'publication:%' AND json_type(value,'$.Content')='text'
		UNION ALL SELECT 0, k, '$.content', json_extract(value,'$.content') FROM kv WHERE k LIKE 'publication:%' AND json_type(value,'$.content')='text'`)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	type credential struct {
		backend           bool
		id, field, sealed string
	}
	var changes []credential
	for rows.Next() {
		var item credential
		var value *string
		if err := rows.Scan(&item.backend, &item.id, &item.field, &value); err != nil {
			return err
		}
		if value == nil || *value == "" {
			continue
		}
		item.sealed, err = cipher.EncryptExisting(*value)
		if err != nil {
			return err
		}
		if item.sealed != *value {
			changes = append(changes, item)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_ = rows.Close()

	baseRows, err := tx.Query(`SELECT k, value FROM kv WHERE k LIKE 'baseline:%'`)
	if err != nil {
		return err
	}
	defer func() { _ = baseRows.Close() }()
	type kvStringUpdate struct {
		key, raw string
	}
	var baselineChanges []kvStringUpdate
	for baseRows.Next() {
		var k string
		var raw []byte
		if err := baseRows.Scan(&k, &raw); err != nil {
			return err
		}
		var plain string
		if err := json.Unmarshal(raw, &plain); err != nil {
			return err
		}
		if plain == "" {
			continue
		}
		enc, err := cipher.EncryptExisting(plain)
		if err != nil {
			return err
		}
		if enc != plain {
			encoded, _ := json.Marshal(enc)
			baselineChanges = append(baselineChanges, kvStringUpdate{key: k, raw: string(encoded)})
		}
	}
	if err := baseRows.Err(); err != nil {
		return err
	}
	_ = baseRows.Close()

	revRows, err := tx.Query(`SELECT id, config FROM revisions WHERE config != ''`)
	if err != nil {
		return err
	}
	defer func() { _ = revRows.Close() }()
	var revChanges []kvStringUpdate
	for revRows.Next() {
		var id, cfgText string
		if err := revRows.Scan(&id, &cfgText); err != nil {
			return err
		}
		enc, err := cipher.EncryptExisting(cfgText)
		if err != nil {
			return err
		}
		if enc != cfgText {
			revChanges = append(revChanges, kvStringUpdate{key: id, raw: enc})
		}
	}
	if err := revRows.Err(); err != nil {
		return err
	}
	_ = revRows.Close()

	for _, item := range changes {
		if !item.backend {
			_, err = tx.Exec(`UPDATE kv SET value=json_set(value,?,?) WHERE k=?`, item.field, item.sealed, item.id)
		} else {
			_, err = tx.Exec(`UPDATE backends SET input=json_set(input,?,?) WHERE id=?`, item.field, item.sealed, item.id)
		}
		if err != nil {
			return err
		}
	}
	for _, item := range baselineChanges {
		if _, err := tx.Exec(`UPDATE kv SET value=? WHERE k=?`, item.raw, item.key); err != nil {
			return err
		}
	}
	for _, item := range revChanges {
		if _, err := tx.Exec(`UPDATE revisions SET config=? WHERE id=?`, item.raw, item.key); err != nil {
			return err
		}
	}
	if sealed != "" && (!fromFile || sealed != key) {
		if err := fsutil.WriteAtomic(path, []byte(sealed), 0o700, 0o600); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	_ = reader.Close()
	readerClosed = true
	if _, err := db.Exec(`PRAGMA secure_delete=ON; PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		return err
	}
	return nil
}
