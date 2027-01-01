package stock

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// toFill is what one request would fill of what came in these lots.
func (s *Service) toFill(t *testing.T, came Came) (text string) {
	t.Helper()
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		late, err := LateFor(ctx, r, came)
		text = fmt.Sprintf("%d lines, %d partly, %d later", late.Lines, late.Partly, late.Later)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return text
}

// fillsLate is what a document does, without its lock.
func (s *Service) fillsLate(t *testing.T, who db.Actor, key byte, asked int64, came Came) string {
	t.Helper()
	var out Filled
	err := s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) (err error) {
		is := false
		if out, is, err = LateFilled(ctx, tx, [16]byte{key}, came); err != nil || is {
			return err
		}
		out, err = s.FillLate(ctx, tx, [16]byte{key}, asked, came)
		return err
	})
	if err != nil {
		return said(err)
	}
	return fmt.Sprintf("%d closed, %d partly, %d open", out.Closed, out.Partly, out.StillOpen)
}

const requests = "select concat_ws(' ', backorder_id, lot_id, qty, unfit, created_by) from stock.backorder_fill order by id"

func TestFillLate(t *testing.T) {
	s, pool := holding(t)
	onBox := out(3, 1, 1)
	onBox.OnBox = new("2099-06-30")
	s.soldOn(t, "2026-03-09", out(1, 1, 6))
	s.soldOn(t, "2026-03-08", out(2, 1, 3))
	s.soldOn(t, "2026-03-07", onBox, picked(out(4, 1, 1), 99, 1), out(5, 2, 2))
	s.stocked(t, on(in(1, 1, 2, new("2099-02-01")), "2026-03-10"), on(in(2, 1, 9, new("2026-03-08")), "2026-03-10"), on(in(3, 1, 3, new("2099-01-01")), "2026-03-10"),
		on(in(4, 1, 5, new("2099-01-01")), "2026-03-10"), on(in(5, 1, 50, nil), "2026-03-01"), on(in(6, 1, 50, new("2099-01-01")), "2026-03-10"))
	s.moved(t, owner, 4, 1, sell, hold, 5, "x1")
	came := Came{[]int64{1, 2}, []int64{4, 3, 2, 1}} // 5 and 6 came in with others. 2 was over on the day after the sale of line 2, and 4 is kept apart
	equal(t, "BUY-04/S48 only what the day alone speaks against", s.toFill(t, came), "2 lines, 1 partly, 0 later")
	equal(t, "BUY-04/S48 nothing but other lots", s.toFill(t, Came{[]int64{2}, []int64{1}})+"|"+s.toFill(t, Came{[]int64{1}, []int64{5}}), "0 lines, 0 partly, 0 later|0 lines, 0 partly, 0 later")
	equal(t, "BUY-04/S74 of who worked here before", s.fillsLate(t, owner, 1, 4, came), "problem: asked_before")
	equal(t, "nothing was recorded", rows(t, pool, requests), "")
	const first = "1 closed, 1 partly, 4 open"
	equal(t, "BUY-04/S72", s.fillsLate(t, helper, 1, 4, came), first)
	equal(t, "BUY-04/S72 what was sold first, from what expires first", rows(t, pool, requests), "2 2 3 {received_after_sale} 4, 1 3 3 {received_after_sale} 4, 1 1 2 {received_after_sale} 4")
	equal(t, "BUY-04/S72 as what somebody chose by hand", rows(t, pool, filled), "sale.sale_line:1 1 -2 stock.backorder_fill:3 t 4, sale.sale_line:1 3 -3 stock.backorder_fill:2 t 4, sale.sale_line:2 2 -3 stock.backorder_fill:1 t 4 expired_since")
	equal(t, "BUY-04/S72 what the lots keep", has(t, pool), "2 sellable 6, 4 quarantined 5, 5 sellable 50, 6 sellable 50")
	equal(t, "BUY-04/S76 nothing more", s.toFill(t, came)+"|"+s.fillsLate(t, helper, 2, 4, came), "0 lines, 0 partly, 0 later|problem: nothing_to_fill")
	equal(t, "BUY-04/S74 again, for who works here now", s.fillsLate(t, owner, 1, 4, came), first)
	equal(t, "BUY-04/S74 for other goods", s.fillsLate(t, helper, 1, 4, Came{[]int64{1}, []int64{5}}), "problem: request_reused")

	// Since then: a sale, a return of what waits, and a lot chosen by hand.
	s.soldOn(t, "2026-03-09", out(6, 2, 1))
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.TakeBack(ctx, tx, "sale.sale_return:1", nil, []Unfilled{{"sale.sale_line:1", 1, 0}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "chosen by hand", s.chooses(t, owner, 9, 4, 5, 1, otherLot), "4")
	equal(t, "BUY-04/S74 again, whatever came since", s.fillsLate(t, helper, 1, 4, came), first)
	equal(t, "BUY-04/S74 the goods moved once", rows(t, pool, requests), "2 2 3 {received_after_sale} 4, 1 3 3 {received_after_sale} 4, 1 1 2 {received_after_sale} 4, 4 5 1 {named_other_lot} 1")

	s.stocked(t, on(in(7, 2, 9, nil), "2026-03-10"))
	two := Came{[]int64{2}, []int64{7}}
	equal(t, "before it is merged", s.toFill(t, two), "2 lines, 0 partly, 0 later")
	run(t, pool, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 2, 1, 1, 1, 1)")
	equal(t, "BUY-04/S76 merged", s.toFill(t, two)+"|"+s.fillsLate(t, owner, 3, 1, two), "0 lines, 0 partly, 0 later|problem: nothing_to_fill")
}

func TestFillLateMany(t *testing.T) {
	s, pool := holding(t)
	sales := []Sale{}
	for i := range 203 {
		sales = append(sales, out(i+1, 1, 2))
	}
	s.soldOn(t, "2026-03-09", sales...)
	s.stocked(t, on(in(1, 1, 399, new("2099-01-01")), "2026-03-10"), on(in(2, 1, 2, nil), "2026-03-10"), on(in(3, 1, 4, nil), "2026-03-10"))
	came := Came{[]int64{1}, []int64{1, 2, 3}} // the last one of these and the first one of the rest take from two lots
	equal(t, "BUY-04/S77 so many at once", s.toFill(t, came), "200 lines, 0 partly, 3 later")
	equal(t, "BUY-04/S77 the first ones", s.fillsLate(t, owner, 1, 1, came), "200 closed, 0 partly, 3 open")
	equal(t, "BUY-04/S77 what one got from two lots", rows(t, pool, "select count(*)::text from stock.backorder_fill")+" "+rows(t, pool, "select min(backorder_id)::text from stock.backorder_left where qty > 0"), "201 201")
	equal(t, "BUY-04/S77 BUY-04/S74 again", s.fillsLate(t, owner, 1, 1, came), "200 closed, 0 partly, 3 open")
	equal(t, "BUY-04/S77 the rest", s.toFill(t, came)+"|"+s.fillsLate(t, owner, 2, 1, came), "3 lines, 1 partly, 0 later|2 closed, 1 partly, 1 open")
}

func TestFillLateAtOnce(t *testing.T) {
	s, pool := holding(t)
	s.soldOn(t, "2026-03-09", out(1, 1, 3), out(2, 1, 3), out(3, 1, 3))
	s.stocked(t, on(in(1, 1, 5, nil), "2026-03-10"))
	came := Came{[]int64{1}, []int64{1}}
	press := func(key byte) func() string {
		return func() string { return s.fillsLate(t, owner, key, 1, came) }
	}
	late := stockapi.LotUnfitReceivedAfterSale
	equal(t, "BUY-04/S73 BUY-04/S75 somebody chose a lot first", s.atOnce(t, pool, func() string { return s.chooses(t, owner, 9, 1, 1, 3, late) }, press(1)), "1|0 closed, 1 partly, 2 open")
	s.stocked(t, on(in(2, 1, 9, nil), "2026-03-10"))
	came.Lots = []int64{1, 2}
	got := s.atOnce(t, pool, func() string {
		err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			_, err := s.TakeBack(ctx, tx, "sale.sale_return:1", nil, []Unfilled{{"sale.sale_line:2", 1, 0}})
			return err
		})
		return fmt.Sprint(err)
	}, press(2))
	equal(t, "BUY-04/S73 BUY-04/S75 a customer brought it back first", got, "<nil>|1 closed, 0 partly, 0 open")
	equal(t, "nothing waits", rows(t, pool, waits)+"|"+has(t, pool), "|2 sellable 6")
	s.soldOn(t, "2026-03-09", out(4, 1, 8))
	s.stocked(t, on(in(3, 1, 1, nil), "2026-03-10"))
	came.Lots = []int64{3}
	equal(t, "BUY-04/S75 two people", s.atOnce(t, pool, press(3), press(4)), "0 closed, 1 partly, 1 open|problem: nothing_to_fill")
	s.stocked(t, on(in(4, 1, 1, nil), "2026-03-10"))
	came.Lots = []int64{4}
	equal(t, "BUY-04/S73 BUY-04/S75 a bill took the goods first", s.atOnce(t, pool, func() string { return s.take(t, owner, out(5, 1, 1)) }, press(5)), "[{sale.sale_line:5 4 1}]|problem: nothing_to_fill")
	s.stocked(t, on(in(5, 1, 9, nil), "2026-03-10"))
	came.Lots = []int64{5}
	comes := func() string { s.comes(t, on(in(6, 1, 9, nil), "2026-03-01")); return "came" } // of a day before the sale, so it fills by itself
	equal(t, "BUY-04/S73 BUY-04/S75 another receipt came first", s.atOnce(t, pool, comes, press(6)), "came|problem: nothing_to_fill")
	if left := has(t, pool); strings.Contains(left, "-") {
		t.Errorf("BUY-04/S75 %s", left)
	}
}

func TestFillLateFailsHalfWay(t *testing.T) {
	s, pool := holding(t)
	s.soldOn(t, "2026-03-09", out(1, 1, 3), out(2, 1, 3))
	s.stocked(t, on(in(1, 1, 9, nil), "2026-03-10"))
	run(t, pool, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on stock.stock_movement for each row when (new.backorder_id = 2) execute function public.fail()`)
	got := s.fillsLate(t, owner, 1, 1, Came{[]int64{1}, []int64{1}})
	equal(t, "BUY-04/S72 all or nothing", fmt.Sprint(strings.HasPrefix(got, "P0001"), " ", rows(t, pool, waits), "|", rows(t, pool, requests), "|", has(t, pool)), "true 1 3, 2 3||1 sellable 9")
}

// One press must not put back what somebody took out of a lot by hand.
func TestFillLateLeavesWhatWasUndone(t *testing.T) {
	s, pool, _ := mistaken(t)
	s.soldOn(t, "2026-03-08", out(1, 1, 3))
	s.soldOn(t, "2026-03-09", out(2, 1, 2))
	s.stocked(t, on(in(1, 1, 9, new("2099-01-01")), "2026-03-10"))
	came := Came{[]int64{1}, []int64{1}}
	const first, fill = "2 closed, 0 partly, 0 open", "select id from stock.stock_movement where backorder_id = 1 and type = 'sale'"
	equal(t, "BUY-04/S72", s.fillsLate(t, owner, 1, 1, came), first)
	var id int64
	if _, err := fmt.Sscan(rows(t, pool, fill), &id); err != nil {
		t.Fatal(err)
	}
	equal(t, "undone", s.undoes(t, owner, 9, id, 3, "สมมติ"), "sellable")
	again := func() string {
		err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			_, _, err := LateFilled(ctx, r, [16]byte{1}, came)
			return err
		})
		if p, is := errors.AsType[*problem.Problem](err); is {
			return p.Code + " " + p.Message
		}
		return fmt.Sprint(err)
	}
	const undone = "fill_undone คำขอนี้บันทึกไปแล้ว แต่มีคนถอนออก 1 รายการในภายหลัง ในนั้นตอนนี้ยังค้าง %d รายการ ไม่ได้ปิดซ้ำ"
	equal(t, "BUY-04/S86 the first request again", again()+"|"+s.fillsLate(t, owner, 1, 1, came)+"|"+rows(t, pool, waits)+"|"+has(t, pool), fmt.Sprintf(undone, 1)+"|problem: fill_undone|1 3|1 sellable 7")
	equal(t, "BUY-04/S87 not into the lot that it was taken out of", s.toFill(t, came)+"|"+s.fillsLate(t, owner, 2, 1, came), "0 lines, 0 partly, 0 later|problem: nothing_to_fill")
	s.stocked(t, on(in(2, 1, 4, new("2099-02-01")), "2026-03-10"))
	both := Came{[]int64{1}, []int64{1, 2}}
	equal(t, "BUY-04/S87 but into another lot of the receipt", s.toFill(t, both)+"|"+s.fillsLate(t, owner, 3, 1, both), "1 lines, 0 partly, 0 later|1 closed, 0 partly, 0 open")
	equal(t, "what the lots keep", has(t, pool), "1 sellable 7, 2 sellable 1")
	equal(t, "BUY-04/S86 the first request again when nothing of it waits, and the other", again()+"|"+s.fillsLate(t, owner, 3, 1, both), fmt.Sprintf(undone, 0)+"|1 closed, 0 partly, 0 open")
}
