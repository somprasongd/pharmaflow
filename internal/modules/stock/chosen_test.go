package stock

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// chosen tells each as "number, who, product, lot, when it was sold and came, quantity, how many of it were taken out again, what was against it".
func (s *Service) chosen(t *testing.T, who db.Actor, by *int64) string {
	t.Helper()
	all := []string{}
	if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
		rows, total, err := ChosenBetween(ctx, r, time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(3000, 1, 1, 0, 0, 0, 0, time.UTC), by)
		all = append(all, fmt.Sprint(total))
		for _, one := range rows {
			all = append(all, fmt.Sprint(one.ID, " ", orNone(one.StaffName), " ", one.Product, " ", orNone(one.LotNo), " ", one.SoldAt.In(time.UTC).Format("01-02"), " ", orNone(one.ReceivedOn), " ", one.Qty, " ", one.Undone, " ", one.Unfit))
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return strings.Join(all, ", ")
}

func TestWhoChoseALotDespiteAWarning(t *testing.T) {
	const over, after = stockapi.LotUnfitExpiredBeforeSale, stockapi.LotUnfitReceivedAfterSale
	s, pool, back := mistaken(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 5), out(2, 1, 5), out(3, 1, 5), out(4, 1, 5), out(5, 1, 5), out(6, 2, 2), out(7, 2, 2))
	early, late := on(in(2, 1, 9, new("2099-01-01")), "2026-03-01"), on(in(1, 1, 30, new("2026-03-01")), "2026-03-11")
	late.LotNo = new("MADE-UP 1")
	s.stocked(t, late, early, on(in(3, 1, 5, nil), "2026-03-12"), on(in(4, 2, 4, nil), "2026-03-12"))
	equal(t, "BUY-04/S125 nobody chose yet", s.chosen(t, owner, nil), "0")
	equal(t, "chosen", fmt.Sprint(s.chooses(t, helper, 1, 1, 1, 5, over, after), s.chooses(t, helper, 2, 2, 2, 5), s.chooses(t, owner, 3, 3, 1, 5, after, over), s.chooses(t, helper, 4, 4, 1, 5, over, after), s.chooses(t, helper, 5, 5, 3, 5, after)), "12345")
	const first, third, fourth, fifth = "1 สมมติ ผู้ช่วย 1 MADE-UP 1 03-09 2026-03-11 5 %d [expired_before_sale received_after_sale]", "3 สมมติ เจ้าของ 1 MADE-UP 1 03-09 2026-03-11 5 %d [expired_before_sale received_after_sale]",
		"4 สมมติ ผู้ช่วย 1 MADE-UP 1 03-09 2026-03-11 5 %d [expired_before_sale received_after_sale]", "5 สมมติ ผู้ช่วย 1 - 03-09 2026-03-12 5 %d [received_after_sale]"
	list := func(format string, undone ...any) string { return fmt.Sprintf(format, undone...) }
	equal(t, "BUY-04/S124 BUY-04/S125 BUY-04/S127 each with all that was against it, the last first, the one that only came after the sale at the end, and not the one with nothing", s.chosen(t, owner, nil), list("4, "+fourth+", "+third+", "+first+", "+fifth, 0, 0, 0, 0))

	ids := strings.Split(rows(t, pool, fillIDs), ", ")
	undo := func(key byte, nth int, qty int32) string {
		id := int64(0)
		_, _ = fmt.Sscan(ids[nth-1], &id)
		return s.undoes(t, owner, key, id, qty, "ผิดล็อต สมมติ")
	}
	s.brings(t, back, 1, 3, 1, Sellable, 2)
	s.brings(t, back, 2, 4, 1, Sellable, 2)
	equal(t, "undone", undo(11, 1, 5)+" "+undo(13, 3, 3)+" "+s.voids(t, 3), "quarantined quarantined [] 1|<nil> 1")
	equal(t, "BUY-04/S125 all undone, a part after customers brought some back, only brought back, and the receipt voided", s.chosen(t, owner, nil), list("4, "+fourth+", "+third+", "+first+", "+fifth, 0, 3, 5, 5))
	equal(t, "BUY-04/S126 only what this person chose, and another shop", s.chosen(t, owner, new(owner.Staff))+"|"+s.chosen(t, branch, nil), list("1, "+third, 3)+"|0")

	equal(t, "one press for a receipt", s.fillsLate(t, helper, 20, helper.Staff, Came{[]int64{2}, []int64{4}}), "2 closed, 0 partly, 0 open")
	equal(t, "BUY-04/S127 as many as were recorded", s.chosen(t, owner, nil)[:2]+rows(t, pool, "select count(*)::text from stock.backorder_fill where is_whole"), "6,2")
}

func TestAnEndThatWasTakenBackIsSaidSo(t *testing.T) {
	s, pool := holding(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 5), out(2, 1, 3))
	again, part := ending{backorder: 1, qty: 5, reason: noGoods}, ending{backorder: 2, qty: 3, reason: noGoods}
	undo := func(key byte, id int64) string {
		return s.asks(t, owner, key, ending{undoes: id, reason: "มาแล้ว สมมติ"})
	}
	equal(t, "ended", s.asks(t, owner, 1, again)+" "+s.asks(t, owner, 2, part)+" "+s.bringsBack(t, 1, 2, 1), "1:5 2:3 missing 0")
	equal(t, "BUY-04/S128 nobody took it back", s.asks(t, owner, 1, again)+" "+s.asks(t, owner, 2, part), "1:5 2:3")
	equal(t, "taken back", undo(3, 1)+" "+undo(4, 2), "4:5 5:2")
	was := rows(t, pool, dropped)
	equal(t, "BUY-04/S128 all of it, and a part", s.asks(t, owner, 1, again)+" "+s.asks(t, owner, 2, part), "end_undone 5 end_undone 2")
	again.staff = helper.Staff
	equal(t, "BUY-04/S128 whoever asked", s.asks(t, owner, 1, again), "end_undone 5")
	equal(t, "BUY-04/S128 another number, and the taking back again", s.asks(t, owner, 1, ending{backorder: 1, qty: 4, reason: noGoods})+" "+undo(3, 1), "request_reused 4:5")
	equal(t, "BUY-04/S128 nothing is recorded, and it still waits", rows(t, pool, dropped)+"|"+rows(t, pool, waits), was+"|1 5, 2 2")
	s.comes(t, on(in(1, 1, 9, nil), "2026-03-01"))
	equal(t, "BUY-04/S128 nothing waits any more", s.asks(t, owner, 1, again), "end_undone 0")
}
