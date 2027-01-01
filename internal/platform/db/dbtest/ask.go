package dbtest

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// answersWithin is how long one question to the database may take before the test fails: none takes a second.
var answersWithin = time.Minute

// Within runs ask with a context that has an end, and returns its error. When the time is over the test fails and says
// what it asked, so a test that expects an error does not take that for it.
func Within(t testing.TB, what string, ask func(context.Context) error) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), answersWithin)
	defer cancel()
	err := ask(ctx)
	if err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		t.Fatalf("no answer within %s: %s: %v", answersWithin, what, err)
	}
	return err
}

// Exec runs one statement and returns what PostgreSQL has against it.
func Exec(t testing.TB, pool *pgxpool.Pool, sql string, args ...any) error {
	t.Helper()
	return Within(t, sql, func(ctx context.Context) error {
		_, err := pool.Exec(ctx, sql, args...) //nolint:forbidigo // tests prepare their data with SQL of their own
		return err
	})
}

// Rows returns the only column of every row, a line for each.
func Rows(t testing.TB, pool *pgxpool.Pool, sql string, args ...any) string {
	t.Helper()
	var all []string
	if err := Within(t, sql, func(ctx context.Context) error {
		found, err := pool.Query(ctx, sql, args...) //nolint:forbidigo // tests look at the data with SQL of their own
		if err != nil {
			return err
		}
		all, err = pgx.CollectRows(found, pgx.RowTo[string])
		return err
	}); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	return strings.Join(all, "\n")
}

// Content returns a line for every table, with how many rows it has and what is in them, or only how many for those of
// these schemas. A test that makes its database as it was, and not a new one, sees in it whether something was left.
func Content(t testing.TB, owner *pgxpool.Pool, onlyCounted ...string) string {
	t.Helper()
	return Rows(t, owner, `with one as materialized (select format('%I.%I', schemaname, tablename) as name, schemaname = any ($1) as is_counted from pg_tables where schemaname not in ('pg_catalog', 'information_schema'))
		select name || ' ' || (xpath('/row/has/text()', query_to_xml('select count(*) || '' ''' || case when is_counted then '' else ' || coalesce(md5(string_agg(t::text, '','' order by t::text)), '''')' end || ' as has from ' || name || ' t', false, true, '')))[1] from one order by name`, onlyCounted)
}

// Write is Write of d with an end.
func Write(t testing.TB, d *db.DB, who db.Actor, do func(context.Context, *db.Tx) error) error {
	t.Helper()
	return Within(t, "what the test writes", func(ctx context.Context) error { return d.Write(ctx, who, do) })
}

// Read is Read of d with an end.
func Read(t testing.TB, d *db.DB, who db.Actor, do func(context.Context, db.Reader) error) error {
	t.Helper()
	return Within(t, "what the test reads", func(ctx context.Context) error { return d.Read(ctx, who, do) })
}

// Unscoped is Unscoped of d with an end.
func Unscoped(t testing.TB, d *db.DB, do func(context.Context, *db.Tx) error) error {
	t.Helper()
	return Within(t, "what the test asks outside a shop", func(ctx context.Context) error { return d.Unscoped(ctx, "test", do) })
}

// Meanwhile runs do while another connection holds sql open, waits until PostgreSQL makes it wait, and then saves sql.
func Meanwhile(t testing.TB, owner *pgxpool.Pool, sql string, do func() error) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), answersWithin)
	defer cancel()
	tx, err := owner.Begin(ctx)
	if err != nil {
		t.Fatalf("a connection for %s: %v", sql, err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, sql); err != nil { //nolint:forbidigo // the other connection of a test has SQL of its own
		t.Fatalf("%s: %v", sql, err)
	}
	ended := make(chan error, 1)
	go func() { ended <- do() }()
	for end := time.Now().Add(20 * time.Second); Rows(t, owner, "select count(*)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == "0"; time.Sleep(10 * time.Millisecond) {
		if len(ended) > 0 || time.Now().After(end) {
			break // it did not wait, and what it answers says whether that is wrong
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("saving %s: %v", sql, err)
	}
	return soon.From(t, "the end of what waited for the other connection", ended)
}
