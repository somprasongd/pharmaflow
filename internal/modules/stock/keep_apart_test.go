package stock

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

var lotText = regexp.MustCompile(`^(2?)([A-Z-])('?)(\d+)(?::d(\d+))?(?::q(\d+))?$`)

// linesOf reads A10:d2:q3 as 10 of lot A, of which 2 wait to be destroyed and 3 are in the quarantine. - is a lot without a number, 2 in front is
// another product, and ' another last day.
func linesOf(t *testing.T, all string) (goods []Receipt, before, held []Kept) {
	t.Helper()
	for i, one := range strings.Fields(all) {
		m := lotText.FindStringSubmatch(one)
		if m == nil {
			t.Fatal(one)
		}
		count := func(s string) int32 { n, _ := strconv.ParseInt("0"+s, 10, 32); return int32(n) }
		k := Kept{Lot: int64(i), Product: int64(1 + len(m[1])), LotNo: known(strings.Trim(m[2], "-")), Expires: new("2099-12-3" + strconv.Itoa(len(m[3]))), Qty: count(m[4])}
		goods, before = append(goods, Receipt{Product: k.Product, LotNo: k.LotNo, Expires: k.Expires, Qty: k.Qty}), append(before, k)
		for status, qty := range map[Status]int32{ToDestroy: count(m[5]), Quarantined: count(m[6])} {
			if k.Status, k.Qty = status, qty; qty > 0 {
				held = append(held, k)
			}
		}
	}
	return goods, before, held
}

// placed writes the lines in the same way, in the order of the text, and what has no place after them.
func placed(t *testing.T, was, now string) string {
	goods, _, _ := linesOf(t, now)
	_, before, held := linesOf(t, was)
	apart, rest := place(held, before, goods)
	lines, kept := strings.Fields(now), map[Status]int32{}
	for _, status := range []Status{ToDestroy, Quarantined} {
		for _, a := range apart {
			if a.Status == status {
				lines[a.Line] += fmt.Sprintf(":%.1s%d", strings.TrimPrefix(string(status), "to_"), a.Qty)
			}
		}
	}
	for _, k := range rest {
		kept[k.Status] += k.Qty
	}
	slices.Sort(lines)
	if len(rest) > 0 {
		lines = append(lines, fmt.Sprintf("without d%d q%d", kept[ToDestroy], kept[Quarantined]))
	}
	return strings.Join(lines, " ")
}

func TestPlaceOfWhatStaysApart(t *testing.T) {
	turned := func(all string) string {
		lines := strings.Fields(all)
		slices.Reverse(lines)
		return strings.Join(lines, " ")
	}
	for _, one := range []struct{ what, was, now, want string }{
		{"S43 its own lot", "A10:d2:q3 B10", "A10 B12", "A10:d2:q3 B12"},
		{"S43 more of its own lot", "A10:q3 B10", "A12 B12", "A12:q3 B12"},
		{"S43 one number on two lines in the same order", "A10:q10 A5:q2 B1", "A10 A5", "A10:q10 A5:q2"},
		{"S43 nothing is changed and in the same order, nobody knows a number", "-10:q3 -5 -5:d2", "-10 -5 -5", "-10:q3 -5 -5:d2"},
		{"S43 nothing is changed and in the same order, and all is kept apart", "-3:q3 -3:d3", "-3 -3", "-3:d3 -3:q3"},
		{"S44 another number", "B10 A10:q3 C10", "B10 X10 C10", "B10 C10 X10:q3"},
		{"S44 another last day", "B10 A10:q3", "B10 A'10", "A'10:q3 B10"},
		{"S44 the number of another lot", "B10 A10:q3 C10", "B10 C10 C10", "B10 C10:q3 C10:q3"},
		{"S44 the number of another lot with some apart", "B10 A10:q3 C10:q4", "B10 C10 C10", "B10 C10:q7 C10:q7"},
		{"S44 two in one new lot", "B10 A10:q3 C10:q4", "B10 X20", "B10 X20:q7"},
		{"S44 two in one old lot", "B10 A10:q3 C10:q4", "B10 C20", "B10 C20:q7"},
		{"S44 one in two", "B10 A10:d1:q3", "B10 X6 Y4", "B10 X6:d1:q3 Y4:d1:q3"},
		{"S44 two in two", "A10:q3 B10:q4", "X10 Y10", "X10:q7 Y10:q7"},
		{"S44 nobody knows a number", "-10:q3 -10 B10", "-10 -10 B9", "-10:q3 -10:q3 B9"},
		{"S44 two quantities changed places", "-10:q3 -5", "-5 -10", "-10:q3 -5:q3"},
		{"S44 two quantities of one number changed places", "A10:q3 A5", "A5 A10", "A10:q3 A5:q3"},
		{"S44 two quantities changed places, each with some apart", "-10:q3 -5:d2", "-5 -10", "-10:d2:q3 -5:d2:q3"},
		{"S44 one of two with one number got another", "A10:q3 A5", "X10 A5", "A5:q3 X10:q3"},
		{"S44 the number of another lot on a second line", "A10:q3 B10", "A10 A10", "A10:q3 A10:q3"},
		{"S43 two of one number in one line", "A10:q3 A5:q2", "A15", "A15:q5"},
		{"S44 what is to be destroyed has its place first", "A6:d3:q3", "X3 Y3", "X3:d3 Y3:q3"},
		{"S45 too little room for both", "A6:d3:q3", "X4 Y1", "X4:d3:q1 Y1:q1 without d0 q1"},
		{"S45 fewer", "A10:d4:q3 B10", "A5 B10", "A5:d4:q1 B10 without d0 q2"},
		{"S45 only surely another lot", "B10 A10:q3", "B10", "B10 without d0 q3"},
		{"S45 another product", "A10:q3 2A5:q1", "2A5 2B5", "2A5:q1 2B5 without d0 q3"},
	} {
		inOrder := [][2]string{{one.was, one.now}, {turned(one.was), turned(one.now)}}
		if !strings.Contains(one.what, "in the same order") && !strings.Contains(one.what, "changed places") {
			inOrder = append(inOrder, [2]string{one.was, turned(one.now)}, [2]string{turned(one.was), one.now})
		}
		for _, all := range inOrder {
			equal(t, "BUY-05/"+one.what+", "+all[0]+" and "+all[1], placed(t, all[0], all[1]), one.want)
		}
		lines, _, _ := strings.Cut(one.want, " without")
		equal(t, "BUY-05/S46 nothing is changed after: "+one.what, placed(t, lines, regexp.MustCompile(`:[dq]\d+`).ReplaceAllString(lines, "")), lines)
	}
}

func TestSourceOfTheOnlyLineWithoutANumber(t *testing.T) {
	for now, want := range map[string]string{"-12": "map[{0 quarantined}:{[0] true}]", "-6 -4": "map[{0 quarantined}:{[0] false} {1 quarantined}:{[0] false}]", "X10": "map[{0 quarantined}:{[0] false}]"} {
		_, before, held := linesOf(t, "-10:q3")
		goods, _, _ := linesOf(t, now)
		equal(t, "BUY-05/S50 BUY-05/S51 "+now, fmt.Sprint(placeFrom(held, before, goods).from), want)
	}
}

func TestLetGoAfterACorrection(t *testing.T) {
	s, pool := holding(t)
	goods := []Receipt{in(1, 1, 10, nil)}
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		lots, err := s.Receive(ctx, tx, goods)
		if err != nil {
			return err
		}
		return s.KeepApart(ctx, tx, goods, lots, []Apart{{0, Quarantined, 3}}, "สมมติ")
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-05/S43 only a pharmacist lets it go", s.moved(t, owner, 1, 1, hold, sell, 1, "x1")+" "+s.moved(t, druggist, 1, 2, hold, sell, 1, "x1")+": "+has(t, pool), "needs_pharmacist 1: 1 sellable 8, 1 quarantined 2")
}
