package stock

import (
	"context"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Unfit is why a lot is not taken for what was sold before it came in, unless a person says that it was that lot. Empty: it may be.
type Unfit string

const (
	UnfitMerged    Unfit = "merged"              // the goods were sold as a product that counts as another one now
	UnfitUndone    Unfit = "undone_by_hand"      // somebody said that it was not this lot, or one that says the same
	UnfitOtherLot  Unfit = "named_other_lot"     // the seller said which lot it was
	UnfitWasHeld   Unfit = "named_lot_was_held"  // the seller said that it was this one, and it was kept apart when the bill came
	UnfitBoxDay    Unfit = "box_day_differs"     // from the last day on the box, as the seller typed it
	UnfitNoDay     Unfit = "lot_day_unknown"     // the seller typed one, and nobody knows that of the lot
	UnfitExpired   Unfit = "expired_before_sale" // on the Thai day of the sale it was over
	UnfitCameAfter Unfit = "received_after_sale" // it came into the shop on a later Thai day
)

// unfit is the first of unfits. Empty: there is none, so it may be that lot.
func unfit(b stockdb.WaitingForRow, l stockdb.LotsToFillRow) Unfit {
	for _, why := range unfits(b, l) {
		return why
	}
	return ""
}

// unfits is the only place that says which lot may be what a backorder was, for what fills by itself and for what a screen tells. Days are
// texts such as 2026-12-31, and the later one is the greater.
func unfits(b stockdb.WaitingForRow, l stockdb.LotsToFillRow) (all []Unfit) {
	// The rest of a lot may come later, and it is another row then.
	isNamed := b.ClaimedLot != nil && *b.ClaimedLot == l.ID
	wasHeld, isItsRest := isNamed && Why(b.Why) == LotHeld, Why(b.Why) == LotHasTooFew && (isNamed || plain(b.ClaimedNo) != "" && plain(b.ClaimedNo) == plain(l.LotNo) && b.ClaimedExpires != "" && b.ClaimedExpires == l.Expires)
	for _, one := range []struct {
		why Unfit
		is  bool
	}{
		{UnfitMerged, b.ProductID != l.ProductID},
		{UnfitUndone, slices.Contains(b.UndoneLots, l.ID) || plain(l.LotNo) != "" && slices.ContainsFunc(b.Undone, func(lot string) bool { return plain(lot) == plain(l.LotNo+"\n"+l.Expires) })},
		{UnfitOtherLot, Why(b.Why) != LacksStock && !isItsRest && !wasHeld},
		{UnfitWasHeld, wasHeld},
		{UnfitBoxDay, b.OnBox != "" && l.Expires != "" && b.OnBox != l.Expires},
		{UnfitNoDay, b.OnBox != "" && l.Expires == ""},
		{UnfitExpired, l.Expires != "" && l.Expires < b.SoldOn},
		{UnfitCameAfter, l.ReceivedOn > b.SoldOn},
	} {
		if one.is {
			all = append(all, one.why)
		}
	}
	return all
}

// fits is for what fills by itself.
func fits(all []Unfit) bool { return len(all) == 0 }

// share gives what waits the lots that may be it, as FillReceived says.
func share(waiting []stockdb.WaitingForRow, lots []stockdb.LotsToFillRow, may func([]Unfit) bool, give func(backorder, lot int64, qty int32)) {
	of, left := map[int64][]stockdb.LotsToFillRow{}, map[int64]int32{} // by product, so that a long receipt is not read again for each
	for _, l := range lots {
		of[l.ProductID], left[l.ID] = append(of[l.ProductID], l), l.Qty
	}
	for _, b := range waiting {
		for _, l := range of[b.ProductID] {
			if some := min(b.Qty, left[l.ID]); some > 0 && may(unfits(b, l)) {
				b.Qty, left[l.ID] = b.Qty-some, left[l.ID]-some
				give(b.ID, l.ID, some)
			}
		}
	}
}

// plain is the number of a lot as SameLots compares it.
func plain(no string) string { return strings.ToLower(strings.ReplaceAll(no, " ", "")) }

// FillReceived takes what bills sold of these products before the goods came in from these lots, as far as they may be it. What was sold first
// comes first, and so does what expires first. Call it in the transaction of Receive, after KeepApart. What it cannot fill goes on waiting, and that is no error.
func (s *Service) FillReceived(ctx context.Context, tx *db.Tx, products []int64, received []Received) error {
	q, shop, ids := stockdb.New(tx), tx.Actor().Shop, []int64{}
	waiting, err := q.WaitingFor(ctx, stockdb.WaitingForParams{Shop: shop, Products: products})
	if err != nil || len(waiting) == 0 {
		return err
	}
	for _, r := range received {
		ids = append(ids, r.Lot)
	}
	lots, err := q.LotsToFill(ctx, stockdb.LotsToFillParams{Shop: shop, Lots: ids})
	if err != nil {
		return err
	}
	fills := stockdb.AddFillsParams{Shop: shop, By: by(tx)}
	share(waiting, lots, fits, func(backorder, lot int64, qty int32) {
		fills.Lots, fills.Backorders, fills.Quantities = append(fills.Lots, lot), append(fills.Backorders, backorder), append(fills.Quantities, qty)
	})
	if len(fills.Lots) == 0 {
		return nil
	}
	return q.AddFills(ctx, fills)
}

// Since is what happened to the backorders of a line of a bill after the sale. It says something about costs: only for who may see them.
type Since struct {
	Qty, Known int32  // what lots filled, and how much of it is of lots with a known cost
	Cost       string // of Known, in satang with up to 6 decimals
	Dropped    int32  // what came back before it had a lot
}

// FilledSince says it of all of these lines in one read. A line without a backorder has no entry.
func FilledSince(ctx context.Context, r db.Reader, refs []string) (map[string]Since, error) {
	rows, err := stockdb.New(r).FilledSince(ctx, stockdb.FilledSinceParams{Shop: r.Actor().Shop, Refs: refs})
	all := make(map[string]Since, len(rows))
	for _, row := range rows {
		all[row.Ref] = Since{row.Qty, row.Known, row.Cost, row.Dropped}
	}
	return all, err
}

// ToKeepApart is how many of each product somebody has to move to the quarantine after these lines of a document brought it in: customers brought it back without a lot before, nobody may
// sell it, and the document counts it as for sale. Each document says no more than it still has for sale after FillReceived, and the next one says the rest. What a voided one said is for the next one
// too. It goes through what happened in its order, so a document says the same whenever it is asked.
func ToKeepApart(ctx context.Context, r db.Reader, refs []string) (map[int64]int64, error) {
	q, shop := stockdb.New(r), r.Actor().Shop
	back, err := q.CameBackApart(ctx, stockdb.CameBackApartParams{Shop: shop, Refs: refs})
	if err != nil || len(back) == 0 {
		return nil, err
	}
	products := []int64{}
	for _, b := range back {
		products = append(products, b.ProductID)
	}
	lots, err := q.LotsCameSince(ctx, stockdb.LotsCameSinceParams{Shop: shop, Products: products, Since: back[0].CreatedAt})
	type said struct {
		lot *stockdb.LotsCameSinceRow
		of  *stockdb.CameBackApartRow
		qty int64
	}
	// It came back before the lot did, and the lot was in the shop by the day of the sale.
	fits := func(l *stockdb.LotsCameSinceRow, b *stockdb.CameBackApartRow) bool {
		return b.ProductID == l.ProductID && !b.CreatedAt.Time.After(l.CreatedAt.Time) && l.ReceivedOn <= b.SoldOn
	}
	// What was sold first is for the fewest documents, so it goes first: whatever came back first, no later one is left with goods that it cannot speak for.
	slices.SortStableFunc(back, func(a, b stockdb.CameBackApartRow) int { return strings.Compare(a.SoldOn, b.SoldOn) })
	all, now := map[int64]int64{}, []said{} // now: what each lot said, until it is voided
	for n := range lots {
		l, isFree := &lots[n], false
		now = slices.DeleteFunc(now, func(s said) bool {
			isOver := s.lot.Voided > 0 && s.lot.Voided < l.Came
			if isOver {
				s.of.Qty, isFree = s.of.Qty+s.qty, true
			}
			return isOver
		})
		for i := 0; isFree && i < len(back); i++ { // the others say as many as before, but of what was sold first, which a later lot may not fit
			for j := range now {
				s, b := now[j], &back[i]
				if some := min(b.Qty, s.qty); some > 0 && b.SoldOn < s.of.SoldOn && fits(s.lot, b) {
					b.Qty, s.of.Qty, now[j].qty = b.Qty-some, s.of.Qty+some, s.qty-some
					now = append(now, said{s.lot, b, some})
				}
			}
		}
		for i := range back {
			b := &back[i]
			if some := min(b.Qty, l.Qty); some > 0 && fits(l, b) {
				b.Qty, l.Qty, now = b.Qty-some, l.Qty-some, append(now, said{l, b, some})
				if slices.Contains(refs, l.Ref) {
					all[l.ProductID] += some
				}
			}
		}
	}
	return all, err
}

// Filled counts what was sold before some goods came in, right after they did.
type Filled struct {
	Closed, StillOpen int64
	Partly            int64 // of StillOpen: some of it was filled then
}

// FilledAtReceipt says it of these lines of a document. others are products that they did not bring in and that count too. It stays the same, whatever moves later.
func FilledAtReceipt(ctx context.Context, r db.Reader, refs []string, others []int64) (Filled, error) {
	n, err := stockdb.New(r).FilledAtReceipt(ctx, stockdb.FilledAtReceiptParams{Shop: r.Actor().Shop, Refs: refs, Others: others})
	return Filled(n), err
}
