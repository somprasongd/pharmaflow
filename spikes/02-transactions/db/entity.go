package db

import (
	"context"
	"errors"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
)

var (
	ErrNotInEntity = errors.New("db: this branch is not in the legal entity of the transaction")
	ErrAtOpen      = errors.New("db: a branch is open: use the Tx that At gave")
	ErrAtOver      = errors.New("db: At is over: its Tx is no longer usable")
	ErrAtBroken    = errors.New("db: the work of a branch did not finish")
)

// EntityTx reads every branch of one legal entity. It is not a Tx, so nothing that
// writes for a branch accepts it: At has to name the branch first.
type EntityTx struct {
	base
	shops  []string
	open   bool
	failed error
}

func (e *EntityTx) Shops() []string { return slices.Clone(e.shops) }

// WriteEntity opens the transaction for the legal entity of who.Shop. The entity and its
// branches come from the database, never from the request.
func (d *DB) WriteEntity(ctx context.Context, who Actor, fn func(context.Context, *EntityTx) error) error {
	return retry(func() error {
		return d.run(ctx, who, pgx.TxOptions{}, func(ctx context.Context, b base) error {
			// scope_of belongs to the owner of the tables: before the scope is set, row security hides org.shop
			var entity *int64
			var shops []string
			if err := b.QueryRow(ctx, `select entity, shops from ent.scope_of($1)`, who.Shop).Scan(&entity, &shops); err != nil {
				return err
			}
			if entity == nil {
				return ErrNoActor
			}
			b.who.Shop = "" // reads all, may write none yet
			e := &EntityTx{base: b, shops: shops}
			e.usable = func() error {
				if e.open {
					return ErrAtOpen
				}
				return e.failed
			}
			if _, err := b.tx.Exec(ctx, `select set_config('pf.legal_entity_id',$1,true)`, strconv.FormatInt(*entity, 10)); err != nil {
				return err
			}
			if err := e.scope(ctx, "", shops); err != nil {
				return err
			}
			if err := fn(ctx, e); err != nil {
				return err
			}
			return e.failed // a failed branch undoes everything, also when the caller dropped its error
		})
	})
}

// At runs fn as an ordinary transaction of one branch: it reads and writes that branch only.
func (e *EntityTx) At(ctx context.Context, shop string, fn func(context.Context, *Tx) error) (err error) {
	if err := e.check(); err != nil {
		return err
	}
	if !slices.Contains(e.shops, shop) {
		return ErrNotInEntity
	}
	e.open = true
	e.failed = ErrAtBroken // stays when fn panics and the caller recovers
	defer func() { e.open = false }()
	defer func() {
		if err != nil {
			e.failed = err
		}
	}()
	if err = e.scope(ctx, shop, []string{shop}); err != nil {
		return err
	}
	over := false
	b := base{tx: e.tx, who: e.who, usable: func() error {
		if over {
			return ErrAtOver
		}
		return nil
	}}
	b.who.Shop = shop
	err = fn(ctx, &Tx{b})
	over = true
	if err != nil {
		return err
	}
	if err = e.scope(ctx, "", e.shops); err == nil {
		e.failed = nil
	}
	return err
}

func (e *EntityTx) scope(ctx context.Context, shop string, shops []string) error {
	_, err := e.tx.Exec(ctx, `select set_config('pf.shop_id',$1,true), set_config('pf.shop_ids',$2::text[]::text,true)`, shop, shops)
	return err
}
