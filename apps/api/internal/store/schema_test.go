package store

import (
	"errors"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestInitializeRejectsNewerSchemaVersion(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "future.db")
	writeDB, readDB, err := OpenPair(dbPath)
	if err != nil {
		t.Fatalf("OpenPair: %v", err)
	}
	defer func() {
		_ = readDB.Close()
		_ = writeDB.Close()
	}()

	if err := Initialize(writeDB); err != nil {
		t.Fatalf("Initialize current schema: %v", err)
	}
	ver, err := ReadSchemaVersion(writeDB)
	if err != nil || ver != CurrentSchemaVersion {
		t.Fatalf("ReadSchemaVersion = (%d, %v), want %d", ver, err, CurrentSchemaVersion)
	}

	if ver != 4 {
		t.Fatalf("CurrentSchemaVersion = %d, want 4", ver)
	}
	var idxName string
	if err := writeDB.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_metrics_rollups_granularity_ts'`).Scan(&idxName); err != nil || idxName != "idx_metrics_rollups_granularity_ts" {
		t.Fatalf("missing index idx_metrics_rollups_granularity_ts: err=%v", err)
	}
	for _, table := range []string{"users", "user_backend_permissions", "user_preferences"} {
		var name string
		if err := writeDB.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&name); err != nil || name != table {
			t.Fatalf("missing table %s: err=%v", table, err)
		}
	}

	if _, err := writeDB.Exec(`PRAGMA user_version = 99`); err != nil {
		t.Fatalf("set future schema version: %v", err)
	}
	if err := Initialize(writeDB); !errors.Is(err, ErrSchemaTooNew) {
		t.Fatalf("Initialize on future schema = %v, want ErrSchemaTooNew", err)
	}
}

func TestSQLiteURINormalizesRelativeAndWindowsPaths(t *testing.T) {
	rel := SQLiteURI("hoprism.db", "mode=ro")
	if !strings.HasPrefix(rel, "file:///") || !strings.HasSuffix(rel, "/hoprism.db?mode=ro") {
		t.Fatalf("unexpected relative SQLiteURI: %s", rel)
	}
	if runtime.GOOS != "windows" {
		unc := SQLiteURI("//server/share/hoprism.db", "mode=ro")
		if unc != "file://server/share/hoprism.db?mode=ro" {
			t.Fatalf("unexpected UNC SQLiteURI: %s", unc)
		}
	}
}
