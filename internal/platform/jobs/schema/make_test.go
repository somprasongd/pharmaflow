package schema_test

import (
	"io/fs"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	files "github.com/somprasongd/pharmaflow/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// cmd/pharmaflow has the test with an account that may open only two connections.
func TestMakeTheTables(t *testing.T) {
	t.Run("jobs/S13 after a stop halfway", func(t *testing.T) {
		d := dbtest.Empty(t)
		conf := d.Owner.Config()
		conf.MaxConns = 1 // goose keeps it, and the one of River is apart
		owner, err := pgxpool.NewWithConfig(t.Context(), conf)
		if err != nil {
			t.Fatal(err)
		}
		defer owner.Close()
		all, err := db.Migrate(t.Context(), owner)
		if err != nil {
			t.Fatal(err)
		}
		undoAfter(t, owner, 8) // a run that stopped in version 7 made nothing of a later one
		// River wrote down each version that it finished, and goose wrote down nothing.
		if _, err := owner.Exec(t.Context(), "delete from public.goose_db_version where version_id > 6; delete from platform.river_migration where version = 8"); err != nil {
			t.Fatal(err)
		}
		if old, err := db.Older(t.Context(), d.App); err != nil || !old {
			t.Errorf("it is not older: %v", err)
		}
		if n, err := db.Migrate(t.Context(), owner); err != nil || n != all-6 {
			t.Errorf("%d applied, want %d: %v", n, all-6, err)
		}
		if err := db.Check(t.Context(), d.App); err != nil {
			t.Error(err)
		}
		var versions int
		if err := owner.QueryRow(t.Context(), "select count(*) from platform.river_migration").Scan(&versions); err != nil || versions != 8 {
			t.Errorf("%d versions, want 8: %v", versions, err)
		}
	})
}

// undoAfter takes back every migration after version.
func undoAfter(t *testing.T, owner *pgxpool.Pool, version int64) {
	t.Helper()
	dir, err := fs.Sub(files.Migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	// goose wants to know version 7, which is not a file. It is not taken back here.
	p, err := goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(owner), dir,
		goose.WithTableName("public.goose_db_version"), goose.WithGoMigrations(goose.NewGoMigration(7, nil, nil)))
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if _, err := p.DownTo(t.Context(), version); err != nil {
		t.Fatal(err)
	}
}
