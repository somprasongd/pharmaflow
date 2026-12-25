package db_test

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// ofEntity is what a migration writes for a table that belongs to a legal entity (docs/design/12-api-design.md
// section 9). Reading and writing ask the same question, so one policy is enough: grant says what the server may do.
func ofEntity(table string) string {
	return strings.ReplaceAll(`alter table T alter column legal_entity_id set not null; alter table T enable row level security; `+
		`create policy entity on T using (legal_entity_id = (select org.legal_entity()));`, "T", table)
}

// The same policy, as rules below prints it.
const sameEntity = "(legal_entity_id = ( SELECT org.legal_entity() AS legal_entity))"

type ownRule struct {
	why   string
	rules []string // all its policies, as rules below prints them
}

// Tables with legal_entity_id and no shop_id, and tables of payroll, that have another rule than ofEntity. A
// reviewer checks every line. customer.customer and customer.customer_access come here: another legal entity sees
// a row when the customer agreed (ADR 0028). So does payroll.payroll_rule, which is the same for everyone.
var ownRules = map[string]ownRule{
	"org.shop": {"it is the shop itself, so its id is what a transaction may read", []string{"r permissive {0} (id = ANY (( SELECT org.shops() AS shops)::bigint[])) -"}},
}

// Every table of a legal entity: those of payroll also when a row names a shop (ADR 0030).
const entityTables = `select c.oid::regclass::text as name, c.relrowsecurity as guarded, c.relispartition as part,
		exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'legal_entity_id' and a.attnotnull and not a.attisdropped) as owned,
		array(select concat_ws(' ', p.polcmd::text, case when p.polpermissive then 'permissive' else 'restrictive' end, p.polroles::text,
			coalesce(pg_get_expr(p.polqual, c.oid), '-'), coalesce(pg_get_expr(p.polwithcheck, c.oid), '-')) from pg_policy p where p.polrelid = c.oid order by p.polname) as rules
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and (n.nspname = 'payroll'
		or exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'legal_entity_id' and not a.attisdropped)
			and not exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'shop_id' and not a.attisdropped))
	order by 1`

// openToOthers reads the structure, so it also covers the tables of later migrations.
func openToOthers(t *testing.T, pool *pgxpool.Pool, own map[string]ownRule) (wrong []string) {
	t.Helper()
	rows, err := pool.Query(t.Context(), entityTables)
	if err != nil {
		t.Fatal(err)
	}
	tables, err := pgx.CollectRows(rows, pgx.RowToStructByName[struct {
		Name                 string
		Guarded, Part, Owned bool
		Rules                []string
	}])
	if err != nil {
		t.Fatal(err)
	}
	missing := maps.Clone(own)
	for _, table := range tables {
		if rule, ok := own[table.Name]; ok {
			delete(missing, table.Name)
			if rule.why == "" || !slices.Equal(table.Rules, rule.rules) || len(rule.rules) > 0 && !table.Guarded {
				wrong = append(wrong, fmt.Sprintf("%s: has the policies %q, but ownRules says %q because %q", table.Name, table.Rules, rule.rules, rule.why))
			}
			continue
		}
		right := len(table.Rules) == 1 && (table.Rules[0] == "* permissive {0} "+sameEntity+" -" || table.Rules[0] == "* permissive {0} "+sameEntity+" "+sameEntity)
		closed := table.Part && len(table.Rules) == 0 // the server reads the table that it is a part of
		if !table.Guarded || !table.Owned || !right && !closed {
			wrong = append(wrong, fmt.Sprintf("%s: its rows belong to a legal entity: every shop of it sees them and no other legal entity does. It needs legal_entity_id bigint and "+
				"no other policy than this one. Write in the migration: %s A table with another rule goes into ownRules with the reason", table.Name, ofEntity(table.Name)))
		}
	}
	for name := range missing {
		wrong = append(wrong, name+": is in ownRules, but there is no such table of a legal entity")
	}
	slices.Sort(wrong)
	return wrong
}

func TestStructureKeepsLegalEntitiesApart(t *testing.T) {
	d := dbtest.New(t)
	for _, wrong := range openToOthers(t, d.Owner, ownRules) {
		t.Errorf("db/S21 %s", wrong)
	}
	const made = "create table stock.lost (id bigint, organization_id bigint, legal_entity_id bigint not null, accepted_at_shop_id bigint);"
	const guarded = made + "alter table stock.lost enable row level security;"
	const using = "create policy entity on stock.lost using "
	const same = "(legal_entity_id = (select org.legal_entity()))"
	const shop = "(shop_id = any ((select org.shops())::bigint[]))"
	for _, c := range []struct{ name, sql, table string }{
		{"as the message says", made + ofEntity("stock.lost"), ""},
		{"the new row is checked too", guarded + using + same + "with check" + same, ""},
		{"payroll, with the shop that pays", "create table payroll.lost (legal_entity_id bigint, shop_id bigint);" + ofEntity("payroll.lost"), ""},
		{"partitions", "create table stock.lost (legal_entity_id bigint) partition by list (legal_entity_id); create table stock.lost_1 partition of stock.lost default; alter table stock.lost_1 enable row level security;" + ofEntity("stock.lost"), ""},
		{"a table of a shop", "create table stock.lost (legal_entity_id bigint, shop_id bigint)", ""}, // db/S18
		{"a table of the group", "create table stock.lost (organization_id bigint)", ""},              // everyone shares it
		{"machinery", "create table platform.lost (id bigint)", ""},                                   // as the tables of River
		{"a column that was removed", "create table stock.lost (legal_entity_id bigint); alter table stock.lost drop column legal_entity_id", ""},

		{"nothing", made, "stock.lost"},
		{"no policy", guarded, "stock.lost"},
		{"row security off", guarded + using + same + "; alter table stock.lost disable row level security", "stock.lost"},
		{"only for reading", guarded + "create policy entity on stock.lost for select using " + same, "stock.lost"},
		{"or true", guarded + using + "(legal_entity_id = (select org.legal_entity()) or true)", "stock.lost"},
		{"everyone", guarded + using + "(true)", "stock.lost"},
		{"writes for everyone", guarded + using + same + "with check (true)", "stock.lost"},
		{"compared with the number of the group", guarded + using + "(legal_entity_id = (select org.organization()))", "stock.lost"},
		{"compared with the group", guarded + using + "(organization_id = (select org.organization()))", "stock.lost"},
		{"only the shop that accepted", guarded + using + "(accepted_at_shop_id = any ((select org.shops())::bigint[]))", "stock.lost"},
		{"one policy more", guarded + using + same + "; create policy more on stock.lost for select using (id > 0)", "stock.lost"},
		{"nobody", guarded + "create policy entity on stock.lost as restrictive using " + same, "stock.lost"},
		{"for another account", guarded + "create policy entity on stock.lost to pharmaflow_owner using " + same, "stock.lost"},
		{"the legal entity may be missing", "create table stock.lost (legal_entity_id bigint); alter table stock.lost enable row level security;" + using + same, "stock.lost"},
		{"a loose partition", "create table stock.kept (legal_entity_id bigint) partition by list (legal_entity_id);" + ofEntity("stock.kept") +
			"create table stock.lost partition of stock.kept default; alter table stock.lost enable row level security;" + using + "(true)", "stock.lost"},
		{"payroll as a table of a shop", "create table payroll.lost (legal_entity_id bigint not null, shop_id bigint); alter table payroll.lost enable row level security; create policy see on payroll.lost for select using " + shop, "payroll.lost"},
		{"payroll without a legal entity", "create table payroll.lost (id bigint, shop_id bigint)", "payroll.lost"},
	} {
		t.Run("db/S21 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			found := openToOthers(t, d.Owner, ownRules)
			if c.table == "" && len(found) != 0 || c.table != "" && (len(found) != 1 || !strings.HasPrefix(found[0], c.table+": ") || !strings.Contains(found[0], ofEntity(c.table))) {
				t.Errorf("got %q, want only %q", found, c.table)
			}
			exec(t, d.Owner, "drop table if exists stock.lost, stock.kept, platform.lost, payroll.lost")
		})
	}
	const loose = "drop policy see on org.shop; create policy see on org.shop for select using (true)"
	const strict = "drop policy see on org.shop; create policy see on org.shop for select using (id = any ((select org.shops())::bigint[]))"
	for _, c := range []struct {
		name, sql, back string
		own             map[string]ownRule
		want            string
	}{
		{"loosened", loose, strict, ownRules, "org.shop: has the policies"},
		{"not guarded", "alter table org.shop disable row level security", "alter table org.shop enable row level security", ownRules, "org.shop: has the policies"},
		{"without a reason", "", "", map[string]ownRule{"org.shop": {"", ownRules["org.shop"].rules}}, "org.shop: has the policies"},
		{"not listed", "", "", nil, "org.shop: its rows belong to"},
		{"listed for nothing", "", "", map[string]ownRule{"org.shop": ownRules["org.shop"], "stock.gone": {why: "x"}}, "stock.gone: is in ownRules"},
	} {
		t.Run("db/S21 a table with another rule: "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			if found := openToOthers(t, d.Owner, c.own); len(found) != 1 || !strings.HasPrefix(found[0], c.want) {
				t.Errorf("got %q, want %q", found, c.want)
			}
			exec(t, d.Owner, c.back)
		})
	}
}

// What a pharmacist accepted counts in every shop of the legal entity and nowhere else (docs/design/02-flows-rules.md).
func TestLegalEntitiesStayApart(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, "create table drugref.accepted (id bigint, legal_entity_id bigint, note text); insert into drugref.accepted values (1, 1, 'a'), (2, 2, 'b');"+
		ofEntity("drugref.accepted")+"grant select, insert, update, delete on drugref.accepted to pharmaflow_app")
	const all = "select id || note from drugref.accepted order by 1"
	try := func(who db.Actor, sql string) (rows int64, err error) {
		err = d.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error {
			tag, err := tx.Exec(ctx, sql)
			rows = tag.RowsAffected()
			return err
		})
		return rows, err
	}
	sees := func(who db.Actor, want string) {
		t.Helper()
		if err := d.Read(t.Context(), who, func(_ context.Context, r db.Reader) error {
			if got := strings.Join(list(t, r, all), " "); got != want {
				t.Errorf("db/S22 shop %d sees %q, want %q", who.Shop, got, want)
			}
			return nil
		}); err != nil {
			t.Error(err)
		}
	}
	sees(one, "1a")
	sees(two, "1a")
	sees(three, "2b")
	for _, c := range []struct {
		who  db.Actor
		sql  string
		rows int64
		code string
	}{
		{one, "insert into drugref.accepted values (3, 1, 'c')", 1, ""},
		{two, "update drugref.accepted set note = 'd' where id = 3", 1, ""}, // the other shop wrote it
		{three, "update drugref.accepted set note = 'x' where id = 3", 0, ""},
		{three, "delete from drugref.accepted where id = 3", 0, ""},
		{three, "insert into drugref.accepted values (4, 1, 'x')", 0, "42501"},
		{one, "update drugref.accepted set legal_entity_id = 2 where id = 3", 0, "42501"},
	} {
		if rows, err := try(c.who, c.sql); rows != c.rows || code(err) != c.code || c.code == "" && err != nil {
			t.Errorf("db/S22 shop %d, %s: %d rows, %v", c.who.Shop, c.sql, rows, err)
		}
	}
	sees(one, "1a 3d")
	sees(three, "2b")
	if got := list(t, pools.App, all); len(got) != 0 {
		t.Errorf("db/S22 without a scope: %v", got)
	}
}

// Functions of the owner that the server may call and that name a table where shop_id may be empty: what each one
// shows, and to whom. A reviewer checks every line, because such a function goes past row security.
var doors = map[string]string{
	"platform.trace_event(text,text,text,bigint)": "adds an entry for the shop of the transaction and shows nothing (SYS-06/S9)",
}

// A table outside payroll where a row may have no shop. With the two policies of db/S18 the server would not see such
// a row and nothing would say so, and a wider policy would show it to every shop. So the server has no right there.
const mayLackShop = `mixed as (select c.oid, c.oid::regclass::text as name, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where c.relkind in ('r', 'p') and not c.relispartition and n.nspname !~ '^pg_' and n.nspname not in ('information_schema', 'payroll')
		and exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'shop_id' and not a.attnotnull and not a.attisdropped))`

const reachable = `with ` + mayLackShop + ` select name || ': the server would miss the rows without a shop, and not say so. Write in the migration: alter table ' || name ||
		' alter column shop_id set not null; or: revoke all on ' || name || ' from pharmaflow_app; and let functions of the owner read and write it (docs/design/12-api-design.md section 9)'
	from mixed where has_table_privilege('pharmaflow_app', oid, 'select, insert, update, delete, truncate, references, trigger, maintain')
		or has_any_column_privilege('pharmaflow_app', oid, 'select, insert, update, references') order by 1`

const doorsNow = `with ` + mayLackShop + ` select distinct p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace, mixed
	where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.prokind in ('f', 'p') and p.prosecdef
		and has_function_privilege('pharmaflow_app', p.oid, 'execute') and pg_get_functiondef(p.oid) ~ ('\m' || mixed.relname || '\M') order by 1`

func TestStructureHidesRowsWithoutShop(t *testing.T) {
	d := dbtest.New(t)
	for _, wrong := range list(t, d.Owner, reachable) {
		t.Errorf("db/S23 %s", wrong)
	}
	known := slices.Sorted(maps.Keys(doors))
	if found := list(t, d.Owner, doorsNow); !slices.Equal(found, known) {
		t.Errorf("db/S23 the server reaches rows without a shop through %v, want only %v: say in doors what a function shows and to whom", found, known)
	}
	const table = "create table stock.lost (shop_id bigint, legal_entity_id bigint, id bigint);"
	const function = "create function stock.find() returns bigint language sql security definer set search_path = '' as 'select max(id) from stock.lost';"
	const call = "grant execute on function stock.find() to pharmaflow_app;"
	for _, c := range []struct {
		name, sql   string
		right, door bool
	}{
		{"nobody may", table, false, false},
		{"each row has a shop", "create table stock.lost (shop_id bigint not null, id bigint); grant select on stock.lost to pharmaflow_app;" + function + call, false, false},
		{"payroll", "create table payroll.lost (shop_id bigint, id bigint); grant select on payroll.lost to pharmaflow_app", false, false}, // db/S21
		{"no shop at all", "create table stock.lost (id bigint); grant select on stock.lost to pharmaflow_app", false, false},
		{"reads", table + "grant select on stock.lost to pharmaflow_app", true, false},
		{"adds", table + "grant insert on stock.lost to pharmaflow_app", true, false},
		{"one column", table + "grant select (id) on stock.lost to pharmaflow_app", true, false},
		{"everyone", table + "grant select on stock.lost to public", true, false},
		{"a function that is not listed", table + function + call, false, true},
		{"a function with a body that PostgreSQL parsed", table + "create function stock.find() returns bigint language sql security definer set search_path = '' return (select max(id) from stock.lost);" + call, false, true},
		{"a function that it may not call", table + function, false, false},
		{"a function that runs as the server", table + strings.Replace(function, "security definer", "", 1) + call, false, false},
	} {
		t.Run("db/S23 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			if found := list(t, d.Owner, reachable); len(found) > 0 != c.right || c.right && !strings.HasPrefix(found[0], "stock.lost: ") {
				t.Errorf("rights: %q", found)
			}
			if found := list(t, d.Owner, doorsNow); slices.Contains(found, "stock.find()") != c.door {
				t.Errorf("functions: %q", found)
			}
			exec(t, d.Owner, "drop function if exists stock.find(); drop table if exists stock.lost, payroll.lost")
		})
	}
}

// The function of docs/design/12-api-design.md section 9, on a table like file_object. The numbers are the rows.
func TestFileIsOpenedByNumberAndKind(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, `create table platform.paper (id bigint, organization_id bigint not null, legal_entity_id bigint, shop_id bigint, kind text not null, storage_key text);
		alter table platform.paper enable row level security;
		insert into platform.paper values (1, 1, 1, 1, 'receipt', 'shop'), (2, 1, 1, null, 'certificate', 'entity'), (3, 1, null, null, 'picture', 'group');
		create function platform.open_paper(id bigint, kind text) returns text language sql stable security definer set search_path = '' as $$
			select f.storage_key from platform.paper f where f.id = $1 and f.kind = $2 and case
				when f.shop_id is not null then f.shop_id = any (org.shops())
				when f.legal_entity_id is not null then f.legal_entity_id = org.legal_entity()
				else f.organization_id = org.organization() end
		$$;
		grant execute on function platform.open_paper(bigint, text) to pharmaflow_app`)
	if found := list(t, pools.Owner, reachable); len(found) != 0 {
		t.Errorf("db/S23 %v", found)
	}
	const open = "select concat_ws(' ', platform.open_paper(1, 'receipt'), platform.open_paper(2, 'certificate'), platform.open_paper(3, 'picture'), platform.open_paper(2, 'picture'))"
	for who, want := range map[db.Actor]string{one: "shop entity group", two: "entity group", three: "group"} {
		if err := d.Read(t.Context(), who, func(_ context.Context, r db.Reader) error {
			if got := list(t, r, open)[0]; got != want {
				t.Errorf("db/S23 shop %d opens %q, want %q", who.Shop, got, want)
			}
			return nil
		}); err != nil {
			t.Error(err)
		}
	}
	if got := list(t, pools.App, open)[0]; got != "" {
		t.Errorf("db/S23 without a scope: %q", got)
	}
}

// As TestOwnerOfDatabaseClosesIt, but for a shop that has the version before. The names need quotes.
func TestUpdateSaysWhichRightsAreMissing(t *testing.T) {
	const create, other = "grant create on database D to T", "create table stock.fresh (id bigint)"
	const open = "revoke temporary on database D from public, pharmaflow_app"
	for _, c := range []struct {
		name string
		had  []string // versions after 3 that the shop has
		up   []string // and what the new version of the program adds
		wide bool     // the server may create temporary things, as in a copy
		want string   // what the owner of the database must run
	}{
		{name: "a schema", up: []string{other, "create schema extra"}, want: create},
		{name: "an extension", up: []string{other, "CREATE\n EXTENSION IF NOT EXISTS btree_gist"}, want: create},
		{name: "a schema, and a copy", up: []string{"create schema extra"}, wide: true, want: create + "; " + open},
		{name: "neither, in a copy", up: []string{other}, wide: true, want: open},
		{name: "neither", up: []string{other + "; -- create schema is only a word here\n/* create extension\n too */ select 1;\n-- +goose Down\ncreate schema extra"}},
		{name: "a schema that is there", had: []string{"create schema extra"}, up: []string{other}},
	} {
		t.Run("db/S24 "+c.name, func(t *testing.T) {
			ctx, d := t.Context(), dbtest.Empty(t)
			base, super := d.App.Config().ConnConfig.Database, d.App.Config().ConnConfig.User
			tail := base[len(base)-8:]
			name, cloud, tables := `pf_test_the "shop" `+tail, `pf_test_cloud "admin" `+tail, `pf_test_the "tables" `+tail
			id := func(name string) string { return pgx.Identifier{name}.Sanitize() }
			named := strings.NewReplacer("D", id(name), "T", id(tables))
			admin := dbtest.As(t, base, super)
			dbtest.Account(t, cloud, "")
			dbtest.Account(t, tables, "")
			exec(t, admin, "create database "+id(name)+" owner "+id(cloud))
			defer exec(t, admin, "drop database "+id(name)+" with (force)")
			owner, migrates := dbtest.As(t, name, cloud), dbtest.As(t, name, tables)

			restore, err := db.ReplaceMigrations(c.had...)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { restore() }()
			exec(t, owner, named.Replace(create+"; grant create on schema public to T; "+open))
			if _, err := db.Migrate(ctx, migrates); err != nil {
				t.Fatal(err)
			}
			exec(t, owner, named.Replace("revoke create on database D from T; revoke create on schema public from T"))
			if c.wide {
				exec(t, owner, named.Replace("grant temporary on database D to public"))
			}
			before := list(t, migrates, applied)

			if _, err = db.ReplaceMigrations(append(slices.Clone(c.had), c.up...)...); err != nil {
				t.Fatal(err)
			}
			if c.want != "" {
				n, err := db.Migrate(ctx, migrates)
				want := named.Replace(c.want)
				if n != 0 || err == nil || err.Error() != db.ErrNotDatabaseOwner.Error()+" "+cloud+" รัน: "+want {
					t.Fatalf("%d applied, %v, want ErrNotDatabaseOwner with only %s", n, err, want)
				}
				if after := list(t, migrates, applied); !slices.Equal(before, after) {
					t.Errorf("before %v, after %v", before, after)
				}
				exec(t, owner, want)
			}
			if n, err := db.Migrate(ctx, migrates); err != nil || n != len(c.up) {
				t.Errorf("%d applied, %v", n, err)
			}
			if err := db.Check(ctx, dbtest.As(t, name, "pharmaflow_app")); err != nil {
				t.Error(err)
			}
		})
	}
}
