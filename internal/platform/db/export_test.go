package db

import (
	"context"
	"fmt"
	"io/fs"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgxpool"

	files "github.com/somprasongd/pharmaflow/db"
)

// SetApp changes the name of the server's account until the returned function is called.
func SetApp(name string) func() {
	old := app
	app = name
	return func() { app = old }
}

// FirstExtra is the version of the first migration that AddMigrations adds. The next one is one higher.
const FirstExtra = 90001

// AddMigrations adds migrations after the real ones until the returned function is called.
func AddMigrations(up ...string) (func(), error) {
	all := fstest.MapFS{}
	real, err := fs.Glob(files.Migrations, "migrations/*")
	if err != nil {
		return nil, err
	}
	for _, name := range real {
		text, err := files.Migrations.ReadFile(name)
		if err != nil {
			return nil, err
		}
		all[name] = &fstest.MapFile{Data: text}
	}
	for i, sql := range up {
		all[fmt.Sprintf("migrations/%d_test.sql", FirstExtra+i)] = &fstest.MapFile{Data: []byte("-- +goose Up\n" + sql + ";")}
	}
	migrations = all
	return func() { migrations = files.Migrations }, nil
}

// Versions returns every version, oldest first.
func Versions(pool *pgxpool.Pool) ([]int64, error) {
	p, err := provider(pool)
	if err != nil {
		return nil, err
	}
	defer p.Close()
	var all []int64
	for _, one := range p.ListSources() {
		all = append(all, one.Version)
	}
	return all, nil
}

// MigrateTo stops at the given version, as a shop that did not upgrade yet.
func MigrateTo(ctx context.Context, pool *pgxpool.Pool, version int64) error {
	p, err := provider(pool)
	if err != nil {
		return err
	}
	defer p.Close()
	_, err = p.UpTo(ctx, version)
	return err
}
