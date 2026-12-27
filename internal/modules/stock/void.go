package stock

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// VoidReceived takes out again all that these lines of documents brought in, from wherever in the shop it is now: also what
// is kept apart or waits to be destroyed. With a *ShortError nothing was moved. A line that is voided already moves nothing.
func (s *Service) VoidReceived(ctx context.Context, tx *db.Tx, refs []string, reason string) error {
	b, err := broughtIn(ctx, tx, refs) // a line never gets another lot, so this may be read before the locks
	if err != nil {
		return err
	}
	if err := Lock(ctx, tx, b.products); err != nil {
		return err
	}
	if err := stockdb.New(tx).LockLots(ctx, stockdb.LockLotsParams{Shop: tx.Actor().Shop, Lots: b.lots}); err != nil {
		return err
	}
	if b, err = broughtIn(ctx, tx, refs); err != nil {
		return err
	} else if len(b.short) > 0 {
		return &ShortError{b.short}
	}
	for _, ref := range refs {
		if err := write(ctx, tx, line{ref, Void}, &reason, b.back[ref]); err != nil {
			return err
		}
	}
	return nil
}

// Missing is what VoidReceived would lack now. Nothing: it would go through.
func Missing(ctx context.Context, r db.Reader, refs []string) ([]Short, error) {
	b, err := broughtIn(ctx, r, refs)
	return b.short, err
}

// brought is what lines of documents brought in, and how it can go out again.
type brought struct {
	products, lots []int64
	back           map[string][]moved
	short          []Short
}

func broughtIn(ctx context.Context, r db.Reader, refs []string) (b brought, err error) {
	q, shop := stockdb.New(r), r.Actor().Shop
	rows, err := q.MovedBefore(ctx, stockdb.MovedBeforeParams{Shop: shop, Refs: refs})
	if err != nil {
		return b, err
	}
	came, isVoid := map[string]stockdb.MovedBeforeRow{}, map[string]bool{}
	for _, m := range rows {
		switch Type(m.Type) {
		case received: // the database allows one for each line
			came[m.Ref], b.products, b.lots = m, append(b.products, m.ProductID), append(b.lots, m.LotID)
		case Void:
			isVoid[m.Ref] = true
		}
	}
	balances, err := q.Balances(ctx, stockdb.BalancesParams{Shop: shop, Lots: b.lots})
	if err != nil {
		return b, err
	}
	left := map[moved]int32{} // by lot and status
	for _, one := range balances {
		left[moved{lot: one.LotID, status: Status(one.Status)}] = one.Qty
	}
	b.back = map[string][]moved{}
	for _, ref := range refs {
		m, ok := came[ref]
		if !ok {
			return b, ErrNoLot
		} else if isVoid[ref] {
			continue
		}
		missing := m.QtyDelta
		for _, status := range []Status{Sellable, Quarantined, ToDestroy} {
			if qty := min(missing, left[moved{lot: m.LotID, status: status}]); qty > 0 {
				b.back[ref], missing = append(b.back[ref], moved{m.LotID, status, -qty}), missing-qty
			}
		}
		if missing > 0 {
			b.short = append(b.short, Short{ref, missing})
		}
	}
	return b, nil
}
