package schema_test

import (
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestMakeTheTables(t *testing.T) {
	for name, before := range map[string]string{
		"with one connection": "",
		// River wrote down each version that it finished, and goose wrote down nothing.
		"after a stop halfway": "delete from public.goose_db_version where version_id > 6; delete from platform.river_migration where version = 8",
	} {
		t.Run("jobs/S13 "+name, func(t *testing.T) {
			d := dbtest.Empty(t)
			conf := d.Owner.Config()
			conf.MaxConns = 1
			owner, err := pgxpool.NewWithConfig(t.Context(), conf)
			if err != nil {
				t.Fatal(err)
			}
			defer owner.Close()
			if _, err := db.Migrate(t.Context(), owner); err != nil {
				t.Fatal(err)
			}
			if before != "" {
				if _, err := owner.Exec(t.Context(), before); err != nil {
					t.Fatal(err)
				}
				if old, err := db.Older(t.Context(), d.App); err != nil || !old {
					t.Errorf("it is not older: %v", err)
				}
				if n, err := db.Migrate(t.Context(), owner); err != nil || n != 2 {
					t.Errorf("%d applied, want 2: %v", n, err)
				}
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
}
