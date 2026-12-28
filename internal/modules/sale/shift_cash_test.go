package sale

import (
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
)

// ofBill is a bill as the device sends it. Its event is number 100 + seq.
type ofBill struct {
	seq    int
	series string
	body   string
}

func (s shop) sells(t *testing.T, b ofBill) string {
	t.Helper()
	return s.sendIn(t, 1, event(100+b.seq), b.series, fmt.Sprint(b.seq), b.body)
}

// forCash is a bill of this much in cash, so many minutes after 10 o'clock as its seq.
func forCash(seq int, satang int64) ofBill {
	return ofBill{seq, "A", body(with(pays(sold(soaps(1, 1000)), 0, coins(satang)), func(b *Bill) { b.SoldAt = fmt.Sprintf("2026-08-01T10:%02d:00+07:00", seq) }))}
}

// goes sends events, which are texts, and bills in this order.
func (s shop) goes(t *testing.T, all ...any) {
	t.Helper()
	for _, one := range all {
		if b, is := one.(ofBill); is {
			s.sells(t, b)
		} else {
			s.takes(t, till, one.(string))
		}
	}
}

// cash gives for each shift, the last one first: bills, net, float, expected, difference, and why nobody can be sure. Then the bills outside, if there are any.
func (s shop) cash(t *testing.T) string {
	t.Helper()
	page, all := s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01")}), []string{}
	for _, one := range page.Shifts {
		c := one.Cash
		text := strings.Join([]string{body(c.BillCount), body(c.NetSatang), body(c.FloatSatang), body(c.ExpectedSatang), body(c.DifferenceSatang)}, " ")
		for _, u := range c.Unsure {
			text += fmt.Sprintf(" %s:%d", u.Why, u.Count)
		}
		all = append(all, text)
	}
	if o := page.Outside; o.BillCount > 0 {
		all = append(all, fmt.Sprintf("outside %d %d %d", o.BillCount, o.UnknownCount, o.CashSatang))
	}
	return strings.Join(all, ", ")
}

func TestCashOfAShift(t *testing.T) {
	s := setup(t)
	open := func(n, seq int, float string) string { return ofShift(n, seq, "open", `,"amountSatang":`+float) }
	count := func(seq, satang int) string {
		return ofShift(1, seq, "count", fmt.Sprintf(`,"amountSatang":%d`, satang))
	}
	moves := func(n, seq int, kind string, satang int) string {
		return ofShift(n, seq, kind, fmt.Sprintf(`,"amountSatang":%d,"reason":"x"`, satang))
	}
	close := func(n, seq, satang int) string {
		return ofShift(n, seq, "close", fmt.Sprintf(`,"amountSatang":%d`, satang))
	}
	in := func(series string, b ofBill) ofBill { b.series = series; return b }
	paying := func(seq int, all ...Payment) ofBill {
		b := forCash(seq, 1)
		b.body = body(with(pays(sold(soaps(1, 1000)), 0, all...), func(b *Bill) { b.SoldAt = fmt.Sprintf("2026-08-01T10:%02d:00+07:00", seq) }))
		return b
	}
	noAmount := coins(1)
	noAmount.Amount = nil
	unread := func(seq int) ofBill { return ofBill{seq, "A", "{"} }
	for _, one := range []struct {
		scenario string
		all      []any
		want     string
	}{
		{"PAY-03/S25", []any{open(1, 1, "500"), forCash(2, 1000), moves(1, 3, "cash_out", 200), close(1, 4, 1250)}, "1 800 500 1300 -50"},
		{"PAY-03/S25 more than one way to pay", []any{open(1, 1, "500"), paying(2, coins(300), seenBy(1, "card", 700)), moves(1, 3, "cash_in", 200)}, "1 500 500 1000 null"},
		{"PAY-03/S25 nothing was sold", []any{open(1, 1, "0"), close(1, 2, 0)}, "0 0 0 0 0"},
		{"PAY-03/S26", []any{open(1, 1, "null"), forCash(2, 1000), close(1, 3, 1500)}, "1 1000 null null null"},
		{"PAY-03/S27", []any{open(1, 1, "null"), forCash(2, 1000), moves(1, 3, "cash_out", 200), count(4, 1300), forCash(5, 10), close(1, 6, 1300)}, "2 810 500 1310 -10"},
		{"PAY-03/S27 it was known", []any{open(1, 1, "500"), count(2, 9), close(1, 3, 500)}, "0 0 500 500 0"},
		{"PAY-03/S29", []any{open(1, 1, "500"), forCash(3, 1000), close(1, 6, 1500)}, "1 1000 500 1500 0 missing:3"},
		{"PAY-03/S29 while it is open", []any{open(1, 1, "500"), forCash(4, 1000)}, "1 1000 500 1500 null missing:2"},
		{"PAY-03/S30 a bill", []any{open(1, 1, "500"), unread(2), close(1, 3, 500)}, "0 0 500 500 0 unread:1"},
		{"PAY-03/S30 an event", []any{open(1, 1, "500"), moves(1, 2, "cash_out", 0), close(1, 3, 500)}, "0 0 500 500 0 unread:1"},
		{"PAY-03/S30 something else came as the same event", []any{open(1, 1, "500"), moves(1, 2, "cash_out", 5), moves(1, 2, "cash_out", 6), close(1, 3, 495)}, "0 -5 500 495 0 unread:1"},
		{"PAY-03/S31 a bill and an event", []any{open(1, 1, "500"), moves(1, 2, "cash_in", 5), forCash(2, 1000), close(1, 3, 1505)}, "1 1005 500 1505 0 clash:1"},
		{"PAY-03/S31 a bill and the opening", []any{open(1, 1, "500"), forCash(1, 1000), close(1, 2, 500)}, "0 0 500 500 0 clash:1, outside 1 0 1000"},
		{"PAY-03/S31 a bill and the end", []any{open(1, 1, "500"), close(1, 2, 500), forCash(2, 1000)}, "1 1000 500 1500 -1000 clash:1"},
		{"PAY-03/S32", []any{fromSeries("Z", open(1, 1, "500")), in("Z", forCash(2, 1000)), fromSeries("Z", close(1, 3, 1500))}, "1 1000 500 1500 0 series_not_given:3"},
		{"PAY-03/S32 one bill", []any{open(1, 1, "500"), in("Z", forCash(2, 1000))}, "1 1000 500 1500 null series_not_given:1 by_time:1"},
		{"PAY-03/S33 no amount", []any{open(1, 1, "500"), paying(2, noAmount), forCash(3, 10), close(1, 4, 510)}, "2 10 500 510 0 cash_unknown:1"},
		{"PAY-03/S33 nobody said how", []any{open(1, 1, "500"), paying(2), close(1, 3, 500)}, "1 0 500 500 0 cash_unknown:1"},
		{"PAY-03/S33 no such amount", []any{open(1, 1, "500"), forCash(2, -7), close(1, 3, 500)}, "1 0 500 500 0 cash_unknown:1"},
		{"PAY-03/S34", []any{open(1, 1, "500"), forCash(2, 1000), in("A2", forCash(3, 10)), fromSeries("A2", close(1, 4, 1510)), in("A2", forCash(5, 7))}, "2 1010 500 1510 0 by_time:1, outside 1 0 7"},
		{"PAY-03/S35 never opened", []any{forCash(1, 1000), close(1, 2, 1500)}, "null null null null null not_opened:0, outside 1 0 1000"},
		{"PAY-03/S35 while another was open", []any{open(1, 1, "500"), forCash(2, 1000), open(2, 3, "0"), forCash(4, 10)}, "1 10 0 10 null overlap:0, 1 1000 500 1500 null overlap:0"},
		{"PAY-03/S35 after it was closed", []any{open(1, 1, "500"), close(1, 2, 500), moves(1, 3, "cash_out", 5)}, "0 0 500 500 0 after_close:0"},
		{"PAY-03/S35 before it was opened", []any{moves(1, 1, "cash_out", 5), open(1, 2, "500"), close(1, 3, 495)}, "0 -5 500 495 0 before_open:0"},
		{"PAY-03/S35 opened again", []any{open(1, 1, "500"), forCash(2, 10), open(1, 3, "7"), forCash(4, 100), close(1, 5, 610)}, "2 110 500 610 0 opened_again:0"},
		{"PAY-03/S35 closed again", []any{open(1, 1, "500"), close(1, 2, 400), fromSeries("A2", close(1, 3, 500))}, "0 0 500 500 -100 by_time:0 closed_again:0"},
		{"PAY-03/S35 money in another series than the close", []any{open(1, 1, "500"), close(1, 2, 500), fromSeries("A2", moves(1, 3, "cash_out", 5))}, "0 -5 500 495 5 by_time:0 order_unknown:0"},
		{"PAY-03/S36", []any{forCash(1, 1), open(1, 2, "0"), forCash(3, 10), close(1, 4, 10), forCash(5, 100)}, "1 10 0 10 0, outside 2 0 101"},
	} {
		s.run(t, "truncate sale.shift_event, sale.sale, sale.sale_sent cascade; insert into sale.bill_series (shop_id, device_id, n, name, store) select 1, 1, 2, 'A2', gen_random_uuid() where not exists (select from sale.bill_series where name = 'A2')")
		s.goes(t, one.all...)
		equal(t, one.scenario, s.cash(t), one.want)
	}
}

func TestCashDoesNotGoByWhatCameFirst(t *testing.T) {
	s := setup(t)
	all := []any{ofShift(1, 1, "open", `,"amountSatang":500`), forCash(2, 1000), ofShift(1, 3, "close", `,"amountSatang":1500`), forCash(4, 7)}
	for first := range all {
		for second := range all {
			if first == second {
				continue
			}
			s.run(t, "truncate sale.shift_event, sale.sale, sale.sale_sent cascade")
			s.goes(t, all[first], all[second])
			s.goes(t, all...)
			equal(t, "PAY-03/S25 in any order", s.cash(t), "1 1000 500 1500 0, outside 1 0 7")
		}
	}
	s.send(t, 2, event(500), "2", forCash(2, 1000).body)
	equal(t, "PAY-03/S25 a bill of another device", s.cash(t), "1 1000 500 1500 0, outside 2 0 1007")
}

func TestABillThatComesLate(t *testing.T) {
	s := setup(t)
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":500`), forCash(2, 1000), ofShift(1, 6, "close", `,"amountSatang":1600,"shownExpectedSatang":1610,"shownCashSatang":1110`))
	said := func() string {
		one := s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01")}).Shifts[0]
		return strings.Join([]string{body(one.CountedSatang), body(one.Cash.ShownExpectedSatang), body(one.Cash.ShownCashSatang)}, " ")
	}
	equal(t, "PAY-03/S28 before", s.cash(t)+", "+said(), "1 1000 500 1500 100 missing:3, 1600 1610 1110")
	s.sells(t, forCash(4, 110))
	equal(t, "PAY-03/S28 it came", s.cash(t)+", "+said(), "2 1110 500 1610 -10 missing:2, 1600 1610 1110")
	s.run(t, `insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, content) values (1, 1, gen_random_uuid(), 'A', 3, 'lock', now(), sha256('x'));
		insert into org.device_event_other (shop_id, device_id, why, content, body) values (1, 1, 'unreadable', sha256('y'), '{"series":"A","seq": 5,"kind":"x"}')`)
	equal(t, "PAY-03/S29 the screen was locked", s.cash(t), "2 1110 500 1610 -10")
}
