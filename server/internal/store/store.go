package store

import (
	"database/sql"
	_ "embed"
	"encoding/json"
	"fmt"
	_ "github.com/mattn/go-sqlite3"
	"net/url"
	"path/filepath"
)

//go:embed schema.sql
var schema string

type DB struct{ Writer, Reader *sql.DB }

func Open(path string) (*DB, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	file := (&url.URL{Scheme: "file", Path: path}).String() + "?_foreign_keys=on&_journal_mode=WAL&_synchronous=FULL&_busy_timeout=0"
	w, err := sql.Open("sqlite3", file+"&_txlock=immediate")
	if err != nil {
		return nil, err
	}
	w.SetMaxOpenConns(1)
	tx, err := w.Begin()
	if err != nil {
		w.Close()
		return nil, err
	}
	var version int
	err = tx.QueryRow("pragma user_version").Scan(&version)
	if err == nil {
		switch version {
		case 0:
			_, err = tx.Exec(schema)
		case 1:
		default:
			err = fmt.Errorf("unsupported schema %d", version)
		}
	}
	if err == nil {
		err = tx.Commit()
	} else {
		tx.Rollback()
	}
	if err != nil {
		w.Close()
		return nil, err
	}
	r, err := sql.Open("sqlite3", file+"&_query_only=on&_busy_timeout=1000")
	if err != nil {
		w.Close()
		return nil, err
	}
	r.SetMaxOpenConns(6)
	return &DB{w, r}, nil
}
func (d *DB) Close() { d.Reader.Close(); d.Writer.Close() }

// Fail closed: the writer catches storage failures and stops admissions.
// The only nonfatal absence is an explicit lookup returning no rows.
func Must(err error) {
	if err != nil {
		panic(err)
	}
}
func Found(err error) bool {
	if err == sql.ErrNoRows {
		return false
	}
	Must(err)
	return true
}
func JSON(v any) []byte      { b, err := json.Marshal(v); Must(err); return b }
func Decode(b []byte, v any) { Must(json.Unmarshal(b, v)) }

type Tx struct {
	*sql.Tx
	Now     int64
	effects []func()
}

func (t *Tx) Exec(q string, args ...any) { _, err := t.Tx.Exec(q, args...); Must(err) }
func (t *Tx) Count(q string, args ...any) int {
	var n int
	Must(t.QueryRow(q, args...).Scan(&n))
	return n
}
func (t *Tx) After(f func()) { t.effects = append(t.effects, f) }
func (t *Tx) Publish() {
	for _, f := range t.effects {
		f()
	}
}
