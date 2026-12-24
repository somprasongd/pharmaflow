package audit_test

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Shops 1 and 2 belong to legal entity 1, shop 3 to legal entity 2. An entry about a box may show its name.
const shops = `
insert into org.organization (name) values ('group');
insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'), (2, 'three');
create table stock.box (id bigint primary key, name text, qty bigint, pin text);
grant select, insert, update, delete on stock.box to pharmaflow_app;
create constraint trigger traced after insert or update or delete on stock.box
  deferrable initially deferred for each row execute function platform.needs_trace('name', 'qty');
insert into stock.box values (1, 'old', 5, 'x'), (2, 'other', 5, 'x');`

var (
	one     = db.Actor{Shop: 1, Staff: 7, Device: 4}
	renamed = audit.Entry{Action: "box.renamed", Entity: "stock.box", ID: 1, Changes: []audit.Change{{Column: "name", Before: "old", After: "new"}}}
)

func setup(t *testing.T) (*db.DB, *pgxpool.Pool) {
	d := dbtest.New(t)
	exec(t, d.Owner, shops)
	return db.New(d.App), d.Owner
}

func exec(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), sql); err != nil {
		t.Fatal(err)
	}
}

func list(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) []string {
	t.Helper()
	rows, err := pool.Query(t.Context(), sql, args...)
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

// run does the SQL and writes the entries in one transaction, and returns what Write says.
func run(t *testing.T, d *db.DB, who db.Actor, sql string, entries ...audit.Entry) error {
	t.Helper()
	return d.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error {
		if sql != "" {
			if _, err := tx.Exec(ctx, sql); err != nil {
				return err
			}
		}
		for _, e := range entries {
			if err := audit.Write(ctx, tx, e); err != nil {
				return err
			}
		}
		return nil
	})
}

const everything = `select 'box ' || b::text from stock.box b union all select 'log ' || l::text from platform.audit_log l order by 1`

func TestServerOnlyAdds(t *testing.T) {
	d, owner := setup(t)
	if err := run(t, d, one, "", renamed); err != nil {
		t.Fatal(err)
	}
	before := list(t, owner, everything)
	const add = "insert into platform.audit_log (organization_id, staff_id, action, entity"
	for _, sql := range []string{
		"update platform.audit_log set reason = 'x'",
		"delete from platform.audit_log",
		"truncate platform.audit_log",
		"drop table platform.audit_log",
		"alter table platform.audit_log disable trigger all",
		"alter table stock.box disable trigger traced",
		"drop function platform.needs_trace() cascade",
		"set session_replication_role = replica",
		add + ") values (1, 7, 'box.renamed', 'stock.box') on conflict (id) do update set reason = 'x'",
		add + ", created_at) values (1, 7, 'box.renamed', 'stock.box', '2020-01-01')",
		add + ", id) overriding system value values (1, 7, 'box.renamed', 'stock.box', 99)",
	} {
		t.Run("SYS-06/S1 "+sql, func(t *testing.T) {
			if err := run(t, d, one, sql); code(err) != "42501" {
				t.Errorf("got %v, want permission denied", err)
			}
		})
	}
	if after := list(t, owner, everything); !slices.Equal(before, after) {
		t.Errorf("SYS-06/S1 before %v, after %v", before, after)
	}
}

func TestAllOrNothing(t *testing.T) {
	d, owner := setup(t)
	before := list(t, owner, everything)
	broken := errors.New("broken")
	bad := renamed
	bad.Reason = "  "
	for name, last := range map[string]func(context.Context, *db.Tx) error{
		"SYS-06/S2 the command fails after the entry": func(context.Context, *db.Tx) error { return broken },
		"SYS-06/S2 the entry fails": func(ctx context.Context, tx *db.Tx) error {
			if audit.Write(ctx, tx, bad) == nil {
				t.Error("a blank reason is saved")
			}
			return nil // the command does not look
		},
	} {
		t.Run(name, func(t *testing.T) {
			err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
				if _, err := tx.Exec(ctx, "update stock.box set name = 'new' where id = 1"); err != nil {
					t.Error(err)
				}
				if err := audit.Write(ctx, tx, renamed); err != nil {
					t.Error(err)
				}
				return last(ctx, tx)
			})
			if err == nil {
				t.Error("no error")
			}
			if after := list(t, owner, everything); !slices.Equal(before, after) {
				t.Errorf("left behind: %v", after)
			}
		})
	}
}

func TestEntry(t *testing.T) {
	d, owner := setup(t)
	many := renamed
	many.Reason = "wrong label"
	many.Changes = append(many.Changes, audit.Change{Column: "qty", Before: int64(5), After: int64(5)})
	unknown := audit.Entry{Action: "box.counted", Entity: "stock.box", ID: 2, Changes: []audit.Change{{Column: "qty", Before: nil, After: int64(9007199254740993)}}}
	for _, c := range []struct {
		name  string
		who   db.Actor
		entry audit.Entry
		want  string
	}{
		{"by a person", one, many,
			`{"job": null, "after": {"name": "new"}, "action": "box.renamed", "before": {"name": "old"}, "entity": "stock.box", "reason": "wrong label", "shop_id": 1, "staff_id": 7, "device_id": 4, "entity_id": 1, "legal_entity_id": 1, "organization_id": 1}`},
		{"by the system", db.Actor{Shop: 3, Job: "expiry"}, unknown,
			`{"job": "expiry", "after": {"qty": 9007199254740993}, "action": "box.counted", "before": {"qty": null}, "entity": "stock.box", "reason": null, "shop_id": 3, "staff_id": null, "device_id": null, "entity_id": 2, "legal_entity_id": 2, "organization_id": 1}`},
		{"about no row", one, audit.Entry{Action: "box.list_printed", Entity: "stock.box"},
			`{"job": null, "after": null, "action": "box.list_printed", "before": null, "entity": "stock.box", "reason": null, "shop_id": 1, "staff_id": 7, "device_id": 4, "entity_id": null, "legal_entity_id": 1, "organization_id": 1}`},
	} {
		t.Run("SYS-06/S3 "+c.name, func(t *testing.T) {
			if err := run(t, d, c.who, "", c.entry); err != nil {
				t.Fatal(err)
			}
			const newest = `from platform.audit_log order by id desc limit 1`
			if got := list(t, owner, "select (to_jsonb(audit_log) - 'id' - 'created_at')::text "+newest); got[0] != c.want {
				t.Errorf("got  %s\nwant %s", got[0], c.want)
			}
			if got := list(t, owner, "select (created_at between now() - interval '1 minute' and now())::text "+newest); got[0] != "true" {
				t.Error("the time is wrong")
			}
		})
	}
	t.Run("SYS-06/S3 nobody", func(t *testing.T) {
		if err := run(t, d, db.Actor{Shop: 1, Device: 4}, "", renamed); !errors.Is(err, db.ErrNoActor) {
			t.Error(err)
		}
		if err := run(t, d, db.Actor{Shop: 1, Staff: 7, Device: -1}, "", renamed); !errors.Is(err, db.ErrNoActor) {
			t.Error(err)
		}
		if err := run(t, d, one, "insert into platform.audit_log (organization_id, action, entity) values (1, 'box.renamed', 'stock.box')"); code(err) != "23514" {
			t.Error(err)
		}
	})
}

func TestScope(t *testing.T) {
	d, owner := setup(t)
	for scope, want := range map[audit.Scope]string{audit.Shop: "1 1 1", audit.LegalEntity: "1 1 -", audit.Organization: "1 - -"} {
		e := renamed
		e.Scope = scope
		if err := run(t, d, one, "", e); err != nil {
			t.Fatal(err)
		}
		if got := list(t, owner, `select concat_ws(' ', organization_id, coalesce(legal_entity_id::text, '-'), coalesce(shop_id::text, '-'))
			from platform.audit_log order by id desc limit 1`); got[0] != want {
			t.Errorf("SYS-06/S4 scope %d: got %q, want %q", scope, got[0], want)
		}
	}
	const values = "insert into platform.audit_log (staff_id, action, entity, organization_id, legal_entity_id, shop_id) values (7, 'box.renamed', 'stock.box', "
	for name, ids := range map[string]string{
		"another shop":                      "1, 1, 2)",
		"a shop of another legal entity":    "1, 2, 3)",
		"another legal entity":              "1, 2, null)",
		"another group":                     "2, null, null)",
		"own shop under another entity":     "1, 2, 1)",
		"a shop without its legal entity":   "1, null, 1)",
		"another shop without legal entity": "1, null, 2)",
	} {
		t.Run("SYS-06/S4 "+name, func(t *testing.T) {
			if err := run(t, d, one, values+ids); code(err) != "42501" && code(err) != "23514" {
				t.Errorf("got %v", err)
			}
		})
	}
	t.Run("SYS-06/S4 outside a transaction", func(t *testing.T) {
		pool := dbtest.As(t, owner.Config().ConnConfig.Database, "pharmaflow_app")
		for _, ids := range []string{"1, 1, 1)", "1, 1, null)", "1, null, null)"} {
			if _, err := pool.Exec(t.Context(), values+ids); code(err) != "42501" {
				t.Errorf("%s got %v", ids, err)
			}
		}
	})
	if got := list(t, owner, "select count(*)::text from platform.audit_log"); got[0] != "3" {
		t.Errorf("SYS-06/S4 %s entries, want 3", got[0])
	}
}

func TestForgottenEntry(t *testing.T) {
	d, owner := setup(t)
	before := list(t, owner, everything)
	two, shop, none := renamed, renamed, renamed
	two.ID, shop.Entity, shop.Changes, none.ID = 2, "org.shop", nil, 0
	const change = "update stock.box set name = 'new' where id = 1"
	for _, c := range []struct {
		name, sql string
		entries   []audit.Entry
	}{
		{"added", "insert into stock.box values (3, 'third')", nil},
		{"changed", change, nil},
		{"removed", "delete from stock.box where id = 1", nil},
		{"another row", change, []audit.Entry{two}},
		{"another table", change, []audit.Entry{shop}},
		{"no row", change, []audit.Entry{none}},
		{"one of two rows", "update stock.box set name = 'new'", []audit.Entry{renamed}},
	} {
		t.Run("SYS-06/S5 "+c.name, func(t *testing.T) {
			if err := run(t, d, one, c.sql, c.entries...); err == nil || !strings.Contains(err.Error(), "leaves no trace") {
				t.Errorf("got %v", err)
			}
			if after := list(t, owner, everything); !slices.Equal(before, after) {
				t.Errorf("saved: %v", after)
			}
		})
	}
	t.Run("SYS-06/S5 an entry from an earlier transaction", func(t *testing.T) {
		if err := run(t, d, one, change, renamed); err != nil {
			t.Fatal(err)
		}
		if err := run(t, d, one, "update stock.box set name = 'newer' where id = 1"); err == nil {
			t.Error("saved")
		}
	})
	t.Run("SYS-06/S5 the entry comes first", func(t *testing.T) {
		err := d.Write(t.Context(), one, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Write(ctx, tx, two); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, "delete from stock.box where id = 2")
			return err
		})
		if err != nil {
			t.Error(err)
		}
	})
}

func TestPrivateValues(t *testing.T) {
	d, owner := setup(t)
	before := list(t, owner, everything)
	type box struct{ Name, Pin string }
	for _, c := range []struct {
		name, entity string
		change       audit.Change
	}{
		{"column that the migration does not name", "stock.box", audit.Change{Column: "pin", Before: "x", After: "do-not-show"}},
		{"private value before", "stock.box", audit.Change{Column: "pin", Before: "do-not-show"}},
		{"column without a name", "stock.box", audit.Change{Column: "", After: "do-not-show"}},
		{"whole row", "stock.box", audit.Change{Column: "name", Before: "old", After: box{"new", "do-not-show"}}},
		{"column that does not exist", "stock.box", audit.Change{Column: "nmae", After: "do-not-show"}},
		{"whole row before", "stock.box", audit.Change{Column: "name", Before: box{"old", "do-not-show"}, After: "new"}},
		{"several values", "stock.box", audit.Change{Column: "name", Before: "old", After: []string{"do-not-show"}}},
		{"table without the trigger", "org.shop", audit.Change{Column: "name", Before: "one", After: "do-not-show"}},
		{"no such table", "stock.bax", audit.Change{Column: "name", After: "do-not-show"}},
		{"table without its schema", "box", audit.Change{Column: "name", After: "do-not-show"}},
	} {
		t.Run("SYS-06/S7 "+c.name, func(t *testing.T) {
			allowed := audit.Change{Column: "qty", Before: 5, After: 6} // a good column does not hide a bad one
			err := run(t, d, one, "", audit.Entry{Action: "box.changed", Entity: c.entity, ID: 1, Changes: []audit.Change{allowed, c.change}})
			if code(err) != "P0001" || strings.Contains(err.Error(), "do-not-show") {
				t.Errorf("got %v", err)
			}
			if after := list(t, owner, everything); !slices.Equal(before, after) {
				t.Errorf("saved: %v", after)
			}
		})
	}
	for _, entity := range []string{"stock.bax", "box"} {
		t.Run("SYS-06/S7 only the name of no table "+entity, func(t *testing.T) {
			if err := run(t, d, one, "", audit.Entry{Action: "box.changed", Entity: entity, ID: 1}); code(err) != "P0001" {
				t.Errorf("got %v", err)
			}
		})
	}
	for _, side := range []string{"before", "after"} { // without audit.Write, which fills both
		t.Run("SYS-06/S7 only "+side, func(t *testing.T) {
			err := run(t, d, one, `insert into platform.audit_log (organization_id, staff_id, action, entity, `+side+`)
				values (1, 7, 'box.changed', 'stock.box', '{"pin": "do-not-show"}')`)
			if code(err) != "P0001" || strings.Contains(err.Error(), "do-not-show") {
				t.Errorf("got %v", err)
			}
		})
	}
}

// What the server may write without an entry in the log, and why. A migration that lets the server add
// to, change or remove from a table puts the trigger on it (see the package comment), or its author
// adds a line here for each of the three. A reviewer must check every line: make verify does not report it.
// The insert of a document that itself holds who and when may be here. A change or a removal loses the old
// value (docs/design/05-data-model.md rule 5), so it may be here only when another table keeps that value,
// as stock_movement does for stock_balance.
var untraced = map[string]string{
	"platform.audit_log insert": "it is the log",
}

// unwatched reads the structure, so it also covers the tables of later migrations.
const unwatched = `select c.oid::regclass || ' ' || w.what
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
		cross join (values ('insert', 4), ('update', 16), ('delete', 8)) w (what, bit)
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and case w.what when 'delete' then has_table_privilege('pharmaflow_app', c.oid, w.what)
			else has_any_column_privilege('pharmaflow_app', c.oid, w.what) end
		and not exists (select from pg_trigger t join pg_attribute a on a.attrelid = c.oid
			where t.tgrelid = c.oid and t.tgfoid = 'platform.needs_trace()'::regprocedure
				and t.tgtype & w.bit > 0 and t.tgtype & 1 = 1 -- for this event and for each row
				and t.tgdeferrable and t.tginitdeferred and t.tgenabled in ('O', 'A') and t.tgqual is null and t.tgattr::text = ''
				and a.attname = 'id' and a.atttypid = 'bigint'::regtype and not a.attisdropped) -- finds the entry by its id
	order by 1`

func TestStructureLeavesTraces(t *testing.T) {
	d := dbtest.New(t)
	allowed := slices.Sorted(maps.Keys(untraced))
	if found := list(t, d.Owner, unwatched); !slices.Equal(found, allowed) {
		t.Errorf("SYS-06/S6 without a trace: %v, want only %v", found, allowed)
	}
	const table = "create table stock.lost (id bigint, name text);"
	const grant = "grant insert, update, delete on stock.lost to pharmaflow_app;"
	const trigger = " on stock.lost deferrable initially deferred for each row execute function platform.needs_trace('name');"
	const traced = "create constraint trigger traced after insert or update or delete" + trigger
	for _, c := range []struct {
		name, sql string
		want      []string
	}{
		{"nothing wrong", table + grant + traced, nil},
		{"two triggers", table + grant + "create constraint trigger a after insert" + trigger + "create constraint trigger b after update or delete" + trigger, nil},
		{"only read", table + "grant select on stock.lost to pharmaflow_app", nil},
		{"no trigger", table + grant, []string{"delete", "insert", "update"}},
		{"one column", table + "grant update (name) on stock.lost to pharmaflow_app", []string{"update"}},
		{"right through everyone", table + "grant delete on stock.lost to public", []string{"delete"}},
		{"one event", table + grant + "create constraint trigger traced after insert" + trigger, []string{"delete", "update"}},
		{"some columns", table + grant + "create constraint trigger traced after insert or update of name or delete" + trigger, []string{"delete", "insert", "update"}},
		{"on a condition", table + grant + "create constraint trigger traced after update on stock.lost deferrable initially deferred for each row when (old.id > 5) execute function platform.needs_trace()", []string{"delete", "insert", "update"}},
		{"before the end", table + grant + "create trigger traced after insert or update or delete on stock.lost for each row execute function platform.needs_trace()", []string{"delete", "insert", "update"}},
		{"for each statement", table + grant + "create trigger traced after insert or update or delete on stock.lost execute function platform.needs_trace()", []string{"delete", "insert", "update"}},
		{"turned off", table + grant + traced + "alter table stock.lost disable trigger traced", []string{"delete", "insert", "update"}},
		{"another function", table + grant + "create function stock.nothing() returns trigger language plpgsql as 'begin return null; end'; create constraint trigger traced after insert or update or delete on stock.lost deferrable initially deferred for each row execute function stock.nothing()", []string{"delete", "insert", "update"}},
		{"no id", "create table stock.lost (code bigint, name text);" + grant + traced, []string{"delete", "insert", "update"}},
	} {
		t.Run("SYS-06/S6 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			want := slices.Clone(allowed)
			for _, what := range c.want {
				want = append(want, "stock.lost "+what)
			}
			slices.Sort(want)
			if found := list(t, d.Owner, unwatched); !slices.Equal(found, want) {
				t.Errorf("got %v, want %v", found, want)
			}
			exec(t, d.Owner, "drop table stock.lost; drop function if exists stock.nothing()")
		})
	}
}

// A tax_id is the number of the ID card when the owner is a person. Nothing about customers, their care
// or wages gets in at all: an entry cannot be removed when a customer asks, and the names of the columns
// do not show which ones are about health.
const private = `select t.tgrelid::regclass || '.' || v.col
	from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
		cross join lateral unnest(string_to_array(encode(t.tgargs, 'escape'), '\000')) v (col)
	where t.tgfoid = 'platform.needs_trace()'::regprocedure and v.col <> '' and (n.nspname in ('customer', 'care', 'payroll')
		or v.col ~ '(^|_)(pin|password|passphrase|secret|token|hash|salt|hint|encrypted|(api|private|public|secret|access)_key|id_card|id_last4|national_id|citizen_id|passport|tax_id)(_|$)'
		or not exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = v.col and a.attnum > 0 and not a.attisdropped))
	order by 1`

func TestStructureKeepsPrivateValuesOut(t *testing.T) {
	d := dbtest.New(t)
	if found := list(t, d.Owner, private); len(found) != 0 {
		t.Errorf("SYS-06/S8 an entry may not hold %v", found)
	}
	for _, c := range []struct{ table, column, want string }{
		{"stock.lost", "name", ""},
		{"stock.lost", "shipping_note", ""}, // holds pin, but not as a word
		{"stock.lost", "pin", "stock.lost.pin"},
		{"stock.lost", "pin_hash", "stock.lost.pin_hash"},
		{"stock.lost", "password", "stock.lost.password"},
		{"stock.lost", "api_key", "stock.lost.api_key"},
		{"stock.lost", "id_encrypted", "stock.lost.id_encrypted"},
		{"stock.lost", "tax_id", "stock.lost.tax_id"},
		{"customer.lost", "weight", "customer.lost.weight"},
		{"care.lost", "note", "care.lost.note"},
		{"payroll.lost", "amount", "payroll.lost.amount"},
	} {
		t.Run("SYS-06/S8 "+c.table+"."+c.column, func(t *testing.T) {
			exec(t, d.Owner, "create table "+c.table+" (id bigint, "+c.column+" text); create constraint trigger traced after update on "+c.table+
				" deferrable initially deferred for each row execute function platform.needs_trace('"+c.column+"')")
			if found := strings.Join(list(t, d.Owner, private), " "); found != c.want {
				t.Errorf("got %q, want %q", found, c.want)
			}
			exec(t, d.Owner, "drop table "+c.table)
		})
	}
	t.Run("SYS-06/S8 column that does not exist", func(t *testing.T) {
		exec(t, d.Owner, `create table stock.lost (id bigint); create constraint trigger traced after update on stock.lost
			deferrable initially deferred for each row execute function platform.needs_trace('nmae')`)
		if found := list(t, d.Owner, private); !slices.Equal(found, []string{"stock.lost.nmae"}) {
			t.Errorf("got %v", found)
		}
	})
}
