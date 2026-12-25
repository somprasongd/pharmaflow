package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// aMinute stops a server that has to fail and starts instead. It would run for ever.
func aMinute(t *testing.T) context.Context {
	t.Helper()
	ctx, stop := context.WithTimeout(t.Context(), time.Minute)
	t.Cleanup(func() {
		if stop(); errors.Is(ctx.Err(), context.DeadlineExceeded) {
			t.Error("the program has to end by itself, and it still ran after a minute")
		}
	})
	return ctx
}

// migrates runs pharmaflow migrate, which may take two minutes, and returns the exit code.
func migrates(t *testing.T, stdout, stderr io.Writer) int {
	t.Helper()
	ctx, stop := context.WithTimeout(t.Context(), 2*time.Minute)
	defer stop()
	code := run(ctx, []string{"migrate"}, stdout, stderr)
	if ctx.Err() != nil {
		t.Error("pharmaflow migrate did not end: ", ctx.Err())
	}
	return code
}

// served runs the program and returns what is in its log.
func served(t *testing.T, address string) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "logs")
	t.Setenv("PF_LOG_DIR", dir)
	t.Setenv("PF_DATABASE_URL", address)
	if code := run(aMinute(t), []string{"serve"}, io.Discard, io.Discard); code != 1 {
		t.Fatal("exit code", code)
	}
	return read(t, dir)
}

func read(t *testing.T, dir string) string {
	t.Helper()
	names, _ := fs.Glob(os.DirFS(dir), "*.log")
	if len(names) != 1 {
		t.Fatalf("log files: %v", names)
	}
	text, err := fs.ReadFile(os.DirFS(dir), names[0])
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func TestServeThatCannotStart(t *testing.T) {
	address, _, _ := prepared(t)
	for _, c := range []struct{ name, address, want string }{
		{"log/S13 no database", "postgres://pharmaflow_app:not-a-password@127.0.0.1:1/shop", "*pgconn.ConnectError"},
		{"log/S13 a setting is missing", "", "main.missing"},
		{"log/S13 the account may do too much", address, "db: the account has too many rights"},
	} {
		t.Run(c.name, func(t *testing.T) {
			text := served(t, c.address)
			if !strings.Contains(text, c.want) || !strings.Contains(text, `"level":"ERROR"`) || strings.Contains(text, "not-a-password") {
				t.Errorf("%s is not in %s", c.want, text)
			}
		})
	}
	t.Run("log/S13 nobody ran migrate", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv("PF_LOG_DIR", dir)
		app := dbtest.Empty(t).App
		if err := serve(t.Context(), func(ctx context.Context) error { return db.Check(ctx, app) }); !errors.Is(err, db.ErrBehind) {
			t.Fatal(err)
		}
		if text := read(t, dir); !strings.Contains(text, "db: the structure is older than this program, run migrate") {
			t.Error(text)
		}
	})
	for _, c := range []struct {
		err  error
		want string
	}{
		{db.ErrAhead, "db: the structure is newer than this program"},
		{db.ErrOwner, "db: the account has too many rights"},
		{db.ErrNotApp, "db: the account is not pharmaflow_app"},
		{db.ErrNoRights, "db: the rights of the accounts are missing, restore the backup again"},
		{fmt.Errorf("%w stock.box", db.ErrNoRowSecurity), "db: a table has no row security, restore the backup again"},
		{db.ErrNested, "db: a transaction inside another one"},
		{db.ErrNoActor, "db: no actor"},
		{db.ErrNoShop, "db: no such shop"},
	} {
		t.Run("log/S13 "+c.want, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PF_LOG_DIR", dir)
			if err := serve(t.Context(), func(context.Context) error { return c.err }); err == nil {
				t.Fatal("it started")
			}
			if text := read(t, dir); !strings.Contains(text, c.want) {
				t.Error(text)
			}
		})
	}
	t.Run("log/S13 without PF_LOG_DIR", func(t *testing.T) {
		t.Setenv("PF_LOG_DIR", "")
		t.Setenv("ProgramData", `D:\Data`)
		want := "/var/log/pharmaflow"
		if runtime.GOOS == "windows" {
			want = `D:\Data\PharmaFlow\logs`
		}
		if got := logFolder(); got != want {
			t.Errorf("%s, want %s", got, want)
		}
	})
}

func TestServeKnowsWhyTheAuditLogRefuses(t *testing.T) {
	for want, err := range map[string]error{
		"audit: this transaction already said what it does": audit.ErrSaid,
		"platform.trace: a row of % keeps its id and its shop": &pgconn.PgError{Code: "P0001", Routine: "exec_stmt_raise",
			Message: "a row of " + customer + " keeps its id and its shop", Where: "PL/pgSQL function platform.trace() line 25 at RAISE"},
	} {
		t.Run("log/S18 serve: "+want, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PF_LOG_DIR", dir)
			_ = serve(t.Context(), func(context.Context) error { return err })
			if text := read(t, dir); !strings.Contains(text, want) || strings.Contains(text, customer) {
				t.Error(text)
			}
		})
	}
}

func TestServeThatBreaks(t *testing.T) {
	t.Run("log/S9 the server stops by a panic", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv("PF_LOG_DIR", dir)
		err := serve(t.Context(), func(context.Context) error { panic(customer) })
		if err == nil || strings.Contains(explain(err), customer) || !strings.Contains(explain(err), "main_test.go:") {
			t.Error(err)
		}
		text := read(t, dir)
		if strings.Contains(text, customer) || strings.Contains(text, "INFO") || !strings.Contains(text, `"panic":"string"`) || !strings.Contains(text, "main_test.go:") {
			t.Error(text)
		}
	})
	t.Run("log/S9 the server ends as it should", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv("PF_LOG_DIR", dir)
		if err := serve(t.Context(), func(context.Context) error { return nil }); err != nil {
			t.Error(err)
		}
		if text := read(t, dir); !strings.Contains(text, `"level":"INFO","msg":"server stopped"`) {
			t.Error(text)
		}
	})
}

// addressOf is the same server as address, in either form that pgx reads, with another database.
func addressOf(t *testing.T, address, database string) string {
	t.Helper()
	if !strings.HasPrefix(address, "postgres://") && !strings.HasPrefix(address, "postgresql://") {
		return address + " dbname=" + database // the last one counts
	}
	return changed(t, address, func(at *url.URL) {
		more := at.Query()
		for _, key := range []string{"dbname", "database"} { // these win over the path
			more.Del(key)
		}
		at.Path, at.RawPath, at.RawQuery = "/"+database, "", more.Encode()
	})
}

// changed leaves the servers as they are written: Go does not read a socket there, which PostgreSQL does.
func changed(t *testing.T, address string, change func(*url.URL)) string {
	t.Helper()
	const stand = "servers.invalid"
	around, servers := cutServers(address)
	at, err := url.Parse(around[0] + stand + around[1])
	if err != nil {
		t.Fatal("PF_TEST_DATABASE_URL cannot be read") // the cause may hold the password
	}
	change(at)
	return strings.Replace(at.String(), stand, servers, 1)
}

func cutServers(address string) (around [2]string, servers string) {
	begin := strings.Index(address, "://") + len("://")
	end := begin + strings.IndexAny(address[begin:]+"/", "/?")
	begin += strings.LastIndex(address[begin:end], "@") + 1
	return [2]string{address[:begin], address[end:]}, address[begin:end]
}

func TestAddressOf(t *testing.T) {
	for _, address := range []string{
		"postgres://postgres:dev@127.0.0.1:5432/postgres",
		"postgres://postgres:dev@127.0.0.1:5432",
		"postgres://postgres:dev@127.0.0.1:5432/?sslmode=disable",
		"postgresql://postgres:d%40v@localhost:5432/mine?sslmode=disable&dbname=mine",
		"postgres://127.0.0.1/mine?database=mine&user=postgres&password=d%26v",
		"postgres:///mine?host=/run/postgresql&user=postgres&dbname=mine",
		"postgres://postgres@localhost:5432,127.0.0.1:5433/mine",
		"postgres://postgres:d%40v@%2Frun%2Fpostgresql/mine?sslmode=disable",
		"postgres://postgres@%2Frun%2Fpostgresql:5433,localhost?dbname=mine",
		"host=localhost user=postgres",
		"host=/run/postgresql port=5433 user=postgres password='d v' dbname=mine",
		"host=localhost user=postgres database=mine",
	} {
		scenario := "log/S14 "
		if strings.Contains(address, "@%2F") {
			scenario = "log/S28 "
		}
		t.Run(scenario+address, func(t *testing.T) {
			before, err := pgx.ParseConfig(address)
			if err != nil {
				t.Fatal(err)
			}
			after, err := pgx.ParseConfig(addressOf(t, address, "ours"))
			if err != nil {
				t.Fatal(err)
			}
			if after.Database != "ours" || after.Host != before.Host || after.Port != before.Port || after.User != before.User || after.Password != before.Password || (after.TLSConfig == nil) != (before.TLSConfig == nil) || len(after.Fallbacks) != len(before.Fallbacks) {
				t.Errorf("database %s, host %s:%d, user %s", after.Database, after.Host, after.Port, after.User)
			}
		})
	}
}

// prepared is an empty database in which every new schema fails with the body, which is PL/pgSQL. So the
// first migration fails, and by the way that a real one would.
func prepared(t *testing.T) (address string, do func(sql string), fail func(body string)) {
	t.Helper()
	name := dbtest.Empty(t).Owner.Config().ConnConfig.Database
	address = addressOf(t, os.Getenv("PF_TEST_DATABASE_URL"), name)
	conn, err := pgx.Connect(t.Context(), address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	var here string
	if err := conn.QueryRow(t.Context(), `select current_database()`).Scan(&here); err != nil || here != name {
		t.Fatalf("this is the database %s and not ours: %v", here, err)
	}
	do = func(sql string) {
		t.Helper()
		if _, err := conn.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	do(`create table customer_madeup (name text constraint customer_name_once unique)`)
	do(`insert into customer_madeup values ('` + customer + `')`)
	do(`create view customer_view as select name from customer_madeup`)
	do(`create function broken() returns event_trigger language plpgsql as 'begin end'`)
	do(`create event trigger broken on ddl_command_end when tag in ('CREATE SCHEMA') execute function broken()`)
	return address, do, func(body string) {
		t.Helper()
		do(`create or replace function broken() returns event_trigger language plpgsql as $body$ begin ` + body + ` end $body$`)
	}
}

const customer = "ลูกค้าสมมติ"

func TestMigrateThatFails(t *testing.T) {
	address, do, fail := prepared(t)
	screen := func(t *testing.T, address string) string {
		t.Helper()
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		var stdout, stderr bytes.Buffer
		if code := migrates(t, &stdout, &stderr); code != 1 || stdout.Len() > 0 {
			t.Errorf("exit code %d, stdout %s", code, &stdout)
		}
		return stderr.String()
	}
	for _, name := range []string{customer, "somchai"} { // the second one looks like the name of a table
		for _, c := range []struct{ name, body, want string }{
			{"a value does not fit", `perform name::bigint from customer_madeup;`, "22P02"},
			{"a value is there twice", `insert into customer_madeup select name from customer_madeup;`, "23505 constraint customer_name_once"},
			{"a value as a search", `perform (name || ' x')::tsquery from customer_madeup;`, "42601"},
			{"a long value as a search", `perform repeat(name, 500)::tsquery from customer_madeup;`, "54000"},
			{"a value as a setting", `perform current_setting(name) from customer_madeup;`, "42704"},
			{"a value as a sequence", `perform nextval(name) from customer_madeup;`, "42P01"},
			{"a value as a database", `perform pg_database_size(name) from customer_madeup;`, "3D000"},
			{"a value as a file", `perform pg_read_file(name) from customer_madeup;`, "58P01"},
			{"a value as a file that is closed to us", `perform pg_read_file('/root/' || name) from customer_madeup;`, ""}, // the code depends on the system
			{"a check of our own", `raise exception '%', (select name from customer_madeup);`, "P0001"},
			{"a check that sounds like PostgreSQL", `raise exception 'permission denied for table %', (select name from customer_madeup) using errcode = '42501';`, "42501"},
			{"a check that names a constraint", `raise exception 'no' using errcode = '23514', constraint = (select name from customer_madeup);`, "23514 ("},
			{"a value as a code", `raise exception 'no' using errcode = (select case name when 'somchai' then 'SOMCH' else '08123' end from customer_madeup);`, "ที่ไม่รู้จัก ("},
		} {
			t.Run("log/S14 "+c.name+" "+name, func(t *testing.T) {
				do(`update customer_madeup set name = '` + name + `'`)
				fail(c.body)
				got := screen(t, address)
				for _, want := range []string{"PostgreSQL แจ้งข้อผิดพลาดรหัส " + c.want, "version:1", "ผิดพลาด:"} {
					if !strings.Contains(got, want) {
						t.Errorf("%s is not in %s", want, got)
					}
				}
				if strings.Contains(got, name) || strings.Contains(got, "SOMCH") || strings.Contains(got, "08123") {
					t.Error(got)
				}
			})
		}
	}
	for _, code := range []string{"P0002", "22023", "55000"} {
		t.Run("log/S22 raise with the code "+code, func(t *testing.T) {
			do(`update customer_madeup set name = '` + customer + `'`)
			fail(`raise exception '%', (select name from customer_madeup) using errcode = '` + code + `';`)
			if got := screen(t, address); !strings.Contains(got, "PostgreSQL แจ้งข้อผิดพลาดรหัส "+code+" (") || strings.Contains(got, customer) {
				t.Error(got)
			}
		})
	}
	for _, c := range []struct{ name, body, want string }{
		{"a view needs the table", `drop table customer_madeup;`, "cannot drop table customer_madeup because other objects depend on it"},
		{"a view needs the column", `alter table customer_madeup alter name type varchar(10);`, "cannot alter type of a column used by a view or rule"},
		{"no right to read", `set local role pharmaflow_app; perform name from customer_madeup;`, "permission denied for table customer_madeup"},
		{"no right to change", `set local role pharmaflow_app; drop table customer_madeup;`, "must be owner of table customer_madeup"},
		{"no right to create an account", `set local role pharmaflow_app; create role pf_test_never;`, "permission denied to create role"},
		{"the database shuts down", `perform pg_terminate_backend(pg_backend_pid());`, "terminating connection due to administrator command"},
	} {
		t.Run("log/S14 "+c.name, func(t *testing.T) {
			fail(c.body)
			if got := screen(t, address); !strings.Contains(got, c.want) {
				t.Error(got)
			}
		})
	}
	for _, c := range []struct{ name, body, want, hidden string }{
		{"an extension is missing", `create extension no_such_extension;`, "0A000", "no_such_extension"},
		{"a view needs one of two tables", `create table second_madeup (); drop table second_madeup, customer_madeup;`, "2BP01", "desired object"},
		{"a name that needs quotes", `create table "Second" (); create view on_second as select * from "Second"; drop table "Second";`, "2BP01", "Second"},
	} {
		t.Run("log/S14 "+c.name, func(t *testing.T) {
			fail(c.body)
			if got := screen(t, address); !strings.Contains(got, "PostgreSQL แจ้งข้อผิดพลาดรหัส "+c.want+" (") || strings.Contains(got, c.hidden) {
				t.Error(got)
			}
		})
	}
	t.Run("log/S14 the database can only be read", func(t *testing.T) {
		readOnly := func(value string) {
			do(`do $$ begin execute format('alter database %I set default_transaction_read_only = ` + value + `', current_database()); end $$`)
		}
		readOnly("on")
		defer readOnly("off")
		if got := screen(t, address); !strings.Contains(got, "in a read-only transaction") {
			t.Error(got)
		}
	})
	t.Run("log/S14 there is no such database", func(t *testing.T) {
		if got := screen(t, addressOf(t, address, "pf_test_never")); !strings.Contains(got, `database "pf_test_never" does not exist`) {
			t.Error(got)
		}
	})
	t.Run("log/S14 no answer from the database", func(t *testing.T) {
		if got := screen(t, "postgres://pharmaflow_owner:not-a-password@127.0.0.1:1/shop"); !strings.Contains(got, "127.0.0.1:1") || !strings.Contains(got, "failed to connect") || strings.Contains(got, "not-a-password") {
			t.Error(got)
		}
	})
	t.Run("log/S14 a setting is missing", func(t *testing.T) {
		if got := screen(t, ""); !strings.Contains(got, "ยังไม่ได้ตั้ง PF_OWNER_DATABASE_URL") {
			t.Error(got)
		}
	})
}

// The first three are what PostgreSQL 19.0 said on a disk of 8 MB, the fourth when pg_wal was full.
// The others are written after its source, because they need a disk that fills up at one exact moment.
func TestFullDisk(t *testing.T) {
	for _, message := range []string{
		`could not extend file "pg_tblspc/16384/PG_19_202610061/5/16385" with FileFallocate(): No space left on device`,
		`could not extend file "pg_tblspc/16384/PG_19_202610061/5/16390": No space left on device`,
		`could not write to file "pg_tblspc/16384/PG_19_202610061/pgsql_tmp/pgsql_tmp90.0": No space left on device`,
		`could not write to file "pg_wal/xlogtemp.90": No space left on device`,
		`could not extend file "base/5/16387.1": wrote only 4096 of 8192 bytes at block 131072`,
		`could not write blocks 7..8 in file "base/5/16387_fsm": No space left on device`,
		`could not create file "base/5/16387": No space left on device`,
	} {
		t.Run("log/S14 "+message, func(t *testing.T) {
			full := &pgconn.PgError{Severity: "ERROR", Code: "53100", Message: message}
			if got := explain(fmt.Errorf("version:1: %w", full)); !strings.Contains(got, message) {
				t.Error(got)
			}
			full.Message = strings.Replace(message, `file "`, `file "/`+customer+"/", 1)
			if got := explain(full); strings.Contains(got, customer) || !strings.Contains(got, "53100") {
				t.Error(got)
			}
		})
	}
}

func TestAlmostAFullDisk(t *testing.T) {
	const form = `could not extend file "base/5/16387": No space left on device`
	for _, message := range []string{
		form + " " + customer, form + "\n" + customer, customer + " " + form,
		`could not extend file "base/5/` + customer + `": No space left on device`,
		`could not extend file "base/5/somchai madeup": No space left on device`,
		`could not extend file "somchai/16387": No space left on device`,
		`could not extend file "base/5/16387" with somchai: No space left on device`,
		`could not extend file "base/5/16387": somchai`,
		`could not read file "base/5/16387": No space left on device`,
		`could not write blocks somchai in file "base/5/16387": No space left on device`,
		`could not extend file "base/5/16387": wrote only 1 of 2 bytes at block 3 somchai`,
		`could not extend file "base/5/16387": wrote only somchai of 2 bytes at block 3`,
		`could not extend file "base/5/16387": wrote only 1 of somchai bytes at block 3`,
		`could not extend file "base/5/16387": wrote only 1 of 2 bytes at block somchai`,
		`could not extend file "somchai/16387": wrote only 1 of 2 bytes at block 3`,
		`could not extend file "base/5/somchai madeup": wrote only 1 of 2 bytes at block 3`,
	} {
		t.Run("log/S22 "+message, func(t *testing.T) {
			got := explain(&pgconn.PgError{Severity: "ERROR", Code: "53100", Message: message})
			if got != "PostgreSQL แจ้งข้อผิดพลาดรหัส 53100 (ไม่แสดงข้อความ เพราะอาจมีข้อมูลในแถว)" {
				t.Error(got)
			}
		})
	}
}

func TestFullSharedMemory(t *testing.T) {
	full := &pgconn.PgError{Severity: "ERROR", Code: "53100", Message: `could not resize shared memory segment "/PostgreSQL.1804289383" to 4194304 bytes: No space left on device`}
	t.Run("log/S20 the screen says that it is not the disk", func(t *testing.T) {
		got := explain(fmt.Errorf("version:1: %w", full))
		if !strings.Contains(got, "หน่วยความจำร่วมของ PostgreSQL เต็ม ไม่ใช่ดิสก์เต็ม (รหัส 53100)") || !strings.Contains(got, "version:1") || strings.Contains(got, "No space left") {
			t.Error(got)
		}
	})
	for name, change := range map[string]func(*pgconn.PgError){
		"raise says it":     func(pg *pgconn.PgError) { pg.Routine = "exec_stmt_raise" },
		"more is behind it": func(pg *pgconn.PgError) { pg.Message += " " + customer },
		"another code":      func(pg *pgconn.PgError) { pg.Code = "58030" },
	} {
		t.Run("log/S20 not when "+name, func(t *testing.T) {
			other := *full
			change(&other)
			if got := explain(&other); strings.Contains(got, "หน่วยความจำ") || strings.Contains(got, customer) || strings.Contains(got, "No space left") {
				t.Error(got)
			}
		})
	}
}

func TestSeveralRefusals(t *testing.T) {
	table := &pgconn.PgError{Severity: "ERROR", Code: "53100", Message: `could not extend file "base/5/16387": No space left on device`}
	value := &pgconn.PgError{Severity: "ERROR", Code: "22P02", Message: "bad value " + customer + "\nand more"}
	t.Run("log/S14 one that may be shown before one that may not", func(t *testing.T) {
		got := explain(errors.Join(table, fmt.Errorf("undo: %w", value)))
		if !strings.Contains(got, table.Message) || !strings.Contains(got, "undo: ") || !strings.Contains(got, "22P02") || strings.Contains(got, customer) {
			t.Error(got)
		}
	})
	t.Run("log/S14 the message is written in another way", func(t *testing.T) {
		got := explain(fmt.Errorf("%s: %w", value.Message, value))
		if !strings.Contains(got, "22P02") || strings.Contains(got, customer) {
			t.Error(got)
		}
	})
}

type writer func([]byte) (int, error)

func (w writer) Write(p []byte) (int, error) { return w(p) }

func TestMigrateThatWorks(t *testing.T) {
	address, _, _ := prepared(t)
	t.Run("log/S14 it says so", func(t *testing.T) {
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		var stdout, stderr bytes.Buffer
		if code := migrates(t, &stdout, &stderr); code != 0 || stderr.Len() > 0 || !strings.Contains(stdout.String(), "ฐานข้อมูลตรงกับโปรแกรมแล้ว") {
			t.Error(code, &stdout, &stderr)
		}
	})
	t.Run("log/S14 nobody can read that it worked", func(t *testing.T) {
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		var stderr bytes.Buffer
		full := writer(func([]byte) (int, error) { return 0, errors.New("no space left on device") })
		if code := migrates(t, full, &stderr); code != 0 || stderr.Len() > 0 {
			t.Error(code, &stderr)
		}
	})
	t.Run("log/S9 a command breaks", func(t *testing.T) {
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		var stderr bytes.Buffer
		breaks := writer(func([]byte) (int, error) { panic(customer) })
		if code := migrates(t, breaks, &stderr); code != 1 || strings.Contains(stderr.String(), customer) || !strings.Contains(stderr.String(), "main_test.go:") {
			t.Error(code, &stderr)
		}
	})
}

// A full disk can be why the database does not answer, so the log says this first.
func TestServeLooksAtTheDisk(t *testing.T) {
	t.Run("OPS-04/S1 the database is not there", func(t *testing.T) {
		_, logged := tried(t, "serve", "postgres://"+who+":"+left+"@127.0.0.1:1/shop")
		scope := strings.Index(logged, "only the disk with the folder of this log is watched for free space. PostgreSQL may keep its data on another disk or another machine, which is not looked at")
		space, refused := strings.Index(logged, `"freeMB":`), strings.Index(logged, "server stopped with an error")
		if scope < 0 || space < scope || refused < space {
			t.Error(logged)
		}
	})
}
