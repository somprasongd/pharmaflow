package stock

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const (
	waits  = "select concat_ws(' ', backorder_id, qty) from stock.backorder_left where qty > 0 order by backorder_id"
	filled = "select concat_ws(' ', ref, lot_id, qty_delta, filled_by, in_hand, created_by, look) from stock.stock_movement where backorder_id is not null order by backorder_id, lot_id"
)

func TestUnfit(t *testing.T) {
	sale := stockdb.WaitingForRow{ProductID: 1, Qty: 1, Why: string(LacksStock), SoldOn: "2026-03-10"}
	lot := stockdb.LotsToFillRow{ID: 9, ProductID: 1, LotNo: "Made Up-1", Expires: "2026-12-31", ReceivedOn: "2026-03-10", Qty: 1}
	named := func(why Why, no, expires string) func(*stockdb.WaitingForRow, *stockdb.LotsToFillRow) {
		return func(b *stockdb.WaitingForRow, _ *stockdb.LotsToFillRow) {
			b.Why, b.ClaimedLot, b.ClaimedNo, b.ClaimedExpires = string(why), new(int64(8)), no, expires
		}
	}
	for _, one := range []struct {
		what   string
		change func(b *stockdb.WaitingForRow, l *stockdb.LotsToFillRow)
		want   Unfit
	}{
		{"S15 nothing says no", func(*stockdb.WaitingForRow, *stockdb.LotsToFillRow) {}, ""},
		{"S17 the day on the box", func(b *stockdb.WaitingForRow, _ *stockdb.LotsToFillRow) { b.OnBox = "2026-12-31" }, ""},
		{"S17 another day on the box", func(b *stockdb.WaitingForRow, _ *stockdb.LotsToFillRow) { b.OnBox = "2026-12-30" }, UnfitBoxDay},
		{"S17 a day on the box, and none of the lot", func(b *stockdb.WaitingForRow, l *stockdb.LotsToFillRow) { b.OnBox, l.Expires = "2026-12-31", "" }, UnfitNoDay},
		{"S17 no day at all", func(_ *stockdb.WaitingForRow, l *stockdb.LotsToFillRow) { l.Expires = "" }, ""},
		{"S18 over the day before", func(_ *stockdb.WaitingForRow, l *stockdb.LotsToFillRow) { l.Expires = "2026-03-09" }, UnfitExpired},
		{"S18 its last day", func(_ *stockdb.WaitingForRow, l *stockdb.LotsToFillRow) { l.Expires = "2026-03-10" }, ""},
		{"S19 the rest of that lot", named(LotHasTooFew, "MADE UP - 1", "2026-12-31"), ""},
		{"S19 that very lot", func(b *stockdb.WaitingForRow, _ *stockdb.LotsToFillRow) {
			b.Why, b.ClaimedLot = string(LotHasTooFew), new(int64(9))
		}, ""},
		{"S19 another day", named(LotHasTooFew, "made up-1", "2026-12-30"), UnfitOtherLot},
		{"S19 nobody knows its number", named(LotHasTooFew, "", "2026-12-31"), UnfitOtherLot},
		{"S19 nor its day", func(b *stockdb.WaitingForRow, l *stockdb.LotsToFillRow) {
			named(LotHasTooFew, "Made Up-1", "")(b, l)
			l.Expires = ""
		}, UnfitOtherLot},
		{"S19 kept apart", named(LotHeld, "Made Up-1", "2026-12-31"), UnfitOtherLot},
		{"S38 that very lot, which was kept apart", func(b *stockdb.WaitingForRow, _ *stockdb.LotsToFillRow) {
			b.Why, b.ClaimedLot = string(LotHeld), new(int64(9))
		}, UnfitWasHeld},
		{"S19 not here", named(LotNotHere, "", ""), UnfitOtherLot},
		{"S20 the day after", func(_ *stockdb.WaitingForRow, l *stockdb.LotsToFillRow) { l.ReceivedOn = "2026-03-11" }, UnfitCameAfter},
		{"S80 somebody undid it", func(b *stockdb.WaitingForRow, _ *stockdb.LotsToFillRow) {
			b.Undone = []string{"other\n", "MADE UP-1\n2026-12-31"}
		}, UnfitUndone},
		{"S80 another day, and another number", func(b *stockdb.WaitingForRow, _ *stockdb.LotsToFillRow) {
			b.Undone = []string{"Made Up-1\n2026-12-30", "\n2026-12-31"}
		}, ""},
		{"S21 of another product", func(_ *stockdb.WaitingForRow, l *stockdb.LotsToFillRow) { l.ProductID = 2 }, UnfitMerged},
	} {
		b, l := sale, lot
		one.change(&b, &l)
		equal(t, "BUY-04/"+one.what, string(unfit(b, l)), string(one.want))
	}
}

// comes is a receipt that is confirmed: what is received, and then fills.
func (s *Service) comes(t *testing.T, all ...Receipt) {
	t.Helper()
	products := []int64{}
	for _, one := range all {
		products = append(products, one.Product)
	}
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		lots, err := s.Receive(ctx, tx, all)
		if err != nil {
			return err
		}
		return s.FillReceived(ctx, tx, products, lots)
	}); err != nil {
		t.Fatal(err)
	}
}

func on(r Receipt, day string) Receipt { r.On = &day; return r }

// soldOn is a moment of the day before in UTC.
func (s *Service) soldOn(t *testing.T, thaiDay string, all ...Sale) string {
	t.Helper()
	at, err := time.Parse(time.RFC3339, thaiDay+"T00:30:00+07:00")
	if err != nil {
		t.Fatal(err)
	}
	return s.takeAt(t, owner, at, all...)
}

func TestFillReceived(t *testing.T) {
	s, pool := setup(t)
	s.soldOn(t, "2026-03-12", out(1, 1, 3))
	s.soldOn(t, "2026-03-10", out(2, 1, 4), out(3, 2, 2))
	s.comes(t, on(in(1, 1, 2, nil), "2026-03-10"), on(in(2, 1, 3, new("2099-02-01")), "2026-03-10"), on(in(3, 1, 1, new("2099-01-01")), "2026-03-10"))
	equal(t, "BUY-04/S15 BUY-04/S16 the first sale from three lots", rows(t, pool, filled), "sale.sale_line:1 1 -2 purchase.goods_receipt_line:1 f 1, sale.sale_line:2 2 -3 purchase.goods_receipt_line:2 f 1, sale.sale_line:2 3 -1 purchase.goods_receipt_line:3 f 1")
	equal(t, "BUY-04/S15 the rest waits, and another product", rows(t, pool, waits)+"|"+has(t, pool), "1 1, 3 2|")
	s.comes(t, on(in(4, 1, 5, nil), "2026-03-13"))
	equal(t, "BUY-04/S20 it came the day after", rows(t, pool, waits)+"|"+has(t, pool), "1 1, 3 2|4 sellable 5")
	s.comes(t, on(in(5, 1, 5, nil), "2026-03-12"))
	equal(t, "BUY-04/S20 BUY-04/S15 the same Thai day, and the rest of the lot stays", rows(t, pool, waits)+"|"+has(t, pool), "3 2|4 sellable 5, 5 sellable 4")
	s.comes(t, in(6, 2, 2, nil))
	equal(t, "BUY-04/S20 nobody knows when it came: today", rows(t, pool, waits), "3 2")
	s.comes(t, on(in(7, 2, 9, new("2026-03-09")), "2026-03-01"), on(in(8, 2, 1, new("2026-03-10")), "2026-03-01"))
	equal(t, "BUY-04/S18 what was over is not taken, and what is over since says so", rows(t, pool, filled+" offset 4"), "sale.sale_line:3 8 -1 purchase.goods_receipt_line:8 f 1 expired_since")
	equal(t, "BUY-04/S20 what the lot keeps", rows(t, pool, "select coalesce(received_on::text, 'null') from stock.lot where id in (5, 6) order by id"), "2026-03-12, null")
}

func TestFillWhatTheSellerNamed(t *testing.T) {
	s, pool := setup(t)
	rest := on(in(1, 1, 1, new("2099-01-31")), "2026-03-01")
	rest.LotNo = new("MADE-UP 1")
	s.stocked(t, rest)
	onBox := out(2, 1, 1)
	onBox.OnBox = new("2099-05-31")
	equal(t, "one lot has too few, and one is not here", s.soldOn(t, "2026-03-10", picked(out(1, 1, 5), 1, 3, 99, 2), onBox), "[{sale.sale_line:1 1 1}] short [{sale.sale_line:1 2 lot_short 1} {sale.sale_line:1 2 lot_not_here 99} {sale.sale_line:2 1}]")
	rest.Ref, rest.Qty, rest.LotNo = "purchase.goods_receipt_line:2", 9, new("made-up1")
	s.comes(t, rest)
	equal(t, "BUY-04/S19 BUY-04/S17 only the rest of the lot that they named", rows(t, pool, waits)+"|"+has(t, pool), "2 2, 3 1|2 sellable 7")
	s.comes(t, on(in(3, 1, 9, nil), "2026-03-01"), on(in(4, 1, 9, new("2099-05-31")), "2026-03-01"))
	equal(t, "BUY-04/S17 the day on the box", rows(t, pool, waits)+"|"+has(t, pool), "2 2|2 sellable 7, 3 sellable 9, 4 sellable 8")
}

// What was sold right after a receipt, or came back, does not change what it did.
func TestFilledAtReceipt(t *testing.T) {
	s, pool := setup(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 2), out(2, 1, 3), out(3, 1, 4), out(4, 2, 1))
	counts := func(line int, others ...int64) (said string) {
		t.Helper()
		if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			n, err := FilledAtReceipt(ctx, r, []string{in(line, 1, 1, nil).Ref}, others)
			said = fmt.Sprint(n)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return said
	}
	s.comes(t, on(in(1, 1, 3, nil), "2026-03-01"))
	const first = "{1 2 1}"
	equal(t, "BUY-04/S22 closed, still open, partly", counts(1), first)
	equal(t, "BUY-04/S21 and of a product that is merged into it", counts(1, 2), "{1 3 1}")
	s.comes(t, on(in(2, 1, 2, nil), "2026-03-01"))
	s.allBack(t)
	s.soldOn(t, "2026-03-10", out(5, 1, 9))
	equal(t, "BUY-04/S22 the same later", counts(1), first)
	equal(t, "BUY-04/S22 of the second", counts(2), "{1 1 0}")
	equal(t, "what waits now", rows(t, pool, waits), "4 1, 5 9")
}

// allBack is a customer who brings back the 4 that wait of backorder 3.
func (s *Service) allBack(t *testing.T) {
	t.Helper()
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.TakeBack(ctx, tx, "sale.made_up:1", nil, []Unfilled{{out(3, 1, 4).Ref, 4, 0}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
