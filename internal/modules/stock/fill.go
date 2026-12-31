package stock

import (
	"context"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Unfit is why a lot is not taken for what was sold before it came in, unless a person says that it was that lot. Empty: it may be.
type Unfit string

const (
	UnfitMerged    Unfit = "merged"              // the goods were sold as a product that counts as another one now
	UnfitOtherLot  Unfit = "named_other_lot"     // the seller said which lot it was
	UnfitBoxDay    Unfit = "box_day_differs"     // from the last day on the box, as the seller typed it
	UnfitNoDay     Unfit = "lot_day_unknown"     // the seller typed one, and nobody knows that of the lot
	UnfitExpired   Unfit = "expired_before_sale" // on the Thai day of the sale it was over
	UnfitCameAfter Unfit = "received_after_sale" // it came into the shop on a later Thai day
)

// unfit is the only place that says which lot may be what a backorder was, for what fills by itself and for what a screen tells. Days are
// texts such as 2026-12-31, and the later one is the greater.
func unfit(b stockdb.WaitingForRow, l stockdb.LotsToFillRow) Unfit {
	// The rest of a lot may come later, and it is another row then.
	isItsRest := Why(b.Why) == LotHasTooFew && (b.ClaimedLot != nil && *b.ClaimedLot == l.ID || plain(b.ClaimedNo) != "" && plain(b.ClaimedNo) == plain(l.LotNo) && b.ClaimedExpires != "" && b.ClaimedExpires == l.Expires)
	switch {
	case b.ProductID != l.ProductID:
		return UnfitMerged
	case Why(b.Why) != LacksStock && !isItsRest:
		return UnfitOtherLot
	case b.OnBox != "" && l.Expires == "":
		return UnfitNoDay
	case b.OnBox != "" && b.OnBox != l.Expires:
		return UnfitBoxDay
	case l.Expires != "" && l.Expires < b.SoldOn:
		return UnfitExpired
	case l.ReceivedOn > b.SoldOn:
		return UnfitCameAfter
	}
	return ""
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
	of := map[int64][]*stockdb.LotsToFillRow{} // by product, so that a long receipt is not read again for each
	for i := range lots {
		of[lots[i].ProductID] = append(of[lots[i].ProductID], &lots[i])
	}
	fills := stockdb.AddFillsParams{Shop: shop, By: by(tx)}
	for _, b := range waiting {
		for _, l := range of[b.ProductID] {
			if some := min(b.Qty, l.Qty); some > 0 && unfit(b, *l) == "" {
				b.Qty, l.Qty = b.Qty-some, l.Qty-some
				fills.Lots, fills.Backorders, fills.Quantities = append(fills.Lots, l.ID), append(fills.Backorders, b.ID), append(fills.Quantities, some)
			}
		}
	}
	if len(fills.Lots) == 0 {
		return nil
	}
	return q.AddFills(ctx, fills)
}

// ApartBefore is how many of each product customers brought back without a lot before these lines of a document brought it in, and nobody may sell. The document counts them as for sale.
// Only the first document since then has them.
func ApartBefore(ctx context.Context, r db.Reader, refs []string) (map[int64]int32, error) {
	rows, err := stockdb.New(r).ApartBefore(ctx, stockdb.ApartBeforeParams{Shop: r.Actor().Shop, Refs: refs})
	all := map[int64]int32{}
	for _, row := range rows {
		all[row.ProductID] = row.Qty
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

// SoldBefore says how many of what these lines brought in were sold before that, by Receipt.Ref. A line without any has no entry.
func SoldBefore(ctx context.Context, r db.Reader, refs []string) (map[string]int32, error) {
	rows, err := stockdb.New(r).SoldBefore(ctx, stockdb.SoldBeforeParams{Shop: r.Actor().Shop, Refs: refs})
	all := map[string]int32{}
	for _, row := range rows {
		all[row.Ref] = row.Qty
	}
	return all, err
}
