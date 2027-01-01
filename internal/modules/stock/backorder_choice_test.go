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

const (
	otherLot  = stockapi.LotUnfitNamedOtherLot
	otherDay  = stockapi.LotUnfitBoxDayDiffers
	noDay     = stockapi.LotUnfitLotDayUnknown
	wasOver   = stockapi.LotUnfitExpiredBeforeSale
	cameLater = stockapi.LotUnfitReceivedAfterSale
)

// chooses is the number of the request, or the refusal with how it is now.
func (s *Service) chooses(t *testing.T, who db.Actor, key byte, backorder, lot int64, qty int32, accepts ...stockapi.LotUnfit) string {
	t.Helper()
	return s.sends(t, who, key, backorder, stockapi.BackorderFillRequest{StaffId: who.Staff, LotId: lot, Qty: qty, Unfit: accepts})
}

func (s *Service) sends(t *testing.T, who db.Actor, key byte, backorder int64, in stockapi.BackorderFillRequest) string {
	t.Helper()
	out, err := s.fillByHand(t.Context(), who, backorder, [16]byte{key}, in)
	if no, is := errors.AsType[*notFilled](err); is {
		text := no.Code
		if no.Available != nil {
			text += fmt.Sprint(" ", *no.Available)
		}
		if no.Unfit != nil {
			text += fmt.Sprint(" ", *no.Unfit)
		}
		return text
	} else if p, is := errors.AsType[*problem.Problem](err); is {
		text := p.Code
		for _, f := range p.Fields {
			text += " " + f.Name
		}
		return text
	} else if err != nil {
		return said(err)
	}
	return fmt.Sprint(out.FillId)
}

func (s *Service) toChoose(t *testing.T, who db.Actor, backorder int64) string {
	t.Helper()
	out, err := s.backorderLots(t.Context(), who, backorder)
	if err != nil {
		return said(err)
	}
	all := []string{fmt.Sprint(out.Backorder.Id, " ", out.Backorder.Why, " ", out.Backorder.Qty)}
	for _, l := range out.Lots {
		all = append(all, fmt.Sprint(l.LotId, " ", orNone(l.LotNo), " ", orNone(l.ExpiresOn), " ", l.IsExpired, " ", orNone(l.ReceivedOn), " ", l.Qty, " ", l.Unfit))
	}
	return strings.Join(all, ", ")
}

func orNone(text *string) string {
	if text == nil {
		return "-"
	}
	return *text
}

func TestLotsToChoose(t *testing.T) {
	s, pool := holding(t)
	onBox, named := out(1, 1, 3), picked(out(2, 1, 2), 99, 2)
	onBox.OnBox = new("2099-05-31")
	s.soldOn(t, "2026-03-10", onBox, named)
	numbered := on(in(1, 1, 5, new("2099-05-31")), "2026-03-01")
	numbered.LotNo = new("MADE-UP 1")
	s.stocked(t, numbered, on(in(2, 1, 4, new("2026-03-09")), "2026-03-11"), on(in(3, 1, 6, nil), "2026-03-01"), on(in(4, 1, 1, nil), "2026-03-01"), on(in(5, 1, 1, nil), "2026-03-01"), on(in(6, 2, 9, nil), "2026-03-01"))
	if _, err := s.receive(t, branch, in(7, 1, 9, nil)); err != nil {
		t.Fatal(err)
	}
	equal(t, "one lot is empty, one is kept apart and some of one", s.take(t, owner, picked(out(3, 1, 1), 4, 1))+s.moved(t, owner, 5, 1, sell, hold, 1, "x1")+s.moved(t, owner, 3, 2, sell, hold, 4, "x1"), "[{sale.sale_line:3 4 1}]12")
	const lots = "2 - 2026-03-09 true 2026-03-11 4 [%s expired_before_sale received_after_sale], 1 MADE-UP 1 2099-05-31 false 2026-03-01 5 [%s], 3 - - false 2026-03-01 2 [%s]"
	equal(t, "BUY-04/S36 by the day on the box", s.toChoose(t, owner, 1), "1 fits_now 3, "+fmt.Sprintf(lots, "box_day_differs", "", "lot_day_unknown"))
	equal(t, "BUY-04/S36 of who named another lot", s.toChoose(t, helper, 2), "2 named_other_lot 2, "+fmt.Sprintf(lots, "named_other_lot", "named_other_lot", "named_other_lot"))
	for lot, want := range map[int64]string{4: "not_enough 0", 5: "not_enough 0", 6: "lot_not_found", 7: "lot_not_found", 99: "lot_not_found"} {
		equal(t, fmt.Sprint("BUY-04/S36 nobody can choose lot ", lot), s.chooses(t, owner, 1, 1, lot, 1, noDay), want)
	}
	equal(t, "BUY-04/S41 of another shop", s.toChoose(t, branch, 1)+s.chooses(t, branch, 1, 1, 7, 1), "problem: backorder_not_foundbackorder_not_found")
	run(t, pool, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 1, 2, 2, 1, 1)")
	equal(t, "BUY-04/S36 merged", s.toChoose(t, owner, 1)+"|"+s.chooses(t, owner, 1, 1, 1, 1), "1 lot_day_unknown 3, 6 - - false 2026-03-01 9 [lot_day_unknown]|lot_not_found") // of what it counts as now
	equal(t, "nothing was filled", rows(t, pool, waits)+rows(t, pool, "select id::text from stock.backorder_fill"), "1 3, 2 2")
}

func TestChooseTheLotThatWasKeptApart(t *testing.T) {
	s, pool := holding(t)
	s.stocked(t, in(1, 1, 5, nil)) // nobody knows when it came
	s.moved(t, owner, 1, 1, sell, hold, 5, "x1")
	s.soldOn(t, "2026-03-10", picked(out(1, 1, 3), 1, 3))
	equal(t, "it may be sold again", s.moved(t, druggist, 1, 2, hold, sell, 5, "x1"), "2")
	const its = "[named_lot_was_held received_after_sale]"
	equal(t, "BUY-04/S33 BUY-04/S36 the seller named this one", s.toChoose(t, owner, 1), "1 named_lot_was_held 3, 1 - - false - 5 "+its)
	out, err := s.backorderLots(t.Context(), owner, 1)
	equal(t, "BUY-04/S36 when it was recorded", fmt.Sprint(err, " ", out.Lots[0].RecordedOn), "<nil> "+rows(t, pool, "select (now() at time zone 'Asia/Bangkok')::date::text"))
	equal(t, "BUY-04/S38", s.chooses(t, owner, 1, 1, 1, 3, otherLot, cameLater)+"|"+s.chooses(t, owner, 1, 1, 1, 3, stockapi.LotUnfitNamedLotWasHeld, cameLater), "unfit_other "+its+"|1")
	equal(t, "BUY-04/S38 what is kept", rows(t, pool, "select unfit::text from stock.backorder_fill"), "{named_lot_was_held,received_after_sale}")
}

func TestChooseALot(t *testing.T) {
	s, pool := holding(t)
	onBox := out(1, 1, 5)
	onBox.OnBox = new("2099-05-31")
	s.soldOn(t, "2026-03-10", onBox, picked(out(2, 1, 4), 99, 4))
	s.stocked(t, on(in(1, 1, 3, new("2099-05-31")), "2026-03-01"), on(in(2, 1, 9, new("2026-03-09")), "2026-03-11"), on(in(3, 1, 9, nil), "2026-03-01"), on(in(4, 2, 9, nil), "2026-03-01"))
	request := func(asked int64, lot int64, qty int32) stockapi.BackorderFillRequest {
		return stockapi.BackorderFillRequest{StaffId: asked, LotId: lot, Qty: qty, Unfit: []stockapi.LotUnfit{}}
	}
	for _, one := range []struct{ scenario, got, want string }{
		{"BUY-04/S37 no number", s.chooses(t, owner, 1, 1, 1, 0), "invalid qty"},
		{"BUY-04/S38 no such reason", s.chooses(t, owner, 1, 1, 1, 1, "merged"), "invalid unfit"},
		{"BUY-04/S37 more than the lot has", s.chooses(t, owner, 1, 1, 1, 4), "not_enough 3"},
		{"BUY-04/S37 more than waits", s.chooses(t, owner, 1, 1, 3, 6, noDay), "backorder_filled 5"},
		{"BUY-04/S39 of who worked here before", s.sends(t, owner, 1, 1, request(4, 1, 2)), "asked_before"},
		{"BUY-04/S37 a part, by an assistant", s.chooses(t, helper, 1, 1, 1, 2), "1"},
		{"BUY-04/S39 again", s.chooses(t, helper, 1, 1, 1, 2), "1"},
		{"BUY-04/S39 again, and somebody else works here now", s.sends(t, owner, 1, 1, request(4, 1, 2)), "1"},
		{"BUY-04/S39 another number", s.chooses(t, helper, 1, 1, 1, 1), "request_reused"},
		{"BUY-04/S39 another lot", s.chooses(t, helper, 1, 1, 3, 2), "request_reused"},
		{"BUY-04/S39 another backorder", s.chooses(t, helper, 1, 2, 1, 2), "request_reused"},
		{"BUY-04/S39 other reasons", s.chooses(t, helper, 1, 1, 1, 2, noDay), "request_reused"},
		{"BUY-04/S38 none accepted", s.chooses(t, owner, 2, 1, 2, 1), "unfit_other [box_day_differs expired_before_sale received_after_sale]"},
		{"BUY-04/S38 not all", s.chooses(t, owner, 2, 1, 2, 1, otherDay, wasOver), "unfit_other [box_day_differs expired_before_sale received_after_sale]"},
		{"BUY-04/S38 one that it does not have", s.chooses(t, owner, 2, 1, 1, 1, otherDay), "unfit_other []"},
		{"BUY-04/S38 all, in any order", s.chooses(t, owner, 2, 1, 2, 1, cameLater, otherDay, wasOver), "2"},
		{"BUY-04/S39 again, in another order", s.chooses(t, owner, 2, 1, 2, 1, wasOver, cameLater, otherDay), "2"},
		{"BUY-04/S38 no day", s.chooses(t, owner, 3, 1, 3, 1, noDay), "3"},
		{"BUY-04/S38 the seller named another", s.chooses(t, druggist, 4, 2, 3, 4, otherLot), "4"},
		{"BUY-04/S37 all of it is filled", s.chooses(t, owner, 5, 2, 3, 1, otherLot), "backorder_filled 0"},
		{"BUY-04/S36 nothing waits any more", s.toChoose(t, owner, 2), "problem: backorder_filled"},
		{"BUY-04/S39 the first again, after others", s.chooses(t, helper, 1, 1, 1, 2), "1"},
	} {
		equal(t, one.scenario, one.got, one.want)
	}
	equal(t, "BUY-04/S37 what is left", rows(t, pool, waits)+"|"+has(t, pool), "1 1|1 sellable 1, 2 sellable 8, 3 sellable 4, 4 sellable 9")
	equal(t, "BUY-04/S37 the movements", rows(t, pool, filled), "sale.sale_line:1 1 -2 stock.backorder_fill:1 t 4, sale.sale_line:1 2 -1 stock.backorder_fill:2 t 1 expired_when_sold, sale.sale_line:1 3 -1 stock.backorder_fill:3 t 1, sale.sale_line:2 3 -4 stock.backorder_fill:4 t 3")
	equal(t, "BUY-04/S37 BUY-04/S38 the requests", rows(t, pool, "select concat_ws(' ', backorder_id, lot_id, qty, unfit, created_by, created_at > now() - interval '1 minute') from stock.backorder_fill order by id"),
		"1 1 2 {} 4 t, 1 2 1 {box_day_differs,expired_before_sale,received_after_sale} 1 t, 1 3 1 {lot_day_unknown} 1 t, 2 3 4 {named_other_lot} 3 t")
	run(t, pool, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 1, 2, 2, 1, 1)")
	equal(t, "BUY-04/S39 again, and the product was merged since", s.chooses(t, helper, 1, 1, 1, 2), "1")
	for _, sql := range []string{"update stock.backorder_fill set qty = 1", "delete from stock.backorder_fill"} {
		err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, sql); return err })
		equal(t, "BUY-04/S37 "+sql, said(err), "42501 ")
	}
}

func TestChooseALotAtOnce(t *testing.T) {
	s, pool := holding(t)
	day := "2026-03-10"
	s.soldOn(t, day, out(1, 1, 3), out(2, 1, 3), out(3, 1, 3), out(4, 1, 3), out(5, 1, 3))
	s.stocked(t, on(in(1, 1, 20, nil), "2026-03-01"))
	choose := func(key byte, backorder, lot int64, qty int32) func() string {
		return func() string { return s.chooses(t, owner, key, backorder, lot, qty) }
	}
	equal(t, "BUY-04/S40 two people", s.atOnce(t, pool, choose(1, 1, 1, 2), choose(2, 1, 1, 2)), "1|backorder_filled 1")
	equal(t, "BUY-04/S40 the same twice", s.atOnce(t, pool, choose(3, 1, 1, 1), choose(3, 1, 1, 1)), "2|2")
	back := func(line int) func() string {
		return func() (text string) {
			err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
				missing, err := s.TakeBack(ctx, tx, fmt.Sprintf("sale.sale_return:%d", line), nil, []Unfilled{{fmt.Sprintf("sale.sale_line:%d", line), 2, 0}})
				text = fmt.Sprint("missing ", missing)
				return err
			})
			if err != nil {
				return said(err)
			}
			return text
		}
	}
	equal(t, "BUY-04/S40 the return first", s.atOnce(t, pool, back(2), choose(4, 2, 1, 2)), "missing 0|backorder_filled 1")
	equal(t, "BUY-04/S40 the return second", s.atOnce(t, pool, choose(5, 3, 1, 2), back(3)), "3|missing 1")
	equal(t, "what is left", rows(t, pool, waits)+"|"+has(t, pool), "2 1, 4 3, 5 3|1 sellable 15")
	sell := func(line int, qty int32) func() string {
		return func() string { return s.take(t, owner, out(line, 1, qty)) }
	}
	equal(t, "BUY-04/S40 the bill first", s.atOnce(t, pool, sell(6, 13), choose(6, 4, 1, 3)), "[{sale.sale_line:6 1 13}]|not_enough 2")
	equal(t, "BUY-04/S40 the bill second", s.atOnce(t, pool, choose(7, 4, 1, 2), sell(7, 1)), "4|[] short [{sale.sale_line:7 1}]")
	s.stocked(t, on(in(2, 1, 1, nil), "2026-03-01"))
	comes := func(ref int) func() string {
		return func() string { s.comes(t, on(in(ref, 1, 2, nil), "2026-03-01")); return "came" }
	}
	equal(t, "BUY-04/S40 the receipt second", s.atOnce(t, pool, choose(8, 2, 2, 1), comes(3)), "5|came")
	equal(t, "BUY-04/S40 it fills only what still waits", rows(t, pool, waits)+"|"+has(t, pool), "5 2, 6 1|")
	s.stocked(t, on(in(4, 1, 2, nil), "2026-03-01"))
	equal(t, "BUY-04/S40 the receipt first", s.atOnce(t, pool, comes(5), choose(9, 5, 4, 2)), "came|backorder_filled 0")
	equal(t, "BUY-04/S40 no more than waits, no more than a lot has", rows(t, pool, waits)+"|"+has(t, pool), "6 1|4 sellable 2")
}
