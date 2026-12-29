package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var october = time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)

// ofShift is an event of shift n of series A, so many minutes after 10 o'clock as its seq.
func ofShift(n, seq int, kind, more string) string {
	text := strings.Replace(inShift(seq, kind, more), event(900), event(900+n), 1)
	return strings.Replace(text, "T10:00", fmt.Sprintf("T10:%02d", seq), 1)
}

func fromSeries(series, text string) string { return strings.Replace(text, `"A"`, `"`+series+`"`, 1) }

// shiftPage is what who may not see the cash gets.
func (s shop) shiftPage(t *testing.T, p saleapi.ListShiftsParams) (out saleapi.ShiftPage) {
	t.Helper()
	return s.shiftsFor(t, false, p)
}

func (s shop) shiftsFor(t *testing.T, seesCash bool, p saleapi.ListShiftsParams) (out saleapi.ShiftPage) {
	t.Helper()
	if err := dbtest.Within(t, "a page of shifts", func(ctx context.Context) (err error) {
		out, err = s.shifts(ctx, till, seesCash, october, p)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// shiftsNow gives for each shift, the last one first, when it began, what was in the drawer, what was counted, and what is odd.
func (s shop) shiftsNow(t *testing.T, p saleapi.ListShiftsParams) string {
	t.Helper()
	all := []string{}
	for _, one := range s.shiftPage(t, p).Shifts {
		all = append(all, strings.TrimSpace(fmt.Sprintf("%s %s %s %s", one.BeganAt.In(thai).Format("15:04"), body(one.FloatSatang), body(one.CountedSatang), strings.Join(one.Checks, "+"))))
	}
	return strings.Join(all, ", ")
}

func TestShifts(t *testing.T) {
	s := setup(t)
	s.takes(t, till, ofShift(1, 1, "open", `,"amountSatang":null`), ofShift(1, 2, "close", `,"amountSatang":500`), ofShift(2, 3, "open", `,"amountSatang":0`), "not an event")
	s.takes(t, second, strings.Replace(ofShift(4, 5, "open", `,"amountSatang":7`), "2026-08-01", "2026-08-02", 1))
	days := saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-02")}
	equal(t, "PAY-03/S14", s.shiftsNow(t, days), "10:05 7 null, 10:03 0 null, 10:01 null 500")
	one := days
	one.To = days.From
	equal(t, "PAY-03/S14 a day", s.shiftsNow(t, one), "10:03 0 null, 10:01 null 500")
	one = days
	one.DeviceId = new(int64(2))
	equal(t, "PAY-03/S14 a device", s.shiftsNow(t, one), "10:05 7 null")
	for closed, want := range map[bool]string{true: "10:01 null 500", false: "10:05 7 null, 10:03 0 null"} {
		one = days
		one.Closed = &closed
		equal(t, "PAY-03/S14 closed or not", s.shiftsNow(t, one), want)
	}
	for _, p := range []saleapi.ListShiftsParams{{From: new("x")}, {Page: new("x")}} {
		if _, err := s.shifts(t.Context(), till, false, october, p); !isProblem(err, "") {
			t.Errorf("PAY-03/S14 %s: %v", body(p), err)
		}
	}

	s.takes(t, till, strings.Replace(ofShift(3, 9, "open", `,"amountSatang":9`), "2026-08-01", "2399-08-01", 1))
	today := time.Now().In(thai).Format(time.DateOnly)
	if came := s.shiftPage(t, saleapi.ListShiftsParams{From: &today, To: &today}).Shifts; len(came) != 1 || *came[0].FloatSatang != 9 {
		t.Errorf("PAY-03/S14 a clock that is years ahead: %s", body(came))
	}

	page := s.shiftPage(t, days)
	keys := map[string]any{}
	if err := json.Unmarshal([]byte(body(page.Shifts[0])), &keys); err != nil {
		t.Fatal(err)
	}
	equal(t, "PAY-03/S21", strings.Join(slices.Sorted(maps.Keys(keys)), " "),
		"beganAt checks closedAt closedById closedByName countedSatang deviceCode deviceId deviceName floatSatang id isByProgram isClosed isPassed openedAt openedById openedByName removedSatang")

	s.run(t, `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, series, device_seq, kind, happened_at) select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), 'P', n, 'open', '2026-09-01Z'::timestamptz + n / 2 * interval '1 minute' from generate_series(1, 60) n`)
	seen, p := map[int64]bool{}, saleapi.ListShiftsParams{From: new("2026-09-01"), To: new("2026-09-01")}
	for _, want := range []int{50, 10} {
		page := s.shiftPage(t, p)
		for _, one := range page.Shifts {
			seen[one.Id] = true
		}
		if p.Page = page.Next; len(page.Shifts) != want || (page.Next == nil) != (want == 10) {
			t.Errorf("PAY-03/S14 a page of %d, want %d", len(page.Shifts), want)
		}
	}
	if len(seen) != 60 {
		t.Errorf("PAY-03/S14 two pages have %d shifts, want 60", len(seen))
	}
}

func isProblem(err error, code string) bool {
	p, is := errors.AsType[*problem.Problem](err)
	return is && (code == "" || p.Code == code)
}

func TestWhatIsOddAboutAShift(t *testing.T) {
	s := setup(t)
	days := saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01")}
	open := func(n, seq int) string { return ofShift(n, seq, "open", `,"amountSatang":1`) }
	close := func(n, seq int) string { return ofShift(n, seq, "close", fmt.Sprintf(`,"amountSatang":%d`, seq)) }
	out := func(n, seq int) string { return ofShift(n, seq, "cash_out", `,"amountSatang":5,"reason":"x"`) }
	old := func(text string) string { return strings.Replace(text, "2026-08-01", "2020-01-01", 1) }
	s.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store) values (1, 1, 2, 'A2', gen_random_uuid()), (1, 1, 13, 'A13', gen_random_uuid())")
	for _, one := range []struct {
		scenario string
		events   []string
		want     string
	}{
		{"PAY-03/S15 one after the other", []string{open(1, 1), close(1, 2), open(2, 3), close(2, 4)}, "10:03 1 4, 10:01 1 2"},
		{"PAY-03/S15 while the first is open", []string{open(1, 1), open(2, 2), close(1, 3), close(2, 4)}, "10:02 1 4 overlap, 10:01 1 3 overlap"},
		{"PAY-03/S15 nobody closed the first", []string{open(1, 1), open(2, 2), close(2, 3)}, "10:02 1 3 overlap, 10:01 1 null overlap"},
		{"PAY-03/S15 three, and the first stays open", []string{open(1, 1), open(2, 2), close(2, 3), open(3, 4)}, "10:04 1 null, 10:02 1 3 overlap, 10:01 1 null overlap"},
		{"PAY-03/S15 three, and the second stays open", []string{open(1, 1), open(2, 2), close(1, 3), open(3, 4)}, "10:04 1 null overlap, 10:02 1 null overlap, 10:01 1 3 overlap"},
		{"PAY-03/S16 nobody opened it", []string{ofShift(1, 1, "count", `,"amountSatang":5`), ofShift(1, 2, "cash_in", `,"amountSatang":5,"reason":"x"`), close(1, 3)}, "10:01 null 3 not_opened"},
		{"PAY-03/S17", []string{open(1, 1), close(1, 2), out(1, 3)}, "10:01 1 2 after_close"},
		{"PAY-03/S17 before it was opened", []string{out(1, 1), open(1, 2), close(1, 3)}, "10:02 1 3 before_open"},
		{"PAY-03/S17 closed twice", []string{open(1, 1), close(1, 2), close(1, 3)}, "10:01 1 2 closed_again+after_close"},
		{"PAY-03/S17 opened again", []string{open(1, 1), close(1, 2), open(1, 3)}, "10:03 1 2 opened_again+after_close"},
		{"PAY-03/S17 opened and closed again in a series that the device never got", []string{open(1, 1), close(1, 2), fromSeries("0", open(1, 3)), fromSeries("0", close(1, 4))}, "10:03 1 2 opened_again+closed_again"},
		{"PAY-03/S17 closed again in a third series", []string{open(1, 1), fromSeries("A2", close(1, 2)), fromSeries("0", close(1, 3))}, "10:01 1 2 closed_again"},
		{"PAY-03/S17 money in another series than the close", []string{open(1, 1), close(1, 2), fromSeries("A2", out(1, 3))}, "10:01 1 2 order_unknown"},
		{"PAY-03/S14 one event with an old clock", []string{open(1, 1), old(out(1, 2)), close(1, 3)}, "10:01 1 3 staff_not_here"},
		{"PAY-03/S14 one event with an old clock, and nobody opened it", []string{close(1, 1), old(out(1, 2))}, "10:01 null 1 not_opened+staff_not_here+after_close"},
		{"PAY-03/S14 opened again with an old clock", []string{old(open(1, 1)), open(1, 2), close(1, 3)}, "10:02 1 3 opened_again+staff_not_here"},
		{"PAY-03/S14 opened again with a clock that is years ahead", []string{open(1, 1), strings.Replace(open(1, 2), "2026-08-01", "2399-08-01", 1), close(1, 3)}, "10:01 1 3 opened_again+time_wrong"},
		{"PAY-03/S18 closed in another series", []string{open(1, 1), fromSeries("B", close(1, 2)), fromSeries("B", open(2, 3))}, "10:03 1 null, 10:01 1 2"},
		{"PAY-03/S18 left open in another series", []string{open(1, 1), fromSeries("B", open(2, 2)), fromSeries("B", close(2, 3))}, "10:02 1 3 overlap, 10:01 1 null overlap"},
	} {
		for _, events := range orders(one.events) {
			s.run(t, "truncate sale.shift_event cascade")
			s.takes(t, till, events...)
			equal(t, one.scenario, s.shiftsNow(t, days), one.want)
		}
	}

	s.run(t, "truncate sale.shift_event cascade")
	s.takes(t, till, fromSeries("A13", close(1, 3)), fromSeries("A2", open(1, 1)))
	one, err := s.shift(t.Context(), till, false, s.shiftPage(t, days).Shifts[0].Id)
	if err != nil || one.Events[0].Kind != shiftOpened {
		t.Errorf("PAY-03/S19 a series after the other: %v %s", err, body(one.Events))
	}

	s.run(t, "truncate sale.shift_event cascade")
	s.takes(t, till, close(1, 3))
	before := s.shiftPage(t, days).Shifts[0].Id
	s.takes(t, till, open(1, 1))
	equal(t, "PAY-03/S16 the opening comes late", s.shiftsNow(t, days), "10:01 1 3")
	if after := s.shiftPage(t, days).Shifts[0].Id; after != before {
		t.Errorf("PAY-03/S16 its number was %d and is %d", before, after)
	}
}

// orders are all orders in which these can come.
func orders(all []string) (out [][]string) {
	if len(all) < 2 {
		return [][]string{all}
	}
	for i := range all {
		for _, rest := range orders(slices.Concat(all[:i], all[i+1:])) {
			out = append(out, append([]string{all[i]}, rest...))
		}
	}
	return out
}

func TestOneShift(t *testing.T) {
	s := setup(t)
	s.takes(t, till, ofShift(1, 1, "open", `,"isByProgram":true`), ofShift(1, 2, "count", `,"amountSatang":300,"pieces":[{"valueSatang":100,"qty":2}]`), ofShift(1, 3, "cash_out", `,"amountSatang":20,"reason":"ค่าน้ำแข็ง"`),
		ofShift(1, 4, "close", `,"amountSatang":280,"removedSatang":80,"reason":"ทอนเงินผิด","shownExpectedSatang":98765`), "with a secret", ofShift(1, 4, "close", `,"amountSatang":281,"shownCashSatang":98765`))
	page := s.shiftPage(t, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01")})
	asks := func(seesShown bool, id int64) string {
		t.Helper()
		out, err := s.shift(t.Context(), till, seesShown, id)
		if err != nil {
			return err.Error()
		}
		for _, e := range out.Events {
			*e.At = e.At.In(thai)
		}
		return regexp.MustCompile(`"receivedAt":"[^"]*",`).ReplaceAllString(body(out.Events), "")
	}
	const start = `[{"amountSatang":null,"at":"2026-08-01T10:01:00+07:00","checks":[],"kind":"open","reason":null,"staffId":1,"staffName":"สมมติ เจ้าของ"},` +
		`{"amountSatang":300,"at":"2026-08-01T10:02:00+07:00","checks":["pieces_other"],"kind":"count","pieces":[{"qty":2,"valueSatang":100}],"reason":null,"staffId":1,"staffName":"สมมติ เจ้าของ"},` +
		`{"amountSatang":20,"at":"2026-08-01T10:03:00+07:00","checks":[],"kind":"cash_out","reason":"ค่าน้ำแข็ง","staffId":1,"staffName":"สมมติ เจ้าของ"},` +
		`{"amountSatang":280,"at":"2026-08-01T10:04:00+07:00","checks":[],"kind":"close","reason":null,`
	const end = `"staffId":1,"staffName":"สมมติ เจ้าของ"}]`
	id := page.Shifts[0].Id
	equal(t, "PAY-03/S19 PAY-03/S20 who may see it", asks(true, id), start+`"shown":{"cashSatang":null,"expectedSatang":98765,"reason":"ทอนเงินผิด"},`+end)
	equal(t, "PAY-03/S20 who may not", asks(false, id), start+end)
	var kept int64
	if err := s.pool.QueryRow(t.Context(), "select min(id) from sale.shift_event where why is not null").Scan(&kept); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{0, 999, kept} {
		if _, err := s.shift(t.Context(), till, true, id); !isProblem(err, "not_found") {
			t.Errorf("PAY-03/S19 number %d: %v", id, err)
		}
	}
	said := body(page.Kept)
	equal(t, "PAY-03/S23", regexp.MustCompile(`,"lastAt":"[^"]*"`).ReplaceAllString(said, ""), `[{"count":1,"deviceCode":"A","deviceId":1,"deviceName":"หน้าร้าน","lastId":6,"why":"other_content"},{"count":1,"deviceCode":"A","deviceId":1,"deviceName":"หน้าร้าน","lastId":5,"why":"unreadable"}]`)
	if list := body(page); strings.Contains(list, "98765") || strings.Contains(list, "ทอนเงินผิด") || strings.Contains(list, "secret") {
		t.Errorf("PAY-03/S20 PAY-03/S23 the list tells what the device showed: %s", list)
	}
}

func TestShiftsAfterARestore(t *testing.T) {
	s, with := twice(t, func(shop) {})
	now := s.set(t, till)
	by := func(seq, staff int, epoch, setAt string) string {
		return strings.Replace(ofShift(1, seq, "cash_in", fmt.Sprintf(`,"amountSatang":5,"reason":"x","epoch":"%s","setAt":"%s"`, epoch, setAt)), `"staffId":1`, fmt.Sprintf(`"staffId":%d`, staff), 1)
	}
	all := []string{by(1, 3, with.Epoch, with.SetAt), by(2, 1, with.Epoch, with.SetAt), by(3, 3, now.Epoch, "no time"), by(4, 1, with.Epoch, "no time")}
	for range 2 {
		equal(t, "PAY-03/S24", s.takes(t, till, all...), "ok ok ok ok")
	}
	const kept = "select concat_ws(' ', device_seq, coalesce(staff_id::text, '-'), amount, (array_positions(checks, 'staff_not_here') <> '{}')::text) from sale.shift_event order by device_seq"
	equal(t, "PAY-03/S24 what is kept", s.rows(t, kept), "1 - 5 true, 2 1 5 false, 3 3 5 true, 4 - 5 true") // person 3 of now came after August
	page := s.shiftPage(t, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01")})
	out, err := s.shift(t.Context(), till, true, page.Shifts[0].Id)
	if err != nil {
		t.Fatal(err)
	}
	if name := out.Events[0].StaffName; name != nil {
		t.Errorf("PAY-03/S24 it names %s", *name)
	}
}
