package stock

import (
	"context"
	"crypto/sha256"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var (
	errNothingToFill = problem.New(problem.Conflict, "nothing_to_fill", "ไม่มีรายการที่ปิดด้วยใบนี้ได้แล้ว อาจมีคนทำไปก่อน หรือของในใบนี้ไม่เหลือแล้ว ยังไม่ได้บันทึก")
	errFillReused    = problem.New(problem.Conflict, "request_reused", "คำขอนี้ซ้ำกับงานอื่น ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วลองอีกครั้ง")
	errFillOfOther   = problem.New(problem.Conflict, "asked_before", "คำขอนี้เลิกใช้แล้ว เพราะมีคนอื่นใช้เครื่องต่อ ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วกดอีกครั้ง")
)

const (
	// lateAtOnce is how many backorders one request fills.
	lateAtOnce = 200
	// mostLateFills: each fill uses up a backorder or a lot, and a receipt has 200 lines.
	mostLateFills = lateAtOnce + 200
)

// Came is what a document brought in.
type Came struct{ Products, Lots []int64 }

// Late is what was sold on a day before these goods came in, and nothing else speaks against them.
type Late struct {
	Lines, Partly, Later int32 // Partly is of Lines, which are for one request. Later is for the next ones

	fills stockdb.AddLateFillsParams // without its events
}

// LateFor says what FillLate would fill now. Reading it locks nothing.
func LateFor(ctx context.Context, r db.Reader, came Came) (out Late, err error) {
	merged, err := catalog.MergedInto(ctx, r, came.Products)
	if err != nil {
		return out, err
	}
	return lateFor(ctx, r, came, merged)
}

// lateFor is LateFor with what counts as one of these products.
func lateFor(ctx context.Context, r db.Reader, came Came, merged []catalog.Merged) (out Late, err error) {
	q, shop := stockdb.New(r), r.Actor().Shop
	waiting, err := waitingFor(ctx, r, came.Products, merged)
	if err != nil || len(waiting) == 0 {
		return out, err
	}
	units, err := catalog.UnitsOf(ctx, r, came.Products)
	if err != nil {
		return out, err
	}
	lots, err := q.LotsToFill(ctx, stockdb.LotsToFillParams{Shop: shop, Lots: came.Lots})
	if err != nil {
		return out, err
	}
	lots = slices.DeleteFunc(lots, func(l stockdb.LotsToFillRow) bool {
		return slices.ContainsFunc(units, func(u catalog.Unit) bool { return u.Product == l.ProductID && u.Main != nil })
	})
	given, lacks := int64(0), map[int64]int32{}
	for _, b := range waiting {
		lacks[b.ID] = b.Qty
	}
	share(waiting, lots, func(all []Unfit) bool { return len(all) == 1 && all[0] == UnfitCameAfter }, func(b stockdb.WaitingForRow, lot int64, qty int32) {
		backorder := b.ID
		if isNext := backorder != given; isNext && out.Lines == lateAtOnce {
			given = backorder
			out.Later++
			return
		} else if isNext {
			given = backorder
			out.Lines++
			out.Partly++ // until it has all
		} else if out.Later > 0 {
			return
		}
		if lacks[backorder] -= qty; lacks[backorder] == 0 {
			out.Partly--
		}
		out.fills.Backorders, out.fills.Lots, out.fills.Quantities, out.fills.Factors = append(out.fills.Backorders, backorder), append(out.fills.Lots, lot), append(out.fills.Quantities, qty), append(out.fills.Factors, b.Factor)
	})
	return out, nil
}

// lateEvents are the numbers of the fills of one request. They come from its own number, so the same request has the same ones.
func lateEvents(key [16]byte, n int) []pgtype.UUID {
	all := make([]pgtype.UUID, n)
	for i := range all {
		sum := sha256.Sum256(fmt.Appendf(nil, "stock.late_fill %x %d", key, i))
		copy(all[i].Bytes[:], sum[:])
		all[i].Bytes[6], all[i].Bytes[8], all[i].Valid = all[i].Bytes[6]&0x0f|0x80, all[i].Bytes[8]&0x3f|0x80, true // version 8: made by a rule of its own
	}
	return all
}

// LateFilled is the answer that a request got before, however much moved since. is: it was recorded. An error when somebody undid some of it: to say that it is filled would not be true.
func LateFilled(ctx context.Context, r db.Reader, key [16]byte, came Came) (out Filled, is bool, err error) {
	q, shop := stockdb.New(r), r.Actor().Shop
	rows, err := q.FilledByEvents(ctx, stockdb.FilledByEventsParams{Shop: shop, Events: lateEvents(key, mostLateFills)})
	if err != nil || len(rows) == 0 {
		return out, false, err
	}
	refs := []string{}
	for _, f := range rows {
		if !slices.Contains(came.Lots, f.LotID) {
			return out, false, errFillReused
		}
		refs = append(refs, fillRef(f.ID))
	}
	if undone, err := q.TakenOutAgain(ctx, stockdb.TakenOutAgainParams{Shop: shop, Refs: refs}); err != nil {
		return out, false, err
	} else if undone.Lines > 0 {
		return out, true, problem.New(problem.Conflict, "fill_undone", fmt.Sprintf("คำขอนี้บันทึกไปแล้ว แต่มีคนถอนออก %d รายการในภายหลัง ในนั้นตอนนี้ยังค้าง %d รายการ ไม่ได้ปิดซ้ำ", undone.Lines, undone.Waits))
	}
	merged, err := catalog.MergedInto(ctx, r, came.Products)
	if err != nil {
		return out, true, err
	}
	others := slices.Clone(came.Products)
	for _, m := range merged {
		others = append(others, m.Product)
	}
	n, err := q.FilledAtReceipt(ctx, stockdb.FilledAtReceiptParams{Shop: shop, Refs: refs, Others: others, At: rows[len(rows)-1].CreatedAt})
	return Filled(n), true, err
}

// LateToKeepApart is ToKeepApart for what this request filled.
func LateToKeepApart(ctx context.Context, r db.Reader, key [16]byte, came Came, sources Sources) (map[int64]int64, error) {
	rows, err := stockdb.New(r).FilledByEvents(ctx, stockdb.FilledByEventsParams{Shop: r.Actor().Shop, Events: lateEvents(key, mostLateFills)})
	refs := []string{}
	for _, f := range rows {
		refs = append(refs, fillRef(f.ID))
	}
	if err != nil {
		return nil, err
	}
	return ToKeepApart(ctx, r, came.Products, refs, sources)
}

// fillRef is what the movement of a row of stock.backorder_fill is filled by.
func fillRef(id int64) string { return fmt.Sprintf("stock.backorder_fill:%d", id) }

// FillLate fills what LateFor says, for who knows that the goods were here before they were sold. It is recorded as what somebody chose by hand.
// asked is who pressed the button. Ask LateFilled first, with the document locked. Locks: the products in the catalog, their stock, and then the lots.
func (s *Service) FillLate(ctx context.Context, tx *db.Tx, key [16]byte, asked int64, came Came) (out Filled, err error) {
	if asked != tx.Actor().Staff { // who works here now sends again what somebody else asked for
		return out, errFillOfOther
	}
	if _, err := catalog.KeepUnits(ctx, tx, came.Products); err != nil { // nobody merges one now
		return out, err
	}
	merged, err := LockToFill(ctx, tx, came.Products)
	if err != nil {
		return out, err
	}
	q := stockdb.New(tx)
	if err := q.LockLots(ctx, stockdb.LockLotsParams{Shop: tx.Actor().Shop, Lots: came.Lots}); err != nil { // nobody changes a last day now
		return out, err
	}
	late, err := lateFor(ctx, tx, came, merged)
	if err != nil {
		return out, err
	} else if late.Lines == 0 {
		return out, errNothingToFill
	}
	late.fills.Events, late.fills.By = lateEvents(key, len(late.fills.Lots)), by(tx)
	if made, err := q.AddLateFills(ctx, late.fills); err != nil {
		return out, err
	} else if len(made) < len(late.fills.Lots) { // for another document, at the same moment
		return out, errFillReused
	}
	out, _, err = LateFilled(ctx, tx, key, came)
	return out, err
}
