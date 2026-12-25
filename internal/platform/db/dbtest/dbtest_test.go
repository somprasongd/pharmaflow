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
	"slices"
	"strings"
	"testing"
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

// structure is all that a migration can leave: rights, owners, columns, rules, code, and the values of all rows except
// when they were written.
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
	union all select concat_ws(' ', 'rows', c.oid::regclass, (xpath('/row/n/text()', query_to_xml('select count(*) || '' '' || md5(string_agg(line, '','' order by line)) as n from (select regexp_replace(r::text, ''\d{4}-\d\d-\d\d \d\d:\d\d:[^",]+'', ''a time'', ''g'') from ' || c.oid::regclass || ' r) as r(line)', false, true, '')))[1]) from pg_class c where relkind in ('r', 'p') and relnamespace::regnamespace::text !~ '^(pg_|information)'`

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

// The files can change after a test was compiled. TestTemplateIsOfThisCode starts itself once more, with a migration and
// Go code that are not those on the disk.
func TestTemplateIsOfThisCode(t *testing.T) {
	const marks = "select coalesce(obj_description('org'::regnamespace), 'nothing') || ' from the migration, ' || coalesce(obj_description('platform'::regnamespace), 'nothing') || ' from Go'"
	want := "nothing from the migration, nothing from Go"
	if os.Getenv("PF_TEST_OTHER_CODE") != "" {
		want = "a mark from the migration, a mark from Go"
	} else {
		repo, dir := "../../../..", t.TempDir()
		changed, err := os.OpenRoot(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer changed.Close()
		other := map[string]string{}
		for file, change := range map[string][2]string{
			"db/migrations/00009_org_staff.sql": {"-- +goose Up\n", "-- +goose Up\ncomment on schema org is 'a mark';\n"},
			"internal/platform/jobs/schema/schema.go": {"error { return to(ctx, pool, first) }",
				`error { if err := to(ctx, pool, first); err != nil { return err }; _, err := pool.Exec(ctx, "comment on schema platform is 'a mark'"); return err }`},
		} {
			text, err := fs.ReadFile(os.DirFS(repo), file)
			if err != nil || !strings.Contains(string(text), change[0]) {
				t.Fatalf("gate/S44 this test changes nothing in %s: %v", file, err)
			}
			if err := changed.WriteFile(filepath.Base(file), []byte(strings.Replace(string(text), change[0], change[1], 1)), 0o600); err != nil {
				t.Fatal(err)
			}
			real, err := filepath.Abs(filepath.Join(repo, file))
			if err != nil {
				t.Fatal(err)
			}
			other[real] = filepath.Join(dir, filepath.Base(file))
		}
		list, err := json.Marshal(map[string]any{"Replace": other})
		if err != nil {
			t.Fatal(err)
		}
		if err := changed.WriteFile("overlay.json", list, 0o600); err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(t.Context(), "go", "test", "-count=1", "-run=^TestTemplateIsOfThisCode$", ".")
		cmd.Env = append(os.Environ(), "PF_TEST_OTHER_CODE=1", "GOFLAGS="+os.Getenv("GOFLAGS")+" -overlay="+filepath.Join(dir, "overlay.json"))
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Errorf("gate/S44 with the other code: %v\n%s", err, out)
		}
	}
	if got := rows(t, New(t).Owner, marks); got[0] != want {
		t.Errorf("gate/S44 the database has %s, want %s", got[0], want)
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
func gone(t *testing.T, conn *pgx.Conn, name string) {
	t.Helper()
	for end := time.Now().Add(time.Minute); ; time.Sleep(20 * time.Millisecond) {
		if left, err := ask(t.Context(), conn, "select datname from pg_database where datname = '"+name+"'"); err != nil {
			t.Fatal(err)
		} else if len(left) == 0 {
			return
		} else if time.Now().After(end) {
			t.Fatalf("%s is still there after a minute", name)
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
	gone(t, conn, left)
	for range cap(drops) { // the other drops, if there are any, have ended too
		drops <- struct{}{}
	}
	for range cap(drops) {
		<-drops
	}
	for _, name := range []string{ready, used, other} {
		if there, err := ask(t.Context(), conn, "select datname from pg_database where datname = '"+name+"'"); err != nil || len(there) != 1 {
			t.Errorf("gate/S45 %s was dropped although it is in use or not ours: %v", name, err)
		}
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
	soon.Ended(t, "a test whose database cannot be dropped yet", func() { drop(t, address(t), waits) })
	do("commit")
	gone(t, conn, waits)

	// The program ends at once.
	other, err := pgx.Connect(t.Context(), address(t))
	if err != nil {
		t.Fatal(err)
	}
	send(t.Context(), other, "drop database "+ends)
	_ = other.PgConn().Conn().Close()
	gone(t, conn, ends)

	do("alter database " + stays + " is_template true")
	defer do("alter database " + stays + " is_template false")
	drop(t, address(t), stays)
	if err := soon.From(t, "why the database is not dropped", notGone); !strings.Contains(err.Error(), "cannot drop a template database") {
		t.Errorf("gate/S46 %v", err)
	}
}
