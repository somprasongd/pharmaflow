package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// heardAt makes the server have heard of these devices last at that time of the first of August, all that is there now.
func (s shop) heardAt(t *testing.T, clock string, devices ...int) {
	t.Helper()
	for _, device := range devices {
		s.run(t, fmt.Sprintf(`alter table sale.shift_event disable trigger user; alter table org.staff_unlock disable trigger user; alter table org.device_session disable trigger user;
			update sale.shift_event set created_at = '2026-08-01 %[1]s+07' where device_id = %[2]d; update org.device_session set created_at = '2026-01-01Z' where device_id = %[2]d; update org.staff_unlock set active_at = '2026-08-01 07:00+07' where device_id = %[2]d;
			alter table sale.shift_event enable trigger user; alter table org.staff_unlock enable trigger user; alter table org.device_session enable trigger user`, clock, device))
	}
}

// toCount is all that the pending work tells who of shifts, at a time of the first of August: each kind that has something.
func (s shop) toCount(t *testing.T, who db.Actor, clock string) string {
	t.Helper()
	now, err := time.ParseInLocation("2006-01-02 15:04:05", "2026-08-01 "+clock, thai)
	if err != nil {
		t.Fatal(err)
	}
	find := map[string]func(context.Context, db.Reader) ([]OpenShift, int64, error){}
	for i, name := range []string{"waits", "late", "unknown", "unknown late"} {
		find[name] = func(ctx context.Context, r db.Reader) ([]OpenShift, int64, error) {
			return ShiftsToCount(ctx, r, i%2 == 1, i > 1, now)
		}
	}
	find["left open"] = func(ctx context.Context, r db.Reader) ([]OpenShift, int64, error) {
		return OpenShifts(ctx, r, false, now)
	}
	find["passed"] = func(ctx context.Context, r db.Reader) ([]OpenShift, int64, error) {
		return OpenShifts(ctx, r, true, now)
	}
	told := []string{}
	for _, name := range []string{"waits", "late", "unknown", "unknown late", "left open", "passed"} {
		if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
			all, n, err := find[name](ctx, r)
			if n != int64(len(all)) {
				t.Errorf("%s: %d of %d", name, len(all), n)
			}
			for _, one := range all {
				told = append(told, fmt.Sprintf("%s: %d %s %s %s", name, one.ID, one.Device, one.Since.In(thai).Format("02 15:04"), one.Detail))
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	return strings.Join(told, ", ")
}

const opens = `,"amountSatang":98765`

func TestShiftsToCount(t *testing.T) {
	s := setupCuts(t, setup(t))
	s.goes(t, ofShift(1, 1, "open", opens), cut(1, 2, 2), forCash(3, 98765), cut(2, 3, 4))
	s.takes(t, second, ofShift(1, 5, "open", opens), cut(1, 2, 6))
	s.heardAt(t, "10:31", 1, 2)
	const both = "1 หน้าร้าน (A) 01 10:00 รอนับเงินหลังตัดยอด 2 รอบ, %s: 6 หลังร้าน (B) 01 10:00 รอนับเงินหลังตัดยอด 1 รอบ"
	equal(t, "PAY-08/S106 PAY-08/S108 PAY-08/S109 a line for each device, and not late when the time is just over", s.toCount(t, till, "10:30:00"), "waits: "+fmt.Sprintf(both, "waits"))
	equal(t, "PAY-08/S109 a second later", s.toCount(t, till, "10:30:01"), "late: "+fmt.Sprintf(both, "late"))
	s.run(t, "update cash.cutoff_plan set count_minutes = 45")
	equal(t, "PAY-08/S109 the shop gives more time", s.toCount(t, till, "10:30:01"), "waits: "+fmt.Sprintf(both, "waits"))
	equal(t, "PAY-08/S110 another shop", s.toCount(t, branch, "10:50:00"), "")
	s.run(t, "update cash.cutoff_plan set count_minutes = 30, mode = 'remind'")
	equal(t, "PAY-08/S111 the shop only reminds since", s.toCount(t, till, "10:30:01"), "late: "+fmt.Sprintf(both, "late"))

	s.run(t, "update cash.cutoff_plan set mode = 'cut'")
	equal(t, "PAY-08/S107 one of two", s.takes(t, till, settles(3, 5, 100, "", 1)), "ok")
	s.heardAt(t, "10:31", 1)
	const other = "late: 6 หลังร้าน (B) 01 10:00 รอนับเงินหลังตัดยอด 1 รอบ"
	equal(t, "PAY-08/S107 the other one is left", s.toCount(t, till, "10:32:00"), "late: 3 หน้าร้าน (A) 01 10:00 รอนับเงินหลังตัดยอด 1 รอบ, "+other)
	equal(t, "PAY-08/S107 all", s.takes(t, till, settles(3, 6, 100, "", 2)), "ok")
	s.heardAt(t, "10:31", 1)
	equal(t, "PAY-08/S107 it is gone", s.toCount(t, till, "10:32:00"), other)
}

// unheard is how many the list of shifts tells at that time as those of which the server heard nothing.
func (s shop) unheard(t *testing.T, clock string) int {
	now, _ := time.ParseInLocation(time.DateTime, "2026-08-01 "+clock, thai)
	page, _ := s.shifts(t.Context(), till, false, now, saleapi.ListShiftsParams{})
	return strings.Count(body(page), "unheardSince")
}

func TestShiftsThatNobodyKnowsOf(t *testing.T) {
	s := setupCuts(t, setup(t))
	const waits, unknown = "1 หน้าร้าน (A) 01 10:00 รอนับเงินหลังตัดยอด 1 รอบ", "unknown late: 1 หน้าร้าน (A) 01 10:00 ยังไม่ทราบว่านับแล้วหรือยัง เซิร์ฟเวอร์ไม่ได้ข่าวจากเครื่องตั้งแต่ 1 ส.ค. 2569 "
	s.goes(t, ofShift(1, 1, "open", opens), cut(1, 2, 2))
	s.heardAt(t, "10:02", 1)
	equal(t, "PAY-08/S112 there is time still", s.toCount(t, till, "10:30:00"), "waits: "+waits+" ตามข่าวล่าสุดจากเครื่องเมื่อ 1 ส.ค. 2569 10:02")
	equal(t, "PAY-08/S112 silent since before that was over", s.toCount(t, till, "10:31:00"), unknown+"10:02 · ตัดยอดแล้ว 1 รอบ")
	whole, err := s.shift(t.Context(), till, false, 1)
	equal(t, "PAY-08/S119 the list, in time and after it, and the shift", fmt.Sprint(s.unheard(t, "10:30:00"), s.unheard(t, "10:31:00"), whole.Shift.UnheardSince.In(thai).Format(" 15:04 "), err), "0 1 10:02 <nil>")
	s.run(t, "update org.staff_unlock set active_at = '2026-08-01 10:30+07' where device_id = 1")
	equal(t, "PAY-08/S112 somebody worked there after it", s.toCount(t, till, "10:31:00"), "late: "+waits)
	page, err := s.shifts(t.Context(), till, false, time.Date(2026, 8, 1, 22, 0, 0, 0, thai), saleapi.ListShiftsParams{})
	equal(t, "PAY-08/S112 PAY-08/S119 and it is silent since, so both say when that was", fmt.Sprint(s.toCount(t, till, "22:00:00"), page.Shifts[1].HeardAt.In(thai).Format(" 15:04 "), page.Shifts[1].UnheardSince, err), "late: "+waits+" ตามข่าวล่าสุดจากเครื่องเมื่อ 1 ส.ค. 2569 10:30 10:30 <nil> <nil>")
	s.run(t, "update cash.shift_cutoff set minute = 635")
	equal(t, "PAY-08/S112 PAY-08/S113 silent when the next cut was to come", s.toCount(t, till, "10:36:00"), unknown+"10:30 · ตัดยอดแล้ว 1 รอบ")

	s.forgets(t)
	s.run(t, "update cash.shift_cutoff set minute = 600")
	s.goes(t, strings.Replace(ofShift(1, 1, "open", opens), "2026-08-01", "2026-07-30", 1))
	s.heardAt(t, "09:59", 1)
	id := s.rows(t, "select min(id)::text from sale.shift_event")
	due := strings.Replace(unknown, ": 1 ", ": "+id+" ", 1) + "09:59 · ถึงเวลาปิดยอด"
	const left = "left open: %s หน้าร้าน (A) 30 10:01 คนเปิด: สมมติ เจ้าของ"
	equal(t, "PAY-08/S113 before the time", s.toCount(t, till, "09:59:59"), fmt.Sprintf(left, id))
	equal(t, "PAY-08/S108 PAY-08/S113 at the time, and in one kind only", s.toCount(t, till, "10:00:00"), strings.Replace(due, " late", "", 1))
	equal(t, "PAY-08/S119 one that is open", fmt.Sprint(s.unheard(t, "09:59:59"), s.unheard(t, "10:00:00")), "0 1")
	equal(t, "PAY-08/S109 PAY-08/S113 half an hour after it", s.toCount(t, till, "10:30:01"), due)
	equal(t, "PAY-08/S110 PAY-08/S113 another shop", s.toCount(t, branch, "10:30:01"), "")
	for what, change := range map[string]string{"PAY-08/S111 it only reminds": "update cash.cutoff_plan set mode = 'remind'", "PAY-08/S113 a time that was set after it": "update cash.cutoff_plan set mode_changed_at = '2026-08-01 10:01+07'", "PAY-08/S113 one that is off": "update cash.cutoff_plan set mode_changed_at = '2026-01-01Z'; update cash.shift_cutoff set is_on = false"} {
		s.run(t, "update cash.cutoff_plan set mode = 'cut'; "+change)
		equal(t, what, s.toCount(t, till, "10:30:01"), fmt.Sprintf(left, id))
		s.run(t, "update cash.cutoff_plan set mode = 'cut', mode_changed_at = '2026-01-01Z'; update cash.shift_cutoff set is_on = true")
	}
	s.heardAt(t, "10:00", 1)
	equal(t, "PAY-08/S113 the device was heard of since", s.toCount(t, till, "10:30:01"), fmt.Sprintf(left, id))

	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", opens), cut(1, 2, 2), settles(2, 3, 5, "", 1))
	s.run(t, "update cash.shift_cutoff set minute = 660")
	s.heardAt(t, "10:03", 1)
	if got := s.toCount(t, till, "11:00:00"); !strings.HasPrefix(got, "unknown: ") {
		t.Errorf("PAY-08/S113 one with a count in it: %s", got)
	}
	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", opens), cut(1, 2, 2), ofShift(1, 3, "close", opens), ofShift(2, 4, "unused", ""))
	s.heardAt(t, "10:03", 1)
	equal(t, "PAY-08/S113 one with nothing in it but a return that was refused", s.toCount(t, till, "11:00:00"), "")

	s.run(t, "truncate cash.cutoff_plan cascade")
	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", opens))
	s.heardAt(t, "09:00", 1)
	equal(t, "PAY-08/S111 a shop without times", s.toCount(t, till, "12:00:00"), "")
	s.goes(t, cut(1, 2, 2))
	s.heardAt(t, "10:32", 1)
	id = s.rows(t, "select min(id)::text from sale.shift_event")
	equal(t, "PAY-08/S111 one that was cut before the times were gone", s.toCount(t, till, "10:30:00")+", "+s.toCount(t, till, "10:30:01"), strings.ReplaceAll("waits: "+waits+", late: "+waits, ": 1 ", ": "+id+" "))
	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", opens), strings.Replace(cut(1, 2, 2), tenOClock, "2099-01-01T10:00:00+07:00", 1))
	s.heardAt(t, "10:02", 1)
	if got := s.toCount(t, till, "10:06:00"); !strings.Contains(got, "01 10:02 รอนับเงิน") {
		t.Errorf("PAY-08/S109 a clock that is years ahead counts from when it came: %s", got)
	}
}

func TestACutShiftThatNobodyCanCount(t *testing.T) {
	const why = "ข้อมูลในเครื่องหาย"
	const cannot = "passed: 1 หน้าร้าน (A) 01 10:01 คนเปิด: สมมติ เจ้าของ"
	const again = "insert into sale.bill_series (shop_id, device_id, n, name, store) values (1, 1, 2, 'A2', gen_random_uuid()), (1, 1, 3, 'A3', gen_random_uuid())"
	anew := func(series string) []any { return []any{fromSeries(series, ofShift(9, 8, "open", opens))} }
	for _, one := range []struct {
		scenario, sql string
		then          []any
		want          string
	}{
		{"PAY-08/S114 another store opened one", again, anew("A3"), cannot},
		{"PAY-08/S114 the browser has another store, twice, and keeps its shifts", again, nil, ""},
		{"PAY-08/S114 the same store opened one, as nobody could read the last", again, anew("A"), ""},
		{"PAY-08/S114 the same store opened one after a count that was for later ones", again, append([]any{cut(2, 3, 3), settles(3, 4, 5, `,"isClosing":true`, 2)}, anew("A")...), ""},
		{"PAY-08/S115 it was revoked", "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'สมมติ' where id = 1", nil, cannot},
	} {
		s := setupCuts(t, setup(t))
		s.goes(t, ofShift(1, 1, "open", opens), cut(1, 2, 2))
		s.heardAt(t, "10:31", 1)
		const waits = "late: 1 หน้าร้าน (A) 01 10:00 รอนับเงินหลังตัดยอด 1 รอบ"
		equal(t, one.scenario+", before", s.toCount(t, till, "10:32:00"), waits)
		equal(t, "PAY-08/S116 it can be counted", s.acks(t, till, 1, why), "shift_not_passed")
		s.run(t, one.sql)
		s.goes(t, one.then...)
		s.heardAt(t, "10:31", 1)
		if one.want == "" {
			equal(t, one.scenario, s.toCount(t, till, "10:32:00")+" "+s.acks(t, till, 1, why), waits+" shift_not_passed")
			continue
		}
		equal(t, one.scenario, s.toCount(t, till, "10:32:00"), one.want)
		waiting := ofAugust
		waiting.Waiting = new(true)
		equal(t, one.scenario+" PAY-08/S35 PAY-08/S119 it waits no more", s.states(t, waiting), "")
		equal(t, one.scenario+": with no reason, and with one", s.acks(t, till, 1, " ")+" "+s.acks(t, till, 1, why), "invalid ok")
		equal(t, one.scenario+": it is gone", s.toCount(t, till, "10:32:00"), "")
		last := s.shiftPage(t, ofAugust).Shifts
		if first := last[len(last)-1]; !first.IsPassed || first.CutAt == nil || last[0].IsPassed != (one.then == nil) {
			t.Errorf("%s: %s", one.scenario, body(last))
		}
		if one.then != nil {
			equal(t, one.scenario+": the browser from before comes back, and somebody counts there", s.takes(t, till, settles(2, 3, 5, "", 1))+" "+s.states(t, waiting), "ok ")
			last = s.shiftPage(t, ofAugust).Shifts
			equal(t, one.scenario+": it is counted", fmt.Sprint(last[len(last)-1].IsClosed, last[len(last)-1].IsPassed), "true false")
		}
	}
}
