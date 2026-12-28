package dbtest

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	files "github.com/somprasongd/pharmaflow/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func TestOnlyOnThisMachine(t *testing.T) {
	for _, address := range []string{
		"postgres://postgres:x@db.example.com/postgres",
		"postgres://postgres:x@192.0.2.1:5432/postgres",
		"postgres://postgres:x@localhost,db.example.com/postgres",
		"host=db.example.com user=postgres",
	} {
		if err := Create(t.Context(), address, "pf_test_never"); !errors.Is(err, ErrElsewhere) {
			t.Errorf("db/S15 %s: %v", address, err)
		}
	}
	for _, host := range []string{"localhost", "127.0.0.1", "::1", "/var/run/postgresql"} {
		if !here(host) {
			t.Errorf("db/S15 %s is this machine", host)
		}
	}
}

// structure is all that a migration can leave: rights, owners, columns, rules, code, and the values of all rows except
// when they were written, and the id of platform.installation, which every migrated database makes at random
// (TestEveryMigratedDatabaseHasItsOwnNumber).
const structure = `select 'database ' || coalesce(replace(datacl::text, datname, ''), '') || datdba::regrole from pg_database where datname = current_database()
	union all select concat_ws(' ', 'setting', setrole::regrole, setconfig) from pg_db_role_setting where setdatabase in (0, (select oid from pg_database where datname = current_database()))
	union all select concat_ws(' ', 'schema', nspname, nspowner::regrole, nspacl) from pg_namespace where nspname !~ '^pg_(toast|temp)'
	union all select concat_ws(' ', 'relation', oid::regclass, relkind, relowner::regrole, relrowsecurity, relforcerowsecurity, relacl, pg_get_indexdef(oid), case when relkind in ('v', 'm') then pg_get_viewdef(oid) end, reloptions) from pg_class where relkind <> 'c' and relnamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'column', attrelid::regclass, attnum, attname, format_type(atttypid, atttypmod), attnotnull, attidentity, attacl, pg_get_expr(d.adbin, d.adrelid)) from pg_attribute join pg_class c on c.oid = attrelid left join pg_attrdef d on adrelid = attrelid and adnum = attnum where attnum > 0 and relnamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'constraint', conrelid::regclass, conname, pg_get_constraintdef(oid), convalidated) from pg_constraint where connamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'policy', polrelid::regclass, polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) from pg_policy
	union all select concat_ws(' ', 'trigger', pg_get_triggerdef(oid), tgenabled) from pg_trigger where not tgisinternal
	union all select concat_ws(' ', 'function', oid::regprocedure, proowner::regrole, proacl, md5(pg_get_functiondef(oid))) from pg_proc where prokind <> 'a' and pronamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'type', oid::regtype, typtype, typowner::regrole, typacl) from pg_type where typnamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'value of a type', enumtypid::regtype, enumsortorder, enumlabel) from pg_enum
	union all select concat_ws(' ', 'next number', schemaname, sequencename, last_value) from pg_sequences
	union all select concat_ws(' ', 'comment', (pg_identify_object(classoid, objoid, objsubid)).identity, description) from pg_description where objoid >= 16384
	union all select concat_ws(' ', 'later', defaclnamespace::regnamespace, defaclrole::regrole, defaclobjtype, defaclacl) from pg_default_acl
	union all select concat_ws(' ', 'extension', extname, extversion) from pg_extension
	union all select concat_ws(' ', 'version', version_id, is_applied) from public.goose_db_version
	union all select concat_ws(' ', 'version of River', to_jsonb(r) - 'created_at') from platform.river_migration r
	union all select concat_ws(' ', 'rows', c.oid::regclass, (xpath('/row/n/text()', query_to_xml('select count(*) || '' '' || md5(string_agg(line, '','' order by line)) as n from (select regexp_replace(r, ''\d{4}-\d\d-\d\d \d\d:\d\d:[^",]+'', ''a time'', ''g'') from (select ' || case c.oid when 'platform.installation'::regclass then '(to_jsonb(i) - ''id'')::text' else 'i::text' end || ' from ' || c.oid::regclass || ' i) as i(r)) as r(line)', false, true, '')))[1]) from pg_class c where relkind in ('r', 'p') and relnamespace::regnamespace::text !~ '^(pg_|information)'`

func rows(t *testing.T, pool *pgxpool.Pool, sql string) (all []string) {
	t.Helper()
	if err := pool.AcquireFunc(t.Context(), func(c *pgxpool.Conn) (err error) { all, err = ask(t.Context(), c.Conn(), sql); return err }); err != nil {
		t.Fatal(err)
	}
	slices.Sort(all)
	return all
}

func TestCopyIsTheSameAsMigrated(t *testing.T) {
	copied, small, real := NewWithCentralData(t), New(t), Empty(t)
	migrate(t, real.Owner)
	want := rows(t, real.Owner, structure)
	if len(want) < 100 {
		t.Fatalf("gate/S43 this looks at almost nothing: %v", want)
	}
	same(t, "gate/S43", rows(t, copied.Owner, structure), want)
	centralRow := func(line string) bool {
		return strings.HasPrefix(line, "rows drugref.") || strings.HasPrefix(line, "next number drugref ")
	}
	same(t, "gate/S50", slices.DeleteFunc(rows(t, small.Owner, structure), centralRow), slices.DeleteFunc(want, centralRow))
}

func TestEveryMigratedDatabaseHasItsOwnNumber(t *testing.T) {
	small, real := New(t), Empty(t)
	migrate(t, real.Owner)
	seen := map[string]bool{}
	for _, d := range []DB{small, NewWithCentralData(t), real} {
		got := rows(t, d.Owner, "select coalesce(id::text, '') from platform.installation")
		if len(got) != 1 || len(got[0]) != 36 || seen[got[0]] {
			t.Fatalf("gate/S43 gate/S50 want one number that no other database has, got %q after %v", got, seen)
		}
		seen[got[0]] = true
	}
	// Only that value may differ: not another column of the table, how many rows it has, or such a value elsewhere.
	line := func(table string) string {
		all := rows(t, small.Owner, structure)
		return all[slices.IndexFunc(all, func(line string) bool { return strings.HasPrefix(line+" ", "rows "+table+" ") })] // nothing follows the name when it is empty
	}
	for _, c := range []struct {
		name, table, sql string
		isSame           bool
	}{
		{"the number", "platform.installation", "update platform.installation set id = gen_random_uuid()", true},
		{"another column", "platform.installation", "alter table platform.installation add other uuid; update platform.installation set other = id", false},
		{"no row", "platform.installation", "delete from platform.installation", false},
		{"another table", "org.organization", "insert into org.organization (name) values (gen_random_uuid()::text)", false},
		{"the same row with another value", "org.organization", "update org.organization set name = gen_random_uuid()::text", false},
	} {
		before := line(c.table)
		if _, err := small.Owner.Exec(t.Context(), c.sql); err != nil {
			t.Fatal(err)
		}
		if after := line(c.table); (after == before) != c.isSame {
			t.Errorf("gate/S43 gate/S50 %s: %q, before %q", c.name, after, before)
		}
	}
}

func same(t *testing.T, scenario string, got, want []string) {
	t.Helper()
	for _, line := range got {
		if !slices.Contains(want, line) {
			t.Errorf("%s only in the copy: %s", scenario, line)
		}
	}
	for _, line := range want {
		if !slices.Contains(got, line) {
			t.Errorf("%s not in the copy: %s", scenario, line)
		}
	}
}

func TestSmallDataIsMadeUp(t *testing.T) {
	d := New(t)
	names := rows(t, d.Owner, `select name_en from drugref.ingredient union all select name_th from drugref.ingredient union all select alias from drugref.ingredient_alias
		union all select trade_name from drugref.drug_registration union all select coalesce(trade_name, generic_name) from drugref.item_revision`)
	if len(names) < 8 || len(names) > 50 {
		t.Errorf("gate/S50 the small data has %d names", len(names))
	}
	for _, name := range names {
		if !strings.Contains(name, "สมมติ") && !strings.HasPrefix(strings.ToLower(name), "made-up ") {
			t.Errorf("gate/S50 %q does not say that it is made up", name)
		}
	}
	// what a shop copies: a drug whose formula is that of its generic, with its units
	if got := rows(t, d.App, `select concat_ws(' ', i.code, f.formula = g.generic_key, (select string_agg(name || factor, ' ' order by factor) from drugref.item_unit u where u.item_id = i.id))
		from drugref.item i join drugref.item_formula f on f.item_revision_id = i.current_revision_id join drugref.item g on g.id = i.generic_item_id`); !slices.Equal(got, []string{"MADE-UP-ITEM-2 t เม็ด1 แผง10 กล่อง100"}) {
		t.Errorf("gate/S50 the product of the small data is %q", got)
	}
}

var notCode = regexp.MustCompile(`'[^']*'|"[^"]*"|--[^\n]*`)

// otherThanRows returns the first statement that does not begin as one that only writes rows, or "".
func otherThanRows(text string) string {
	up, _, _ := strings.Cut(text, "-- +goose Down")
	for one := range strings.SplitSeq(notCode.ReplaceAllString(up, ""), ";") {
		if words := strings.Fields(one); len(words) > 0 && !slices.Contains([]string{"insert", "update", "delete", "with"}, words[0]) {
			return strings.Join(words[:min(len(words), 6)], " ")
		}
	}
	return ""
}

func TestOnlyDataIsReplaced(t *testing.T) {
	for _, sql := range []string{"create table a ()", "alter table a add b int", "drop view a", "grant select on a to b", "do $$ begin execute 'x;'; end $$", "/* x */ insert into a values (1)", "select a.change()"} {
		if otherThanRows("-- +goose Up\n-- isn't code\ninsert into a values ('it''s; create');\n"+sql+";") == "" {
			t.Errorf("gate/S52 not found: %s", sql)
		}
	}
	replaced, err := fs.ReadDir(smallFiles, "small")
	if err != nil || len(replaced) == 0 {
		t.Fatalf("gate/S52 nothing is replaced: %v", err)
	}
	for _, one := range replaced {
		text, err := files.Migrations.ReadFile("migrations/" + one.Name())
		if err != nil {
			t.Fatal(err)
		}
		if other := otherThanRows(string(text)); other != "" {
			t.Errorf("gate/S52 db/migrations/%s has more than data, so tests would run without it: %s ... Put that in a migration of its own, or remove the file from dbtest/small", one.Name(), other)
		}
	}
}

func TestDatabasesAreApart(t *testing.T) {
	one := New(t)
	rows(t, one.Owner, "with a as (insert into org.organization (name) values ('made up') returning name) select name from a")
	if got := rows(t, New(t).Owner, "select name from org.organization"); len(got) != 0 {
		t.Errorf("gate/S43 a later test sees what this one wrote: %v", got)
	}
	if got := rows(t, Copy(t, one).Owner, "select name from org.organization"); !slices.Equal(got, []string{"made up"}) {
		t.Errorf("gate/S43 a copy on purpose: %v", got)
	}
	if got := rows(t, one.Owner, "select datname::text from pg_database where datallowconn and datname = '"+withSmall.ready+"'"); len(got) != 0 {
		t.Error("gate/S43 a test can change the template")
	}
}

// empty makes an empty database with a name that begins with prefix. It is dropped after the test.
func empty(t *testing.T, prefix string) string {
	t.Helper()
	name := prefix + strings.ToLower(rand.Text())
	t.Cleanup(func() { admin(t, address(t), "drop database if exists "+name+" with (force)") })
	if err := Create(t.Context(), address(t), name); err != nil {
		t.Fatal(err)
	}
	return name
}

// gone waits for the end of a drop.
func gone(t *testing.T, scenario string, conn *pgx.Conn, name string) {
	t.Helper()
	for end := time.Now().Add(time.Minute); ; time.Sleep(20 * time.Millisecond) {
		if left, err := ask(t.Context(), conn, "select datname from pg_database where datname = '"+name+"'"); err != nil {
			t.Fatal(err)
		} else if len(left) == 0 {
			return
		} else if time.Now().After(end) {
			t.Fatalf("%s %s is still there after a minute", scenario, name)
		}
	}
}

func TestLeftTemplatesGo(t *testing.T) {
	New(t)                                                             // so that this program has a template
	left, other := empty(t, "pf_template_"), empty(t, "xpf_template_") // the second is not a name of ours
	used := "pf_template_" + strings.ToLower(rand.Text())
	user, err := hold(t, used) // before it is there, or another program that starts now drops it
	if err != nil {
		t.Fatal(err)
	}
	defer user.Close(context.WithoutCancel(t.Context()))
	defer admin(t, address(t), "drop database if exists "+used)
	if err := Create(t.Context(), address(t), used); err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.Connect(t.Context(), address(t))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.WithoutCancel(t.Context()))
	removeLeft(t, conn)
	gone(t, "gate/S45", conn, left)
	for range cap(drops) { // the other drops, if there are any, have ended too
		drops <- struct{}{}
	}
	for range cap(drops) {
		<-drops
	}
	for _, name := range []string{withSmall.ready, used, other} {
		if there, err := ask(t.Context(), conn, "select datname from pg_database where datname = '"+name+"'"); err != nil || len(there) != 1 {
			t.Errorf("gate/S45 %s was dropped although it is in use or not ours: %v", name, err)
		}
	}
}

// The files can change after a test was compiled. This test starts itself with other code than what is on the disk, once
// with a migration in which a merged drug would miss its warnings, and once with other Go code.
func TestTemplateIsOfThisCode(t *testing.T) {
	const marks = "select concat_ws(', ', case when pg_get_viewdef('drugref.ingredient_main'::regclass) like '%merged_into_id%' then 'the right view' else 'the wrong view' end, coalesce(obj_description('platform'::regnamespace), 'no mark'))"
	want := os.Getenv("PF_TEST_OTHER_CODE")
	if want == "" {
		want = "the right view, no mark"
		for _, c := range [][4]string{
			{"db/migrations/00010_drugref_central_data.sql", "m.id = coalesce(i.merged_into_id, i.id)", "m.id = i.id", "the wrong view, no mark"},
			{"internal/platform/jobs/schema/schema.go", "error { return to(ctx, pool, first) }",
				`error { if err := to(ctx, pool, first); err != nil { return err }; _, err := pool.Exec(ctx, "comment on schema platform is 'a mark'"); return err }`, "the right view, a mark"},
		} {
			t.Run(filepath.Base(c[0]), func(t *testing.T) { withOther(t, c[0], c[1], c[2], c[3]) })
		}
	}
	if got := rows(t, New(t).Owner, marks); got[0] != want {
		t.Errorf("gate/S44 the database has %s, want %s", got[0], want)
	}
}

// withOther runs TestTemplateIsOfThisCode in a program that is compiled with a change in one file. The file stays as it is.
func withOther(t *testing.T, file, old, changed, want string) {
	t.Helper()
	path, err := filepath.Abs("../../../../" + file)
	if err != nil {
		t.Fatal(err)
	}
	text, err := fs.ReadFile(os.DirFS(filepath.Dir(path)), filepath.Base(path))
	if err != nil || !strings.Contains(string(text), old) {
		t.Fatalf("gate/S44 this test changes nothing in %s: %v", file, err)
	}
	dir := t.TempDir()
	list, err := json.Marshal(map[string]any{"Replace": map[string]string{path: filepath.Join(dir, "changed")}})
	if err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := errors.Join(root.WriteFile("changed", []byte(strings.Replace(string(text), old, changed, 1)), 0o600), root.WriteFile("overlay.json", list, 0o600)); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "go", "test", "-count=1", "-timeout=5m", "-run=^TestTemplateIsOfThisCode$", ".")
	cmd.Env = append(os.Environ(), "PF_TEST_OTHER_CODE="+want, "GOFLAGS="+os.Getenv("GOFLAGS")+" -overlay="+filepath.Join(dir, "overlay.json"))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Errorf("gate/S44 with the other code: %v\n%s", err, out)
	}
}

func TestNobodyWaitsForADrop(t *testing.T) {
	waits, ends, stays := empty(t, "pf_test_"), empty(t, "pf_test_"), empty(t, "pf_test_")
	conn, err := pgx.Connect(t.Context(), address(t))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.WithoutCancel(t.Context()))
	do := func(sql string) {
		t.Helper()
		if err := run(t.Context(), conn, sql); err != nil {
			t.Fatal(err)
		}
	}
	do("begin")
	do("alter database " + waits + " connection limit 5") // the drop waits for the end of this
	soon.Ended(t, "gate/S46 a test whose database cannot be dropped yet", func() { drop(t, address(t), waits) })
	do("commit")
	gone(t, "gate/S46", conn, waits)

	// The program ends at once.
	other, err := pgx.Connect(t.Context(), address(t))
	if err != nil {
		t.Fatal(err)
	}
	send(t.Context(), other, "drop database "+ends)
	_ = other.PgConn().Conn().Close()
	gone(t, "gate/S46", conn, ends)

	do("alter database " + stays + " is_template true")
	defer do("alter database " + stays + " is_template false")
	drop(t, address(t), stays)
	if err := soon.From(t, "gate/S46 why the database is not dropped", notGone); !strings.Contains(err.Error(), "cannot drop a template database") {
		t.Errorf("gate/S46 %v", err)
	}
}
