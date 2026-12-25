package dbtest

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"maps"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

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

// structure is all that a migration can leave: rights, owners, columns, rules, code, and rows.
const structure = `select 'database ' || coalesce(replace(datacl::text, datname, ''), '') || datdba::regrole from pg_database where datname = current_database()
	union all select concat_ws(' ', 'schema', nspname, nspowner::regrole, nspacl) from pg_namespace where nspname !~ '^pg_(toast|temp)'
	union all select concat_ws(' ', 'relation', oid::regclass, relkind, relowner::regrole, relrowsecurity, relforcerowsecurity, relacl, pg_get_indexdef(oid) , reloptions) from pg_class where relkind <> 'c' and relnamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'column', attrelid::regclass, attnum, attname, format_type(atttypid, atttypmod), attnotnull, attidentity, attacl, pg_get_expr(d.adbin, d.adrelid)) from pg_attribute join pg_class c on c.oid = attrelid left join pg_attrdef d on adrelid = attrelid and adnum = attnum where attnum > 0 and relnamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'constraint', conrelid::regclass, conname, pg_get_constraintdef(oid), convalidated) from pg_constraint where connamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'policy', polrelid::regclass, polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) from pg_policy
	union all select concat_ws(' ', 'trigger', pg_get_triggerdef(oid), tgenabled) from pg_trigger where not tgisinternal
	union all select concat_ws(' ', 'function', oid::regprocedure, proowner::regrole, proacl, md5(pg_get_functiondef(oid))) from pg_proc where prokind <> 'a' and pronamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'type', oid::regtype, typtype, typowner::regrole, typacl) from pg_type where typnamespace::regnamespace::text !~ '^(pg_|information)'
	union all select concat_ws(' ', 'later', defaclnamespace::regnamespace, defaclrole::regrole, defaclobjtype, defaclacl) from pg_default_acl
	union all select concat_ws(' ', 'extension', extname, extversion) from pg_extension
	union all select concat_ws(' ', 'version', version_id, is_applied) from public.goose_db_version
	union all select concat_ws(' ', 'version of River', to_jsonb(r) - 'created_at') from platform.river_migration r
	union all select concat_ws(' ', 'rows', c.oid::regclass, (xpath('/row/n/text()', query_to_xml('select count(*) as n from ' || c.oid::regclass, false, true, '')))[1]) from pg_class c where relkind in ('r', 'p') and relnamespace::regnamespace::text !~ '^(pg_|information)'`

func rows(t *testing.T, pool *pgxpool.Pool, sql string) (all []string) {
	t.Helper()
	if err := pool.AcquireFunc(t.Context(), func(c *pgxpool.Conn) (err error) { all, err = ask(t.Context(), c.Conn(), sql); return err }); err != nil {
		t.Fatal(err)
	}
	slices.Sort(all)
	return all
}

func TestCopyIsTheSameAsMigrated(t *testing.T) {
	copied, real := New(t), Empty(t)
	migrate(t, real.Owner)
	got, want := rows(t, copied.Owner, structure), rows(t, real.Owner, structure)
	if len(want) < 100 {
		t.Fatalf("gate/S43 this looks at almost nothing: %v", want)
	}
	for _, line := range got {
		if !slices.Contains(want, line) {
			t.Errorf("gate/S43 only in the copy: %s", line)
		}
	}
	for _, line := range want {
		if !slices.Contains(got, line) {
			t.Errorf("gate/S43 not in the copy: %s", line)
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
	if got := rows(t, one.Owner, "select datname::text from pg_database where datallowconn and datname = '"+ready+"'"); len(got) != 0 {
		t.Error("gate/S43 a test can change the template")
	}
}

func TestOtherCodeOtherTemplate(t *testing.T) {
	code := fstest.MapFS{"go.mod": {Data: []byte("a")}, "go.sum": {Data: []byte("b")}, "db/migrations/00001_a.sql": {Data: []byte("c")},
		"internal/platform/db/db.go": {Data: []byte("d")}, "internal/platform/jobs/schema/schema.go": {Data: []byte("e")}}
	sum := func(change func(fstest.MapFS)) string {
		t.Helper()
		other := maps.Clone(code)
		change(other)
		got, err := source(other)
		if err != nil || len(got) != 32 {
			t.Fatal(got, err)
		}
		return got
	}
	same := sum(func(fstest.MapFS) {})
	if got := sum(func(f fstest.MapFS) { f["internal/platform/db/db_test.go"] = &fstest.MapFile{Data: []byte("x")} }); got != same {
		t.Error("gate/S44 a test does not decide what is in the template")
	}
	seen := map[string]string{same: "nothing"}
	different := func(what string, change func(fstest.MapFS)) {
		got := sum(change)
		if seen[got] != "" {
			t.Errorf("gate/S44 %s gives the same name as %s", what, seen[got])
		}
		seen[got] = what
	}
	for name := range code {
		different("changed "+name, func(f fstest.MapFS) { f[name] = &fstest.MapFile{Data: []byte("x")} })
	}
	different("a new migration", func(f fstest.MapFS) { f["db/migrations/00002_b.sql"] = &fstest.MapFile{} })
	different("a migration with another number", func(f fstest.MapFS) {
		f["db/migrations/00002_a.sql"] = f["db/migrations/00001_a.sql"]
		delete(f, "db/migrations/00001_a.sql")
	})

	// Everything of ours that runs when a database is migrated is in the sum.
	out, err := exec.CommandContext(t.Context(), "go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, name := range strings.Fields(string(out)) {
		if name, ours := strings.CutPrefix(name, "github.com/somprasongd/pharmaflow/"); ours && name != "internal/platform/soon" { // only waits
			found++
			if !slices.ContainsFunc(made, func(one string) bool { return name == one || strings.HasPrefix(name, one+"/") }) {
				t.Errorf("gate/S44 %s decides what is in the template, and its name does not change with it: add it to made", name)
			}
		}
	}
	if found < 4 {
		t.Errorf("gate/S44 found only %d packages", found)
	}
}

// names returns names for templates that only this run of this test uses. They are dropped after it.
func names(t *testing.T, n int) (all []string) {
	t.Helper()
	prefix := "pf_test_" + strings.ToLower(rand.Text())[:10] + "_"
	for i := range n {
		name := prefix + fmt.Sprintf("%032x", i)
		t.Cleanup(func() { admin(t, address(t), "drop database if exists "+name+" with (force)") })
		all = append(all, name)
	}
	return all
}

func TestTwoWantTheTemplate(t *testing.T) {
	name := names(t, 1)[0]
	if err := Create(t.Context(), address(t), name+"_new"); err != nil { // of a program that was killed halfway
		t.Fatal(err)
	}
	var all sync.WaitGroup
	for range 3 {
		all.Go(func() {
			conn, err := hold(t, name)
			if err != nil {
				t.Errorf("gate/S45 %v", err)
				return
			}
			defer conn.Close(context.WithoutCancel(t.Context()))
		})
	}
	soon.Ended(t, "three programs that want the same template", all.Wait)
	d := create(t, name)
	if got := rows(t, d.Owner, "select datname::text from pg_database where datname like '"+name+"%'"); !slices.Equal(got, []string{name}) {
		t.Errorf("gate/S45 left: %v", got)
	}
	if whole := rows(t, d.Owner, "select (to_regclass('org.staff') is not null)::text"); whole[0] != "true" {
		t.Error("gate/S45 it is the one that was not complete")
	}
}

func TestOldTemplatesGo(t *testing.T) {
	all := names(t, kept+3)
	for _, name := range all {
		if err := Create(t.Context(), address(t), name); err != nil {
			t.Fatal(err)
		}
	}
	other := all[0] + "x" // not the form of our names
	if err := Create(t.Context(), address(t), other); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin(t, address(t), "drop database if exists "+other+" with (force)") })
	d := Empty(t)
	// The oldest one is in use by a test that still runs.
	user, err := hold(t, all[0])
	if err != nil {
		t.Fatal(err)
	}
	defer user.Close(context.WithoutCancel(t.Context()))
	conn, err := pgx.Connect(t.Context(), address(t))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.WithoutCancel(t.Context()))
	if err := removeOld(t.Context(), conn, all[len(all)-1]); err != nil {
		t.Fatal(err)
	}
	want := slices.Sorted(slices.Values(append(slices.Delete(slices.Clone(all), 1, 2), other)))
	if got := rows(t, d.Owner, "select datname::text from pg_database where datname like '"+other[:len(other)-33]+"%'"); !slices.Equal(got, want) {
		t.Errorf("gate/S46 left %v, want %v", got, want)
	}
}

func TestNobodyWaitsForADrop(t *testing.T) {
	all := names(t, 2)
	conn, err := pgx.Connect(t.Context(), address(t))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.WithoutCancel(t.Context()))
	do := func(sql string) (got []string) {
		t.Helper()
		if got, err = ask(t.Context(), conn, sql); err != nil {
			t.Fatal(err)
		}
		return got
	}
	gone := func(name string) {
		t.Helper()
		for end := time.Now().Add(time.Minute); len(do("select datname::text from pg_database where datname = '"+name+"'")) > 0; time.Sleep(20 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("gate/S49 %s is still there after a minute", name)
			}
		}
	}
	for _, name := range all {
		if err := Create(t.Context(), address(t), name); err != nil {
			t.Fatal(err)
		}
	}
	do("begin")
	do("alter database " + all[0] + " connection limit 5") // the drop waits for the end of this
	soon.Ended(t, "a test whose database cannot be dropped yet", func() { drop(t, address(t), all[0]) })
	do("commit")
	gone(all[0])

	// The program ends at once.
	other, err := pgx.Connect(t.Context(), address(t))
	if err != nil {
		t.Fatal(err)
	}
	send(t.Context(), other, "drop database "+all[1])
	_ = other.PgConn().Conn().Close()
	gone(all[1])

	drop(t, address(t), all[1])
	if err := soon.From(t, "why the database is not dropped", notGone); !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("gate/S49 %v", err)
	}
}
