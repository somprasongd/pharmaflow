package stock

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Sale is one line of a bill.
type Sale struct {
	Ref     string // such as sale.sale_line:17. It must be the same when it is sent again
	Product int64
	Qty     int32
}

// Taken is what a line of a bill got from one lot.
type Taken struct {
	Ref string
	Lot int64
	Qty int32
}

// Take takes what is sold from the lots that expire first, those with no known date last. It never takes what has expired
// or is kept apart. When there is not enough for every line it takes nothing and returns a *ShortError.
func (s *Service) Take(ctx context.Context, tx *db.Tx, sales []Sale) ([]Taken, error) {
	refs, products, least := []string{}, []int64{}, int32(1)
	for _, one := range sales {
		refs, products, least = append(refs, one.Ref), append(products, one.Product), min(least, one.Qty)
	}
	if err := each(slices.Clone(refs), least); err != nil {
		return nil, err
	}
	before, err := begin(ctx, tx, products, refs)
	if err != nil {
		return nil, err
	}
	lots, err := stockdb.New(tx).LotsToTake(ctx, stockdb.LotsToTakeParams{Shop: tx.Actor().Shop, Products: products})
	if err != nil {
		return nil, err
	}
	all, fresh, short := []Taken{}, map[line][]moved{}, &ShortError{}
	for _, one := range sales {
		l, left := line{one.Ref, sold}, one.Qty
		if was := before[l]; was != nil {
			for _, m := range was {
				if m.ProductID != one.Product {
					return nil, ErrOtherContent
				}
				all, left = append(all, Taken{one.Ref, m.LotID, -m.QtyDelta}), left+m.QtyDelta
			}
			if left != 0 {
				return nil, ErrOtherContent
			}
			continue
		}
		for i := range lots {
			if qty := min(left, lots[i].Qty); lots[i].ProductID == one.Product && qty > 0 {
				lots[i].Qty, left = lots[i].Qty-qty, left-qty
				all, fresh[l] = append(all, Taken{one.Ref, lots[i].ID, qty}), append(fresh[l], moved{lots[i].ID, Sellable, -qty})
			}
		}
		if left > 0 {
			short.Lines = append(short.Lines, Short{one.Ref, left})
		}
	}
	if len(short.Lines) > 0 {
		return nil, short
	}
	for _, one := range sales {
		l := line{one.Ref, sold}
		if err := write(ctx, tx, l, nil, fresh[l]); err != nil {
			return nil, err
		}
	}
	return all, nil
}
