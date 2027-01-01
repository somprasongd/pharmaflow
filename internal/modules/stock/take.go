package stock

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Sale is one line of a bill.
type Sale struct {
	Ref     string // such as sale.sale_line:17. It must be the same when it is sent again
	Product int64
	Qty     int32
	Picked  []Picked // what the seller has in hand, for all of Qty. None: nobody said, so Take chooses
	OnBox   *string  // the last day on the box, such as 2026-12-31, as the seller typed it. Only a backorder keeps it
}

// Picked is a lot that the seller named.
type Picked struct {
	Lot int64
	Qty int32
}

// Taken is what a line of a bill got from the lots here, and what it lacks.
type Taken struct {
	Lots       []TakenLot
	Backorders []Backorder
}

type TakenLot struct {
	Lot  int64
	Qty  int32
	Cost *string // satang for one of the base unit. Nil: not known. Only for who may see costs
	Look Look
}

// Look is why somebody has to look at what was taken. Empty: nothing says so.
type Look string

const (
	ExpiredWhenSold Look = "expired_when_sold" // only when the seller named the lot
	ExpiredSince    Look = "expired_since"     // it was good on the Thai day of the sale, and not when the bill came
)

// Doubts gives these too, also of a lot that the seller named and that had nothing left.
const (
	LotReceivedSince Look = "lot_received_since" // the shop got the lot after the sale, so the buyer has another one
	LotDayUnknown    Look = "lot_day_unknown"    // nobody knows when the lot expires
	ShortSomeExpired Look = "short_some_expired" // nobody named a lot, there are too few, and some that expired are left
	ShortSomeHeld    Look = "short_some_held"    // the same, and some are kept apart
)

const slowClock = 5 * time.Minute // a device may be behind the server by so much when it sells what just came in

// Backorder is what a line of a bill lacked when it came. What it cost is not known, which is not 0.
type Backorder struct {
	ID    int64
	Qty   int32
	Why   Why
	Named *int64 // the lot that the seller named. No other lot was taken instead
}

type Why string

const (
	LacksStock   Why = "short"        // nobody named a lot, and all lots together have too few
	LotNotHere   Why = "lot_not_here" // this shop has no such lot
	LotOfAnother Why = "lot_of_another_product"
	LotHeld      Why = "lot_held" // the rest of the lot is kept apart, such as recalled, or waits to be destroyed
	LotHasTooFew Why = "lot_short"
)

var errPicked = errors.New("stock: the lots that a seller names are all different and make up the quantity of the line")

// Take takes what is sold, and never refuses because there is too little: the goods are gone already. It takes the lots that
// sellers named for the whole bill first. For the other lines it chooses what expires first, those with no known date last,
// and never what had expired on the Thai day of soldAt. What is kept apart is never taken. The rest becomes a backorder.
func (s *Service) Take(ctx context.Context, tx *db.Tx, soldAt time.Time, sales []Sale) ([]Taken, error) {
	refs, products, named, least := []string{}, []int64{}, []int64{}, int32(1)
	for _, one := range sales {
		refs, products, least = append(refs, one.Ref), append(products, one.Product), min(least, one.Qty)
		of, left := map[int64]bool{}, int64(one.Qty)
		for _, p := range one.Picked {
			of[p.Lot], named, left, least = true, append(named, p.Lot), left-int64(p.Qty), min(least, p.Qty)
		}
		if len(one.Picked) > 0 && (left != 0 || len(of) != len(one.Picked)) {
			return nil, errPicked
		}
	}
	if soldAt.IsZero() {
		return nil, errors.New("stock: nobody said when it was sold")
	} else if err := each(slices.Clone(refs), least); err != nil {
		return nil, err
	}
	q, shop, at := stockdb.New(tx), tx.Actor().Shop, pgtype.Timestamptz{Time: soldAt, Valid: true}
	before, err := begin(ctx, tx, products, refs)
	if err != nil {
		return nil, err
	}
	lacked, err := q.BackordersOf(ctx, stockdb.BackordersOfParams{Shop: shop, Refs: refs})
	if err != nil {
		return nil, err
	}
	found, err := q.ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: shop, Lots: named})
	if err != nil {
		return nil, err
	}
	lots, err := q.LotsToTake(ctx, stockdb.LotsToTakeParams{Shop: shop, Products: products, Named: named, SoldAt: at})
	if err != nil {
		return nil, err
	}
	productOf := map[int64]int64{}
	for _, one := range found {
		productOf[one.ID] = one.ProductID
	}

	all, fresh := make([]Taken, len(sales)), make([]bool, len(sales))
	take := func(i int, lot *int64, qty int32) {
		held := int32(0)
		for n := range lots {
			l := &lots[n]
			if l.ProductID != sales[i].Product || lot != nil && l.ID != *lot || lot == nil && Look(l.Look) == ExpiredWhenSold {
				continue
			}
			held += l.Held
			if some := min(qty, l.Sellable); some > 0 {
				l.Sellable, qty = l.Sellable-some, qty-some
				all[i].Lots = append(all[i].Lots, TakenLot{l.ID, some, known(l.UnitCost), Look(l.Look)})
			}
		}
		why := LotHasTooFew
		if qty == 0 {
			return
		} else if lot == nil {
			why = LacksStock
		} else if product, isHere := productOf[*lot]; !isHere {
			why = LotNotHere
		} else if product != sales[i].Product {
			why = LotOfAnother
		} else if held > 0 {
			why = LotHeld
		}
		all[i].Backorders = append(all[i].Backorders, Backorder{Qty: qty, Why: why, Named: lot})
	}
	for i, one := range sales {
		was := before[line{one.Ref, sold}]
		its := slices.DeleteFunc(slices.Clone(lacked), func(b stockdb.BackordersOfRow) bool { return b.Ref != one.Ref })
		if fresh[i] = len(was)+len(its) == 0; !fresh[i] {
			if all[i], err = sentAgain(one, was, its); err != nil {
				return nil, err
			}
			continue
		}
		for _, p := range one.Picked {
			take(i, &p.Lot, p.Qty)
		}
	}
	for i, one := range sales {
		if fresh[i] && len(one.Picked) == 0 {
			take(i, nil, one.Qty)
		}
	}
	for i, one := range sales {
		if !fresh[i] {
			continue
		}
		for _, l := range all[i].Lots {
			if err := q.AddSale(ctx, stockdb.AddSaleParams{Lot: l.Lot, Qty: l.Qty, Ref: one.Ref, InHand: len(one.Picked) > 0, Factor: 1, Look: known(string(l.Look)), By: by(tx)}); err != nil {
				return nil, err
			}
		}
		for n := range all[i].Backorders {
			b := &all[i].Backorders[n]
			if b.ID, err = q.AddBackorder(ctx, stockdb.AddBackorderParams{Ref: one.Ref, Product: one.Product, Qty: b.Qty, Why: string(b.Why), Claimed: b.Named, OnBox: one.OnBox, SoldAt: at, By: by(tx)}); err != nil {
				return nil, err
			}
		}
	}
	return all, nil
}

// Doubts says of each line that Take has just taken what else somebody has to know about its lots. It only reads, and asks
// the database once. Sent again it may say something else: who needs the first answer keeps it.
func Doubts(ctx context.Context, tx *db.Tx, soldAt time.Time, sales []Sale, taken []Taken) ([][]Look, error) {
	of, lots, short := make([][]int64, len(sales)), []int64{}, []int64{}
	isShort := func(t Taken) bool {
		return slices.ContainsFunc(t.Backorders, func(b Backorder) bool { return b.Why == LacksStock })
	}
	for i, one := range sales {
		for _, p := range one.Picked {
			of[i] = append(of[i], p.Lot)
		}
		for _, l := range taken[i].Lots {
			of[i] = append(of[i], l.Lot)
		}
		if lots = append(lots, of[i]...); isShort(taken[i]) {
			short = append(short, one.Product)
		}
	}
	rows, err := stockdb.New(tx).LotsOfSale(ctx, stockdb.LotsOfSaleParams{Shop: tx.Actor().Shop, Lots: lots, Products: short,
		SoldAt: pgtype.Timestamptz{Time: soldAt, Valid: true}, Since: pgtype.Timestamptz{Time: soldAt.Add(slowClock), Valid: true}})
	all := make([][]Look, len(sales))
	for i, one := range sales {
		add := func(is bool, look Look) {
			if is && !slices.Contains(all[i], look) {
				all[i] = append(all[i], look)
			}
		}
		for _, l := range rows {
			if l.ProductID != one.Product {
				continue
			}
			isIts, look := slices.Contains(of[i], l.ID), Look(l.Look)
			add(isIts && look != "", look)
			add(isIts && l.IsSince, LotReceivedSince)
			add(isIts && l.HasNoDay, LotDayUnknown)
			add(isShort(taken[i]) && l.Sellable > 0 && look == ExpiredWhenSold, ShortSomeExpired)
			add(isShort(taken[i]) && l.Held > 0, ShortSomeHeld)
		}
	}
	return all, err
}

// sentAgain gives the answer that a line got when it came first, or ErrOtherContent when it was not the same line.
func sentAgain(one Sale, was []stockdb.MovedBeforeRow, lacked []stockdb.BackordersOfRow) (t Taken, err error) {
	left := map[int64]int32{} // by the lot that the seller named, 0 when nobody did: what is not explained yet
	for _, p := range one.Picked {
		left[p.Lot] = p.Qty
	}
	if len(one.Picked) == 0 {
		left[0] = one.Qty
	}
	isOther := false
	for _, m := range was {
		lot := int64(0)
		if m.InHand {
			lot = m.LotID
		}
		left[lot] += m.QtyDelta
		isOther = isOther || m.ProductID != one.Product
		t.Lots = append(t.Lots, TakenLot{m.LotID, -m.QtyDelta, known(m.UnitCost), Look(m.Look)})
	}
	for _, b := range lacked {
		lot := int64(0)
		if b.ClaimedLot != nil {
			lot = *b.ClaimedLot
		}
		left[lot] -= b.Qty
		isOther = isOther || b.ProductID != one.Product || (one.OnBox == nil) != (b.OnBox == "") || one.OnBox != nil && *one.OnBox != b.OnBox
		t.Backorders = append(t.Backorders, Backorder{b.ID, b.Qty, Why(b.Why), b.ClaimedLot})
	}
	for _, qty := range left {
		isOther = isOther || qty != 0
	}
	if isOther {
		return Taken{}, ErrOtherContent
	}
	return t, nil
}
