package schema_test

import (
	"io/fs"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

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
		if _, err := db.Migrate(t.Context(), owner); err != nil {
			t.Fatal(err)
		}
		// Nothing after the queue has run yet, so take it away again, the last one first.
		names, err := fs.Glob(files.Migrations, "migrations/*.sql")
		if err != nil {
			t.Fatal(err)
		}
		want := 1 // the queue itself, which is not a file
		for _, name := range slices.Backward(names) {
			if name < "migrations/00008" {
				break
			}
			want++
			text, err := files.Migrations.ReadFile(name)
			if err != nil {
				t.Fatal(err)
			}
			_, down, _ := strings.Cut(string(text), "-- +goose Down")
			if _, err := owner.Exec(t.Context(), "--"+down); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
		}
		// River wrote down each version that it finished, and goose wrote down nothing.
		if _, err := owner.Exec(t.Context(), "delete from public.goose_db_version where version_id > 6; delete from platform.river_migration where version = 8"); err != nil {
			t.Fatal(err)
		}
		if old, err := db.Older(t.Context(), d.App); err != nil || !old {
			t.Errorf("it is not older: %v", err)
		}
		if n, err := db.Migrate(t.Context(), owner); err != nil || n != want {
			t.Errorf("%d applied, want %d: %v", n, want, err)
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
