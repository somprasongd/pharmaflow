package audit_test

import (
	"io/fs"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const nobody = "ลูกค้าสมมติ"

// inLog returns what the log of the server holds about err.
func inLog(t *testing.T, err error) string {
	t.Helper()
	if err == nil {
		t.Fatal("it was not refused")
	}
	dir := t.TempDir()
	audit.KnownToLog()
	done := log.Open(dir)
	log.Error(t.Context(), "request failed", log.Err(err))
	done()
	text, failed := fs.ReadFile(os.DirFS(dir), "pharmaflow-000001.log")
	if failed != nil {
		t.Fatal(failed)
	}
	if strings.Contains(string(text), nobody) || strings.Contains(string(text), "stock.") || strings.Contains(string(text), "org.shop") {
		t.Errorf("it holds a value: %s", text)
	}
	return string(text)
}

func TestLogTellsWhy(t *testing.T) {
	d, _ := setup(t)
	const rename = "update stock.box set name = '" + nobody + "' where id = 1"
	event := func(args string) []string { return []string{"select platform.trace_event(" + args + ")"} }
	for _, c := range []struct {
		name, action, reason, want string
		sql                        []string
	}{
		{"the program, for the action", nobody, "", "audit: an action is written in small letters", nil},
		{"the program, for the reason", "box.renamed", " ", "audit: the reason is blank or longer", nil},
		{"nothing was said", "", "", "platform.trace: % on %: say what is done with audit.Do first", []string{rename}},
		{"the row gets another number", "box.moved", "", "platform.trace: a row of % keeps its id and its shop", []string{"update stock.box set id = 99 where id = 1"}},
		{"the action", "", "", "platform.add_entry: an action is written in small letters", event("'" + nobody + "', null, null, null")},
		{"the reason", "", "", "platform.add_entry: the reason is blank or longer", event("'box.seen', ' ', null, null")},
		{"the table", "", "", "platform.trace_event: an event is about a table with its schema", event("'box.seen', null, '" + nobody + "', 1")},
		{"the row", "", "", "platform.add_entry: an entry about a row needs its table", event("'box.seen', null, 'stock.box', 0")},
		{"nobody did it", "", "", "platform.add_entry: an entry needs either a staff member or a system job", append([]string{"select set_config('pf.staff_id', '', true)"}, event("'box.seen', null, null, null")...)},
	} {
		t.Run("log/S18 "+c.name, func(t *testing.T) {
			if text := inLog(t, change(t, d, one, c.action, c.reason, c.sql...)); !strings.Contains(text, c.want) {
				t.Errorf("%s is not in %s", c.want, text)
			}
		})
	}
	for _, c := range []struct {
		err  error
		want string
	}{
		{audit.ErrRow, "audit: an event is about a table and the id of a row"},
		{audit.ErrSaid, "audit: this transaction already said what it does"},
	} {
		t.Run("log/S18 "+c.want, func(t *testing.T) {
			if text := inLog(t, c.err); !strings.Contains(text, c.want) {
				t.Error(text)
			}
		})
	}
	t.Run("log/S18 the same words from somewhere else", func(t *testing.T) {
		for _, pg := range []pgconn.PgError{
			{Where: "PL/pgSQL function stock.trace() line 3 at RAISE", Routine: "exec_stmt_raise"},
			{Where: "SQL statement\nPL/pgSQL function platform.add_entry(platform.audit_log) line 3 at RAISE", Routine: "exec_stmt_raise"},
			{Where: "PL/pgSQL function platform.add_entry(platform.audit_log) line 3 at RAISE"},
		} {
			pg.Code, pg.Message = "P0001", "an entry needs either a staff member or a system job"
			if text := inLog(t, &pg); strings.Contains(text, "platform.") || strings.Contains(text, "an entry needs") {
				t.Error(text)
			}
		}
	})
}

// A migration that adds a raise to a function in the schema platform must add it to audit.KnownToLog. Only
// close_database is left out: migrate calls it, and shows what to do instead.
func TestLogKnowsEveryRaise(t *testing.T) {
	_, pools := setup(t)
	raises := list(t, pools.Owner, `select p.oid::regproc || '|' || replace(m[1], '''''', '''') from pg_proc p, regexp_matches(p.prosrc, 'raise\s+exception\s+''((?:[^'']|'''')*)''', 'gi') m
		where p.pronamespace = 'platform'::regnamespace and p.proname <> 'close_database'`)
	if total := list(t, pools.Owner, `select count(*)::text from pg_proc p, regexp_matches(p.prosrc, '\mraise\M\s+(?!notice|warning|info|log|debug)', 'gi') m
		where p.pronamespace = 'platform'::regnamespace and p.proname <> 'close_database'`); len(total) != 1 || len(raises) < 9 || total[0] != strconv.Itoa(len(raises)) {
		t.Fatalf("log/S18 %d of %v raises can be read", len(raises), total)
	}
	for _, r := range raises {
		function, text, _ := strings.Cut(r, "|")
		t.Run("log/S18 "+r, func(t *testing.T) {
			pg := &pgconn.PgError{Code: "P0001", Routine: "exec_stmt_raise", Message: strings.ReplaceAll(text, "%", nobody), Where: "PL/pgSQL function " + function + "() line 1 at RAISE"}
			if got := inLog(t, pg); !strings.Contains(got, function+": "+text) {
				t.Errorf("the log does not know it: %s", got)
			}
		})
	}
}
