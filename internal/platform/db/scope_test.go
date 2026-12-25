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

// Who shares the rows of a table without a shop. The column is this name with _id, and org has a function with it.
const legalEntity, organization = "legal_entity", "organization"

// ofLevel is what a migration writes for such a table (docs/design/12-api-design.md section 9). Reading and writing
// ask the same question, so one policy is enough: grant says what the server may do.
func ofLevel(level, table string) string {
	return fmt.Sprintf(`alter table %[1]s alter column %[2]s_id set not null; alter table %[1]s enable row level security; `+
		`create policy share on %[1]s using (%[2]s_id = (select org.%[2]s()));`, table, level)
}

// The same policy, as rules below prints it.
func printed(level string) string {
	return fmt.Sprintf("(%[1]s_id = ( SELECT org.%[1]s() AS %[1]s))", level)
}

type ownRule struct {
	why   string
	rules []string // all its policies, as rules below prints them
}

// Tables without shop_id, and tables of payroll, that have another rule than ofLevel. A reviewer checks every line.
// customer.customer and customer.customer_access come here: another legal entity sees a row when the customer agreed
// (ADR 0028). So does payroll.payroll_rule, which is the same for everyone.
var ownRules = map[string]ownRule{
	"org.organization": {"it is the group itself, and nobody changes it yet", []string{"r permissive {0} (id = ( SELECT org.organization() AS organization)) -"}},
	"org.legal_entity": {"it is the legal entity itself: one does not see the others of the group", []string{"r permissive {0} (id = ( SELECT org.legal_entity() AS legal_entity)) -"}},
	"org.shop":         {"it is the shop itself, so its id is what a transaction may read", []string{"r permissive {0} (id = ANY (( SELECT org.shops() AS shops)::bigint[])) -"}},
}

// Every table that says who owns a row but not which shop, those of payroll also when a row names a shop (ADR 0030),
// and the group itself. One with none of the three columns must be in untraced of the package audit (SYS-06/S6).
const sharedTables = `select c.oid::regclass::text as name, c.relrowsecurity as guarded, c.relispartition as part, l.level,
		exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = l.level || '_id' and a.attnotnull and not a.attisdropped) as owned,
		array(select concat_ws(' ', p.polcmd::text, case when p.polpermissive then 'permissive' else 'restrictive' end, p.polroles::text,
			coalesce(pg_get_expr(p.polqual, c.oid), '-'), coalesce(pg_get_expr(p.polwithcheck, c.oid), '-')) from pg_policy p where p.polrelid = c.oid order by p.polname) as rules
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
		cross join lateral (select coalesce(array_agg(a.attname::text), '{}') as names from pg_attribute a where a.attrelid = c.oid and not a.attisdropped
			and a.attname in ('shop_id', 'legal_entity_id', 'organization_id')) has
		cross join lateral (select case when n.nspname = 'payroll' or 'legal_entity_id' = any (has.names) then 'legal_entity' else 'organization' end as level) l
	where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
		and (n.nspname = 'payroll' or c.oid = 'org.organization'::regclass or has.names <> '{}' and 'shop_id' <> all (has.names))
	order by 1`

// openToOthers reads the structure, so it also covers the tables of later migrations.
func openToOthers(t *testing.T, pool *pgxpool.Pool, own map[string]ownRule) (wrong []string) {
	t.Helper()
	rows, err := pool.Query(t.Context(), sharedTables)
	if err != nil {
		t.Fatal(err)
	}
	tables, err := pgx.CollectRows(rows, pgx.RowToStructByName[struct {
		Name, Level          string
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
		same := "* permissive {0} " + printed(table.Level)
		right := len(table.Rules) == 1 && (table.Rules[0] == same+" -" || table.Rules[0] == same+" "+printed(table.Level))
		closed := table.Part && len(table.Rules) == 0 // the server reads the table that it is a part of
		if !table.Guarded || !table.Owned || !right && !closed {
			wrong = append(wrong, fmt.Sprintf("%s: its rows belong to one %s: every shop of it shares them and nobody else sees them. It needs %s_id bigint and "+
				"no other policy than this one. Write in the migration: %s A table with another rule goes into ownRules with the reason",
				table.Name, strings.ReplaceAll(table.Level, "_", " "), table.Level, ofLevel(table.Level, table.Name)))
		}
	}
	for name := range missing {
		wrong = append(wrong, name+": is in ownRules, but there is no such table without a shop")
	}
	slices.Sort(wrong)
	return wrong
}

func TestStructureKeepsLegalEntitiesApart(t *testing.T) {
	d := dbtest.New(t)
	for _, wrong := range openToOthers(t, d.Owner, ownRules) {
		t.Errorf("db/S21 db/S25 %s", wrong)
	}
	const made = "create table stock.lost (id bigint, organization_id bigint, legal_entity_id bigint not null, accepted_at_shop_id bigint);"
	const guarded = made + "alter table stock.lost enable row level security;"
	const using = "create policy entity on stock.lost using "
	const same = "(legal_entity_id = (select org.legal_entity()))"
	const shop = "(shop_id = any ((select org.shops())::bigint[]))"
	for _, c := range []struct{ name, sql, table string }{
		{"as the message says", made + ofLevel(legalEntity, "stock.lost"), ""},
		{"the new row is checked too", guarded + using + same + "with check" + same, ""},
		{"payroll, with the shop that pays", "create table payroll.lost (legal_entity_id bigint, shop_id bigint);" + ofLevel(legalEntity, "payroll.lost"), ""},
		{"partitions", "create table stock.lost (legal_entity_id bigint) partition by list (legal_entity_id); create table stock.lost_1 partition of stock.lost default; alter table stock.lost_1 enable row level security;" + ofLevel(legalEntity, "stock.lost"), ""},
		{"a table of a shop", "create table stock.lost (legal_entity_id bigint, shop_id bigint)", ""}, // db/S18
		{"machinery", "create table platform.lost (id bigint)", ""},                                   // as the tables of River: SYS-06/S6 asks why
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
		{"a loose partition", "create table stock.kept (legal_entity_id bigint) partition by list (legal_entity_id);" + ofLevel(legalEntity, "stock.kept") +
			"create table stock.lost partition of stock.kept default; alter table stock.lost enable row level security;" + using + "(true)", "stock.lost"},
		{"payroll as a table of a shop", "create table payroll.lost (legal_entity_id bigint not null, shop_id bigint); alter table payroll.lost enable row level security; create policy see on payroll.lost for select using " + shop, "payroll.lost"},
		{"payroll without a legal entity", "create table payroll.lost (id bigint, shop_id bigint)", "payroll.lost"},
	} {
		t.Run("db/S21 "+c.name, func(t *testing.T) { tryTable(t, d.Owner, legalEntity, c.sql, c.table) })
	}
}

// tryTable makes a table and expects one problem, with the SQL to write, or none when wrong is "".
func tryTable(t *testing.T, owner *pgxpool.Pool, level, sql, wrong string) {
	t.Helper()
	exec(t, owner, sql)
	found := openToOthers(t, owner, ownRules)
	if wrong == "" && len(found) != 0 || wrong != "" && (len(found) != 1 || !strings.HasPrefix(found[0], wrong+": ") || !strings.Contains(found[0], ofLevel(level, wrong))) {
		t.Errorf("got %q, want only %q", found, wrong)
	}
	exec(t, owner, "drop table if exists stock.lost, stock.kept, platform.lost, payroll.lost")
}

func TestStructureSharesInTheGroup(t *testing.T) {
	d := dbtest.New(t)
	const guarded = "create table stock.lost (id bigint, organization_id bigint not null); alter table stock.lost enable row level security;"
	const using = "create policy share on stock.lost using "
	const same = "(organization_id = (select org.organization()))"
	for _, c := range []struct{ name, sql, table string }{
		{"as the message says", "create table stock.lost (id bigint, organization_id bigint);" + ofLevel(organization, "stock.lost"), ""},
		{"the new row is checked too", guarded + using + same + "with check" + same, ""},

		{"nothing", "create table stock.lost (id bigint, organization_id bigint not null)", "stock.lost"},
		{"no policy", guarded, "stock.lost"},
		{"row security off", guarded + using + same + "; alter table stock.lost disable row level security", "stock.lost"},
		{"only for reading", guarded + "create policy share on stock.lost for select using " + same, "stock.lost"},
		{"or true", guarded + using + "(organization_id = (select org.organization()) or true)", "stock.lost"},
		{"whenever a scope is set", guarded + using + "((select org.organization()) is not null)", "stock.lost"},
		{"writes for everyone", guarded + using + same + "with check (true)", "stock.lost"},
		{"compared with the number of the legal entity", guarded + using + "(organization_id = (select org.legal_entity()))", "stock.lost"},
		{"one policy more", guarded + using + same + "; create policy more on stock.lost for select using (id > 0)", "stock.lost"},
		{"nobody", guarded + "create policy share on stock.lost as restrictive using " + same, "stock.lost"},
		{"the group may be missing", "create table stock.lost (organization_id bigint); alter table stock.lost enable row level security;" + using + same, "stock.lost"},
	} {
		t.Run("db/S25 "+c.name, func(t *testing.T) { tryTable(t, d.Owner, organization, c.sql, c.table) })
	}
}

func TestTablesWithAnotherRule(t *testing.T) {
	d := dbtest.New(t)
	but := func(table string, rule ownRule) map[string]ownRule {
		own := maps.Clone(ownRules)
		own[table] = rule
		return own
	}
	unlisted := maps.Clone(ownRules)
	delete(unlisted, "org.shop")
	const reads = " for select using "
	loosen := func(table, right string) (sql, back string) {
		again := "drop policy see on " + table + "; create policy see on " + table + reads
		return again + "(true)", again + right
	}
	shop, shopBack := loosen("org.shop", "(id = any ((select org.shops())::bigint[]))")
	entity, entityBack := loosen("org.legal_entity", "(id = (select org.legal_entity()))")
	group, groupBack := loosen("org.organization", "(id = (select org.organization()))")
	for _, c := range []struct {
		name, sql, back string
		own             map[string]ownRule
		want            string
	}{
		{"db/S21 loosened", shop, shopBack, ownRules, "org.shop: has the policies"},
		{"db/S25 legal entity loosened", entity, entityBack, ownRules, "org.legal_entity: has the policies"},
		{"db/S25 group loosened", group, groupBack, ownRules, "org.organization: has the policies"},
		{"db/S21 not guarded", "alter table org.shop disable row level security", "alter table org.shop enable row level security", ownRules, "org.shop: has the policies"},
		{"db/S21 without a reason", "", "", but("org.shop", ownRule{"", ownRules["org.shop"].rules}), "org.shop: has the policies"},
		{"db/S21 not listed", "", "", unlisted, "org.shop: its rows belong to"},
		{"db/S21 listed for nothing", "", "", but("stock.gone", ownRule{why: "x"}), "stock.gone: is in ownRules"},
	} {
		t.Run(c.name, func(t *testing.T) {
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
	shareRows(t, "db/S22", legalEntity, []share{
		{one, "1a", "insert into stock.shared values (3, 1, 'c')", 1, ""},
		{two, "1a 3c", "update stock.shared set note = 'd' where id = 3", 1, ""}, // the other shop wrote it
		{three, "2b", "update stock.shared set note = 'x' where id = 3", 0, ""},
		{three, "2b", "delete from stock.shared where id = 3", 0, ""},
		{three, "2b", "insert into stock.shared values (4, 1, 'x')", 0, "42501"},
		{one, "1a 3d", "update stock.shared set legal_entity_id = 2 where id = 3", 0, "42501"},
		{one, "1a 3d", "select", 0, ""},
	})
}

// A database has one group, so row 2 belongs to none. Which person may see or change a row is for the API to say.
func TestGroupSharesItsRows(t *testing.T) {
	shareRows(t, "db/S25", organization, []share{
		{one, "1a", "insert into stock.shared values (3, 1, 'c')", 1, ""},
		{three, "1a 3c", "update stock.shared set note = 'd' where id = 3", 1, ""}, // a shop of another legal entity
		{two, "1a 3d", "update stock.shared set note = 'x' where id = 2", 0, ""},
		{two, "1a 3d", "delete from stock.shared where id = 2", 0, ""},
		{two, "1a 3d", "insert into stock.shared values (4, 2, 'x')", 0, "42501"},
		{one, "1a 3d", "update stock.shared set organization_id = 2 where id = 3", 0, "42501"},
		{three, "1a 3d", "delete from stock.shared where id = 3", 1, ""},
		{one, "1a", "select", 0, ""},
	})
}

type share struct {
	who  db.Actor
	sees string // before the SQL
	sql  string
	rows int64
	code string // of the error of PostgreSQL
}

// shareRows makes a table of the level as the message of openToOthers says, with a row for number 1 and one for 2.
func shareRows(t *testing.T, scenario, level string, steps []share) {
	d, pools := setup(t)
	exec(t, pools.Owner, "create table stock.shared (id bigint, "+level+"_id bigint, note text); insert into stock.shared values (1, 1, 'a'), (2, 2, 'b');"+
		ofLevel(level, "stock.shared")+"grant select, insert, update, delete on stock.shared to pharmaflow_app")
	const all = "select id || note from stock.shared order by 1"
	for _, c := range steps {
		if err := d.Read(t.Context(), c.who, func(_ context.Context, r db.Reader) error {
			if got := strings.Join(list(t, r, all), " "); got != c.sees {
				t.Errorf("%s shop %d sees %q before %s, want %q", scenario, c.who.Shop, got, c.sql, c.sees)
			}
			return nil
		}); err != nil {
			t.Error(err)
		}
		if c.sql == "select" {
			continue
		}
		var rows int64
		err := d.Write(t.Context(), c.who, func(ctx context.Context, tx *db.Tx) error {
			tag, err := tx.Exec(ctx, c.sql)
			rows = tag.RowsAffected()
			return err
		})
		if rows != c.rows || code(err) != c.code || c.code == "" && err != nil {
			t.Errorf("%s shop %d, %s: %d rows, %v", scenario, c.who.Shop, c.sql, rows, err)
		}
	}
	if got := list(t, pools.App, all); len(got) != 0 {
		t.Errorf("%s without a scope: %v", scenario, got)
	}
	if _, err := pools.App.Exec(t.Context(), "insert into stock.shared values (5, 1, 'x')"); code(err) != "42501" {
		t.Errorf("%s adds without a scope: %v", scenario, err)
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
