package sale

import (
	"fmt"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
)

const (
	linesBack = "select concat_ws(' ', coalesce(lot_id::text, '-'), qty_base, condition) from sale.sale_return_line order by id"
	whyLook   = "select concat_ws(' ', why, qty) from sale.sale_check where return_id is not null order by return_id, id"
	apart     = "select concat_ws(' ', qty, apart) from stock.backorder_drop order by id"
)

// tooFew is a shop that had 3 of lot 1, and sold 5 of it in each of these bills: the first got all 3.
func tooFew(t *testing.T, bills int) shop {
	t.Helper()
	s := setup(t)
	s.receive(t, 1, 1, 3, nil, nil)
	for i := range bills {
		s.record(t, till, byte(i+1), bill(i+1, pieces(1, 5, 1, 5)))
	}
	return s
}

// alone is return n of a device without the server, which sends it twice, of bill 1 and with the money that its goods come to.
func (s shop) alone(t *testing.T, n int, its ...saleapi.BillReturnLine) string {
	t.Helper()
	qty := int64(0)
	for _, l := range its {
		qty += int64(l.Qty)
	}
	one := took(n, 1, fields{"lines": lines(its...), "amountSatang": qty * 1000, "payments": inWays(qty * 1000)})
	first := s.brings(t, 1, "", one)
	equal(t, "BIL-03/S136 again", s.brings(t, 1, "", one), first)
	return first
}

func TestTheNamedLotHadTooFew(t *testing.T) {
	for name, all := range map[string][]int32{"at once": {5}, "the lot first": {3, 2}, "over the lot": {4, 1}, "in three": {1, 3, 1}} {
		s := tooFew(t, 1)
		equal(t, "BIL-03/S134 before", s.rows(t, waiting)+"|"+s.rows(t, balances), "1:2|")
		for i, qty := range all {
			equal(t, "BIL-03/S134 BIL-03/S136 "+name, s.alone(t, i+1, back(1, 1, qty, unchecked)), "ok")
		}
		equal(t, "BIL-03/S134 nothing waits, and nobody has to look: "+name, s.rows(t, waiting)+"|"+s.rows(t, balances)+"|"+s.rows(t, whyLook), "1:0|1 quarantined 3|")
		equal(t, "BIL-03/S136 "+name, s.rows(t, "select concat_ws(' ', coalesce(lot_id::text, '-'), sum(qty_base), sum(amount)) from sale.sale_return_line group by lot_id order by lot_id"), "1 3 3000, - 2 2000")
		equal(t, "BUY-04/S70 what is to be kept apart when it comes in: "+name, s.rows(t, "select concat_ws(' ', sum(qty), sum(apart)) from stock.backorder_drop"), "2 2")
		equal(t, "BIL-03/S134 no more than was sold: "+name, s.alone(t, 9, back(1, 1, 1, unchecked))+" "+s.rows(t, whyLook), "ok return_too_many 1, return_amount_other")
	}
}

func TestMoreThanTheNamedLotAndWhatWaits(t *testing.T) {
	s := tooFew(t, 1)
	equal(t, "BIL-03/S135 more than was sold", s.brings(t, 1, "", took(1, 1, fields{"isVoid": true, "lines": lines(back(1, 1, 6, unchecked)), "amountSatang": 5000, "payments": inWays(5000)}))+" "+s.rows(t, whyLook), "ok return_too_many 1")
	equal(t, "BIL-03/S135 all of it", s.rows(t, waiting)+"|"+s.rows(t, linesBack)+"|"+s.rows(t, "select is_void::text from sale.sale_return"), "1:0|1 3 unchecked, - 2 unchecked|true")

	s = tooFew(t, 1)
	equal(t, "BIL-03/S135 what named no lot had some of it", s.alone(t, 1, back(1, 0, 4, unchecked), back(1, 1, 2, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, whyLook)+"|"+s.rows(t, apart),
		"ok 1:0|return_lot_unsure 3, return_no_lot 1, return_too_many 1, return_amount_other|2 2")

	s = setup(t)
	s.receive(t, 1, 1, 9, nil, nil)
	s.record(t, till, 1, bill(1, pieces(1, 5, 1, 5)))
	equal(t, "BIL-03/S135 nothing waits", s.alone(t, 1, back(1, 1, 6, unchecked))+" "+s.rows(t, whyLook)+"|"+s.rows(t, linesBack)+"|"+s.rows(t, apart), "ok return_too_many 1, return_amount_other|1 5 unchecked|")
}

func TestEachLineHasItsOwnThatWaits(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 3, nil, nil)
	s.record(t, till, 1, bill(1, pieces(1, 5, 1, 5), pieces(1, 4, 1, 4)))
	equal(t, "BIL-03/S135 of the first", s.alone(t, 1, back(1, 1, 5, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, whyLook), "ok 1:0, 2:4|")
	equal(t, "BIL-03/S135 the other never had any of the lot", s.alone(t, 2, back(2, 1, 4, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, whyLook), "ok 1:0, 2:0|return_no_lot 4")
}

func TestInWhatStateWhatWaitedCameBack(t *testing.T) {
	s := tooFew(t, 1)
	equal(t, "BIL-03/S137 in two states", s.alone(t, 1, back(1, 1, 4, sellable), back(1, 1, 1, unsellable))+" "+s.rows(t, linesBack)+"|"+s.rows(t, whyLook)+"|"+s.rows(t, apart)+"|"+s.rows(t, balances),
		"ok 1 3 sellable, - 1 sellable, - 1 unsellable||2 1|1 sellable 3")
	for name, c := range map[string]struct{ change, want string }{
		"a drug":  {"update catalog.product set kind = 'drug', legal_class = 'dangerous', kind_by = 1, kind_at = now() where id = 1", "1 3 unchecked, - 2 unchecked|return_held 5|2 2"},
		"expired": {"update stock.lot set exp_date = '2026-01-31'", "1 3 unchecked, - 2 unchecked|return_held 5|2 2"},
	} {
		s := tooFew(t, 1)
		s.run(t, c.change)
		equal(t, "BIL-03/S137 "+name, s.alone(t, 1, back(1, 1, 5, sellable))+" "+s.rows(t, linesBack)+"|"+s.rows(t, whyLook)+"|"+s.rows(t, apart), "ok "+c.want)
	}
}

func TestAReceiptAroundTheReturn(t *testing.T) {
	receipt := func(s shop, qty int32, want string) {
		t.Helper()
		s.receive(t, 2, 1, 9, nil, nil)
		equal(t, "a receipt", s.fills(t, 1, 2, 2, qty), want)
	}
	const all = "1 quarantined 3"
	s := tooFew(t, 1)
	s.alone(t, 1, back(1, 1, 5, unchecked))
	receipt(s, 1, "filled")
	equal(t, "BIL-03/S138 after the return", s.rows(t, waiting)+"|"+s.rows(t, balances)+"|"+s.rows(t, whyLook), "1:0|"+all+", 2 sellable 9|")

	s = tooFew(t, 1)
	s.alone(t, 1, back(1, 1, 4, unchecked))
	receipt(s, 2, "filled")
	equal(t, "BIL-03/S138 between", s.fills(t, 1, 2, 2, 1)+" "+s.alone(t, 2, back(1, 2, 1, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, balances)+"|"+s.rows(t, whyLook), "ok ok 1:0|"+all+", 2 sellable 8, 2 quarantined 1|")

	s = tooFew(t, 1)
	receipt(s, 1, "ok")
	equal(t, "BIL-03/S138 before, for some", s.alone(t, 1, back(1, 1, 5, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, balances)+"|"+s.rows(t, whyLook), "ok 1:0|"+all+", 2 sellable 8|return_too_many 1, return_amount_other")

	s = tooFew(t, 1)
	receipt(s, 2, "ok")
	s.alone(t, 1, back(1, 2, 1, unchecked))
	equal(t, "BIL-03/S139 voided since", s.voided(t, 2)+" "+s.rows(t, waiting), "<nil> 1:1")
	equal(t, "BIL-03/S139 by a device that knows of the lot", s.alone(t, 2, back(1, 2, 1, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, whyLook), "ok 1:0|")
	equal(t, "BIL-03/S139 the rest", s.alone(t, 3, back(1, 1, 3, unchecked))+" "+s.rows(t, balances)+"|"+s.rows(t, whyLook), "ok "+all+"|")
}

// What was cut from the lots, what waits and what came back have to add up, in whatever order all of it arrives.
func TestReturnsAndReceiptsInAnyOrder(t *testing.T) {
	dice, n, lot, overTheLot := int32(630), 0, 0, 0
	throw := func(sides int) int { dice = (dice*1103 + 12347) % 65536; return int(dice) / 7 % sides }
	s := setup(t)
	number := func(sql string, args ...any) (is int) {
		t.Helper()
		if _, err := fmt.Sscan(s.rows(t, fmt.Sprintf(sql, args...)), &is); err != nil {
			t.Fatal(err)
		}
		return is
	}
	receive := func(qty int32) {
		lot++
		s.receive(t, lot, 1, qty, nil, nil)
	}
	for key := range byte(8) {
		b := int(key) + 1
		receive(3)
		first, came, asked, last := lot, 3, 0, ""
		in := map[int]int{lot: 3} // what each lot came in with
		s.record(t, till, key+1, bill(b, pieces(1, 5, int32(lot), 5)))
		backorder := number("select max(id) from stock.backorder")
		left := func() map[int]int { // of each lot that can still come back. 0: of what waits
			all := map[int]int{}
			for _, l := range s.returnsOf(t, int64(b)).Lines[0].Lots {
				all[int(l.LotId)] = int(l.LeftQty)
			}
			return all
		}
		for step := range 7 {
			was := left()
			what := "again"
			switch kind := throw(6); {
			case kind < 3:
				named, qty := first+throw(lot-first+2), 1+throw(5) // the one after the last one is of no bill
				some := []int32{1, 2, 3, 4, 5}[qty-1]
				conditions := []saleapi.BillReturnedLineCondition{sellable, unchecked, unsellable}
				n++
				last = took(n, key+1, fields{"lines": lines(back(1, int64(named), some, conditions[throw(3)]))})
				asked += qty
				const tooMany = "select coalesce(sum(qty), 0) from sale.sale_check where why = 'return_too_many'"
				before := number(tooMany)
				what = fmt.Sprintf("%d of lot %d: %s", qty, named, s.brings(t, 1, "", last))
				if ofLot, isOfBill := was[named]; isOfBill {
					is, over := left(), max(0, qty-ofLot)
					if over > 0 && was[0] > 0 {
						overTheLot++
					}
					equal(t, fmt.Sprintf("BIL-03/S140 bill %d step %d, %s, from %v: the lot, what waits, and too many", b, step, what, was),
						fmt.Sprint(is[named], is[0], number(tooMany)-before), fmt.Sprint(max(0, ofLot-qty), max(0, was[0]-over), max(0, over-was[0])))
				}
			case kind == 3 && was[0] > 0:
				receive(9)
				qty := []int32{1, 2, 3, 4, 5}[throw(was[0])]
				in[lot], came = 9, came+9
				what = fmt.Sprintf("%d filled from lot %d: %s", qty, lot, s.fills(t, int64(backorder), lot, int64(lot), qty))
			case kind == 4 && lot > first && in[lot] > 0:
				what = fmt.Sprintf("lot %d voided: %s", lot, s.voided(t, lot))
				came, in[lot] = came-in[lot], 0
			case last != "":
				s.brings(t, 1, "", last)
			}
			returned := number("select coalesce(sum(l.qty_base), 0) from sale.sale_return_line l join sale.sale_return r on r.id = l.return_id where r.sale_id = %d and l.lot_id is not null", b)
			without := number("select coalesce(sum(l.qty_base), 0) from sale.sale_return_line l join sale.sale_return r on r.id = l.return_id where r.sale_id = %d and l.lot_id is null", b) +
				number("select coalesce(sum(qty), 0) from sale.sale_check where sale_id = %d and why = 'return_no_lot'", b)
			tooMany := number("select coalesce(sum(qty), 0) from sale.sale_check where sale_id = %d and why = 'return_too_many'", b)
			waits, there := number("select qty from stock.backorder_left where backorder_id = %d", backorder), number("select coalesce(sum(qty), 0) from stock.stock_balance where lot_id >= %d", first)
			rest := 0
			for _, qty := range left() {
				rest += qty
			}
			equal(t, fmt.Sprintf("BIL-03/S140 bill %d step %d, %s: what was sold, what came back, what waits and what there is", b, step, what),
				fmt.Sprint(rest+returned+without, returned+without+tooMany, left()[0], there), fmt.Sprint(5, asked, waits, came-(5-waits-without)+returned))
		}
	}
	if overTheLot < 3 {
		t.Errorf("BIL-03/S140 only %d returns were of more than the lot while some waited", overTheLot)
	}
}
