package db_test

import (
	"errors"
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
