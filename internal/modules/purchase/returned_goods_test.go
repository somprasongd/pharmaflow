package purchase

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// byHand is a move of somebody on the page of the lots.
type byHand struct {
	lot, qty int
	from, to string
}

func (m byHand) sql() string {
	return fmt.Sprintf(`with d as (insert into stock.lot_move (shop_id, lot_id, event_id, from_status, to_status, qty, reason, created_by) values (1, %[1]d, gen_random_uuid(), '%[3]s', '%[4]s', %[2]d, 'สมมติ', 1) returning id)
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) select 1, %[1]d, x.status, x.qty, '%[5]s', 'stock.lot_move:' || d.id, 'สมมติ' from d, (values ('%[3]s', -%[2]d), ('%[4]s', %[2]d)) x (status, qty)`,
		m.lot, m.qty, m.from, m.to, map[string]string{"quarantined": "quarantine_in", "sellable": "quarantine_out"}[m.to])
}

func (s *Service) held(t *testing.T, id int64) string {
	t.Helper()
	out, err := s.voidPreview(t.Context(), till.Actor, id)
	return fmt.Sprint(out.KeptApart, err)
}

func TestWhatCustomersBroughtBackStaysApart(t *testing.T) {
	type (
		sale    int32 // of product 1, the same day
		press   byte  // says that what was sold came from this receipt
		correct int   // in this receipt nothing is changed
		void    int
	)
	const undo = `insert into stock.backorder_undo (shop_id, event_id, fill_id, qty, to_status, reason, created_by) select shop_id, gen_random_uuid(), id, -qty_delta, 'sellable', 'สมมติ', 1 from stock.stock_movement where backorder_id is not null and type = 'sale'; ` + undoFills
	back, bill := [3]int32{1, 4, 4}, func(all ...int32) (lines []purchaseapi.GoodsReceiptLine) {
		for _, n := range all {
			lines = append(lines, tablets(n, 100*int64(n)))
		}
		return lines
	}
	undone := strings.Replace(undo, "'sellable'", "'quarantined'", 1) + "; " + strings.Replace(byHand{1, 6, "sellable", "quarantined"}.sql(), "gen_random_uuid()", "(select event_id from stock.backorder_undo)", 1)
	aside, again := byHand{1, 4, "sellable", "quarantined"}, byHand{1, 4, "quarantined", "sellable"}
	for _, c := range []struct {
		name  string
		do    []any  // after the sale of 10. Goods come back: the bill, how many, and how many of them may not be sold. Or one of the above, or a receipt comes in
		says  string // each receipt, and each press
		pages string // each receipt when it is opened at the end
	}{
		{"BUY-04/S110 nobody knows it before somebody says that the goods were here", []any{back, late(bill(10)...), press(1)}, "[] press [{1 4}]", "[{1 4}]"},
		{"BUY-04/S110 no more than is left, and the next one says the rest", []any{back, late(bill(8)...), press(1), billOf(bill(5)...)}, "[] press [{1 2}] [{1 2}]", "[{1 2}] [{1 2}]"},
		{"BUY-04/S110 of every lot of the receipt, also one that filled nothing", []any{back, late(bill(4, 4, 4)...), press(1)}, "[] press [{1 4}]", "[{1 4}]"},
		{"BUY-04/S111 it came back after the receipt", []any{late(bill(10)...), back, press(1)}, "[] press [{1 4}]", "[{1 4}]"},
		{"BUY-04/S111 all of it may be sold", []any{[3]int32{1, 4, 0}, late(bill(10)...), press(1)}, "[] press []", "[]"},
		{"BUY-04/S112 another receipt said it", []any{back, billOf(bill(10)...), sale(7), late(bill(5)...), press(2)}, "[{1 4}] [] press []", "[{1 4}] []"},
		{"BUY-04/S113 somebody takes back what they said", []any{back, late(bill(10)...), press(1), undo, billOf(bill(20)...)}, "[] press [{1 4}] [{1 4}]", "[] [{1 4}]"},
		{"BUY-05/S53 all of it is apart in the new one, and in the one after that", []any{back, billOf(bill(10)...), aside, correct(1), correct(2)}, "[{1 4}] [] []", "[{1 4}] [] []"},
		{"BUY-05/S53 a part", []any{back, billOf(bill(10)...), byHand{1, 3, "sellable", "quarantined"}, correct(1)}, "[{1 4}] [{1 1}]", "[{1 4}] [{1 1}]"},
		{"BUY-05/S53 it was let out again", []any{back, billOf(bill(10)...), aside, again, correct(1)}, "[{1 4}] [{1 4}]", "[{1 4}] [{1 4}]"},
		{"BUY-05/S53 somebody had said it of the first", []any{back, late(bill(10)...), press(1), aside, correct(1), press(2), billOf(bill(5)...)}, "[] press [{1 4}] [] press [] []", "[{1 4}] [] []"},
		{"BUY-05/S54 what was apart before is something else", []any{back, late(bill(10)...), byHand{1, 3, "sellable", "quarantined"}, press(1), correct(1), press(2), billOf(bill(5)...)}, "[] press [{1 1}] [] press [{1 1}] [{1 3}]", "[{1 1}] [{1 1}] [{1 3}]"},
		{"BUY-05/S52 voided and typed again, so all of it is for sale", []any{back, billOf(bill(10)...), aside, void(1), billOf(bill(10)...)}, "[{1 4}] [{1 4}]", "[{1 4}] [{1 4}]"},
		{"BUY-04/S119 it was moved from the other lot", []any{back, billOf(bill(10, 10)...), byHand{2, 4, "sellable", "quarantined"}, correct(1), correct(2)}, "[{1 4}] [] []", "[{1 4}] [] []"},
		{"BUY-04/S119 the other lot was apart before", []any{back, late(bill(10, 10)...), byHand{2, 3, "sellable", "quarantined"}, press(1), correct(1), press(2)}, "[] press [{1 4}] [] press [{1 4}]", "[{1 4}] [{1 4}]"},
		{"BUY-04/S120 the program held what was undone, and a pharmacist let that out", []any{back, billOf(bill(20)...), aside, undone, byHand{1, 6, "quarantined", "sellable"}, correct(1)}, "[{1 4}] []", "[{1 4}] []"},
		{"BUY-04/S120 a customer brought more back, and that was let out", []any{back, billOf(bill(20)...), aside, sale(2), "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'quarantined', 2, 'return', 'sale.made_up:77', 'x')", byHand{1, 2, "quarantined", "sellable"}, correct(1)}, "[{1 4}] []", "[{1 4}] []"},
		{"BUY-04/S120 and one more than that", []any{back, billOf(bill(20)...), aside, undone, byHand{1, 7, "quarantined", "sellable"}, correct(1)}, "[{1 4}] [{1 1}]", "[{1 4}] [{1 1}]"},
	} {
		t.Run(c.name, func(t *testing.T) {
			s, pool := checking(t)
			s.sold(t, 1, 1, 10)
			ids, says, presses := []int64{}, []string{}, map[press]string{}
			confirms := func(id int64, in purchaseapi.GoodsReceiptConfirm) {
				done, err := s.confirmReceipt(t.Context(), till.Actor, id, in)
				if err != nil {
					t.Fatal(err)
				}
				ids, says = append(ids, id), append(says, toMove(done.SoldBefore))
			}
			asks := func(n press) string {
				out, err := s.fillSold(t.Context(), till.Actor, ids[n-1], [16]byte{byte(n)}, till.Staff)
				if err != nil {
					return refused(t, err)
				}
				return fmt.Sprint(out.ToKeepApart)
			}
			for n, step := range c.do {
				switch its := step.(type) {
				case [3]int32:
					if err := s.db.Write(t.Context(), helper, func(ctx context.Context, tx *db.Tx) error {
						_, err := s.stock.TakeBack(ctx, tx, fmt.Sprintf("sale.made_up:%d", 10+n), nil, []stock.Unfilled{{Ref: fmt.Sprintf("sale.made_up:%d", its[0]), Qty: its[1], Apart: its[2]}})
						return err
					}); err != nil {
						t.Fatal(err)
					}
				case purchaseapi.GoodsReceiptDetails:
					confirms(s.accepted(t, its), purchaseapi.GoodsReceiptConfirm{Version: 1, SameBills: ids})
				case correct:
					draft, in := s.ready(t, ids[its-1], asTyped)
					in.SameBills = ids
					confirms(draft, in)
				case press:
					presses[its] = asks(its)
					says = append(says, "press "+presses[its])
				case void:
					equal(t, "BUY-05/S52 the window says it", s.held(t, ids[its-1]), "[{1 4}] <nil>")
					equal(t, "voided", s.voids(t, till.Actor, ids[its-1], why), "")
				case sale:
					s.sold(t, 3, 1, int32(its))
				case byHand:
					run(t, pool, its.sql())
				case string:
					run(t, pool, its)
				}
			}
			equal(t, "at once", strings.Join(says, " "), c.says)
			pages := []string{}
			for _, id := range ids {
				pages = append(pages, toMove(s.receipt(t, id).SoldBefore))
			}
			equal(t, "opened again", strings.Join(pages, " "), c.pages)
			for n, was := range presses {
				if is := asks(n); is != was && is != "receipt_voided" && !slices.Contains(c.do, any(undo)) {
					t.Errorf("BUY-04/S112 sent again: %s, and not %s", is, was)
				}
			}
		})
	}
}

func TestVoidPreviewWithoutAnythingApart(t *testing.T) {
	s, pool := checking(t)
	id := s.came(t, till, billOf(tablets(5, 500), productTwo(3, 300)))
	equal(t, "BUY-05/S52 nothing is apart", s.held(t, id), "[] <nil>")
	run(t, pool, apart(2, "to_destroy", 2, "stock.made_up:1")+apart(1, "quarantined", 1, "stock.made_up:2"))
	equal(t, "BUY-05/S52 each product", s.held(t, id), "[{1 1} {2 2}] <nil>")
}
