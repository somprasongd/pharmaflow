package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"
)

// SetApp changes the name of the server's account until the returned function is called.
func SetApp(name string) func() {
	old := app
	app = name
	return func() { app = old }
}

// MigrateSlowly stops after every version except the newest, as shops that upgraded each time did,
// and calls at there. It returns the newest version.
func MigrateSlowly(ctx context.Context, pool *pgxpool.Pool, at func(version int64)) (int64, error) {
	p, err := provider(pool)
	if err != nil {
		return 0, err
	}
	defer p.Close()
	all := p.ListSources()
	for _, one := range all[:len(all)-1] {
		if _, err := p.UpTo(ctx, one.Version); err != nil {
			return 0, err
		}
		at(one.Version)
	}
	return all[len(all)-1].Version, nil
}
