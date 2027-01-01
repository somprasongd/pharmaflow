package stock

import (
	"context"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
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
		{UnfitOtherLot, Why(b.Why) != LacksStock && !isItsRest && !wasHeld && (!isNamed || Why(b.Why) != LotOfAnother)}, // since then the two count as one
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

// waitingFor is what still waits of these products, and of those that count as one of them now.
func waitingFor(ctx context.Context, r db.Reader, products []int64, merged []catalog.Merged) ([]stockdb.WaitingForRow, error) {
	in := stockdb.WaitingForParams{Shop: r.Actor().Shop, Products: slices.Compact(slices.Sorted(slices.Values(products)))}
	in.Mains, in.Factors = slices.Clone(in.Products), slices.Repeat([]int32{1}, len(in.Products))
	for _, m := range merged {
		in.Products, in.Mains, in.Factors = append(in.Products, m.Product), append(in.Mains, m.Into), append(in.Factors, m.Factor)
	}
	return stockdb.New(r).WaitingFor(ctx, in)
}

// canFill is how many of what waits are in qty of a lot. What is left of less than one of them fills nothing.
func canFill(b stockdb.WaitingForRow, lot int64, qty int32) int32 {
	if slices.Contains(b.NotBy, lot) {
		return 0
	}
	return qty / b.Factor
}

// share gives what waits the lots that may be it, as FillReceived says. qty is of what waits.
func share(waiting []stockdb.WaitingForRow, lots []stockdb.LotsToFillRow, may func([]Unfit) bool, give func(b stockdb.WaitingForRow, lot int64, qty int32)) {
	of, left := map[int64][]stockdb.LotsToFillRow{}, map[int64]int32{} // by product, so that a long receipt is not read again for each
	for _, l := range lots {
		of[l.ProductID], left[l.ID] = append(of[l.ProductID], l), l.Qty
	}
	for _, b := range waiting {
		for _, l := range of[b.ProductID] {
			if some := min(b.Qty, canFill(b, l.ID, left[l.ID])); some > 0 && may(unfits(b, l)) {
				b.Qty, left[l.ID] = b.Qty-some, left[l.ID]-some*b.Factor
				give(b, l.ID, some)
			}
		}
	}
}

// plain is the number of a lot as SameLots compares it.
func plain(no string) string { return strings.ToLower(strings.ReplaceAll(no, " ", "")) }

// LockToFill is Lock for who brings these products in, or says what was sold of what came in: also of those that count as one of them now, which nobody splits until the transaction ends.
// The catalog comes before the stock, as for a bill, and all of the stock at once, so that two never wait for each other.
func LockToFill(ctx context.Context, tx *db.Tx, products []int64) ([]catalog.Merged, error) {
	merged, err := catalog.KeepMerged(ctx, tx, products)
	if err != nil {
		return nil, err
	}
	all := slices.Clone(products)
	for _, m := range merged {
		all = append(all, m.Product)
	}
	return merged, Lock(ctx, tx, all)
}

// FillReceived takes what bills sold of these products before the goods came in from these lots, as far as they may be it. What was sold first
// comes first, and so does what expires first. Call it in the transaction of Receive, after KeepApart. merged: from LockToFill, before Receive. What it cannot fill goes on waiting, and that is no error.
func (s *Service) FillReceived(ctx context.Context, tx *db.Tx, products []int64, received []Received, merged ...catalog.Merged) error {
	q, shop, ids := stockdb.New(tx), tx.Actor().Shop, []int64{}
	waiting, err := waitingFor(ctx, tx, products, merged)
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
	share(waiting, lots, fits, func(b stockdb.WaitingForRow, lot int64, qty int32) {
		fills.Lots, fills.Backorders, fills.Quantities, fills.Factors = append(fills.Lots, lot), append(fills.Backorders, b.ID), append(fills.Quantities, qty), append(fills.Factors, b.Factor)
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

// ToKeepApart is how many of each of these products somebody has to move to the quarantine because of these: lines of a document that brought some of it in, or requests of people who said that a lot was what
// had been sold before (stock.backorder_fill). Of a line it is what its lot said whenever. Customers had brought it back without a lot by then, nobody may sell it, and the stock counts it as for sale. Each says no more than the lot still has for sale right then, and nothing that
// another one said. The next one says the rest, and what a voided one said, without what stays apart in the receipt that came in its place: sources tells which that is. It goes through what happened in its order, so it is the same whenever it is asked.
func ToKeepApart(ctx context.Context, r db.Reader, products []int64, refs []string, sources Sources) (map[int64]int64, error) {
	q, shop := stockdb.New(r), r.Actor().Shop
	ever, err := catalog.EverMergedInto(ctx, r, products)
	if err != nil {
		return nil, err
	}
	ask := stockdb.CameBackApartParams{Shop: shop, Products: slices.Compact(slices.Sorted(slices.Values(products)))}
	ask.Mains, ask.Factors = slices.Clone(ask.Products), slices.Repeat([]int32{1}, len(ask.Products))
	ask.Sinces, ask.Untils = make([]pgtype.Timestamptz, len(ask.Products)), make([]pgtype.Timestamptz, len(ask.Products))
	for _, m := range ever {
		until := pgtype.Timestamptz{}
		if m.Until != nil {
			until = pgtype.Timestamptz{Time: *m.Until, Valid: true}
		}
		ask.Products, ask.Mains, ask.Factors = append(ask.Products, m.Product), append(ask.Mains, m.Into), append(ask.Factors, m.Factor)
		ask.Sinces, ask.Untils = append(ask.Sinces, pgtype.Timestamptz{Time: m.Since, Valid: true}), append(ask.Untils, until)
	}
	back, err := q.CameBackApart(ctx, ask)
	if err != nil || len(back) == 0 {
		return nil, err
	}
	lots, err := q.LotsCameSince(ctx, stockdb.LotsCameSinceParams{Shop: shop, Products: products, Since: back[0].CreatedAt})
	if err != nil {
		return nil, err
	}
	lines, from := []int64{}, map[Place]Source{}
	for _, l := range lots {
		if l.Kept > 0 {
			lines = append(lines, receiptLine(l.Ref))
		}
	}
	if len(lines) > 0 && sources != nil {
		if from, err = sources(ctx, r, lines); err != nil {
			return nil, err
		}
	}
	type said struct {
		lot *stockdb.LotsCameSinceRow
		of  *stockdb.CameBackApartRow
		qty int64
	}
	// It came back before the lot did, and was of the product of the lot then.
	isBefore := func(l *stockdb.LotsCameSinceRow, b *stockdb.CameBackApartRow) bool {
		at := l.CreatedAt.Time
		return b.ProductID == l.ProductID && !b.CreatedAt.Time.After(at) && (!b.Since.Valid || !b.Since.Time.After(at)) && (!b.Until.Valid || !b.Until.Time.Before(at))
	}
	// And the lot was in the shop by the day of the sale.
	fits := func(l *stockdb.LotsCameSinceRow, b *stockdb.CameBackApartRow) bool {
		return isBefore(l, b) && l.ReceivedOn <= b.SoldOn
	}
	// What was sold first is for the fewest documents, so it goes first: whatever came back first, no later one is left with goods that it cannot speak for.
	slices.SortStableFunc(back, func(a, b stockdb.CameBackApartRow) int { return strings.Compare(a.SoldOn, b.SoldOn) })
	all, now := map[int64]int64{}, []said{} // now: what each lot said, until it is voided
	// By the lots of a product in one receipt, as nobody is told of which one to move it: how many of what they said are apart already, less those that people had moved before they said anything. After they are voided: how many of them were.
	moved, with := map[int64]int64{}, map[int64]int64{} // with: that of a lot
	for n := range lots {
		l, isFree, told, sum := &lots[n], false, map[int64]int64{}, map[int64]int64{} // told: by lot, before this. sum: by its receipt
		with[l.LotID] = l.CameWith
		for _, s := range now {
			told[s.lot.LotID], sum[s.lot.CameWith] = told[s.lot.LotID]+s.qty, sum[s.lot.CameWith]+s.qty
		}
		now = slices.DeleteFunc(now, func(s said) bool {
			isVoided := s.lot.Voided > 0 && s.lot.Voided < l.Came
			isOver := isVoided || s.lot.Undone > 0 && s.lot.Undone < l.Came
			if isOver {
				s.of.Qty, isFree = s.of.Qty+s.qty, true
			}
			if its := s.lot.CameWith; isVoided && sum[its] > 0 {
				moved[its], sum[its] = max(0, min(sum[its], moved[its]+s.lot.MovedAtVoid)), 0
			} else if isOver {
				told[s.lot.LotID], sum[its] = told[s.lot.LotID]-s.qty, max(0, sum[its]-s.qty)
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
		if sum[l.CameWith] == 0 {
			moved[l.CameWith] = -l.Moved
		}
		for j := n; j < len(lots) && l.LotID == l.CameWith && len(l.Fills) == 0; j++ { // the first of a receipt: what stays apart of all of its lots goes before what any of them has for sale
			o := &lots[j]
			if o.CameWith != l.CameWith || o.Kept == 0 || len(o.Fills) > 0 {
				continue
			}
			for _, part := range []Status{Quarantined, ToDestroy} { // a lot that has nothing of it has no source
				for _, lot := range from[Place{receiptLine(o.Ref), part}].Lots {
					was := with[lot]
					for i := len(back) - 1; i >= 0; i-- { // what was sold last is what a receipt said most likely
						b := &back[i]
						if some := min(b.Qty, o.Kept, moved[was]); some > 0 && isBefore(o, b) {
							b.Qty, o.Kept, moved[was], moved[l.CameWith], now = b.Qty-some, o.Kept-some, moved[was]-some, moved[l.CameWith]+some, append(now, said{o, b, some})
						}
					}
				}
			}
		}
		l.Qty -= max(0, min(told[l.LotID], sum[l.CameWith]-moved[l.CameWith]-l.Moved)) // nobody has moved that yet
		for i := range back {
			b := &back[i]
			if some := min(b.Qty, l.Qty); some > 0 && fits(l, b) {
				b.Qty, l.Qty, now = b.Qty-some, l.Qty-some, append(now, said{l, b, some})
				if l.Undone == 0 && slices.ContainsFunc(append(l.Fills, l.Ref), func(ref string) bool { return slices.Contains(refs, ref) }) {
					all[l.ProductID] += some
				}
			}
		}
	}
	return all, nil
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
