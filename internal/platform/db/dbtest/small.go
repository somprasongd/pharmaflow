package dbtest

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	files "github.com/somprasongd/pharmaflow/db"
	"github.com/somprasongd/pharmaflow/internal/platform/jobs/schema"
)

// Each file here stands in for the migration of the same name, which may hold nothing but central data (gate/S51).
// Every other migration runs as it is, so a new one with much data only makes the tests slower until it gets a file here.
//
//go:embed small/*.sql
var smallFiles embed.FS

// withSmallData returns the migrations with the files of dbtest/small in place of theirs.
func withSmallData() (fs.FS, error) {
	all, err := fs.Glob(files.Migrations, "migrations/*.sql")
	if err != nil {
		return nil, err
	}
	mixed := fstest.MapFS{}
	for _, name := range all {
		text, err := files.Migrations.ReadFile(name)
		if err != nil {
			return nil, err
		}
		mixed[path.Base(name)] = &fstest.MapFile{Data: text}
	}
	replaced, err := fs.ReadDir(smallFiles, "small")
	if err != nil {
		return nil, err
	}
	for _, one := range replaced {
		if mixed[one.Name()] == nil {
			return nil, fmt.Errorf("small/%s stands in for no migration", one.Name())
		}
		text, err := smallFiles.ReadFile("small/" + one.Name())
		if err != nil {
			return nil, err
		}
		mixed[one.Name()] = &fstest.MapFile{Data: text}
	}
	return mixed, nil
}

// migrateSmall does it here and not in platform/db, so that the program of a shop has no way to other migrations.
func migrateSmall(ctx context.Context, owner *pgxpool.Pool) error {
	all, err := withSmallData()
	if err != nil {
		return err
	}
	queue := func(ctx context.Context, _ *sql.Tx) error { return schema.First(ctx, owner) } // as in platform/db
	p, err := goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(owner), all, goose.WithTableName("public.goose_db_version"),
		goose.WithGoMigrations(goose.NewGoMigration(7, &goose.GoFunc{RunTx: queue}, nil)))
	if err != nil {
		return err
	}
	_, err = p.Up(ctx)
	return errors.Join(err, p.Close())
}
