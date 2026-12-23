// Package store hides which database is in use. Queries are written once with $1 parameters;
// only locking, migrations and bulk copy differ between SQLite and PostgreSQL.
package store

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/base64"
	"fmt"
	"io/fs"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing/fstest"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"
)

//go:embed migrations
var migrations embed.FS

const (
	SQLite   = "sqlite"
	Postgres = "postgres"
)

type DB struct {
	sql    *sql.DB
	Engine string
	write  sync.Mutex // SQLite has one writer; queueing here is fairer than busy_timeout
}

type Tx struct {
	tx *sql.Tx
	e  string
}

var param = regexp.MustCompile(`\$(\d+)`)

func rebind(engine, q string) string {
	if engine == SQLite {
		return param.ReplaceAllString(q, "?$1")
	}
	return q
}

func OpenSQLite(ctx context.Context, path string) (*DB, error) {
	dsn := "file:" + strings.NewReplacer("?", "%3f", "#", "%23").Replace(filepath.ToSlash(path)) +
		"?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)&_pragma=foreign_keys(1)&_txlock=immediate"
	d, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	d.SetMaxOpenConns(8)
	return ready(ctx, &DB{sql: d, Engine: SQLite})
}

// OpenPostgres opens a database and brings its tables up to date.
func OpenPostgres(ctx context.Context, url string, port func() int) (*DB, error) {
	d, err := OpenRaw(ctx, url, port)
	if err != nil {
		return nil, err
	}
	return ready(ctx, d)
}

// OpenRaw connects to url and changes nothing. When port is given it is asked again for every new connection.
func OpenRaw(ctx context.Context, url string, port func() int) (*DB, error) {
	pc, err := pgx.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	d := stdlib.OpenDB(*pc, stdlib.OptionBeforeConnect(func(_ context.Context, c *pgx.ConnConfig) error {
		if port != nil {
			c.Port = uint16(port())
		}
		return nil
	}))
	d.SetMaxOpenConns(8)
	d.SetMaxIdleConns(8)
	return &DB{sql: d, Engine: Postgres}, nil
}

// extra holds migrations of the "next version" test build.
var extra = map[string]string{}

func (d *DB) migrations() (*goose.Provider, error) {
	sub, err := fs.Sub(migrations, "migrations/"+d.Engine)
	if err != nil {
		return nil, err
	}
	if len(extra) > 0 {
		m := fstest.MapFS{}
		for n, s := range extra {
			m[n] = &fstest.MapFile{Data: []byte(s)}
		}
		names, _ := fs.Glob(sub, "*.sql")
		for _, n := range names {
			b, _ := fs.ReadFile(sub, n)
			m[n] = &fstest.MapFile{Data: b}
		}
		sub = m
	}
	dialect := goose.DialectPostgres
	if d.Engine == SQLite {
		dialect = goose.DialectSQLite3
	}
	return goose.NewProvider(dialect, d.sql, sub)
}

// Versions returns the version of the tables and the version this program needs.
func (d *DB) Versions(ctx context.Context) (have, want int64, err error) {
	p, err := d.migrations()
	if err != nil {
		return 0, 0, err
	}
	return p.GetVersions(ctx)
}

func (d *DB) Ready(ctx context.Context) error {
	_, err := ready(ctx, d)
	return err
}

func ready(ctx context.Context, d *DB) (*DB, error) {
	fail := func(err error) (*DB, error) { d.sql.Close(); return nil, err }
	p, err := d.migrations()
	if err != nil {
		return fail(err)
	}
	if _, err := p.Up(ctx); err != nil {
		return fail(err)
	}
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return fail(err)
	}
	for k, v := range map[string]string{"epoch": uuid.NewString(), "device_seq": "0", "claimed": "0", "approval_key": base64.StdEncoding.EncodeToString(key.Bytes())} {
		if _, err := d.Exec(ctx, "insert into meta(key,value) values($1,$2) on conflict (key) do nothing", k, v); err != nil {
			return fail(err)
		}
	}
	return d, nil
}

func (d *DB) Close() error                   { return d.sql.Close() }
func (d *DB) Ping(ctx context.Context) error { return d.sql.PingContext(ctx) }
func (d *DB) QueryRow(ctx context.Context, q string, a ...any) *sql.Row {
	return d.sql.QueryRowContext(ctx, rebind(d.Engine, q), a...)
}
func (d *DB) Query(ctx context.Context, q string, a ...any) (*sql.Rows, error) {
	return d.sql.QueryContext(ctx, rebind(d.Engine, q), a...)
}
func (d *DB) Exec(ctx context.Context, q string, a ...any) (int64, error) {
	if d.Engine == SQLite {
		d.write.Lock()
		defer d.write.Unlock()
	}
	r, err := d.sql.ExecContext(ctx, rebind(d.Engine, q), a...)
	if err != nil {
		return 0, err
	}
	return r.RowsAffected()
}

// Tx runs f in one write transaction.
func (d *DB) Tx(ctx context.Context, f func(*Tx) error) error {
	if d.Engine == SQLite {
		d.write.Lock()
		defer d.write.Unlock()
	}
	tx, err := d.sql.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := f(&Tx{tx, d.Engine}); err != nil {
		return err
	}
	return tx.Commit()
}

func (t *Tx) QueryRow(ctx context.Context, q string, a ...any) *sql.Row {
	return t.tx.QueryRowContext(ctx, rebind(t.e, q), a...)
}
func (t *Tx) Exec(ctx context.Context, q string, a ...any) (int64, error) {
	r, err := t.tx.ExecContext(ctx, rebind(t.e, q), a...)
	if err != nil {
		return 0, err
	}
	return r.RowsAffected()
}

// LockQty reads the balance of one lot and keeps other sales away from it until commit.
// SQLite already holds the write lock, because every transaction starts with BEGIN IMMEDIATE.
func (t *Tx) LockQty(ctx context.Context, lot int) (qty int, err error) {
	q := "select qty from stock_balance where lot_id=$1"
	if t.e == Postgres {
		q += " for update"
	}
	err = t.QueryRow(ctx, q, lot).Scan(&qty)
	return
}

const timeLayout = "2006-01-02T15:04:05.000000Z"

// Time formats a timestamp so that both engines store the same microsecond.
func Time(t time.Time) string { return t.UTC().Truncate(time.Microsecond).Format(timeLayout) }

// canon turns a value from either driver into one text form, used for copying and for checksums.
func canon(kind byte, v any) (any, error) {
	if v == nil {
		return nil, nil
	}
	switch kind {
	case 't', 'd':
		layout := timeLayout
		if kind == 'd' {
			layout = "2006-01-02"
		}
		switch x := v.(type) {
		case time.Time:
			return x.UTC().Format(layout), nil
		case string:
			return x, nil
		}
	case 'i':
		if x, ok := v.(int64); ok {
			return x, nil
		}
	case 'b':
		switch x := v.(type) {
		case bool:
			return x, nil
		case int64:
			return x != 0, nil
		}
	case 's':
		switch x := v.(type) {
		case string:
			return x, nil
		case []byte:
			return string(x), nil
		case [16]byte:
			return uuid.UUID(x).String(), nil
		}
	}
	return nil, fmt.Errorf("unexpected %T for kind %c", v, kind)
}
