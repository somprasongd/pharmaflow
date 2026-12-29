package purchase

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func apart(lot int, status string, qty int, ref string) string {
	return moves(lot, "sellable", -qty, "adjust", ref) + moves(lot, status, qty, "adjust", ref)
}

type retyped func([]purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine

func asTyped(lines []purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine { return lines }

// ready corrects a receipt, with these lines instead, up to where somebody can confirm it.
func (s *Service) ready(t *testing.T, id int64, change retyped) (int64, purchaseapi.GoodsReceiptConfirm) {
	t.Helper()
	draft := s.corrected(t, till.Actor, id).Draft.Id
	now := s.receipt(t, draft)
	now.Details.Lines = change(now.Details.Lines)
	equal(t, "saved", refused(t, second(s.changeReceipt(t.Context(), till.Actor, draft, now.Version, now.Details))), "")
	now = s.receipt(t, draft)
	for i := range now.Details.Lines {
		equal(t, "accepted", s.accept(t, till.Actor, draft, now.Version, int32(i), now.Checks), "")
	}
	return draft, purchaseapi.GoodsReceiptConfirm{Version: now.Version}
}

func (s *Service) again(t *testing.T, id int64, change retyped) (int64, purchaseapi.GoodsReceiptConfirmed) {
	t.Helper()
	draft, in := s.ready(t, id, change)
	done, err := s.confirmReceipt(t.Context(), till.Actor, draft, in)
	if err != nil {
		t.Fatal(err)
	}
	return draft, done
}

func noPlace(all []purchaseapi.GoodsReceiptUnkept) (said string) {
	for _, u := range all {
		said += fmt.Sprint(u.ProductId, " ", text(u.LotNo, u.ExpiresOn), " ", u.Part, " ", u.Qty, "|")
	}
	return said
}

func TestCorrectWhatIsKeptApart(t *testing.T) {
	s, pool, id := arrived(t)
	run(t, pool, apart(1, "quarantined", 4, "stock.made_up:1")+apart(1, "to_destroy", 3, "stock.made_up:2")+apart(3, "quarantined", 2, "stock.made_up:3"))
	first, done := s.again(t, id, func(l []purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine {
		l[0].LotNo = new("MADE-UP-OTHER")
		return l[:2]
	})
	// Lot 5 has no number, so it may be the one that was lot 1 too.
	equal(t, "BUY-05/S44 BUY-05/S45", rows(t, pool, inShop), "4 quarantined 4, 4 sellable 113, 4 to_destroy 3, 5 quarantined 2, 5 to_destroy 3")
	const lost = "2 ? ? quarantined 2|"
	equal(t, "BUY-05/S45 what has no place", noPlace(done.Unkept)+noPlace(s.receipt(t, first).Unkept), lost+lost)
	sent, err := s.confirmReceipt(t.Context(), till.Actor, first, purchaseapi.GoodsReceiptConfirm{Version: s.receipt(t, first).Version})
	equal(t, "BUY-05/S46 confirmed again", fmt.Sprint(err, sent.IsAgain, " ", noPlace(sent.Unkept)), "<nil> true "+lost)
	equal(t, "BUY-05/S43 the history", rows(t, pool, "select distinct concat_ws(' ', type, ref, reason, created_by) from stock.stock_movement where lot_id = 4 and type <> 'receive' order by 1"),
		fmt.Sprintf("quarantine_in purchase.goods_receipt_line:%d มาจากการแก้ใบรับ %s ซึ่งกักหรือรอทำลายไว้ 1, to_destroy purchase.goods_receipt_line:%[1]d มาจากการแก้ใบรับ %[2]s ซึ่งกักหรือรอทำลายไว้ 1", 4, *s.receipt(t, id).ReceiptNo))
	equal(t, "thrown away", refused(t, s.discardReceipt(t.Context(), till.Actor, s.corrected(t, till.Actor, first).Draft.Id, 1)), "")
	next := first
	for _, change := range []retyped{func(l []purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine {
		return append(l, productTwo(3, 900))
	}, asTyped} {
		next, done = s.again(t, next, change)
		equal(t, "BUY-05/S46 with a place for all now, and once more", rows(t, pool, "select string_agg(status || ' ' || qty, ', ' order by lot_id, status) from stock.stock_balance where qty > 0")+noPlace(done.Unkept),
			"quarantined 4, sellable 113, to_destroy 3, quarantined 2, to_destroy 3, quarantined 2, sellable 1")
	}
	for sql, refusal := range map[string]string{
		"insert into purchase.goods_receipt_unkept (receipt_id, lot_id, status, qty) values (%d, 1, 'to_destroy', 1)": "draft",
		"update purchase.goods_receipt_unkept set qty = 1 where receipt_id = %d":                                      "permission denied",
		"delete from purchase.goods_receipt_unkept where receipt_id = %d":                                             "permission denied",
	} {
		if err := s.db.Write(t.Context(), till.Actor, func(ctx context.Context, tx *db.Tx) error {
			_, err := tx.Exec(ctx, fmt.Sprintf(sql, first))
			return errors.Join(audit.Do(ctx, tx, receiptStarted, ""), err)
		}); !strings.Contains(fmt.Sprint(err), refusal) {
			t.Errorf("BUY-05/S47 %s: %v, want %s", sql, err, refusal)
		}
	}
}

func TestCorrectWithTwoLotsInOne(t *testing.T) {
	s, pool := checking(t)
	d := billOf(tablets(10, 100), tablets(10, 100), tablets(10, 100))
	for i, no := range []string{"MADE-UP-B", "MADE-UP-A", "MADE-UP-C"} {
		d.Lines[i].LotNo = &no
	}
	id := s.came(t, till, d)
	run(t, pool, apart(2, "quarantined", 3, "stock.made_up:1")+apart(3, "quarantined", 4, "stock.made_up:2"))
	_, done := s.again(t, id, func(l []purchaseapi.GoodsReceiptLine) []purchaseapi.GoodsReceiptLine {
		l[1].LotNo, l[1].Qty = new("MADE-UP-X"), new(int32(20))
		return l[:2]
	})
	equal(t, "BUY-05/S44 not in the first one, which is surely another", rows(t, pool, inShop)+noPlace(done.Unkept), "4 sellable 10, 5 quarantined 7, 5 sellable 13")
}

func TestCorrectNothingKeptApart(t *testing.T) {
	s, pool, id := arrived(t)
	_, done := s.again(t, id, asTyped)
	equal(t, "BUY-05/S43 nothing was kept apart", rows(t, pool, inShop)+noPlace(done.Unkept), "4 sellable 120, 5 sellable 5, 6 sellable 3")
	equal(t, "BUY-05/S43 and nothing else moved", rows(t, pool, "select string_agg(distinct type, ' ') || count(*) from stock.stock_movement")+rows(t, pool, "select count(*)::text from purchase.goods_receipt_unkept"), "receive void90")
}

func TestKeepApartFailsHalfWay(t *testing.T) {
	s, pool, id := arrived(t)
	run(t, pool, apart(1, "quarantined", 4, "stock.made_up:1")+apart(3, "quarantined", 2, "stock.made_up:3"))
	equal(t, "voided first", s.voids(t, till.Actor, id, why), "")
	draft, in := s.ready(t, id, asTyped)
	state := func() string {
		return rows(t, pool, inShop) + rows(t, pool, "select (count(*) + (select count(*) from stock.lot))::text from stock.stock_movement") + string(s.receipt(t, draft).Status)
	}
	before := state()
	run(t, pool, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on stock.stock_movement for each row when (new.type = 'quarantine_in' and new.status = 'quarantined' and new.qty_delta = 2) execute function public.fail()`)
	_, err := s.confirmReceipt(t.Context(), till.Actor, draft, in)
	equal(t, "BUY-05/S47", fmt.Sprint(strings.Contains(fmt.Sprint(err), "made up"), " ", state()), "true "+before)
	run(t, pool, "drop trigger fail on stock.stock_movement")
	equal(t, "BUY-05/S43 of a receipt that was voided before", s.confirm(t, till, draft, in.Version)[:3]+rows(t, pool, inShop), "RC-7 quarantined 4, 7 sellable 116, 8 sellable 5, 9 quarantined 2, 9 sellable 1")
}
