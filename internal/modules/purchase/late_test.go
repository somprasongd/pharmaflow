package purchase

import (
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// late is a bill of the day after the sales of sold.
func late(lines ...purchaseapi.GoodsReceiptLine) purchaseapi.GoodsReceiptDetails {
	d := billOf(lines...)
	d.ReceivedOn = new("2026-02-01")
	return d
}

func (s *Service) fills(t *testing.T, who db.Actor, id int64, key byte) string {
	t.Helper()
	out, err := s.fillSold(t.Context(), who, id, [16]byte{key}, who.Staff)
	if err != nil {
		return refused(t, err)
	}
	return fmt.Sprintf("%d closed, %d partly, %d open", out.Closed, out.Partly, out.StillOpen)
}

func (s *Service) offers(t *testing.T, id int64) string {
	t.Helper()
	of := s.receipt(t, id).ToFill
	if of == nil {
		return "none"
	}
	return fmt.Sprintf("%d lines, %d partly, %d later", of.Lines, of.Partly, of.Later)
}

func TestFillSold(t *testing.T) {
	s, pool := checking(t)
	s.sold(t, 1, 1, 2)
	s.sold(t, 2, 1, 9)
	s.sold(t, 3, 2, 1)
	other, id := s.came(t, till, late(tablets(1, 100))), s.came(t, till, late(tablets(5, 500), productTwo(3, 900)))
	draft := s.accepted(t, late(tablets(5, 500)))
	equal(t, "BUY-04/S48 BUY-04/S76", s.offers(t, id)+"|"+s.offers(t, draft), "3 lines, 1 partly, 0 later|none")
	equal(t, "BUY-04/S76 a draft, and one of another shop", s.fills(t, till.Actor, draft, 1)+" "+s.fills(t, db.Actor{Shop: 2, Staff: 2}, id, 1), "receipt_draft receipt_not_found")
	was := before(s.receipt(t, id).SoldBefore)
	equal(t, "BUY-04/S72", s.fills(t, till.Actor, id, 1), "2 closed, 1 partly, 1 open")
	equal(t, "BUY-04/S72 only with the lots of this receipt", rows(t, pool, waits)+"|"+rows(t, pool, inShop), "2 6|1 sellable 1, 3 sellable 2")
	equal(t, "BUY-04/S22 what it says of when it was confirmed", before(s.receipt(t, id).SoldBefore), was)
	equal(t, "BUY-04/S74 again, and of another receipt", s.fills(t, till.Actor, id, 1)+"|"+s.fills(t, till.Actor, other, 1), "2 closed, 1 partly, 1 open|request_reused")
	equal(t, "BUY-04/S76 nothing is left", s.offers(t, id)+"|"+s.fills(t, till.Actor, id, 2), "none|nothing_to_fill")
	equal(t, "BUY-04/S25 voided, so all of it waits again", s.voids(t, till.Actor, id, why)+"|"+rows(t, pool, waits)+"|"+rows(t, pool, inShop), "|1 2, 2 9, 3 1|1 sellable 1")
	equal(t, "BUY-04/S74 the first request again after that", s.fills(t, till.Actor, id, 1)+"|"+rows(t, pool, waits), "receipt_voided|1 2, 2 9, 3 1")
	equal(t, "BUY-04/S76 voided", s.offers(t, id)+"|"+s.fills(t, till.Actor, id, 3), "none|receipt_voided")
	run(t, pool, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'receive-goods', false)") // after the guard let the request in
	equal(t, "BUY-04/S76 the right has ended", s.fills(t, helper, id, 4), "forbidden")
}

func TestFillSoldAtOnce(t *testing.T) {
	s, pool := checking(t)
	by := till.Actor
	by.Device = 2 // or both would wait for the session of one
	const hold = "select pg_advisory_xact_lock(hashtextextended('stock.product 1 1', 0))"
	s.sold(t, 1, 1, 8)
	s.sold(t, 2, 2, 8)
	// Each waits for the goods of the other, in another order.
	one, two := s.came(t, till, late(tablets(5, 500), productTwo(5, 500))), s.came(t, till, late(productTwo(5, 500), tablets(5, 500)))
	got := bothWait(t, pool, hold, func() string { return s.fills(t, till.Actor, one, 1) }, func() string { return s.fills(t, by, two, 2) })
	equal(t, "BUY-04/S75 from two receipts", got[0] == "0 closed, 2 partly, 2 open" && got[1] == "2 closed, 0 partly, 0 open" || got[1] == "0 closed, 2 partly, 2 open" && got[0] == "2 closed, 0 partly, 0 open", true)
	equal(t, "BUY-04/S75 no more than waited", rows(t, pool, waits)+"|"+rows(t, pool, "select sum(qty)::text from stock.stock_balance"), "|4")

	s.sold(t, 3, 1, 9) // 2 of them from what was left
	id := s.came(t, till, late(tablets(5, 500)))
	got = bothWait(t, pool, "select from purchase.goods_receipt where id = "+fmt.Sprint(id)+" for update", func() string { return s.fills(t, till.Actor, id, 3) }, func() string { return s.voids(t, by, id, why) })
	if all := strings.Join(got, "|"); all != "receipt_voided|" && all != "0 closed, 1 partly, 1 open|" {
		t.Errorf("BUY-04/S75 with who voids it: %s", all)
	}
	s.sold(t, 4, 2, 9)
	id = s.came(t, till, late(productTwo(5, 500)))
	got = bothWait(t, pool, "select from purchase.goods_receipt where id = "+fmt.Sprint(id)+" for update", func() string { return s.fills(t, till.Actor, id, 4) }, func() string { return s.fills(t, by, id, 4) })
	equal(t, "BUY-04/S74 BUY-04/S75 the same request twice at once", strings.Join(got, "|"), "0 closed, 1 partly, 1 open|0 closed, 1 partly, 1 open")
}
