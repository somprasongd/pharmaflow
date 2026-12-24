// Package sale owns bills.
package sale

import (
	"context"
	"encoding/json"
	"errors"

	"spike/db"
	"spike/stock"
)

type Service struct{ Stock *stock.Service }

type bill struct {
	ID, Product string
	Qty         int64
	Fail        bool
}

// ReceiveSynced has only platform types, so sync can call it without knowing sale.
func (s *Service) ReceiveSynced(ctx context.Context, tx *db.Tx, payload []byte) error {
	var b bill
	if err := json.Unmarshal(payload, &b); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `insert into app.sale(id,shop_id) values($1,$2)`, b.ID, tx.Actor().Shop); err != nil {
		return err
	}
	if err := s.Stock.Take(ctx, tx, b.ID, b.Product, b.Qty, func() {}); err != nil {
		return err
	}
	if b.Fail {
		return errors.New("bug after the stock was cut")
	}
	return nil
}
