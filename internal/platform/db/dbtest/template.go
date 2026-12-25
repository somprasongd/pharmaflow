package dbtest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	files "github.com/somprasongd/pharmaflow/db"
)

// patience is how long one step of making or removing a database may take, also when another program has its turn.
const patience = 2 * time.Minute

// The migrations run once for all packages and all worktrees that have the same ones, and New copies the result.
const (
	templates = "pf_migrated_" // and the sum of what made it. No other program gives a database this name
	kept      = 4              // of other versions of the code, because work goes to and fro between branches
)

var (
	once   sync.Once
	ready  string
	holder *pgx.Conn // open until this program ends, however it ends: its lock says that ready is in use
)

// migrated returns the name of the database that New copies, and makes it when it is not there.
func migrated(t testing.TB) string {
	t.Helper()
	once.Do(func() {
		root, err := os.Getwd() // of a test, the folder of its package
		for err == nil && !exists(filepath.Join(root, "go.mod")) {
			if up := filepath.Dir(root); up != root {
				root = up
			} else {
				err = fs.ErrNotExist
			}
		}
		if err != nil {
			t.Fatalf("go.mod is not above the folder of this test: %v", err)
		}
		sum, err := source(os.DirFS(root))
		if err != nil {
			t.Fatal(err)
		}
		conn, err := hold(t, templates+sum)
		if err != nil {
			t.Fatalf("no database with the current structure to copy: %v", err)
		}
		ready, holder = templates+sum, conn
	})
	if holder == nil {
		t.Fatal("no database with the current structure to copy: see the first test of this package that failed")
	}
	return ready
}

func exists(file string) bool { _, err := os.Stat(file); return err == nil }

// made is everything of ours that decides what a migrated database holds. A test asks Go whether it is complete. The
// versions of goose and River are in go.mod, and their sums in go.sum.
var made = []string{"db", "internal/platform/db", "internal/platform/jobs/schema", "go.mod", "go.sum"}

// source is the sum of those files. A template is never changed: other files make another one.
func source(repo fs.FS) (string, error) {
	sum := sha256.New()
	for _, one := range made {
		if err := fs.WalkDir(repo, one, func(name string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || strings.HasSuffix(name, "_test.go") {
				return err
			}
			text, err := fs.ReadFile(repo, name)
			if err != nil {
				return err
			}
			_, _ = fmt.Fprintf(sum, "%q %d\n%s\n", name, len(text), text) // a hash takes everything
			return nil
		}); err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(sum.Sum(nil))[:32], nil
}

// hold makes the template when it is missing, and returns a connection that keeps it from being removed.
func hold(t testing.TB, name string) (*pgx.Conn, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	conn, err := pgx.Connect(ctx, address(t))
	if err != nil {
		return nil, err
	}
	if err := prepare(ctx, t, conn, name); err != nil {
		_ = conn.Close(ctx)
		return nil, err
	}
	return conn, nil
}

func prepare(ctx context.Context, t testing.TB, conn *pgx.Conn, name string) error {
	t.Helper()
	// One program at a time makes and removes templates. PostgreSQL ends the lock with the connection. It counts for those
	// that connect to the same database as this one, which the address of the tests names.
	if err := run(ctx, conn, "select pg_advisory_lock(7402118)::text"); err != nil {
		return fmt.Errorf("another program makes one and does not end: %w", err)
	}
	if err := run(ctx, conn, "select pg_advisory_lock_shared(7402118, hashtext('"+name+"'))::text"); err != nil {
		return err
	}
	prefix := name[:len(name)-32] // the names of a test are apart from those in use
	// Whoever began one of these had the lock that we have now, and is gone.
	half, err := ask(ctx, conn, "select datname::text from pg_database where datname ~ '^"+prefix+"[0-9a-f]{32}_new$'")
	if err != nil {
		return err
	}
	for _, one := range half {
		if err := run(ctx, conn, "drop database "+one+" with (force)"); err != nil {
			return err
		}
	}
	there, err := ask(ctx, conn, "select datname::text from pg_database where datname = '"+name+"'")
	if err != nil {
		return err
	}
	if len(there) == 0 {
		if err := Create(ctx, address(t), name+"_new"); err != nil {
			return err
		}
		owner := As(t, name+"_new", "pharmaflow_owner")
		migrate(t, owner)
		// A test of platform/db can put up migrations of its own, and those are not what the name says.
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
		// It has the name only when it is complete, and nobody can change it any more.
		if err := run(ctx, conn, "alter database "+name+"_new with allow_connections false"); err != nil {
			return err
		}
		if err := run(ctx, conn, "alter database "+name+"_new rename to "+name); err != nil {
			return err
		}
		if err := removeOld(ctx, conn, name); err != nil {
			return err
		}
	}
	return run(ctx, conn, "select pg_advisory_unlock(7402118)::text")
}

// removeOld drops the templates before the newest ones, except those that a running test holds.
func removeOld(ctx context.Context, conn *pgx.Conn, name string) error {
	prefix := name[:len(name)-32]
	old, err := ask(ctx, conn, "select datname::text from pg_database where datname ~ '^"+prefix+"[0-9a-f]{32}$' and datname <> '"+name+"' order by oid desc offset "+fmt.Sprint(kept))
	if err != nil {
		return err
	}
	for _, one := range old {
		free, err := ask(ctx, conn, "select pg_try_advisory_xact_lock(7402118, hashtext('"+one+"'))::text")
		if err != nil {
			return err
		}
		if free[0] == "true" { // nobody can begin to use it now either: that needs the lock of prepare
			if err := run(ctx, conn, "drop database "+one); err != nil {
				return err
			}
		}
	}
	return nil
}
