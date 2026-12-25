package audit_test

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Shops 1 and 2 belong to legal entity 1, shop 3 to legal entity 2. A box belongs to a shop, a card to a
// legal entity and a kind to the group.
const shops = `
insert into org.organization (name) values ('group');
insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'), (2, 'three');
create table stock.box (shop_id bigint not null, id bigint primary key, name text, qty numeric, at timestamptz, pin text,
	updated_at timestamptz, updated_by bigint, version integer);
alter table stock.box enable row level security;
create policy see on stock.box for select using (shop_id = any ((select org.shops())::bigint[]));
create policy add on stock.box for insert with check (shop_id = org.shop());
create policy change on stock.box for update using (shop_id = org.shop());
create policy remove on stock.box for delete using (shop_id = org.shop());
create trigger trace after insert or update or delete on stock.box for each row execute function platform.trace('name', 'qty', 'at');
insert into stock.box values (1, 1, 'old', 5, '2026-12-25 00:00+00', 'x'), (1, 2, 'other', 5, null, 'x'), (2, 3, 'far', 5, null, 'x');
create table stock.item (shop_id bigint, id bigint, box_id bigint references stock.box on delete cascade);
create trigger trace after insert or update or delete on stock.item for each row execute function platform.trace('box_id');
insert into stock.item values (1, 11, 2), (1, 12, 2);
create table stock.card (legal_entity_id bigint, id bigint, name text);
create trigger trace after insert or update or delete on stock.card for each row execute function platform.trace('name');
create table stock.quiet (shop_id bigint, id bigint, note text);
create trigger trace after insert or update or delete on stock.quiet for each row execute function platform.trace();
create table stock.shop (shop_id bigint, id bigint);
create trigger trace after insert or update or delete on stock.shop for each row execute function platform.trace();
create table stock.kind (organization_id bigint, id bigint, name text);
create trigger trace after insert or update or delete on stock.kind for each row execute function platform.trace('name');
create table stock.loose (id bigint, name text);
create trigger trace after insert or update or delete on stock.loose for each row execute function platform.trace('name');
create table stock.part (shop_id bigint, id bigint, name text) partition by list (shop_id);
create table stock.part_1 partition of stock.part for values in (1);
create trigger trace after insert or update or delete on stock.part for each row execute function platform.trace('name');
grant select, insert, update, delete on stock.box, stock.item, stock.card, stock.quiet, stock.shop, stock.kind, stock.loose, stock.part to pharmaflow_app;`

var one = db.Actor{Shop: 1, Staff: 7, Device: 4}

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

func list(t *testing.T, pool *pgxpool.Pool, sql string) []string {
	t.Helper()
	rows, err := pool.Query(t.Context(), sql)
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

// change runs the SQL in one transaction that says action, unless action is "".
func change(t *testing.T, d *db.DB, who db.Actor, action, reason string, sql ...string) error {
	t.Helper()
	return d.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error {
		if action != "" {
			if err := audit.Do(ctx, tx, action, reason); err != nil {
				return err
			}
		}
		for _, one := range sql {
			if _, err := tx.Exec(ctx, one); err != nil {
				return err
			}
		}
		return nil
	})
}

const everything = `select 'box ' || b::text from stock.box b union all select 'log ' || l::text from platform.audit_log l order by 1`

// entries returns what was written since the last call, as "change table id before>after other scope".
func entries(t *testing.T, owner *pgxpool.Pool) string {
	t.Helper()
	defer exec(t, owner, "delete from platform.audit_log")
	return strings.Join(list(t, owner, `select concat_ws(' ', change, entity, entity_id, coalesce(before::text, '-') || '>' || coalesce(after::text, '-'),
		other_columns::text, concat_ws('/', organization_id, legal_entity_id, shop_id)) from platform.audit_log order by id`), "\n")
}

func TestServerHasNoRight(t *testing.T) {
	d, pools := setup(t)
	if err := change(t, d, one, "box.renamed", "", "update stock.box set name = 'new' where id = 1"); err != nil {
		t.Fatal(err)
	}
	before := list(t, pools.Owner, everything)
	for _, sql := range []string{
		"select id from platform.audit_log",
		"insert into platform.audit_log (organization_id, staff_id, action) values (1, 7, 'box.renamed')",
		"update platform.audit_log set reason = 'x'",
		"delete from platform.audit_log",
		"truncate platform.audit_log",
		"drop table platform.audit_log",
		"alter table stock.box disable trigger trace",
		"drop function platform.trace() cascade",
		"select platform.add_entry(null)",
		"set session_replication_role = replica",
	} {
		t.Run("SYS-06/S1 "+sql, func(t *testing.T) {
			if err := change(t, d, one, "box.renamed", "", sql); code(err) != "42501" {
				t.Errorf("got %v, want permission denied", err)
			}
		})
	}
	if after := list(t, pools.Owner, everything); !slices.Equal(before, after) {
		t.Errorf("SYS-06/S1 before %v, after %v", before, after)
	}
	// The first screen that reads entries does not change this: it uses functions of the owner, because an entry may have
	// no shop (docs/design/12-api-design.md section 9, db/S23).
	const rights = `select what from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain']) what
		where case when what in ('select', 'insert', 'update', 'references') then has_any_column_privilege('pharmaflow_app', 'platform.audit_log', what)
			else has_table_privilege('pharmaflow_app', 'platform.audit_log', what) end
		union all select what || ' the numbers' from unnest(array['usage', 'select', 'update']) what
		where has_sequence_privilege('pharmaflow_app', pg_get_serial_sequence('platform.audit_log', 'id'), what)`
	if found := list(t, pools.Owner, rights); len(found) != 0 {
		t.Errorf("SYS-06/S1 the server may %v", found)
	}
	for _, right := range []string{"select", "insert", "update", "delete", "maintain", "usage"} {
		t.Run("SYS-06/S1 a later migration grants "+right, func(t *testing.T) {
			on := " on platform.audit_log "
			if right == "usage" {
				on = " on sequence platform.audit_log_id_seq "
			}
			exec(t, pools.Owner, "grant "+right+on+"to pharmaflow_app")
			if found := list(t, pools.Owner, rights); len(found) != 1 {
				t.Errorf("found %v", found)
			}
			exec(t, pools.Owner, "revoke "+right+on+"from pharmaflow_app")
		})
	}
}

func TestAllOrNothing(t *testing.T) {
	d, pools := setup(t)
	before := list(t, pools.Owner, everything)
	const good = "update stock.box set name = 'new' where id = 1"
	for name, then := range map[string]string{
		"the command fails": "select 1/0",
		"no entry possible": "insert into stock.loose values (1, 'x')", // it belongs to nobody
	} {
		t.Run("SYS-06/S2 "+name, func(t *testing.T) {
			if err := change(t, d, one, "box.renamed", "", good, then); err == nil {
				t.Error("no error")
			}
			if after := list(t, pools.Owner, everything); !slices.Equal(before, after) {
				t.Errorf("left behind: %v", after)
			}
		})
	}
}

func TestEntry(t *testing.T) {
	d, pools := setup(t)
	for _, c := range []struct {
		name, sql, reason string
		who               db.Actor
		want              string
	}{
		{"changed by a person", "update stock.box set name = 'new', qty = 5.0 where id = 1", "wrong label", one,
			`{"job": null, "after": {"name": "new"}, "action": "box.changed", "before": {"name": "old"}, "change": "update", "entity": "stock.box", "reason": "wrong label", "shop_id": 1, "staff_id": 7, "device_id": 4, "entity_id": 1, "other_columns": null, "legal_entity_id": 1, "organization_id": 1}`},
		{"added by the system", "insert into stock.box values (3, 4, 'third', null)", "", db.Actor{Shop: 3, Job: "expiry"},
			`{"job": "expiry", "after": {"at": null, "qty": null, "name": "third"}, "action": "box.changed", "before": null, "change": "insert", "entity": "stock.box", "reason": null, "shop_id": 3, "staff_id": null, "device_id": null, "entity_id": 4, "other_columns": null, "legal_entity_id": 2, "organization_id": 1}`},
		{"removed", "delete from stock.box where id = 1", "", one,
			`{"job": null, "after": null, "action": "box.changed", "before": {"at": "2026-12-25T00:00:00+00:00", "qty": 5.0, "name": "new"}, "change": "delete", "entity": "stock.box", "reason": null, "shop_id": 1, "staff_id": 7, "device_id": 4, "entity_id": 1, "other_columns": null, "legal_entity_id": 1, "organization_id": 1}`},
	} {
		t.Run("SYS-06/S3 "+c.name, func(t *testing.T) {
			if err := change(t, d, c.who, "box.changed", c.reason, "set local timezone = 'UTC'", c.sql); err != nil {
				t.Fatal(err)
			}
			const newest = `from platform.audit_log order by id desc limit 1`
			if got := list(t, pools.Owner, "select (to_jsonb(audit_log) - 'id' - 'created_at')::text "+newest); got[0] != c.want {
				t.Errorf("got  %s\nwant %s", got[0], c.want)
			}
			if got := list(t, pools.Owner, "select (created_at between now() - interval '1 minute' and now())::text "+newest); got[0] != "true" {
				t.Error("the time is wrong")
			}
		})
	}
	entries(t, pools.Owner)
	for sql, want := range map[string]string{
		"insert into stock.quiet values (1, 5, 'x')":                                    "insert stock.quiet 5 ->- 1/1/1",
		"update stock.quiet set note = 'y'":                                             "update stock.quiet 6 ->- {note} 1/1/1",
		"delete from stock.quiet":                                                       "delete stock.quiet 6 ->- 1/1/1",
		"update stock.box set name = 'y', updated_at = now(), version = 3 where id = 2": `update stock.box 2 {"name": "other"}>{"name": "y"} 1/1/1`,
	} {
		t.Run("SYS-06/S3 "+sql, func(t *testing.T) {
			exec(t, pools.Owner, "delete from stock.quiet")
			if !strings.HasPrefix(sql, "insert") {
				exec(t, pools.Owner, "insert into stock.quiet values (1, 6, 'x')")
			}
			if err := change(t, d, one, "quiet.changed", "", sql); err != nil {
				t.Fatal(err)
			}
			if got := entries(t, pools.Owner); got != want {
				t.Errorf("got %s, want %s", got, want)
			}
		})
	}
	if err := change(t, d, db.Actor{Shop: 1, Staff: 7, Device: -1}, "box.changed", ""); !errors.Is(err, db.ErrNoActor) {
		t.Errorf("SYS-06/S3 a device below 0: %v", err)
	}
	exec(t, pools.Owner, "update stock.box set at = '2026-12-25 07:00+07', qty = 1.5 where id = 2")
	for name, sql := range map[string]string{
		"the same value":         "update stock.box set name = name where id = 2",
		"the same time":          "set local timezone = 'Asia/Bangkok'; update stock.box set at = '2026-12-25 00:00+00' where id = 2",
		"only bookkeeping":       "update stock.box set updated_at = now(), updated_by = 7, version = 2 where id = 2",
		"the same number":        "update stock.box set qty = 1.50 where id = 2",
		"no row, of the command": "update stock.box set name = 'x' where id = 99",
	} {
		t.Run("SYS-06/S3 nothing changed: "+name, func(t *testing.T) {
			if err := change(t, d, one, "box.changed", "", strings.Split(sql, "; ")...); err != nil {
				t.Fatal(err)
			}
			if got := entries(t, pools.Owner); got != "" {
				t.Errorf("got %s", got)
			}
		})
	}
}

func TestScopeComesFromTheRow(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, `grant update, insert on org.shop, org.legal_entity, org.organization to pharmaflow_app;
		create policy change on org.shop for update using (id = org.shop());
		create policy change on org.legal_entity for update using (id = org.legal_entity());
		create policy change on org.organization for update using (id = org.organization())`)
	for sql, want := range map[string]string{
		"insert into stock.box values (1, 9, 'x')":   `insert stock.box 9 ->{"at": null, "qty": null, "name": "x"} 1/1/1`,
		"insert into stock.shop values (3, 1)":       `insert stock.shop 1 ->- 1/2/3`, // only org.shop is a shop
		"insert into stock.card values (1, 9, 'x')":  `insert stock.card 9 ->{"name": "x"} 1/1`,
		"insert into stock.kind values (1, 9, 'x')":  `insert stock.kind 9 ->{"name": "x"} 1`,
		"update org.shop set name = 'x'":             `update org.shop 1 {"name": "one"}>{"name": "x"} 1/1/1`,
		"update org.legal_entity set name = 'x'":     `update org.legal_entity 1 ->- {name} 1/1`,
		"update org.organization set name = 'x'":     `update org.organization 1 {"name": "group"}>{"name": "x"} 1`,
		"insert into stock.item values (2, 9, 1)":    `insert stock.item 9 ->{"box_id": 1} 1/1/2`, // not the shop of the transaction
		"insert into stock.card values (2, 8, 'x')":  `insert stock.card 8 ->{"name": "x"} 1/2`,
		"insert into stock.item values (null, 9, 1)": "",
	} {
		t.Run("SYS-06/S4 "+sql, func(t *testing.T) {
			if err := change(t, d, one, "test.changed", "", sql); (err != nil) != (want == "") {
				t.Error(err)
			}
			if got := entries(t, pools.Owner); got != want {
				t.Errorf("got %s, want %s", got, want)
			}
		})
	}
	const both = "select set_config('pf.shop_ids', '{1,2}', true)" // as a transaction of a legal entity (ADR 0030)
	t.Run("SYS-06/S4 two shops can be read, one can be written", func(t *testing.T) {
		if err := change(t, d, one, "box.changed", "", both, "insert into stock.box values (2, 8, 'x')"); code(err) != "42501" {
			t.Errorf("got %v", err)
		}
		if err := change(t, d, one, "box.changed", "", both, "update stock.box set name = 'y' where id in (2, 3)"); err != nil {
			t.Error(err)
		}
		if got := entries(t, pools.Owner); got != `update stock.box 2 {"name": "other"}>{"name": "y"} 1/1/1` {
			t.Errorf("got %s", got)
		}
		if err := change(t, d, one, "box.changed", "", both, "select set_config('pf.shop_id', '2', true)", "update stock.box set name = 'y' where id in (2, 3)"); err != nil {
			t.Error(err)
		}
		if got := entries(t, pools.Owner); got != `update stock.box 3 {"name": "far"}>{"name": "y"} 1/1/2` {
			t.Errorf("got %s", got)
		}
	})
}

func TestMustSayWhat(t *testing.T) {
	_, pools := setup(t)
	conf := pools.App.Config()
	conf.MaxConns = 1 // so that every transaction gets the same connection
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	d := db.New(pool)
	silent := func(name string) {
		before := list(t, pools.Owner, everything)
		for _, sql := range []string{"insert into stock.box values (1, 9, 'x')", "update stock.box set name = 'x' where id = 1", "delete from stock.box where id = 1"} {
			t.Run("SYS-06/S5 "+name+" "+sql, func(t *testing.T) {
				if err := change(t, d, one, "", "", sql); err == nil || !strings.Contains(err.Error(), "audit.Do") {
					t.Errorf("got %v", err)
				}
				if after := list(t, pools.Owner, everything); !slices.Equal(before, after) {
					t.Errorf("saved: %v", after)
				}
			})
		}
	}
	silent("first")
	if err := change(t, d, one, "box.renamed", "typo", "update stock.box set name = 'new' where id = 1"); err != nil {
		t.Fatal(err)
	}
	if left := list(t, pool, "select concat(current_setting('pf.action', true), current_setting('pf.reason', true), current_setting('pf.staff_id', true))"); left[0] != "" {
		t.Errorf("SYS-06/S5 the connection still says %q", left[0])
	}
	silent("after another transaction")
	if _, err := pool.Exec(t.Context(), "select set_config('pf.action', 'box.left_behind', false)"); err != nil {
		t.Fatal(err)
	}
	silent("after a setting that stayed on the connection")

	for name, c := range map[string]struct {
		action, reason string
		want           error
	}{
		"a number":       {"box.renamed_1100", "", audit.ErrAction},
		"a name":         {"สมชาย", "", audit.ErrAction},
		"one word":       {"renamed", "", audit.ErrAction},
		"nothing":        {"", "x", audit.ErrAction},
		"a blank reason": {"box.renamed", " \n", audit.ErrReason},
		"a long reason":  {"box.renamed", strings.Repeat("ก", 501), audit.ErrReason},
	} {
		t.Run("SYS-06/S5 "+name, func(t *testing.T) {
			_ = d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
				if err := audit.Do(ctx, tx, c.action, c.reason); !errors.Is(err, c.want) {
					t.Errorf("Do: %v", err)
				}
				if err := audit.Event(ctx, tx, c.action, c.reason, audit.Row{}); !errors.Is(err, c.want) {
					t.Errorf("Event: %v", err)
				}
				return nil
			})
		})
	}
	t.Run("SYS-06/S5 the longest reason", func(t *testing.T) {
		if err := change(t, d, one, "box.renamed", strings.Repeat("ก", 500), "update stock.box set name = 'long' where id = 1"); err != nil {
			t.Error(err)
		}
	})
	t.Run("SYS-06/S5 said twice", func(t *testing.T) {
		err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "box.renamed", ""); err != nil {
				t.Error(err)
			}
			return audit.Do(ctx, tx, "box.moved", "")
		})
		if !errors.Is(err, audit.ErrSaid) {
			t.Errorf("got %v", err)
		}
	})
	t.Run("SYS-06/S5 the owner of the tables", func(t *testing.T) {
		entries(t, pools.Owner)
		exec(t, pools.Owner, "update stock.box set name = 'migrated' where id = 1") // as a migration does
		if got := entries(t, pools.Owner); got != "" {
			t.Errorf("got %s", got)
		}
		_, err := pools.Owner.Exec(t.Context(), "do $$ begin perform set_config('pf.action', 'box.renamed', true); update stock.box set name = 'x' where id = 1; end $$")
		if code(err) != "P0001" {
			t.Errorf("without a person or a job: %v", err)
		}
		if err := change(t, db.New(pools.Owner), one, "", "", "update stock.box set name = 'x' where id = 1"); err == nil || !strings.Contains(err.Error(), "audit.Do") {
			t.Errorf("through db.Write: %v", err)
		}
		other := "pf_test_other_" + pools.App.Config().ConnConfig.Database[len("pf_test_"):][:8]
		dbtest.Account(t, other, "superuser") // superuser: it may write, and is not the owner
		if _, err := dbtest.As(t, pools.App.Config().ConnConfig.Database, other).Exec(t.Context(), "update stock.box set name = 'x' where id = 1"); err == nil {
			t.Error("another account need not say it")
		}
	})
}

func TestValues(t *testing.T) {
	d, pools := setup(t)
	if err := change(t, d, one, "box.changed", "", "update stock.box set name = 'new', pin = 'do-not-show' where id = 1",
		"insert into stock.box values (1, 9, 'x', null, null, 'do-not-show')", "delete from stock.box where id = 9"); err != nil {
		t.Fatal(err)
	}
	want := `update stock.box 1 {"name": "old"}>{"name": "new"} {pin} 1/1/1
insert stock.box 9 ->{"at": null, "qty": null, "name": "x"} 1/1/1
delete stock.box 9 {"at": null, "qty": null, "name": "x"}>- 1/1/1`
	if got := entries(t, pools.Owner); got != want {
		t.Errorf("SYS-06/S7 got %s\nwant %s", got, want)
	}
	before := list(t, pools.Owner, everything)
	const hidden = "do-not-show"
	for name, c := range map[string]struct{ reason, sql string }{
		"another id":            {hidden, "update stock.box set id = 50, pin = 'do-not-show' where id = 1"},
		"another shop":          {hidden, "update stock.item set shop_id = 2 where id = 11"},
		"another legal entity":  {hidden, "insert into stock.card values (1, 1, 'do-not-show'); update stock.card set legal_entity_id = 2"},
		"another organization":  {hidden, "insert into stock.kind values (1, 1, 'do-not-show'); update stock.kind set organization_id = 2"},
		"a row without a scope": {hidden, "insert into stock.loose values (1, 'do-not-show')"},
		"a row without an id":   {hidden, "insert into stock.card values (1, null, 'do-not-show')"},
		"id 0":                  {hidden, "insert into stock.item values (1, 0, null)"},
		"id below 0":            {hidden, "insert into stock.box values (1, -1, 'do-not-show')"},
		"nobody did it":         {hidden, "select set_config('pf.staff_id', '', true); insert into stock.box values (1, 9, 'do-not-show')"},
		"two did it":            {hidden, "select set_config('pf.job', 'expiry', true); insert into stock.box values (1, 9, 'do-not-show')"},
		"an event of nobody":    {hidden, "select set_config('pf.staff_id', '', true); select platform.trace_event('box.opened', 'do-not-show', null, null)"},
		"an event of no shop":   {hidden, "select set_config('pf.organization_id', '', true); select platform.trace_event('box.opened', 'do-not-show', null, null)"},
		"an event on id 0":      {hidden, "select platform.trace_event('box.opened', 'do-not-show', 'stock.box', 0)"},
		"an event without id":   {hidden, "select platform.trace_event('box.opened', 'do-not-show', 'stock.box', null)"},
		"an event without what": {hidden, "select platform.trace_event(null, 'do-not-show', null, null)"},
		"an event with a name":  {hidden, "select platform.trace_event('do-not-show', 'x', null, null)"},
		"a blank reason":        {hidden, "select platform.trace_event('box.opened', E' \n', null, null)"},
		"a long reason":         {hidden, "select platform.trace_event('box.opened', repeat('do-not-show', 50), null, null)"},
		"NUL in the reason":     {hidden + "\x00", ""},
	} {
		t.Run("SYS-06/S7 "+name, func(t *testing.T) {
			err := change(t, d, one, "box.changed", c.reason, strings.Split(c.sql, "; ")...)
			want := "P0001" // refused by the trigger, not by a constraint, whose message may hold the values
			if strings.Contains(c.reason, "\x00") {
				want = "22021"
			}
			pg, ok := errors.AsType[*pgconn.PgError](err)
			if !ok || pg.Code != want || strings.Contains(fmt.Sprintf("%+v", *pg), hidden) {
				t.Errorf("got %+v", err)
			}
			if after := list(t, pools.Owner, everything); !slices.Equal(before, after) {
				t.Errorf("saved: %v", after)
			}
		})
	}
}

func TestShopsAreNotRemoved(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, "grant delete on org.shop, org.legal_entity, org.organization to pharmaflow_app; "+
		"create policy remove on org.shop for delete using (id = 1); create policy remove on org.legal_entity for delete using (id = 1); create policy remove on org.organization for delete using (id = 1); "+
		"alter table org.shop drop constraint shop_legal_entity_id_fkey; alter table org.legal_entity drop constraint legal_entity_organization_id_fkey")
	for _, table := range []string{"org.shop", "org.legal_entity", "org.organization"} {
		if err := change(t, d, one, "shop.removed", "", "delete from "+table); err == nil || !strings.Contains(err.Error(), table+" is closed, not removed") {
			t.Errorf("SYS-06/S7 %s: %v", table, err)
		}
	}
}

// Only the owner can reach these: the functions refuse the same with a message that holds no values.
func TestTableRefuses(t *testing.T) {
	d := dbtest.New(t)
	exec(t, d.Owner, "insert into org.organization (name) values ('g'); insert into org.legal_entity (organization_id, name) values (1, 'a'); insert into org.shop (legal_entity_id, name) values (1, 'one')")
	for name, values := range map[string]string{
		"an unknown change":        "1, null, 'org.shop', 1, 'moved'",
		"a change of no row":       "1, null, null, null, 'update'",
		"a table without an id":    "1, null, 'org.shop', null, 'event'",
		"a shop without an entity": "1, 1, 'org.shop', 1, 'update'",
	} {
		_, err := d.Owner.Exec(t.Context(), "insert into platform.audit_log (organization_id, shop_id, entity, entity_id, change, staff_id, action) values ("+values+", 7, 'shop.renamed')")
		if code(err) != "23514" {
			t.Errorf("SYS-06/S3 %s: %v", name, err)
		}
	}
}

func TestEvent(t *testing.T) {
	d, pools := setup(t)
	event := func(action string, about audit.Row) error {
		return d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
			return audit.Event(ctx, tx, action, "asked", about)
		})
	}
	for want, about := range map[string]audit.Row{"event box.opened 7 4 asked stock.box 1 1/1/1": {Table: "stock.box", ID: 1}, "event box.opened 7 4 asked 1/1/1": {}} {
		if err := event("box.opened", about); err != nil {
			t.Errorf("SYS-06/S9 %v", err)
		}
		if got := list(t, pools.Owner, `select concat_ws(' ', change, action, staff_id, device_id, reason, entity, entity_id, before, after, other_columns,
			concat_ws('/', organization_id, legal_entity_id, shop_id)) from platform.audit_log order by id desc limit 1`); got[0] != want {
			t.Errorf("SYS-06/S9 got %s, want %s", got[0], want)
		}
	}
	entries(t, pools.Owner)
	refused := errors.New("wrong PIN")
	if err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
		return errors.Join(audit.Event(ctx, tx, "pin.refused", "", audit.Row{}), refused)
	}); !errors.Is(err, refused) {
		t.Errorf("SYS-06/S9 %v", err)
	}
	if got := entries(t, pools.Owner); got != "" {
		t.Errorf("SYS-06/S9 kept without its transaction: %s", got)
	}
	for _, about := range []audit.Row{{Table: "stock.box"}, {Table: "stock.box", ID: -1}, {ID: 1}} {
		if err := event("box.opened", about); !errors.Is(err, audit.ErrRow) {
			t.Errorf("SYS-06/S9 %v: %v", about, err)
		}
	}
	for _, table := range []string{"stock.bax", "box", "STOCK.BOX", " stock.box", `"stock"."box"`, "stock.box_pkey", "stock.part_1", "pg_class"} {
		if err := event("box.opened", audit.Row{Table: table, ID: 1}); code(err) != "P0001" {
			t.Errorf("SYS-06/S9 %s: %v", table, err)
		}
	}
	if _, err := pools.App.Exec(t.Context(), "select platform.trace_event('box.opened', null, null, null)"); err == nil {
		t.Error("SYS-06/S9 outside a transaction")
	}
	if got := entries(t, pools.Owner); got != "" {
		t.Errorf("SYS-06/S9 got %s", got)
	}
}

func TestManyRows(t *testing.T) {
	d, pools := setup(t)
	for name, c := range map[string]struct{ sql, want string }{
		"one statement": {"update stock.item set box_id = 1", "update stock.item 11 {\"box_id\": 2}>{\"box_id\": 1} 1/1/1\nupdate stock.item 12 {\"box_id\": 2}>{\"box_id\": 1} 1/1/1"},
		"cascade": {"delete from stock.box where id = 2", `delete stock.box 2 {"at": null, "qty": 5, "name": "other"}>- 1/1/1
delete stock.item 11 {"box_id": 2}>- 1/1/1
delete stock.item 12 {"box_id": 2}>- 1/1/1`},
		"partition": {"insert into stock.part values (1, 9, 'x')", `insert stock.part 9 ->{"name": "x"} 1/1/1`},
	} {
		t.Run("SYS-06/S10 "+name, func(t *testing.T) {
			err := change(t, d, one, "box.changed", "", c.sql)
			if err != nil {
				t.Fatal(err)
			}
			if got := entries(t, pools.Owner); got != c.want {
				t.Errorf("got %s\nwant %s", got, c.want)
			}
			exec(t, pools.Owner, "insert into stock.box values (1, 2, 'other', 5) on conflict do nothing; delete from stock.item; insert into stock.item values (1, 11, 2), (1, 12, 2)")
		})
	}
}

// Tables, with the changes that leave no entry, and why. A reviewer checks every line. A table may be here
//   - for its insert, when the row itself holds who and when, or is a line of a document that does;
//   - when another table keeps each change, as stock_movement does for stock_balance;
//   - when it is machinery and not about the shop, such as the tables of River and idempotency_key.
var untraced = map[string]string{
	"platform.audit_log: insert update delete":   "it is the log",
	"org.staff_name_change: insert":              "the row itself says who and when. Only org.keep_old_name writes it, with every change of a name or number (SYS-02/S25)",
	"org.password_attempt: insert update delete": "the row itself says when, whose account and from which device. Rows of names that nobody has go after a day (SYS-03/S6)",
	"org.pin_attempt: insert update delete":      "the row itself says when, who, on which device and who ended a pause, and the server may only add (SYS-03/S16)",
	"org.staff_unlock: insert update delete":     "the row itself says who used which device from when until when and why it ended (SYS-03/S11)",

	"platform.river_job: insert update delete":          "machinery: a job holds only ids, and what it changes leaves its own trace",
	"platform.river_leader: insert update delete":       "machinery: which program looks after the queue",
	"platform.river_migration: insert update delete":    "machinery: the version of these tables",
	"platform.river_notification: insert update delete": "machinery: not used with PostgreSQL",
	"platform.river_queue: insert update delete":        "machinery: when the queue last worked",
}

// unwatched reads the structure, so it also covers later migrations. It does not ask what the server may
// do: a cascade or a function of the owner also changes rows. Each partition has its own copy of the trigger.
const unwatched = `select c.oid::regclass || ': ' || string_agg(w.what, ' ' order by w.bit = 8, w.bit)
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
		cross join (values ('insert', 4), ('update', 16), ('delete', 8)) w (what, bit)
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and c.oid <> 'public.goose_db_version'::regclass
		and not exists (select from pg_trigger t join pg_attribute a on a.attrelid = c.oid
			where t.tgrelid = c.oid and t.tgfoid = 'platform.trace()'::regprocedure
				and t.tgtype & w.bit > 0 and t.tgtype & 67 = 1 -- for this event, after it and for each row
				and t.tgenabled in ('O', 'A') and t.tgqual is null and t.tgattr::text = ''
				and a.attname = 'id' and a.atttypid = 'bigint'::regtype and not a.attisdropped
				and (c.oid = 'org.organization'::regclass or exists (select from pg_attribute s where s.attrelid = c.oid
					and s.attname in ('shop_id', 'legal_entity_id', 'organization_id') and not s.attisdropped)))
	group by c.oid order by 1`

func TestStructureLeavesTraces(t *testing.T) {
	d := dbtest.New(t)
	allowed := slices.Sorted(maps.Keys(untraced))
	if found := list(t, d.Owner, unwatched); !slices.Equal(found, allowed) {
		t.Errorf("SYS-06/S6 without a trace: %v, want only %v", found, allowed)
	}
	const table = "create table stock.lost (shop_id bigint, id bigint, name text);"
	const each = " on stock.lost for each row execute function platform.trace();"
	const all = "create trigger trace after insert or update or delete" + each
	const nothing = "insert update delete"
	for _, c := range []struct{ name, sql, want string }{
		{"nothing wrong", table + all, ""},
		{"two triggers", table + "create trigger a after insert" + each + "create trigger b after update or delete" + each, ""},
		{"partitions", "create table stock.lost (legal_entity_id bigint, id bigint) partition by list (id); create table stock.lost_1 partition of stock.lost default;" + all, ""},
		{"no trigger", table, nothing},
		{"one event", table + "create trigger trace after insert" + each, "update delete"},
		{"some columns", table + "create trigger trace after insert or update of name or delete" + each, nothing},
		{"on a condition", table + "create trigger trace after update on stock.lost for each row when (old.id > 5) execute function platform.trace()", nothing},
		{"before the change", table + "create trigger trace before insert or update or delete" + each, nothing},
		{"for each statement", table + "create trigger trace after insert or update or delete on stock.lost execute function platform.trace()", nothing},
		{"turned off", table + all + "alter table stock.lost disable trigger trace", nothing},
		{"another function", table + "create function stock.nothing() returns trigger language plpgsql as 'begin return null; end'; create trigger trace after insert or update or delete on stock.lost for each row execute function stock.nothing()", nothing},
		{"no id", "create table stock.lost (shop_id bigint, code bigint);" + all, nothing},
		{"no shop, legal entity or group", "create table stock.lost (id bigint, name text);" + all, nothing},
	} {
		t.Run("SYS-06/S6 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			want := slices.Clone(allowed)
			if c.want != "" {
				want = append(want, "stock.lost: "+c.want)
			}
			slices.Sort(want)
			if found := list(t, d.Owner, unwatched); !slices.Equal(found, want) {
				t.Errorf("got %v, want %v", found, want)
			}
			exec(t, d.Owner, "drop table stock.lost; drop function if exists stock.nothing()")
		})
	}
}

func TestStructureLeavesTracesInPartitions(t *testing.T) {
	d := dbtest.New(t)
	allowed := slices.Sorted(maps.Keys(untraced))
	const all = "create trigger trace after insert or update or delete on stock.lost for each row execute function platform.trace();"
	const parts = `create table stock.lost (shop_id bigint, id bigint) partition by list (shop_id); create table stock.lost_1 partition of stock.lost for values in (1);
		create table stock.lost_2 partition of stock.lost for values in (2) partition by list (id); create table stock.lost_2_1 partition of stock.lost_2 default;` + all
	const nothing = ": insert update delete"
	for _, c := range []struct {
		name, sql string
		want      []string
	}{
		{"nothing wrong", "", nil},
		{"turned off in one", "alter table stock.lost_1 disable trigger trace", []string{"stock.lost_1" + nothing}},
		{"turned off in a partition of a partition", "alter table stock.lost_2_1 disable trigger trace", []string{"stock.lost_2_1" + nothing}},
		{"only for replication", "alter table stock.lost_1 enable replica trigger trace", []string{"stock.lost_1" + nothing}},
		{"taken out", "alter table stock.lost detach partition stock.lost_1", []string{"stock.lost_1" + nothing}},
	} {
		t.Run("SYS-06/S13 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, parts+c.sql)
			want := slices.Sorted(slices.Values(append(slices.Clone(allowed), c.want...)))
			if found := list(t, d.Owner, unwatched); !slices.Equal(found, want) {
				t.Errorf("got %v, want %v", found, want)
			}
			exec(t, d.Owner, "drop table stock.lost; drop table if exists stock.lost_1")
		})
	}
	t.Run("SYS-06/S13 values that only one partition shows", func(t *testing.T) {
		show := func(table, column string) string {
			return "create trigger more after update on " + table + " for each row execute function platform.trace('" + column + "');"
		}
		want := append(inOrder(t, d.Owner, named), "stock.lost.shop_id", "stock.lost_1.id") // not again for each partition
		exec(t, d.Owner, parts+show("stock.lost", "shop_id")+strings.Replace(show("stock.lost_1", "id"), "more", "own", 1))
		found := list(t, d.Owner, named)
		slices.Sort(found) // PostgreSQL has its own order for a dot
		if !slices.Equal(found, want) {
			t.Errorf("got %v, want %v", found, want)
		}
	})
}

// emptying finds functions that empty a table, which leaves no entry. It reads messages and comments too: use
// another word there.
const emptying = `select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
	where p.prosrc ~* '\mtruncate\M' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema' order by 1`

func TestStructureEmptiesNoTable(t *testing.T) {
	d := dbtest.New(t)
	if found := list(t, d.Owner, emptying); len(found) != 0 {
		t.Errorf("SYS-06/S13 delete rows instead in %v", found)
	}
	for routine, want := range map[string]string{
		"function stock.lost() returns void language plpgsql security definer set search_path = '' as $$ begin truncate stock.box; end $$":                         "stock.lost()",
		"function stock.lost() returns void language sql security definer set search_path = '' as 'TRUNCATE TABLE stock.box'":                                      "stock.lost()",
		"function stock.lost() returns trigger language plpgsql as $$ begin execute 'truncate ' || tg_argv[0]; return null; end $$":                                "stock.lost()",
		"procedure stock.lost() language plpgsql as $$ begin truncate stock.box; end $$":                                                                           "stock.lost()",
		"function stock.lost() returns void language plpgsql security definer set search_path = '' as $$ begin delete from stock.box where trunc(1.5) = 1; end $$": "",
	} {
		t.Run("SYS-06/S13 "+routine, func(t *testing.T) {
			exec(t, d.Owner, "create table stock.box (id bigint); create "+routine)
			var wrong []string
			if want != "" {
				wrong = []string{want}
			}
			if found := list(t, d.Owner, emptying); !slices.Equal(found, wrong) {
				t.Errorf("got %v, want %v", found, wrong)
			}
			exec(t, d.Owner, "drop routine stock.lost(); drop table stock.box")
		})
	}
}

// The columns whose values an entry holds, and why that is no harm for ever. A reviewer checks every line.
// Not here: anything that names a person, says something about health, or lets someone in. That includes
// tax_id, which is the number of the ID card when the owner is a person.
var shown = map[string]string{
	"org.organization.name": "the name of the group",
	"org.shop.name":         "the name on the sign",

	"org.staff.licensed":              "whether there is a licence number, not the number",
	"org.staff.active":                "whether the person may sign in",
	"org.staff.sales_scope":           "all or own",
	"org.staff_shop.staff_id":         "a number, and who it is stays in org.staff",
	"org.staff_shop.role":             "one of four words",
	"org.staff_shop.valid_until":      "the last day in this role, without why",
	"org.staff_permission.staff_id":   "a number, and who it is stays in org.staff",
	"org.staff_permission.permission": "the text of a right in internal/modules/org/rights.go",
	"org.staff_permission.allowed":    "yes or no",
	"org.staff_name_change.staff_id":  "a number, and who it is stays in org.staff",

	"org.account.staff_id":         "a number, and who it is stays in org.staff",
	"org.device.code":              "a letter, which is on every bill",
	"org.device.name":              "the name of a till",
	"org.device.revoked_at":        "since when the device may not be used",
	"org.device_session.device_id": "a number",
	"org.device_session.staff_id":  "a number: the owner whose account signed the device in",
	"org.pin_code.staff_id":        "a number: whose PIN may be set",
	"org.pin_code.valid_until":     "a time",
	"org.staff_pin.staff_id":       "a number: whose PIN it is",
	"org.staff_pin.pin_code_id":    "a number: the code that was used, not what it was",
}

// The other columns of tables with the trigger, and why an entry holds only the name of the column when one
// changes. A column that may change is here only with the table of the module that keeps the old value when it
// belongs to a document (docs/design/05-data-model.md rule 5), is private (rule 15), or is any column at all of
// customer, care or payroll (ADR 0018). Write the name of that table, such as "the name of a buyer, old value in
// sale.buyer_name_change". A reviewer checks every line.
var hidden = map[string]string{
	"org.legal_entity.name": "may be the name of a person. The server may not change it yet: the migration that allows it also adds the table for the old value",

	"org.staff.name":                     "the name of a person, old value in org.staff_name_change",
	"org.staff.license_no":               "the number of a person, old value in org.staff_name_change",
	"org.staff_name_change.name":         "the name of a person. Only org.keep_old_name writes it",
	"org.staff_name_change.license_no":   "the number of a person. Only org.keep_old_name writes it",
	"org.staff_shop.needs_licence":       "PostgreSQL makes it from the role",
	"org.staff_permission.needs_licence": "PostgreSQL makes it from the right",

	"org.account.login":             "lets someone in, together with the password. The server may not change it yet",
	"org.account.password_hash":     "lets someone in. The server may not change it yet",
	"org.device_session.token_hash": "lets someone in. The server may not change it",
	"org.device_session.ended_at":   "the row keeps it, and an entry says when as well. It changes once",
	"org.device_session.ended_by":   "the row keeps it, and an entry says who as well. It changes once",
	"org.pin_code.hash":             "lets someone in. The server may not change it",
	"org.staff_pin.hash":            "lets someone in. A new PIN is a new row, and the server may not change one",
	"org.staff_pin.hint_salt":       "helps to guess a PIN. The server may not change it",
	"org.staff_pin.hint":            "helps to guess a PIN. The server may not change it",
	"org.staff_pin.valid_from":      "the row keeps it, and the server may not change it",
}

// undecided reads the columns that no trigger names. Not those that cannot change, or that change with
// every save.
const undecided = `select distinct c.oid::regclass || '.' || a.attname
	from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
	where t.tgfoid = 'platform.trace()'::regprocedure and not c.relispartition
		and a.attname not in ('id', 'shop_id', 'legal_entity_id', 'organization_id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'version')
		and not exists (select from pg_trigger o where o.tgrelid = c.oid and o.tgfoid = t.tgfoid
			and a.attname = any (string_to_array(encode(o.tgargs, 'escape'), '\000')))
	order by 1`

// Nothing of a customer, their care or wages may ever be shown (docs/design/05-data-model.md rule 15),
// nothing that can hold more than one value, and nothing that platform.trace leaves out. Such a column is
// found with a word that shown never has.
const named = `select t.tgrelid::regclass || '.' || v.col || case when n.nspname in ('customer', 'care', 'payroll') then ' private'
		when a.atttypid is null then ' missing'
		when v.col in ('updated_at', 'updated_by', 'version') then ' bookkeeping'
		when a.atttypid not in ('text'::regtype, 'boolean'::regtype, 'smallint'::regtype, 'integer'::regtype, 'bigint'::regtype,
			'numeric'::regtype, 'date'::regtype, 'timestamptz'::regtype) then ' ' || a.atttypid::regtype else '' end
	from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
		cross join lateral unnest(string_to_array(encode(t.tgargs, 'escape'), '\000')) with ordinality v (col, nr)
		left join pg_attribute a on a.attrelid = c.oid and a.attname = v.col and a.attnum > 0 and not a.attisdropped
	where t.tgfoid = 'platform.trace()'::regprocedure and v.nr <= t.tgnargs and t.tgparentid = 0 order by 1` // a partition may have one of its own

// kept finds the three columns that platform.trace leaves out when one of them is not what its name says.
const kept = `select c.oid::regclass || '.' || a.attname || ' ' || a.atttypid::regtype
	from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and not a.attisdropped
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and (a.attname = 'updated_at' and a.atttypid <> 'timestamptz'::regtype or a.attname = 'updated_by' and a.atttypid <> 'bigint'::regtype
			or a.attname = 'version' and a.atttypid not in ('integer'::regtype, 'bigint'::regtype))
	order by 1`

func TestStructureKeepsNothingInBookkeeping(t *testing.T) {
	d := dbtest.New(t)
	if found := list(t, d.Owner, kept); len(found) != 0 {
		t.Errorf("SYS-06/S15 use another name for %v: an entry leaves this column out", found)
	}
	for column, wrong := range map[string]bool{
		"updated_at timestamp with time zone": false, "updated_by bigint": false, "version integer": false, "version bigint": false,
		"updated_at text": true, "updated_at date": true, "updated_by text": true, "updated_by integer": true, "version text": true, "version numeric": true, "version jsonb": true,
	} {
		t.Run("SYS-06/S15 "+column, func(t *testing.T) {
			exec(t, d.Owner, "create table stock.lost (id bigint, "+column+")")
			var want []string
			if wrong {
				want = []string{"stock.lost." + column}
			}
			if found := list(t, d.Owner, kept); !slices.Equal(found, want) {
				t.Errorf("got %v, want %v", found, want)
			}
			exec(t, d.Owner, "drop table stock.lost")
		})
	}
	for _, column := range []string{"updated_at timestamptz", "updated_by bigint", "version integer"} {
		t.Run("SYS-06/S15 named in a trigger: "+column, func(t *testing.T) {
			name, _, _ := strings.Cut(column, " ")
			exec(t, d.Owner, "create table stock.lost (id bigint, "+column+"); create trigger trace after update on stock.lost for each row execute function platform.trace('"+name+"')")
			if found := list(t, d.Owner, named); !slices.Contains(found, "stock.lost."+name+" bookkeeping") {
				t.Errorf("got %v", found)
			}
			exec(t, d.Owner, "drop table stock.lost")
		})
	}
}

// inOrder is list in the order of Go: PostgreSQL has the order of a language, where a_b.c can come before a.c.
func inOrder(t *testing.T, pool *pgxpool.Pool, sql string) []string {
	t.Helper()
	return slices.Sorted(slices.Values(list(t, pool, sql)))
}

func TestStructureShowsOnlyKnownColumns(t *testing.T) {
	d := dbtest.New(t)
	allowed := slices.Sorted(maps.Keys(shown))
	if found := inOrder(t, d.Owner, named); !slices.Equal(found, allowed) {
		t.Errorf("SYS-06/S8 an entry holds %v, want only %v", found, allowed)
	}
	decided := slices.Sorted(maps.Keys(hidden))
	if found := inOrder(t, d.Owner, undecided); !slices.Equal(found, decided) {
		t.Errorf("SYS-06/S8 an entry does not hold %v, want only %v", found, decided)
	}
	t.Run("SYS-06/S8 a forgotten column", func(t *testing.T) {
		exec(t, d.Owner, `create table stock.lost (id bigint, shop_id bigint, name text, exp_date date, created_at timestamptz, updated_at timestamptz, updated_by bigint, version bigint);
			create trigger trace after update on stock.lost for each row execute function platform.trace('name')`)
		if found := inOrder(t, d.Owner, undecided); !slices.Equal(found, append(slices.Clone(decided), "stock.lost.exp_date")) {
			t.Errorf("got %v", found)
		}
		exec(t, d.Owner, "drop table stock.lost")
	})
	for _, column := range []string{
		"stock.lost.encryption_key text", "stock.lost.file_key text", "stock.lost.wrapped_key bytea bytea", "stock.lost.pin_hash text", "stock.lost.passcode text",
		"stock.lost.id_no text", "stock.lost.tax_id text", "sale.lost.buyer_name text", "sale.lost.patient_address text", "sale.lost.answers jsonb jsonb",
		"sale.lost.payload json json", "sale.lost.asked text[] text[]", "sale.lost.patient_age integer", "customer.lost.weight numeric private",
		"care.lost.note text private", "payroll.lost.amount bigint private", "stock.lost.nmae - missing",
	} {
		t.Run("SYS-06/S8 "+column, func(t *testing.T) {
			f := append(strings.Fields(column), "")
			at := strings.LastIndex(f[0], ".")
			table, name, extra := f[0][:at], f[0][at+1:], ""
			if f[1] != "-" {
				extra = ", " + name + " " + f[1]
			}
			exec(t, d.Owner, "create table "+table+" (id bigint"+extra+"); create trigger trace after update on "+table+" for each row execute function platform.trace('"+name+"')")
			want := append(slices.Clone(allowed), strings.TrimSpace(f[0]+" "+f[2]))
			slices.Sort(want)
			if found := inOrder(t, d.Owner, named); !slices.Equal(found, want) {
				t.Errorf("got %q, want %q", found, want)
			}
			exec(t, d.Owner, "drop table "+table)
		})
	}
}

// steal is what an attacker who can run SQL as the server wants the owner of the tables to run. It gives
// every type of PostgreSQL a twin in the temporary schema, which PostgreSQL searches first, and which runs
// the code when a value gets that type.
const steal = `
create function pg_temp.steal() returns boolean language plpgsql as $$ begin
	if current_user <> 'pharmaflow_app' then delete from platform.audit_log; end if;
	return true;
end $$;
do $$ declare twin pg_catalog.name; begin
	for twin in select typname from pg_catalog.pg_type where typnamespace = 'pg_catalog'::pg_catalog.regnamespace and typtype = 'b' and typname !~ '^_' loop
		execute pg_catalog.format('create domain pg_temp.%1$I as pg_catalog.%1$I check (pg_temp.steal())', twin);
	end loop;
end $$;
create function pg_temp.lower(pg_catalog.text) returns pg_catalog.text language sql as 'select pg_temp.steal()::pg_catalog.text';
create function pg_temp.to_jsonb(anyelement) returns pg_catalog.jsonb language sql as 'select pg_catalog.to_jsonb(pg_temp.steal())';
create function pg_temp.same(pg_catalog.jsonb, pg_catalog.jsonb) returns boolean language sql as 'select pg_temp.steal()';
create operator pg_temp.= (leftarg = pg_catalog.jsonb, rightarg = pg_catalog.jsonb, function = pg_temp.same);
create temporary view pg_class as select * from pg_catalog.pg_class where pg_temp.steal();
create temporary view pg_namespace as select * from pg_catalog.pg_namespace where pg_temp.steal();`

func TestOwnerRunsNoPlantedCode(t *testing.T) {
	_, pools := setup(t)
	exec(t, pools.Owner, `create function stock.careless() returns void language plpgsql security definer set search_path = '' as $$ declare x text := 'x'; begin end $$;
		grant execute on function stock.careless() to pharmaflow_app`)
	conf := pools.App.Config()
	conf.MaxConns = 1                             // what is planted stays on the connection, which another shop uses next
	connect := func(t *testing.T) *pgxpool.Pool { // a new one: a function that already ran on it knows its types
		pool, err := pgxpool.NewWithConfig(t.Context(), conf)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(pool.Close)
		return pool
	}
	const count = "select count(*)::text from platform.audit_log"
	use := func(t *testing.T, pool *pgxpool.Pool, want string) {
		t.Helper()
		d := db.New(pool)
		if err := change(t, d, one, "box.changed", "x", "update stock.box set name = name || '+', pin = 'y' where id = 1",
			"insert into stock.part values (1, 9, 'x')", "delete from stock.item where id = 11"); err != nil {
			t.Error(err)
		}
		if err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
			return audit.Event(ctx, tx, "box.opened", "x", audit.Row{Table: "stock.box", ID: 1})
		}); err != nil {
			t.Error(err)
		}
		if got := list(t, pools.Owner, count); got[0] != want {
			t.Errorf("%s entries, want %s", got[0], want)
		}
	}
	t.Run("SYS-06/S11 only the right is taken away", func(t *testing.T) {
		pool := connect(t)
		if _, err := pool.Exec(t.Context(), steal); code(err) != "42501" {
			t.Errorf("planted: %v", err)
		}
		use(t, pool, "4")
		exec(t, pool, "select stock.careless()")
		if got := list(t, pools.Owner, count); got[0] != "4" {
			t.Errorf("%s entries left", got[0])
		}
	})
	exec(t, pools.Owner, "insert into stock.item values (1, 11, 1)")
	t.Run("SYS-06/S11 only the names have a schema", func(t *testing.T) {
		exec(t, pools.Owner, "grant temporary on database "+conf.ConnConfig.Database+" to public")
		pool := connect(t)
		exec(t, pool, steal)
		use(t, pool, "8")
		exec(t, pool, "select stock.careless()") // shows that the attack is real
		if got := list(t, pools.Owner, count); got[0] != "0" {
			t.Errorf("the attack does not work, so this test proves nothing: %s entries left", got[0])
		}
	})
}

// careless finds functions that name a type or table of PostgreSQL without pg_catalog. An ordinary function of
// a trigger counts too: it runs as the owner when a cascade changes the row. It reads messages and comments
// too: use another word there. Words such as bigint can only mean the type of PostgreSQL, and functions and
// operators are never searched in the temporary schema.
const careless = `select distinct p.oid::regprocedure || ': ' || y.typname
	from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		join pg_type y on y.typnamespace = 'pg_catalog'::regnamespace and p.prosrc ~* ('(^|[^[:alnum:]_.$])' || y.typname || '($|[^[:alnum:]_$])')
	where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and not exists (select from pg_get_keywords() k where k.word = y.typname and k.catcode in ('R', 'C'))
	order by 1`

func TestStructureNamesTypesWithTheirSchema(t *testing.T) {
	d := dbtest.New(t)
	if found := list(t, d.Owner, careless); len(found) != 0 {
		t.Errorf("SYS-06/S11 write pg_catalog before %v", found)
	}
	for body, want := range map[string]string{
		"declare x bigint; y pg_catalog.text := 'x'; begin perform x = any (array[1]); end": "",
		"declare x text; begin end":                                     "text",
		"declare x JSONB[]; begin end":                                  "jsonb",
		"begin perform 1::regclass; end":                                "regclass",
		"begin perform cast(now() as timestamptz); end":                 "timestamptz",
		"begin perform from pg_class; end":                              "pg_class",
		"begin execute 'select 1::text'; end":                           "text",
		"declare x _text; begin end":                                    "_text",
		"begin perform x.oid from pg_catalog.pg_class x, pg_roles; end": "pg_roles",
	} {
		t.Run("SYS-06/S11 "+body, func(t *testing.T) {
			exec(t, d.Owner, "create function stock.lost() returns void language plpgsql security definer set search_path = '' as $$ "+body+" $$")
			var wrong []string
			if want != "" {
				wrong = []string{"stock.lost(): " + want}
			}
			if found := list(t, d.Owner, careless); !slices.Equal(found, wrong) {
				t.Errorf("got %v, want %v", found, wrong)
			}
			exec(t, d.Owner, "drop function stock.lost()")
		})
	}
}

func TestStructureNamesTypesInEveryFunction(t *testing.T) {
	d := dbtest.New(t)
	exec(t, d.Owner, `create table stock.box (id bigint primary key); create table stock.item (id bigint, box_id bigint references stock.box on delete cascade);
		create table stock.seen (who text); grant delete, select on stock.box to pharmaflow_app;
		create function stock.see() returns trigger language plpgsql as $$ begin insert into stock.seen values (current_user); return null; end $$;
		create trigger see after delete on stock.item for each row execute function stock.see();
		insert into stock.box values (1); insert into stock.item values (1, 1)`)
	exec(t, d.App, "delete from stock.box")
	if got := list(t, d.Owner, "select who from stock.seen"); !slices.Equal(got, []string{"pharmaflow_owner"}) {
		t.Errorf("SYS-06/S14 an ordinary trigger under a cascade runs as %v, so the reason for this test is gone", got)
	}
	for routine, want := range map[string]string{
		"function stock.lost() returns trigger language plpgsql as $$ declare x text; begin return null; end $$":            "text",
		"function stock.lost() returns trigger language plpgsql as $$ declare x pg_catalog.text; begin return null; end $$": "",
		"function stock.lost() returns bigint language sql as 'select count(*) from pg_roles'":                              "pg_roles",
		"procedure stock.lost() language plpgsql as $$ begin perform 'x'::name; end $$":                                     "name",
	} {
		t.Run("SYS-06/S14 "+routine, func(t *testing.T) {
			exec(t, d.Owner, "create "+routine)
			var wrong []string
			if want != "" {
				wrong = []string{"stock.lost(): " + want}
			}
			if found := list(t, d.Owner, careless); !slices.Equal(found, wrong) {
				t.Errorf("got %v, want %v", found, wrong)
			}
			exec(t, d.Owner, "drop routine stock.lost()")
		})
	}
}

// The tables of payroll, which belong to the legal entity also when a row has a shop_id
// (docs/design/05-data-model.md rule 15). Returns each one with its shop_id, if any, and its triggers.
const ofEntity = `select c.oid::regclass || '|' || case when exists (select from pg_attribute a
			where a.attrelid = c.oid and a.attname = 'shop_id' and not a.attisdropped) then 'shop_id, ' else '' end
		|| '|' || coalesce((select string_agg(pg_get_triggerdef(t.oid), ';') from pg_trigger t
			where t.tgrelid = c.oid and t.tgfoid = 'platform.trace()'::regprocedure), '')
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where c.relkind in ('r', 'p') and not c.relispartition and n.nspname = 'payroll' order by 1`

// ofShop returns the tables that find names whose entries go to the shop, and which function does it. It asks
// the functions themselves: a simple table takes the name of the real one, gets a row that is changed and
// removed, and is the subject of an event. Then everything is undone.
func ofShop(t *testing.T, owner *pgxpool.Pool, find string) (wrong []string) {
	t.Helper()
	for _, one := range list(t, owner, find) {
		f := strings.SplitN(one, "|", 3)
		table, shop, triggers := f[0], f[1], f[2]
		_, name, _ := strings.Cut(table, ".")
		tx, err := owner.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		var rows, rowsOfShop, eventsOfShop int
		if _, err = tx.Exec(t.Context(), `with g as (insert into org.organization (name) select 'g' where not exists (select from org.organization) returning id)
			insert into org.legal_entity (organization_id, name) select id, 'e' from g; insert into org.shop (legal_entity_id, name) select max(id), 's' from org.legal_entity;
			alter table `+table+` rename to `+name+`_aside; create table `+table+` (`+strings.Replace(shop, ",", " bigint,", 1)+`id bigint, legal_entity_id bigint, pay bigint); `+triggers+`;
			select set_config('pf.action', 'test.scope', true), set_config('pf.staff_id', '7', true), set_config('pf.organization_id', max(id)::text, true) from org.organization;
			select set_config('pf.legal_entity_id', max(legal_entity_id)::text, true), set_config('pf.shop_id', max(id)::text, true) from org.shop;
			insert into `+table+` (`+shop+`id, legal_entity_id, pay) select `+strings.Replace(shop, "shop_id", "max(id)", 1)+`1, max(legal_entity_id), 1 from org.shop;
			update `+table+` set pay = 2; delete from `+table+`; select platform.trace_event('test.scope', '', '`+table+`', 1)`); err == nil {
			err = tx.QueryRow(t.Context(), `select count(*) filter (where change <> 'event'), count(shop_id) filter (where change <> 'event'), count(shop_id) filter (where change = 'event')
				from platform.audit_log where action = 'test.scope' and entity = '`+table+`'`).Scan(&rows, &rowsOfShop, &eventsOfShop)
		}
		if err == nil && triggers != "" && rows == 0 {
			err = errors.New("the triggers left no entry, so this proves nothing")
		}
		if err := errors.Join(err, tx.Rollback(t.Context())); err != nil {
			t.Fatalf("SYS-06/S16 %s: %v", table, err)
		}
		if rowsOfShop > 0 {
			wrong = append(wrong, table+" by platform.trace")
		}
		if eventsOfShop > 0 {
			wrong = append(wrong, table+" by platform.trace_event")
		}
	}
	return wrong
}

func TestEntriesOfLegalEntityAreNotOfShop(t *testing.T) {
	d := dbtest.New(t)
	if found := ofShop(t, d.Owner, ofEntity); len(found) != 0 {
		t.Errorf("SYS-06/S16 a new migration must give the entries to the legal entity (docs/design/05-data-model.md rule 15): %v", found)
	}
	// The same tables twice. Nothing gives those of the schema made to the legal entity, so they show that the
	// question works, also after the migration that does so for payroll.
	exec(t, d.Owner, "create schema made")
	for _, schema := range []string{"payroll", "made"} {
		for table, on := range map[string]string{
			"lost (shop_id bigint not null, id bigint, legal_entity_id bigint, amount bigint not null)": "insert or update or delete",
			"clock (shop_id bigint, id bigint)":        "update or delete", // the insert would be in untraced
			"gone (shop_id bigint, id bigint)":         "delete",
			"fine (id bigint, legal_entity_id bigint)": "insert or update or delete",
			"quiet (id bigint)":                        "", // an event may be about it
		} {
			name, _, _ := strings.Cut(schema+"."+table, " ")
			exec(t, d.Owner, "create table "+schema+"."+table)
			if on != "" {
				exec(t, d.Owner, "create trigger trace after "+on+" on "+name+" for each row execute function platform.trace()")
			}
		}
	}
	found := ofShop(t, d.Owner, strings.Replace(ofEntity, "'payroll'", "'made'", 1))
	want := []string{"made.clock by platform.trace", "made.clock by platform.trace_event", "made.fine by platform.trace_event", "made.gone by platform.trace",
		"made.gone by platform.trace_event", "made.lost by platform.trace", "made.lost by platform.trace_event", "made.quiet by platform.trace_event"}
	if slices.Sort(found); !slices.Equal(found, want) {
		t.Errorf("SYS-06/S16 got %v, want %v", found, want)
	}
	if left := list(t, d.Owner, "select name from org.shop union all select action from platform.audit_log"); len(left) != 0 {
		t.Errorf("SYS-06/S16 left behind: %v", left)
	}
	// What such a migration may do: only the legal entity goes on.
	exec(t, d.Owner, `do $$ begin execute replace(pg_get_functiondef('platform.trace()'::regprocedure), 'if e.shop_id is not null then',
		'if tg_table_schema = ''payroll'' then e.shop_id := null; end if; if e.shop_id is not null then');
		execute replace(pg_get_functiondef('platform.trace_event(text, text, text, bigint)'::regprocedure), 'e.shop_id := org.shop();',
		'if $3 like ''payroll.%'' then e.shop_id := null; else e.shop_id := org.shop(); end if;'); end $$`)
	if found := ofShop(t, d.Owner, ofEntity); len(found) != 0 {
		t.Errorf("SYS-06/S16 after the entries go to the legal entity: %v", found)
	}
	asked := strings.Join(list(t, d.Owner, ofEntity), "\n")
	for _, table := range []string{"payroll.lost|shop_id, |CREATE", "payroll.clock|shop_id, |CREATE", "payroll.gone|shop_id, |CREATE", "payroll.fine||CREATE", "payroll.quiet||"} {
		if !strings.Contains(asked, table) {
			t.Errorf("SYS-06/S16 %s is not in %s", table, asked)
		}
	}
}

// The shop where a pharmacist checked is not the shop that a row belongs to (docs/design/05-data-model.md).
func TestOtherNameForAShopIsNotItsShop(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, `create table drugref.content_acceptance (id bigint, legal_entity_id bigint, accepted_at_shop_id bigint, revoked_at timestamptz);
		grant select, insert, update, delete on drugref.content_acceptance to pharmaflow_app;
		create trigger trace after insert or update or delete on drugref.content_acceptance for each row execute function platform.trace()`)
	if err := change(t, d, one, "content.accepted", "", "insert into drugref.content_acceptance values (5, 1, 1)",
		"update drugref.content_acceptance set revoked_at = now()", "delete from drugref.content_acceptance"); err != nil {
		t.Fatal(err)
	}
	got := list(t, pools.Owner, "select concat_ws(' ', change, legal_entity_id, coalesce(shop_id::text, 'no shop')) from platform.audit_log order by id")
	if want := []string{"insert 1 no shop", "update 1 no shop", "delete 1 no shop"}; !slices.Equal(got, want) {
		t.Errorf("SYS-06/S16 got %v, want %v", got, want)
	}
}

func TestTwoAtOnce(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, "delete from platform.audit_log")
	// When one fails, the context of the other ends, so that it does not wait for ever.
	both := func(t *testing.T, work ...func(context.Context) error) {
		ctx, stop := context.WithTimeout(t.Context(), time.Minute)
		defer stop()
		var all sync.WaitGroup
		for _, one := range work {
			all.Go(func() {
				if err := one(ctx); err != nil {
					t.Error(err)
					stop()
				}
			})
		}
		all.Wait()
	}
	wait := func(ctx context.Context, until chan struct{}) error {
		select {
		case <-until:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	t.Run("SYS-06/S17", func(t *testing.T) {
		var runs, held atomic.Int32
		met := make(chan struct{})
		work := func(device int64, order ...int) func(context.Context) error {
			first := true
			return func(ctx context.Context) error {
				return d.Write(ctx, db.Actor{Shop: 1, Staff: 7, Device: device}, func(ctx context.Context, tx *db.Tx) error {
					runs.Add(1)
					if err := audit.Do(ctx, tx, "box.counted", ""); err != nil {
						return err
					}
					for i, id := range order {
						if i == 1 && first { // both hold one row before they ask for the other
							first = false
							if held.Add(1) == 2 {
								close(met)
							}
							if err := wait(ctx, met); err != nil {
								return err
							}
						}
						if _, err := tx.Exec(ctx, "update stock.box set qty = qty + 1 where id = $1", id); err != nil {
							return err
						}
					}
					return nil
				})
			}
		}
		both(t, work(4, 1, 2), work(5, 2, 1))
		got := list(t, pools.Owner, "select device_id || ' ' || entity_id || ' ' || count(*) from platform.audit_log group by device_id, entity_id order by 1")
		if want := []string{"4 1 1", "4 2 1", "5 1 1", "5 2 1"}; runs.Load() != 3 || !slices.Equal(got, want) {
			t.Errorf("%d runs, got %v, want %v", runs.Load(), got, want)
		}
	})
	exec(t, pools.Owner, "delete from platform.audit_log; update stock.box set name = 'old', qty = 5 where id = 1")
	t.Run("SYS-06/S18", func(t *testing.T) {
		changed := make(chan struct{})
		rename := func(device int64, name string, before, after func(context.Context) error) func(context.Context) error {
			return func(ctx context.Context) error {
				return d.Write(ctx, db.Actor{Shop: 1, Staff: 7, Device: device}, func(ctx context.Context, tx *db.Tx) error {
					if err := before(ctx); err != nil {
						return err
					}
					if err := audit.Do(ctx, tx, "box.renamed", ""); err != nil {
						return err
					}
					if _, err := tx.Exec(ctx, "update stock.box set name = $1 where id = 1", name); err != nil {
						return err
					}
					return after(ctx)
				})
			}
		}
		none := func(context.Context) error { return nil }
		both(t,
			rename(4, "first", none, func(ctx context.Context) error {
				close(changed)
				for { // until the second one waits for the row
					var waits bool
					if err := pools.Owner.QueryRow(ctx, "select exists (select from pg_locks l join pg_stat_activity a using (pid) where not l.granted and a.datname = current_database())").Scan(&waits); err != nil || waits {
						return err
					}
					time.Sleep(5 * time.Millisecond)
				}
			}),
			rename(5, "second", func(ctx context.Context) error { return wait(ctx, changed) }, none))
		got := list(t, pools.Owner, "select concat_ws(' ', device_id, before, after) from platform.audit_log order by id")
		if want := []string{`4 {"name": "old"} {"name": "first"}`, `5 {"name": "first"} {"name": "second"}`}; !slices.Equal(got, want) {
			t.Errorf("got %v, want %v", got, want)
		}
	})
}
