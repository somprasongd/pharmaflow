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

// empties takes the only piece out of a lot, as a sale of another device.
func (s shop) empties(t *testing.T, lot int) {
	t.Helper()
	s.run(t, fmt.Sprintf("select set_config('pf.staff_id', '1', true); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, %d, 'sellable', -1, 'adjust', 'stock.made_up:1', 'x')", lot))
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
	s = setup(t)
	s.receive(t, 1, 1, 3, nil, nil)
	onBox := pieces(1, 5, 1, 5)
	onBox.OnBox = new("2026-01-31")
	s.record(t, till, 1, bill(1, onBox))
	equal(t, "BIL-03/S137 only the day on the box is over", s.alone(t, 1, back(1, 1, 5, sellable))+" "+s.rows(t, linesBack)+"|"+s.rows(t, whyLook)+"|"+s.rows(t, apart), "ok 1 3 sellable, - 2 unchecked|return_held 2|2 2")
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

	for _, c := range []struct {
		sold            Line
		want, why, rest string // rest: the money of the one too many is still over
	}{{pieces(1, 5), "ok 1:0|", "", ""}, {pieces(1, 5, 1, 5), "ok 1:1|", "return_too_many 1, return_amount_other", ", return_amount_other"}} {
		s = setup(t)
		s.receive(t, 1, 1, 3, nil, nil)
		s.record(t, till, 1, bill(1, c.sold))
		receipt(s, 2, "ok")
		s.alone(t, 1, back(1, 2, 1, unchecked))
		equal(t, "BIL-03/S139 voided since", s.voided(t, 2)+" "+s.rows(t, waiting), "<nil> 1:1")
		equal(t, "BIL-03/S139 by a device that knows of the lot", s.alone(t, 2, back(1, 2, 1, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, whyLook), c.want+c.why)
		equal(t, "BIL-03/S139 the rest", s.alone(t, 3, back(1, 1, 3, unchecked))+" "+s.rows(t, balances)+"|"+s.rows(t, whyLook), "ok "+all+"|"+c.why+c.rest)
	}
}

func TestALineThatLacksTwoLots(t *testing.T) {
	const byBackorder = "select concat_ws(' ', b.claimed_lot, d.qty, d.apart) from stock.backorder_drop d join stock.backorder b on b.id = d.backorder_id order by b.claimed_lot"
	const byLot = "select concat(b.claimed_lot, ':', l.qty) from stock.backorder_left l join stock.backorder b on b.id = l.backorder_id order by b.claimed_lot"
	for name, its := range map[string]Line{"the held one first": pieces(1, 4, 1, 2, 2, 2), "the held one last": pieces(1, 4, 2, 2, 1, 2)} {
		s := setup(t)
		s.receive(t, 1, 1, 2, nil, nil)
		s.receive(t, 2, 1, 1, nil, nil)
		s.run(t, "select set_config('pf.staff_id', '1', true); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'sellable', -1, 'adjust', 'stock.made_up:1', 'x'), (1, 1, 'quarantined', 1, 'adjust', 'stock.made_up:1', 'x')")
		s.record(t, till, 1, bill(1, its))
		equal(t, "BIL-03/S135 BIL-03/S137 of lot 2, "+name, s.alone(t, 1, back(1, 2, 2, unsellable))+" "+s.rows(t, byLot)+"|"+s.rows(t, byBackorder)+"|"+s.rows(t, whyLook), "ok 1:1, 2:0|2 1 1|")
		equal(t, "BIL-03/S135 more of it, "+name, s.alone(t, 2, back(1, 2, 1, unsellable))+" "+s.rows(t, byLot)+"|"+s.rows(t, whyLook), "ok 1:1, 2:0|return_too_many 1, return_amount_other")
	}
	s := setup(t)
	s.receive(t, 1, 1, 3, nil, nil)
	s.receive(t, 2, 1, 5, nil, nil)
	s.record(t, till, 1, bill(1, pieces(1, 10, 1, 5, 2, 5)))
	s.gives(t, till, 1, 1, asks(1000, back(1, 2, 1, unchecked)))
	equal(t, "BIL-03/S135 one piece twice, while another lot waits", s.alone(t, 1, back(1, 2, 5, unchecked))+" "+s.rows(t, byLot)+"|"+s.rows(t, whyLook), "ok 1:2|return_too_many 1, return_amount_other")

	// Another device had sold all of one of the lots. All of the bill comes back, whichever lot is named first.
	for _, c := range []struct {
		had, sold [2]int32
		want      string
	}{
		{[2]int32{0, 3}, [2]int32{2, 3}, "1:0|1 2 2|2 quarantined 3|return_no_lot 2"},
		{[2]int32{0, 2}, [2]int32{2, 3}, "1:0, 2:0|1 2 2, 2 1 1|2 quarantined 2|return_no_lot 2"},
		{[2]int32{3, 0}, [2]int32{5, 4}, "1:0, 2:0|1 2 2, 2 4 4|1 quarantined 3|return_no_lot 4"},
	} {
		first, second := back(1, 1, c.sold[0], unsellable), back(1, 2, c.sold[1], unsellable)
		for order, all := range [][][]saleapi.BillReturnLine{{{first, second}}, {{second, first}}, {{first}, {second}}, {{second}, {first}}} {
			s = setup(t)
			for i, qty := range c.had {
				if s.receive(t, i+1, 1, max(1, qty), nil, nil); qty == 0 {
					s.empties(t, i+1)
				}
			}
			s.record(t, till, 1, bill(1, pieces(1, c.sold[0]+c.sold[1], 1, c.sold[0], 2, c.sold[1])))
			for i, its := range all {
				s.alone(t, i+1, its...)
			}
			equal(t, fmt.Sprint("BIL-03/S135 BIL-03/S136 had ", c.had, ", sold ", c.sold, ", order ", order), s.rows(t, byLot)+"|"+s.rows(t, byBackorder)+"|"+s.rows(t, balances)+"|"+s.rows(t, whyLook), c.want)
		}
	}
	s = setup(t)
	s.receive(t, 1, 1, 1, nil, nil)
	s.empties(t, 1)
	s.receive(t, 2, 1, 2, nil, nil)
	s.record(t, till, 1, bill(1, pieces(1, 5, 1, 2, 2, 3)))
	equal(t, "BIL-03/S135 only what waits for the lot that it names", s.alone(t, 1, back(1, 1, 2, unsellable))+" "+s.rows(t, byLot)+"|"+s.rows(t, whyLook), "ok 1:0, 2:1|return_no_lot 2")

	s = setup(t)
	s.receive(t, 1, 1, 3, nil, nil)
	s.record(t, till, 1, bill(1, pieces(1, 5)))
	equal(t, "BIL-03/S134 the seller named none", s.alone(t, 1, back(1, 1, 4, sellable), back(1, 0, 1, unchecked))+" "+s.rows(t, waiting)+"|"+s.rows(t, apart)+"|"+s.rows(t, whyLook), "ok 1:0|2 1|return_no_lot 1")
}

// What was cut from the lots, what waits and what came back have to add up, in whatever order all of it arrives.
func TestReturnsAndReceiptsInAnyOrder(t *testing.T) {
	dice, n, lot, overTheLot, ofNone := int32(630), 0, int32(0), 0, 0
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
		s.receive(t, int(lot), 1, qty, nil, nil)
	}
	for key := range byte(8) {
		b := int(key) + 1
		receive(3)
		first, came, asked, last := lot, 3, 0, ""
		its, sold := pieces(1, 5, lot, 5), 5
		if b%2 == 0 { // of two lots, and each has too few
			receive(1)
			its, sold, came = pieces(1, 7, first, 5, lot, 2), 7, 4
		}
		if b%3 == 0 { // of two lots, and another device had sold all of the first one
			receive(1)
			s.empties(t, int(lot))
			first, its, sold, came = lot, pieces(1, 5, lot, 2, lot+1, 3), 5, 3
			receive(3)
		}
		own, in := lot, map[int32]int{} // in: what each later lot came in with
		s.record(t, till, key+1, bill(b, its))
		const ofBill = "from stock.backorder_left l join stock.backorder b on b.id = l.backorder_id where b.ref = (select 'sale.sale_line:' || id from sale.sale_line where sale_id = %d)"
		waitsFor := func(lot int) int {
			return number("select coalesce(sum(l.qty), 0) "+ofBill+" and b.claimed_lot = %d", b, lot)
		}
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
				named, qty := int(first)+throw(int(lot-first)+2), 1+throw(5) // the one after the last one is of no bill
				some := []int32{1, 2, 3, 4, 5}[qty-1]
				conditions := []saleapi.BillReturnedLineCondition{sellable, unchecked, unsellable}
				n++
				last = took(n, key+1, fields{"lines": lines(back(1, int64(named), some, conditions[throw(3)]))})
				asked += qty
				const tooMany = "select coalesce(sum(qty), 0) from sale.sale_check where why = 'return_too_many'"
				before, waited := number(tooMany), waitsFor(named)
				what = fmt.Sprintf("%d of lot %d: %s", qty, named, s.brings(t, 1, "", last))
				if ofLot, isOfBill := was[named]; isOfBill {
					is, over := left(), max(0, qty-ofLot)
					if over > 0 && waited > 0 {
						overTheLot++
					}
					equal(t, fmt.Sprintf("BIL-03/S140 bill %d step %d, %s, from %v: the lot, what waits, and too many", b, step, what, was),
						fmt.Sprint(is[named], waitsFor(named), is[0], number(tooMany)-before), fmt.Sprint(max(0, ofLot-qty), max(0, waited-over), was[0]-min(waited, over), max(0, over-waited)))
				} else if waited > 0 {
					ofNone++
					equal(t, fmt.Sprintf("BIL-03/S140 bill %d step %d, %s: what waits for a lot of which none was left", b, step, what), fmt.Sprint(waitsFor(named)), fmt.Sprint(max(0, waited-qty)))
				}
			case kind == 3 && was[0] > 0:
				receive(9)
				backorder := number("select min(b.id) "+ofBill+" and l.qty > 0", b)
				qty := []int32{1, 2, 3, 4, 5}[throw(number("select qty from stock.backorder_left where backorder_id = %d", backorder))]
				in[lot], came = 9, came+9
				what = fmt.Sprintf("%d filled from lot %d: %s", qty, lot, s.fills(t, int64(backorder), int(lot), int64(lot), qty))
			case kind == 4 && lot > own && in[lot] > 0:
				what = fmt.Sprintf("lot %d voided: %s", lot, s.voided(t, int(lot)))
				came, in[lot] = came-in[lot], 0
			case last != "":
				s.brings(t, 1, "", last)
			}
			returned := number("select coalesce(sum(l.qty_base), 0) from sale.sale_return_line l join sale.sale_return r on r.id = l.return_id where r.sale_id = %d and l.lot_id is not null", b)
			without := number("select coalesce(sum(l.qty_base), 0) from sale.sale_return_line l join sale.sale_return r on r.id = l.return_id where r.sale_id = %d and l.lot_id is null", b) +
				number("select coalesce(sum(qty), 0) from sale.sale_check where sale_id = %d and why = 'return_no_lot'", b)
			tooMany := number("select coalesce(sum(qty), 0) from sale.sale_check where sale_id = %d and why = 'return_too_many'", b)
			waits, there := number("select sum(l.qty) "+ofBill, b), number("select coalesce(sum(qty), 0) from stock.stock_balance where lot_id >= %d", first)
			rest := 0
			for _, qty := range left() {
				rest += qty
			}
			equal(t, fmt.Sprintf("BIL-03/S140 bill %d step %d, %s: what was sold, what came back, what waits and what there is", b, step, what),
				fmt.Sprint(rest+returned+without, returned+without+tooMany, left()[0], there), fmt.Sprint(sold, asked, waits, came-(sold-waits-without)+returned))
		}
	}
	if overTheLot < 3 || ofNone < 1 {
		t.Errorf("BIL-03/S140 only %d returns were of more than the lot while some waited, and %d of a lot of which none was left", overTheLot, ofNone)
	}
}
