package stock

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// VoidReceived takes out again all that these lines of documents brought in, from wherever in the shop it is now: also what
// is kept apart or waits to be destroyed. What filled backorders from their lots is undone first, and waits again. With a *ShortError nothing was moved. A line that is voided already moves nothing.
func (s *Service) VoidReceived(ctx context.Context, tx *db.Tx, refs []string, reason string) error {
	b, err := s.broughtIn(ctx, tx, refs) // a line never gets another lot, so this may be read before the locks
	if err != nil {
		return err
	}
	if err := Lock(ctx, tx, b.products); err != nil {
		return err
	}
	if err := stockdb.New(tx).LockLots(ctx, stockdb.LockLotsParams{Shop: tx.Actor().Shop, Lots: b.lots}); err != nil {
		return err
	}
	if b, err = s.broughtIn(ctx, tx, refs); err != nil {
		return err
	} else if len(b.short) > 0 {
		return &ShortError{b.short}
	} else if err := s.unfill(ctx, tx, b.filled, reason); err != nil {
		return err
	}
	for _, ref := range refs {
		if err := write(ctx, tx, line{ref, Void}, &reason, b.back[ref]); err != nil {
			return err
		}
	}
	return nil
}

// Voiding is what VoidReceived would lack now, and how many backorders would wait again. Nothing short: it would go through.
func (s *Service) Voiding(ctx context.Context, r db.Reader, refs []string) (short []Short, waitAgain int, err error) {
	b, err := s.broughtIn(ctx, r, refs)
	backorders := map[int64]bool{}
	for _, u := range b.filled {
		backorders[u.backorder] = true
	}
	return b.short, len(backorders), err
}

// HeldOf is how many of each product are kept apart or wait to be destroyed now in the lots that these lines of documents brought in. Without any it is empty.
func HeldOf(ctx context.Context, r db.Reader, refs []string) (map[int64]int64, error) {
	q, shop, lots, of := stockdb.New(r), r.Actor().Shop, []int64{}, map[int64]int64{}
	rows, err := q.MovedBefore(ctx, stockdb.MovedBeforeParams{Shop: shop, Refs: refs})
	if err != nil {
		return nil, err
	}
	for _, m := range rows {
		lots, of[m.LotID] = append(lots, m.LotID), m.ProductID
	}
	balances, err := q.Balances(ctx, stockdb.BalancesParams{Shop: shop, Lots: lots})
	all := map[int64]int64{}
	for _, one := range balances {
		if Status(one.Status) != Sellable && one.Qty > 0 {
			all[of[one.LotID]] += int64(one.Qty)
		}
	}
	return all, err
}

// brought is what lines of documents brought in, and how it can go out again.
type brought struct {
	products, lots []int64
	back           map[string][]moved
	filled         []unfill // comes back into the lots first
	short          []Short
}

func (s *Service) broughtIn(ctx context.Context, r db.Reader, refs []string) (b brought, err error) {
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
	if b.filled, err = s.canUnfill(ctx, r, b.lots); err != nil {
		return b, err
	}
	for _, u := range b.filled {
		left[moved{lot: u.lot, status: Sellable}] += u.qty * u.factor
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
