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
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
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

// Create makes the two accounts if they are missing, and an empty database. For development only.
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
	name := "pf_test_" + strings.ToLower(rand.Text())
	if err := Create(context.Background(), address(t), name+" template "+from); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin(t, address(t), "drop database "+name+" with (force)") })
	return DB{App: As(t, name, "pharmaflow_app"), Owner: As(t, name, "pharmaflow_owner")}
}

func address(t testing.TB) string {
	t.Helper()
	url := os.Getenv("PF_TEST_DATABASE_URL")
	if url == "" {
		t.Fatal("PF_TEST_DATABASE_URL is not set: run make test")
	}
	return url
}

// As connects to a database of this package as the given account. It needs no password.
func As(t testing.TB, name, account string) *pgxpool.Pool {
	t.Helper()
	conf, err := pgxpool.ParseConfig(os.Getenv("PF_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	conf.ConnConfig.Database = name
	conf.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		return run(ctx, conn, "set session authorization "+pgx.Identifier{account}.Sanitize())
	}
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// Account creates one more account with the given rights. It is dropped after the test.
func Account(t testing.TB, name, rights string) {
	t.Helper()
	url, account := os.Getenv("PF_TEST_DATABASE_URL"), pgx.Identifier{name}.Sanitize()
	admin(t, url, "create role "+account+" "+rights)
	t.Cleanup(func() { admin(t, url, "drop role "+account) })
}

// The migrations hold all the central data, so a package runs them once, and New copies the result.
var (
	once     sync.Once
	template string
	holder   *pgx.Conn // stays open: its lock says that this package still copies the template
)

// New returns a new database with the current structure.
func New(t testing.TB) DB {
	t.Helper()
	once.Do(func() { template = migrated(t) })
	if holder == nil {
		t.Fatal("the migrations failed in the first test of this package")
	}
	d := create(t, template)
	migrate(t, d.Owner) // nothing is left to apply, but who may connect is not copied with a database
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

// migrated makes the database that New copies. No test runs after the last one, so it stays, and the next run drops it.
func migrated(t testing.TB) string {
	t.Helper()
	ctx, name := context.Background(), "pf_template_"+strings.ToLower(rand.Text())
	conn, err := pgx.Connect(ctx, address(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := run(ctx, conn, "do $$ begin perform pg_advisory_lock(hashtext('"+name+"')); end $$"); err != nil {
		t.Fatal(err)
	}
	if err := Create(ctx, address(t), name); err != nil { // after the lock, so another package never sees it without one
		t.Fatal(err)
	}
	owner := As(t, name, "pharmaflow_owner")
	migrate(t, owner)
	// A database that somebody is connected to cannot be copied.
	owner.Close()
	// Databases of earlier test runs, which nobody holds any more.
	left, err := query(ctx, conn, "select datname::text from pg_database where datname like 'pf\\_template\\_%' and datname <> '"+name+"' and pg_try_advisory_lock(hashtext(datname))")
	if err != nil {
		t.Fatal(err)
	}
	for _, old := range left {
		if err := run(ctx, conn, "drop database if exists "+old); err != nil {
			t.Fatal(err)
		}
	}
	holder = conn
	return name
}

func admin(t testing.TB, url, sql string) {
	t.Helper()
	ctx := context.Background() // cleanup runs after the test's own context has ended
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
	_, err := query(ctx, conn, sql)
	return err
}

func query(ctx context.Context, conn *pgx.Conn, sql string) ([]string, error) {
	rows, err := conn.Query(ctx, sql) //nolint:forbidigo // creates accounts and databases for tests and make dev, which sqlc cannot do
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}
