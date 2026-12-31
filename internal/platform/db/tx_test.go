package db_test

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Shops 1 and 2 belong to one legal entity, shop 3 to another. The table has the policies that every
// table of a shop gets (docs/design/12-api-design.md section 9).
const shops = `
insert into org.organization (name) values ('group');
insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'), (2, 'three');
create table stock.box (shop_id bigint not null references org.shop, id bigint not null, qty bigint not null, primary key (shop_id, id));
alter table stock.box enable row level security;
create policy see on stock.box for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.box for insert with check (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy change on stock.box for update using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
create policy remove on stock.box for delete using (shop_id = org.shop() and shop_id = any ((select org.shops())::bigint[]));
grant select, insert, update, delete on stock.box to pharmaflow_app;
insert into stock.box values (1, 1, 0), (1, 2, 0), (2, 1, 0), (3, 1, 0);`

var one, two, three = db.Actor{Shop: 1, Staff: 7}, db.Actor{Shop: 2, Staff: 7}, db.Actor{Shop: 3, Job: "expiry"}

func setup(t *testing.T) (*db.DB, dbtest.DB) {
	d := dbtest.New(t)
	exec(t, d.Owner, shops)
	return db.New(d.App), d
}

func exec(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), sql); err != nil {
		t.Fatal(err)
	}
}

func list(t *testing.T, on interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, sql string) []string {
	t.Helper()
	rows, err := on.Query(t.Context(), sql)
	if err != nil {
		t.Fatal(err)
	}
	found, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return found
}

func code(err error) string {
	if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
		return pg.Code
	}
	return ""
}

func add(shop, id int64) func(context.Context, *db.Tx) error {
	return func(ctx context.Context, tx *db.Tx) error {
		_, err := tx.Exec(ctx, "insert into stock.box values ($1, $2, 0)", shop, id)
		return err
	}
}

const boxes = "select shop_id || '/' || id from stock.box order by 1"

func TestShopsStayApart(t *testing.T) {
	d, pools := setup(t)
	for _, c := range []struct {
		who                  db.Actor
		boxes, shops, entity string
	}{{one, "1/1 1/2", "one", "a"}, {two, "2/1", "two", "a"}, {three, "3/1", "three", "b"}} {
		t.Run("db/S1 sees only "+c.shops, func(t *testing.T) {
			look := func(r db.Reader) {
				if got := strings.Join(list(t, r, boxes), " "); got != c.boxes {
					t.Errorf("boxes %q, want %q", got, c.boxes)
				}
				if got := strings.Join(list(t, r, "select name from org.shop"), " "); got != c.shops {
					t.Errorf("shops %q", got)
				}
				if got := strings.Join(list(t, r, "select name from org.legal_entity"), " "); got != c.entity {
					t.Errorf("entities %q", got)
				}
				if r.Actor() != c.who {
					t.Errorf("actor %v", r.Actor())
				}
			}
			if err := d.Read(t.Context(), c.who, func(_ context.Context, r db.Reader) error { look(r); return nil }); err != nil {
				t.Error(err)
			}
			if err := d.Write(t.Context(), c.who, func(_ context.Context, tx *db.Tx) error { look(tx); return nil }); err != nil {
				t.Error(err)
			}
		})
	}
	t.Run("db/S1 does not write for another shop", func(t *testing.T) {
		if err := d.Write(t.Context(), one, add(2, 9)); code(err) != "42501" {
			t.Errorf("insert: %v", err)
		}
		err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
			for _, sql := range []string{"update stock.box set qty = 9 where shop_id = 2", "delete from stock.box where shop_id = 2"} {
				if tag, err := tx.Exec(ctx, sql); err != nil || tag.RowsAffected() != 0 {
					t.Errorf("%s: %v %v", sql, tag, err)
				}
			}
			_, err := tx.Exec(ctx, "update stock.box set shop_id = 2, id = 9 where id = 1")
			return err
		})
		if code(err) != "42501" {
			t.Errorf("move to another shop: %v", err)
		}
	})
	t.Run("db/S2 sees nothing outside a transaction", func(t *testing.T) {
		for _, table := range []string{"stock.box", "org.shop", "org.legal_entity", "org.organization"} {
			if got := list(t, pools.App, "select 'row' from "+table); len(got) != 0 {
				t.Errorf("%s: %v", table, got)
			}
		}
	})
}

func TestReadCannotWrite(t *testing.T) {
	d, _ := setup(t)
	err := d.Read(t.Context(), one, func(ctx context.Context, r db.Reader) error {
		_, err := r.Exec(ctx, "insert into stock.box values (1, 9, 0)")
		return err
	})
	if code(err) != "25006" {
		t.Errorf("db/S3: %v", err)
	}
}

func TestRefusedToOpen(t *testing.T) {
	d, _ := setup(t)
	never := func(context.Context, *db.Tx) error { t.Error("must not run"); return nil }
	for name, c := range map[string]struct {
		who  db.Actor
		want error
	}{
		"no one":             {db.Actor{Shop: 1}, db.ErrNoActor},
		"no shop":            {db.Actor{Staff: 7}, db.ErrNoActor},
		"a person and a job": {db.Actor{Shop: 1, Staff: 7, Job: "expiry"}, db.ErrNoActor},
		"unknown shop":       {db.Actor{Shop: 99, Staff: 7}, db.ErrNoShop},
	} {
		t.Run("db/S4 "+name, func(t *testing.T) {
			if err := d.Write(t.Context(), c.who, never); !errors.Is(err, c.want) {
				t.Errorf("Write: %v", err)
			}
			if err := d.Read(t.Context(), c.who, func(context.Context, db.Reader) error { t.Error("must not run"); return nil }); !errors.Is(err, c.want) {
				t.Errorf("Read: %v", err)
			}
		})
	}
	t.Run("db/S4 nested", func(t *testing.T) {
		if db.InTx(t.Context()) {
			t.Error("InTx before")
		}
		err := d.Read(t.Context(), one, func(ctx context.Context, _ db.Reader) error {
			if !db.InTx(ctx) {
				t.Error("InTx inside")
			}
			return d.Write(ctx, one, never)
		})
		if !errors.Is(err, db.ErrNested) {
			t.Error(err)
		}
	})
}

func TestAllOrNothing(t *testing.T) {
	d, pools := setup(t)
	broken := errors.New("broken")
	fail := map[string]func(context.Context, *db.Tx) error{
		"error": func(context.Context, *db.Tx) error { return broken },
		"panic": func(context.Context, *db.Tx) error { panic(broken) },
		"hidden error of the database": func(ctx context.Context, tx *db.Tx) error {
			_, _ = tx.Exec(ctx, "select 1/0")
			return nil
		},
	}
	for name, then := range fail {
		t.Run("db/S5 "+name, func(t *testing.T) {
			err := func() (err error) {
				defer func() {
					if recover() != nil {
						err = broken
					}
				}()
				return d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
					if err := add(1, 9)(ctx, tx); err != nil {
						t.Error(err)
					}
					return then(ctx, tx)
				})
			}()
			if err == nil {
				t.Error("no error")
			}
			if got := list(t, pools.Owner, boxes); len(got) != 4 {
				t.Errorf("left behind: %v", got)
			}
		})
	}
	if err := d.Write(t.Context(), one, add(1, 9)); err != nil || len(list(t, pools.Owner, boxes)) != 5 {
		t.Errorf("db/S5 success is saved: %v", err)
	}
}

func TestConnectionIsClean(t *testing.T) {
	_, pools := setup(t)
	conf := pools.App.Config()
	conf.MaxConns, conf.MaxConnIdleTime = 1, time.Hour // the same connection, also on a slow machine
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	d := db.New(pool)
	const settings = `select concat_ws(' ', current_setting('statement_timeout'), org.organization(), org.legal_entity(), org.shop(), org.shops()::text)`
	before := list(t, pool, settings)[0]
	inside := func(who db.Actor) (got string) {
		if err := d.Read(t.Context(), who, func(_ context.Context, r db.Reader) error { got = list(t, r, settings)[0]; return nil }); err != nil {
			t.Error(err)
		}
		return got
	}
	if got := inside(one); got != "30s 1 1 1 {1}" {
		t.Errorf("db/S6 first shop: %q", got)
	}
	if got := list(t, pool, settings)[0]; got != before || got != "0 {}" {
		t.Errorf("db/S6 after the transaction: %q, before %q", got, before)
	}
	if got := inside(three); got != "30s 1 2 3 {3}" {
		t.Errorf("db/S6 next shop: %q", got)
	}
}

func TestDeadlockRunsAgain(t *testing.T) {
	d, pools := setup(t)
	var runs atomic.Int32
	var both, done sync.WaitGroup
	both.Add(2)
	for _, order := range [][2]int{{1, 2}, {2, 1}} {
		done.Go(func() {
			first := true
			err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
				runs.Add(1)
				for i, id := range order {
					if i == 1 && first { // both hold one row before they ask for the other
						first = false
						both.Done()
						soon.Ended(t, "the first row of the other transaction", both.Wait)
					}
					if _, err := tx.Exec(ctx, "update stock.box set qty = qty + 1 where id = $1", id); err != nil {
						return err
					}
				}
				return nil
			})
			if err != nil {
				t.Error(err)
			}
		})
	}
	soon.Ended(t, "two transactions", done.Wait)
	if got := list(t, pools.Owner, "select sum(qty)::text from stock.box")[0]; runs.Load() != 3 || got != "4" {
		t.Errorf("db/S7: %d runs, sum %s", runs.Load(), got)
	}
}

func TestStopsTryingAgain(t *testing.T) {
	d, _ := setup(t)
	for sent, want := range map[string]int{"40001": 3, "40P01": 3, "23505": 1} {
		runs := 0
		err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
			runs++
			_, err := tx.Exec(ctx, "do $$ begin raise exception using errcode = '"+sent+"'; end $$")
			return err
		})
		if runs != want || code(err) != sent {
			t.Errorf("db/S7 %s: %d runs, %v", sent, runs, err)
		}
	}
}

func TestReadSeesOneState(t *testing.T) {
	d, pools := setup(t)
	err := d.Read(t.Context(), one, func(_ context.Context, r db.Reader) error {
		before := len(list(t, r, boxes))
		exec(t, pools.Owner, "insert into stock.box values (1, 9, 0)")
		if after := len(list(t, r, boxes)); before != 2 || after != before {
			t.Errorf("db/S14: %d rows, then %d", before, after)
		}
		return nil
	})
	if err != nil {
		t.Error(err)
	}
}

// deaf is a connection that sends, but hears no answer once lost is set.
type deaf struct {
	net.Conn
	lost *atomic.Bool
}

func (c deaf) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if c.lost.Load() {
		return 0, io.ErrUnexpectedEOF
	}
	return n, err
}

func TestLostAnswerIsNotRunAgain(t *testing.T) {
	dbtest.Alone(t, "it waits a second for a commit")
	_, pools := setup(t)
	var last atomic.Pointer[atomic.Bool] // of the newest connection, so a second attempt would work
	conf := pools.App.Config()
	dial := conf.ConnConfig.DialFunc
	conf.ConnConfig.DialFunc = func(ctx context.Context, network, address string) (net.Conn, error) {
		conn, err := dial(ctx, network, address)
		lost := new(atomic.Bool)
		last.Store(lost)
		return deaf{conn, lost}, err
	}
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	runs := 0
	err = db.New(pool).Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
		runs++
		if runs == 1 {
			defer last.Load().Store(true)
		}
		return add(1, int64(8+runs))(ctx, tx)
	})
	if err == nil || runs != 1 {
		t.Errorf("db/S8: %d runs, %v", runs, err)
	}
	// It was saved, and Write could not know that.
	for range 50 {
		if len(list(t, pools.Owner, boxes)) == 5 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Error("db/S8: the commit did not arrive, so this test proves nothing")
}

func TestDatabaseIsBusy(t *testing.T) {
	dbtest.Alone(t, "PostgreSQL closes the connection within 200 ms")
	d, pools := setup(t)
	for sql, want := range map[string]bool{
		"set local statement_timeout = '20ms'; select pg_sleep(5)":    true,
		"do $$ begin raise exception using errcode = '40001'; end $$": true,
		"do $$ begin raise exception using errcode = '53200'; end $$": true,
		"do $$ begin raise exception using errcode = '08006'; end $$": true,
		"do $$ begin raise exception using errcode = '23505'; end $$": false,
		"select 1/0": false,
	} {
		err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
			_, err := tx.Exec(ctx, sql)
			return err
		})
		if _, busy := errors.AsType[*db.Unavailable](err); err == nil || busy != want {
			t.Errorf("SYS-02/S30 %s: %v", sql, err)
		}
	}
	cut := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
		if _, err := tx.Exec(ctx, "set local idle_in_transaction_session_timeout = '20ms'"); err != nil {
			t.Error(err)
		}
		time.Sleep(200 * time.Millisecond) // then PostgreSQL closes it
		_, err := tx.Exec(ctx, "select 1")
		return err
	})
	if _, busy := errors.AsType[*db.Unavailable](cut); !busy {
		t.Errorf("SYS-02/S30 the database closes the connection: %v", cut)
	}
	for _, err := range []error{errors.New("ours"), db.ErrNoShop} {
		got := d.Read(t.Context(), one, func(context.Context, db.Reader) error { return err })
		if _, busy := errors.AsType[*db.Unavailable](got); busy || !errors.Is(got, err) {
			t.Errorf("SYS-02/S30 an error of a module: %v", got)
		}
	}
	// The first question of every request has the same limits as the others.
	if err := d.Read(t.Context(), one, func(ctx context.Context, _ db.Reader) error { _, err := d.ShopsOf(ctx, 1); return err }); !errors.Is(err, db.ErrNested) {
		t.Errorf("SYS-02/S30 the shops of a person inside a transaction: %v", err)
	}
	exec(t, pools.Owner, "create or replace function org.shops_of(staff bigint) returns setof bigint language sql stable as $$ select extract(epoch from current_setting('statement_timeout')::interval)::bigint $$")
	if got, err := d.ShopsOf(t.Context(), 1); err != nil || len(got) != 1 || got[0] != 30 {
		t.Errorf("SYS-02/S30 seconds for one statement: %v %v", got, err)
	}
}

// The setting of the database does not decide what a transaction sees after it waited for a lock.
func TestIsolationIsSaid(t *testing.T) {
	_, pools := setup(t)
	config := pools.App.Config()
	config.ConnConfig.RuntimeParams["default_transaction_isolation"] = "repeatable read"
	pool, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal("db/S28", err)
	}
	defer pool.Close()
	level := func(on interface {
		QueryRow(context.Context, string, ...any) pgx.Row
	}) (got string) {
		if err := on.QueryRow(t.Context(), "select current_setting('transaction_isolation')").Scan(&got); err != nil {
			t.Error("db/S28", err)
		}
		return got
	}
	if got := level(pool); got != "repeatable read" {
		t.Fatal("db/S28 the default is", got)
	}
	d := db.New(pool)
	see := func(_ context.Context, tx *db.Tx) error {
		if got := level(tx); got != "read committed" {
			t.Error("db/S28 a transaction that writes has", got)
		}
		return nil
	}
	if err := errors.Join(d.Write(t.Context(), one, see), d.Unscoped(t.Context(), "expiry", see)); err != nil {
		t.Error("db/S28", err)
	}
}

func TestTry(t *testing.T) {
	dbtest.Alone(t, "a statement has 50 ms")
	d, pools := setup(t)
	add := func(ctx context.Context, tx *db.Tx, sql string) error {
		_, err := tx.Exec(ctx, sql)
		return err
	}
	if err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
		if err := add(ctx, tx, "insert into stock.box values (1, 10, 0)"); err != nil {
			return err
		}
		failed, err := tx.Try(ctx, func() error {
			return errors.Join(add(ctx, tx, "insert into stock.box values (1, 11, 0)"), add(ctx, tx, "select 1 / 0"))
		})
		if failed == nil || err != nil {
			t.Errorf("db/S29 a statement that fails: %v, %v", failed, err)
		}
		if failed, err := tx.Try(ctx, func() error { return add(ctx, tx, "insert into stock.box values (1, 12, 0)") }); failed != nil || err != nil {
			t.Errorf("db/S29 one that does not: %v, %v", failed, err)
		}
		for _, sql := range []string{"select pg_sleep(5)", "select 1"} {
			failed, err := tx.TryWithin(ctx, "50ms", func() error { return add(ctx, tx, sql) })
			var limit string
			if failed == nil == (sql != "select 1") || err != nil || tx.QueryRow(ctx, "show statement_timeout").Scan(&limit) != nil || limit != "30s" {
				t.Errorf("db/S30 %s in 50 ms: %v, %v, and then a statement may take %s", sql, failed, err, limit)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(list(t, pools.Owner, "select id::text from stock.box where id >= 10 order by id"), " "); got != "10 12" {
		t.Errorf("db/S29 kept %q, want 10 and 12", got)
	}
}
