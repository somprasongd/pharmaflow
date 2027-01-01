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

// placed puts a return of the last bill at this place of device 1, without what makes one possible.
func (s shop) placed(t *testing.T, series string, seq int) {
	t.Helper()
	s.run(t, fmt.Sprintf(`insert into sale.sale_return (shop_id, legal_entity_id, device_id, created_by, sale_id, n, return_no, event_id, content_hash, reason, amount, is_void, series, device_seq)
		select shop_id, legal_entity_id, 1, 1, id, %[2]d, 'made-up-' || id || '-%[1]s-%[2]d', gen_random_uuid(), sha256('x'), 'made up', 0, false, '%[1]s', %[2]d from sale.sale order by id desc limit 1`, series, seq))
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
	s.sellsToReturn(t)
	return s
}

func (s shop) sellsToReturn(t *testing.T) {
	t.Helper()
	s.receive(t, 1, 2, 45, nil, nil)
	free := pieces(2, 5, 1, 5)
	free.Discount = free.Total
	s.takes(t, second, fromSeries("B", ofShift(2, 1, "open", `,"amountSatang":0`)))
	s.record(t, second, 1, bill(1, pieces(2, 40, 1, 40), free))
}

// beginsAgain makes the shop of setupReturns as it was before a case, with the same numbers. A database for each case took most of the time
// of a test. What else a case may write to has to be here too: a test compares has before its first case with has after this.
func (s shop) beginsAgain(t *testing.T) {
	t.Helper()
	s.run(t, "truncate sale.sale, sale.sale_sent, sale.shift_event, stock.lot, stock.backorder, platform.audit_log restart identity cascade; alter table sale.bill_series disable trigger keep; delete from sale.bill_series where n > 1; alter table sale.bill_series enable trigger keep")
	s.sellsToReturn(t)
}

// has is what is in every table. Of those that beginsAgain fills anew it is only how many rows, as they have new times and keys.
func (s shop) has(t *testing.T) string {
	t.Helper()
	return dbtest.Content(t, s.pool, "sale", "stock")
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
	unused := func(seq int) string { return ofShift(1, seq, "unused", "") }
	counting := ofShift(1, 4, "count", `,"amountSatang":51200,"unknownReturns":["67000000-0000-0000-0000-000000000000"]`) // the key of giving(3, 1)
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
	s := setupReturns(t)
	first := s.has(t)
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
		{"PAY-03/S145", []any{open(1, "5000"), unused(2), giving(3, 1)}, "0 1 cash:1000 = -1000 5000 4000 null, outside none"},
		{"PAY-03/S145 the shift was closed before anybody knew", []any{open(1, "5000"), of("close", 3, 5000), unused(2)}, "0 none = 0 5000 5000 0, outside none"},
		{"PAY-03/S146 a bill was there", []any{open(1, "5000"), forCash(2, 3000), unused(2)}, "3000 none = 3000 5000 8000 null clash:1, outside none"},
		{"PAY-03/S146 a bill comes later", []any{open(1, "5000"), unused(2), forCash(2, 3000)}, "3000 none = 3000 5000 8000 null clash:1, outside none"},
		{"PAY-03/S146 the return was there", []any{open(1, "5000"), giving(2, 1), unused(2)}, "0 1 cash:1000 = -1000 5000 4000 null clash:1, outside none"},
		{"PAY-03/S150 the server had the return", []any{open(1, "null"), forCash(2, 1200), counting, giving(3, 1), of("close", 5, 50200)}, "1200 1 cash:1000 = 200 50000 50200 0, outside none"},
		{"PAY-03/S150 it refused that", []any{open(1, "null"), forCash(2, 1200), counting, unused(3), of("close", 5, 51200)}, "1200 none = 1200 50000 51200 0, outside none"},
		{"PAY-03/S150 nobody knows, and it is closed", []any{open(1, "null"), forCash(2, 1200), counting, of("close", 5, 51200)}, "1200 none = 1200 50000 51200 0 missing:1, outside none"},
		{"PAY-03/S150 it was closed before anybody knew", []any{open(1, "null"), forCash(2, 1200), counting, of("close", 5, 51200), giving(3, 1)}, "1200 1 cash:1000 = 200 50000 50200 1000, outside none"},
		{"PAY-03/S150 only the clock tells where the return is", []any{open(1, "null"), forCash(2, 1200), counting, in("A2", giving(3, 1))}, "1200 1 cash:1000 = 200 50000 50200 null missing:1 by_time:1, outside none"},
		{"PAY-03/S146 money went out at that number", []any{open(1, "5000"), of("cash_out", 2, 1000), strings.Replace(unused(2), event(2), event(50), 1)}, "0 none = -1000 5000 4000 null unread:1 clash:1, outside none"},
		{"PAY-03/S147", []any{open(1, "5000"), giving(90, 1)}, "0 1 cash:1000 = -1000 5000 4000 null missing:88, outside none"},
		{"PAY-03/S147 it was closed", []any{open(1, "5000"), giving(90, 1), of("close", 2, 5000)}, "0 none = 0 5000 5000 0, outside 1 cash:1000"},
		{"PAY-03/S147 the next one is open", []any{open(1, "5000"), giving(90, 1), of("close", 2, 5000), ofShift(2, 3, "open", `,"amountSatang":0`)}, "0 1 cash:1000 = -1000 0 -1000 null missing:86, 0 none = 0 5000 5000 0, outside none"},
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
		s.beginsAgain(t)
	}
	equal(t, "what the cases leave", s.has(t), first)
}

func TestANumberOfNoReturn(t *testing.T) {
	s := setupReturns(t)
	s.run(t, more+";"+crew)
	alone := strings.Replace(ofShift(1, 1, "unused", ""), `"`+event(901)+`"`, "null", 1)
	none := strings.Replace(ofShift(1, 1, "unused", ""), `"shiftId":"`+event(901)+`",`, "", 1)
	equal(t, "PAY-03/S145 no shift was open", s.takes(t, till, alone, alone, strings.NewReplacer(`"seq":1`, `"seq":2`, event(1), event(2)).Replace(none)), "ok ok ok")
	equal(t, "PAY-03/S145 it makes no shift", s.days(t), "outside none")
	equal(t, "PAY-03/S145 it is kept", s.rows(t, "select concat_ws(' ', device_seq, coalesce(shift_id::text, '-'), staff_id, coalesce(amount::text, '-')) from sale.shift_event where kind = 'unused' order by id"), "1 - 1 -, 2 - 1 -")
	s.goes(t, ofShift(1, 3, "open", `,"amountSatang":5000`), strings.Replace(ofShift(1, 4, "unused", ""), `"staffId":1`, `"staffId":3`, 1), fromSeries("A2", ofShift(1, 5, "unused", "")))
	page := s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(1))}).Shifts
	one, err := s.shift(t.Context(), till, true, page[0].Id)
	if err != nil {
		t.Fatal(err)
	}
	equal(t, "PAY-03/S145 the shift says who", fmt.Sprint(len(page), " ", one.Events[1].Kind, " ", *one.Events[1].StaffId, " ", one.Events[1].Checks), "1 unused 3 ["+StaffNoRight+"]")
	equal(t, "PAY-03/S146 who may give money back", s.rows(t, "select coalesce(array_to_string(checks, '+'), '') from sale.shift_event where kind = 'unused' and device_seq = 5"), "")

	wrong := []string{ofShift(1, 9, "unused", `,"amountSatang":1`), ofShift(1, 9, "unused", `,"reason":"x"`), strings.Replace(ofShift(1, 9, "count", `,"amountSatang":1`), `"`+event(901)+`"`, "null", 1),
		ofShift(1, 9, "count", `,"amountSatang":1,"unknownReturns":["x"]`), ofShift(1, 9, "cash_in", `,"amountSatang":1,"reason":"x","unknownReturns":["`+event(1)+`"]`)}
	equal(t, "PAY-03/S146 PAY-03/S150", s.takes(t, till, wrong...), "kept kept kept kept kept")
	equal(t, "PAY-03/S146 nothing is read out of it", s.rows(t, "select count(*)::text from sale.shift_event where why = 'unreadable' and device_seq is null"), "5")
}

func TestANumberOfNoReturnThatSaysNoShift(t *testing.T) {
	s := setupReturns(t)
	alone := func(seq int) string {
		return strings.NewReplacer(`"`+event(901)+`"`, "null", `"staffId":1`, `"staffId":99`).Replace(ofShift(1, seq, "unused", ""))
	}
	s.goes(t, ofShift(1, 2, "open", `,"amountSatang":5000`), ofShift(1, 4, "close", `,"amountSatang":5000`), alone(1), alone(5))
	equal(t, "PAY-03/S151 before", s.days(t), "0 none = 0 5000 5000 0 missing:1, outside none")
	s.goes(t, alone(3))
	equal(t, "PAY-03/S151", s.days(t), "0 none = 0 5000 5000 0, outside none")
	page := s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(1))}).Shifts
	one, err := s.shift(t.Context(), till, true, page[0].Id)
	if err != nil {
		t.Fatal(err)
	}
	said := fmt.Sprint(len(page), " ", page[0].Checks)
	for _, e := range one.Events {
		said += fmt.Sprint(" ", e.Kind, " ", e.At.UTC().Format("15:04"))
	}
	equal(t, "PAY-03/S151 the shift tells it", said, "1 ["+StaffNotHere+"] open 03:02 unused 03:03 close 03:04")
}

func TestAReturnThatTheDeviceGaveUp(t *testing.T) {
	s := setupReturns(t)
	const key, no = "00000-0000-0000-0000-000000000000", "RF-RX-2569-12-A-000001-1 1000"
	gaveUp := func(seq int) string { // the return giving(seq, 1)
		return strings.Replace(ofShift(1, seq, "unused", ""), event(seq), fmt.Sprintf("%02x0", 100+seq)+key, 1)
	}
	first := giving(5, 1)
	equal(t, "BIL-03/S39 before", s.gives(t, till, 1, first.key, first.asks()), no)
	s.goes(t, gaveUp(2), gaveUp(5))
	for i, one := range []struct{ key, seq byte }{{102, 2}, {102, 7}, {50, 2}} {
		equal(t, fmt.Sprint("BIL-03/S39 ", i), s.gives(t, till, 1, one.key, giving(one.seq, 1).asks()), "asked_before")
	}
	equal(t, "BIL-03/S39 what was recorded before", s.gives(t, till, 1, first.key, first.asks()), no)
	equal(t, "BIL-03/S39 of another device", s.gives(t, second, 1, 102, giving(2, 1).asks()), "RF-RX-2569-12-A-000001-2 1000")
}

func TestAReturnOfASeriesThatTheDeviceNeverGot(t *testing.T) {
	s := setupReturns(t)
	s.goes(t, strings.Replace(ofShift(1, 1, "open", `,"amountSatang":5000`), "2026-08-01", time.Now().AddDate(0, 0, 1).Format(time.DateOnly), 1))
	unsure := func() string {
		at := time.Now()
		page := s.shiftsFor(t, true, saleapi.ListShiftsParams{From: new(at.AddDate(0, 0, -2).Format(time.DateOnly)), To: new(at.AddDate(0, 0, 3).Format(time.DateOnly)), DeviceId: new(int64(1))})
		return fmt.Sprint(len(page.Shifts), " ", wentBack(page.Shifts[0].Cash.Returns), " ", body(page.Shifts[0].Cash.Unsure))
	}
	equal(t, "PAY-03/S149 before", unsure(), "1 none []")
	s.placed(t, "Z", 1)
	equal(t, "PAY-03/S149", unsure(), `1 none [{"count":0,"why":"by_time"}]`)
}

func TestWhoAsksAgain(t *testing.T) {
	s := setupReturns(t)
	s.run(t, more+";"+crew)
	epoch := s.set(t, till).Epoch
	in, other := giving(3, 1).asks(), db.Actor{Shop: 1, Staff: 11, Device: 1}
	in.StaffId, in.Epoch = &till.Staff, &epoch
	const all = "select count(*) || ' ' || coalesce(string_agg(distinct created_by::text, '+'), '-') from sale.sale_return"
	equal(t, "BIL-03/S33 not recorded", s.gives(t, other, 1, 1, in), "asked_before")
	equal(t, "BIL-03/S34 no such bill any more", s.gives(t, other, 99, 1, in), "asked_before")
	equal(t, "BIL-03/S33 nothing is there", s.rows(t, all), "0 -")
	equal(t, "BIL-03/S30", s.gives(t, till, 1, 1, in), "RF-RX-2569-12-A-000001-1 1000")
	equal(t, "BIL-03/S33 recorded", s.gives(t, other, 1, 1, in), "RF-RX-2569-12-A-000001-1 1000")
	in.Epoch = new("the one before")
	equal(t, "BIL-03/S34 not recorded", s.gives(t, till, 1, 2, in), "asked_before")
	equal(t, "BIL-03/S34 no such bill", s.gives(t, till, 99, 2, in), "asked_before")
	equal(t, "BIL-03/S34 it is in the backup", s.gives(t, till, 1, 3, giving(4, 1).asks())+", "+s.gives(t, till, 1, 3, giving(4, 1).asks()), "RF-RX-2569-12-A-000001-2 1000, RF-RX-2569-12-A-000001-2 1000")
	equal(t, "BIL-03/S33 whose they are", s.rows(t, all), "2 1")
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

// One piece of 3.33 baht, for which the customer gets 3.50 in cash.
func TestCashThatWasRaisedIsInTheShift(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 3, nil, nil)
	s.record(t, second, 1, bill(1, soaps(3, 333)))
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":5000`))
	s.comesBack(t, numbered{1, 0, "A", 2, asks(350, back(1, 0, 1, unchecked))})
	s.goes(t, ofShift(1, 3, "close", `,"amountSatang":4650`))
	equal(t, "BIL-03/S63", s.days(t), "0 1 cash:350 = -350 5000 4650 0, outside none")
}
