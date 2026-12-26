package dbtest

import (
	"context"
	"crypto/rand"
	"fmt"
	"io/fs"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	files "github.com/somprasongd/pharmaflow/db"
)

// patience is how long one step of making or removing a database may take.
const patience = 2 * time.Minute

// The migrations take long, so a package runs them once for each kind of data that it uses, and New copies the result. Nobody uses the
// template of another program or of an earlier run: what is in it comes from the code that was compiled, and nothing
// can tell for certain whether two programs were compiled from the same files.
type template struct {
	small  bool
	once   sync.Once
	ready  string
	holder *pgx.Conn // open until this program ends, however it ends: its lock says that ready is in use
}

var withSmall, withCentral = template{small: true}, template{}

// migrated returns the name of the database that New copies.
func (m *template) migrated(t testing.TB) string {
	t.Helper()
	m.once.Do(func() {
		name := "pf_template_" + strings.ToLower(rand.Text())
		conn, err := hold(t, name)
		if err != nil {
			t.Fatal(err)
		}
		removeLeft(t, conn)
		if err := fill(t, conn, name, m.small); err != nil {
			t.Fatalf("no database with the current structure to copy: %v", err)
		}
		m.ready, m.holder = name, conn
	})
	if m.holder == nil {
		t.Fatal("no database with the current structure to copy: see the first test of this package that failed")
	}
	return m.ready
}

// hold returns a connection that keeps the template from being removed. It comes before the template, so another
// program never sees one that nobody holds.
func hold(t testing.TB, name string) (*pgx.Conn, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	conn, err := pgx.Connect(ctx, address(t))
	if err != nil {
		return nil, err
	}
	return conn, run(ctx, conn, "select pg_advisory_lock(hashtext('"+name+"'))")
}

func fill(t testing.TB, conn *pgx.Conn, name string, small bool) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	if err := Create(ctx, address(t), name); err != nil {
		return err
	}
	owner := As(t, name, "pharmaflow_owner")
	if small {
		if err := migrateSmall(ctx, owner); err != nil {
			return fmt.Errorf("with the made-up data of dbtest/small: %w", err)
		}
	}
	migrate(t, owner)
	// A test of platform/db can put up migrations of its own, and the tests after it do not want those.
	all, err := fs.Glob(files.Migrations, "migrations/*.sql")
	if err != nil {
		return err
	}
	var newest string
	if err := owner.AcquireFunc(ctx, func(c *pgxpool.Conn) error {
		versions, err := ask(ctx, c.Conn(), "select to_char(max(version_id), 'FM00000') from public.goose_db_version")
		newest = strings.Join(versions, "")
		return err
	}); err != nil {
		return err
	}
	if !strings.HasPrefix(all[len(all)-1], "migrations/"+newest+"_") {
		return fmt.Errorf("the structure ends at version %s and not at that of %s", newest, all[len(all)-1])
	}
	owner.Close()
	// No test can change it, and a database that somebody is connected to cannot be copied.
	return run(ctx, conn, "alter database "+name+" with allow_connections false")
}

// removeLeft drops the templates of programs that have ended: no test runs after the last one of a package to do it.
func removeLeft(t testing.TB, conn *pgx.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	all, err := ask(ctx, conn, "select datname from pg_database where datname ~ '^pf_template_[a-z2-7]{26}$'")
	if err != nil {
		t.Fatal(err)
	}
	for _, one := range all {
		free, err := ask(ctx, conn, "select pg_try_advisory_lock(hashtext('"+one+"'))")
		if err != nil {
			t.Fatal(err)
		}
		if free[0] == "t" {
			drop(t, address(t), one)
		}
	}
}
