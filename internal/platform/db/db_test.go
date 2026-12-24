package db_test

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestMigrateFromEmpty(t *testing.T) {
	ctx, d := t.Context(), dbtest.Empty(t)
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Fatalf("empty database: got %v, want ErrBehind", err)
	}
	if n, err := db.Migrate(ctx, d.Owner); err != nil || n == 0 {
		t.Fatalf("first run: %d applied, %v", n, err)
	}
	if err := db.Check(ctx, d.App); err != nil {
		t.Fatalf("after migrate: %v", err)
	}
	exec(t, d.Owner, "delete from goose_db_version where version_id = (select max(version_id) from goose_db_version)")
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Fatalf("db/S13 one migration is missing: got %v, want ErrBehind", err)
	}
	exec(t, d.Owner, "insert into goose_db_version (version_id, is_applied) select max(version_id) + 1, true from goose_db_version")
	exec(t, d.Owner, "revoke all on goose_db_version from pharmaflow_app") // as before 00002
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrBehind) {
		t.Fatalf("db/S13 only the first migration: got %v, want ErrBehind", err)
	}
	exec(t, d.Owner, "grant select on goose_db_version to pharmaflow_app")
	if n, err := db.Migrate(ctx, d.Owner); err != nil || n != 0 {
		t.Fatalf("second run: %d applied, %v", n, err)
	}
}

// What a shop may already have, by the version that made room for it. A migration that adds a table
// adds rows here, so every later migration has to cope with them.
var data = map[int64]string{
	3: `insert into org.organization (name) values ('group');
		insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
		insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two');`,
}

// Columns that a migration removes, renames or gives other values on purpose, such as "org.shop.name".
// Their old values are not looked for.
var changed []string

// upgrades tries every version from since on as the one that a shop has. It returns what went wrong.
func upgrades(t *testing.T, data map[int64]string, changed []string, since int64) (wrong []string) {
	t.Helper()
	versions, err := db.Versions(dbtest.Empty(t).Owner)
	if err != nil {
		t.Fatal(err)
	}
	for version := range data {
		if !slices.Contains(versions, version) {
			wrong = append(wrong, fmt.Sprintf("data for version %d, which does not exist", version))
		}
	}
	for i, from := range versions {
		if from >= since {
			for _, problem := range upgrade(t, versions[:i+1], len(versions)-i-1, data, changed) {
				wrong = append(wrong, fmt.Sprintf("from %d: %s", from, problem))
			}
		}
	}
	return wrong
}

// upgrade takes a new database through the versions in had, with the rows of data, and from there over
// the left ones to the newest in one go, as a shop that skips versions does. A migration may add
// columns and rows, but every value that was there must still be there.
func upgrade(t *testing.T, had []int64, left int, data map[int64]string, changed []string) (wrong []string) {
	t.Helper()
	ctx, d := t.Context(), dbtest.Empty(t)
	problem := func(format string, about ...any) { wrong = append(wrong, fmt.Sprintf(format, about...)) }
	for _, version := range had { // the rows fit the version that they are listed under
		if err := db.MigrateTo(ctx, d.Owner, version); err != nil {
			problem("cannot get there: %v", err)
			return wrong
		}
		exec(t, d.Owner, data[version])
	}
	if err := db.Check(ctx, d.App); left > 0 && !errors.Is(err, db.ErrBehind) {
		problem("got %v, want ErrBehind", err)
	}
	before := map[string][]string{}
	for _, table := range list(t, d.Owner, `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relkind in ('r', 'p') and not c.relispartition and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and c.oid <> 'public.goose_db_version'::regclass`) {
		before[table] = list(t, d.Owner, "select to_jsonb(t)::text from "+table+" t")
		if len(before[table]) == 0 {
			problem("%s is empty, add rows to data", table)
		}
	}
	if n, err := db.Migrate(ctx, d.Owner); err != nil || n != left {
		problem("%d of %d applied, %v", n, left, err)
		return wrong
	}
	if err := db.Check(ctx, d.App); err != nil {
		problem("after migrate: %v", err)
	}
	for table, rows := range before {
		skip := []string{}
		for _, name := range changed {
			if column, ok := strings.CutPrefix(name, table+"."); ok {
				skip = append(skip, column)
			}
		}
		for _, row := range rows {
			var kept bool
			if err := d.Owner.QueryRow(ctx, `select exists (select from `+table+` t where $1::jsonb - $2::text[] =
				(select jsonb_object_agg(key, value) from jsonb_each(to_jsonb(t) - $2::text[]) where $1::jsonb ? key))`, row, skip).Scan(&kept); err != nil {
				problem("%s: %v", table, err)
			} else if !kept {
				problem("%s lost or changed %s", table, row)
			}
		}
	}
	return wrong
}

// Version 3 is the newest and the first with tables. Until version 4 exists, no real migration runs
// over rows: only TestMigrateFindsLostData shows that this would find a mistake.
func TestMigrateFromEarlierVersion(t *testing.T) {
	for _, wrong := range upgrades(t, data, changed, 0) {
		t.Errorf("db/S17 %s", wrong)
	}
}

func TestMigrateFindsLostData(t *testing.T) {
	const first, second = db.FirstExtra, db.FirstExtra + 1
	const box, rename = "create table stock.box (id bigint, name text)", "alter table org.shop rename column name to title"
	old := map[int64]string{first: "insert into stock.box values (1, 'old')"}
	for _, c := range []struct {
		name    string
		up      []string
		data    map[int64]string
		changed []string
		want    []string // the start of each problem
	}{
		{name: "nothing wrong", up: []string{"alter table org.shop add column code text; " + box, "insert into stock.box values (2, 'new')"}, data: old},
		{name: "column renamed on purpose", up: []string{rename}, changed: []string{"org.shop.name"}},
		{name: "column renamed", up: []string{rename}, want: []string{"from 3: org.shop lost or changed", "from 3: org.shop lost or changed"}},
		{name: "shop moved to another legal entity", up: []string{"update org.shop set legal_entity_id = 2 where id = 2"}, want: []string{"from 3: org.shop lost or changed"}},
		{name: "shop moved while its name changes on purpose", up: []string{rename + "; update org.shop set legal_entity_id = 2 where id = 2"},
			changed: []string{"org.shop.name"}, want: []string{"from 3: org.shop lost or changed"}},
		{name: "legal entity renamed", up: []string{"update org.legal_entity set name = 'c' where id = 2"}, want: []string{"from 3: org.legal_entity lost or changed"}},
		{name: "table wiped", up: []string{box, "delete from stock.box"}, data: old,
			want: []string{"from 90001: stock.box lost or changed", "from 90002: stock.box is empty"}},
		{name: "table dropped", up: []string{box, "drop table stock.box"}, data: old, want: []string{"from 90001: stock.box: ERROR"}},
		{name: "required column without a value", up: []string{"alter table org.shop add column code text not null"}, want: []string{"from 3: 0 of 1 applied", "from 90001: cannot get there"}},
		{name: "only a shop that skips a version fails", up: []string{box, `alter table org.shop add column code text;
			update org.shop set code = (select name from stock.box); alter table org.shop alter column code set not null`}, data: old, want: []string{"from 3: 0 of 2 applied"}},
		{name: "table without rows", up: []string{box}, want: []string{"from 90001: stock.box is empty"}},
		{name: "rows for no version", data: map[int64]string{second: "select 1"}, want: []string{"data for version 90002, which does not exist"}},
	} {
		t.Run("db/S17 "+c.name, func(t *testing.T) {
			restore, err := db.AddMigrations(c.up...)
			if err != nil {
				t.Fatal(err)
			}
			defer restore()
			rows := maps.Clone(data)
			maps.Copy(rows, c.data)
			if wrong := upgrades(t, rows, c.changed, 3); !slices.EqualFunc(wrong, c.want, strings.HasPrefix) {
				t.Errorf("got %q, want %q", wrong, c.want)
			}
		})
	}
}

func TestRefuseNewerDatabase(t *testing.T) {
	ctx, d := t.Context(), dbtest.New(t)
	exec(t, d.Owner, "insert into goose_db_version (version_id, is_applied) values (99999, true)")
	if err := db.Check(ctx, d.App); !errors.Is(err, db.ErrAhead) {
		t.Fatalf("Check: got %v, want ErrAhead", err)
	}
	if _, err := db.Migrate(ctx, d.Owner); !errors.Is(err, db.ErrAhead) {
		t.Fatalf("Migrate: got %v, want ErrAhead", err)
	}
}

func TestMigrateNeedsBothAccounts(t *testing.T) {
	ctx, d := t.Context(), dbtest.Empty(t)
	if _, err := db.Migrate(ctx, d.App); !errors.Is(err, db.ErrAppMigrates) {
		t.Errorf("db/S12 as the account of the server: %v", err)
	}
	defer db.SetApp("pf_test_missing")()
	if _, err := db.Migrate(ctx, d.Owner); !errors.Is(err, db.ErrNoApp) {
		t.Errorf("db/S12 without the account of the server: %v", err)
	}
	if left := list(t, d.Owner, "select tablename::text from pg_tables where schemaname !~ '^(pg_|information)'"); len(left) != 0 {
		t.Errorf("db/S12 changed the database: %v", left)
	}
}

// PostgreSQL looks in the schema that is called like the account before it looks in public.
func TestOwnerNamedLikeAModule(t *testing.T) {
	d := dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	account := "pf_test_module_" + name[len(name)-8:]
	dbtest.Account(t, account, "superuser") // superuser: the tables belong to pharmaflow_owner
	exec(t, d.Owner, "create schema "+account)
	if n, err := db.Migrate(t.Context(), dbtest.As(t, name, account)); err != nil || n != 0 {
		t.Errorf("%d applied, %v", n, err)
	}
}

func TestRefuseStrongAccount(t *testing.T) {
	d := dbtest.New(t)
	name := d.App.Config().ConnConfig.Database
	accounts := map[string]string{ // what each one may do more than the server needs
		"bypass":   "bypassrls",
		"replica":  "replication", // reads the changes of every shop
		"roles":    "createrole",
		"bases":    "createdb",
		"program":  "in role pg_execute_server_program",
		"files":    "in role pg_read_server_files",
		"data":     "in role pg_read_all_data",
		"super":    "superuser",
		"member":   "in role pharmaflow_owner",
		"indirect": "noinherit in role pharmaflow_owner",
	}
	for account, more := range accounts {
		t.Run("db/S9 "+account, func(t *testing.T) {
			account = "pf_test_" + account + "_" + name[len(name)-8:]
			dbtest.Account(t, account, more)
			refused(t, dbtest.As(t, name, account))
		})
	}
	t.Run("db/S9 owner", func(t *testing.T) { refused(t, d.Owner) })
	t.Run("db/S9 another account", func(t *testing.T) {
		account := "pf_test_other_" + name[len(name)-8:]
		dbtest.Account(t, account, "")
		if err := db.Check(t.Context(), dbtest.As(t, name, account)); !errors.Is(err, db.ErrNotApp) {
			t.Fatalf("got %v, want ErrNotApp", err)
		}
	})
	t.Run("db/S9 owner of one function", func(t *testing.T) {
		admin := dbtest.As(t, name, d.App.Config().ConnConfig.User)
		exec(t, admin, "create function public.mine() returns int language sql as 'select 1'; alter function public.mine() owner to pharmaflow_app")
		defer exec(t, admin, "drop function public.mine()")
		refused(t, d.App)
	})
	t.Run("db/S9 owner in another database", func(t *testing.T) {
		other := dbtest.Empty(t)
		admin := dbtest.As(t, other.App.Config().ConnConfig.Database, d.App.Config().ConnConfig.User)
		exec(t, admin, "create function public.mine() returns int language sql as 'select 1'; alter function public.mine() owner to pharmaflow_app")
		if err := db.Check(t.Context(), d.App); err != nil {
			t.Errorf("it has no more rights here: %v", err)
		}
	})
	t.Run("db/S9 administrator that took the role of the server", func(t *testing.T) {
		pool := dbtest.As(t, name, d.App.Config().ConnConfig.User)
		conn, err := pool.Acquire(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		_, err = conn.Exec(t.Context(), "set role pharmaflow_app")
		conn.Release()
		if err != nil {
			t.Fatal(err)
		}
		refused(t, pool)
	})
}

func refused(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	if err := db.Check(t.Context(), pool); !errors.Is(err, db.ErrOwner) {
		t.Fatalf("got %v, want ErrOwner", err)
	}
}

func TestAppCannotChangeStructure(t *testing.T) {
	d := dbtest.New(t)
	exec(t, d.Owner, "create table stock.closed (id bigint)")
	for _, sql := range []string{
		"create table stock.mine (id bigint)",
		"create table public.mine (id bigint)",
		"create schema mine",
		"alter table org.shop disable row level security",
		"drop table org.shop",
		"set role pharmaflow_owner",
		"insert into org.organization (name) values ('x')",
		"insert into public.goose_db_version (version_id, is_applied) values (99999, true)",
		"select * from stock.closed",
	} {
		t.Run("db/S10 "+sql, func(t *testing.T) {
			_, err := d.App.Exec(t.Context(), sql)
			if code(err) != "42501" {
				t.Fatalf("got %v, want permission denied", err)
			}
		})
	}
}

// Reads the structure, so it also covers the tables and functions of later migrations.
func TestStructureKeepsShopsApart(t *testing.T) {
	d := dbtest.New(t)
	const open = `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and not c.relrowsecurity
		and exists (select from pg_attribute a where a.attrelid = c.oid and not a.attisdropped
			and (a.attname in ('shop_id', 'legal_entity_id', 'organization_id') or n.nspname = 'org'))
		order by 1`
	const everyone = `select schemaname || '.' || tablename from pg_policies where 'true' in (qual, with_check) order by 1`
	const view = `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and (c.relkind = 'm' or c.relkind = 'v' and not coalesce(c.reloptions::text ~ 'security_invoker=(true|on|1)', false))
		order by 1`
	const emptied = `select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and has_table_privilege('pharmaflow_app', c.oid, 'truncate') order by 1` // row security does not stop it
	const homeless = `select schemaname || '.' || tablename from pg_tables
		where schemaname = 'public' and tablename <> 'goose_db_version' order by 1`
	const callable = `select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.prosecdef
		and (p.proacl is null or exists (select from aclexplode(p.proacl) where grantee = 0)
			or not coalesce(p.proconfig::text, '') like '%search_path=%')
		order by 1`
	for _, c := range []struct{ name, find, mistake, want string }{
		{"db/S11 table without row security", open, "create table stock.lost (shop_id bigint)", "stock.lost"},
		{"db/S11 policy for everyone", everyone, "create table stock.lost (id bigint); create policy see on stock.lost using (true)", "stock.lost"},
		{"db/S11 view that reads as the owner", view, "create view stock.seen as select * from org.shop", "stock.seen"},
		{"db/S11 view that keeps a copy", view, "create materialized view stock.kept as select * from org.shop", "stock.kept"},
		{"db/S11 table that the server may empty", emptied, "create table stock.lost (id bigint); grant truncate on stock.lost to pharmaflow_app", "stock.lost"},
		{"db/S11 table without a module", homeless, "select 1 as id into shared", "public.shared"},
		{"db/S11 function that anyone may call", callable,
			"create function stock.leak() returns int language sql security definer set search_path = '' as 'select 1'; grant execute on function stock.leak() to public", "stock.leak()"},
		{"db/S11 function without a search path", callable, "create function stock.loose() returns int language sql security definer as 'select 1'", "stock.loose()"},
	} {
		t.Run(c.name, func(t *testing.T) {
			if found := list(t, d.Owner, c.find); len(found) != 0 {
				t.Errorf("wrong: %v", found)
			}
			exec(t, d.Owner, c.mistake)
			if found := list(t, d.Owner, c.find); len(found) != 1 || found[0] != c.want {
				t.Errorf("the mistake %s is not found: %v", c.want, found)
			}
			exec(t, d.Owner, "drop view if exists stock.seen; drop materialized view if exists stock.kept; drop table if exists stock.lost, shared; drop function if exists stock.leak(), stock.loose()")
		})
	}
}

// Reads the structure, so it also covers the tables and views of later migrations. A view may use
// timestamp: a report needs the Thai day of a timestamptz.
func TestStructureKeepsExactMoneyAndTime(t *testing.T) {
	d := dbtest.New(t)
	// Follows each column into arrays, domains, ranges and composite types.
	const wrong = `with recursive part (tab, kind, col, typ) as (
			select c.oid, c.relkind, a.attname, a.atttypid from pg_class c join pg_namespace n on n.oid = c.relnamespace
				join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
			where c.relkind in ('r', 'p', 'v', 'm') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
				and c.oid <> 'public.goose_db_version'::regclass -- made by goose, with a timestamp
			union
			select p.tab, p.kind, p.col, i.typ from part p join pg_type t on t.oid = p.typ cross join lateral (
				select t.typelem union all select t.typbasetype
				union all select r.rngsubtype from pg_range r where t.oid in (r.rngtypid, r.rngmultitypid)
				union all select a.atttypid from pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped
			) i (typ) where i.typ <> 0
		)
		select distinct tab::regclass || '.' || col from part
		where typ in ('real'::regtype, 'double precision'::regtype, 'money'::regtype,
				'path'::regtype, 'polygon'::regtype, 'circle'::regtype) -- PostgreSQL does not say what these are made of
			or kind in ('r', 'p') and typ in ('timestamp'::regtype, 'time'::regtype, 'timetz'::regtype)
		order by 1`
	exec(t, d.Owner, `create domain stock.unit_cost as numeric; -- a cost that does not divide evenly. A price is a bigint of satang
		create domain stock.rate as double precision;
		create type stock.visit as (id bigint, at timestamp);
		create type stock.rates as range (subtype = double precision);
		create table stock.fine (price bigint, cost stock.unit_cost, costs stock.unit_cost[], expires date, at timestamptz, lasts interval, open tstzrange, note text);
		create view stock.report as select price, at at time zone 'Asia/Bangkok' as thai from stock.fine`)
	if found := list(t, d.Owner, wrong); len(found) != 0 {
		t.Fatalf("db/S16 wrong: %v", found)
	}
	inTable := []string{
		"real", "double precision", "money", "timestamp", "time", "timetz",
		"real[]", "stock.rate", "stock.rate[]", "stock.rates", "stock.visit", "tsrange", "tsmultirange",
		"point", "line", "lseg", "box", "path", "polygon", "circle",
	}
	inView := []string{"real", "double precision", "money", "stock.rate[]", "circle"}
	check := func(kind, create, drop string) {
		t.Run("db/S16 "+kind, func(t *testing.T) {
			exec(t, d.Owner, create)
			if found := list(t, d.Owner, wrong); !slices.Equal(found, []string{"stock.lost.kept"}) {
				t.Errorf("the mistake is not found: %v", found)
			}
			exec(t, d.Owner, drop)
		})
	}
	for _, kind := range inTable {
		check(kind, "create table stock.lost (id bigint, kept "+kind+")", "drop table stock.lost")
	}
	for _, kind := range inView {
		check("view with "+kind, "create view stock.lost as select null::"+kind+" as kept", "drop view stock.lost")
	}
}
