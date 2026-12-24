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

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// served runs the program and returns what is in its log.
func served(t *testing.T, address string) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "logs")
	t.Setenv("PF_LOG_DIR", dir)
	t.Setenv("PF_DATABASE_URL", address)
	if code := run(t.Context(), []string{"serve"}, io.Discard, io.Discard); code != 1 {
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
	address, _ := prepared(t)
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

// prepared is an empty database in which every new schema fails with the body, which is PL/pgSQL. So the
// first migration fails, and by the way that a real one would.
func prepared(t *testing.T) (address string, fail func(body string)) {
	t.Helper()
	at, err := url.Parse(os.Getenv("PF_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	at.Path = "/" + dbtest.Empty(t).Owner.Config().ConnConfig.Database
	conn, err := pgx.Connect(t.Context(), at.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	do := func(sql string) {
		t.Helper()
		if _, err := conn.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	do(`create table customer_madeup (name text constraint customer_name_once unique)`)
	do(`insert into customer_madeup values ('` + customer + `')`)
	do(`create view customer_view as select name from customer_madeup`)
	first := true
	return at.String(), func(body string) {
		t.Helper()
		do(`create or replace function broken() returns event_trigger language plpgsql as $body$ begin ` + body + ` end $body$`)
		if first {
			do(`create event trigger broken on ddl_command_end when tag in ('CREATE SCHEMA') execute function broken()`)
			first = false
		}
	}
}

const customer = "ลูกค้าสมมติ"

func TestMigrateThatFails(t *testing.T) {
	address, fail := prepared(t)
	screen := func(t *testing.T, address string) string {
		t.Helper()
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		var stdout, stderr bytes.Buffer
		if code := run(t.Context(), []string{"migrate"}, &stdout, &stderr); code != 1 || stdout.Len() > 0 {
			t.Errorf("exit code %d, stdout %s", code, &stdout)
		}
		return stderr.String()
	}
	for _, c := range []struct {
		name, body string
		want       []string
	}{
		{"a value does not fit", `perform name::bigint from customer_madeup;`, []string{"22P02"}},
		{"a value is there twice", `insert into customer_madeup select name from customer_madeup;`, []string{"23505", "customer_name_once"}},
		{"a check of our own", `raise exception '%', (select name from customer_madeup);`, []string{"P0001"}},
	} {
		t.Run("log/S14 "+c.name, func(t *testing.T) {
			fail(c.body)
			got := screen(t, address)
			for _, want := range append(c.want, "version:1", "ผิดพลาด:") {
				if !strings.Contains(got, want) {
					t.Errorf("%s is not in %s", want, got)
				}
			}
			if strings.Contains(got, customer) {
				t.Error(got)
			}
		})
	}
	for _, c := range []struct{ name, body, want string }{
		{"a mistake in the SQL", `perform * from no_such_table;`, `relation "no_such_table" does not exist`},
		{"a view needs the table", `drop table customer_madeup;`, "because other objects depend on it"},
		{"a view needs the column", `alter table customer_madeup alter name type varchar(10);`, "cannot alter type of a column used by a view"},
	} {
		t.Run("log/S14 "+c.name, func(t *testing.T) {
			fail(c.body)
			if got := screen(t, address); !strings.Contains(got, c.want) {
				t.Error(got)
			}
		})
	}
	// The other classes, which are hard to bring about, with a text of our own.
	for class, shown := range map[string]bool{
		"08": true, "0A": true, "0L": true, "0P": true, "25": true, "28": true, "2B": true, "3D": true, "3F": true, "40": true,
		"42": true, "53": true, "54": true, "55": true, "57": true, "58": true, "XX": true,
		"01": false, "02": false, "21": false, "22": false, "23": false, "27": false, "38": false, "39": false, "44": false, "HV": false, "P0": false, "ZZ": false,
	} {
		t.Run("log/S14 class "+class, func(t *testing.T) {
			fail(`raise exception 'the words of the server' using errcode = '` + class + `999';`)
			if got := screen(t, address); strings.Contains(got, "the words of the server") != shown || !strings.Contains(got, class+"999") {
				t.Error(got)
			}
		})
	}
	t.Run("log/S14 the database can only be read", func(t *testing.T) {
		if got := screen(t, address+"&default_transaction_read_only=on"); !strings.Contains(got, "in a read-only transaction") {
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

func TestSeveralRefusals(t *testing.T) {
	table := &pgconn.PgError{Severity: "ERROR", Code: "42P01", Message: `relation "shop" does not exist`}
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

func TestCommands(t *testing.T) {
	t.Run("log/S14 a migration that works says so", func(t *testing.T) {
		address, _ := prepared(t)
		t.Setenv("PF_OWNER_DATABASE_URL", address)
		var stdout, stderr bytes.Buffer
		if code := run(t.Context(), []string{"migrate"}, &stdout, &stderr); code != 0 || stderr.Len() > 0 || !strings.Contains(stdout.String(), "ฐานข้อมูลตรงกับโปรแกรมแล้ว") {
			t.Error(code, &stdout, &stderr)
		}
	})
}
