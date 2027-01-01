package stock

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// ErrNoBackorder is also for a backorder of another shop.
var ErrNoBackorder = problem.New(problem.NotFound, "backorder_not_found", "ไม่พบรายการค้างรับเข้านี้ในสาขานี้")

// ErrFilled is for who comes second, or fills more than is still open.
var ErrFilled = problem.New(problem.Conflict, "backorder_filled", "รายการนี้ค้างน้อยกว่าจำนวนที่จะปิด อาจมีคนปิดไปแล้ว")

// Sold is what a line of a bill took from lots, also those that filled its backorders since.
type Sold struct {
	Lots    []SoldLot
	Lacks   SoldLot // what still waits for a lot, by the first of the days that the seller said for it
	Dropped int32   // what came back before it had one
}

type SoldLot struct {
	Lot       int64
	Qty       int32
	Expires   *string // the last day, as it is now. nil: not known
	IsExpired bool    // now, by the Thai day. A day that nobody knows is not over
	IsHeld    bool    // of Lacks: some of a lot that the seller named is kept apart now
}

// SoldBy gives that for each of these lines of bills. One that took nothing and lacks nothing has no entry.
func SoldBy(ctx context.Context, r db.Reader, refs []string) (map[string]Sold, error) {
	rows, err := stockdb.New(r).SoldLots(ctx, stockdb.SoldLotsParams{Shop: r.Actor().Shop, Refs: refs})
	all := map[string]Sold{}
	for _, row := range rows {
		one := all[row.Ref]
		if is := (SoldLot{row.LotID, row.Qty, known(row.Expires), row.IsExpired, row.IsHeld}); is.Lot == 0 {
			one.Lacks, one.Dropped = is, row.Dropped
		} else {
			one.Lots = append(one.Lots, is)
		}
		all[row.Ref] = one
	}
	return all, err
}

// Fill says which lot the goods of a backorder really came from.
type Fill struct {
	Backorder int64
	By        string // the line of the document that fills it, such as purchase.goods_receipt_line:17. It must be the same when it is sent again
	Lot       int64
	Qty       int32
}

// FillBackorder takes some or all of what a backorder still lacks from a lot of that product, as another movement of the
// same line of the bill. With an error nothing was moved. Who fills several in one transaction calls Lock for all of their
// products first, so that two of them never wait for each other.
func (s *Service) FillBackorder(ctx context.Context, tx *db.Tx, f Fill) (TakenLot, error) {
	if f.Qty <= 0 {
		return TakenLot{}, errQuantity
	}
	q, one := stockdb.New(tx), stockdb.ReadBackorderParams{Shop: tx.Actor().Shop, ID: f.Backorder}
	rows, err := q.ReadBackorder(ctx, one) // it never becomes one of another product, so this may be read before the lock
	if err != nil {
		return TakenLot{}, err
	} else if len(rows) == 0 {
		return TakenLot{}, ErrNoBackorder
	}
	b := rows[0]
	if err := Lock(ctx, tx, []int64{b.ProductID}); err != nil {
		return TakenLot{}, err
	}
	if rows, err = q.ReadBackorder(ctx, one); err != nil {
		return TakenLot{}, err
	}
	for _, was := range rows {
		if was.FilledBy == f.By {
			if was.LotID != f.Lot || was.Filled != f.Qty {
				return TakenLot{}, ErrOtherContent
			}
			return TakenLot{f.Lot, f.Qty, known(was.UnitCost), Look(was.Look)}, nil
		}
	}
	if f.Qty > rows[0].Open {
		return TakenLot{}, ErrFilled
	}
	lots, err := q.LotsToTake(ctx, stockdb.LotsToTakeParams{Shop: one.Shop, Products: []int64{b.ProductID}, Named: []int64{f.Lot}, SoldAt: b.SoldAt})
	if err != nil {
		return TakenLot{}, err
	}
	i := slices.IndexFunc(lots, func(l stockdb.LotsToTakeRow) bool { return l.ID == f.Lot })
	if i < 0 {
		return TakenLot{}, ErrNoLot
	} else if missing := f.Qty - lots[i].Sellable; missing > 0 {
		return TakenLot{}, &ShortError{[]Short{{f.By, missing}}}
	}
	look := known(lots[i].Look)
	return TakenLot{f.Lot, f.Qty, known(lots[i].UnitCost), Look(lots[i].Look)},
		q.AddSale(ctx, stockdb.AddSaleParams{Lot: f.Lot, Qty: f.Qty, Ref: b.Ref, InHand: true, Look: look, Backorder: &f.Backorder, FilledBy: &f.By, By: by(tx)})
}

// Unfilled is goods that came back of a line of a bill and never had a lot, so none moves.
type Unfilled struct {
	Ref   string // the line of the bill, such as sale.sale_line:17
	Qty   int32
	Apart int32 // of Qty: nobody has checked it, or it may not be sold
}

// TakeBack is Move for a return, which document names, such as sale.sale_return:17. Of the unfilled goods nothing waits for a lot any more. missing: so many of them
// did not wait, as somebody filled them at the same moment. All that is locked is locked at once, so that two returns never wait for each other.
func (s *Service) TakeBack(ctx context.Context, tx *db.Tx, document string, movements []Movement, unfilled []Unfilled) (missing int64, err error) {
	if len(unfilled) == 0 {
		return 0, s.Move(ctx, tx, movements)
	}
	q, lots, open := stockdb.New(tx), []int64{}, stockdb.OpenBackordersParams{Shop: tx.Actor().Shop}
	for _, m := range movements {
		lots = append(lots, m.Lot)
	}
	for _, u := range unfilled {
		open.Refs = append(open.Refs, u.Ref)
	}
	of, err := q.ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: open.Shop, Lots: lots})
	if err != nil {
		return 0, err
	}
	waits, err := q.OpenBackorders(ctx, open)
	if err != nil {
		return 0, err
	}
	products := []int64{}
	for _, one := range of {
		products = append(products, one.ProductID)
	}
	for _, one := range waits {
		products = append(products, one.ProductID)
	}
	if err := Lock(ctx, tx, products); err != nil {
		return 0, err
	}
	if waits, err = q.OpenBackorders(ctx, open); err != nil {
		return 0, err
	}
	for _, u := range unfilled {
		for _, b := range waits {
			if some := min(u.Qty, b.Qty); b.Ref == u.Ref && some > 0 {
				apart := min(some, u.Apart)
				if err := q.DropBackorder(ctx, stockdb.DropBackorderParams{Backorder: b.ID, Qty: some, Apart: apart, Ref: document, By: by(tx)}); err != nil {
					return 0, err
				}
				u.Qty, u.Apart = u.Qty-some, u.Apart-apart
			}
		}
		missing += int64(u.Qty)
	}
	return missing, s.Move(ctx, tx, movements)
}
