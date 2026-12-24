package spike

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"spike/db"
)

// Two branches of company 1 (a, b) and one of company 2 (c). Row security is on for every table, ent.shop included.
const entitySchema = `
drop schema if exists ent cascade; create schema ent;
create function ent.entity() returns bigint language sql stable as $$ select nullif(current_setting('pf.legal_entity_id',true),'')::bigint $$;
create table ent.shop(id text primary key, legal_entity_id bigint not null);
create table ent.clock(shop_id text not null); create table ent.expense(shop_id text not null, amount bigint not null check(amount>0));
create table ent.payslip(legal_entity_id bigint not null, id bigint); create table ent.payslip_shop_cost(legal_entity_id bigint not null, shop_id text not null);
insert into ent.shop values('a',1),('b',1),('c',2); insert into ent.clock values('a'),('b'),('c');
create function ent.scope_of(shop text) returns table(entity bigint, shops text[]) language sql stable security definer set search_path='' as
  $$ select min(o.legal_entity_id), array_agg(o.id order by o.id) from ent.shop me join ent.shop o using(legal_entity_id) where me.id=shop $$;
revoke execute on function ent.scope_of(text) from public; grant execute on function ent.scope_of(text) to pf_app;
do $$ declare t text; begin
  foreach t in array array['clock','expense'] loop
    execute format('alter table ent.%I enable row level security',t);
    execute format('create policy see on ent.%I for select using (shop_id = any((select nullif(current_setting(''pf.shop_ids'',true),''''))::text[]))',t);
    execute format('create policy add on ent.%I for insert with check (shop_id = nullif(current_setting(''pf.shop_id'',true),''''))',t);
  end loop;
  foreach t in array array['shop','payslip','payslip_shop_cost'] loop
    execute format('alter table ent.%I enable row level security',t);
    execute format('create policy employer on ent.%I using (legal_entity_id=ent.entity())',t);
  end loop; end $$;
grant usage on schema ent to pf_app; grant select,insert on all tables in schema ent to pf_app;`

func addExpense(ctx context.Context, tx *db.Tx, amount int64) error {
	_, err := tx.Exec(ctx, `insert into ent.expense values($1,$2)`, tx.Actor().Shop, amount)
	return err
}

func clocks(t *testing.T, ctx context.Context, r db.Reader, want int64) {
	t.Helper()
	var n int64
	if err := r.QueryRow(ctx, `select count(*) from ent.clock`).Scan(&n); err != nil || n != want {
		t.Errorf("sees %d clocks, want %d, %v", n, want, err)
	}
}

func setupEntity(t *testing.T) (*pgxpool.Pool, *db.DB) {
	admin, d := setup(t)
	if _, err := admin.Exec(t.Context(), entitySchema); err != nil {
		t.Fatal(err)
	}
	return admin, d
}

func TestEntityReadsAllWritesOneNamedBranch(t *testing.T) {
	admin, d := setupEntity(t)
	must(t, d.Read(t.Context(), a, func(ctx context.Context, r db.Reader) error { clocks(t, ctx, r, 1); return nil }))
	must(t, d.WriteEntity(t.Context(), a, func(ctx context.Context, e *db.EntityTx) error {
		clocks(t, ctx, e, 2)
		_, err := e.Exec(ctx, `insert into ent.payslip values(1,1)`)
		must(t, err)
		for i, s := range e.Shops() {
			_, err := e.Exec(ctx, `insert into ent.payslip_shop_cost values(1,$1)`, s)
			must(t, err)
			must(t, e.At(ctx, s, func(ctx context.Context, tx *db.Tx) error {
				clocks(t, ctx, tx, 1)
				return addExpense(ctx, tx, int64(i+1))
			}))
		}
		clocks(t, ctx, e, 2)
		if err := e.At(ctx, "c", nil); !errors.Is(err, db.ErrNotInEntity) {
			t.Error(err)
		}
		return nil
	}))
	if n := num(t, admin, `select (select count(*) from ent.expense)*10+(select count(*) from ent.payslip_shop_cost)`); n != 22 {
		t.Fatal(n)
	}
	if err := d.WriteEntity(t.Context(), db.Actor{Org: "o", Shop: "nowhere"}, nil); !errors.Is(err, db.ErrNoActor) {
		t.Fatal(err)
	}
}

func TestFailedBranchUndoesAllEvenWhenTheErrorIsDropped(t *testing.T) {
	admin, d := setupEntity(t)
	mine := errors.New("branch b failed")
	for _, drop := range []bool{false, true} {
		err := d.WriteEntity(t.Context(), a, func(ctx context.Context, e *db.EntityTx) error {
			must(t, e.At(ctx, "a", func(ctx context.Context, tx *db.Tx) error { return addExpense(ctx, tx, 5) }))
			err := e.At(ctx, "b", func(context.Context, *db.Tx) error { return mine })
			if _, x := e.Exec(ctx, `select 1`); !errors.Is(x, mine) {
				t.Errorf("usable after a failed branch: %v", x)
			}
			if drop {
				return nil
			}
			return err
		})
		if !errors.Is(err, mine) || num(t, admin, `select count(*) from ent.expense`) != 0 {
			t.Fatalf("drop=%v: %v", drop, err)
		}
	}
}

func TestPanicInABranchUndoesAll(t *testing.T) {
	admin, d := setupEntity(t)
	err := d.WriteEntity(t.Context(), a, func(ctx context.Context, e *db.EntityTx) error {
		must(t, e.At(ctx, "a", func(ctx context.Context, tx *db.Tx) error { return addExpense(ctx, tx, 5) }))
		func() {
			defer func() { _ = recover() }()
			_ = e.At(ctx, "b", func(context.Context, *db.Tx) error { panic("b") })
		}()
		return nil
	})
	if !errors.Is(err, db.ErrAtBroken) || num(t, admin, `select count(*) from ent.expense`) != 0 {
		t.Fatal(err)
	}
}

func TestOnlyTheOpenTransactionIsUsable(t *testing.T) {
	_, d := setupEntity(t)
	must(t, d.WriteEntity(t.Context(), a, func(ctx context.Context, e *db.EntityTx) error {
		var kept *db.Tx
		must(t, e.At(ctx, "a", func(ctx context.Context, tx *db.Tx) error {
			kept = tx
			if _, err := e.Exec(ctx, `select 1`); !errors.Is(err, db.ErrAtOpen) {
				t.Errorf("the entity is usable inside At: %v", err)
			}
			if err := e.At(ctx, "b", nil); !errors.Is(err, db.ErrAtOpen) {
				t.Errorf("At inside At: %v", err)
			}
			return nil
		}))
		var n int
		if err := kept.QueryRow(ctx, `select 1`).Scan(&n); !errors.Is(err, db.ErrAtOver) {
			t.Errorf("a kept Tx still reads: %v", err)
		}
		if err := addExpense(ctx, kept, 5); !errors.Is(err, db.ErrAtOver) {
			t.Errorf("a kept Tx still writes: %v", err)
		}
		return nil
	}))
}
