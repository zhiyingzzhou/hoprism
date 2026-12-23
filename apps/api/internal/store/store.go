// Package store manages SQLite connections and database schema initialization.
package store

import (
	"database/sql"
	"errors"
	"net/url"
	"path/filepath"
	"strings"

	// Register modernc SQLite driver.
	_ "modernc.org/sqlite"
)

// SQLiteURI builds a file: SQLite URI with optional query parameters.
func SQLiteURI(path, query string) string {
	slash := filepath.ToSlash(path)
	if strings.HasPrefix(slash, "//") {
		rest := strings.TrimPrefix(slash, "//")
		host, sharePath, hasPath := strings.Cut(rest, "/")
		if hasPath && host != "" {
			return (&url.URL{Scheme: "file", Host: host, Path: "/" + sharePath, RawQuery: query}).String()
		}
	}
	if abs, err := filepath.Abs(path); err == nil {
		slash = filepath.ToSlash(abs)
	}
	if !strings.HasPrefix(slash, "/") {
		slash = "/" + slash
	}
	return (&url.URL{Scheme: "file", Path: slash, RawQuery: query}).String()
}

// OpenPair opens the single-writer SQLite handle and a bounded read-only WAL pool.
func OpenPair(dataFile string) (writeDB *sql.DB, readDB *sql.DB, err error) {
	writeQuery := "_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=temp_store(MEMORY)&_pragma=cache_size(-4000)"
	writeDB, err = sql.Open("sqlite", SQLiteURI(dataFile, writeQuery))
	if err != nil {
		return nil, nil, err
	}
	writeDB.SetMaxOpenConns(1)
	writeDB.SetMaxIdleConns(1)
	if err = writeDB.Ping(); err != nil {
		_ = writeDB.Close()
		return nil, nil, err
	}
	if _, err = writeDB.Exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-4000`); err != nil {
		_ = writeDB.Close()
		return nil, nil, err
	}
	readDB, err = sql.Open("sqlite", SQLiteURI(dataFile, "mode=ro&_pragma=busy_timeout(5000)&_pragma=query_only(1)&_pragma=temp_store(MEMORY)&_pragma=cache_size(-2000)"))
	if err != nil {
		_ = writeDB.Close()
		return nil, nil, err
	}
	readDB.SetMaxOpenConns(4)
	readDB.SetMaxIdleConns(2)
	if err = readDB.Ping(); err != nil {
		_ = errors.Join(readDB.Close(), writeDB.Close())
		return nil, nil, err
	}
	return writeDB, readDB, nil
}
