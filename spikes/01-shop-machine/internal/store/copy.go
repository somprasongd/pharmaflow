package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

// tables lists every table in foreign-key order. Kinds: i integer, s text or uuid, t timestamp, d date, b boolean.
// TestSchemaCovered fails when a migration adds a table or column that is missing here.
type table struct{ name, cols, kinds string }

var tables = []table{
	{"meta", "key,value", "ss"},
	{"staff", "id,name,role", "iss"},
	{"staff_pin", "staff_id,valid_from,hash,salt,hint", "itssi"},
	{"device", "id,code,created_at", "sst"},
	{"product", "id,code,name,generic,strength,unit,price_satang,indication,usage,warning,needs_rx", "isssssisssb"},
	{"lot", "id,product_id,lot_no,exp_date", "iisd"},
	{"stock_balance", "lot_id,qty", "ii"},
	{"sale", "id,device_id,bill_no,total_satang,pay_method,sold_at,received_at,needs_review,approved_by,approval", "sssisttsis"},
	{"sale_line", "sale_id,line_no,product_id,lot_id,qty,price_satang", "siiiii"},
	{"stock_movement", "id,lot_id,qty_delta,type,sale_id,at", "iiisst"},
	{"backorder", "id,sale_id,lot_id,qty", "isii"},
	{"backup_log", "id,at,file,bytes,ok,message", "itsibs"},
}

type TableSum struct {
	Rows  int64  `json:"rows"`
	Hash  string `json:"hash"`
	Cols  string `json:"cols"` // which columns were counted: a later version of the program has more
	Kinds string `json:"kinds"`
}
type Sums map[string]TableSum

// Diff returns the first difference, or "".
func (s Sums) Diff(o Sums) string {
	if len(s) == 0 {
		return "ไม่มียอดให้เทียบ"
	}
	for n := range s {
		if s[n] != o[n] {
			return fmt.Sprintf("%s: %+v / %+v", n, s[n], o[n])
		}
	}
	return ""
}

type reader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

// each streams a table. The checksum XORs row hashes, so it does not depend on row order or collation.
func each(ctx context.Context, q reader, t table, f func([]any) error) (TableSum, error) {
	sum := TableSum{Cols: t.cols, Kinds: t.kinds}
	rows, err := q.QueryContext(ctx, "select "+t.cols+" from "+t.name)
	if err != nil {
		return sum, err
	}
	defer rows.Close()
	raw, ptr := make([]any, len(t.kinds)), make([]any, len(t.kinds))
	for j := range raw {
		ptr[j] = &raw[j]
	}
	var acc [32]byte
	var sb strings.Builder
	for rows.Next() {
		if err := rows.Scan(ptr...); err != nil {
			return sum, err
		}
		out := make([]any, len(raw))
		sb.Reset()
		for j := range raw {
			if out[j], err = canon(t.kinds[j], raw[j]); err != nil {
				return sum, fmt.Errorf("%s column %d: %w", t.name, j, err)
			}
			fmt.Fprintf(&sb, "%T:%v\x1f", out[j], out[j])
		}
		for k, b := range sha256.Sum256([]byte(sb.String())) {
			acc[k] ^= b
		}
		sum.Rows++
		if f != nil {
			if err := f(out); err != nil {
				return sum, err
			}
		}
	}
	sum.Hash = hex.EncodeToString(acc[:12])
	return sum, rows.Err()
}

// snapshot gives a read transaction that sees one moment in time.
func (d *DB) snapshot(ctx context.Context) (*sql.Conn, func(), error) {
	c, err := d.sql.Conn(ctx)
	if err != nil {
		return nil, nil, err
	}
	begin := "begin isolation level repeatable read read only"
	if d.Engine == SQLite {
		begin = "begin deferred"
	}
	if _, err := c.ExecContext(ctx, begin); err != nil {
		c.Close()
		return nil, nil, err
	}
	return c, func() { c.ExecContext(context.Background(), "rollback"); c.Close() }, nil
}

func (d *DB) Sums(ctx context.Context) (Sums, error) {
	want := Sums{}
	for _, t := range tables {
		want[t.name] = TableSum{Cols: t.cols, Kinds: t.kinds}
	}
	return d.SumsLike(ctx, want)
}

var plain = regexp.MustCompile(`^[a-z_,]+$`)

// SumsLike counts the same tables and columns as want, which may come from an older version of the program.
func (d *DB) SumsLike(ctx context.Context, want Sums) (Sums, error) {
	c, done, err := d.snapshot(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	s := Sums{}
	for n, w := range want {
		if !plain.MatchString(n) || !plain.MatchString(w.Cols) { // names come from a file
			return nil, fmt.Errorf("ชื่อตารางผิด %q", n)
		}
		if s[n], err = each(ctx, c, table{n, w.Cols, w.Kinds}, nil); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// SumsWith runs f, normally pg_dump, against the same moment that the sums are taken from.
func (d *DB) SumsWith(ctx context.Context, f func(snapshot string) error) (Sums, error) {
	// An older database may not have every table and column yet: the PostgreSQL version changes before the tables do.
	have, err := d.Columns(ctx)
	if err != nil {
		return nil, err
	}
	var there []table
	for _, t := range tables {
		var cols, kinds []string
		for j, c := range strings.Split(t.cols, ",") {
			if have[t.name+"."+c] {
				cols, kinds = append(cols, c), append(kinds, t.kinds[j:j+1])
			}
		}
		if len(cols) > 0 {
			there = append(there, table{t.name, strings.Join(cols, ","), strings.Join(kinds, "")})
		}
	}
	c, done, err := d.snapshot(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	var id string
	if err := c.QueryRowContext(ctx, "select pg_export_snapshot()").Scan(&id); err != nil {
		return nil, err
	}
	res := make(chan error, 1)
	go func() { res <- f(id) }()
	s := Sums{}
	for _, t := range there {
		if s[t.name], err = each(ctx, c, t, nil); err != nil {
			break
		}
	}
	return s, errors.Join(err, <-res) // the transaction must stay open until f has ended
}

// CopyTo replaces everything in dst with src in one transaction, then reads dst back and compares it.
func (d *DB) CopyTo(ctx context.Context, dst *DB) (Sums, error) {
	src, done, err := d.snapshot(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	var want Sums
	if dst.Engine == Postgres {
		want, err = copyToPostgres(ctx, src, dst)
	} else {
		want, err = copyToSQLite(ctx, src, dst)
	}
	if err != nil {
		return nil, err
	}
	got, err := dst.Sums(ctx)
	if err != nil {
		return nil, err
	}
	if diff := want.Diff(got); diff != "" {
		return nil, fmt.Errorf("ข้อมูลหลังคัดลอกไม่ตรง: %s", diff)
	}
	return want, nil
}

func copyToSQLite(ctx context.Context, src reader, dst *DB) (Sums, error) {
	s := Sums{}
	err := dst.Tx(ctx, func(tx *Tx) error {
		for i := len(tables) - 1; i >= 0; i-- {
			if _, err := tx.Exec(ctx, "delete from "+tables[i].name); err != nil {
				return err
			}
		}
		for i, t := range tables {
			st, err := tx.tx.PrepareContext(ctx, "insert into "+t.name+"("+t.cols+") values(?"+strings.Repeat(",?", len(t.kinds)-1)+")")
			if err != nil {
				return err
			}
			s[t.name], err = each(ctx, src, tables[i], func(v []any) error {
				for j, k := range t.kinds {
					if b, ok := v[j].(bool); ok && k == 'b' { // STRICT tables store booleans as 0/1
						v[j] = 0
						if b {
							v[j] = 1
						}
					}
				}
				_, err := st.ExecContext(ctx, v...)
				return err
			})
			st.Close()
			if err != nil {
				return fmt.Errorf("%s: %w", t.name, err)
			}
		}
		return nil
	})
	return s, err
}

type rowsFrom struct {
	ch  chan []any
	cur []any
	err *error
}

func (r *rowsFrom) Next() bool             { v, ok := <-r.ch; r.cur = v; return ok }
func (r *rowsFrom) Values() ([]any, error) { return r.cur, nil }
func (r *rowsFrom) Err() error             { return *r.err }

func copyToPostgres(ctx context.Context, src reader, dst *DB) (Sums, error) {
	s := Sums{}
	c, err := dst.sql.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	err = c.Raw(func(dc any) error {
		return pgx.BeginFunc(ctx, dc.(*stdlib.Conn).Conn(), func(tx pgx.Tx) error {
			names := make([]string, len(tables))
			for i, t := range tables {
				names[i] = t.name
			}
			if _, err := tx.Exec(ctx, "truncate "+strings.Join(names, ",")); err != nil {
				return err
			}
			for i, t := range tables {
				cctx, cancel := context.WithCancel(ctx)
				var rerr error
				r := &rowsFrom{ch: make(chan []any, 256), err: &rerr}
				var sum TableSum
				go func() {
					defer close(r.ch)
					sum, rerr = each(cctx, src, tables[i], func(v []any) error {
						for j, k := range t.kinds {
							if x, ok := v[j].(string); ok && (k == 't' || k == 'd') {
								layout := time.RFC3339Nano
								if k == 'd' {
									layout = "2006-01-02"
								}
								p, err := time.Parse(layout, x)
								if err != nil {
									return err
								}
								v[j] = p
							}
						}
						select {
						case r.ch <- v:
							return nil
						case <-cctx.Done():
							return cctx.Err()
						}
					})
				}()
				_, err := tx.CopyFrom(ctx, pgx.Identifier{t.name}, strings.Split(t.cols, ","), r)
				cancel()
				for range r.ch { // wait for the reader to finish before sum is used
				}
				if err != nil {
					return fmt.Errorf("%s: %w", t.name, err)
				}
				s[t.name] = sum
				if strings.HasPrefix(t.cols, "id,") && t.kinds[0] == 'i' {
					var seq *string
					if err := tx.QueryRow(ctx, "select pg_get_serial_sequence($1,'id')", t.name).Scan(&seq); err != nil {
						return err
					}
					if seq != nil {
						if _, err := tx.Exec(ctx, "select setval($1::regclass, coalesce((select max(id) from "+t.name+"),0)+1, false)", *seq); err != nil {
							return err
						}
					}
				}
			}
			return nil
		})
	})
	return s, err
}

// VacuumInto writes a compact copy of a live SQLite database.
func (d *DB) VacuumInto(ctx context.Context, path string) error {
	_, err := d.sql.ExecContext(ctx, "vacuum into ?", path)
	return err
}

func (d *DB) IntegrityCheck(ctx context.Context) error {
	var r string
	if err := d.sql.QueryRowContext(ctx, "pragma integrity_check").Scan(&r); err != nil {
		return err
	}
	if r != "ok" {
		return fmt.Errorf("integrity_check: %s", r)
	}
	return nil
}

// Columns returns "table.column" for every application table.
func (d *DB) Columns(ctx context.Context) (map[string]bool, error) {
	q := "select table_name, column_name from information_schema.columns where table_schema='public'"
	if d.Engine == SQLite {
		q = "select m.name, c.name from sqlite_master m, pragma_table_info(m.name) c where m.type='table'"
	}
	rows, err := d.sql.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var t, c string
		if err := rows.Scan(&t, &c); err != nil {
			return nil, err
		}
		if !strings.HasPrefix(t, "goose_") && !strings.HasPrefix(t, "sqlite_") {
			out[t+"."+c] = true
		}
	}
	return out, rows.Err()
}

// CoveredColumns lists "table.column" for everything the copier handles.
func CoveredColumns() map[string]bool {
	out := map[string]bool{}
	for _, t := range tables {
		for _, c := range strings.Split(t.cols, ",") {
			out[t.name+"."+c] = true
		}
	}
	return out
}
