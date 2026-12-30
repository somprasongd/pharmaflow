package db

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db/internal/accountdb"
)

var (
	ErrNested  = errors.New("db: a transaction is already open: pass the Tx on")
	ErrNoActor = errors.New("db: a transaction needs a shop, either a staff member or the name of a system job, and no device below 0")
	ErrNoShop  = errors.New("db: there is no such shop")
)

// Actor says who works and in which shop. It is always a parameter, never read from a context.
type Actor struct {
	Shop  int64
	Staff int64
	Job   string // the name of a background job, when no person asked

	Device int64 // the till or browser that asked, 0 when it is not known
}

func (a Actor) valid() bool {
	return a.Shop > 0 && a.Staff >= 0 && a.Device >= 0 && (a.Staff > 0) != (a.Job != "")
}

// Reader reads what one shop may see. A query takes a Reader, so it cannot call a command.
type Reader interface {
	accountdb.DBTX // for what sqlc generated
	Actor() Actor
	Try(ctx context.Context, fn func() error) (failed, err error)
	TryWithin(ctx context.Context, most string, fn func() error) (failed, err error)
}

type queries = accountdb.DBTX

// base can only run queries: Commit and the other methods of the transaction stay out of reach.
type base struct {
	queries
	who Actor
}

func (b base) Actor() Actor { return b.who }

// Tx is an open read-write transaction. A command takes a *Tx, and only Write gives one.
type Tx struct{ base }

// DB is the only way for a module to reach the database. Every statement runs in a transaction and may take 30
// seconds: in Write and Read with the scope of a shop, and in ShopsOf and Unscoped before there is one.
type DB struct{ pool *pgxpool.Pool }

func New(pool *pgxpool.Pool) *DB { return &DB{pool} }

type inTx struct{}

// InTx reports whether a transaction is open. Whatever talks to the outside asks this first:
// files, mail, HTTP.
func InTx(ctx context.Context) bool { return ctx.Value(inTx{}) != nil }

// ShopsOf gives the shops that a staff member may enter today: none for one who is closed or does not exist. It
// needs no Actor, because it is asked before there is one: whoever signs in has no shop yet.
func (d *DB) ShopsOf(ctx context.Context, staff int64) (shops []int64, err error) {
	if InTx(ctx) {
		return nil, ErrNested
	}
	err = pgx.BeginTxFunc(ctx, d.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := accountdb.New(tx)
		if err := q.SetLimit(ctx, "30s"); err != nil {
			return err
		}
		shops, err = q.ShopsOf(ctx, staff)
		return err
	})
	return shops, marked(err)
}

// Unscoped runs fn in one transaction before there is a shop or a person: to sign in, and to make the first shop. Row
// security shows nothing in it, so fn reaches only the functions of the owner that the test of db/S23 lists. Job is
// the name of the work, for the audit log. fn follows the rules of Write.
func (d *DB) Unscoped(ctx context.Context, job string, fn func(context.Context, *Tx) error) error {
	if InTx(ctx) {
		return ErrNested
	}
	if job == "" {
		return ErrNoActor
	}
	return marked(pgx.BeginTxFunc(ctx, d.pool, changing, func(tx pgx.Tx) error {
		if err := accountdb.New(tx).SetJob(ctx, job); err != nil {
			return err
		}
		return fn(context.WithValue(ctx, inTx{}, true), &Tx{base{queries: tx, who: Actor{Job: job}}})
	}))
}

// Unavailable is an error because the database does not answer, is busy, or took too long. The caller may send the same
// request again with the same key.
type Unavailable struct{ cause error }

func (u *Unavailable) Error() string { return "db: not available: " + u.cause.Error() }
func (u *Unavailable) Unwrap() error { return u.cause }

// marked finds the errors that say nothing about the request itself.
func marked(err error) error {
	if err == nil {
		return nil
	}
	if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
		switch {
		case strings.HasPrefix(pg.Code, "08"), strings.HasPrefix(pg.Code, "53"), strings.HasPrefix(pg.Code, "57"), // connection, resources, stopped
			pg.Code == "40001", pg.Code == "40P01", pg.Code == "55P03", // another transaction was in the way
			pg.Code == "25P03", pg.Code == "25P04": // PostgreSQL closed a transaction that took too long
			return &Unavailable{err}
		}
		return err
	}
	_, refused := errors.AsType[*pgconn.ConnectError](err)
	_, broken := errors.AsType[net.Error](err)
	if refused || broken || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || pgconn.SafeToRetry(err) {
		return &Unavailable{err}
	}
	return err
}

// Try runs fn, whose failure must not take away what the transaction did before. failed is why fn failed, and what it did
// is undone. The caller goes on unless err says that the transaction itself is lost, and then it returns err.
func (b base) Try(ctx context.Context, fn func() error) (failed, err error) {
	on, ok := b.queries.(pgx.Tx)
	if !ok {
		return nil, errors.New("db: this is no transaction")
	}
	point, err := on.Begin(ctx) // a savepoint
	if err != nil {
		return nil, err
	}
	if failed = fn(); failed != nil {
		return failed, point.Rollback(ctx)
	}
	return nil, point.Commit(ctx)
}

// TryWithin is Try for what others must not wait for: each statement of fn may take so long, such as 2s, and then fn fails.
func (b base) TryWithin(ctx context.Context, most string, fn func() error) (failed, err error) {
	return b.Try(ctx, func() error {
		q := accountdb.New(b)
		if err := q.SetLimit(ctx, most); err != nil {
			return err
		} else if err := fn(); err != nil {
			return err
		}
		return q.SetLimit(ctx, "30s")
	})
}

// NoRow reports whether a query for one row found none.
func NoRow(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

// Violated is the name of the constraint that refused a change, or "". A command uses it to say what is wrong
// where only the database can know.
func Violated(err error) string {
	if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
		return pg.ConstraintName
	}
	return ""
}

const attempts = 3

// changing is said and not left to the setting of the database: after waiting for a lock, a statement must see what the
// one before saved.
var changing = pgx.TxOptions{IsoLevel: pgx.ReadCommitted}

// Write runs fn in one transaction and saves everything or nothing. When PostgreSQL stops it because
// of another transaction, fn runs again, so fn must set its results anew each time and do nothing
// outside the database. fn uses the context that it gets: only that one shows that a transaction is
// open. When the connection breaks while saving, nobody knows whether it was saved:
// Write returns the error, and the caller sends the same request with the same key.
func (d *DB) Write(ctx context.Context, who Actor, fn func(context.Context, *Tx) error) error {
	for try := 1; ; try++ {
		err := d.run(ctx, who, changing, func(ctx context.Context, b base) error { return fn(ctx, &Tx{b}) })
		var pg *pgconn.PgError
		if try == attempts || !errors.As(err, &pg) || pg.Code != "40P01" && pg.Code != "40001" {
			return err
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(time.Duration(try) * 20 * time.Millisecond):
		}
	}
}

// Read runs fn on one unchanging view of the data. PostgreSQL refuses every change in it.
func (d *DB) Read(ctx context.Context, who Actor, fn func(context.Context, Reader) error) error {
	o := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	return d.run(ctx, who, o, func(ctx context.Context, b base) error { return fn(ctx, b) })
}

// PlanEachTime makes PostgreSQL plan every statement of the rest of this transaction for what it asks for.
// It is for a search in which most of what can be asked is not: one plan for all of it would read far too much.
func PlanEachTime(ctx context.Context, r Reader) error {
	return accountdb.New(r).PlanEachTime(ctx)
}

func (d *DB) run(ctx context.Context, who Actor, o pgx.TxOptions, fn func(context.Context, base) error) error {
	if InTx(ctx) {
		return ErrNested
	}
	if !who.valid() {
		return ErrNoActor
	}
	return marked(pgx.BeginTxFunc(ctx, d.pool, o, func(tx pgx.Tx) error {
		if found, err := accountdb.New(tx).SetScope(ctx, accountdb.SetScopeParams{Shop: who.Shop, Staff: who.Staff, Device: who.Device, Job: who.Job}); err != nil {
			return err
		} else if found != 1 {
			return ErrNoShop
		}
		return fn(context.WithValue(ctx, inTx{}, true), base{queries: tx, who: who})
	}))
}
