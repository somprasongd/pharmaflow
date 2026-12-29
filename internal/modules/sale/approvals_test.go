package sale

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// asSeen is what somebody approves of b, whose event_id is bill.
func asSeen(bill string, b Bill, staff int64, gates ...int) approved {
	of := approved{bill, staff, gates, b.Seller, []approvedLine{}, b.Discount, b.Total}
	for _, l := range b.Lines {
		of.Lines = append(of.Lines, approvedLine{l.Product, l.Unit, l.Factor, l.Qty, l.Override, l.OverrideBy})
	}
	return of
}

func pinEvent(n int) string { return event(700_000 + n) }

// entered is number n of the PINs that came for an approval of content on device 1.
func (s shop) entered(t *testing.T, n int, staff int64, at, result string, inPause bool, content string) {
	t.Helper()
	s.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, pin_key_id, sealed_pin, approved_hash)
		values (1, 1, '%s', 'P', %d, 'approve', '%s', %d, sha256('x'), '%s', %t, case when '%[5]s' = 'waiting' then gen_random_uuid() end, case when '%[5]s' = 'waiting' then '\x00'::bytea end, decode('%[7]x', 'hex'))`,
		pinEvent(n), n, at, staff, result, inPause, sha256.Sum256([]byte(content))))
}

func (of approved) with(n int) []Approval {
	return []Approval{{pinEvent(n), &of.Staff, of.Gates, body(of)}}
}

// sells is a bill of June 2026 by seller.
func sells(seller int64, lines ...Line) Bill {
	return with(sold(lines...), func(b *Bill) { b.Seller = &seller })
}

func TestWhatSomebodyApproved(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew+`; update catalog.product set has_ingredient = false where id = 2;
		insert into org.staff_permission (shop_id, staff_id, permission, allowed, updated_at) values (1, 11, 'override-safety-gate', false, '2026-01-01Z');
		insert into catalog.product (organization_id, trade_name, needs_pharmacist, kind, kind_by, kind_at, updated_at) values (1, 'Made-up C', false, 'household', 1, '2026-01-01Z', '2026-01-01Z');
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 3, 'ชิ้น', 1, true); insert into catalog.shop_product (shop_id, product_id, created_at, updated_at) values (1, 3, '2026-01-01Z', '2026-01-01Z');
		insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) values (1, 4, 'retail', 1, 1000, '2026-01-01Z', '2026-01-01Z', 1)`)
	less := func(satang, seller, giver int64) Bill {
		return with(off(sold(soaps(1, 1000)), satang, satang), func(b *Bill) { gave(b, seller, giver) })
	}
	at := func(each int64) Bill { return with(sold(set(soaps(1, 1000), each)), func(b *Bill) { gave(b, 3, 3) }) }
	two := with(at(900), func(b *Bill) { // 10% by a pharmacist, and a satang more by an owner
		*b = off(*b, 1, 1)
		b.Seller, b.Lines[0].OverrideBy, b.Discount.By = new(int64(3)), new(int64(4)), new(int64(1))
	})
	unsure := func(qty int32) Line { // nobody says whether it has an ingredient
		l := pieces(3, qty)
		l.Unit, l.UnitName = 4, "ชิ้น"
		return l
	}
	boxes := box()
	boxes.Qty, boxes.Normal, boxes.Total = 2, new(int64(2000)), new(int64(2000))
	drug := sells(3, box(), soaps(1, 1000), unsure(2))
	withLess := with(off(sold(box(), soaps(1, 1000)), 100, 100), func(b *Bill) { gave(b, 3, 3) })
	const over, price = "1:over_ceiling 0:over_ceiling ", "1:price_set 1:giver_no_right 1:over_ceiling 0:over_ceiling "
	const paused = "1:price_set 1:giver_no_right 0:approval_in_pause 1:over_ceiling 0:over_ceiling "
	type one struct {
		what     string
		bill     Bill
		staff    int64
		gates    []int
		want     string
		is       func(*approved) // what was approved is another thing than the bill
		now      func(*Bill)     // the bill is another one since
		result   string          // right when it does not say
		inPause  bool
		at       string // when it was sold
		isAbsent bool
	}
	five, both := []int{ofDiscount}, []int{ofControlled, ofAllergy}
	to := func(lines ...Line) func(*Bill) {
		return func(b *Bill) { b.Lines, b.Total, b.Cash = lines, sum(lines), paid(sum(lines)) }
	}
	for i, c := range []one{
		{what: "BIL-01/S170 10% by an assistant, and a pharmacist approved", bill: less(100, 3, 3), staff: 4, gates: five},
		{what: "BIL-01/S170 more than a pharmacist may", bill: less(101, 3, 3), staff: 4, gates: five, want: over},
		{what: "BIL-01/S170 an owner", bill: less(500, 3, 3), staff: 1, gates: five},
		{what: "BIL-01/S170 a price", bill: at(900), staff: 4, gates: five, want: "1:price_set "},
		{what: "BIL-01/S170 a price that is too low for a pharmacist", bill: at(899), staff: 4, gates: five, want: "1:price_set " + over},
		{what: "BIL-01/S170 a discount of somebody else", bill: less(50, 3, 4), staff: 4, gates: five},
		{what: "BIL-01/S170 too much together", bill: two, staff: 4, gates: five, want: "1:price_set 1:giver_unproven 0:giver_unproven "},
		{what: "BIL-01/S170 which an owner may", bill: two, staff: 1, gates: five, want: "1:price_set "},

		{what: "BIL-01/S171 no such event", bill: less(100, 3, 3), staff: 4, gates: five, isAbsent: true, want: "0:approval_missing " + over},
		{what: "BIL-01/S171 a wrong PIN", bill: at(900), staff: 4, gates: five, result: "wrong", want: "1:price_set 1:giver_no_right 0:approval_pin_wrong 1:over_ceiling 0:over_ceiling "},
		{what: "BIL-01/S171 the one of before", bill: less(100, 3, 3), staff: 4, gates: five, result: "old", want: "0:approval_pin_wrong " + over},
		{what: "BIL-01/S171 nobody can tell", bill: less(100, 3, 3), staff: 4, gates: five, result: "unknown", want: "0:approval_pin_unknown " + over},
		{what: "BIL-01/S171 5 minutes after the sale", bill: less(100, 3, 3), staff: 4, gates: five, at: "2026-06-01T10:05:00+07:00"},
		{what: "BIL-01/S171 and later", bill: less(100, 3, 3), staff: 4, gates: five, at: "2026-06-01T10:05:01+07:00", want: "0:approval_time_wrong " + over},
		{what: "BIL-01/S171 a day before", bill: less(100, 3, 3), staff: 4, gates: five, at: "2026-05-31T10:00:00+07:00"},
		{what: "BIL-01/S171 and earlier", bill: less(100, 3, 3), staff: 4, gates: five, at: "2026-05-31T09:59:59+07:00", want: "0:approval_time_wrong " + over},
		{what: "BIL-01/S176 not looked at yet", bill: at(900), staff: 4, gates: five, result: "waiting", inPause: true, want: paused},
		{what: "BIL-01/S176 right in the end", bill: at(900), staff: 4, gates: five, inPause: true, want: paused},
		{what: "BIL-01/S176 wrong", bill: at(900), staff: 4, gates: five, result: "wrong", inPause: true, want: paused},
		{what: "BIL-01/S176 the one of before", bill: at(900), staff: 4, gates: five, result: "old", inPause: true, want: paused},
		{what: "BIL-01/S176 nobody can tell", bill: at(900), staff: 4, gates: five, result: "unknown", inPause: true, want: paused},
		{what: "BIL-01/S176 of who has no right, and of another bill", bill: at(900), staff: 11, gates: five, inPause: true, is: func(of *approved) { of.BillEvent = event(1) }, want: paused},

		{what: "BIL-01/S172 of another bill", bill: less(100, 3, 3), staff: 4, gates: five, is: func(of *approved) { of.BillEvent = event(1) }, want: "0:approval_other " + over},
		{what: "BIL-01/S172 by somebody else", bill: less(100, 3, 3), staff: 4, gates: five, is: func(of *approved) { of.Staff = 1 }, want: "0:approval_other " + over},
		{what: "BIL-01/S172 for another gate", bill: less(100, 3, 3), staff: 4, gates: five, is: func(of *approved) { of.Gates = []int{ofControlled} }, want: "0:approval_other " + over},

		{what: "BIL-01/S173 another seller", bill: less(100, 3, 3), staff: 4, gates: five, now: func(b *Bill) { b.Seller = new(int64(1)) }},
		{what: "BIL-01/S173 another seller of a price", bill: at(900), staff: 4, gates: five, now: func(b *Bill) { b.Seller = new(int64(1)) }, want: "1:price_set "},
		{what: "BIL-01/S173 another seller, and more than who approved may", bill: less(101, 1, 3), staff: 4, gates: five, now: func(b *Bill) { b.Seller = new(int64(3)) }, want: over},
		{what: "BIL-01/S173 another seller and total", bill: less(100, 1, 3), staff: 4, gates: five, is: func(of *approved) { of.Total = nil }, now: func(b *Bill) { b.Seller = new(int64(3)) }, want: "0:approval_other " + over},
		{what: "BIL-01/S173 another quantity", bill: less(100, 3, 3), staff: 4, gates: five, is: func(of *approved) { of.Lines[0].Qty = 2 }, want: "0:approval_other " + over},
		{what: "BIL-01/S173 another price", bill: at(900), staff: 4, gates: five, is: func(of *approved) { of.Lines[0].Override = new(int64(901)) }, want: "1:price_set 1:giver_no_right 0:approval_other 1:over_ceiling 0:over_ceiling "},
		{what: "BIL-01/S173 set by another", bill: at(900), staff: 4, gates: five, is: func(of *approved) { of.Lines[0].OverrideBy = nil }, want: "1:price_set 1:giver_no_right 0:approval_other 1:over_ceiling 0:over_ceiling "},
		{what: "BIL-01/S173 another discount", bill: less(100, 3, 3), staff: 4, gates: five, is: func(of *approved) { of.Discount = &Discount{Satang: new(int64(99)), By: of.Seller} }, want: "0:approval_other " + over},
		{what: "BIL-01/S173 another total", bill: less(100, 3, 3), staff: 4, gates: five, is: func(of *approved) { of.Total = nil }, want: "0:approval_other " + over},

		{what: "BIL-01/S174 one PIN for a drug and a discount, and the discounted one is gone", bill: withLess, staff: 4, gates: both, is: func(of *approved) { of.Gates = []int{ofControlled, ofAllergy, ofDiscount} }, now: func(b *Bill) { to(box())(b); b.Discount = nil }},
		{what: "BIL-01/S174 and the bill still says that the discount was approved", bill: withLess, staff: 4, gates: []int{ofControlled, ofDiscount}, now: func(b *Bill) { to(box())(b); b.Discount = nil }, want: "0:approval_other "},
		{what: "BIL-01/S174 with one more gate than was approved", bill: drug, staff: 4, gates: both, is: func(of *approved) { of.Gates = []int{ofControlled} }, want: "0:approval_other "},
		{what: "BIL-01/S174 as it was", bill: drug, staff: 4, gates: both},
		{what: "BIL-01/S174 without the drug", bill: drug, staff: 4, gates: both, now: to(soaps(1, 1000))},
		{what: "BIL-01/S174 less of it in another unit, and more soap", bill: drug, staff: 4, gates: both, now: to(pieces(1, 4), pieces(1, 6), soaps(2, 1000))},
		{what: "BIL-01/S174 one more in the base unit", bill: drug, staff: 4, gates: both, now: to(pieces(1, 5), pieces(1, 6)), want: "0:approval_other "},
		{what: "BIL-01/S174 twice as much", bill: drug, staff: 4, gates: both, now: to(boxes), want: "0:approval_other "},
		{what: "BIL-01/S174 another drug", bill: sells(3, soaps(1, 1000)), staff: 4, gates: both, now: to(soaps(1, 1000), box()), want: "0:approval_other "},
		{what: "BIL-01/S174 less of what may have an ingredient", bill: drug, staff: 4, gates: both, now: to(unsure(1))},
		{what: "BIL-01/S174 more of it", bill: drug, staff: 4, gates: both, now: to(unsure(3)), want: "0:approval_other "},
		{what: "BIL-01/S174 a product that nobody knows", bill: sells(3, box()), staff: 4, gates: both, now: to(box(), pieces(9, 1)), want: "2:product_unknown 0:approval_other 0:no_total "},

		{what: "BIL-01/S175 a pharmacist who may set no price", bill: less(100, 3, 3), staff: 11, gates: five, want: "0:approver_no_right " + over},
		{what: "BIL-01/S175 an owner for a drug", bill: drug, staff: 1, gates: []int{ofControlled}, want: "0:approver_no_right "},
		{what: "BIL-01/S175 a pharmacist for a drug", bill: drug, staff: 11, gates: []int{ofControlled}},
		{what: "BIL-01/S175 who may not pass a gate for the patient", bill: drug, staff: 11, gates: []int{ofAllergy}, want: "0:approver_no_right 1:needs_pharmacist "},
		{what: "SAF-03/S13 two drugs that must not be taken together, with an allergy and the drug itself", bill: drug, staff: 4, gates: []int{ofControlled, ofAllergy, ofInteraction}},
		{what: "SAF-03/S13 more of the drug", bill: drug, staff: 4, gates: []int{ofControlled, ofInteraction}, now: to(boxes), want: "0:approval_other "},
		{what: "SAF-03/S13 only the drug was approved", bill: drug, staff: 4, gates: []int{ofControlled, ofInteraction}, is: func(of *approved) { of.Gates = []int{ofControlled} }, want: "0:approval_other "},
		{what: "SAF-03/S13 who may not pass a gate for the patient", bill: drug, staff: 11, gates: []int{ofControlled, ofInteraction}, want: "0:approver_no_right "},
		{what: "SAF-03/S13 an owner", bill: drug, staff: 1, gates: []int{ofInteraction}, want: "0:approver_no_right 1:needs_pharmacist "},
		{what: "POS-07/S36 a pharmacist who took note of what somebody on warfarin said", bill: drug, staff: 11, gates: []int{ofControlled, ofWarfarin}},
		{what: "POS-07/S36 more of the drug", bill: drug, staff: 11, gates: []int{ofControlled, ofWarfarin}, now: to(boxes), want: "0:approval_other "},
		{what: "POS-07/S36 an owner", bill: drug, staff: 1, gates: []int{ofWarfarin}, want: "0:approver_no_right 1:needs_pharmacist "},
		{what: "BIL-01/S175 closed", bill: less(100, 3, 3), staff: 6, gates: five, want: "0:approver_no_right " + over},
		{what: "BIL-01/S175 nobody", bill: less(100, 3, 3), staff: 99, gates: five, want: "0:approver_no_right " + over},
		{what: "BIL-01/S175 saved since", bill: less(100, 3, 3), staff: 5, gates: five, want: "0:approver_changed " + over},
		{what: "BIL-01/S175 on the last day of a pharmacist, and sold after it", bill: with(less(100, 3, 3), func(b *Bill) { b.SoldAt = "2026-07-01T00:30:00+07:00" }), staff: 4, gates: five, at: "2026-06-30T23:50:00+07:00"},
		{what: "BIL-01/S175 on the day after", bill: with(less(100, 3, 3), func(b *Bill) { b.SoldAt = "2026-07-01T00:30:00+07:00" }), staff: 4, gates: five, at: "2026-07-01T00:10:00+07:00", want: "0:approver_no_right " + over},
	} {
		n := i + 1
		of, b, moment, result := asSeen(fmt.Sprintf("%02x000000-0000-0000-0000-000000000000", n), c.bill, c.staff, c.gates...), c.bill, c.at, c.result
		b.Approvals = of.with(n)
		if c.is != nil {
			c.is(&of)
			b.Approvals[0].Content = body(of)
		}
		if c.now != nil {
			c.now(&b)
		}
		if moment == "" {
			moment = b.SoldAt
		}
		if result == "" {
			result = "right"
		}
		if !c.isAbsent {
			s.entered(t, n, c.staff, moment, result, c.inPause, body(of))
		}
		equal(t, c.what, s.reasons(t, byte(n), b), c.want)
	}

	for i, staff := range [][]int64{{4, 1}, {1, 4}} { // a pharmacist, for whom it is too much, and an owner
		id, b := byte(0xe0+i), less(500, 3, 3)
		for n, one := range staff {
			of := asSeen(fmt.Sprintf("%02x000000-0000-0000-0000-000000000000", id), b, one, ofDiscount)
			s.entered(t, 80+2*i+n, one, june, "right", false, body(of))
			b.Approvals = append(b.Approvals, of.with(80+2*i+n)...)
		}
		equal(t, "BIL-01/S170 the most that one of them may", s.reasons(t, id, b), "")
	}
	stolen := less(100, 3, 3)
	mine := asSeen("e8000000-0000-0000-0000-000000000000", stolen, 4, ofDiscount)
	s.entered(t, 89, 1, june, "right", false, body(mine))
	stolen.Approvals = mine.with(89)
	equal(t, "BIL-01/S172 the PIN was of somebody else than the bill says", s.reasons(t, 0xe8, stolen), "0:approval_other "+over)

	other := less(100, 3, 3)
	of := asSeen("f0000000-0000-0000-0000-000000000000", other, 4, ofDiscount)
	s.entered(t, 90, 4, june, "right", false, body(of)+" ")
	other.Approvals = of.with(90)
	equal(t, "BIL-01/S172 another hash", s.reasons(t, 0xf0, other), "0:approval_other "+over)
	of.BillEvent = "f1000000-0000-0000-0000-000000000000"
	s.entered(t, 91, 4, june, "right", false, body(of))
	s.run(t, "alter table org.device_event disable trigger keep; update org.device_event set device_id = 2 where device_seq = 91; alter table org.device_event enable trigger keep")
	other.Approvals = of.with(91)
	equal(t, "BIL-01/S172 of another device", s.reasons(t, 0xf1, other), "0:approval_missing "+over)

	s.receive(t, 1, 2, 5, new("2099-12-31"), new(int64(50_000)))
	s.run(t, "update stock.lot set created_at = '2026-01-01Z'")
	cheap := at(900)
	of = asSeen("f2000000-0000-0000-0000-000000000000", cheap, 1, ofDiscount)
	s.entered(t, 92, 1, june, "right", false, body(of))
	cheap.Approvals = of.with(92)
	s.reasons(t, 0xf2, cheap)
	equal(t, "BIL-01/S170 below cost", s.rows(t, "select why from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '"+of.BillEvent+"' and why <> 'bill_no_used' order by c.id"), "price_set, below_cost")
	equal(t, "BIL-01/S170 and without anybody", s.reasons(t, 0xf3, at(900)), price)
}

func TestADeviceHearsNothingOfAPIN(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	answer := func(n int, b Bill) string {
		return regexp.MustCompile(`"billId":\d+`).ReplaceAllString(s.send(t, 1, event(n), fmt.Sprint(n), body(b)), "")
	}
	heard, found := map[string]bool{}, map[string]bool{}
	all := []Bill{}
	for i, result := range []string{"right", "wrong", "old", "unknown", "waiting", "right in a pause", "wrong in a pause", ""} {
		n := i + 1
		b := with(bill(n, set(soaps(1, 1000), 500)), func(b *Bill) { gave(b, 3, 3) })
		of := asSeen(event(n), b, 1, ofDiscount)
		b.Approvals = of.with(n)
		if is, _, inPause := strings.Cut(result, " "); is != "" {
			s.entered(t, n, 1, b.SoldAt, is, inPause || is == "waiting", b.Approvals[0].Content)
		}
		heard[answer(n, b)], all = true, append(all, b)
		found[s.rows(t, "select why from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '"+event(n)+"' order by c.id")] = true
	}
	if len(heard) != 1 || !heard[`{"result":"recorded",,"checks":2}`] || len(found) != 5 { // price_set and short. All of a pause are the same, and so are wrong and old
		t.Errorf("BIL-01/S177 the device hears %v, of %v", heard, found)
	}
	before := s.rows(t, "select concat_ws(' ', sale_id, why) from sale.sale_check order by id")
	s.run(t, "update org.device_event set result = 'right', pin_key_id = null, sealed_pin = null, checked_at = now() where result = 'waiting'")
	clear(heard)
	for i, b := range all {
		heard[answer(i+1, b)] = true
	}
	if len(heard) != 1 || !heard[`{"result":"same",,"checks":2}`] {
		t.Errorf("BIL-01/S177 sent again it hears %v", heard)
	}
	equal(t, "BIL-01/S177 the reasons after another result", s.rows(t, "select concat_ws(' ', sale_id, why) from sale.sale_check order by id"), before)
	if out := body(s.details(t, viewer{Actor: till}, 2)); strings.Contains(out, "approval") || strings.Contains(out, "giver") {
		t.Errorf("BIL-01/S177 who may not open the queue sees %s", out)
	}
}

func TestAnApproverOfBeforeARestore(t *testing.T) {
	s, with := twice(t, func(shop) {}) // person 3, an owner in both, is not the same one
	at := time.Now().Format(time.RFC3339)
	for i, one := range []struct {
		with SoldWith
		want bool
	}{{SoldWith{}, false}, {with, true}} {
		n := i + 1
		b := bill(n, soaps(1, 1000))
		b.SoldAt = at
		of := asSeen(event(n), b, 3, ofDiscount)
		b.Approvals = of.with(n)
		s.entered(t, n, 3, time.Now().Format(time.RFC3339Nano), "right", false, body(of))
		s.sendWith(t, one.with, 1, event(n), "A", fmt.Sprint(n), body(b))
		got := s.rows(t, "select c.why from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '"+event(n)+"' order by c.id")
		equal(t, "BIL-01/S175 somebody else has the number: "+got, fmt.Sprint(strings.Contains(got, ApproverNoRight)), fmt.Sprint(one.want))
	}
}

func TestApprovalsThatCannotBeRead(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	const secret = "SECRET-MADE-UP"
	for i, c := range []struct{ what, old, new string }{
		{"another field in it", `{\"billEvent`, `{\"answers\":\"` + secret + `\",\"billEvent`},
		{"in a line of it", `{\"product`, `{\"warning\":\"` + secret + `\",\"product`},
		{"a name twice", `{\"billEvent`, `{\"billEvent\":\"` + secret + `\",\"billEvent`},
		{"a name twice, and others are missing", `{\"billEvent`, `{\"billEvent\":\"` + secret + `\",\"billEvent`},
		{"a name twice in a line", `{\"product`, `{\"unit\":\"` + secret + `\",\"product`},
		{"the content twice", `"content":`, `"content":"` + secret + `","content":`},
		{"the list twice", `"approvals":[`, `"approvals":["` + secret + `"],"approvals":[`},
		{"a field that is nothing is missing", `,\"share\":null`, ``},
		{"a gate twice", `"gates":[15],"content"`, `"gates":[15,15],"content"`},
		{"a gate twice in it", `\"gates\":[15]`, `\"gates\":[15,15]`},
		{"a name in capitals", `\"billEvent`, `\"BILLEVENT`},
		{"no bill", `\"billEvent\":\"0000`, `\"billEvent\":\"` + secret},
		{"a field is missing", `,\"overrideBy\":null`, ``},
		{"a number as a text", `\"total\":500`, `\"total\":\"` + secret + `\"`},
		{"something after it", `}"}]`, `} ` + secret + `"}]`},
		{"a PIN", `{"event":`, `{"pin":"` + secret + `","event":`},
		{"no event", pinEvent(9), secret},
		{"another gate", `"gates":[15],"content"`, `"gates":[5],"content"`},
		{"no gate", `"gates":[15],"content"`, `"gates":[],"content"`},
		{"nobody", `"staff":1,"gates":[15],"content"`, `"staff":null,"gates":[15],"content"`},
		{"no list", `"approvals":[`, `"approvals":"` + secret + `","more":[`},
		{"nothing in it", `"approvals":[`, `"approvals":[null,`},
		{"too many", `"approvals":[`, `"approvals":[` + strings.Repeat(`{"a":"`+secret+`"},`, mostApprovals)},
		{"two lists", `"approvals":[`, `"Approvals":["` + secret + `"],"approvals":[`},
	} {
		n := i + 1
		b := with(off(bill(n, soaps(1, 1000)), 500, 500), func(b *Bill) { gave(b, 3, 3) })
		b.Approvals = asSeen(event(n), b, 1, ofDiscount).with(9)
		text := strings.Replace(body(b), c.old, c.new, 1)
		if strings.HasSuffix(c.what, "others are missing") {
			text = strings.Replace(text, `,\"override\":null,\"overrideBy\":null`, ``, 1)
		}
		if text == body(b) {
			t.Fatalf("%s: %s is not in %s", c.what, c.old, text)
		}
		for _, want := range []string{"recorded", "same"} {
			if got := s.send(t, 1, event(n), fmt.Sprint(n), text); !strings.HasPrefix(got, `{"result":"`+want) {
				t.Errorf("BIL-01/S178 %s: %s", c.what, got)
			}
		}
		if got := s.rows(t, "select why from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '"+event(n)+"' order by c.id"); !strings.Contains(got, ApprovalUnreadable) || !strings.Contains(got, overCeiling) {
			t.Errorf("BIL-01/S178 %s: %s", c.what, got)
		}
	}
	if got := s.rows(t, "select content::text from sale.sale union all select content::text from sale.sale_other union all select convert_from(body, 'UTF8') from sale.sale_sent where body is not null"); strings.Contains(got, secret) || !strings.Contains(got, `"more"`) {
		t.Errorf("BIL-01/S178 it is kept: %s", got)
	}
}

func TestADrugThatNoPharmacistApproved(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	nobody := func(b Bill) Bill { return with(b, func(b *Bill) { b.Approvals = []Approval{} }) }
	named := with(sells(3, box()), func(b *Bill) { b.Approvals = asSeen(event(1), *b, 4, ofControlled).with(1) })
	const unchecked = "1:history_unchecked 1:limit_unchecked 1:drug_rules_unchecked "
	for i, c := range []struct {
		what, sql string
		bill      Bill
		want      string
	}{
		{"BIL-01/S179 an assistant", "", nobody(sells(3, box(), soaps(1, 1000))), unchecked + "1:needs_pharmacist "},
		{"BIL-01/S179 the device cannot say", "", sells(3, box()), unchecked},
		{"BIL-01/S179 a pharmacist sold it", "", nobody(sells(4, box())), unchecked},
		{"BIL-01/S179 nobody knows what the seller was", "", nobody(sells(5, box())), "0:seller_changed " + unchecked},
		{"BIL-01/S179 one that did not come has its own reason", "", named, "0:approval_missing " + unchecked},
		{"BIL-01/S179 a general drug", "update catalog.product set legal_class = 'general' where id = 1", nobody(sells(3, box())), "1:history_unchecked 1:drug_rules_unchecked "},
		{"BIL-01/S179 nobody is sure what it is", "update catalog.product set legal_class = 'dangerous', needs_pharmacist = true where id = 1", nobody(sells(3, box())), "1:not_confirmed 1:prescription_unchecked " + unchecked},
	} {
		if c.sql != "" {
			s.run(t, c.sql)
		}
		equal(t, c.what, s.everything(t, byte(i+1), c.bill), c.want)
	}
	of := asSeen("0a000000-0000-0000-0000-000000000000", sells(3, box()), 4, ofControlled, ofAllergy)
	s.run(t, "update catalog.product set needs_pharmacist = false where id = 1")
	s.entered(t, 2, 4, june, "right", false, body(of))
	equal(t, "BIL-01/S179 a pharmacist did", s.everything(t, 10, with(sells(3, box()), func(b *Bill) { b.Approvals = of.with(2) })), unchecked)

	parties, isAll := partiesIn([]byte(body(named)))
	equal(t, "BIL-01/S180", fmt.Sprint(parties, isAll), "[3 4] true")
	_, isAll = partiesIn([]byte(strings.Replace(body(named), `"staff":4`, `"staff":null`, 1)))
	equal(t, "BIL-01/S180 nobody says who approved", fmt.Sprint(isAll), "false")
}

func TestTheClockOfADevice(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 50, new("2099-12-31"), nil)
	at := func(ago time.Duration) string { return time.Now().Add(-ago).Format(time.RFC3339) }
	send := func(n int, clock string) (is Sent) {
		if err := dbtest.Within(t, "the answer for a bill", func(ctx context.Context) (err error) {
			is, err = s.Send(ctx, db.Actor{Shop: 1, Device: 1}, event(n), "A", fmt.Sprint(n), SoldWith{}, clock, []byte(body(with(bill(n, soaps(1, 1000)), func(b *Bill) { b.SoldAt = "2026-12-01T10:00:00+07:00" }))))
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return is
	}
	const reasons = "select concat_ws(' ', sale_id, why) from sale.sale_check where why = 'clock_other' order by id"
	for i, clock := range []string{"", at(0), at(4 * time.Minute), at(-4 * time.Minute), at(6 * time.Minute), at(-6 * time.Minute), "2569-12-29T10:00:00+07:00", "x"} {
		send(i+1, clock)
	}
	equal(t, "BIL-01/S181", s.rows(t, reasons), "5 clock_other, 6 clock_other, 7 clock_other, 8 clock_other")
	first, second := send(1, at(time.Hour)), send(5, at(0))
	equal(t, "BIL-01/S181 sent again", fmt.Sprint(first.Result, " ", second.Result, " ", second.Checks-first.Checks, " ", s.rows(t, reasons)), "same same 1 5 clock_other, 6 clock_other, 7 clock_other, 8 clock_other")
}

func TestTheApprovalInTheExample(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct {
		Bill                     Bill
		BillEvent, ContentHashes any
		Approvals, Checked       json.RawMessage
	}
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	file.Bill.Checked, file.Bill.RulesVersion = new(readChecked([]json.RawMessage{file.Checked})), rulesVersion
	equal(t, "BIL-01/S197 what the example says of the gates is believed", fmt.Sprint(file.Bill.isBelieved()), "true")
	file.Bill.Checked = nil
	b, why := understand(tidy([]byte(strings.Replace(body(file.Bill), "{", `{"approvals":`+string(file.Approvals)+",", 1))))
	if why != "" || len(b.Approvals) == 0 {
		t.Fatalf("BIL-01/S182 %s %+v", why, b.Approvals)
	}
	hashes := []any{}
	for _, a := range b.Approvals {
		of, isRight := a.read()
		if !isRight || of.BillEvent != file.BillEvent || !slices.Equal(of.Gates, a.Gates) || of.Staff != *a.Staff || !of.holds(ofDiscount, b, nil) {
			t.Errorf("BIL-01/S182 %+v", a)
		}
		hashes = append(hashes, fmt.Sprintf("%x", sha256.Sum256([]byte(a.Content))))
	}
	equal(t, "BIL-01/S182 the hashes", fmt.Sprint(hashes), fmt.Sprint(file.ContentHashes))
}
