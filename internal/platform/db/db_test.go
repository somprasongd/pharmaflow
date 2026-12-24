package db_test

import (
	"errors"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestMigrateFromEmpty(t *testing.T) {
	ctx, pool := t.Context(), dbtest.Empty(t)
	if err := db.Check(ctx, pool); !errors.Is(err, db.ErrBehind) {
		t.Fatalf("empty database: got %v, want ErrBehind", err)
	}
	if n, err := db.Migrate(ctx, pool); err != nil || n == 0 {
		t.Fatalf("first run: %d applied, %v", n, err)
	}
	if err := db.Check(ctx, pool); err != nil {
		t.Fatalf("after migrate: %v", err)
	}
	if n, err := db.Migrate(ctx, pool); err != nil || n != 0 {
		t.Fatalf("second run: %d applied, %v", n, err)
	}
}

func TestRefuseNewerDatabase(t *testing.T) {
	ctx, pool := t.Context(), dbtest.New(t)
	if _, err := pool.Exec(ctx, "insert into goose_db_version (version_id, is_applied) values (99999, true)"); err != nil {
		t.Fatal(err)
	}
	if err := db.Check(ctx, pool); !errors.Is(err, db.ErrAhead) {
		t.Fatalf("Check: got %v, want ErrAhead", err)
	}
	if _, err := db.Migrate(ctx, pool); !errors.Is(err, db.ErrAhead) {
		t.Fatalf("Migrate: got %v, want ErrAhead", err)
	}
}
