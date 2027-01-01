package stock

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Made up, after twoUnits: one of product 2 is so many of product 1.
const (
	intoUnit = "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select 1, 2, 1, id, factor, 1 from catalog.product_unit where product_id = 1 and factor = %d"
	splitAll = "update catalog.product_merge set undone_at = now(), undone_by = 1 where undone_at is null"
	factors  = "select concat_ws(' ', backorder_id, lot_id, qty_delta, backorder_factor, type) from stock.stock_movement where backorder_id is not null order by id"
)

func twoUnits(t *testing.T) (*Service, *pgxpool.Pool, map[TookFrom]int32) {
	t.Helper()
	s, pool, back := mistaken(t)
	run(t, pool, "insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'แผงสมมติ', 10, false), (1, 1, 'กล่องสมมติ', 4, false)")
	return s, pool, back
}

// confirms is what a receipt does to the stock, and how many it says that it closed, left and filled partly.
func (s *Service) confirms(t *testing.T, all ...Receipt) string {
	t.Helper()
	said, products, refs := "", []int64{}, []string{}
	for _, r := range all {
		products, refs = append(products, r.Product), append(refs, r.Ref)
	}
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		merged, err := LockToFill(ctx, tx, products)
		if err != nil {
			return err
		}
		lots, err := s.Receive(ctx, tx, all)
		if err != nil {
			return err
		} else if err := s.FillReceived(ctx, tx, products, lots, merged...); err != nil {
			return err
		}
		n, err := FilledAtReceipt(ctx, tx, refs, nil)
		said = fmt.Sprint(n.Closed, " closed ", n.Partly, " partly")
		return err
	}); err != nil {
		return err.Error()
	}
	return said
}

// mains is what waits as the product that it counts as.
func mains(page stockapi.BackorderPage) string {
	all := []string{}
	for _, b := range page.Backorders {
		if b.Main != nil {
			all = append(all, fmt.Sprint(b.Id, " ", b.BaseUnit, " ", b.Main.TradeName, " ", b.Main.Qty, " ", b.Main.BaseUnit))
		}
	}
	return strings.Join(all, ", ")
}

func TestReceiptFillsWhatIsMerged(t *testing.T) {
	s, pool, _ := twoUnits(t)
	s.soldOn(t, "2026-03-10", out(1, 2, 5))
	s.soldOn(t, "2026-03-11", out(2, 1, 4))
	s.soldOn(t, "2026-03-12", out(3, 2, 2))
	kept := rows(t, pool, "select b::text from stock.backorder b order by id")
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	got, page := s.listed(t, owner, stockapi.ListBackordersParams{})
	equal(t, "BUY-04/S33 BUY-04/S51 before any of it came", got+"|"+mains(page), "1 merged 5, 2 not_received 4, 3 merged 2|1 ชิ้นสมมติ Made-up A 50 เม็ดสมมติ, 3 ชิ้นสมมติ Made-up A 20 เม็ดสมมติ")
	equal(t, "BUY-04/S49 BUY-04/S21 what was sold first, and the rest of 37 for its own", s.confirms(t, on(in(1, 1, 37, nil), "2026-03-01")), "1 closed 1 partly")
	equal(t, "BUY-04/S49 so many of the lot, and 3 are less than one", rows(t, pool, factors)+"|"+rows(t, pool, waits)+"|"+has(t, pool), "1 1 -30 10 sale, 2 1 -4 1 sale|1 2, 3 2|1 sellable 3")
	equal(t, "BUY-04/S49 what was sold stays", rows(t, pool, "select b::text from stock.backorder b order by id"), kept)
	got, _ = s.listed(t, owner, stockapi.ListBackordersParams{})
	equal(t, "BUY-04/S51 there is some, and too few for one", got+"|"+s.toChoose(t, owner, 1)+"|"+s.chooses(t, owner, 9, 1, 1, 1), "1 not_enough 2, 3 not_enough 2|1 not_enough 2|not_enough 0")

	// Two lots, and then the two are split.
	equal(t, "BUY-04/S49 one from each of two lots", s.confirms(t, on(in(2, 1, 19, new("2099-01-01")), "2026-03-01"), on(in(3, 1, 12, nil), "2026-03-01")), "1 closed 0 partly")
	equal(t, "BUY-04/S49", rows(t, pool, waits)+"|"+has(t, pool), "3 2|1 sellable 3, 2 sellable 9, 3 sellable 2")
	run(t, pool, splitAll)
	equal(t, "BUY-04/S50 not for what was split", s.confirms(t, on(in(4, 1, 50, nil), "2026-03-01"))+"|"+rows(t, pool, waits), "0 closed 0 partly|3 2")
	got, page = s.listed(t, owner, stockapi.ListBackordersParams{})
	equal(t, "BUY-04/S50 what waits is of its own again", got+"|"+mains(page)+"|"+s.chooses(t, owner, 8, 3, 4, 1), "3 not_received 2||lot_not_found")
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		n, err := FilledAtReceipt(ctx, r, []string{in(1, 1, 1, nil).Ref}, nil)
		equal(t, "BUY-04/S50 the receipt says the same", fmt.Sprint(n.Closed, n.Partly), "1 1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-04/S50 its own receipt fills it", s.confirms(t, on(in(5, 2, 9, nil), "2026-03-01"))+"|"+rows(t, pool, waits), "1 closed 0 partly|")

	_, fills := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{}, false)
	first := fills.Fills[len(fills.Fills)-1]
	equal(t, "BUY-04/S51 what was filled", fmt.Sprint(first.Qty, first.BaseUnit, first.CanUndo, first.IsMerged, first.Main.TradeName, *first.Main.StrengthText, first.Main.Qty, first.Main.BaseUnit), fmt.Sprint(3, "ชิ้นสมมติ", 3, false, "Made-up A", "1 สมมติ", int64(30), "เม็ดสมมติ"))
	equal(t, "BUY-04/S50 BUY-04/S52 undone after the split", s.undoes(t, owner, 1, first.Id, 3, "ผิดตัว สมมติ")+"|"+rows(t, pool, waits)+"|"+has(t, pool), "sellable|1 3|1 sellable 33, 2 sellable 9, 3 sellable 2, 4 sellable 50, 5 sellable 7")
}

func TestChooseAndFillLateWhatIsMerged(t *testing.T) {
	s, pool, back := twoUnits(t)
	s.stocked(t, on(in(1, 1, 1, nil), "2026-03-01"))
	s.soldOn(t, "2026-03-10", picked(out(1, 2, 3), 1, 3), out(2, 2, 5))
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	s.stocked(t, on(in(2, 1, 59, nil), "2026-03-11"))
	run(t, pool, "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'sellable', 39, 'adjust', 'stock.made_up:1', 'x')")
	equal(t, "BUY-04/S51 the lot that the seller named is no other one", s.toChoose(t, owner, 1), "1 fits_now 3, 1 - - false 2026-03-01 4 [], 2 - - false 2026-03-11 5 [named_other_lot received_after_sale]")
	equal(t, "BUY-04/S51 more than the lot has of it", s.chooses(t, owner, 1, 2, 1, 5), "not_enough 4")
	equal(t, "BUY-04/S51 of the named lot", s.chooses(t, owner, 2, 1, 1, 3)+"|"+s.chooses(t, owner, 2, 1, 1, 3)+"|"+has(t, pool), "1|1|1 sellable 10, 2 sellable 59")
	came := Came{[]int64{1}, []int64{2}}
	equal(t, "BUY-04/S51 BUY-04/S48 all that the receipt fills", s.toFill(t, came)+"|"+s.fillsLate(t, owner, 3, 1, came)+"|"+s.fillsLate(t, owner, 3, 1, came)+"|"+has(t, pool), "1 lines, 0 partly, 0 later|1 closed, 0 partly, 0 open|1 closed, 0 partly, 0 open|1 sellable 10, 2 sellable 9")
	equal(t, "BUY-04/S51 what somebody asked for", rows(t, pool, requests)+"|"+rows(t, pool, factors), "1 1 3 {} 1, 2 2 5 {received_after_sale} 1|1 1 -30 10 sale, 2 2 -50 10 sale")

	// 2 of the 5 came back into the lot, in its own unit. Of 3 it can be taken back, to where nobody sells it.
	back[TookFrom{out(2, 2, 1).Ref, 2}] = 2
	equal(t, "came back", s.move(t, owner, Movement{Ref: "sale.sale_return_line:1", Type: Return, Lot: 2, To: Quarantined, Qty: 20, Reason: "x"}), "<nil>")
	s.moved(t, owner, 2, 1, sell, hold, 9, "x")
	var last int64
	_, _ = fmt.Sscan(rows(t, pool, "select max(id)::text from stock.stock_movement where backorder_id = 2"), &last)
	equal(t, "BUY-04/S52", s.undoes(t, owner, 5, last, 5, "สมมติ")+"|"+s.undoes(t, owner, 6, last, 3, "สมมติ")+"|"+rows(t, pool, waits)+"|"+has(t, pool), "undo_other 3|quarantined|2 3|1 sellable 10, 2 quarantined 59")
	for _, sql := range []string{"10, -15, 2", "10, -10, null", "0, -10, 2"} {
		err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			_, err := tx.Exec(ctx, "insert into stock.stock_movement (lot_id, status, type, ref, filled_by, backorder_factor, qty_delta, backorder_id) select 1, 'sellable', 'sale', 'sale.sale_line:2', case when b is not null then 'stock.made_up:9' end, f, q, b from (values ("+sql+"::bigint)) v (f, q, b)")
			return err
		})
		equal(t, "BUY-04/S49 the database takes no part of one: "+sql, said(err), "23514 stock_movement_backorder_factor")
	}
}

func TestVoidWhatFilledAMergedProduct(t *testing.T) {
	s, pool, back := twoUnits(t)
	s.soldOn(t, "2026-03-10", out(1, 2, 5))
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	receipt := on(in(1, 1, 30, nil), "2026-03-01")
	receipt.Cost = new(int64(30 * 200))
	s.confirms(t, receipt)
	cost := func() (said string) {
		if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			all, err := FilledSince(ctx, r, []string{out(1, 2, 1).Ref})
			said = fmt.Sprint(all[out(1, 2, 1).Ref])
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return said
	}
	equal(t, "BUY-04/S53 3 of what was sold, for 30 of the lot", cost(), "{3 3 6000 0}")
	s.confirms(t, on(in(2, 1, 10, nil), "2026-03-01"))
	equal(t, "BUY-04/S53 and one of a lot without a cost", cost(), "{4 3 6000 0}")
	equal(t, "BUY-04/S52 BUY-04/S55 no more waits", s.gaveUp(t, 1, 1, 1)+" "+rows(t, pool, waits), "1:1 ")
	run(t, pool, splitAll)
	back[TookFrom{out(1, 2, 1).Ref, 1}] = 1
	equal(t, "came back", s.move(t, owner, Movement{Ref: "sale.sale_return_line:1", Type: Return, Lot: 1, To: Sellable, Qty: 10, Reason: "x"}), "<nil>")
	voids := func() string {
		return said(s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			return s.VoidReceived(ctx, tx, []string{receipt.Ref}, "x1")
		}))
	}
	equal(t, "BUY-04/S52 all that the receipt brought in goes out, and 2 wait", voids()+"|"+rows(t, pool, waits)+"|"+has(t, pool), "<nil>|1 2|")
	equal(t, "BUY-04/S52 in the unit of the lot", rows(t, pool, factors), "1 1 -30 10 sale, 1 2 -10 10 sale, 1 1 20 10 void")
}

func TestMergedAgainAsAnotherUnit(t *testing.T) {
	s, pool, _ := twoUnits(t)
	s.soldOn(t, "2026-03-10", out(1, 2, 3))
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	s.confirms(t, on(in(1, 1, 19, nil), "2026-03-01"))
	run(t, pool, splitAll)
	run(t, pool, fmt.Sprintf(intoUnit, 4))
	equal(t, "BUY-04/S121 not from the lot that gave some by 10", s.toChoose(t, owner, 1)+"|"+s.chooses(t, owner, 1, 1, 1, 1), "1 not_enough 2|not_enough 0")
	s.confirms(t, on(in(2, 1, 5, nil), "2026-03-01"))
	equal(t, "BUY-04/S121 another lot by 4", rows(t, pool, factors)+"|"+rows(t, pool, waits), "1 1 -10 10 sale, 1 2 -4 4 sale|1 1")
	var first int64
	_, _ = fmt.Sscan(rows(t, pool, "select min(id)::text from stock.stock_movement where backorder_id = 1"), &first)
	equal(t, "BUY-04/S121 after that is undone", s.undoes(t, owner, 2, first, 1, "ผิดหน่วย สมมติ")+"|"+s.chooses(t, owner, 3, 1, 1, 2, notThis)+"|"+has(t, pool), "sellable|1|1 sellable 11, 2 sellable 1")
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		sold, err := SoldBy(ctx, r, []string{out(1, 2, 1).Ref})
		lots := ""
		for _, l := range sold[out(1, 2, 1).Ref].Lots {
			lots += fmt.Sprintf("%d: %d by %d, ", l.Lot, l.Qty, l.Factor)
		}
		equal(t, "BUY-04/S121 what can come back is by 4", lots, "1: 2 by 4, 2: 1 by 4, ")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	_, _ = fmt.Sscan(rows(t, pool, "select id::text from stock.stock_movement where filled_by like 'stock.backorder\\_fill:%' and type = 'sale'"), &first)
	equal(t, "BUY-04/S121 BUY-04/S125 the choice taken out again, in the unit that was sold", s.undoes(t, owner, 4, first, 2, "ผิดล็อต สมมติ")+"|"+s.chosen(t, owner, nil), "sellable|1, 1 สมมติ เจ้าของ 2 - 03-09 2026-03-01 2 2 [undone_by_hand]")
}

func TestToKeepApartOfWhatIsMerged(t *testing.T) {
	s, pool, _ := twoUnits(t)
	s.soldOn(t, "2026-03-10", out(1, 2, 3))
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.TakeBack(ctx, tx, "sale.sale_return:1", nil, []Unfilled{{out(1, 2, 1).Ref, 2, 2}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	says := func(line int) (text string) {
		if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			all, err := ToKeepApart(ctx, r, []int64{1}, []string{in(line, 1, 1, nil).Ref}, nil)
			text = fmt.Sprint(all[1])
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return text
	}
	s.confirms(t, on(in(1, 1, 99, nil), "2026-03-01"))
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	s.confirms(t, on(in(2, 1, 25, nil), "2026-03-01")) // 10 of them are what still waited
	equal(t, "BUY-04/S122 a receipt of before, and one of now, of which 15 are left", says(1)+" "+says(2), "0 15")
	run(t, pool, splitAll)
	s.confirms(t, on(in(3, 1, 99, nil), "2026-03-01"))
	equal(t, "BUY-04/S122 split", says(1)+" "+says(2)+" "+says(3), "0 15 0")
}

// Whoever comes second sees what the first one did, and nobody waits for ever.
func TestMergedAtOnce(t *testing.T) {
	s, pool, _ := twoUnits(t)
	s.soldOn(t, "2026-03-10", out(1, 2, 3), out(2, 2, 3))
	line := 0
	confirms := func() string { line++; return s.confirms(t, on(in(line, 1, 30, nil), "2026-03-01")) }
	sql := func(one string) func() string { return func() string { run(t, pool, one); return "done" } }
	// both starts one while another transaction has done that, and lets go once it waits.
	both := func(first string, second func() string) string {
		t.Helper()
		tx, err := pool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
		if _, err := tx.Exec(t.Context(), first); err != nil {
			t.Fatal(err)
		}
		got := make(chan string, 1)
		go func() { got <- second() }()
		if err := waiting(t, pool, "1"); err != nil {
			t.Fatal(err)
		} else if err := tx.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		return soon.From(t, "the second", got)
	}
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	equal(t, "BUY-04/S54 split first", both(splitAll, confirms)+"|"+rows(t, pool, waits)+"|"+has(t, pool), "0 closed 0 partly|1 3, 2 3|1 sellable 30")
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	equal(t, "BUY-04/S54 the receipt first", s.atOnce(t, pool, confirms, sql(splitAll))+"|"+rows(t, pool, waits)+"|"+has(t, pool), "1 closed 0 partly|done|2 3|1 sellable 30")
	run(t, pool, fmt.Sprintf(intoUnit, 10))
	equal(t, "BUY-04/S54 two that choose the same goods", s.atOnce(t, pool, func() string { return s.chooses(t, owner, 1, 2, 1, 2) }, func() string { return s.chooses(t, owner, 2, 2, 1, 2) }), "1|backorder_filled 1")
	equal(t, "BUY-04/S54 a bill took what is left of the lot", s.atOnce(t, pool, func() string { return s.take(t, owner, out(3, 1, 10)) }, func() string { return s.chooses(t, owner, 3, 2, 1, 1) })+"|"+has(t, pool), "[{sale.sale_line:3 1 10}]|backorder_merged|")

	// A return of what waits has the merged product, and then wants the main one as well. Receipts ask for both at once.
	s.soldOn(t, "2026-03-10", out(4, 2, 20))
	done := make(chan string, 8)
	for i := range 4 {
		go func() { done <- s.confirms(t, on(in(50+i, 1, 20, nil), "2026-03-01")) }()
		go func() { done <- s.bringsBack(t, 50+i, 4, 2) }()
	}
	for range 8 {
		if got := soon.From(t, "all of them", done); !strings.Contains(got, "closed") && got != "missing 0" {
			t.Errorf("BUY-04/S54 %s", got)
		}
	}
	// 1 of line 2 and 20 of line 4 waited: 8 came back, and the receipts brought 8. What nobody needs stays in a lot.
	equal(t, "BUY-04/S54 each once", rows(t, pool, "select sum(qty)::text from stock.backorder_left")+"|"+has(t, pool), "5|")
}

// The receipt does not wait for a merge that is not done, with the locks of one: it is as if it came before.
func TestReceiptWhileSomebodyMerges(t *testing.T) {
	s, pool, _ := twoUnits(t)
	s.soldOn(t, "2026-03-10", out(1, 2, 3))
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := tx.Exec(t.Context(), "select from catalog.product where id = 1 for share; select from catalog.product where id = 2 for no key update; "+fmt.Sprintf(intoUnit, 10)); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-04/S54 while somebody merges", s.confirms(t, on(in(1, 1, 30, nil), "2026-03-01"))+"|"+rows(t, pool, waits), "0 closed 0 partly|1 3")
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-04/S54 merged, and the next one fills", s.confirms(t, on(in(2, 1, 30, nil), "2026-03-01"))+"|"+rows(t, pool, waits)+"|"+has(t, pool), "1 closed 0 partly||1 sellable 30")
}
