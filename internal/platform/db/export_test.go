package db

import (
	"context"
	"fmt"
	"io/fs"
	"strings"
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

// ReplaceMigrations puts up after version 3, as versions 4, 5 and so on, until the returned function
// is called. The real versions from 4 on are left out, so a new one does not change these tests.
func ReplaceMigrations(up ...string) (func(), error) {
	all := fstest.MapFS{}
	// Migrate and Check need what the real version 4 creates, so version 2 creates it here.
	four, err := files.Migrations.ReadFile("migrations/00004_platform_close_database.sql")
	if err != nil {
		return nil, err
	}
	closing, _, _ := strings.Cut(string(four), "-- +goose Down")
	names, err := fs.Glob(files.Migrations, "migrations/0000[123]_*.sql")
	if err != nil {
		return nil, err
	}
	for _, name := range names {
		text, err := files.Migrations.ReadFile(name)
		if err != nil {
			return nil, err
		}
		if strings.Contains(name, "00002") {
			text = []byte(strings.Replace(string(text), "-- +goose Up\n", closing, 1))
		}
		all[name] = &fstest.MapFile{Data: text}
	}
	for i, sql := range up {
		all[fmt.Sprintf("migrations/%05d_test.sql", 4+i)] = &fstest.MapFile{Data: []byte("-- +goose Up\n" + sql + ";")}
	}
	migrations = all
	return func() { migrations = files.Migrations }, nil
}

// NeedsCreate lets a test say which of its own versions need the right.
var NeedsCreate = &needsCreate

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
