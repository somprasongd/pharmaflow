package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestServeThatCannotStart(t *testing.T) {
	for _, c := range []struct{ name, url, want string }{
		{"log/S13 no database", "postgres://pharmaflow_app:not-a-password@127.0.0.1:1/shop", "*pgconn.ConnectError"},
		{"log/S13 a setting is missing", "", "main.missing"},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "logs")
			t.Setenv("PF_LOG_DIR", dir)
			t.Setenv("PF_DATABASE_URL", c.url)
			if err := serve(t.Context()); err == nil {
				t.Fatal("it started")
			}
			names, _ := fs.Glob(os.DirFS(dir), "*.log")
			if len(names) != 1 {
				t.Fatalf("log files: %v", names)
			}
			text, err := fs.ReadFile(os.DirFS(dir), names[0])
			if err != nil || !strings.Contains(string(text), c.want) || strings.Contains(string(text), "not-a-password") {
				t.Errorf("%s is not in %s %v", c.want, text, err)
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

func TestExplain(t *testing.T) {
	owner := dbtest.Empty(t).Owner
	run := func(sql string) error {
		_, err := owner.Exec(t.Context(), sql)
		if err == nil {
			t.Fatal("it worked")
		}
		return errors.Join(errors.New("migration 00042"), err)
	}
	for _, c := range []struct {
		name, sql, want, never string
	}{
		{"log/S14 a value does not fit", `select 'ลูกค้าสมมติ'::bigint`, "22P02", "ลูกค้าสมมติ"},
		{"log/S14 a check of our own", `do $$ begin raise exception 'ลูกค้าสมมติ'; end $$`, "P0001", "ลูกค้าสมมติ"},
		{"log/S14 a mistake in the SQL", `select * from no_such_table`, `relation "no_such_table" does not exist`, "\x00"},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := explain(run(c.sql))
			if !strings.Contains(got, c.want) || !strings.Contains(got, "migration 00042") || strings.Contains(got, c.never) {
				t.Error(got)
			}
		})
	}
	t.Run("log/S14 the constraint is named", func(t *testing.T) {
		got := explain(&pgconn.PgError{Severity: "ERROR", Code: "23514", Message: "ลูกค้าสมมติ", ConstraintName: "sale_total_check"})
		if !strings.Contains(got, "sale_total_check") || strings.Contains(got, "ลูกค้าสมมติ") {
			t.Error(got)
		}
	})
}
