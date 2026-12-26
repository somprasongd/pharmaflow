package boundaries

import (
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

// TestRepository checks this repository.
func TestRepository(t *testing.T) {
	text, err := os.ReadFile("modules.txt")
	if err != nil {
		t.Fatal(err)
	}
	m, problems := ParseModules(string(text))
	// Go leaves out the files that are not for the system it looks at, and a shop runs the server on either.
	for _, system := range []string{"windows", "linux"} {
		list := exec.Command("go", "list", "-f", `{{.ImportPath}}{{range .Imports}} {{.}}{{end}}{{range .TestImports}} {{.}}{{end}}{{range .XTestImports}} {{.}}{{end}}`, "./...")
		list.Dir = "../.."
		list.Env = append(os.Environ(), "GOOS="+system)
		list.Stderr = os.Stderr
		out, err := list.Output()
		if err != nil {
			t.Fatal(err)
		}
		problems = append(problems, CheckImports(m, strings.Split(string(out), "\n"))...)
		problems = append(problems, CheckSeen(strings.Split(string(out), "\n"))...)
		shipped := exec.Command("go", "list", "-deps", "./cmd/...")
		shipped.Dir, shipped.Env, shipped.Stderr = list.Dir, list.Env, os.Stderr
		if out, err = shipped.Output(); err != nil {
			t.Fatal(err)
		}
		problems = append(problems, CheckShipped(strings.Fields(string(out)))...)
	}
	problems = append(problems, CheckSQL(m, os.DirFS("../.."))...)
	for _, p := range problems {
		t.Error(p)
	}
}

// Here and not in internal/platform/jobs: it reads all code, and the tests of that package would run after every change.
func TestNobodyElseKnowsRiver(t *testing.T) {
	root := os.DirFS("../..")
	seen := 0
	if err := fs.WalkDir(root, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (name == "spikes" || name == "node_modules" || strings.HasPrefix(name, ".") && name != ".") {
			return fs.SkipDir
		}
		if filepath.Ext(name) != ".go" {
			return nil
		}
		text, err := fs.ReadFile(root, name)
		if strings.Contains(string(text), "\"github.com/"+"riverqueue/") {
			if strings.HasPrefix(name, "internal/platform/jobs/") {
				seen++
			} else {
				t.Errorf("jobs/S12 %s uses River: call internal/platform/jobs", name)
			}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if seen < 2 {
		t.Errorf("jobs/S12 found River in %d files, so this test looks in the wrong place", seen)
	}
}

const modules = "org:\nstock: org\nsale: org stock\nreport: org\n"

// expect fails unless there is exactly one problem and it contains want, or none when want is "".
func expect(t *testing.T, problems []string, want string) {
	t.Helper()
	got := strings.Join(problems, "\n")
	if want == "" && got != "" || want != "" && (len(problems) != 1 || !strings.Contains(got, want)) {
		t.Errorf("want %q, got %q", want, got)
	}
}

func TestModulesOrder(t *testing.T) {
	_, problems := ParseModules("stock: sale\nsale:\n")
	expect(t, problems, "not sale")
}

func TestCheckImports(t *testing.T) {
	m, _ := ParseModules(modules)
	p := repo + "internal/"
	for _, c := range []struct{ name, line, want string }{
		{"listed", p + "modules/sale " + p + "modules/stock " + p + "platform/db fmt", ""},
		{"own internals", p + "modules/sale " + p + "modules/sale/internal/saledb", ""},
		{"not listed", p + "modules/stock " + p + "modules/sale", "stock must not call sale"},
		{"not registered", p + "modules/gift fmt", "add module gift"},
		{"module uses server", p + "modules/sale " + p + "server", "not internal/server"},
		{"platform uses module", p + "platform/db " + p + "modules/org", "platform must not know"},
		{"platform uses migrations", p + "platform/db " + repo + "db", ""},
		{"server uses modules", p + "server " + p + "modules/sale", ""},
	} {
		t.Run(c.name, func(t *testing.T) { expect(t, CheckImports(m, []string{c.line}), c.want) })
	}
}

func TestCheckSeen(t *testing.T) {
	main, server := repo+"cmd/pharmaflow", repo+"internal/server"
	expect(t, CheckSeen([]string{main + " fmt " + server, server + " fmt", ""}), "")
	for _, hidden := range []string{"cmd/pharmaflow/testdata/x", "internal/server/_x", "spikes/y"} {
		expect(t, CheckSeen([]string{main + " " + server + " " + repo + hidden, server}), "no lint or test looks into "+repo+hidden)
	}
}

func TestCheckShipped(t *testing.T) {
	expect(t, CheckShipped([]string{repo + "internal/platform/db"}), "")
	expect(t, CheckShipped([]string{"fmt", repo + "internal/platform/db/dbtest"}), "gate/S50 cmd: the program of a shop must not have")
}

const schemas = "create schema platform; create schema org; create schema stock; create schema sale;\n" +
	"create function platform.audit() returns trigger language plpgsql as $$ begin return new; end $$;"

// checkSQL adds files to a small project that is correct without them.
func checkSQL(files map[string]string) []string {
	m, _ := ParseModules(modules)
	root := fstest.MapFS{}
	for name, sql := range map[string]string{
		"db/migrations/00001_platform_schemas.sql": schemas,
		"db/migrations/00002_org_shops.sql":        "create table org.shop (id bigint);\ncreate function org.shop() returns bigint language sql as 'select 1';\ncreate function org.shops() returns bigint[] language sql as 'select null';",
		"db/migrations/00003_stock_lots.sql":       "create table stock.lot (qty bigint);",
		"db/migrations/00004_sale_bills.sql":       "create table sale.sale (id uuid);\ncreate view sale.sale_day as select 1;",
	} {
		root[name] = &fstest.MapFile{Data: []byte(sql)}
	}
	for name, sql := range files {
		root[name] = &fstest.MapFile{Data: []byte(sql)}
	}
	return CheckSQL(m, root)
}

func TestCheckSQL(t *testing.T) {
	for _, c := range []struct{ name, module, sql, want string }{
		{"own table", "stock", "update stock.lot set qty = 1", ""},
		{"own table in a with", "stock", "with old as (select * from stock.lot) select * from old", ""},
		{"own column", "sale", "select sale.id from sale.sale", ""},
		{"writes another module's table", "sale", "update stock.lot set qty = 1", "belongs to stock"},
		{"reads another module's table", "sale", "select * from sale.sale s join stock.lot l on true", "belongs to stock"},
		{"in a list of tables", "sale", "select * from sale.sale s, stock.lot l", "belongs to stock"},
		{"quoted", "sale", `select * from "stock" . "lot"`, "belongs to stock"},
		{"in capitals", "sale", "select * from STOCK.Lot", "belongs to stock"},
		{"split by a comment", "sale", "select * from stock/* /* */ */.lot", "belongs to stock"},
		{"after a string that looks like a comment", "sale", "select '--', qty from stock.lot", "belongs to stock"},
		{"after a string with a quote", "sale", "select 'it''s', E'\\'', qty from stock.lot", "belongs to stock"},
		{"with the database name", "sale", "select * from pharmaflow.stock.lot", "belongs to stock"},
		{"table name in a string", "sale", "select 'stock.lot'::regclass", "belongs to stock"},
		{"a string that is no table", "sale", "select 'stock.view'", ""},
		{"moves another module's sequence", "sale", "select setval('stock.lot_id_seq', 1)", "belongs to stock"},
		{"names another module's sequence", "sale", "select currval(cast('stock.lot_id_seq' as regclass))", "belongs to stock"},
		{"sequence behind brackets", "sale", "select nextval(('stock.lot_id_seq'))", "belongs to stock"},
		{"sequence of a column", "sale", "select pg_get_serial_sequence('stock.lost', 'id')", "belongs to stock"},
		{"to_regclass", "sale", "select to_regclass('stock.lost')", "belongs to stock"},
		{"cast in front", "sale", "select regclass 'stock.lost'", "belongs to stock"},
		{"cast with its schema", "sale", "select 'stock.lost'::pg_catalog.regclass", "belongs to stock"},
		{"a string that is called region", "sale", "select 'stock.view' as region", ""},
		{"escaped letters", "sale", "select E'st\\157c\\x6b\\.lot'::regclass", "belongs to stock"},
		{"string on two lines", "sale", "select 'sto'\n'ck.lot'::regclass", "belongs to stock"},
		{"drops a schema", "stock", "drop schema sale cascade", "may only"},
		{"refreshes a view", "report", "refresh materialized view sale.sale_day", "may only"},
		{"uses schema public", "sale", "select * into public.shared from sale.sale", "belongs to nobody"},
		{"starts with a bracket", "sale", "(select id from sale.sale) union (select id from sale.sale)", ""},
		{"takes the scope of another shop", "sale", "select set_config('pf.shop_id', '2', true)", "only platform/db"},
		{"changes the list of settings", "sale", "update pg_catalog.pg_settings set setting = $1 where name = $2", "only platform/db"},
		{"string in dollars", "sale", "select * from sale.sale where note = $$x$$", ""},
		{"takes a scope that it gets later", "sale", "select set_config($1, $2, true)", "only platform/db"},
		{"its own sequence", "stock", "select nextval('stock.lot_id_seq')", ""},
		{"report moves a sequence", "report", "select nextval('stock.lot_id_seq')", "stock.lot_id_seq"},
		{"behind an escape", "sale", "select E'\\nstock.lot'::regclass", "belongs to stock"},
		{"after a carriage return", "sale", "select 1 -- note\rfrom stock.lot", "belongs to stock"},
		{"split by a vertical tab", "sale", "select * from stock\v.lot", "belongs to stock"},
		{"in unicode escapes", "sale", `select * from U&"\0073tock".lot`, "U&"},
		{"search path", "sale", "set search_path = stock", "may only"},
		{"search path in a function", "sale", "select set_config('SEARCH_PATH', 'stock', true)", "search_path"},
		{"calls a function", "sale", "select org.shops()", "belongs to org"},
		{"alias with a module's name", "sale", "select stock.id from sale.sale stock", "rename it"},
		{"unknown table", "stock", "select * from stock.lott", "no migration creates"},
		{"alias with its own name", "stock", "select stock.qty from stock.lot stock", "rename it"},
		{"report reads a view", "report", "select * from sale.sale_day", ""},
		{"report reads a table", "report", "select * from sale.sale", "views only"},
		{"report writes", "report", "delete from sale.sale_day", "must not write"},
		{"only a comment", "sale", "select * from sale.sale -- not stock.lot", ""},
		{"locking its own rows", "stock", "select * from stock.lot for update", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			expect(t, checkSQL(map[string]string{"internal/modules/" + c.module + "/internal/" + c.module + "db/queries.sql": c.sql}), c.want)
		})
	}
}

func TestMigrations(t *testing.T) {
	for _, c := range []struct{ name, file, sql, want string }{
		{"own table", "00005_sale_lines.sql", "create table sale.line (id bigint);", ""},
		{"report has no tables", "00005_report_days.sql", "", "name it"},
		{"no schema on an unlogged table", "00005_stock_counts.sql", "create unlogged table if not exists count ();", "write the schema"},
		{"no schema on a function", "00005_stock_counts.sql", "create or replace function f() returns int language sql as 'select 1';", "write the schema"},
		{"schema of nobody", "00005_stock_counts.sql", "create table app.count ();", "write the schema"},
		{"table in another schema", "00005_sale_lines.sql", "create table stock.line (id bigint);", "belongs to stock"},
		{"changes another module's table", "00005_sale_lines.sql", "alter table stock.lot add note text;", "belongs to stock"},
		{"view over another module's table", "00005_sale_lines.sql", "create view sale.v as select * from stock.lot;", "belongs to stock"},
		{"inside a function", "00005_sale_lines.sql", "create function sale.f() returns void language plpgsql as $x$ begin delete from stock.lot; end $x$;", "belongs to stock"},
		{"foreign key", "00005_stock_lines.sql", "create table stock.line (sale_id uuid references sale.sale (id), foreign key (sale_id) references sale.sale);", ""},
		{"row security uses org", "00005_sale_lines.sql", "create policy add on sale.sale for insert with check (shop_id = org.shop() and shop_id = any((select org.shops())::bigint[]));", ""},
		{"trigger runs a platform function", "00005_sale_lines.sql", "create trigger a after insert on sale.sale execute function platform.audit();", ""},
		{"trigger runs a function of org", "00005_sale_lines.sql", "create trigger a after insert on sale.sale execute function org.shop();", ""},
		{"replaces a function of org", "00005_sale_lines.sql", "create or replace function org.shops() returns bigint[] language sql as 'select null';", "belongs to org"},
		{"adds a function to org", "00005_sale_lines.sql", "create function org.leak() returns int language sql as 'select 1';", "belongs to org"},
		{"drops a function of org", "00005_sale_lines.sql", "drop function if exists org.shops() cascade;", "belongs to org"},
		{"drops a function of org in a list", "00005_sale_lines.sql", "drop function sale.f(), org.shops();", "belongs to org"},
		{"changes a function of org", "00005_sale_lines.sql", "alter function org.shops() security invoker;", "belongs to org"},
		{"opens a function of org", "00005_sale_lines.sql", "grant execute on function sale.f(), org.shops() to public;", "belongs to org"},
		{"reads a table with a function's name", "00005_sale_lines.sql", "create view sale.v as select * from org.shop;", "belongs to org"},
		{"fills a table with a function's name", "00005_sale_lines.sql", "insert into org.shop (id) values (1);", "belongs to org"},
		{"indexes a table with a function's name", "00005_sale_lines.sql", "create index on org.shop (id);", "belongs to org"},
		{"function of another module", "00005_org_x.sql", "create view org.v as select stock.f();", "belongs to stock"},
		{"search path", "00005_sale_lines.sql", "set search_path = stock; alter table lot add note text;", "search_path"},
		{"in an executed string", "00005_sale_lines.sql", "do $$ begin execute 'drop schema stock cascade'; end $$;", "belongs to stock"},
		{"in an executed string with format", "00005_sale_lines.sql", "do $$ begin execute format('create table stock.extra (id int)'); end $$;", "belongs to stock"},
		{"in an executed string with a letter escaped", "00005_sale_lines.sql", "do $$ begin execute E'delete from \\x73tock.lost'; end $$;", "belongs to stock"},
		{"in a do string", "00005_sale_lines.sql", "do 'begin alter sequence stock.lot_id_seq restart; end'", "belongs to stock"},
		{"in a do string with its language", "00005_sale_lines.sql", "do language plpgsql 'begin drop schema stock; end'", "belongs to stock"},
		{"in a do string with its language in quotes", "00005_sale_lines.sql", "do language 'plpgsql' 'begin drop schema stock; end'", "belongs to stock"},
		{"in an executed string with the full name of format", "00005_sale_lines.sql", "do $$ begin execute pg_catalog.format('drop schema stock'); end $$;", "belongs to stock"},
		{"in a function as a string", "00005_sale_lines.sql", "create function sale.f() returns void language sql as 'drop schema stock cascade';", "belongs to stock"},
		{"no schema in an executed string", "00005_sale_lines.sql", "do $$ begin execute 'create table loose (id int)'; end $$;", "write the schema"},
		{"empty search path in an executed string", "00005_sale_lines.sql", "do $$ begin execute 'alter function sale.f() set search_path = '''''; end $$;", ""},
		{"unicode escapes in an executed string", "00005_sale_lines.sql", "do $$ begin execute 'delete from U&\"\\0073tock\".lot'; end $$;", "U&"},
		{"drops an unknown schema first", "00005_sale_lines.sql", "drop schema if exists old, stock cascade;", "belongs to stock"},
		{"part of a table with a function's name", "00005_sale_lines.sql", "create table sale.p partition of org.shop (id not null) for values in (1);", "belongs to org"},
		{"collation with a function's name", "00005_sale_lines.sql", "create collation org.shops (locale = 'th');", "belongs to org"},
		{"fills a table through a view, copy or lock", "00005_sale_lines.sql", "copy org.shop (id) from stdin;", "belongs to org"},
		{"reads only a table with a function's name", "00005_sale_lines.sql", "truncate only org.shop (id);", "belongs to org"},
		{"closes a function of org", "00005_sale_lines.sql", "revoke execute on function sale.f(), org.shops() from public;", "belongs to org"},
		{"drops a routine of org", "00005_sale_lines.sql", "drop routine org.shops();", "belongs to org"},
		{"opens a routine of org", "00005_sale_lines.sql", "alter routine org.shops() security definer;", "belongs to org"},
		{"changes a table with a function's name", "00005_sale_lines.sql", "comment on table org.shop (x);", "belongs to org"},
		{"changes a view with a function's name", "00005_sale_lines.sql", "create view org.shop (id) as select 1;", "belongs to org"},
		{"changes a role", "00005_sale_lines.sql", "alter role pf_app bypassrls;", "only in a platform migration"},
		{"gives a role", "00005_sale_lines.sql", "grant pf_owner to pf_app;", "only in a platform migration"},
		{"takes a role on", "00005_sale_lines.sql", "set local role pf_owner;", "only in a platform migration"},
		{"opens all future tables", "00005_sale_lines.sql", "alter default privileges grant select on tables to public;", "only in a platform migration"},
		{"column that is called role", "00005_sale_lines.sql", "create function sale.f() returns void language plpgsql as $$ begin update sale.sale set role = 'a'; insert into sale.sale values (1) on conflict (id) do update set role = excluded.role; end $$; alter table sale.sale drop role;", ""},
		{"takes a role on in a function", "00005_sale_lines.sql", "do $$ begin if true then set role pf_owner; end if; end $$;", "only in a platform migration"},
		{"role in a $$ function $$", "00005_sale_lines.sql", "create function sale.f() returns void language sql as $$ alter role a bypassrls $$;", "only in a platform migration"},
		{"grant in a $$ function $$", "00005_sale_lines.sql", "create function sale.f() returns void language sql as $$ grant pharmaflow_owner to a $$;", "only in a platform migration"},
		{"default privileges in a $$ function $$", "00005_sale_lines.sql", "create function sale.f() returns void language sql as $$ alter default privileges grant execute on functions to public $$;", "only in a platform migration"},
		{"role in an executed $$ string $$", "00005_sale_lines.sql", "do $$ begin execute $q$alter role a bypassrls$q$; end $$;", "only in a platform migration"},
		{"role in a formatted $$ string $$", "00005_sale_lines.sql", "do $$ begin execute format($q$grant pharmaflow_owner to %I$q$, a); end $$;", "only in a platform migration"},
		{"extension in an executed $$ string $$", "00005_sale_lines.sql", "do $$ begin execute $q$create extension btree_gist$q$; end $$;", "only in a platform migration"},
		{"role after a label", "00005_sale_lines.sql", "do $$ begin <<l>> alter role a bypassrls; end $$;", "only in a platform migration"},
		{"role as an option of a new function", "00005_sale_lines.sql", "create function sale.f() returns void language sql set role = pharmaflow_owner as $$ select 1 $$;", "only in a platform migration"},
		{"role as an option of a function", "00005_sale_lines.sql", "alter function sale.f() set \"role\" = pharmaflow_owner;", "only in a platform migration"},
		{"role for the transaction in quotes", "00005_sale_lines.sql", "set local \"ROLE\" = a;", "only in a platform migration"},
		{"replaces a language", "00005_sale_lines.sql", "create or replace trusted language l;", "only in a platform migration"},
		{"columns called like settings", "00005_sale_lines.sql", "create table sale.t (session_authorization text, set_configured text default 'session_replication_role');", ""},
		{"scope in a function", "00005_sale_lines.sql", "create function sale.f() returns text language sql as $$ select set_config('pf.shop_ids', '{1,2}', true) $$;", "only in a platform migration"},
		{"scope as an option of a function", "00005_sale_lines.sql", "create function sale.f() returns void language sql set pf.shop_ids = '{1,2}' as $$ select 1 $$;", "only in a platform migration"},
		{"role with a named argument", "00005_sale_lines.sql", "select set_config(setting_name => 'role', new_value => 'a', is_local => true);", "only in a platform migration"},
		{"role as an option after the body", "00005_sale_lines.sql", "create function sale.f() returns int as $$ select 1 $$ language sql set role = pharmaflow_owner;", "only in a platform migration"},
		{"role as an option after a body in quotes", "00005_sale_lines.sql", "create function sale.f() returns int as 'select 1' language sql set role = pharmaflow_owner;", "only in a platform migration"},
		{"role as an option after a body with more statements", "00005_sale_lines.sql", "create function sale.f() returns int as $$ select 1; select 2 $$ language sql set role = pharmaflow_owner;", "only in a platform migration"},
		{"replication role as an option after the body", "00005_sale_lines.sql", "create function sale.f() returns int as $$ select 1 $$ language sql set session_replication_role = replica;", "only in a platform migration"},
		{"role as an option of a function made in a block", "00005_sale_lines.sql", "do $$ begin create or replace procedure sale.f() as $b$ select 1 $b$ language sql set role = pharmaflow_owner; end $$;", "only in a platform migration"},
		{"scope as an option after the body", "00005_sale_lines.sql", "create function sale.f() returns int as $$ select 1 $$ language sql set pf.shop_ids = '{1,2}';", "only in a platform migration"},
		{"scope as one quoted name", "00005_sale_lines.sql", "set \"pf.shop_id\" = '2';", "only in a platform migration"},
		{"scope as one quoted name of a function", "00005_sale_lines.sql", "alter function sale.f() set \"pf.shop_ids\" = '{1,2}';", "only in a platform migration"},
		{"scope through the list of settings", "00005_sale_lines.sql", "update pg_catalog.pg_settings set setting = '2' where name = 'pf.shop_id';", "only in a platform migration"},
		{"other option after the body", "00005_sale_lines.sql", "create function sale.f() returns int as $$ select 1 $$ language sql security definer set search_path = '';", ""},
		{"column called role in a function", "00005_sale_lines.sql", "create function sale.f() returns void language sql begin atomic update sale.sale set role = 'a'; update sale.sale set role = 'b'; end;", ""},
		{"column called role after a function", "00005_sale_lines.sql", "create function sale.f() returns int as $$ select 1 $$ language sql; update sale.sale set role = 'a';", ""},
		{"takes a role on as a setting", "00005_sale_lines.sql", "set \"role\" = pf_owner;", "only in a platform migration"},
		{"takes a role on with a function", "00005_sale_lines.sql", "select set_config('role', 'pf_owner', false);", "only in a platform migration"},
		{"becomes another account", "00005_sale_lines.sql", "set session authorization pf_owner;", "only in a platform migration"},
		{"turns foreign keys off", "00005_sale_lines.sql", "set session_replication_role = replica;", "only in a platform migration"},
		{"opens the database", "00005_sale_lines.sql", "grant all on database pharmaflow to public;", "only in a platform migration"},
		{"publishes a table", "00005_sale_lines.sql", "create publication p for table sale.sale;", "only in a platform migration"},
		{"adds an extension", "00005_sale_lines.sql", "create extension btree_gist;", "only in a platform migration"},
		{"reaches another server", "00005_sale_lines.sql", "create foreign data wrapper w;", "only in a platform migration"},
		{"drops all it owns", "00005_sale_lines.sql", "drop owned by current_user cascade;", "only in a platform migration"},
		{"drops a default", "00005_sale_lines.sql", "alter table sale.sale alter column id drop default;", ""},
		{"platform changes a role", "00005_platform_roles.sql", "alter default privileges revoke execute on functions from public; alter role pf_app nobypassrls;", ""},
		{"unnamed statistics", "00005_sale_lines.sql", "create statistics on id, shop_id from sale.sale;", ""},
		{"unnamed statistics of a kind", "00005_sale_lines.sql", "create statistics (ndistinct) on id, shop_id from sale.sale;", ""},
		{"no schema on statistics", "00005_sale_lines.sql", "create statistics s on id, shop_id from sale.sale;", "write the schema"},
		{"no schema on a conversion", "00005_sale_lines.sql", "create conversion c for 'a' to 'b' from f;", "write the schema"},
		{"no schema on a text search", "00005_sale_lines.sql", "create text search configuration thai (copy = simple);", "write the schema"},
		{"search path in capitals", "00005_sale_lines.sql", "set \"SEARCH_PATH\" = stock;", "search_path"},
		{"search path on two lines", "00005_sale_lines.sql", "set search_path = ''\n'stock';", "search_path"},
		{"search path with more", "00005_sale_lines.sql", "create function sale.f() returns int language sql set search_path = '', stock as 'select 1';", "search_path"},
		{"search path by another name", "00005_sale_lines.sql", "set local schema 'stock';", "search_path"},
		{"search path in a string", "00005_sale_lines.sql", "do $$ begin execute 'set search_path = stock'; end $$;", "search_path"},
		{"drops a schema", "00005_sale_lines.sql", "drop schema if exists sale, stock cascade;", "belongs to stock"},
		{"opens a schema", "00005_sale_lines.sql", "grant select on all tables in schema stock to public;", "belongs to stock"},
		{"moves a table to another schema", "00005_sale_lines.sql", "alter table sale.sale set schema stock;", "belongs to stock"},
		{"platform in the subject of the name", "00005_sale_platform_fee.sql", "drop table public.shared;", "belongs to nobody"},
		{"moves a table to no module", "00005_sale_lines.sql", "alter table sale.sale set schema public;", "belongs to nobody"},
		{"opens its own schema", "00005_sale_lines.sql", "grant usage on schema sale to pf_app;", ""},
		{"platform opens a schema", "00005_platform_roles.sql", "grant usage on schema sale, stock to pf_app;", ""},
		{"no schema on a collation", "00005_sale_lines.sql", "create collation thai (locale = 'th');", "write the schema"},
		{"no schema on an operator class", "00005_sale_lines.sql", "create operator class c for type int using btree as storage int;", "write the schema"},
		{"empty search path", "00005_sale_lines.sql", "create function sale.f() returns int language sql set search_path = '' as 'select 1';", ""},
		{"index", "00005_stock_lines.sql", "create index on stock.lot (qty);", ""},
		{"schema from a module", "00005_sale_lines.sql", "create schema gift;", "only in a platform migration"},
		{"schema without a module", "00005_platform_gift.sql", "create schema gift;", "no module gift"},
		{"module without a schema", "00001_platform_schemas.sql", strings.ReplaceAll(schemas, "create schema sale;", ""), "no migration creates schema sale"},
	} {
		t.Run(c.name, func(t *testing.T) { expect(t, checkSQL(map[string]string{"db/migrations/" + c.file: c.sql}), c.want) })
	}
}

// A view that later becomes a table is no longer for the report module.
func TestViewReplacedByTable(t *testing.T) {
	expect(t, checkSQL(map[string]string{
		"db/migrations/00005_sale_days.sql":                     "drop view sale.sale_day; create table sale.sale_day (day date);",
		"internal/modules/report/internal/reportdb/queries.sql": "select * from sale.sale_day",
	}), "views only")
}

func TestViewReplacedByRenamedTable(t *testing.T) {
	expect(t, checkSQL(map[string]string{
		"db/migrations/00005_sale_days.sql":                     "drop view sale.sale_day; alter table sale.sale rename to sale_day;",
		"internal/modules/report/internal/reportdb/queries.sql": "select * from sale.sale_day",
	}), "views only")
}

func TestRenamedTable(t *testing.T) {
	expect(t, checkSQL(map[string]string{
		"db/migrations/00005_stock_batches.sql":               "alter table stock.lot rename to batch",
		"internal/modules/stock/internal/stockdb/queries.sql": "select * from stock.batch",
	}), "")
}

func TestPlatformQueries(t *testing.T) {
	file := "internal/platform/audit/internal/auditdb/queries.sql"
	expect(t, checkSQL(map[string]string{file: "update sale.sale set id = null"}), "belongs to sale")
	expect(t, checkSQL(map[string]string{file: "select org.shops()"}), "")
	expect(t, checkSQL(map[string]string{file: "select * from org.shop"}), "belongs to org")
}

func TestMigrationNames(t *testing.T) {
	expect(t, checkSQL(map[string]string{"db/migrations/00005_gift_cards.sql": ""}), "name it")
	expect(t, checkSQL(map[string]string{"db/migrations/00005_stock_lots.sql": "create table lot ();"}), "write the schema")
}
