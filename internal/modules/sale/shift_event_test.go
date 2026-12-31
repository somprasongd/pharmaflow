package sale

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// inShift is the text of event number seq of series A, by person 1, with what more says.
func inShift(seq int, kind, more string) string {
	return fmt.Sprintf(`{"eventId":"%s","shiftId":"%s","series":"A","seq":%d,"kind":"%s","at":"2026-08-01T10:00:00+07:00","staffId":1%s}`, event(seq), event(900), seq, kind, more)
}

func (s shop) takes(t *testing.T, who db.Actor, texts ...string) (out string) {
	t.Helper()
	if err := dbtest.Within(t, "the answers for events of a shift", func(ctx context.Context) error {
		all, err := s.takeShiftEvents(ctx, who, "", texts)
		out = strings.Trim(fmt.Sprint(all), "[]")
		return err
	}); err != nil {
		return err.Error()
	}
	return out
}

func (s shop) looks(t *testing.T) string {
	t.Helper()
	return s.rows(t, "select concat_ws(' ', device_seq, coalesce(why, array_to_string(checks, '+'))) from sale.shift_event order by device_seq nulls last, id")
}

// aShift is one from its beginning to its end: the program opened it, somebody counted, and money went in and out.
var aShift = []string{
	inShift(1, "open", `,"amountSatang":null,"isByProgram":true`),
	inShift(3, "count", `,"amountSatang":100000,"pieces":[{"valueSatang":10000,"qty":10},{"valueSatang":100,"qty":0}]`),
	inShift(4, "cash_in", `,"amountSatang":50000,"reason":"แลกเงินทอน"`),
	inShift(5, "cash_out", `,"amountSatang":20000,"reason":"ซื้อน้ำแข็ง"`),
	inShift(9, "close", `,"amountSatang":0,"removedSatang":0,"reason":"สมมติ","pieces":null,"shownExpectedSatang":-5,"shownCashSatang":70000`),
	inShift(10, "open", `,"amountSatang":0,"isByProgram":false`),
	inShift(11, "open", ``),
}

const wholeShift = "select concat_ws(' ', shop_id, device_id, right(shift_id::text, 3), series, device_seq, kind, to_char(happened_at at time zone 'UTC', 'MM-DD HH24'), staff_id, coalesce(is_by_program::text, '-'), coalesce(amount::text, '-'), coalesce(removed::text, '-'), reason, pieces -> 0 ->> 'qty', shown_expected, shown_cash) from sale.shift_event where why is null order by device_seq"

func TestEventsOfAShift(t *testing.T) {
	s := setup(t)
	want := strings.Join([]string{"1 1 900 A 1 open 08-01 03 1 true - -", "1 1 900 A 3 count 08-01 03 1 - 100000 - 10", "1 1 900 A 4 cash_in 08-01 03 1 - 50000 - แลกเงินทอน", "1 1 900 A 5 cash_out 08-01 03 1 - 20000 - ซื้อน้ำแข็ง",
		"1 1 900 A 9 close 08-01 03 1 - 0 0 สมมติ -5 70000", "1 1 900 A 10 open 08-01 03 1 false 0 -", "1 1 900 A 11 open 08-01 03 1 - - -"}, ", ")
	const ok = "ok ok ok ok ok ok ok"
	equal(t, "PAY-03/S1", s.takes(t, till, aShift...), ok)
	equal(t, "PAY-03/S1 what is kept", s.rows(t, wholeShift), want)
	equal(t, "PAY-03/S1 none has to be looked at", s.rows(t, "select count(*)::text from sale.shift_event where checks <> '{}'"), "0")
	equal(t, "PAY-03/S2 again", s.takes(t, till, slices.Concat(aShift, aShift[3:4])...), ok+" ok")
	equal(t, "PAY-03/S2 what went out is there once", s.rows(t, "select sum(amount)::text from sale.shift_event where kind = 'cash_out'"), "20000")
	equal(t, "PAY-03/S2 nothing more is there", s.rows(t, "select count(*)::text from sale.shift_event"), "7")
	if err := dbtest.Exec(t, s.pool, "insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, amount) select 1, 1, 'x', event_id, shift_id, 99, kind, amount from sale.shift_event where kind = 'cash_out'"); err == nil {
		t.Error("PAY-03/S4 the database takes money out twice for one event")
	}

	back := setup(t)
	swapped := slices.Clone(aShift)
	slices.Reverse(swapped)
	equal(t, "PAY-03/S3", back.takes(t, till, swapped...), ok)
	equal(t, "PAY-03/S3 as in order", back.rows(t, wholeShift), want)

	answers := make(chan string, 2)
	for range 2 {
		go func() {
			all, err := back.takeShiftEvents(t.Context(), second, "", aShift)
			answers <- fmt.Sprint(all, err)
		}()
	}
	for range 2 {
		equal(t, "PAY-03/S4", <-answers, "["+ok+"] <nil>")
	}
	equal(t, "PAY-03/S4 once", back.rows(t, "select count(*)::text from sale.shift_event where device_id = 2"), "7")
}

func TestWhenAShiftCannotBeKept(t *testing.T) {
	s := setup(t)
	fails := func(code string) {
		t.Helper()
		s.run(t, `create or replace function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up' using errcode = '`+code+`'; end $$;
			drop trigger if exists fail on sale.shift_event; create trigger fail after insert on sale.shift_event for each row when (new.kind = 'cash_out') execute function public.fail()`)
	}
	some := aShift[2:5]
	fails("22012")
	equal(t, "PAY-03/S5 one fails", s.takes(t, till, some...), "ok not_kept ok")
	equal(t, "PAY-03/S5 nothing of it is there", s.looks(t), "4 , 9 ")
	fails("57P01")
	if got := s.takes(t, second, some...); !strings.HasPrefix(got, "db: not available") {
		t.Errorf("PAY-03/S5 the database stops: %s", got)
	}
	s.run(t, "drop trigger fail on sale.shift_event")
	equal(t, "PAY-03/S5 sent again", s.takes(t, till, some...)+", "+s.takes(t, second, some...), "ok ok ok, ok ok ok")
	equal(t, "PAY-03/S5 each once", s.rows(t, "select device_id || ':' || count(*) from sale.shift_event group by device_id order by 1"), "1:3, 2:3")
}

func TestWhatIsNoEventOfAShift(t *testing.T) {
	s := setup(t)
	wrong := []string{`{"kind":`, `null`, inShift(1, "cut", ``), inShift(1, "count", ``), inShift(1, "count", `,"amountSatang":null`), inShift(1, "close", `,"removedSatang":1`), inShift(1, "cash_in", `,"reason":"x"`),
		inShift(1, "cash_out", `,"amountSatang":-1`), inShift(1, "cash_out", `,"amountSatang":0`), inShift(1, "cash_in", `,"amountSatang":1.5`), inShift(1, "open", `,"amountSatang":-1`), inShift(1, "open", `,"amountSatang":1,"removedSatang":1`),
		inShift(1, "count", `,"amountSatang":0,"pieces":[{"valueSatang":100}]`), inShift(0, "open", ``), strings.Replace(inShift(1, "open", ``), `"seq":1,`, ``, 1), strings.Replace(inShift(1, "open", ``), event(1), "x", 1),
		strings.Replace(inShift(1, "open", ``), `"shiftId":"`+event(900)+`",`, ``, 1), strings.Replace(inShift(1, "open", ``), `"A"`, `"A-"`, 1)}
	for range 2 {
		equal(t, "PAY-03/S6", s.takes(t, till, wrong...), strings.TrimSpace(strings.Repeat("kept ", len(wrong))))
	}
	equal(t, "PAY-03/S6 with every byte, once", s.rows(t, "select convert_from(content, 'UTF8') from sale.shift_event order by id"), strings.Join(wrong, ", "))
	equal(t, "PAY-03/S6 nothing is read out of it", s.rows(t, "select distinct concat(why, amount, kind, removed, pieces) from sale.shift_event"), "unreadable")

	first := aShift[3]
	other := strings.Replace(first, "20000", "30000", 1)
	place := strings.Replace(other, event(5), event(6), 1)
	equal(t, "PAY-03/S7", s.takes(t, till, first, other, place, other, first), "ok kept kept kept ok")
	const out = "select concat_ws(' ', device_id, series, amount, why) from sale.shift_event where kind = 'cash_out' order by id"
	equal(t, "PAY-03/S7 the first one stays", s.rows(t, out), "1 A 20000, 1 A 30000 other_content, 1 A 30000 other_content")
	elsewhere := strings.Replace(place, `"A"`, `"A2"`, 1)
	equal(t, "PAY-03/S7 another series and another device", s.takes(t, till, elsewhere)+" "+s.takes(t, second, other), "ok ok")

	s.run(t, fmt.Sprintf("insert into sale.shift_event (shop_id, device_id, content, why) select 1, 1, convert_to('x' || n, 'UTF8'), 'unreadable' from generate_series(1, %d) n", mostKept-len(wrong)-2))
	long := inShift(20, "cash_out", `,"amountSatang":1,"reason":"`+strings.Repeat("x", longestShiftEvent)+`"`)
	equal(t, "PAY-03/S8 too much waits", s.takes(t, till, "y", other, wrong[0], first, inShift(21, "open", ``), long), "not_kept kept kept ok ok not_kept")
	equal(t, "PAY-03/S8 of this device only", s.takes(t, second, "y", long), "kept not_kept")
}

func TestWhatPeopleSeeOfAShift(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew)
	by := func(who string, text string) string { return strings.Replace(text, `"staffId":1`, `"staffId":`+who, 1) }
	in := func(seq int, more string) string { return inShift(seq, "cash_in", `,"amountSatang":1`+more) }
	const why = `,"reason":"x"`
	all := []struct{ scenario, text, want string }{
		{"PAY-03/S9 an owner", in(1, why), ""},
		{"PAY-03/S9 a pharmacist", by("11", in(1, why)), ""},
		{"PAY-03/S9 an assistant takes money", by("3", inShift(1, "cash_out", `,"amountSatang":7,"reason":"x"`)), StaffNoRight},
		{"PAY-03/S9 an assistant puts money in", by("3", in(1, why)), StaffNoRight},
		{"PAY-03/S9 an assistant opens", by("3", inShift(1, "open", ``)), ""},
		{"PAY-03/S9 an assistant counts", by("3", inShift(1, "count", `,"amountSatang":1`)), ""},
		{"PAY-03/S9 an assistant closes", by("3", inShift(1, "close", `,"amountSatang":1`)), ""},
		{"PAY-03/S9 who may not sell closes", by("9", inShift(1, "close", `,"amountSatang":1`)), StaffNoRight},
		{"PAY-03/S10 it does not say who", by("null", in(1, why)), StaffUnknown},
		{"PAY-03/S10 no such number", by("99", in(1, why)), StaffNotHere},
		{"PAY-03/S10 of another shop", by("8", in(1, why)), StaffNotHere},
		{"PAY-03/S10 closed", by("6", in(1, why)), StaffClosed},
		{"PAY-03/S10 a right was changed since", by("13", strings.Replace(in(1, why), "2026-08-01", "2026-06-01", 1)), StaffChanged},
		{"PAY-03/S11 no reason", in(1, ``), ReasonMissing},
		{"PAY-03/S11 an empty reason", in(1, `,"reason":" "`), ReasonMissing},
		{"PAY-03/S11 the notes make up another amount", inShift(1, "count", `,"amountSatang":10001,"pieces":[{"valueSatang":10000,"qty":1}]`), PiecesOther},
		{"PAY-03/S11 a clock that is years ahead", strings.Replace(in(1, why), "2026-08-01", "2399-08-01", 1), TimeWrong},
		{"PAY-03/S11 no time", strings.Replace(in(1, why), "2026-08-01T", "", 1), TimeWrong},
		{"PAY-03/S11 a field of a newer program", in(1, why+`,"new":1`), UnknownFields},
		{"PAY-03/S11 more than one", by("3", in(1, `,"new":1`)), ReasonMissing + "+" + UnknownFields + "+" + StaffNoRight},
	}
	for i, one := range all {
		text := strings.Replace(strings.Replace(one.text, event(1), event(i+1), 1), `"seq":1,`, fmt.Sprintf(`"seq":%d,`, i+1), 1)
		equal(t, one.scenario, s.takes(t, till, text), "ok")
		equal(t, one.scenario, s.rows(t, fmt.Sprintf("select array_to_string(checks, '+') from sale.shift_event where device_seq = %d and convert_from(content, 'UTF8') = '%s'", i+1, text)), one.want)
	}
	equal(t, "PAY-03/S9 what an assistant took counts", s.rows(t, "select amount::text from sale.shift_event where kind = 'cash_out' and why is null"), "7")

	at, _ := time.Parse(time.RFC3339, "2026-08-01T10:00:00+07:00")
	for early, want := range map[time.Duration]string{5 * time.Minute: "[]", 5*time.Minute + time.Second: "[" + TimeWrong + "]"} {
		if _, row, _ := asShiftEvent(aShift[3], at.Add(-early)); fmt.Sprint(row.Checks) != want {
			t.Errorf("PAY-03/S11 %s ahead: %v, want %s", early, row.Checks, want)
		}
	}
}

func TestAShiftStays(t *testing.T) {
	s := setup(t)
	equal(t, "PAY-03/S13", s.takes(t, till, aShift[0]), "ok")
	for _, sql := range []string{"update sale.shift_event set amount = 1", "delete from sale.shift_event"} {
		if err := dbtest.Exec(t, s.pool, sql); err == nil {
			t.Errorf("PAY-03/S13 %s is done", sql)
		}
	}
	const n = "select count(*)::text from sale.shift_event"
	seen := func(who db.Actor) (out string) {
		if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) error { return r.QueryRow(ctx, n).Scan(&out) }); err != nil {
			t.Fatal(err)
		}
		return out
	}
	equal(t, "PAY-03/S13 only the shop sees it", seen(till)+" "+seen(branch), "1 0")
	if err := s.db.Write(t.Context(), branch, func(ctx context.Context, tx *db.Tx) error {
		_, err := tx.Exec(ctx, "insert into sale.shift_event (shop_id, device_id, content, why) values (1, 1, 'x', 'unreadable')")
		return err
	}); err == nil {
		t.Error("PAY-03/S13 another shop adds to it")
	}
	equal(t, "PAY-03/S13 nothing came", s.rows(t, n), "1")
}
