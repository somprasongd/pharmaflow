package stock

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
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
	Lacks   SoldLot // what has no lot and did not come back, whether it waits for one or ended, by the first of the days that the seller said for it
	Dropped int32   // what came back before it had one
}

type SoldLot struct {
	Lot       int64
	Qty       int32   // in the base unit of the line
	Expires   *string // the last day, as it is now. nil: not known
	IsExpired bool    // now, by the Thai day. A day that nobody knows is not over
	IsHeld    bool    // of Lacks: some of a lot that the seller named is kept apart now
	Product   int64   // of the lot: another one than that of the line when that one counted as it. 0: no lot
	Factor    int32   // so many of the lot are one of Qty
}

// SoldBy gives that for each of these lines of bills. One that took nothing and lacks nothing has no entry.
func SoldBy(ctx context.Context, r db.Reader, refs []string) (map[string]Sold, error) {
	rows, err := stockdb.New(r).SoldLots(ctx, stockdb.SoldLotsParams{Shop: r.Actor().Shop, Refs: refs})
	all := map[string]Sold{}
	for _, row := range rows {
		one := all[row.Ref]
		if is := (SoldLot{row.LotID, row.Qty, known(row.Expires), row.IsExpired, row.IsHeld, row.ProductID, row.Factor}); is.Lot == 0 {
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
	Qty       int32 // of what waits
}

// mainOf is what a product counts as now, and how many of that one are one of it: itself, unless it was merged.
func mainOf(product int64, units []catalog.Unit) (main int64, factor int32) {
	for _, u := range units {
		if u.Product == product && u.Main != nil {
			return u.Main.Product, u.Main.Factor
		}
	}
	return product, 1
}

// FillBackorder takes some or all of what a backorder still lacks from a lot of that product, or of the one that it counts as, as another movement of the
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
	units, err := catalog.KeepUnits(ctx, tx, []int64{b.ProductID})
	if err != nil {
		return TakenLot{}, err
	}
	main, factor := mainOf(b.ProductID, units)
	if err := Lock(ctx, tx, []int64{b.ProductID, main}); err != nil {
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
	lots, err := q.LotsToTake(ctx, stockdb.LotsToTakeParams{Shop: one.Shop, Products: []int64{main}, Named: []int64{f.Lot}, SoldAt: b.SoldAt})
	if err != nil {
		return TakenLot{}, err
	}
	i := slices.IndexFunc(lots, func(l stockdb.LotsToTakeRow) bool { return l.ID == f.Lot })
	if i < 0 {
		return TakenLot{}, ErrNoLot
	} else if missing := f.Qty - lots[i].Sellable/factor; missing > 0 {
		return TakenLot{}, &ShortError{[]Short{{f.By, missing}}}
	}
	look := known(lots[i].Look)
	return TakenLot{f.Lot, f.Qty, known(lots[i].UnitCost), Look(lots[i].Look)},
		q.AddSale(ctx, stockdb.AddSaleParams{Lot: f.Lot, Qty: f.Qty, Factor: factor, Ref: b.Ref, InHand: true, Look: look, Backorder: &f.Backorder, FilledBy: &f.By, By: by(tx)})
}

// Unfilled is goods that came back of a line of a bill and never had a lot, so none moves.
type Unfilled struct {
	Ref   string // the line of the bill, such as sale.sale_line:17
	Qty   int32
	Apart int32 // of Qty: nobody has checked it, or it may not be sold
}

// UnfilledOf is unfilled goods that came back as of a lot. They are what the seller named that lot for, and then what they named none for. What waits for another lot still waits.
type UnfilledOf struct {
	Unfilled
	Lot int64
}

// Waiting is what still waits of a line of a bill, and then what ended and did not come back, in the order in which goods without a lot are taken from it.
type Waiting []stockdb.OpenBackordersRow

// StillWaits gives that, also what ended, for each of these lines of bills.
func StillWaits(ctx context.Context, r db.Reader, refs []string) (map[string]Waiting, error) {
	rows, err := stockdb.New(r).OpenBackorders(ctx, stockdb.OpenBackordersParams{Shop: r.Actor().Shop, Refs: refs})
	all := map[string]Waiting{}
	for _, row := range rows {
		all[row.Ref] = append(all[row.Ref], row)
	}
	return all, err
}

// IsOpen: some of it still waits for a lot, so that it is in the list of backorders. What ended does not.
func (w Waiting) IsOpen() bool {
	return slices.ContainsFunc(w, func(one stockdb.OpenBackordersRow) bool { return one.Ended == 0 })
}

// For is how many of it the seller named this lot for.
func (w Waiting) For(lot int64) (qty int32) {
	for _, one := range w {
		if one.Claimed == lot {
			qty += one.Qty
		}
	}
	return qty
}

// Drop takes up to qty from it, as UnfilledOf says of a lot. Lot 0: of any. It gives how many that were.
func (w Waiting) Drop(lot int64, qty int32) int32 {
	return w.drop(lot, qty, func(stockdb.OpenBackordersRow, int32) {})
}

func (w Waiting) drop(lot int64, qty int32, each func(of stockdb.OpenBackordersRow, some int32)) (all int32) {
	for _, claimed := range []int64{lot, 0} {
		for i := range w {
			if some := min(qty-all, w[i].Qty); some > 0 && (lot == 0 || w[i].Claimed == claimed) {
				w[i].Qty, all = w[i].Qty-some, all+some
				each(w[i], some)
			}
		}
	}
	return all
}

// TakeBack is Move for a return, which document names, such as sale.sale_return:17. Of the unfilled goods nothing waits for a lot any more: first of
// those that do, and then of those that somebody ended. missing: so many of them were neither, as somebody filled them at the same moment. All that is locked is locked at once, so that two returns never wait for each other.
func (s *Service) TakeBack(ctx context.Context, tx *db.Tx, document string, movements []Movement, unfilled []Unfilled, named ...UnfilledOf) (missing int64, err error) {
	for _, u := range unfilled { // after those of a lot, which have less to take from
		named = append(named, UnfilledOf{Unfilled: u})
	}
	if len(named) == 0 {
		return 0, s.Move(ctx, tx, movements)
	}
	q, lots, open := stockdb.New(tx), []int64{}, stockdb.OpenBackordersParams{Shop: tx.Actor().Shop}
	for _, m := range movements {
		lots = append(lots, m.Lot)
	}
	for _, u := range named {
		open.Refs = append(open.Refs, u.Ref)
	}
	of, err := q.ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: open.Shop, Lots: lots})
	if err != nil {
		return 0, err
	}
	before, err := q.OpenBackorders(ctx, open)
	if err != nil {
		return 0, err
	}
	products := []int64{}
	for _, one := range of {
		products = append(products, one.ProductID)
	}
	for _, one := range before {
		products = append(products, one.ProductID)
	}
	if err := Lock(ctx, tx, products); err != nil {
		return 0, err
	}
	waits, err := StillWaits(ctx, tx, open.Refs)
	if err != nil {
		return 0, err
	}
	drops := []stockdb.DropBackorderParams{} // one for each backorder, and for each time that some of it ended
	for _, u := range named {
		missing += int64(u.Qty - waits[u.Ref].drop(u.Lot, u.Qty, func(of stockdb.OpenBackordersRow, some int32) {
			i := slices.IndexFunc(drops, func(d stockdb.DropBackorderParams) bool { return d.Backorder == of.ID && d.Ended == of.Ended })
			if i < 0 {
				i, drops = len(drops), append(drops, stockdb.DropBackorderParams{Backorder: of.ID, Ref: document, Ended: of.Ended, By: by(tx)})
			}
			apart := min(some, u.Apart)
			drops[i].Qty, drops[i].Apart, u.Apart = drops[i].Qty+some, drops[i].Apart+apart, u.Apart-apart
		}))
	}
	for _, d := range drops {
		if err := q.DropBackorder(ctx, d); err != nil {
			return 0, err
		}
	}
	return missing, s.Move(ctx, tx, movements)
}
