package stock

import (
	"fmt"
	"testing"
)

func TestPlaceOfWhatStaysApart(t *testing.T) {
	const q, d = Quarantined, ToDestroy
	line := func(product int64, no, day string, qty int32) Receipt {
		return Receipt{Product: product, LotNo: known(no), Expires: known(day), Qty: qty}
	}
	lot := func(id int64, g Receipt, status Status, qty int32) Kept {
		return Kept{Lot: id, Product: g.Product, LotNo: g.LotNo, Expires: g.Expires, Status: status, Qty: qty}
	}
	const day = "2099-12-31"
	a, b, none, two := line(1, "A", day, 10), line(1, "B", day, 10), line(1, "", "", 10), line(2, "A", day, 5)
	x, y := line(1, "X", day, 10), line(1, "Y", day, 10)
	was := func(all ...Receipt) (lots []Kept) {
		for i, g := range all {
			lots = append(lots, lot(int64(i+1), g, "", 0))
		}
		return lots
	}
	for _, one := range []struct {
		what         string
		held, before []Kept
		goods        []Receipt
		apart, rest  string // line, part and quantity, and then lot, part and quantity
	}{
		{"S43 its own lot, in another order", []Kept{lot(1, a, q, 3), lot(1, a, d, 2)}, was(a, b), []Receipt{b, a}, "[{1 quarantined 3} {1 to_destroy 2}]", ""},
		{"S43 the same lot on two lines", []Kept{lot(1, a, q, 10), lot(2, a, q, 2)}, was(a, a), []Receipt{a, a}, "[{0 quarantined 10} {1 quarantined 2}]", ""},
		{"S44 another number", []Kept{lot(1, a, q, 3)}, was(a, b), []Receipt{x, b}, "[{0 quarantined 3}]", ""},
		{"S44 another day", []Kept{lot(1, a, q, 3)}, was(a, b), []Receipt{b, line(1, "A", "2098-12-31", 10)}, "[{1 quarantined 3}]", ""},
		{"S44 it may be both", []Kept{lot(1, a, q, 3)}, was(a), []Receipt{x, line(1, "Y", day, 2), two}, "[{0 quarantined 3} {1 quarantined 2}]", ""},
		{"S44 two that may be both", []Kept{lot(1, a, q, 3), lot(2, b, q, 4)}, was(a, b), []Receipt{x, y}, "[{0 quarantined 4} {1 quarantined 4}]", ""},
		{"S44 two in one", []Kept{lot(1, a, q, 3), lot(2, b, q, 4)}, was(a, b), []Receipt{x}, "[{0 quarantined 7}]", ""},
		{"S44 it was the other one", []Kept{lot(1, a, q, 3)}, was(a, b), []Receipt{b}, "[{0 quarantined 3}]", ""},
		{"S44 no number", []Kept{lot(1, none, q, 3)}, was(none, none, b), []Receipt{none, none, b}, "[{0 quarantined 3} {1 quarantined 3}]", ""},
		{"S45 fewer", []Kept{lot(1, a, q, 3), lot(1, a, d, 4)}, was(a), []Receipt{line(1, "A", day, 5)}, "[{0 quarantined 3} {0 to_destroy 2}]", " 1 to_destroy 2"},
		{"S45 another product", []Kept{lot(1, a, q, 3)}, was(a), []Receipt{two}, "[]", " 1 quarantined 3"},
	} {
		apart, rest := place(one.held, one.before, one.goods)
		left := ""
		for _, k := range rest {
			left += fmt.Sprint(" ", k.Lot, " ", k.Status, " ", k.Qty)
		}
		equal(t, "BUY-05/"+one.what, fmt.Sprint(apart)+left, one.apart+one.rest)

		held, had, has := []Kept{}, map[Status]int32{}, map[Status]int32{}
		for _, p := range apart {
			held = append(held, lot(int64(p.Line+1), one.goods[p.Line], p.Status, p.Qty))
			had[p.Status] += p.Qty
		}
		again, lost := place(held, was(one.goods...), one.goods)
		for _, p := range again {
			has[p.Status] += p.Qty
		}
		equal(t, "BUY-05/S46 as it is once more: "+one.what, fmt.Sprint(has, len(lost)), fmt.Sprint(had, 0))
	}
}
