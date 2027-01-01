package stock

import (
	"context"
	"errors"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// TookFrom is what a line of a bill took of one lot.
type TookFrom struct {
	Ref string // the line of the bill, such as sale.sale_line:17
	Lot int64
}

// CameBack gives how many of these lines of bills, in the base unit of the line, customers brought back into these lots, whatever the caller of the request may see. What never came back has no entry.
type CameBack func(ctx context.Context, r db.Reader, refs []string, lots []int64) (map[TookFrom]int32, error)

// unfill is some of a lot that goes back from a backorder, which waits for it again. by filled it, as Fill.By.
type unfill struct {
	backorder, lot int64
	by             string
	qty, factor    int32 // qty of what waits, and so many of the lot are one of those
}

// canUnfill is all of these lots that filled a backorder and that no customer brought back since: what came back is in the lot already. Of a line that
// took the lot when it was sold too, that is what came back first.
func (s *Service) canUnfill(ctx context.Context, r db.Reader, lots []int64) (all []unfill, err error) {
	rows, err := stockdb.New(r).TakenBySameLines(ctx, stockdb.TakenBySameLinesParams{Shop: r.Actor().Shop, Lots: lots})
	if err != nil || len(rows) == 0 {
		return nil, err
	} else if s.back == nil {
		return nil, errors.New("stock: nobody can say what customers brought back, see Undoing")
	}
	refs := []string{}
	for _, row := range rows {
		refs = append(refs, row.Ref)
	}
	back, err := s.back(ctx, r, refs, lots)
	if err != nil {
		return nil, err
	}
	for _, row := range rows { // what was taken with the bill comes first
		of := TookFrom{row.Ref, row.LotID}
		some := min(row.Qty, back[of])
		if back[of] -= some; row.Backorder != 0 && row.Qty > some {
			all = append(all, unfill{row.Backorder, row.LotID, row.FilledBy, row.Qty - some, row.Factor})
		}
	}
	return all, nil
}

// unfill puts them back into their lots. Lock the products first, and then ask canUnfill.
func (s *Service) unfill(ctx context.Context, tx *db.Tx, all []unfill, reason string) error {
	if len(all) == 0 {
		return nil
	}
	in := stockdb.UndoFillsParams{Shop: tx.Actor().Shop, Reason: reason, By: by(tx)}
	for _, u := range all {
		in.Lots, in.Backorders, in.FilledBy, in.Quantities, in.Factors = append(in.Lots, u.lot), append(in.Backorders, u.backorder), append(in.FilledBy, u.by), append(in.Quantities, u.qty), append(in.Factors, u.factor)
	}
	return stockdb.New(tx).UndoFills(ctx, in)
}

// WaitAgain says how many backorders wait for a lot again because these lines of a document were voided. It stays the same, whatever fills them later.
func WaitAgain(ctx context.Context, r db.Reader, refs []string) (int64, error) {
	return stockdb.New(r).WaitAgain(ctx, stockdb.WaitAgainParams{Shop: r.Actor().Shop, Refs: refs})
}

// LockSold makes others who move what these lines of bills took or lack wait, and these products too. After that nobody undoes which lots they were.
func LockSold(ctx context.Context, tx *db.Tx, refs []string, products []int64) error {
	all, err := stockdb.New(tx).ProductsOfSold(ctx, stockdb.ProductsOfSoldParams{Shop: tx.Actor().Shop, Refs: refs})
	if err != nil {
		return err
	}
	return Lock(ctx, tx, append(all, products...))
}
