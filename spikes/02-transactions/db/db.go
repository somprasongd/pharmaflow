// Package db is the only way to the database: no SQL runs outside Write or Read.
package db

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Actor is who asks and for which shop. It is always a parameter, never read from a context.
type Actor struct{ Org, Shop, Staff string }

var (
	ErrNested  = errors.New("db: a transaction is already open: pass the Tx on")
	ErrNoActor = errors.New("db: a transaction needs an actor")
)

// Reader can only read. A query takes a Reader, so it cannot call a command.
type Reader interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
	Actor() Actor
}

// base shows only what a Reader needs. usable, when set, says why the holder may not be used now.
type base struct {
	tx     pgx.Tx
	who    Actor
	usable func() error
}

type failedRow struct{ err error }

func (r failedRow) Scan(...any) error { return r.err }

func (b base) check() error {
	if b.usable == nil {
		return nil
	}
	return b.usable()
}

func (b base) Exec(ctx context.Context, q string, a ...any) (pgconn.CommandTag, error) {
	if err := b.check(); err != nil {
		return pgconn.CommandTag{}, err
	}
	return b.tx.Exec(ctx, q, a...)
}

func (b base) Query(ctx context.Context, q string, a ...any) (pgx.Rows, error) {
	if err := b.check(); err != nil {
		return nil, err
	}
	return b.tx.Query(ctx, q, a...)
}

func (b base) QueryRow(ctx context.Context, q string, a ...any) pgx.Row {
	if err := b.check(); err != nil {
		return failedRow{err}
	}
	return b.tx.QueryRow(ctx, q, a...)
}

func (b base) Actor() Actor { return b.who }

// Tx is an open read-write transaction. Holding one is the proof that a command may write.
type Tx struct{ base }

type DB struct{ pool *pgxpool.Pool }

func New(p *pgxpool.Pool) *DB { return &DB{p} }

type inTx struct{}

// InTx is asked by everything that talks to the outside: files, mail, HTTP.
func InTx(ctx context.Context) bool { return ctx.Value(inTx{}) != nil }

func (d *DB) Write(ctx context.Context, who Actor, fn func(context.Context, *Tx) error) error {
	return retry(func() error {
		return d.run(ctx, who, pgx.TxOptions{}, func(ctx context.Context, b base) error { return fn(ctx, &Tx{b}) })
	})
}

func retry(fn func() error) error {
	var err error
	for try := range 3 {
		err = fn()
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || (pg.Code != "40P01" && pg.Code != "40001") {
			return err
		}
		time.Sleep(time.Duration(try+1) * 20 * time.Millisecond)
	}
	return err
}

func (d *DB) Read(ctx context.Context, who Actor, fn func(context.Context, Reader) error) error {
	o := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	return d.run(ctx, who, o, func(ctx context.Context, b base) error { return fn(ctx, b) })
}

func (d *DB) run(ctx context.Context, who Actor, o pgx.TxOptions, fn func(context.Context, base) error) error {
	if InTx(ctx) {
		return ErrNested
	}
	if who.Org == "" {
		return ErrNoActor
	}
	return pgx.BeginTxFunc(ctx, d.pool, o, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `select set_config('pf.organization_id',$1,true), set_config('pf.shop_id',$2,true), set_config('pf.shop_ids',array[$2]::text,true)`, who.Org, who.Shop); err != nil {
			return err
		}
		return fn(context.WithValue(ctx, inTx{}, true), base{tx: tx, who: who})
	})
}
