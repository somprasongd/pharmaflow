// Package dbtest gives each test its own PostgreSQL database, with the same two accounts as a shop.
package dbtest

import (
	"context"
	"crypto/rand"
	"errors"
	"net"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// The owner of the tables and the account of the server. One that exists stays as it is. The password
// is for development only.
const accounts = `do $$ begin
	perform pg_advisory_xact_lock(7402117); -- packages are tested at the same time
	if to_regrole('pharmaflow_owner') is null then create role pharmaflow_owner login password 'dev'; end if;
	if to_regrole('pharmaflow_app') is null then create role pharmaflow_app login password 'dev'; end if;
end $$`

// ErrElsewhere keeps the known password away from a database that others can reach.
var ErrElsewhere = errors.New("ฐานข้อมูลสำหรับพัฒนาและทดสอบต้องอยู่บนเครื่องนี้ (localhost) เพราะสร้างบัญชีที่ใช้รหัสซึ่งรู้กันทั่วไป")

func here(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || strings.HasPrefix(host, "/") || ip != nil && ip.IsLoopback()
}

// Create makes the two accounts if they are missing, and an empty database, or a copy of one when the name ends in
// " template " and that one. For development only.
func Create(ctx context.Context, url, name string) error {
	conf, err := pgx.ParseConfig(url)
	if err != nil {
		return err
	}
	if !here(conf.Host) || slices.ContainsFunc(conf.Fallbacks, func(f *pgconn.FallbackConfig) bool { return !here(f.Host) }) {
		return ErrElsewhere
	}
	conn, err := pgx.ConnectConfig(ctx, conf)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	if err := run(ctx, conn, accounts); err != nil {
		return err
	}
	return run(ctx, conn, "create database "+name+" owner pharmaflow_owner")
}

// DB is one database seen by both accounts. Tests use App, and Owner only to prepare and to look.
type DB struct{ App, Owner *pgxpool.Pool }

// Empty returns a new database without any structure. It is dropped after the test.
func Empty(t testing.TB) DB {
	t.Helper()
	return create(t, "template1")
}

func create(t testing.TB, from string) DB {
	t.Helper()
	together(t)
	url, name := address(t), "pf_test_"+strings.ToLower(rand.Text())
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	if err := Create(ctx, url, name+" template "+from); err != nil {
		t.Fatalf("no database for this test: %v", err)
	}
	t.Cleanup(func() { drop(t, url, name) })
	return DB{App: As(t, name, "pharmaflow_app"), Owner: As(t, name, "pharmaflow_owner")}
}

// For each drop PostgreSQL writes everything to the disk, which took more time than the tests. Those that wait at the
// same moment share that, so a test goes on while it happens. PostgreSQL also ends what it began when this program is
// gone. The number is small because each has a connection, and all packages share those of the server (together.go).
var (
	drops   = make(chan struct{}, 4)
	notGone = make(chan error, 1) // the next test tells it
)

func drop(t testing.TB, url, name string) {
	t.Helper()
	select {
	case err := <-notGone:
		t.Errorf("the database of an earlier test is not dropped: %v", err)
	default:
	}
	drops <- struct{}{}                                                // has an end, as each drop has
	ctx, cancel := context.WithTimeout(context.Background(), patience) // cleanup runs after the test's own context has ended
	done := func() { cancel(); <-drops }
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		done()
		t.Fatal(err)
	}
	result := send(ctx, conn, "drop database if exists "+name+" with (force)")
	go func() {
		defer done()
		if err := errors.Join(result.Close(), conn.Close(ctx)); err != nil {
			select {
			case notGone <- err:
			default:
			}
		}
	}()
}

func address(t testing.TB) string {
	t.Helper()
	url := os.Getenv("PF_TEST_DATABASE_URL")
	if url == "" {
		t.Fatal("PF_TEST_DATABASE_URL is not set: run make test")
	}
	return url
}

// Copy returns a new database with everything that is in d, whose connections it closes. Only what belongs to the
// database itself is not copied, such as who may create temporary things in it.
func Copy(t testing.TB, d DB) DB {
	t.Helper()
	d.App.Reset() // PostgreSQL waits 5 seconds until nobody is connected to it
	d.Owner.Reset()
	return create(t, d.Owner.Config().ConnConfig.Database)
}

// As connects to a database of this package as the given account. It needs no password.
func As(t testing.TB, name, account string) *pgxpool.Pool {
	t.Helper()
	conf, err := pgxpool.ParseConfig(os.Getenv("PF_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	conf.ConnConfig.Database = name
	conf.ConnConfig.RuntimeParams["lock_timeout"] = "60000" // two connections of a test that wait for each other
	// A test that makes many databases, one after the other, does not keep the connections to all.
	conf.MaxConnIdleTime, conf.HealthCheckPeriod = 2*time.Second, time.Second
	conf.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		return run(ctx, conn, "set session authorization "+pgx.Identifier{account}.Sanitize())
	}
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { soon.Ended(t, "all use of the database by "+account, pool.Close) })
	return pool
}

// Account creates one more account with the given rights. It is dropped after the test.
func Account(t testing.TB, name, rights string) {
	t.Helper()
	url, account := os.Getenv("PF_TEST_DATABASE_URL"), pgx.Identifier{name}.Sanitize()
	admin(t, url, "create role "+account+" "+rights)
	t.Cleanup(func() { admin(t, url, "drop role "+account) })
}

// New returns a new database with the current structure and a few made-up rows of central data.
func New(t testing.TB) DB {
	t.Helper()
	return copyOf(t, &withSmall)
}

// NewWithCentralData returns what a shop gets: all the real central data. It takes longer, so it is for tests of that
// data, and for those where the amount matters, such as a search.
func NewWithCentralData(t testing.TB) DB {
	t.Helper()
	return copyOf(t, &withCentral)
}

func copyOf(t testing.TB, m *template) DB {
	t.Helper()
	together(t) // before the template, for which the others would wait
	d := create(t, m.migrated(t))
	migrate(t, d.Owner) // nothing is missing, but who may create temporary things in the database is not copied
	return d
}

func migrate(t testing.TB, owner *pgxpool.Pool) {
	t.Helper()
	if _, err := db.Migrate(t.Context(), owner); errors.Is(err, db.ErrNoRowSecurity) || errors.Is(err, db.ErrNoRights) {
		t.Fatalf("db/S11 nothing was restored here: a migration left a table without row security, or a function that anyone may call (docs/design/12-api-design.md section 9): %v", err)
	} else if err != nil {
		t.Fatal(err)
	}
}

func admin(t testing.TB, url, sql string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), patience) // cleanup runs after the test's own context has ended
	defer cancel()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if err := run(ctx, conn, sql); err != nil {
		t.Fatal(err)
	}
}

func run(ctx context.Context, conn *pgx.Conn, sql string) error {
	_, err := ask(ctx, conn, sql)
	return err
}

func ask(ctx context.Context, conn *pgx.Conn, sql string) (first []string, err error) {
	results, err := send(ctx, conn, sql).ReadAll()
	for _, result := range results {
		for _, row := range result.Rows {
			first = append(first, string(row[0]))
		}
	}
	return first, err
}

// send returns when PostgreSQL has the statement, and does not wait for the end of it, as Query of pgx does.
func send(ctx context.Context, conn *pgx.Conn, sql string) *pgconn.MultiResultReader {
	return conn.PgConn().Exec(ctx, sql) //nolint:forbidigo // creates accounts and databases for tests and make dev, which sqlc cannot do
}
