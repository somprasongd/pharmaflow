package sale

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const tenOClock = "2026-08-01T10:00:00+07:00" // a Saturday

// cut is that device 1 cut shift n for ten o'clock, so many minutes later as its seq, and went on with shift next.
func cut(n, next, seq int) string {
	return strings.Replace(ofShift(n, seq, "cut", fmt.Sprintf(`,"isByProgram":true,"nextShiftId":"%s","cutAt":"%s"`, event(900+next), tenOClock)), `,"staffId":1`, "", 1)
}

// setupCuts has a shop that cuts its shifts at ten o'clock on every day.
func setupCuts(t *testing.T, s shop) shop {
	t.Helper()
	s.run(t, `insert into cash.cutoff_plan (shop_id, mode, count_minutes, mode_changed_at, updated_by) values (1, 'cut', 30, '2026-01-01Z', 1);
		insert into cash.shift_cutoff (shop_id, minute, weekdays, is_on, created_at, created_by) values (1, 600, 127, true, '2026-01-01Z', 1)`)
	return s
}

func (s shop) forgets(t *testing.T) {
	t.Helper()
	s.run(t, "truncate sale.shift_event, sale.sale, sale.sale_sent cascade")
}

var ofAugust = saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01"), DeviceId: new(int64(1))}

// states gives for each shift of device 1, the last one first: when it began, what became of it and the time of the cut, the cut that it goes on after, what was in the drawer, and what is odd.
func (s shop) states(t *testing.T, p saleapi.ListShiftsParams) string {
	t.Helper()
	all := []string{}
	for _, one := range s.shiftPage(t, p).Shifts {
		text := one.BeganAt.In(thai).Format("15:04")
		switch {
		case one.IsClosed:
			text += " closed"
		case one.CutAt != nil:
			text += " waits " + one.CutAt.In(thai).Format("15:04")
		default:
			text += " open"
		}
		if one.OpenedAtCut != nil {
			text += " after " + one.OpenedAtCut.In(thai).Format("15:04")
		}
		all = append(all, strings.TrimSpace(text+" "+body(one.FloatSatang)+" "+strings.Join(one.Checks, "+")))
	}
	return strings.Join(all, ", ")
}

func TestACutShift(t *testing.T) {
	s := setupCuts(t, setup(t))
	open := ofShift(1, 1, "open", `,"amountSatang":500`)
	moves := func(n, seq int, kind string, satang int) string {
		return ofShift(n, seq, kind, fmt.Sprintf(`,"amountSatang":%d,"reason":"x"`, satang))
	}
	in := func(series string, b ofBill) ofBill { b.series = series; return b }
	for _, one := range []struct {
		scenario     string
		all          []any
		states, cash string
	}{
		{"PAY-08/S21", []any{open, cut(1, 2, 2)}, "10:02 open after 10:00 null, 10:01 waits 10:00 500", "0 0 null null null, 0 0 500 500 null"},
		{"PAY-08/S23 PAY-08/S24 PAY-08/S25", []any{open, forCash(2, 1000), cut(1, 2, 3), forCash(4, 70), moves(2, 5, "cash_out", 20)},
			"10:03 open after 10:00 null, 10:01 waits 10:00 500", "1 50 null null null, 1 1000 500 1500 null"},
		{"PAY-08/S24 money before and after", []any{open, moves(1, 2, "cash_in", 7), cut(1, 2, 3), moves(2, 4, "cash_in", 9)}, "10:03 open after 10:00 null, 10:01 waits 10:00 500", "0 9 null null null, 0 7 500 507 null"},
		{"PAY-08/S25 somebody counted since", []any{open, cut(1, 2, 2), forCash(3, 70), ofShift(2, 4, "count", `,"amountSatang":600`)}, "10:02 open after 10:00 null, 10:01 waits 10:00 500", "1 70 530* 600 null, 0 0 500 500 null"},
		{"PAY-08/S25 the next one is closed", []any{open, cut(1, 2, 2), ofShift(2, 3, "close", `,"amountSatang":600`)}, "10:02 closed after 10:00 null, 10:01 waits 10:00 500", "0 0 null null null, 0 0 500 500 null"},
		{"PAY-08/S26 a bill of a new series", []any{open, cut(1, 2, 2), in("A2", forCash(3, 70))}, "10:02 open after 10:00 null, 10:01 waits 10:00 500", "1 70 null null null by_time:1, 0 0 500 500 null"},
		{"PAY-08/S26 cut in a new series", []any{open, forCash(2, 1000), fromSeries("A2", cut(1, 2, 3))}, "10:03 open after 10:00 null, 10:01 waits 10:00 500", "0 0 null null null, 1 1000 500 1500 null by_time:0"},
		{"PAY-08/S29", []any{cut(1, 2, 2), forCash(3, 70)}, "10:02 open after 10:00 null, 10:02 waits 10:00 null not_opened", "1 70 null null null, null null null null null not_opened:0"},
		{"PAY-08/S30 it was closed", []any{open, ofShift(1, 2, "close", `,"amountSatang":400`), cut(1, 2, 3)}, "10:03 open after 10:00 null, 10:01 closed 500 closed_again+after_close", "0 0 null null null, 0 0 500 500 -100 closed_again:0 after_close:0"},
		{"PAY-08/S30 it was cut", []any{open, cut(1, 2, 2), cut(1, 3, 3)}, "10:03 open after 10:00 null overlap, 10:02 open after 10:00 null overlap, 10:01 waits 10:00 500 closed_again+after_close",
			"0 0 null null null overlap:0, 0 0 null null null overlap:0, 0 0 500 500 null closed_again:0 after_close:0"},
	} {
		places := []string{}
		for i := range one.all {
			places = append(places, strconv.Itoa(i))
		}
		for i, order := range orders(places) {
			if len(places) > 3 && i%11 > 0 { // some of so many
				continue
			}
			s.forgets(t)
			s.run(t, fmt.Sprintf(`truncate sale.bill_series cascade; insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_at)
				select 1, 1, n, (array['A', 'A2'])[n], gen_random_uuid(), 'made up', '2026-01-02Z' from generate_series(1, case when %t then 2 else 1 end) n`, strings.Contains(fmt.Sprint(one.all...), "A2")))
			for _, at := range order {
				i, _ := strconv.Atoi(at)
				s.goes(t, one.all[i])
			}
			equal(t, one.scenario+" "+strings.Join(order, ""), s.states(t, ofAugust)+" | "+s.cash(t), one.states+" | "+one.cash)
		}
	}
}

func TestReturnsAroundACut(t *testing.T) {
	s := setupCuts(t, setupReturns(t))
	alone := func(seq int, at string) string { return took(seq, 2, fields{"at": at}) }
	s.record(t, till, 2, bill(2, soaps(5, 1000))) // of another day, and without a number
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":5000`), cut(1, 2, 4), forCash(6, 70))
	s.comesBack(t, giving(5, 2))
	equal(t, "PAY-08/S24 before", s.days(t), "70 1 cash:2000 = -1930 null null null, 0 none = 0 5000 5000 null missing:2, outside none")
	s.comesBack(t, giving(2, 1))
	equal(t, "PAY-08/S24", s.brings(t, 1, "", alone(3, "2026-08-01T10:03:00+07:00"), alone(7, "2026-08-01T10:07:00+07:00")), "ok ok")
	equal(t, "PAY-08/S24 they came late", s.days(t), "70 2 cash:3000 = -2930 null null null, 0 2 cash:2000 = -2000 5000 3000 null, outside none")
}

func TestACutComesOnce(t *testing.T) {
	s := setupCuts(t, setup(t))
	s.takes(t, till, ofShift(1, 1, "open", `,"amountSatang":500`))
	answers := make(chan string, 2)
	for range 2 {
		go func() {
			all, err := s.takeShiftEvents(context.WithoutCancel(t.Context()), till, "", []string{cut(1, 2, 2), cut(1, 2, 2)})
			answers <- fmt.Sprint(all, err)
		}()
	}
	for range 2 {
		equal(t, "PAY-08/S22", <-answers, "[ok ok] <nil>")
	}
	const rows = "select concat_ws(' ', kind, right(shift_id::text, 3), device_seq, is_by_program, why) from sale.shift_event order by id"
	const once = "open 901 1, cut 901 2 t, open 902 2 t"
	equal(t, "PAY-08/S22 once", s.rows(t, rows), once)

	// The keys and the numbers of each other.
	other := strings.Replace(cut(1, 3, 2), "10:02", "10:03", 1)
	equal(t, "PAY-08/S28 a cut again as something else", s.takes(t, till, other, strings.Replace(cut(1, 3, 1), event(1), event(9), 1), ofShift(2, 2, "open", ``), ofShift(2, 3, "cash_in", `,"amountSatang":5,"reason":"x"`)), "kept kept kept ok")
	equal(t, "PAY-08/S28 the first one stays", s.rows(t, strings.Replace(rows, "order by", "where why is null order by", 1)), once+", cash_in 902 3")
	equal(t, "PAY-08/S28 no other shift", s.states(t, ofAugust), "10:02 open after 10:00 null, 10:01 waits 10:00 500")

	seen := -1
	if err := dbtest.Within(t, "the shifts of another shop", func(ctx context.Context) error {
		page, err := s.shifts(ctx, branch, true, october, saleapi.ListShiftsParams{From: ofAugust.From, To: ofAugust.To})
		seen = len(page.Shifts) + len(page.Kept)
		return err
	}); err != nil || seen != 0 {
		t.Errorf("PAY-08/S33 another shop sees %d: %v", seen, err)
	}
	for what, columns := range map[string]string{
		"a cut without its time": "'cut', null, null, null", "a cut of somebody": "'cut', now(), null, 1", "a next shift with a sum": "'open', now(), 0, null", "a next shift of somebody": "'open', now(), null, 1", "money with the time of a cut": "'cash_in', now(), 5, null",
	} {
		if err := dbtest.Exec(t, s.pool, `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, is_by_program, kind, cut_at, amount, staff_id) select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), 99, true, `+columns); err == nil {
			t.Errorf("PAY-08/S34 the database takes %s", what)
		}
	}
}

// The texts are what a device makes of one, and of a count for it: web/src/local/shift-cut.test.ts says so.
func TestACutOfADevice(t *testing.T) {
	s := setupCuts(t, setup(t))
	s.run(t, "update cash.shift_cutoff set minute = 1080")
	textIn := func(file []byte, err error) string {
		var its struct{ Text string }
		if err != nil || json.Unmarshal(file, &its) != nil {
			t.Fatal(err)
		}
		return its.Text
	}
	equal(t, "PAY-08/S60", s.takes(t, till, textIn(os.ReadFile("../../../test/cases/shift-cut.json"))), "ok")
	equal(t, "PAY-08/S60 nothing is odd", s.rows(t, "select concat_ws(' ', kind, right(shift_id::text, 3), device_seq, to_char(cut_at at time zone 'Asia/Bangkok', 'MM-DD HH24:MI'), why, nullif(array_to_string(checks, '+'), '')) from sale.shift_event order by id"),
		"cut 901 3 12-01 18:00, open 902 3 12-01 18:00")
	equal(t, "PAY-08/S102", s.takes(t, till, textIn(os.ReadFile("../../../test/cases/shift-settle.json"))), "ok")
	equal(t, "PAY-08/S102 all of it is read", s.rows(t, "select concat_ws(' ', kind, right(shift_id::text, 3), device_seq, amount, removed, right(settled[1]::text, 3), right(unanswered[1]::text, 3), why, nullif(array_to_string(checks, '+'), '')) from sale.shift_event where settled is not null"),
		"count 902 6 52300 2000 901 701")
}

func TestWhatIsNoCut(t *testing.T) {
	s := setupCuts(t, setup(t))
	whole := cut(1, 2, 2)
	without := func(part, by string) string {
		if !strings.Contains(whole, part) {
			t.Fatalf("no %s in %s", part, whole)
		}
		return strings.Replace(whole, part, by, 1)
	}
	next, at := `,"nextShiftId":"`+event(902)+`"`, `,"cutAt":"`+tenOClock+`"`
	wrong := []string{without(next, ""), without(event(902), event(901)), without(event(902), "x"), without(at, ""), without(tenOClock, "10:00"), without(`,"isByProgram":true`, ""), without(`"isByProgram":true`, `"isByProgram":false`),
		without(at, at+`,"amountSatang":0`), without(at, at+`,"staffId":1`), without(at, at+`,"reason":"x"`), ofShift(1, 2, "open", next), ofShift(1, 2, "close", `,"amountSatang":5`+at)}
	equal(t, "PAY-08/S27", s.takes(t, till, append(wrong, ofShift(1, 1, "open", ``), whole)...), strings.Repeat("kept ", len(wrong))+"ok ok")
	equal(t, "PAY-08/S27 nothing is read out of them", s.rows(t, "select count(*) || ' ' || string_agg(distinct why, ' ') from sale.shift_event where why is not null"), fmt.Sprint(len(wrong), " unreadable"))
	equal(t, "PAY-08/S27 the next one is taken", s.states(t, ofAugust), "10:02 open after 10:00 null, 10:01 waits 10:00 null")
}

func TestACutAtAnotherTimeThanTheShopSet(t *testing.T) {
	s := setupCuts(t, setup(t))
	const plan, times = "update cash.cutoff_plan set ", "update cash.shift_cutoff set "
	for _, one := range []struct{ scenario, sql, at, checks string }{
		{"PAY-08/S21 as the shop set it", times + "weekdays = 32", "", ""},
		{"PAY-08/S31 another minute", times + "minute = 601", "", CutOther},
		{"PAY-08/S31 a part of a minute", "", `"cutAt":"2026-08-01T10:00:01+07:00"`, CutOther},
		{"PAY-08/S31 another day", times + "weekdays = 95", "", CutOther},
		{"PAY-08/S31 it is off", times + "is_on = false", "", CutOther},
		{"PAY-08/S31 the shop only reminds", plan + "mode = 'remind'", "", CutOther},
		{"PAY-08/S31 that time was saved since", times + "created_at = '2026-08-02Z'", "", CutOther},
		{"PAY-08/S31 a shop that never said when", "delete from cash.shift_cutoff; delete from cash.cutoff_plan", "", CutOther},
		{"PAY-08/S32 before that time", "", `"cutAt":"2026-08-02T10:00:00+07:00"`, TimeWrong},
	} {
		s.forgets(t)
		s.run(t, "delete from cash.shift_cutoff; delete from cash.cutoff_plan")
		setupCuts(t, s)
		if one.sql != "" {
			s.run(t, one.sql)
		}
		text := cut(1, 2, 2)
		if one.at != "" {
			text = strings.Replace(text, `"cutAt":"`+tenOClock+`"`, one.at, 1)
		}
		equal(t, one.scenario, s.takes(t, till, ofShift(1, 1, "open", ``), text), "ok ok")
		equal(t, one.scenario, s.rows(t, "select concat_ws(' ', kind, array_to_string(checks, '+')) from sale.shift_event where device_seq = 2 order by id"), "cut "+one.checks+", open ")
	}
	early := strings.Replace(cut(1, 2, 2), tenOClock, "2026-07-31T10:00:00+07:00", 1)
	for _, all := range [][]any{{ofShift(1, 1, "open", ``), early}, {early, ofShift(1, 1, "open", ``)}} {
		s.forgets(t)
		s.goes(t, all...)
		equal(t, "PAY-08/S31 before it was opened", s.states(t, ofAugust), "10:02 open after 10:00 null, 10:01 waits 10:00 null cut_other")
	}
	s.goes(t, strings.Replace(cut(2, 3, 3), tenOClock, "2026-07-30T10:00:00+07:00", 1))
	equal(t, "PAY-08/S31 before the cut that it goes on after", s.states(t, ofAugust), "10:03 open after 10:00 null, 10:02 waits 10:00 after 10:00 null cut_other, 10:01 waits 10:00 null cut_other")
	equal(t, "PAY-08/S32 a clock that is ahead", s.takes(t, second, strings.Replace(cut(1, 2, 2), "2026-08-01T10:02", "2399-08-01T10:02", 1))+" "+s.rows(t, "select checks::text from sale.shift_event where device_id = 2 and kind = 'cut'"), "ok {time_wrong}")
}

func TestWhereACutShiftIsTold(t *testing.T) {
	s := setupCuts(t, setup(t))
	s.goes(t, ofShift(1, 1, "open", `,"amountSatang":98765,"isByProgram":true`), cut(1, 2, 2))
	filtered := func(closed, waiting *bool) string {
		p := ofAugust
		p.Closed, p.Waiting = closed, waiting
		return s.states(t, p)
	}
	const next, first = "10:02 open after 10:00 null", "10:01 waits 10:00 98765"
	equal(t, "PAY-08/S35 only those that wait", filtered(nil, new(true)), first)
	equal(t, "PAY-08/S35 only the others", filtered(nil, new(false)), next)
	equal(t, "PAY-08/S35 nobody closed either", filtered(new(false), nil), next+", "+first)
	equal(t, "PAY-08/S35 none is closed", filtered(new(true), nil), "")

	for sees, want := range map[bool]string{true: "98765", false: "none"} {
		page := s.shiftsFor(t, sees, ofAugust)
		one, err := s.shift(t.Context(), till, sees, page.Shifts[1].Id)
		if err != nil {
			t.Fatal(err)
		}
		got := []string{}
		for _, c := range []*saleapi.ShiftCash{page.Shifts[1].Cash, one.Shift.Cash} {
			if c == nil {
				got = append(got, "none")
			} else {
				got = append(got, body(c.ExpectedSatang))
			}
		}
		equal(t, fmt.Sprintf("PAY-08/S37 who may see it: %t", sees), strings.Join(got, " "), want+" "+want)
		if !sees && (strings.Contains(body(one), "xpected") || strings.Contains(body(page), "xpected")) {
			t.Errorf("PAY-08/S37 a word of it: %s", body(one))
		}
	}

	equal(t, "PAY-08/S38 PAY-08/S39 neither is left open", s.openShifts(t, till), "0 | 0")
	for _, page := range []saleapi.OwnerListPage{s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{})} {
		if n := page.Shifts.Count; n != 1 || page.Shifts.Latest[0].Id != 1 {
			t.Errorf("PAY-08/S40 the program opened %d with a bill: %s", n, body(page.Shifts))
		}
	}
	const left = "1, หน้าร้าน (A) 2026-08-01 10:02 เปิดต่อจากการตัดยอด 10:00 | 0"
	s.sells(t, forCash(3, 10))
	equal(t, "PAY-08/S39 a bill", s.openShifts(t, till), left)
	s.run(t, "truncate sale.sale_sent cascade")
	equal(t, "PAY-08/S39 without it", s.openShifts(t, till), "0 | 0")
	s.placed(t, "A", 3)
	equal(t, "PAY-08/S39 a return", s.openShifts(t, till), left)
	s.run(t, "truncate sale.sale_return cascade")
	s.takes(t, till, ofShift(2, 3, "cash_in", `,"amountSatang":5,"reason":"x"`))
	equal(t, "PAY-08/S39 money", s.openShifts(t, till), left)
	s.takes(t, till, cut(2, 3, 4))
	equal(t, "PAY-08/S38 both were cut", s.openShifts(t, till), "0 | 0")
	s.run(t, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1")
	equal(t, "PAY-08/S38 the device was revoked", s.openShifts(t, till), "0 | 2, หน้าร้าน (A) 2026-08-01 10:01 โปรแกรมเปิดให้ตอน สมมติ เจ้าของ รับเงิน, หน้าร้าน (A) 2026-08-01 10:02 เปิดต่อจากการตัดยอด 10:00")
}

func TestWhoMovedCashUsedTheDevice(t *testing.T) {
	d := newDay(t)
	sends := func(clock, kind, staff string) string {
		d.seq++
		d.at = d.at.Add(time.Hour)
		text := fmt.Sprintf(`{"eventId":"%s","shiftId":"%s","series":"%s","seq":%d,"kind":"%s","at":"%s","staffId":%s,"amountSatang":5,"reason":"x"}`, event(d.seq), event(900), d.series, d.seq, kind, d.at.Format(time.RFC3339), staff)
		if kind == shiftSettled {
			text = strings.Replace(text, "}", `,"isClosing":false,"settles":["`+event(901)+`"]}`, 1)
		}
		if err := dbtest.Within(t, "the answer for money", func(ctx context.Context) error {
			all, err := d.takeShiftEvents(ctx, db.Actor{Shop: 1, Staff: 4, Device: 1}, clock, []string{text})
			if err == nil && !slices.Equal(all, []saleapi.ShiftEventResult{saleapi.Ok}) {
				t.Errorf("PAY-08/S42 the device hears %v", all)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return d.rows(t, "select concat_ws(' ', amount, user_check, nullif(array_to_string(checks, '+'), '')) from sale.shift_event order by id desc limit 1")
	}
	for _, one := range []struct{ scenario, steps, staff, want string }{
		{"PAY-08/S41 PAY-08/S89 the one who has it", "on1", "1", "5"},
		{"PAY-08/S41 without the server", "off1/right", "1", "5"},
		{"PAY-08/S41 somebody else", "on3", "1", "5 " + StaffNotUnlocked},
		{"PAY-08/S41 a wrong PIN", "off1/wrong", "1", "5 " + StaffPINWrong},
		{"PAY-08/S41 during a pause", "off1/right/paused", "1", "5 " + StaffInPause},
		{"PAY-08/S41 something did not come", "on1 idle gap", "1", "5 " + untilAllCame},
		{"PAY-08/S42 it does not say who", "on3", "null", "5 " + StaffUnknown},
		{"PAY-08/S42 nobody of this shop", "on3", "99", "5 " + StaffNotHere},
	} {
		for _, kind := range []string{cashIn, cashOut, shiftSettled} {
			d.begin(t)
			d.does(t, one.steps)
			equal(t, one.scenario+", "+kind, sends("", kind, one.staff), one.want)
		}
	}
	d.begin(t)
	d.does(t, "on3")
	equal(t, "PAY-08/S43", sends(time.Now().Add(-time.Hour).Format(time.RFC3339), cashOut, "1"), "5 "+StaffUnproven)
	equal(t, "PAY-08/S43 the clocks are the same", sends(time.Now().Format(time.RFC3339), cashOut, "1"), "5 "+StaffNotUnlocked)
	for sees, want := range map[bool]string{true: "[staff_unproven staff_not_unlocked] [staff_unproven] [staff_not_unlocked]", false: "[] [] []"} {
		day := d.at.In(thai)
		page, err := d.shifts(t.Context(), till, sees, time.Now(), saleapi.ListShiftsParams{From: new(day.AddDate(0, 0, -2).Format(time.DateOnly)), To: new(day.Format(time.DateOnly))})
		if err != nil || len(page.Shifts) != 1 {
			t.Fatal(err, body(page.Shifts))
		}
		one, err := d.shift(t.Context(), till, sees, page.Shifts[0].Id)
		if err != nil {
			t.Fatal(err)
		}
		listed := slices.DeleteFunc(page.Shifts[0].Checks, func(why string) bool { return why == NotOpened })
		equal(t, fmt.Sprintf("PAY-08/S42 who may see it: %t", sees), fmt.Sprint(listed, one.Events[0].Checks, one.Events[1].Checks), want)
	}

	looks := func(when, want string) { // what who may see the cash sees of the money, in the list and on its own
		page, err := d.shifts(t.Context(), till, true, time.Now(), saleapi.ListShiftsParams{From: new(time.Now().AddDate(0, 0, -6).Format(time.DateOnly))})
		if err != nil || len(page.Shifts) != 1 {
			t.Fatal(err, body(page.Shifts))
		}
		one, err := d.shift(t.Context(), till, true, page.Shifts[0].Id)
		if err != nil {
			t.Fatal(err)
		}
		equal(t, when, strings.Join(page.Shifts[0].Checks, " ")+", "+strings.Join(one.Events[0].Checks, " "), strings.TrimSpace(NotOpened+" "+want)+", "+want)
	}
	begun := time.Now().Add(-100 * time.Hour)
	for _, c := range []struct{ first, second, want string }{{"off1/right", "b1", ""}, {"off1/right", "lock", StaffNotUnlocked}, {"off1/right", "off3/right", StaffNotUnlocked}, {"off1/wrong", "b1", StaffPINWrong}} {
		for _, order := range orders([]string{"1", "2", "3"}) {
			d.begin(t)
			came, kept := c.first+" "+c.second+" "+strings.Join(order, ""), ""
			for i, n := range order {
				at, _ := strconv.Atoi(n)
				d.seq, d.at = at-1, begun.Add(time.Duration(at)*time.Hour)
				if n == "3" {
					kept = sends("", cashOut, "1")
				} else {
					d.does(t, "0:"+map[string]string{"1": c.first, "2": c.second}[n])
				}
				if kept != "" && i < 2 && c.second == "b1" {
					looks(fmt.Sprint("PAY-08/S41 not all came, ", i+1, " of ", came), StaffUnproven)
				}
			}
			looks("PAY-08/S41 "+came, c.want)
			equal(t, "PAY-08/S41 what is kept stays", d.rows(t, "select concat_ws(' ', amount, user_check) from sale.shift_event"), kept)
			d.does(t, "series")
			looks("PAY-08/S41 also with a new series, "+came, c.want)
		}
	}
	d.begin(t)
	d.does(t, "off1/right gap")
	equal(t, "PAY-08/S43 not sure", sends(time.Now().Add(-time.Hour).Format(time.RFC3339), cashOut, "1"), "5 "+StaffUnproven)
	d.seq = 1
	d.does(t, "0:lock")
	looks("PAY-08/S43 once a lock came", StaffUnproven)
}

func TestWhatIsInAShiftAfterACut(t *testing.T) {
	s := setupCuts(t, setup(t))
	const left, next = "1, หน้าร้าน (A) 2026-08-01 10:02 เปิดต่อจากการตัดยอด 10:00 | 0", "1, หน้าร้าน (A) 2026-08-01 10:06 คนเปิด: สมมติ เจ้าของ | 0"
	open, itsCut, bill := ofShift(1, 1, "open", ``), cut(1, 2, 2), forCash(7, 70)
	bill.series = "A2"
	before := func() { s.placed(t, "A2", 8) }
	for _, c := range []struct {
		what string
		all  []any
		then func()
		want string
	}{
		{"a bill of a new series that came before the cut", []any{bill, open, itsCut}, func() {}, left},
		{"and after it", []any{open, itsCut, bill}, func() {}, left},
		{"a return of a new series", []any{open, itsCut}, before, left},
		{"a bill that nobody could read", []any{open, itsCut, ofBill{3, "A", "{"}}, func() {}, left},
		// Another store opened that one, so the first is no longer to be counted there (S114).
		{"what is in the next shift", []any{open, itsCut, fromSeries("A2", ofShift(3, 6, "open", ``)), bill}, before, strings.TrimSuffix(next, "0") + "1, หน้าร้าน (A) 2026-08-01 10:01 คนเปิด: สมมติ เจ้าของ"},
		{"what is in the next shift of the series", []any{open, itsCut, ofShift(3, 6, "open", ``), bill, forCash(8, 70)}, func() { s.placed(t, "A", 9); before() }, next},
	} {
		s.forgets(t)
		s.run(t, `truncate sale.bill_series cascade; insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_at) select 1, 1, n, (array['A', 'A2'])[n], gen_random_uuid(), 'made up', '2026-01-02Z' from generate_series(1, 2) n`)
		s.record(t, second, 9, sold(soaps(1, 1000))) // for the return
		s.goes(t, c.all...)
		c.then()
		equal(t, "PAY-08/S39 "+c.what, s.openShifts(t, till), c.want)
		if told := s.toCount(t, till, "10:45:00"); strings.Contains(told, "รอนับเงิน") == strings.Contains(told, "passed: ") {
			t.Errorf("PAY-08/S108 %s: the one that was cut is told %s", c.what, told)
		}
	}
	s.forgets(t)
	s.goes(t, ofShift(1, 1, "open", ``), forCash(2, 70))
	on := func(day int) (n int64) {
		if err := dbtest.Read(t, s.db, till, func(ctx context.Context, r db.Reader) (err error) {
			_, n, err = OpenShifts(ctx, r, false, time.Date(2026, 8, day, 0, 0, 0, 0, thai))
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	equal(t, "PAY-08/S39 that somebody opened", fmt.Sprint(on(1), on(2), on(3)), "0 1 1")
	s.goes(t, cut(1, 2, 3), forCash(4, 70))
	equal(t, "PAY-08/S39 that began yesterday, and before", fmt.Sprint(on(1), on(2), on(3)), "0 0 1")
}
