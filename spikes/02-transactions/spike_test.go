package spike

import (
	"context"
	"errors"
	"fmt"
	"os"
	gosync "sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"spike/db"
	"spike/sale"
	"spike/stock"
	"spike/sync"
)

const schema = `
drop schema if exists app cascade; create schema app;
create table app.lot(id bigserial primary key, shop_id text not null, product text, qty bigint check(qty>=0));
create table app.backorder(id bigserial primary key, shop_id text not null, line text, product text, qty_open bigint);
create table app.sale(id text primary key, shop_id text not null);
create table app.sync_event(event_id text primary key, shop_id text not null, sha bytea, status text, payload bytea, note text);
do $$ declare t text; begin
 foreach t in array array['lot','backorder','sale','sync_event'] loop
  execute format('alter table app.%I enable row level security',t);
  execute format('create policy shop on app.%I using (shop_id=current_setting(''pf.shop_id'')) with check (shop_id=current_setting(''pf.shop_id''))',t);
 end loop; end $$;
do $$ begin if not exists(select 1 from pg_roles where rolname='pf_app') then create role pf_app login; end if; end $$;
do $$ begin if not exists(select 1 from pg_roles where rolname='pf_owner') then create role pf_owner login; end if; end $$;
grant usage on schema app to pf_app, pf_owner; grant all on all tables in schema app to pf_app; grant all on all sequences in schema app to pf_app;
do $$ declare t text; begin foreach t in array array['lot','backorder','sale','sync_event'] loop execute format('alter table app.%I owner to pf_owner',t); end loop; end $$;
`

var a = db.Actor{Org: "o", Shop: "a", Staff: "s"}
var b = db.Actor{Org: "o", Shop: "b", Staff: "s"}

func pool(t *testing.T, user string) *pgxpool.Pool {
	p, err := pgxpool.New(t.Context(), fmt.Sprintf(os.Getenv("PG"), user))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

func setup(t *testing.T) (*pgxpool.Pool, *db.DB) {
	admin := pool(t, "postgres")
	if _, err := admin.Exec(t.Context(), schema); err != nil {
		t.Fatal(err)
	}
	return admin, db.New(pool(t, "pf_app"))
}

func num(t *testing.T, p *pgxpool.Pool, q string) (n int64) {
	t.Helper()
	if err := p.QueryRow(t.Context(), q).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return
}

func nop() {}

func TestShopsStayApartAndOwnerDoesNot(t *testing.T) {
	_, d := setup(t)
	st := &stock.Service{LockProduct: true}
	must(t, d.Write(t.Context(), a, func(ctx context.Context, tx *db.Tx) error { return st.Receive(ctx, tx, "p", 5, nop) }))
	see := func(d *db.DB, who db.Actor) (n int64) {
		must(t, d.Read(t.Context(), who, func(ctx context.Context, r db.Reader) (e error) { n, e = st.OnHand(ctx, r, "p"); return }))
		return
	}
	if see(d, a) != 5 || see(d, b) != 0 {
		t.Fatal("app role: shops not apart")
	}
	t.Logf("as the table owner, shop b sees %d (row security is skipped)", see(db.New(pool(t, "pf_owner")), b))
}

func TestReadCannotWrite(t *testing.T) {
	_, d := setup(t)
	err := d.Read(t.Context(), a, func(ctx context.Context, r db.Reader) error {
		_, e := r.Exec(ctx, `insert into app.sale values('x','a')`)
		return e
	})
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != "25006" {
		t.Fatal(err)
	}
}

func TestNestedAndNoActorRefused(t *testing.T) {
	_, d := setup(t)
	err := d.Write(t.Context(), a, func(ctx context.Context, _ *db.Tx) error {
		return d.Write(ctx, a, func(context.Context, *db.Tx) error { return nil })
	})
	if !errors.Is(err, db.ErrNested) {
		t.Fatal(err)
	}
	if err := d.Write(t.Context(), db.Actor{}, nil); !errors.Is(err, db.ErrNoActor) {
		t.Fatal(err)
	}
}

func newSync(d *db.DB) *sync.Service {
	s := &sale.Service{Stock: &stock.Service{LockProduct: true}}
	return &sync.Service{DB: d, Receivers: map[string]sync.Receiver{"sale/1": s.ReceiveSynced}}
}

func TestSameBill50TimesAtOnce(t *testing.T) {
	admin, d := setup(t)
	s := newSync(d)
	var wg gosync.WaitGroup
	for range 50 {
		wg.Go(func() {
			if _, err := s.Accept(t.Context(), a, "e1", "sale/1", []byte(`{"ID":"b1","Product":"p","Qty":3}`)); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if num(t, admin, `select count(*) from app.sale`) != 1 || num(t, admin, `select sum(qty_open)::bigint from app.backorder`) != 3 {
		t.Fatal("not once")
	}
	if _, err := s.Accept(t.Context(), a, "e1", "sale/1", []byte(`{"ID":"b1","Product":"p","Qty":4}`)); !errors.Is(err, sync.ErrChanged) {
		t.Fatal(err)
	}
}

func TestFailedBillLeavesNothingButItself(t *testing.T) {
	admin, d := setup(t)
	st, err := newSync(d).Accept(t.Context(), a, "e2", "sale/1", []byte(`{"ID":"b2","Product":"p","Qty":3,"Fail":true}`))
	must(t, err)
	if st != "review" || num(t, admin, `select count(*) from app.sale`) != 0 || num(t, admin, `select count(*) from app.backorder`) != 0 ||
		num(t, admin, `select count(*) from app.sync_event where status='review' and payload is not null`) != 1 {
		t.Fatal(st)
	}
}

// A sale of 5 with no stock and a receipt of 10 at the same moment.
func saleMeetsReceipt(t *testing.T, lock bool) (open, onHand int64) {
	admin, d := setup(t)
	st := &stock.Service{LockProduct: lock}
	wait := func() { time.Sleep(150 * time.Millisecond) }
	var wg gosync.WaitGroup
	wg.Go(func() {
		must(t, d.Write(t.Context(), a, func(ctx context.Context, tx *db.Tx) error { return st.Take(ctx, tx, "l", "p", 5, wait) }))
	})
	wg.Go(func() {
		must(t, d.Write(t.Context(), a, func(ctx context.Context, tx *db.Tx) error { return st.Receive(ctx, tx, "p", 10, wait) }))
	})
	wg.Wait()
	return num(t, admin, `select coalesce(sum(qty_open),0)::bigint from app.backorder`), num(t, admin, `select sum(qty)::bigint from app.lot`)
}

func TestSaleMeetsReceipt(t *testing.T) {
	open, hand := saleMeetsReceipt(t, false)
	t.Logf("lot rows locked only: backorder open %d, on hand %d", open, hand)
	if open == 0 {
		t.Error("expected the gap without the product lock")
	}
	open, hand = saleMeetsReceipt(t, true)
	t.Logf("product locked: backorder open %d, on hand %d", open, hand)
	if open != 0 || hand != 5 {
		t.Error("product lock did not close the gap")
	}
}

func TestDeadlockIsRunAgain(t *testing.T) {
	admin, d := setup(t)
	_, err := admin.Exec(t.Context(), `insert into app.lot(id,shop_id,product,qty) values(1,'a','x',0),(2,'a','y',0)`)
	must(t, err)
	var runs [2]int
	var wg gosync.WaitGroup
	for i, order := range [][2]int{{1, 2}, {2, 1}} {
		wg.Go(func() {
			if err := d.Write(t.Context(), a, func(ctx context.Context, tx *db.Tx) error {
				runs[i]++
				for _, id := range order {
					if _, err := tx.Exec(ctx, `update app.lot set qty=qty+1 where id=$1`, id); err != nil {
						return err
					}
					time.Sleep(100 * time.Millisecond)
				}
				return nil
			}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if runs[0]+runs[1] != 3 || num(t, admin, `select sum(qty)::bigint from app.lot`) != 4 {
		t.Fatal(runs)
	}
}

// Does inserting a row that points at a customer wait for a command holding that customer?
func TestLockStrengthAndForeignKeys(t *testing.T) {
	admin, _ := setup(t)
	_, err := admin.Exec(t.Context(), `create table app.c(id int primary key); create table app.r(c int references app.c); insert into app.c values(1)`)
	must(t, err)
	for _, l := range []struct {
		sql   string
		waits bool
	}{{"for update", true}, {"for no key update", false}} {
		tx, err := admin.Begin(t.Context())
		must(t, err)
		_, err = tx.Exec(t.Context(), `select 1 from app.c where id=1 `+l.sql)
		must(t, err)
		err = pgx.BeginFunc(t.Context(), admin, func(o pgx.Tx) error {
			_, e := o.Exec(t.Context(), `set local lock_timeout='200ms'`)
			must(t, e)
			_, e = o.Exec(t.Context(), `insert into app.r values(1)`)
			return e
		})
		must(t, tx.Rollback(t.Context()))
		if (err != nil) != l.waits {
			t.Errorf("%s: %v", l.sql, err)
		}
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Error(err)
		t.FailNow()
	}
}
