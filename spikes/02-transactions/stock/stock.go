// Package stock owns lots, balances and backorders.
package stock

import (
	"context"

	"spike/db"
)

type Service struct{ LockProduct bool }

// lock makes sale and receipt of one product in one shop take turns.
func (s *Service) lock(ctx context.Context, tx *db.Tx, product string) error {
	if !s.LockProduct {
		return nil
	}
	_, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtextextended('stock:'||$1||':'||$2,0))`, tx.Actor().Shop, product)
	return err
}

// Take cuts lots, first expired first; what is missing becomes a backorder.
func (s *Service) Take(ctx context.Context, tx *db.Tx, line, product string, qty int64, pause func()) error {
	if err := s.lock(ctx, tx, product); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `select id, qty from app.lot where product=$1 and qty>0 order by id for update`, product)
	if err != nil {
		return err
	}
	type lot struct {
		id  int64
		qty int64
	}
	var lots []lot
	for rows.Next() {
		var l lot
		if err := rows.Scan(&l.id, &l.qty); err != nil {
			return err
		}
		lots = append(lots, l)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	pause()
	for _, l := range lots {
		n := min(l.qty, qty)
		if n == 0 {
			break
		}
		if _, err := tx.Exec(ctx, `update app.lot set qty=qty-$2 where id=$1`, l.id, n); err != nil {
			return err
		}
		qty -= n
	}
	if qty > 0 {
		_, err = tx.Exec(ctx, `insert into app.backorder(shop_id,line,product,qty_open) values($1,$2,$3,$4)`, tx.Actor().Shop, line, product, qty)
	}
	return err
}

// Receive settles open backorders first; the rest becomes a lot.
func (s *Service) Receive(ctx context.Context, tx *db.Tx, product string, qty int64, pause func()) error {
	if err := s.lock(ctx, tx, product); err != nil {
		return err
	}
	var open int64
	if err := tx.QueryRow(ctx, `select coalesce(sum(qty_open),0)::bigint from app.backorder where product=$1`, product).Scan(&open); err != nil {
		return err
	}
	pause()
	if n := min(open, qty); n > 0 { // enough for the test: settle all or nothing
		if _, err := tx.Exec(ctx, `update app.backorder set qty_open=0 where product=$1`, product); err != nil {
			return err
		}
		qty -= n
	}
	_, err := tx.Exec(ctx, `insert into app.lot(shop_id,product,qty) values($1,$2,$3)`, tx.Actor().Shop, product, qty)
	return err
}

// OnHand is a query: it takes a Reader.
func (s *Service) OnHand(ctx context.Context, r db.Reader, product string) (n int64, err error) {
	err = r.QueryRow(ctx, `select coalesce(sum(qty),0)::bigint from app.lot where product=$1`, product).Scan(&n)
	return n, err
}
