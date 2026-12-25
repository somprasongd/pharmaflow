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

// filled is SQL that is true when every row of table c has a value in the column. attnotnull alone is not enough: with
// "not valid" PostgreSQL does not look at the rows that were already there.
func filled(column string) string {
	return `exists (select from pg_attribute a join pg_constraint o on o.conrelid = a.attrelid and o.contype = 'n' and o.conkey = array[a.attnum] and o.convalidated
		where a.attrelid = c.oid and a.attname = ` + column + ` and a.attnotnull)`
}

type ownRule struct {
	why   string
	rules []string // all its policies, as rules below prints them, or one of these two
}

// What a table without a policy is.
const (
	nobodySees   = "closed: row security is on without a policy"
	everyoneSees = "open to all: row security is off"
)

// Tables without shop_id, and tables of payroll, that have another rule than ofLevel. A reviewer checks every line.
// customer.customer and customer.customer_access come here: another legal entity sees a row when the customer agreed
// (ADR 0028). So does payroll.payroll_rule, which is the same for everyone (everyoneSees).
var ownRules = map[string]ownRule{
	"org.organization": {"it is the group itself, and nobody changes it yet", []string{"r permissive {0} (id = ( SELECT org.organization() AS organization)) -"}},
	"org.legal_entity": {"it is the legal entity itself: one does not see the others of the group", []string{"r permissive {0} (id = ( SELECT org.legal_entity() AS legal_entity)) -"}},
	"org.shop":         {"it is the shop itself, so its id is what a transaction may read", []string{"r permissive {0} (id = ANY (( SELECT org.shops() AS shops)::bigint[])) -"}},
}

// Every table that says who owns a row but not which shop, those of payroll also when a row names a shop (ADR 0030),
// and the group itself. One with none of the three columns must be in untraced of the package audit (SYS-06/S6).
var sharedTables = `select c.oid::regclass::text as name, c.relrowsecurity as guarded, c.relispartition as part, l.level,
		` + filled("l.level || '_id'") + ` as owned,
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
		rules := table.Rules
		if !table.Guarded {
			rules = append([]string{everyoneSees}, rules...)
		} else if len(rules) == 0 {
			rules = []string{nobodySees}
		}
		if rule, ok := own[table.Name]; ok {
			delete(missing, table.Name)
			if rule.why == "" || !slices.Equal(rules, rule.rules) {
				wrong = append(wrong, fmt.Sprintf("%s: has the policies %q, but ownRules says %q because %q. It needs a reason, and nobodySees or everyoneSees when it has no policy", table.Name, rules, rule.rules, rule.why))
			}
			continue
		}
		same := "* permissive {0} " + printed(table.Level)
		right := len(rules) == 1 && (rules[0] == same+" -" || rules[0] == same+" "+printed(table.Level) ||
			table.Part && rules[0] == nobodySees) // the server reads the table that it is a part of
		if !table.Owned || !right {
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
		{"the rows that were there may have no legal entity", "create table stock.lost (id bigint not null, legal_entity_id bigint); insert into stock.lost values (1, null); alter table stock.lost add constraint filled not null legal_entity_id not valid;" +
			"alter table stock.lost enable row level security;" + using + same, "stock.lost"},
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
	const made, closed, gone = "create table payroll.lost (id bigint);", "alter table payroll.lost enable row level security;", "drop table payroll.lost"
	const policy = "create policy see on payroll.lost for select using (id > 0);"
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
		want            string // "" when nothing is wrong
	}{
		{"db/S21 loosened", shop, shopBack, ownRules, "org.shop: has the policies"},
		{"db/S25 legal entity loosened", entity, entityBack, ownRules, "org.legal_entity: has the policies"},
		{"db/S25 group loosened", group, groupBack, ownRules, "org.organization: has the policies"},
		{"db/S21 not guarded", "alter table org.shop disable row level security", "alter table org.shop enable row level security", ownRules, "org.shop: has the policies"},
		{"db/S21 without a reason", "", "", but("org.shop", ownRule{"", ownRules["org.shop"].rules}), "org.shop: has the policies"},
		{"db/S21 not listed", "", "", unlisted, "org.shop: its rows belong to"},
		{"db/S21 listed for nothing", "", "", but("stock.gone", ownRule{why: "x"}), "stock.gone: is in ownRules"},
		{"db/S21 closed", made + closed, gone, but("payroll.lost", ownRule{"x", []string{nobodySees}}), ""},
		{"db/S21 closed, but everyone sees it", made, gone, but("payroll.lost", ownRule{"x", []string{nobodySees}}), "payroll.lost: has the policies"},
		{"db/S21 closed, with a policy that row security does not ask", made + policy, gone, but("payroll.lost", ownRule{"x", []string{nobodySees}}), "payroll.lost: has the policies"},
		{"db/S21 open", made, gone, but("payroll.lost", ownRule{"x", []string{everyoneSees}}), ""},
		{"db/S21 open, but nobody sees it", made + closed, gone, but("payroll.lost", ownRule{"x", []string{everyoneSees}}), "payroll.lost: has the policies"},
		{"db/S21 neither closed nor open", made + closed, gone, but("payroll.lost", ownRule{"x", nil}), "payroll.lost: has the policies"},
	} {
		t.Run(c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			if found := openToOthers(t, d.Owner, c.own); c.want == "" && len(found) != 0 || c.want != "" && (len(found) != 1 || !strings.HasPrefix(found[0], c.want)) {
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

type door struct {
	hash string // of the whole function, so that a new version of it is read again
	why  string // what it shows, to whom, and the scenario that proves it
}

// Every function that runs as the owner: row security does not hold in it. Also one that the server may not call itself,
// because a trigger, an aggregate or another function may call it. A reviewer checks every line. An ordinary function
// that such a function calls runs as the owner too and is not listed, so a change there needs the same care.
var doors = map[string]door{
	"org.scope_of(bigint)": {"ba714faaa76302dee042eed892ad1ce37a6426046a0079f7236874f450f63f12",
		"shows the ids of the legal entity and the group of one shop, to set the scope (db/S1)"},
	"org.shops_of(bigint)": {"e64203e74732ae4ffbed5d46f97a6a52bcfba5abac99febac604a6d80303987e",
		"shows the ids of the shops that one staff member may enter today, to choose the scope (SYS-02/S10)"},
	"org.owns_other_shops_of(bigint)": {"8f878b0863d3bf01754279a48c606c917b6c1a309dec56740adda02e37c8a409",
		"says yes or no: whether the one who works owns and may manage every other shop of a staff member for as long as that one works there, and no without a scope (SYS-02/S16, S21)"},
	"org.keep_owner()": {"860726525c225063f50d7de7f9817f0a35c83c07209cd881e4ad36a77dded923",
		"refuses the change that takes the last owner of a shop, shows nothing, and the server may not call it (SYS-02/S14)"},
	"org.keep_name()": {"5cd1a3dbf65f3806bbd600a2909f7daa412c93f742a1108e1431758964d21f7f",
		"refuses a second active person with the same name in a shop where both still work, shows only that, and the server may not call it (SYS-02/S20)"},
	"org.keep_old_name()": {"2d56a13aa25630c1600c623ec93c748de5c203f83c9fc14f26f59ef20de60fd6",
		"keeps the old name and licence number of the row that changed, shows nothing, and the server may not call it (SYS-02/S25)"},
	"platform.add_entry(platform.audit_log)": {"01690dd26aa3f6210380369d76428e9b18af96bf6618df4bdba49549433d68a8",
		"adds the entry that platform.trace or platform.trace_event made, shows nothing, and the server may not call it (SYS-06/S1)"},
	"platform.trace()": {"81014d3b6357983b88469df1c1255067ea8f51902f0abdeefabb10aa9b023c5f",
		"adds an entry for the row that changes and shows nothing (SYS-06/S3)"},
	"platform.trace_event(text,text,text,bigint)": {"1e2ae5a6c5c25a79cf1b09cc06d29bb97ccc7ab19df467c096200fb6d4a49121",
		"adds an entry for the shop of the transaction and shows nothing (SYS-06/S9)"},
}

const doorsNow = `select p.oid::regprocedure::text || ' ' || encode(sha256(convert_to(pg_get_functiondef(p.oid), 'UTF8')), 'hex') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
	where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and p.prosecdef`

// unread says which functions a reviewer did not read as they are now.
func unread(t *testing.T, pool *pgxpool.Pool, known map[string]door) (wrong []string) {
	t.Helper()
	missing := maps.Clone(known)
	for _, one := range list(t, pool, doorsNow) {
		at := strings.LastIndex(one, " ")
		name, hash := one[:at], one[at+1:]
		if is, ok := known[name]; !ok || is.hash != hash || strings.TrimSpace(is.why) == "" {
			wrong = append(wrong, fmt.Sprintf("%s: runs as the owner, so row security does not hold in it. Read it as it is now, prove with a test what it shows and to whom, and write in doors: %q: {%q, \"what it shows, to whom, and the scenario\"}", name, name, hash))
		}
		delete(missing, name)
	}
	for name := range missing {
		wrong = append(wrong, name+": is in doors, but there is no such function")
	}
	slices.Sort(wrong)
	return wrong
}

// A table outside payroll where a row may have no shop, also when it is a part of another. With the two policies of
// db/S18 the server would not see such a row and nothing would say so, and a wider policy would show it to every shop.
// So the server has no right there.
var reachable = `with mixed as (select c.oid, c.oid::regclass::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname not in ('information_schema', 'payroll')
			and exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'shop_id' and not a.attisdropped) and not ` + filled("'shop_id'") + `)
	select name || ': the server would miss the rows without a shop, and not say so. Write in the migration: alter table ' || name ||
		' alter column shop_id set not null; or: revoke all on ' || name || ' from pharmaflow_app; and let functions of the owner read and write it (docs/design/12-api-design.md section 9)'
	from mixed where has_table_privilege('pharmaflow_app', oid, 'select, insert, update, delete, truncate, references, trigger, maintain')
		or has_any_column_privilege('pharmaflow_app', oid, 'select, insert, update, references') order by 1`

func TestStructureHidesRowsWithoutShop(t *testing.T) {
	d := dbtest.New(t)
	for _, wrong := range list(t, d.Owner, reachable) {
		t.Errorf("db/S23 %s", wrong)
	}
	const table = "create table stock.lost (shop_id bigint, legal_entity_id bigint, id bigint);"
	const read = "grant select on stock.lost to pharmaflow_app"
	const parts = "create table stock.whole (shop_id bigint, id bigint) partition by list (shop_id); create table stock.lost partition of stock.whole default;"
	const later = "create table stock.lost (id bigint not null, shop_id bigint); insert into stock.lost values (1, null); alter table stock.lost add constraint filled not null shop_id not valid;"
	for _, c := range []struct {
		name, sql string
		wrong     bool
	}{
		{"nobody may", table, false},
		{"each row has a shop", "create table stock.lost (shop_id bigint not null, id bigint);" + read, false},
		{"each row has a shop, checked later", later + "delete from stock.lost; alter table stock.lost validate constraint filled;" + read, false},
		{"each row of the part has a shop", parts + "alter table stock.lost alter column shop_id set not null;" + read, false},
		{"payroll", "create table payroll.lost (shop_id bigint, id bigint); grant select on payroll.lost to pharmaflow_app", false}, // db/S21
		{"no shop at all", "create table stock.lost (id bigint);" + read, false},
		{"reads", table + read, true},
		{"adds", table + "grant insert on stock.lost to pharmaflow_app", true},
		{"one column", table + "grant select (id) on stock.lost to pharmaflow_app", true},
		{"everyone", table + "grant select on stock.lost to public", true},
		{"a part", parts + read, true},
		{"the rows that were there may have no shop", later + read, true},
	} {
		t.Run("db/S23 "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			if found := list(t, d.Owner, reachable); len(found) > 0 != c.wrong || c.wrong && !strings.HasPrefix(found[0], "stock.lost: ") {
				t.Errorf("got %q", found)
			}
			exec(t, d.Owner, "drop table if exists stock.lost, stock.whole, payroll.lost")
		})
	}
}

func TestStructureListsWhatRunsAsTheOwner(t *testing.T) {
	d := dbtest.New(t)
	for _, wrong := range unread(t, d.Owner, doors) {
		t.Errorf("db/S23 %s", wrong)
	}
	exec(t, d.Owner, `create table stock.lost (shop_id bigint, id bigint) partition by list (shop_id); create table stock.part partition of stock.lost default;
		create table drugref.lost (legal_entity_id bigint); create table payroll.lost (legal_entity_id bigint);
		create view stock.seen with (security_invoker) as select * from stock.lost`)
	function := func(name, body string) string {
		return "create function stock." + name + "() returns bigint language sql security definer set search_path = '' as '" + body + "'; grant execute on function stock." + name + "() to pharmaflow_app;"
	}
	find := function("find", "select 1")
	hash := func(name string) string {
		for _, one := range list(t, d.Owner, doorsNow) {
			if hash, ok := strings.CutPrefix(one, "stock."+name+"() "); ok {
				return hash
			}
		}
		return ""
	}
	exec(t, d.Owner, find)
	const why = "the number 1 (db/S23)"
	listed := map[string]door{"stock.find()": {hash("find"), why}}
	exec(t, d.Owner, "drop function stock.find()")
	closed := find + "revoke execute on function stock.find() from pharmaflow_app"
	const nowhere = "stock.find(): is in doors, but there is no such function"
	for _, c := range []struct {
		name, sql string
		listed    map[string]door
		want      string // "" when nothing is wrong
	}{
		{"with a reason", find, listed, ""},
		{"that runs as the server", strings.Replace(find, "security definer", "", 1), nil, ""},
		{"not listed", find, nil, "stock.find(): runs as the owner"},
		{"without a reason", find, map[string]door{"stock.find()": {listed["stock.find()"].hash, " "}}, "stock.find(): runs as the owner"},
		{"changed", function("find", "select 2"), listed, "stock.find(): runs as the owner"},
		{"changed only in who calls it", strings.Replace(find, "language sql", "language sql stable", 1), listed, "stock.find(): runs as the owner"},
		{"gone", "", listed, nowhere},
		{"in capitals", function("find", "SELECT MAX(ID) FROM STOCK.LOST"), nil, "stock.find(): runs as the owner"},
		{"through a view", function("find", "select max(id) from stock.seen"), nil, "stock.find(): runs as the owner"},
		{"that the server may not call", closed, nil, "stock.find(): runs as the owner"}, // another one may, or an aggregate
		{"that the server may not call, changed", strings.Replace(closed, "select 1", "select 2", 1), listed, "stock.find(): runs as the owner"},
		{"a part of a table", function("find", "select max(id) from stock.part"), nil, "stock.find(): runs as the owner"},
		{"a table of a legal entity", function("find", "select max(legal_entity_id) from drugref.lost"), nil, "stock.find(): runs as the owner"},
		{"a table of payroll", function("find", "select max(legal_entity_id) from payroll.lost"), nil, "stock.find(): runs as the owner"},
		{"a body that PostgreSQL parsed", "create function stock.find() returns bigint language sql security definer set search_path = '' return (select max(id) from stock.lost); grant execute on function stock.find() to pharmaflow_app", nil, "stock.find(): runs as the owner"},
		{"a procedure", "create procedure stock.find() language sql security definer set search_path = '' as 'delete from stock.lost'; grant execute on procedure stock.find() to pharmaflow_app", nil, "stock.find(): runs as the owner"},
		{"a trigger", "create function stock.find() returns trigger language plpgsql security definer set search_path = '' as 'begin return new; end'; create trigger odd before insert on drugref.lost for each row execute function stock.find()", nil, "stock.find(): runs as the owner"},
	} {
		t.Run("db/S23 a function "+c.name, func(t *testing.T) {
			exec(t, d.Owner, c.sql)
			known := maps.Clone(doors)
			maps.Copy(known, c.listed)
			found := unread(t, d.Owner, known)
			if c.want == "" && len(found) != 0 || c.want != "" && (len(found) != 1 || !strings.HasPrefix(found[0], c.want)) {
				t.Errorf("got %q, want %q", found, c.want)
			}
			if c.want != "" && c.want != nowhere && !strings.Contains(strings.Join(found, ""), `write in doors: "stock.find()": {"`+hash("find")+`", "`) {
				t.Errorf("it does not say what to write: %q", found)
			}
			exec(t, d.Owner, "drop trigger if exists odd on drugref.lost; drop routine if exists stock.find()")
		})
	}
	t.Run("db/S23 functions in the order of another language", func(t *testing.T) { // PostgreSQL can sort these two unlike Go
		known := maps.Clone(doors)
		for _, name := range []string{"entries", "entries_all"} {
			exec(t, d.Owner, strings.ReplaceAll(function(name, "select 1"), name+"()", name+"(id bigint)"))
		}
		for _, one := range list(t, d.Owner, doorsNow) {
			if name, hash, _ := strings.Cut(one, " "); strings.HasPrefix(name, "stock.") {
				known[name] = door{hash, why}
			}
		}
		if found := unread(t, d.Owner, known); len(known) != len(doors)+2 || len(found) != 0 {
			t.Errorf("got %q", found)
		}
	})
}

// The function of docs/design/12-api-design.md section 9, on a table like file_object. The numbers are the rows.
func TestFileIsOpenedByNumberAndKind(t *testing.T) {
	d, pools := setup(t)
	exec(t, pools.Owner, `create table platform.paper (id bigint, organization_id bigint not null, legal_entity_id bigint, shop_id bigint, kind text not null, storage_key text, deleted_at timestamptz);
		alter table platform.paper enable row level security;
		insert into platform.paper (id, organization_id, legal_entity_id, shop_id, kind, storage_key) values (1, 1, 1, 1, 'receipt', 'shop'), (2, 1, 1, null, 'certificate', 'entity'), (3, 1, null, null, 'picture', 'group'),
			(4, 1, 1, 1, 'receipt', 'deleted');
		update platform.paper set deleted_at = now() where id = 4;
		create function platform.open_paper(id bigint, kind text) returns text language sql stable security definer set search_path = '' as $$
			select f.storage_key from platform.paper f where f.id = $1 and f.kind = $2 and f.deleted_at is null and case
				when f.shop_id is not null then f.shop_id = any (org.shops())
				when f.legal_entity_id is not null then f.legal_entity_id = org.legal_entity()
				else f.organization_id = org.organization() end
		$$;
		grant execute on function platform.open_paper(bigint, text) to pharmaflow_app`)
	if found := list(t, pools.Owner, reachable); len(found) != 0 {
		t.Errorf("db/S23 %v", found)
	}
	const open = "select concat_ws(' ', platform.open_paper(1, 'receipt'), platform.open_paper(2, 'certificate'), platform.open_paper(3, 'picture'), platform.open_paper(2, 'picture'), platform.open_paper(4, 'receipt'))"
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

// cloudShop returns an empty database, as TestOwnerOfDatabaseClosesIt makes it: its owner, the owner of the tables that
// has every right that a first migrate needs, and the server. Named writes D and T with the names of the database and
// the owner of the tables.
func cloudShop(t *testing.T) (owner, migrates, app *pgxpool.Pool, named func(string) string) {
	t.Helper()
	d := dbtest.Empty(t)
	base, super := d.App.Config().ConnConfig.Database, d.App.Config().ConnConfig.User
	tail := base[len(base)-8:]
	name, cloud, tables := `pf_test_the "shop" `+tail, `pf_test_cloud "admin" `+tail, `pf_test_the "tables" `+tail
	id := func(name string) string { return pgx.Identifier{name}.Sanitize() }
	admin := dbtest.As(t, base, super)
	dbtest.Account(t, cloud, "")
	dbtest.Account(t, tables, "")
	exec(t, admin, "create database "+id(name)+" owner "+id(cloud))
	t.Cleanup(func() {
		if _, err := admin.Exec(context.Background(), "drop database "+id(name)+" with (force)"); err != nil { // t.Context has ended
			t.Error(err)
		}
	})
	owner, migrates = dbtest.As(t, name, cloud), dbtest.As(t, name, tables)
	named = strings.NewReplacer("D", id(name), "T", id(tables)).Replace
	exec(t, owner, named(mayCreate+"; "+mayPublic+"; "+closeIt))
	return owner, migrates, dbtest.As(t, name, "pharmaflow_app"), named
}

const (
	mayCreate = "grant create on database D to T"
	mayNot    = "revoke create on database D from T"
	mayPublic = "grant create on schema public to T"
	notPublic = "revoke create on schema public from T"
	closeIt   = "revoke temporary on database D from public, pharmaflow_app"
)

// needs puts up in place of the real versions after 3, and says which of them need the right to create.
func needs(t *testing.T, listed map[int64][]string, up ...string) {
	t.Helper()
	restore, err := db.ReplaceMigrations(up...)
	if err != nil {
		t.Fatal(err)
	}
	old := *db.NeedsCreate
	*db.NeedsCreate = listed
	t.Cleanup(func() { restore(); *db.NeedsCreate = old })
}

// As TestOwnerOfDatabaseClosesIt, but for a shop that has the version before. The names need quotes.
func TestUpdateSaysWhichRightsAreMissing(t *testing.T) {
	const other = "create table stock.fresh (id bigint)"
	const extension = "create extension if not exists btree_gist"
	for _, c := range []struct {
		name   string
		had    []string // versions after 3 that the shop has
		up     []string // and what the new version of the program adds
		listed map[int64][]string
		owner  string // what the owner of the database did in between
		want   string // what the owner of the database must run
	}{
		{name: "a schema", up: []string{other, "create schema extra"}, listed: map[int64][]string{5: nil}, want: mayCreate},
		{name: "an extension", up: []string{other, extension}, listed: map[int64][]string{5: {"btree_gist"}}, want: mayCreate},
		{name: "an extension that is there", up: []string{other, extension}, listed: map[int64][]string{5: {"btree_gist"}}, owner: "create extension btree_gist"},
		{name: "one of two extensions is there", up: []string{other, extension + "; create extension if not exists citext"},
			listed: map[int64][]string{5: {"btree_gist", "citext"}}, owner: "create extension btree_gist", want: mayCreate},
		{name: "a schema, and a copy", up: []string{"create schema extra"}, listed: map[int64][]string{4: nil}, owner: "grant temporary on database D to public", want: mayCreate + "; " + closeIt},
		{name: "neither, in a copy", up: []string{other}, owner: "grant temporary on database D to public", want: closeIt},
		{name: "neither", up: []string{other}},
		{name: "a schema that is there", had: []string{"create schema extra"}, up: []string{other}, listed: map[int64][]string{4: nil}},
	} {
		t.Run("db/S24 "+c.name, func(t *testing.T) {
			ctx := t.Context()
			owner, migrates, app, named := cloudShop(t)
			needs(t, c.listed, c.had...)
			if _, err := db.Migrate(ctx, migrates); err != nil {
				t.Fatal(err)
			}
			exec(t, owner, named(mayNot+"; "+notPublic+"; "+c.owner))
			before := list(t, migrates, applied)

			needs(t, c.listed, append(slices.Clone(c.had), c.up...)...)
			if c.want != "" {
				n, err := db.Migrate(ctx, migrates)
				want := named(c.want)
				if n != 0 || err == nil || err.Error() != db.ErrNotDatabaseOwner.Error()+" "+list(t, owner, "select current_user::text")[0]+" รัน: "+want {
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
			if err := db.Check(ctx, app); err != nil {
				t.Error(err)
			}
		})
	}
}

// wrongNeeds upgrades one version at a time with an account that may not create in the database or in the schema public,
// so PostgreSQL says which versions need that. It also covers a version that is written in Go. A version that no
// ordinary account can apply stops the test.
func wrongNeeds(t *testing.T) (wrong []string) {
	t.Helper()
	owner, migrates, _, named := cloudShop(t)
	versions, err := db.Versions(migrates)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateTo(t.Context(), migrates, versions[0]); err != nil {
		t.Fatal(err)
	}
	exec(t, owner, named(notPublic))
	unknown := maps.Clone(*db.NeedsCreate)
	for _, version := range versions[1:] {
		names, listed := unknown[version]
		delete(unknown, version)
		exec(t, owner, named(mayNot))
		err := db.MigrateTo(t.Context(), migrates, version)
		if err == nil {
			if listed {
				wrong = append(wrong, fmt.Sprintf("version %d does not need the right to create in the database: remove it from needsCreate in db.go", version))
			}
			continue
		}
		if code(err) != "42501" {
			t.Fatalf("version %d: %v", version, err)
		}
		if len(names) > 0 {
			for _, name := range names {
				exec(t, owner, "create extension "+pgx.Identifier{name}.Sanitize())
			}
			if err = db.MigrateTo(t.Context(), migrates, version); err == nil {
				continue
			}
			wrong = append(wrong, fmt.Sprintf("version %d also needs the right when the owner of the database added %v: %v", version, names, err))
			for _, name := range names {
				exec(t, owner, "drop extension "+pgx.Identifier{name}.Sanitize())
			}
		}
		exec(t, owner, named(mayCreate))
		err = db.MigrateTo(t.Context(), migrates, version)
		if code(err) == "42501" {
			exec(t, owner, named(mayPublic))
			if err = db.MigrateTo(t.Context(), migrates, version); err == nil {
				wrong = append(wrong, fmt.Sprintf("version %d creates something in the schema public, where migrate has no right after the first time: use the schema of a module", version))
			}
			exec(t, owner, named(notPublic))
		} else if !listed {
			wrong = append(wrong, fmt.Sprintf("version %d needs the right to create in the database: add it to needsCreate in db.go, with the names of its extensions when it needs the right for nothing else", version))
		}
		if err != nil {
			t.Fatalf("version %d, with the right to create in the database: %v", version, err)
		}
	}
	for version := range unknown {
		wrong = append(wrong, fmt.Sprintf("version %d is in needsCreate in db.go, but there is none, or it is the first", version))
	}
	slices.Sort(wrong)
	return wrong
}

func TestEachVersionSaysWhetherItCreates(t *testing.T) {
	for _, wrong := range wrongNeeds(t) {
		t.Errorf("db/S24 %s", wrong)
	}
	// All in one upgrade, as versions 4, 5 and so on. Each extension is used once.
	up, listed, want := []string{}, map[int64][]string{99: nil}, []string{"version 99 is in needsCreate"}
	for i, c := range []struct {
		name, up   string // the name is for the reader
		listed     bool
		extensions []string
		want       string // "" when nothing is wrong
	}{
		{"a schema", "create schema one", true, nil, ""},
		{"an extension", "create extension if not exists btree_gist", true, []string{"btree_gist"}, ""},
		{"only words", "select 'create schema extra' -- create schema extra\n/* create extension\n too */", false, nil, ""},

		{"a schema that is not listed", "create schema two", false, nil, "needs the right"},
		{"another name for a schema", "alter schema two rename to three", false, nil, "needs the right"},
		{"in public", "create type public.odd as (id bigint)", false, nil, "creates something in the schema public"},
		{"a function in public", "create function public.odd() returns int language sql return 1", false, nil, "creates something in the schema public"},
		{"after the sign of a comment", "select '-- ', '/*'; create schema four", false, nil, "needs the right"},
		{"put together", "-- +goose StatementBegin\ndo $$ begin execute 'create ' || 'schema five'; end $$;\n-- +goose StatementEnd\nselect 1", false, nil, "needs the right"},
		{"an extension that is not listed", "create extension if not exists citext", false, nil, "needs the right"},
		{"listed for nothing", "select 1", true, []string{"hstore"}, "does not need"},
		{"a schema too", "create extension if not exists pg_trgm; create schema six", true, []string{"pg_trgm"}, "also needs the right"},
		{"fails when the extension is there", "create extension btree_gin", true, []string{"btree_gin"}, "also needs the right"},
	} {
		version := int64(4 + i)
		up = append(up, c.up)
		if c.listed {
			listed[version] = c.extensions
		}
		if c.want != "" {
			want = append(want, fmt.Sprintf("version %d %s", version, c.want))
		}
	}
	needs(t, listed, up...)
	found := wrongNeeds(t)
	slices.Sort(want)
	if !slices.EqualFunc(found, want, strings.HasPrefix) {
		t.Errorf("db/S24 got %q, want %q", found, want)
	}
}
