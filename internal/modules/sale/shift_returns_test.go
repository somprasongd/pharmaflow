package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// numbered is a return of the one bill of device 2, for so many pieces of 10 baht, with its place at the device that gives the money. Seq 0: it has none.
// event: its key is that of this event, or 0.
type numbered struct {
	key    byte
	event  int
	series string
	seq    int64
	in     saleapi.BillReturnRequest
}

func (n numbered) asks() saleapi.BillReturnRequest {
	if n.seq > 0 {
		n.in.Series, n.in.Seq = &n.series, &n.seq
	}
	return n.in
}

// giving gives back that many pieces in cash.
func giving(seq byte, qty int32) numbered {
	return numbered{100 + seq, 0, "A", int64(seq), asks(int64(qty)*1000, back(1, 1, qty, unchecked))}
}

// comesBack records it at device 1.
func (s shop) comesBack(t *testing.T, n numbered) {
	t.Helper()
	id := pgtype.UUID{Bytes: [16]byte{n.key}, Valid: true}
	if n.event > 0 {
		if err := id.Scan(event(n.event)); err != nil {
			t.Fatal(err)
		}
	}
	if err := dbtest.Within(t, "the return", func(ctx context.Context) error {
		_, err := s.returnGoods(ctx, till, 1, id.Bytes, n.asks())
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// wentBack is what a page says about returns: how many, and the money of each way.
func wentBack(r *saleapi.ShiftReturns) string {
	if r == nil {
		return "none"
	}
	text := fmt.Sprint(r.Count)
	for _, p := range r.Paid {
		text += fmt.Sprintf(" %s:%d", p.Method, p.AmountSatang)
	}
	return text
}

// setupReturns has a bill that device 2 sold in its own open shift: 40 pieces, and 5 for nothing.
func setupReturns(t *testing.T) shop {
	t.Helper()
	s := setup(t)
	s.receive(t, 1, 2, 45, nil, nil)
	free := pieces(2, 5, 1, 5)
	free.Discount = free.Total
	s.takes(t, second, fromSeries("B", ofShift(2, 1, "open", `,"amountSatang":0`)))
	s.record(t, second, 1, bill(1, pieces(2, 40, 1, 40), free))
	return s
}

// days gives the shifts of device 1, as cash does but each with its returns, and then the returns outside of the last days, which go by the clock of the server.
func (s shop) days(t *testing.T) string {
	t.Helper()
	all, last := []string{}, time.Now().In(time.FixedZone("", 7*60*60))
	for _, one := range s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(1))}).Shifts {
		c := one.Cash
		text := strings.Join([]string{body(c.BillsSatang), wentBack(c.Returns), "=", body(c.NetSatang), body(c.FloatSatang), body(c.ExpectedSatang), body(c.DifferenceSatang)}, " ")
		for _, u := range c.Unsure {
			text += fmt.Sprintf(" %s:%d", u.Why, u.Count)
		}
		all = append(all, text)
	}
	out := s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new(last.AddDate(0, 0, -1).Format(time.DateOnly)), To: new(last.AddDate(0, 0, 1).Format(time.DateOnly)), DeviceId: new(int64(1))}).Outside
	return strings.Join(append(all, "outside "+wentBack(out.Returns)), ", ")
}

func TestReturnsInAShift(t *testing.T) {
	open := func(seq int, float string) string { return ofShift(1, seq, "open", `,"amountSatang":`+float) }
	of := func(kind string, seq, satang int) string {
		return ofShift(1, seq, kind, fmt.Sprintf(`,"amountSatang":%d,"reason":"x"`, satang))
	}
	inWays, nothing := giving(3, 3), giving(3, 1)
	inWays.in.Payments = []saleapi.BillReturnedPayment{{Method: inCash, AmountSatang: 600}, {Method: "transfer", AmountSatang: 1400}, {Method: inCash, AmountSatang: 1000}}
	nothing.seq = 0
	in := func(series string, n numbered) numbered { n.series = series; return n }
	other := giving(3, 2)
	other.key = 200
	freely := numbered{201, 0, "A", 2, asks(0, back(2, 1, 1, unchecked))}
	freelyOutside := freely
	freelyOutside.seq = 0
	as := func(event int, n numbered) numbered { n.event = event; return n }
	for _, one := range []struct {
		scenario string
		all      []any
		want     string
	}{
		{"PAY-03/S133", []any{open(1, "5000"), forCash(2, 3000), giving(3, 1), of("close", 4, 7000)}, "3000 1 cash:1000 = 2000 5000 7000 0, outside none"},
		{"PAY-03/S134", []any{open(1, "5000"), forCash(2, 3000), inWays, giving(4, 1), of("close", 5, 5400)}, "3000 2 cash:2600 transfer:1400 = 400 5000 5400 0, outside none"},
		{"PAY-03/S134 no return", []any{open(1, "5000"), forCash(2, 3000)}, "3000 none = 3000 5000 8000 null, outside none"},
		{"PAY-03/S134 nothing to give back", []any{open(1, "5000"), freely, giving(3, 1)}, "0 2 cash:1000 = -1000 5000 4000 null, outside none"},
		{"PAY-03/S134 nothing to give back, alone", []any{open(1, "5000"), freely}, "0 1 = 0 5000 5000 null, outside none"},
		{"PAY-03/S134 PAY-03/S136 nothing to give back", []any{open(1, "5000"), freelyOutside}, "0 none = 0 5000 5000 null, outside 1"},
		{"PAY-03/S135", []any{open(1, "null"), forCash(2, 3000), giving(3, 1), ofShift(1, 4, "count", `,"amountSatang":7000`), giving(5, 2), of("close", 6, 5000)}, "3000 2 cash:3000 = 0 5000 5000 0, outside none"},
		{"PAY-03/S136 before it was opened", []any{giving(1, 1), open(2, "5000"), of("close", 3, 5000)}, "0 none = 0 5000 5000 0, outside 1 cash:1000"},
		{"PAY-03/S136 after it was closed", []any{open(1, "5000"), of("close", 2, 5000), giving(3, 1)}, "0 none = 0 5000 5000 0, outside 1 cash:1000"},
		{"PAY-03/S136 without a number", []any{open(1, "5000"), nothing}, "0 none = 0 5000 5000 null, outside 1 cash:1000"},
		{"PAY-03/S138", []any{open(1, "5000"), giving(4, 1)}, "0 1 cash:1000 = -1000 5000 4000 null missing:2, outside none"},
		{"PAY-03/S139 a bill", []any{open(1, "5000"), forCash(2, 3000), giving(2, 1), of("close", 3, 7000)}, "3000 1 cash:1000 = 2000 5000 7000 0 clash:1, outside none"},
		{"PAY-03/S139 an event", []any{open(1, "5000"), of("cash_in", 2, 10), giving(2, 1), of("close", 3, 4010)}, "0 1 cash:1000 = -990 5000 4010 0 clash:1, outside none"},
		{"PAY-03/S139 the end", []any{open(1, "5000"), of("close", 3, 4000), giving(2, 1), giving(3, 1)}, "0 2 cash:2000 = -2000 5000 3000 1000 clash:1, outside none"},
		{"PAY-03/S139 another return", []any{open(1, "5000"), forCash(2, 3000), giving(3, 1), other, of("close", 4, 5000)}, "3000 2 cash:3000 = 0 5000 5000 0 clash:1, outside none"},
		{"PAY-03/S139 the key and the number of a bill", []any{open(1, "5000"), forCash(2, 3000), of("close", 3, 7000), as(102, giving(2, 1))}, "3000 1 cash:1000 = 2000 5000 7000 0 clash:1, outside none"},
		{"PAY-03/S139 the key of a bill", []any{open(1, "5000"), forCash(2, 3000), as(102, giving(3, 1)), of("close", 4, 7000)}, "3000 1 cash:1000 = 2000 5000 7000 0, outside none"},
		{"PAY-03/S139 the key and the number of the end", []any{open(1, "5000"), of("close", 2, 4000), as(2, giving(2, 1))}, "0 1 cash:1000 = -1000 5000 4000 0 clash:1, outside none"},
		{"PAY-03/S139 the key and the number of a bill that nobody can read", []any{open(1, "5000"), ofBill{2, "A", "{"}, as(102, giving(2, 1)), of("close", 3, 4000)}, "0 1 cash:1000 = -1000 5000 4000 0 unread:1 clash:1, outside none"},
		{"PAY-03/S139 the key and the number of an event that nobody can read", []any{open(1, "5000"), of("cash_out", 2, 0), as(2, giving(2, 1)), of("close", 3, 4000)}, "0 1 cash:1000 = -1000 5000 4000 0 unread:1, outside none"},
		{"PAY-03/S139 a bill comes later with the key of a return", []any{open(1, "5000"), as(104, giving(2, 1)), of("close", 3, 4000), forCash(4, 3000)}, "0 1 cash:1000 = -1000 5000 4000 0, outside none"},
		{"PAY-03/S139 a bill comes later with the key and the number of a return", []any{open(1, "5000"), as(102, giving(2, 1)), forCash(2, 3000), of("close", 3, 7000)}, "3000 1 cash:1000 = 2000 5000 7000 0 clash:1, outside none"},
		{"PAY-03/S139 the end comes later with the key and the number of a return", []any{open(1, "5000"), as(2, giving(2, 1)), of("close", 2, 4000)}, "0 1 cash:1000 = -1000 5000 4000 0 clash:1, outside none"},
		{"PAY-03/S140 a series that the device never got", []any{open(1, "5000"), in("Z", giving(2, 1))}, "0 1 cash:1000 = -1000 5000 4000 null series_not_given:1 by_time:1, outside none"},
		{"PAY-03/S140 a new series", []any{open(1, "5000"), in("A2", giving(1, 1))}, "0 1 cash:1000 = -1000 5000 4000 null by_time:1, outside none"},
		{"PAY-03/S140 a new series, and the next shift was opened in it before the return came", []any{open(1, "5000"), fromSeries("A2", of("close", 6, 4000)), fromSeries("A2", ofShift(2, 7, "open", `,"amountSatang":0`)), in("A2", giving(5, 1))}, "0 none = 0 0 0 null, 0 1 cash:1000 = -1000 5000 4000 0 by_time:1, outside none"},
		{"PAY-03/S140 a new series after it was closed", []any{open(1, "5000"), of("close", 2, 5000), in("A2", giving(1, 1))}, "0 none = 0 5000 5000 0, outside 1 cash:1000"},
	} {
		s := setupReturns(t)
		if strings.Contains(fmt.Sprint(one.all...), "A2") {
			s.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store) values (1, 1, 2, 'A2', gen_random_uuid())")
		}
		for _, each := range one.all {
			if n, is := each.(numbered); is {
				s.comesBack(t, n)
			} else {
				s.goes(t, each)
			}
		}
		equal(t, one.scenario, s.days(t), one.want)
	}
}

func TestReturnsStayOutOfTheShiftThatSold(t *testing.T) {
	s := setupReturns(t)
	sellers := func() string {
		return body(s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(2))}).Shifts)
	}
	was := sellers()
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":5000`), ofShift(1, 6, "close", `,"amountSatang":4000,"shownExpectedSatang":5000,"shownCashSatang":0`))
	const shut = "0 none = 0 5000 5000 -1000 missing:4, outside none"
	equal(t, "PAY-03/S138 before", s.days(t), shut)
	n := giving(3, 1)
	equal(t, "BIL-03/S28", s.gives(t, till, 1, n.key, n.asks()), "RF-RX-2569-12-A-000001-1 1000")
	const came = "0 1 cash:1000 = -1000 5000 4000 0 missing:3, outside none"
	equal(t, "PAY-03/S137 PAY-03/S138 it came", s.days(t), came)
	equal(t, "BIL-03/S28 again", s.gives(t, till, 1, n.key, n.asks()), "RF-RX-2569-12-A-000001-1 1000")
	equal(t, "BIL-03/S28 once", s.days(t), came)
	equal(t, "PAY-03/S133 the shift that sold", sellers(), was)
	equal(t, "PAY-03/S137 what the device showed", body(s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(1))}).Shifts[0].Cash.ShownExpectedSatang), "5000")

	sent := s.sells(t, forCash(3, 10))
	if !strings.Contains(s.rows(t, "select why from sale.sale_check"), SeqUsed) {
		t.Errorf("PAY-03/S139 a bill with the number of a return: %s", sent)
	}
	for _, sees := range []bool{true, false} {
		p := saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(1))}
		if text := body(s.shiftsFor(t, sees, p)); strings.Contains(text, "returns") != sees {
			t.Errorf("PAY-03/S141 sees the cash %t: %s", sees, text)
		}
	}
}

func TestReturnsOutsideAreOfTheDeviceAndTheDays(t *testing.T) {
	s, today := setupReturns(t), time.Now().In(time.FixedZone("", 7*60*60))
	for i, who := range []db.Actor{till, second, second} {
		s.gives(t, who, 1, byte(1+i), asks(1000, back(1, 1, 1, unchecked)))
	}
	for _, one := range []struct {
		scenario    string
		device      *int64
		first, last int // days from today, with one more on each side as midnight may pass
		sees        bool
		want        string
	}{
		{"every device", nil, -1, 1, true, "3 cash:3000"}, {"device 1", new(int64(1)), -1, 1, true, "1 cash:1000"}, {"device 2", new(int64(2)), -1, 1, true, "2 cash:2000"},
		{"the days before", nil, -9, -2, true, "none"}, {"the days after", nil, 2, 9, true, "none"}, {"PAY-03/S141", nil, -1, 1, false, "not there"},
	} {
		day := func(n int) *string { return new(today.AddDate(0, 0, n).Format(time.DateOnly)) }
		got := "not there"
		if o := s.shiftsFor(t, one.sees, saleapi.ListShiftsParams{From: day(one.first), To: day(one.last), DeviceId: one.device}).Outside; o != nil {
			got = wentBack(o.Returns)
		}
		equal(t, "PAY-03/S136 "+one.scenario, got, one.want)
	}
}

func TestThePlaceOfAReturn(t *testing.T) {
	s := setupReturns(t)
	for i, one := range []struct {
		scenario string
		series   *string
		seq      *int64
	}{
		{"no series", nil, new(int64(2))}, {"no number", new("A"), nil}, {"0", new("A"), new(int64(0))}, {"more than a browser can count", new("A"), new(int64(mostSeq + 1))}, {"no such series", new("A 1"), new(int64(2))},
	} {
		in := asks(1000, back(1, 1, 1, unchecked))
		in.Series, in.Seq = one.series, one.seq
		equal(t, "BIL-03/S28 "+one.scenario, s.gives(t, till, 1, byte(50+i), in), "seq")
	}
	equal(t, "BIL-03/S28 nothing is kept", s.rows(t, returned), "0 0 0 0")
	for _, n := range []numbered{giving(7, 1), {key: 9, in: asks(1000, back(1, 1, 1, unchecked))}} {
		s.gives(t, till, 1, n.key, n.asks())
	}
	equal(t, "BIL-03/S28", s.rows(t, "select concat_ws(' ', coalesce(series, '-'), coalesce(device_seq, 0), device_id) from sale.sale_return order by id"), "A 7 1, - 0 1")
}

func TestAReturnAfterTheShiftWasAcknowledged(t *testing.T) {
	s := setupReturns(t)
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":5000`), ofShift(2, 4, "open", `,"amountSatang":0`))
	first := func() saleapi.Shift {
		return s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(1))}).Shifts[1]
	}
	equal(t, "PAY-03/S137 somebody saw it", s.acks(t, till, first().Id, "made-up"), "ok")
	n := giving(3, 1)
	s.gives(t, till, 1, n.key, n.asks())
	is := first()
	equal(t, "PAY-03/S137 it came after that", fmt.Sprint(wentBack(is.Cash.Returns), " ", body(is.Cash.NetSatang), " ", is.Acknowledged != nil), "1 cash:1000 -1000 true")
}

func TestAReturnOfABillWithoutANumber(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 5, nil, nil)
	b := bill(1, pieces(2, 5, 1, 5))
	b.No = ""
	s.record(t, second, 1, b)
	equal(t, "BIL-03/S29", s.gives(t, till, 1, 1, asks(1000, back(1, 1, 1, unchecked))), "RF-1-1 1000")
}
