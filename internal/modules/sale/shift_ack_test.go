package sale

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// colleague also manages the cash of shop 1, and elsewhere that of shop 2.
var colleague, elsewhere = db.Actor{Shop: 1, Staff: 3}, db.Actor{Shop: 2, Staff: 2}

// acks gives the code of the refusal, or ok.
func (s shop) acks(t *testing.T, who db.Actor, id int64, reason string) string {
	t.Helper()
	err := dbtest.Within(t, "the answer for somebody who looked", func(ctx context.Context) error { return s.acknowledge(ctx, who, id, reason) })
	if p, is := errors.AsType[*problem.Problem](err); is {
		return p.Code
	} else if err != nil {
		t.Fatal(err)
	}
	return "ok"
}

func (s shop) keptNow(t *testing.T) (told string, last []int64) {
	t.Helper()
	for _, one := range s.shiftPage(t, saleapi.ListShiftsParams{}).Kept {
		told, last = fmt.Sprintf("%s %s:%s:%d", told, one.DeviceCode, one.Why, one.Count), append(last, one.LastId)
	}
	if err := dbtest.Read(t, s.db, till, func(ctx context.Context, r db.Reader) error {
		n, err := CountShiftsKept(ctx, r)
		told = fmt.Sprint(n, told)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return told, last
}

func TestAcknowledgeAShift(t *testing.T) {
	s := setup(t)
	s.run(t, "insert into org.staff (organization_id, name) values (1, 'สมมติ สาม'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'owner')")
	const rows, why = "select concat_ws(' ', shop_id, event_id, created_by, reason) from sale.shift_ack order by id", "ถามคนที่ใช้เครื่องแล้ว"
	open := func(n, seq int) string { return ofShift(n, seq, "open", `,"amountSatang":98765`) }
	s.takes(t, till, open(1, 1), ofShift(1, 2, "cash_in", `,"amountSatang":5,"reason":"x"`), open(2, 3))
	days := saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01")}
	page := func() string { return body(s.shiftsFor(t, true, days).Shifts) }
	before := page()

	for what, reason := range map[string]string{"none": "", "a dash": " - ", "nothing to read": "\u200b", "too long": strings.Repeat("ก", 201)} {
		equal(t, "PAY-03/S123 the reason: "+what, s.acks(t, till, 1, reason), "invalid")
	}
	equal(t, "PAY-03/S126 one that can be closed", s.acks(t, till, 3, why), "shift_not_passed")
	equal(t, "PAY-03/S128 an event that is not the number of a shift", s.acks(t, till, 2, why), "not_found")
	equal(t, "PAY-03/S128 nothing at all", s.acks(t, till, 99, why), "not_found")
	equal(t, "PAY-03/S128 another shop", s.acks(t, elsewhere, 1, why), "not_found")
	equal(t, "PAY-03/S122 nothing is kept of these", s.rows(t, rows), "")

	answers := make(chan string, 2)
	for _, who := range []db.Actor{till, colleague} {
		go func() {
			err := s.acknowledge(t.Context(), who, 1, why)
			p, _ := errors.AsType[*problem.Problem](err)
			answers <- fmt.Sprint(err == nil, p != nil && p.Code == "shift_acknowledged")
		}()
	}
	both := []string{<-answers, <-answers}
	slices.Sort(both)
	equal(t, "PAY-03/S127 two at once", strings.Join(both, ", "), "false true, true false")
	one := s.shiftPage(t, days).Shifts[1].Acknowledged
	if one == nil || one.ByName == nil || one.Reason != nil {
		t.Fatalf("PAY-03/S122 who may not see the cash gets %s", body(one))
	}
	first, other := till, colleague
	if one.ById == colleague.Staff {
		first, other = colleague, till
	}
	equal(t, "PAY-03/S127 again", s.acks(t, first, 1, " "+why), "ok")
	equal(t, "PAY-03/S127 again with another reason", s.acks(t, first, 1, "อื่น"), "shift_acknowledged")
	equal(t, "PAY-03/S127 somebody else", s.acks(t, other, 1, why), "shift_acknowledged")
	equal(t, "PAY-03/S127 once", s.rows(t, rows), fmt.Sprintf("1 1 %d %s", first.Staff, why))
	equal(t, "PAY-03/S122 it is no pending work", s.openShifts(t, till), "1, หน้าร้าน (A) 2026-08-01 10:03 คนเปิด: สมมติ เจ้าของ | 0")
	shifts := s.shiftsFor(t, true, days).Shifts
	if its := shifts[1].Acknowledged; its == nil || its.Reason == nil || *its.Reason != why {
		t.Errorf("PAY-03/S122 who may see the cash gets %s", body(its))
	}
	shifts[1].Acknowledged = nil
	equal(t, "PAY-03/S122 all else is as before", body(shifts), before)

	for _, change := range []string{"update sale.shift_ack set reason = 'x'", "delete from sale.shift_ack"} {
		if err := dbtest.Exec(t, s.pool, change); err == nil {
			t.Errorf("PAY-03/S123 the owner of the database can do this: %s", change)
		}
	}
	s.takes(t, till, ofShift(1, 9, "close", `,"amountSatang":5`))
	if late := s.shiftPage(t, days).Shifts[1]; !late.IsClosed || late.IsPassed || late.Acknowledged == nil {
		t.Errorf("PAY-03/S126 a closing that came later: %s", body(late))
	}
	equal(t, "PAY-03/S126 the same again after it", s.acks(t, first, 1, why), "ok")
	s.run(t, "truncate sale.shift_event cascade")
	s.takes(t, till, open(1, 1), ofShift(1, 2, "close", `,"amountSatang":5`), open(2, 3))
	id := s.shiftPage(t, days).Shifts[1].Id
	equal(t, "PAY-03/S126 one that is closed", s.acks(t, till, id, why), "shift_not_passed")
}

func TestAcknowledgeWhatIsKept(t *testing.T) {
	s := setup(t)
	s.run(t, fmt.Sprintf("insert into sale.shift_event (shop_id, device_id, content, why) select 1, 1, convert_to('x' || n, 'UTF8'), 'unreadable' from generate_series(1, %d) n", mostKept-1))
	first := inShift(1, "cash_out", `,"amountSatang":7,"reason":"x"`)
	equal(t, "PAY-03/S124", s.takes(t, till, first, strings.Replace(first, ":7,", ":8,", 1), "more")+" "+s.takes(t, second, "y"), "ok kept not_kept kept")
	told, last := s.keptNow(t)
	equal(t, "PAY-03/S124 all of it", told, "101 A:other_content:1 A:unreadable:99 B:unreadable:1")

	equal(t, "PAY-03/S128 another shop", s.acks(t, elsewhere, last[1], "x"), "not_found")
	equal(t, "PAY-03/S124 one reason of one device", s.acks(t, till, last[0], "ดูแล้ว"), "ok")
	equal(t, "PAY-03/S125 there is room for one", s.takes(t, till, "more", "even more"), "kept not_kept")
	equal(t, "PAY-03/S124 what was seen", s.acks(t, till, last[1], "ดูแล้ว"), "ok")
	told, _ = s.keptNow(t)
	equal(t, "PAY-03/S124 what came after it waits", told, "2 A:unreadable:1 B:unreadable:1")
	equal(t, "PAY-03/S127 again", s.acks(t, till, last[1], "ดูแล้ว"), "ok")
	equal(t, "PAY-03/S125 there is room, and what was acknowledged comes again", s.takes(t, till, "x1", "even more"), "kept kept")
	told, _ = s.keptNow(t)
	equal(t, "PAY-03/S125 it does not wait again", told, "3 A:unreadable:2 B:unreadable:1")
	equal(t, "PAY-03/S124 a row for each", s.rows(t, "select count(*)::text from sale.shift_ack"), "100")
}

func TestOpenedTwice(t *testing.T) {
	s := setup(t)
	open := func(seq, staff int, when string) string {
		return strings.Replace(at(when, ofShift(1, seq, "open", "")), `"staffId":1`, fmt.Sprintf(`"staffId":%d`, staff), 1)
	}
	s.takes(t, till, open(1, 1, "2026-01-02T09:00:00+07:00"), open(2, 99, "2026-01-03T09:00:00+07:00"))
	equal(t, "PAY-03/S131 who and when are of one opening", s.openShifts(t, till), "1, หน้าร้าน (A) 2026-01-02 09:00 คนเปิด: สมมติ เจ้าของ | 0")
	day := october.AddDate(0, 0, -mostDays)
	equal(t, "PAY-03/S131 more than a year ago", DaysFrom(day, october), "&from=2025-09-30&to=2026-09-30")
	equal(t, "PAY-03/S131 a year ago", DaysFrom(day.AddDate(0, 0, 1), october), "&from=2025-10-01")
}

func TestOverlapByTheSeries(t *testing.T) {
	s := setup(t)
	s.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store, epoch) values (1, 1, 2, 'A2', gen_random_uuid(), 'made up')")
	in := func(series, when string, n, seq int, kind, more string) string {
		return at(when, fromSeries(series, ofShift(n, seq, kind, more)))
	}
	const end = `,"amountSatang":1`
	overlaps := func(what, want string, first, next []string) {
		t.Helper()
		s.run(t, "truncate sale.shift_event restart identity cascade")
		s.takes(t, till, slices.Concat(first, next)...)
		got := []string{}
		for _, id := range []int{1, len(first) + 1} {
			its, err := s.shift(t.Context(), till, false, int64(id))
			if err != nil {
				t.Fatal(err)
			}
			got = append(got, strings.Join(slices.DeleteFunc(its.Shift.Checks, func(why string) bool { return why != Overlap }), "+"))
		}
		equal(t, "PAY-03/S132 "+what, strings.Join(got, " "), want)
	}
	const right, back, ahead = "2026-08-01T10:00:00+07:00", "2020-01-01T10:00:00+07:00", "2026-08-01T23:00:00+07:00"
	for _, when := range [][2]string{{right, right}, {ahead, right}, {right, back}, {right, ahead}} {
		first := in("A", when[0], 1, 8, "open", "")
		next := []string{in("A2", when[1], 2, 1, "open", ""), in("A2", when[1], 2, 2, "close", end)}
		for _, one := range []struct {
			what, want string
			first      []string // of shift 1
		}{
			{"closed in the later series, after the next one", "overlap overlap", []string{first, in("A2", when[0], 1, 3, "close", end)}},
			{"never closed", "overlap overlap", []string{first}},
			{"closed before", " ", []string{first, in("A", when[0], 1, 9, "close", end)}},
		} {
			overlaps(fmt.Sprintf("%s, the clock %v", one.what, when), one.want, one.first, next)
		}
	}
	next := []string{in("A2", "2026-08-01T12:00:00+07:00", 2, 1, "open", "")}
	for when, want := range map[string]string{"2026-08-01T13:00:00+07:00": "overlap overlap", "2026-08-01T11:00:00+07:00": " "} {
		overlaps("closed in a series that the device never got, at "+when, want, []string{in("A", right, 1, 8, "open", ""), in("Z", when, 1, 3, "close", end)}, next)
	}
}
