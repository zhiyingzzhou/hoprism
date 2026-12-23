// Package store manages SQLite connections and database schema initialization.
package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

	"modernc.org/sqlite"
)

var (
	hookOnce      sync.Once
	writerSeqByID sync.Map // map[string]*atomic.Uint64
)

const writerSeqParam = "_hoprism_wseq"

func ensureWriterHook() {
	hookOnce.Do(func() {
		sqlite.RegisterConnectionHook(func(conn sqlite.ExecQuerierContext, dsn string) error {
			_, rawQuery, ok := strings.Cut(dsn, "?")
			if !ok {
				return nil
			}
			query, err := url.ParseQuery(rawQuery)
			if err != nil {
				return err
			}
			token := query.Get(writerSeqParam)
			if token == "" {
				return nil
			}
			val, ok := writerSeqByID.Load(token)
			if !ok {
				return nil
			}
			seq := val.(*atomic.Uint64)
			if hr, ok := conn.(sqlite.HookRegisterer); ok {
				hr.RegisterCommitHook(func() int32 {
					seq.Add(1)
					return 0
				})
				hr.RegisterRollbackHook(func() {
					seq.Add(1)
				})
			}
			return nil
		})
	})
}

func newHookToken() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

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
	writeDB, readDB, _, err = OpenPairWithSeq(dataFile)
	return writeDB, readDB, err
}

// OpenPairWithSeq opens the single-writer SQLite handle and a bounded read-only WAL pool,
// returning a monotonic write sequence counter incremented on every committed or rolled-back
// write transaction (including raw SQL executed directly against writeDB).
func OpenPairWithSeq(dataFile string) (writeDB *sql.DB, readDB *sql.DB, writeSeq *atomic.Uint64, err error) {
	ensureWriterHook()
	writeSeq = new(atomic.Uint64)
	writeSeq.Store(1)
	token := newHookToken()
	writerSeqByID.Store(token, writeSeq)

	writeQuery := "_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=temp_store(FILE)&_pragma=cache_size(-2000)&" + writerSeqParam + "=" + token
	writeDB, err = sql.Open("sqlite", SQLiteURI(dataFile, writeQuery))
	if err != nil {
		writerSeqByID.Delete(token)
		return nil, nil, nil, err
	}
	writeDB.SetMaxOpenConns(1)
	writeDB.SetMaxIdleConns(1)
	if err = writeDB.Ping(); err != nil {
		_ = writeDB.Close()
		writerSeqByID.Delete(token)
		return nil, nil, nil, err
	}
	if _, err = writeDB.Exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA temp_store=FILE; PRAGMA cache_size=-2000`); err != nil {
		_ = writeDB.Close()
		writerSeqByID.Delete(token)
		return nil, nil, nil, err
	}
	readDB, err = sql.Open("sqlite", SQLiteURI(dataFile, "mode=ro&_pragma=busy_timeout(5000)&_pragma=query_only(1)&_pragma=temp_store(FILE)&_pragma=cache_size(-1000)"))
	if err != nil {
		_ = writeDB.Close()
		writerSeqByID.Delete(token)
		return nil, nil, nil, err
	}
	readDB.SetMaxOpenConns(4)
	readDB.SetMaxIdleConns(4)
	if err = readDB.Ping(); err != nil {
		_ = errors.Join(readDB.Close(), writeDB.Close())
		writerSeqByID.Delete(token)
		return nil, nil, nil, err
	}
	return writeDB, readDB, writeSeq, nil
}
