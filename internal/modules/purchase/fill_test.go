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
	equal(t, "BUY-04/S21 what counts as the product now", confirm(s.accepted(t, billOf(productTwo(3, 900))))+"|"+rows(t, pool, waits), "<nil> false 0 closed, 2 open, 0 partly|2 6, 3 1")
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
	run(t, pool, moves(1, "sellable", -3, "sale", "sale.made_up:9"))
	now := rows(t, pool, inShop)
	const lacks = "|0 product 1 ? 15 of กล่อง (10 เม็ด)"
	equal(t, "BUY-04/S24", s.preview(t, id)+s.voids(t, till.Actor, id, why)+s.corrects(t, till.Actor, id, newKey(), new(why)), "false"+lacks+"goods_gone"+lacks+"goods_gone"+lacks)
	out, err := s.voidPreview(t.Context(), till.Actor, id)
	equal(t, "BUY-04/S24 of which were sold before", fmt.Sprint(err, " ", *out.Short[0].SoldBefore), "<nil> 12")
	equal(t, "BUY-04/S24 nothing changed", rows(t, pool, inShop)+rows(t, pool, voided), now)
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
			var missing int32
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
}

func TestReceiptAfterGoodsCameBackWithoutALot(t *testing.T) {
	s, pool := checking(t)
	back := func(document, line int, qty, apart int32) {
		t.Helper()
		if err := s.db.Write(t.Context(), helper, func(ctx context.Context, tx *db.Tx) error {
			_, err := s.stock.TakeBack(ctx, tx, fmt.Sprintf("sale.made_up:%d", document), nil, []stock.Unfilled{{Ref: fmt.Sprintf("sale.made_up:%d", line), Qty: qty, Apart: apart}})
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	comes := func(d purchaseapi.GoodsReceiptDetails) (int64, string) {
		t.Helper()
		id := s.accepted(t, d)
		done, err := s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
		if err != nil {
			t.Fatal(err)
		}
		return id, toMove(done.SoldBefore)
	}
	s.sold(t, 1, 1, 9)
	s.sold(t, 2, 2, 4)
	run(t, pool, "update stock.backorder set box_expires_on = '2099-01-31'") // so no receipt fills it, and each can be cancelled
	back(3, 1, 4, 3)
	back(4, 1, 1, 1)
	back(5, 2, 4, 0)
	first, says := comes(billOf(tablets(2, 200), productTwo(1, 100), tablets(3, 300)))
	equal(t, "BUY-04/S70 of all returns, and none of what may be sold", says, "[{1 4}]")
	back(6, 1, 1, 1)
	second, says := comes(billOf(tablets(5, 500)))
	equal(t, "BUY-04/S70 the next says only what came back since", says, "[{1 1}]")
	equal(t, "BUY-04/S70 and that one is cancelled", s.voids(t, till.Actor, second, why), "")
	third, says := comes(billOf(tablets(5, 500)))
	equal(t, "BUY-04/S70 the next says it", says, "[{1 1}]")
	run(t, pool, "update stock.backorder_drop set apart = null where backorder_id = 2") // as one from before 00118
	_, says = comes(billOf(tablets(5, 500), productTwo(1, 100)))
	equal(t, "BUY-04/S70 then nothing", says, "[]")
	equal(t, "BUY-04/S70 opened later, and when nobody knows whether it may be sold", toMove(s.receipt(t, first).SoldBefore)+toMove(s.receipt(t, third).SoldBefore), "[{1 4} {2 4}][{1 1}]")
}

func toMove(of *purchaseapi.GoodsReceiptSoldBefore) string {
	if of == nil {
		return "[]"
	}
	return fmt.Sprint(of.ToKeepApart)
}
