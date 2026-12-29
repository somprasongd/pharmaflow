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
	Lots  []SoldLot
	Lacks int32 // what still waits for a lot
}

type SoldLot struct {
	Lot       int64
	Qty       int32
	IsExpired bool // now, by the Thai day. A day that nobody knows is not over
}

// SoldBy gives that for each of these lines of bills. One that took nothing and lacks nothing has no entry.
func SoldBy(ctx context.Context, r db.Reader, refs []string) (map[string]Sold, error) {
	rows, err := stockdb.New(r).SoldLots(ctx, stockdb.SoldLotsParams{Shop: r.Actor().Shop, Refs: refs})
	all := map[string]Sold{}
	for _, row := range rows {
		one := all[row.Ref]
		if row.LotID == 0 {
			one.Lacks = row.Qty
		} else {
			one.Lots = append(one.Lots, SoldLot{row.LotID, row.Qty, row.IsExpired})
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
	open := b.Qty
	for _, was := range rows {
		if was.FilledBy == f.By {
			if was.LotID != f.Lot || was.Filled != f.Qty {
				return TakenLot{}, ErrOtherContent
			}
			return TakenLot{f.Lot, f.Qty, known(was.UnitCost), Look(was.Look)}, nil
		}
		open -= was.Filled
	}
	if f.Qty > open {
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
