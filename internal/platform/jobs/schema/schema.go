// Package schema makes the tables of River, the library behind platform/jobs. It is apart from that package
// because platform/db runs it, and platform/jobs needs platform/db.
//
// The SQL stays in the module of River: its licence covers a file that holds a copy (ADR 0011).
package schema

import (
	"context"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

// Name is the schema that holds the tables.
const Name = "platform"

// first is the version of River's tables that migration 00007 makes. A released migration never changes: when a
// newer River needs a newer version, add one more migration that calls to (docs/design/05-data-model.md).
const first = 8

// First brings the tables to version 8. Each version has a transaction of its own and is written down in it, so when
// the program stops halfway, the next run goes on from there.
func First(ctx context.Context, pool *pgxpool.Pool) error { return to(ctx, pool, first) }

func to(ctx context.Context, pool *pgxpool.Pool, version int) error {
	// goose has a connection of pool by now, and there may be no other one.
	own, err := pgxpool.NewWithConfig(ctx, pool.Config())
	if err != nil {
		return err
	}
	defer own.Close()
	m, err := rivermigrate.New(riverpgxv5.New(own), &rivermigrate.Config{Schema: Name, Logger: slog.New(slog.DiscardHandler)})
	if err != nil {
		return err
	}
	_, err = m.Migrate(ctx, rivermigrate.DirectionUp, &rivermigrate.MigrateOpts{TargetVersion: version})
	return err
}
