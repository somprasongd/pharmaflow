package sale

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// settles is that somebody counted so much during shift b, for these shifts that were cut before.
func settles(b, seq, satang int, more string, isFor ...int) string {
	ids := []string{}
	for _, n := range isFor {
		ids = append(ids, event(900+n))
	}
	return ofShift(b, seq, "settle", fmt.Sprintf(`,"amountSatang":%d,"settles":%s%s`, satang, body(ids), cmp.Or(more, `,"isClosing":false`)))
}

type laterCase struct {
	Name  string
	Float *int
	Steps []struct {
		Do                           string
		Satang                       int32
		Rounding                     int64
		Removed                      *int
		For                          []int
		IsClosing, IsUnknown, IsLate bool
		IsStillUnknown, IsSilent     bool
	}
	Shifts []struct {
		Float, Expected, Counted, Difference *int64
		Unpaid                               int64
		DifferenceIn                         int
		Checks                               []string
		Waits                                bool
	}
}

// sent is what device 1 sends of a case, in its order, and which of these came after all the others. At place n is what has number n + 1.
func (c laterCase) sent() (all, late []any) {
	all, unknown, shift := []any{ofShift(1, 1, "open", `,"amountSatang":`+body(c.Float))}, []string{}, 1
	for i, step := range c.Steps {
		seq := i + 2
		var one any
		switch step.Do {
		case "sell":
			b := with(pays(sold(soaps(1, 1000)), step.Rounding, coins(int64(step.Satang))), func(b *Bill) {
				b.SoldAt, b.Total = fmt.Sprintf("2026-08-01T10:%02d:00+07:00", seq), new(int64(step.Satang)-step.Rounding)
			})
			one = ofBill{seq, "A", body(b)}
		case "return":
			one = giving(byte(seq), step.Satang/1000)
			if step.IsUnknown {
				unknown = append(unknown, fmt.Sprintf("%02x000000-0000-0000-0000-000000000000", 100+seq))
			}
		case "in", "out":
			one = ofShift(shift, seq, "cash_"+step.Do, fmt.Sprintf(`,"amountSatang":%d,"reason":"x"`, step.Satang))
		case "count":
			one = ofShift(shift, seq, "count", fmt.Sprintf(`,"amountSatang":%d,"unknownReturns":%s`, step.Satang, body(map[bool][]string{false: unknown}[step.IsSilent])))
		case "cut":
			one, shift = cut(shift, shift+1, seq), shift+1
		case "settle":
			one = settles(shift, seq, int(step.Satang), fmt.Sprintf(`,"isClosing":%t,"removedSatang":%s,"unknownReturns":%s`, step.IsClosing, body(step.Removed), body(unknown)), step.For...)
			if !step.IsStillUnknown {
				unknown = nil
			}
		case "close":
			one = ofShift(shift, seq, "close", fmt.Sprintf(`,"amountSatang":%d`, step.Satang))
		case "open":
			shift++
			one = ofShift(shift, seq, "open", "")
		}
		if step.IsLate || step.IsUnknown {
			late = append(late, one)
		} else {
			all = append(all, one)
		}
	}
	return all, late
}

func TestCountedLater(t *testing.T) {
	file, err := os.ReadFile("../../../test/cases/count-later.json")
	var its struct{ Cases []laterCase }
	if err != nil || json.Unmarshal(file, &its) != nil || len(its.Cases) < 17 {
		t.Fatal(err, len(its.Cases))
	}
	s := setupCuts(t, setupReturns(t))
	s.run(t, rounds(1, 25, "2026-01-01Z"))
	first := s.has(t)
	for _, c := range its.Cases {
		all, late := c.sent()
		whole := slices.Concat(all, late)
		back := slices.Clone(whole)
		slices.Reverse(back)
		for order, each := range map[string][]any{"": whole, ", the last one first (S85)": back} {
			for i, one := range each {
				if n, is := one.(numbered); is {
					s.comesBack(t, n)
				} else {
					s.goes(t, one)
				}
				if order == "" && i == len(all)-1 && len(late) > 0 && !strings.Contains(s.cash(t), "missing:") {
					t.Errorf("%s: nobody hears that something is missing: %s", c.Name, s.cash(t))
				}
			}
			page := s.shiftsFor(t, true, ofAugust).Shifts
			slices.Reverse(page)
			if len(page) != len(c.Shifts) {
				t.Fatalf("%s%s: %d shifts", c.Name, order, len(page))
			}
			waits := 0
			for i, want := range c.Shifts {
				one, place := page[i], 0
				if want.Waits {
					waits++
				}
				if one.DifferenceIn != nil {
					place = 1 + slices.IndexFunc(page, func(other saleapi.Shift) bool { return other.Id == one.DifferenceIn.Id })
				}
				isJoined := one.CountedInId != nil && place > 0
				counted := cmp.Or(one.Cash.CountedSatang, one.CountedSatang)
				if one.CountedInId != nil && !isJoined {
					counted = one.Cash.CountedSatang
				}
				got := []any{one.Cash.FloatSatang, one.Cash.ExpectedSatang, counted, one.Cash.DifferenceSatang, orZero(one.Cash.UnpaidSatang), place, one.Cash.Unsure, one.Checks}
				if isJoined { // its own bills are not compared with anything
					got[0], got[1] = nil, nil
				}
				equal(t, fmt.Sprintf("%s%s, shift %d", c.Name, order, i+1), body(got), body([]any{want.Float, want.Expected, want.Counted, want.Difference, want.Unpaid, want.DifferenceIn, []int{}, append([]string{}, want.Checks...)}))
			}
			equal(t, c.Name+" how many wait", fmt.Sprint(len(s.shiftsFor(t, true, saleapi.ListShiftsParams{From: ofAugust.From, To: ofAugust.To, DeviceId: ofAugust.DeviceId, Waiting: new(true)}).Shifts)), fmt.Sprint(waits))
			s.beginsAgain(t)
		}
	}
	equal(t, "what the cases leave", s.has(t), first)
}

// told gives for each shift of device 1, the first one first: whether it is closed, the numbers of the shifts in which somebody counted it and that have its difference, all that was counted, its own money and the difference, and what is odd.
func (s shop) told(t *testing.T) string {
	t.Helper()
	page, all := s.shiftsFor(t, true, ofAugust).Shifts, []string{}
	slices.Reverse(page)
	place := func(id int64) int {
		return 1 + slices.IndexFunc(page, func(one saleapi.Shift) bool { return one.Id == id })
	}
	for _, one := range page {
		text := map[bool]string{true: "closed", false: "open"}[one.IsClosed]
		if one.CountedInId != nil {
			text += fmt.Sprint(" in ", place(*one.CountedInId))
		}
		if one.DifferenceIn != nil {
			text += fmt.Sprint(" with ", place(one.DifferenceIn.Id))
		}
		all = append(all, strings.TrimSpace(fmt.Sprintf("%s %s %s %s %s", text, body(one.CountedSatang), body(one.Cash.CountedSatang), body(one.Cash.DifferenceSatang), strings.Join(one.Checks, "+"))))
	}
	return strings.Join(all, ", ")
}

func TestWhatIsOddAboutACountLater(t *testing.T) {
	s := setupCuts(t, setup(t))
	open := ofShift(1, 1, "open", `,"amountSatang":500`)
	for _, one := range []struct {
		scenario string
		all      []any
		want     string
	}{
		{"PAY-08/S85 before the cut came", []any{open, settles(2, 3, 480, "", 1)}, "open null null null, open null null null not_opened+count_other"},
		{"PAY-08/S86", []any{open, cut(1, 2, 2), settles(2, 3, 490, "", 1), settles(2, 4, 480, "", 1)}, "closed in 2 490 490 -10 counted_again, open with 1 null null null"},
		{"PAY-08/S87", []any{open, cut(1, 2, 2), forCash(3, 10), cut(2, 3, 4), settles(3, 5, 505, "", 2)}, "open null null null, closed in 3 505 505 -5 count_skipped, open with 2 null null null"},
		{"PAY-08/S87 it is counted later", []any{open, cut(1, 2, 2), forCash(3, 10), cut(2, 3, 4), settles(3, 5, 505, "", 2), settles(3, 6, 300, "", 1)}, "closed in 3 with 2 null null null, closed in 3 505 505 -5, open with 2 null null null"},
		{"PAY-08/S87 only the first one", []any{open, cut(1, 2, 2), cut(2, 3, 3), settles(3, 4, 505, "", 1)}, "closed in 3 null null null count_unproven, open null null null, open null null null"},
		{"PAY-08/S87 it closes, and the one before is counted from another", []any{open, cut(1, 2, 2), cut(2, 3, 3), settles(3, 4, 505, `,"isClosing":true`, 1), ofShift(4, 5, "open", ""), settles(4, 6, 507, "", 2)}, "closed in 3 with 2 null null null, closed in 3 505 505 5, closed with 2 505 null 0, open null null null"},
		{"PAY-08/S87 it goes on, and is counted with the next one", []any{open, cut(1, 2, 2), cut(2, 3, 3), settles(3, 4, 505, "", 1), cut(3, 4, 5), settles(4, 6, 500, "", 2, 3)}, "closed in 3 with 3 null null null, closed in 4 with 3 null null null, closed in 4 500 500 0, open with 3 null null null"},
		{"PAY-08/S88 one that is not there", []any{open, cut(1, 2, 2), settles(2, 3, 500, "", 1, 7)}, "closed in 2 500 500 0, open with 1 null null null count_other"},
		{"PAY-08/S88 only one that is not there, and closes", []any{open, cut(1, 2, 2), settles(2, 3, 480, `,"isClosing":true`, 7)}, "open null null null, closed 480 null null count_other+count_not_before"},
		{"PAY-08/S88 one that nobody cut", []any{open, ofShift(1, 2, "close", `,"amountSatang":500`), ofShift(2, 3, "open", ""), settles(2, 4, 500, "", 1)}, "closed 500 null 0, open null null null count_other"},
		{"PAY-08/S88 from a shift that does not follow", []any{open, cut(1, 2, 2), ofShift(2, 3, "close", `,"amountSatang":500`), ofShift(3, 4, "open", ""), settles(3, 5, 500, "", 1)}, "closed in 3 null null null count_unproven, closed 500 null null, open null null null"},
		{"PAY-08/S88 it goes round", []any{cut(1, 2, 2), cut(2, 1, 3), settles(3, 4, 500, "", 1, 2)}, "closed in 3 null null null count_unproven+before_open"},
	} {
		s.forgets(t)
		s.goes(t, one.all...)
		if got := s.told(t); one.scenario != "PAY-08/S88 it goes round" {
			equal(t, one.scenario, got, one.want)
		} else if !strings.Contains(got, CountUnproven) {
			t.Errorf("%s: %s", one.scenario, got)
		}
	}

	// One that was counted with another later still says where what was missing before the first count is.
	s.forgets(t)
	s.goes(t, open, cut(1, 2, 2), settles(2, 3, 490, "", 1), cut(2, 3, 4), cut(3, 4, 5), settles(4, 6, 490, "", 2, 3))
	four := s.shiftsFor(t, true, ofAugust).Shifts
	equal(t, "PAY-08/S90 the shift before the first count", fmt.Sprint(four[2].FloatFrom.Id == four[3].Id, four[2].DifferenceIn.Id == four[1].Id, *four[2].Cash.FloatSatang), "true true 490")

	// Until the server hears what became of a return, nobody knows whether its money was in what a count during a shift told.
	s.forgets(t)
	lost := `,"isClosing":false,"unknownReturns":["67000000-0000-0000-0000-000000000000"]`
	s.goes(t, ofShift(1, 1, "open", ""), forCash(2, 1000), cut(1, 2, 4), ofShift(2, 5, "count", `,"amountSatang":1500`), cut(2, 3, 6), settles(3, 7, 1490, lost, 1, 2))
	equal(t, "PAY-08/S70 not known yet", s.cash(t), "0 0 1490* 1490 null, 0 0 null null null missing:1, 1 1000 null null null missing:1")
	s.goes(t, strings.Replace(ofShift(1, 3, "unused", ""), event(3), "67000000-0000-0000-0000-000000000000", 1))
	equal(t, "PAY-08/S70 it was refused", s.cash(t), "0 0 1490* 1490 null, 0 0 1500* 1500 -10, 1 1000 null null null")

	// Also of a shift that was closed, which none of the others goes on after.
	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":1000`), ofShift(1, 4, "close", `,"amountSatang":1000`), ofShift(2, 5, "open", ""), ofShift(2, 6, "count", `,"amountSatang":1000`), cut(2, 3, 7), settles(3, 8, 1000, lost, 2))
	equal(t, "PAY-08/S70 of a closed shift", s.cash(t), "0 0 1000* 1000 null, 0 0 null null null missing:1, 0 0 1000 1000 0 missing:2")

	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", ""), cut(1, 2, 2), ofShift(2, 4, "count", `,"amountSatang":1500`+strings.TrimPrefix(lost, `,"isClosing":false`)), cut(2, 3, 5), settles(3, 6, 1490, lost, 1, 2))
	equal(t, "PAY-08/S70 the count told of it", s.cash(t), "0 0 1490* 1490 null, 0 0 1500* 1500 -10 missing:1, 0 0 null null null")

	// What came after the count changes nothing of the shift that was cut, and is no reason to doubt it.
	s.forgets(t)
	s.goes(t, open, cut(1, 2, 2), settles(2, 4, 500, "", 1), forCash(9, 70))
	equal(t, "PAY-08/S82 a number before the count", s.cash(t), "1 70 500* 570 null missing:5, 0 0 500 500 0 missing:1")
	s.goes(t, forCash(3, 10))
	equal(t, "PAY-08/S82 only after the count", s.cash(t), "2 80 490* 570 null missing:4, 0 0 500 500 -10")

	// The money of a return that is only kept for people is in no shift.
	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":5000`), cut(1, 2, 2), settles(2, 4, 4000, "", 1))
	equal(t, "PAY-08/S82 a return is kept", s.brings(t, 1, "", took(3, 1, fields{"lines": nil}))+" "+s.cash(t), "kept 0 0 4000* 4000 null unread:1, 0 0 5000 5000 -1000 unread:1")

	// Only a count during a shift hides what was missing before it.
	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", ""), cut(1, 2, 2), ofShift(2, 3, "count", `,"amountSatang":600`), cut(2, 3, 4), settles(3, 5, 600, "", 1, 2), cut(3, 4, 6), settles(4, 7, 590, "", 3))
	equal(t, "PAY-08/S77 which float a count told", s.cash(t), "0 0 590* 590 null, 0 0 600 600 -10, 0 0 600* 600 0, 0 0 null null null")

	// The same words count once, and those of another device or shop are not of this one.
	s.forgets(t)
	text := settles(2, 3, 490, "", 1)
	s.takes(t, second, fromSeries("B", open), fromSeries("B", cut(1, 2, 2)))
	equal(t, "PAY-08/S85 twice", s.takes(t, till, open, text, text, cut(1, 2, 2), text), "ok ok ok ok ok")
	equal(t, "PAY-08/S85 once", s.rows(t, "select concat_ws(' ', kind, device_seq, amount, cardinality(settled)) from sale.shift_event where settled is not null"), "count 3 490 1")
	waits := saleapi.ListShiftsParams{From: ofAugust.From, To: ofAugust.To, DeviceId: new(int64(2)), Waiting: new(true)}
	equal(t, "PAY-08/S88 the shift with that id of another device", s.states(t, waits), "10:01 waits 10:00 500")
	s.takes(t, branch, open, cut(1, 2, 2))
	if err := dbtest.Within(t, "the shifts of another shop", func(ctx context.Context) error {
		page, err := s.shifts(ctx, branch, true, october, saleapi.ListShiftsParams{From: ofAugust.From, To: ofAugust.To, Waiting: new(true)})
		equal(t, "PAY-08/S88 the shift with that id of another shop", fmt.Sprint(len(page.Shifts), " ", strings.Contains(body(page), "countedInId")), "1 false")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "PAY-08/S88 the one of this device", s.told(t), "closed in 2 490 490 -10, open with 1 null null null")
}

func TestWhoSeesACountLater(t *testing.T) {
	s := setupCuts(t, setupReturns(t))
	// 98765 is the money of the shift that was cut, 98665 what should have been there, and 100 the difference.
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":98665`), cut(1, 2, 2), forCash(3, 5000), settles(2, 5, 103765, `,"isClosing":true,"removedSatang":4000,"reason":"เหตุผลสมมติ","unknownReturns":["68000000-0000-0000-0000-000000000000"]`, 1))
	s.comesBack(t, giving(4, 1))
	texts := map[bool]string{}
	for _, sees := range []bool{true, false} {
		page := s.shiftsFor(t, sees, ofAugust)
		texts[sees] = body(page)
		for _, one := range page.Shifts {
			whole, err := s.shift(t.Context(), till, sees, one.Id)
			if err != nil {
				t.Fatal(err)
			}
			texts[sees] += body(whole)
			equal(t, fmt.Sprintf("PAY-08/S84 who counted, how much and when: %t", sees), fmt.Sprint(*one.ClosedByName, " ", *one.CountedSatang, " ", *one.RemovedSatang, " ", one.ClosedAt.In(thai).Format("15:04"), " ", one.IsClosed), "สมมติ เจ้าของ 103765 4000 10:05 true")
			if last := whole.Events[len(whole.Events)-1]; last.Kind == shiftSettled {
				equal(t, "PAY-08/S84 what happened", fmt.Sprint(*last.AmountSatang, " ", *last.RemovedSatang, " ", *last.IsClosing, " ", last.Shown == nil), "103765 4000 true true")
			}
		}
	}
	for _, secret := range []string{"98765", `"differenceSatang"`, `"expectedSatang"`, "unpaidSatang", "เหตุผลสมมติ", `"cash":`, "unsure"} {
		if !strings.Contains(texts[true], secret) || strings.Contains(texts[false], secret) {
			t.Errorf("PAY-08/S84 %s: %t for who may see it, %t for who may not", secret, strings.Contains(texts[true], secret), strings.Contains(texts[false], secret))
		}
	}
}

func TestWhatIsNoCountLater(t *testing.T) {
	s := setupCuts(t, setup(t))
	whole := settles(2, 3, 500, "", 1)
	without := func(part, by string) string {
		if !strings.Contains(whole, part) {
			t.Fatalf("no %s in %s", part, whole)
		}
		return strings.Replace(whole, part, by, 1)
	}
	ids := `,"settles":["` + event(901) + `"]`
	wrong := []string{without(ids, ""), without(ids, `,"settles":[]`), without(ids, `,"settles":["x"]`), without(event(901), event(902)), without(`,"isClosing":false`, ""), without(`,"amountSatang":500`, ""), without(`,"amountSatang":500`, `,"amountSatang":-1`),
		without(ids, ids+`,"shownExpectedSatang":5`), without(ids, ids+`,"shownCashSatang":5`), without(ids, ids+`,"removedSatang":-1`), without(ids, ids+`,"unknownReturns":["x"]`), without(`"`+event(902)+`"`, "null"),
		ofShift(2, 3, "count", `,"amountSatang":5`+ids), ofShift(2, 3, "close", `,"amountSatang":5,"isClosing":true`)}
	equal(t, "PAY-08/S89", s.takes(t, till, append(wrong, ofShift(1, 1, "open", ""), cut(1, 2, 2), whole)...), strings.Repeat("kept ", len(wrong))+"ok ok ok")
	equal(t, "PAY-08/S89 nothing is read out of them", s.rows(t, "select count(*) || ' ' || string_agg(distinct why, ' ') from sale.shift_event where why is not null"), fmt.Sprint(len(wrong), " unreadable"))
	for what, columns := range map[string]string{"for none": "'count', 5, '{}'::uuid[]", "money for a shift": "'cash_in', 5, array[gen_random_uuid()]", "an opening for a shift": "'open', 5, array[gen_random_uuid()]"} {
		if err := dbtest.Exec(t, s.pool, `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, amount, settled) select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), 99, `+columns); err == nil {
			t.Errorf("PAY-08/S89 the database takes %s", what)
		}
	}
}

// The money of a return was there when somebody said what was in the drawer, and also when somebody counted.
func TestAReturnFromBeforeWhatSomebodySaid(t *testing.T) {
	s := setupCuts(t, setupReturns(t))
	s.goes(t, ofShift(1, 3, "open", `,"amountSatang":5000`), cut(1, 2, 4), settles(2, 5, 5000, `,"isClosing":false,"unknownReturns":["`+event(2)+`"]`, 1))
	s.comesBack(t, numbered{0, 2, "A", 2, asks(1000, back(1, 1, 1, unchecked))})
	all := s.shiftsFor(t, true, ofAugust).Shifts
	equal(t, "PAY-08/S72 PAY-08/S83 nothing was taken off, so nothing says so", body([]any{all[1].Cash.CountedSatang, all[1].Cash.DifferenceSatang, all[1].Cash.UnpaidSatang, all[0].Cash.FloatSatang}), "[5000,0,null,4000]")
}
