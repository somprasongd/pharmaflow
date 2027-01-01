package purchase

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const waits = "select concat_ws(' ', backorder_id, qty) from stock.backorder_left where qty > 0 order by backorder_id"

// sold is a line of a bill that a device sent, of the day on which billOf comes in.
func (s *Service) sold(t *testing.T, line int, product int64, qty int32) {
	t.Helper()
	if err := s.db.Write(t.Context(), till.Actor, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.stock.Take(ctx, tx, time.Date(2026, 1, 31, 12, 0, 0, 0, time.UTC), []stock.Sale{{Ref: fmt.Sprintf("sale.made_up:%d", line), Product: product, Qty: qty}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// accepted is a draft that only has to be confirmed.
func (s *Service) accepted(t *testing.T, d purchaseapi.GoodsReceiptDetails) int64 {
	t.Helper()
	one := s.begin(t, till.Actor, d)
	for i := range d.Lines {
		equal(t, "accepted", s.accept(t, till.Actor, one.Id, 1, int32(i), one.State.Checks), "")
	}
	return one.Id
}

func before(of *purchaseapi.GoodsReceiptSoldBefore) string {
	if of == nil {
		return "none"
	}
	return fmt.Sprintf("%d closed, %d open, %d partly", of.Closed, of.StillOpen, of.Partly)
}

func TestConfirmFillsWhatWasSoldBefore(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 1, 2)
	s.sold(t, 2, 1, 9)
	id := s.accepted(t, billOf(tablets(5, 500)))
	equal(t, "BUY-04/S22 a draft does not ask", before(s.receipt(t, id).SoldBefore), "none")
	confirm := func(id int64) string {
		t.Helper()
		done, err := s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
		return fmt.Sprint(err, " ", done.IsAgain, " ", before(done.SoldBefore))
	}
	const first = "1 closed, 1 open, 1 partly"
	equal(t, "BUY-04/S15 BUY-04/S22", confirm(id)+"|"+rows(t, pool, waits)+"|"+rows(t, pool, inShop), "<nil> false "+first+"|2 6|")
	equal(t, "BUY-04/S20 the day of the receipt is kept", rows(t, pool, "select received_on::text from stock.lot"), "2026-01-31")
	s.sold(t, 3, 1, 1)
	equal(t, "BUY-04/S22 sent again after another sale, and opened", confirm(id)+"|"+before(s.receipt(t, id).SoldBefore)+"|"+rows(t, pool, waits), "<nil> true "+first+"|"+first+"|2 6, 3 1")
	equal(t, "BUY-04/S23 nothing of this product waits", confirm(s.accepted(t, billOf(productTwo(3, 900)))), "<nil> false none")

	run(t, pool, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 1, 2, 4, 1, 1)")
	equal(t, "BUY-04/S21 what counts as the product now", confirm(s.accepted(t, billOf(productTwo(3, 900))))+"|"+rows(t, pool, waits), "<nil> false 0 closed, 2 open, 1 partly|2 3, 3 1")
}

func TestFillOnlyWhatIsNotKeptApart(t *testing.T) {
	s, pool := checking(t)
	id := s.came(t, till, billOf(tablets(5, 500)))
	run(t, pool, apart(1, "quarantined", 4, "stock.made_up:1"))
	draft, in := s.ready(t, id, asTyped) // voids it
	s.sold(t, 1, 1, 3)
	done, err := s.confirmReceipt(t.Context(), till.Actor, draft, in)
	equal(t, "BUY-04/S16", fmt.Sprint(err, " ", before(done.SoldBefore), "|", rows(t, pool, inShop)), "<nil> 0 closed, 1 open, 1 partly|2 quarantined 4")
}

func TestVoidWhatWasSoldBefore(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 1, 12)
	id := s.came(t, till, billOf(boxes(2, 2000), productTwo(3, 900)))
	s.sold(t, 9, 1, 3)
	now := rows(t, pool, inShop)
	const lacks = "|0 product 1 ? 3 of กล่อง (10 เม็ด)"
	equal(t, "BUY-04/S24", s.preview(t, id)+s.voids(t, till.Actor, id, why)+s.corrects(t, till.Actor, id, newKey(), new(why)), "false"+lacks+"goods_gone"+lacks+"goods_gone"+lacks)
	equal(t, "BUY-04/S24 nothing changed", rows(t, pool, inShop)+rows(t, pool, voided)+rows(t, pool, waits), now)

	run(t, pool, moves(1, "sellable", 3, "return", "sale.made_up:9")+moves(1, "quarantined", 2, "return", "sale.made_up:1"))
	again := func() string {
		t.Helper()
		out, _, err := s.voidReceipt(t.Context(), till.Actor, id, why)
		one := s.receipt(t, id)
		return fmt.Sprint(err, " ", out.IsAgain, " ", out.Voided.WaitAgain, one.Voided.WaitAgain, " ", before(one.SoldBefore))
	}
	out, err := s.voidPreview(t.Context(), till.Actor, id)
	equal(t, "BUY-04/S61 before", fmt.Sprint(err, " ", out.CanVoid, " ", out.WaitAgain), "<nil> true 1")
	equal(t, "BUY-04/S25 BUY-04/S61 BUY-04/S64", again(), "<nil> false 1 1 1 closed, 0 open, 0 partly")
	equal(t, "BUY-04/S26", rows(t, pool, inShop)+"|"+rows(t, pool, waits), "|1 10")
	equal(t, "BUY-04/S25 the number of the receipt is the reason", rows(t, pool, "select (m.reason = 'ยกเลิกใบรับ ' || r.receipt_no)::text from stock.stock_movement m, purchase.goods_receipt r where m.type = 'void' and m.backorder_id is not null"), "true")
	s.came(t, till, billOf(tablets(20, 2000)))
	equal(t, "BUY-04/S61 BUY-04/S63 again, when something else filled it", again()+"|"+rows(t, pool, waits), "<nil> true 1 1 1 closed, 0 open, 0 partly|")
}

func TestCorrectWhatWasSoldBefore(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 1, 12)
	s.sold(t, 2, 1, 5)
	id := s.came(t, till, billOf(boxes(2, 2000)))
	fewer := func(l []purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine {
		l[0].Qty = new(int32(1))
		return l
	}
	draft, in := s.ready(t, id, fewer)
	equal(t, "BUY-04/S62 before it is confirmed", rows(t, pool, inShop)+"|"+rows(t, pool, waits)+fmt.Sprint("|", s.receipt(t, id).Voided.WaitAgain), "|1 12, 2 5|2")
	done, err := s.confirmReceipt(t.Context(), till.Actor, draft, in)
	equal(t, "BUY-04/S62 what there is", fmt.Sprint(err, " ", before(done.SoldBefore), "|", rows(t, pool, inShop), "|", rows(t, pool, waits)), "<nil> 0 closed, 2 open, 1 partly||1 2, 2 5")
	_, done = s.again(t, draft, func(l []purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine {
		l[0].Qty = new(int32(2))
		return l
	})
	equal(t, "BUY-04/S62 all of it, and no more", before(done.SoldBefore)+"|"+rows(t, pool, inShop)+"|"+rows(t, pool, waits), "2 closed, 0 open, 0 partly|3 sellable 3|")
	equal(t, "BUY-04/S64 the first still says what it did", before(s.receipt(t, id).SoldBefore), "2 closed, 0 open, 0 partly")
}

func TestReceiptOfAMainProductFillsWhatIsMerged(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 2, 3)
	run(t, pool, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 2, 1, 2, 10, 1)")
	id := s.came(t, till, billOf(boxes(2, 2000)))
	equal(t, "BUY-04/S49 a box for one", before(s.receipt(t, id).SoldBefore)+"|"+rows(t, pool, waits)+"|"+rows(t, pool, inShop), "0 closed, 1 open, 1 partly|1 1|")
	next, done := s.again(t, id, func(l []purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine {
		l[0].Qty = new(int32(4))
		return l
	})
	equal(t, "BUY-04/S52 corrected", before(done.SoldBefore)+"|"+rows(t, pool, waits)+"|"+rows(t, pool, inShop), "1 closed, 0 open, 0 partly||2 sellable 10")
	run(t, pool, "update catalog.product_merge set undone_at = now(), undone_by = 1")
	equal(t, "BUY-04/S52 void after the two are split", s.preview(t, next)+s.voids(t, till.Actor, next, why)+"|"+rows(t, pool, waits)+"|"+rows(t, pool, inShop), "true|1 3|")
}

func TestVoidAtOnceWithAnotherReceipt(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 1, 8)
	id := s.came(t, till, billOf(tablets(10, 1000), productTwo(1, 100)))
	by := till.Actor
	by.Device = 2
	next := s.accepted(t, billOf(productTwo(1, 100), tablets(10, 1000)))
	got := bothWait(t, pool, "select pg_advisory_xact_lock(hashtextextended('stock.product 1 1', 0))", func() string { return s.voids(t, till.Actor, id, why) }, func() string {
		_, err := s.confirmReceipt(t.Context(), by, next, purchaseapi.GoodsReceiptConfirm{Version: 1})
		return fmt.Sprint(err)
	})
	equal(t, "BUY-04/S63", strings.Join(got, "|"), "|<nil>")
	// Filled again by the second, or waiting when the second came first.
	if now := rows(t, pool, waits) + "|" + rows(t, pool, "select sum(qty)::text from stock.stock_balance b join stock.lot l on l.id = b.lot_id where l.product_id = 1"); now != "|2" && now != "1 8|10" {
		t.Errorf("BUY-04/S63 what waits, and what there is: %s", now)
	}
}

func TestFillAtOnce(t *testing.T) {
	s, pool := checking(t)
	const hold = "select pg_advisory_xact_lock(hashtextextended('stock.product 1 1', 0))"
	confirm := func(id int64) func() string {
		return func() string {
			done, err := s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
			return fmt.Sprint(err, " ", before(done.SoldBefore))
		}
	}
	back := func(line int, qty int32) func() string {
		return func() string {
			var missing int64
			err := s.db.Write(t.Context(), helper, func(ctx context.Context, tx *db.Tx) (err error) {
				missing, err = s.stock.TakeBack(ctx, tx, "sale.made_up:7", nil, []stock.Unfilled{{Ref: fmt.Sprintf("sale.made_up:%d", line), Qty: qty}})
				return err
			})
			return fmt.Sprint(err, " ", missing)
		}
	}
	s.sold(t, 1, 1, 8)
	// Two devices, or both would wait for the session of one.
	id, by := s.accepted(t, billOf(tablets(5, 500), productTwo(1, 100))), till.Actor
	by.Device = 2
	next := s.accepted(t, billOf(productTwo(1, 100), tablets(5, 500)))
	got := bothWait(t, pool, hold, confirm(id), func() string {
		done, err := s.confirmReceipt(t.Context(), by, next, purchaseapi.GoodsReceiptConfirm{Version: 1})
		return fmt.Sprint(err, " ", before(done.SoldBefore))
	})
	slices.Sort(got)
	equal(t, "BUY-04/S23 two receipts", strings.Join(got, "|")+"|"+rows(t, pool, waits)+"|"+rows(t, pool, "select sum(qty)::text from stock.stock_balance where lot_id in (select id from stock.lot where product_id = 1)"),
		"<nil> 0 closed, 1 open, 1 partly|<nil> 1 closed, 0 open, 0 partly||2")

	s.sold(t, 2, 1, 8) // 2 of them from what was left
	got = bothWait(t, pool, hold, confirm(s.accepted(t, billOf(tablets(4, 400)))), back(2, 5))
	if all := strings.Join(got, "|"); all != "<nil> 0 closed, 1 open, 1 partly|<nil> 3" && all != "<nil> 1 closed, 0 open, 0 partly|<nil> 0" {
		t.Errorf("BUY-04/S23 with a return: %s", all)
	}
	equal(t, "BUY-04/S23 all of it, and no more", rows(t, pool, waits), "")
}

func TestFillFailsHalfWay(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 1, 2)
	id := s.accepted(t, billOf(tablets(5, 500)))
	state := func(pool *pgxpool.Pool) string {
		return rows(t, pool, "select (count(*) + (select count(*) from stock.lot))::text from stock.stock_movement") + rows(t, pool, waits) + string(s.receipt(t, id).Status)
	}
	was := state(pool)
	run(t, pool, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on stock.stock_movement for each row when (new.backorder_id is not null) execute function public.fail()`)
	_, err := s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
	equal(t, "BUY-04/S23 the database fails", fmt.Sprint(strings.Contains(fmt.Sprint(err), "made up"), " ", state(pool)), "true "+was)

	run(t, pool, "drop trigger fail on stock.stock_movement")
	equal(t, "confirmed", refused(t, second(s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1}))), "")
	run(t, pool, "create trigger fail before insert on stock.stock_movement for each row when (new.type = 'void' and new.backorder_id is null) execute function public.fail()")
	was = state(pool)
	got := s.voids(t, till.Actor, id, why)
	equal(t, "BUY-04/S63 the database fails after it was undone", fmt.Sprint(strings.Contains(got, "made up"), " ", state(pool)), "true "+was)
}

// undoFills puts back what filled backorders, and leaves the receipt.
const undoFills = "insert into stock.stock_movement (shop_id, lot_id, status, type, qty_delta, ref, reason, backorder_id, filled_by) select shop_id, lot_id, status, 'void', -qty_delta, ref, 'x', backorder_id, filled_by from stock.stock_movement where backorder_id is not null"

func TestReceiptAfterGoodsCameBackWithoutALot(t *testing.T) {
	hold := "update stock.backorder set box_expires_on = '2099-01-31'" // so no receipt fills it, and each can be cancelled
	twoDays := hold + "; update stock.backorder set product_id = 1, sold_at = sold_at + interval '9 days' where product_id = 2"
	const ended = "; insert into stock.backorder_drop (shop_id, backorder_id, qty, kind, event_id, reason, created_by) select 1, min(id), %d, 'not_coming', gen_random_uuid(), 'made up', 1 from stock.backorder"
	const waitsAgain = "insert into stock.backorder_drop (shop_id, backorder_id, qty, kind, undoes_id, event_id, reason, created_by) select 1, backorder_id, %d, 'waits_again', id, gen_random_uuid(), 'made up', 1 from stock.backorder_drop where kind = 'not_coming'"
	late := billOf(tablets(5, 500))
	late.ReceivedOn = new("2026-02-02")
	lateTwo := billOf(tablets(2, 200))
	lateTwo.ReceivedOn = late.ReceivedOn
	s, pool := checking(t)
	first := dbtest.Content(t, pool)
	for _, c := range []struct {
		name string
		sql  string // after the sale of 10 in a bill, and 4 of product 2 in another
		do   []any  // a receipt comes in: what it has. Or goods come back: the bill, how many, and how many of them may not be sold. Or the receipt with this number is cancelled. Or this SQL
		want string // what each receipt says at once, and when it is opened at the end
	}{
		{"one receipt, after two returns", hold, []any{[3]int32{1, 4, 3}, [3]int32{1, 1, 1}, billOf(tablets(5, 500))}, "[{1 4}]"},
		{"two lots in it, and another product", hold, []any{[3]int32{1, 4, 4}, [3]int32{2, 2, 2}, billOf(tablets(1, 100), productTwo(3, 300), tablets(9, 900))}, "[{1 4} {2 2}]"},
		{"the first has none left, and the next says it", "", []any{[3]int32{1, 4, 4}, billOf(tablets(2, 200)), billOf(tablets(8, 800)), billOf(tablets(5, 500))}, "[] [{1 4}] []"},
		{"each says what it has", hold, []any{[3]int32{1, 1, 1}, billOf(tablets(3, 300)), [3]int32{1, 4, 4}, billOf(tablets(2, 200)), billOf(tablets(5, 500))}, "[{1 1}] [{1 2}] [{1 2}]"},
		{"the one that said it is cancelled", hold, []any{[3]int32{1, 4, 4}, billOf(tablets(3, 300)), billOf(tablets(5, 500)), 1, billOf(tablets(5, 500)), billOf(tablets(5, 500))}, "[{1 3}] [{1 1}] [{1 3}] []"},
		{"the one that said it had filled the rest, and is cancelled", "", []any{[3]int32{1, 4, 4}, billOf(tablets(8, 800)), 1, billOf(tablets(9, 900)), billOf(tablets(5, 500))}, "[{1 2}] [{1 3}] [{1 1}]"},
		{"only what it filled was undone", "", []any{[3]int32{1, 4, 4}, billOf(tablets(8, 800)), undoFills, billOf(tablets(9, 900))}, "[{1 2}] [{1 2}]"},
		{"from a lot that is kept apart", hold + ", why = 'lot_held', claimed_lot = 99", []any{[3]int32{1, 4, 4}, billOf(tablets(5, 500))}, "[]"},
		{"the goods came after the sale", hold, []any{[3]int32{1, 4, 4}, late, billOf(tablets(5, 500))}, "[] [{1 4}]"},
		{"what was sold last came back first", twoDays, []any{[3]int32{2, 2, 2}, [3]int32{1, 2, 2}, billOf(tablets(2, 200)), lateTwo, billOf(tablets(5, 500))}, "[{1 2}] [{1 2}] []"},
		{"one is cancelled, and a later one fits only what was sold last", twoDays, []any{[3]int32{2, 2, 2}, [3]int32{1, 2, 2}, billOf(tablets(2, 200)), billOf(tablets(2, 200)), 1, lateTwo, 2, billOf(tablets(5, 500))}, "[{1 2}] [{1 2}] [{1 2}] [{1 2}]"},
		{"one that said a part of it is cancelled", twoDays, []any{[3]int32{2, 2, 2}, [3]int32{1, 2, 2}, billOf(tablets(1, 100)), billOf(tablets(3, 300)), 1, lateTwo, billOf(tablets(5, 500))}, "[{1 1}] [{1 3}] [{1 1}] []"},
		{"one is cancelled, and the others came after what it was for", twoDays, []any{[3]int32{2, 2, 2}, [3]int32{1, 2, 2}, billOf(tablets(2, 200)), lateTwo, 1, lateTwo, billOf(tablets(5, 500))}, "[{1 2}] [{1 2}] [] [{1 2}]"},
		{"BUY-04/S94 it had ended, and somebody takes that back after the first receipt", hold + fmt.Sprintf(ended, 10), []any{[3]int32{1, 4, 4}, billOf(tablets(5, 500)), fmt.Sprintf(waitsAgain, 6), billOf(tablets(5, 500))}, "[] [{1 4}]"},
		{"BUY-04/S94 some of it had ended, and never comes", hold + fmt.Sprintf(ended, 7), []any{[3]int32{1, 5, 5}, billOf(tablets(5, 500)), billOf(tablets(5, 500))}, "[{1 3}] []"},
		{"BUY-04/S94 some of it had ended, one of what came back may be sold, and somebody takes the end back", hold + fmt.Sprintf(ended, 6), []any{[3]int32{1, 5, 4}, fmt.Sprintf(waitsAgain, 5), billOf(tablets(9, 900))}, "[{1 4}]"},
		{"all of it may be sold", hold, []any{[3]int32{1, 4, 0}, billOf(tablets(5, 500))}, "[]"},
	} {
		t.Run(c.name, func(t *testing.T) {
			s.sold(t, 1, 1, 10)
			s.sold(t, 2, 2, 4)
			if c.sql != "" {
				run(t, pool, c.sql)
			}
			ids, says, later := []int64{}, []string{}, []string{}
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
					id := s.accepted(t, its)
					done, err := s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1, SameBills: ids})
					if err != nil {
						t.Fatal(err)
					}
					ids, says = append(ids, id), append(says, toMove(done.SoldBefore))
				case string:
					run(t, pool, its)
				case int:
					equal(t, "cancelled", s.voids(t, till.Actor, ids[its-1], why), "")
				}
			}
			equal(t, "BUY-04/S70 at once", strings.Join(says, " "), c.want)
			for i, id := range ids {
				again, err := s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
				if later = append(later, toMove(again.SoldBefore)); err != nil && !strings.Contains(fmt.Sprint(err), "voided") {
					t.Fatal(err)
				} else if err != nil {
					later[i] = says[i]
				}
			}
			equal(t, "BUY-04/S70 and sent again after the others", strings.Join(later, " "), c.want)
		})
		// A database for each case took most of the time.
		run(t, pool, "truncate purchase.goods_receipt, stock.lot, stock.backorder, platform.audit_log restart identity cascade")
		equal(t, "what this case leaves: "+c.name, dbtest.Content(t, pool), first)
	}
}

func TestReceiptKeepsSomeApartAndSaysTheRest(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 1, 10)
	run(t, pool, "update stock.backorder set box_expires_on = '2099-01-31'; insert into stock.backorder_drop (shop_id, backorder_id, qty, ref, created_by) select 1, id, 4, 'sale.made_up:2', 1 from stock.backorder") // as one from before 00118
	id := s.came(t, till, billOf(tablets(5, 500)))
	equal(t, "BUY-04/S70 nobody knows whether it may be sold", toMove(s.receipt(t, id).SoldBefore), "[{1 4}]")
	run(t, pool, apart(1, "quarantined", 4, "stock.made_up:1"))
	equal(t, "BUY-04/S70 moved since", toMove(s.receipt(t, id).SoldBefore), "[{1 4}]")
	draft, in := s.ready(t, id, asTyped) // voids it
	done, err := s.confirmReceipt(t.Context(), till.Actor, draft, in)
	equal(t, "BUY-04/S70 corrected, it has 1 for sale", fmt.Sprint(err, " ", toMove(done.SoldBefore)), "<nil> [{1 1}]")
}

func toMove(of *purchaseapi.GoodsReceiptSoldBefore) string {
	if of == nil {
		return "[]"
	}
	return fmt.Sprint(of.ToKeepApart)
}
