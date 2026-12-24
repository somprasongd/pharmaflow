// Package db opens PostgreSQL and brings its structure up to date.
package db

import (
	"context"
	"errors"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	files "github.com/somprasongd/pharmaflow/db"
)

var (
	ErrBehind = errors.New("ฐานข้อมูลยังไม่ตรงกับโปรแกรมรุ่นนี้ ให้รันคำสั่ง pharmaflow migrate ก่อน")
	ErrAhead  = errors.New("ฐานข้อมูลใหม่กว่าโปรแกรมรุ่นนี้ ให้ใช้โปรแกรมรุ่นที่ใหม่กว่า")
)

func Open(ctx context.Context, url string) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("connect to database: %w", err)
	}
	return pool, nil
}

// Migrate applies every migration that is missing and returns how many it applied.
func Migrate(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	p, err := provider(pool)
	if err != nil {
		return 0, err
	}
	defer p.Close()
	if err := notAhead(ctx, p); err != nil {
		return 0, err
	}
	done, err := p.Up(ctx)
	return len(done), err
}

// Check reports ErrBehind or ErrAhead when the structure does not match this program.
// The server never changes the structure by itself: an upgrade does it in a copy (ADR 0016).
func Check(ctx context.Context, pool *pgxpool.Pool) error {
	p, err := provider(pool)
	if err != nil {
		return err
	}
	defer p.Close()
	if err := notAhead(ctx, p); err != nil {
		return err
	}
	pending, err := p.HasPending(ctx)
	if err != nil {
		return err
	}
	if pending {
		return ErrBehind
	}
	return nil
}

func notAhead(ctx context.Context, p *goose.Provider) error {
	current, newest, err := p.GetVersions(ctx)
	if err != nil {
		return err
	}
	if current > newest {
		return ErrAhead
	}
	return nil
}

func provider(pool *pgxpool.Pool) (*goose.Provider, error) {
	dir, err := fs.Sub(files.Migrations, "migrations")
	if err != nil {
		return nil, err
	}
	return goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(pool), dir)
}
