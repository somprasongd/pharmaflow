package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// at gives an event another time.
func at(when, text string) string {
	from := strings.Index(text, `"at":"`) + len(`"at":"`)
	return text[:from] + when + text[from+strings.Index(text[from:], `"`):]
}

// openShifts is what the pending work tells of who's shop on the first of October: those that can be closed, then those that cannot.
func (s shop) openShifts(t *testing.T, who db.Actor) string {
	t.Helper()
	kinds := []string{}
	for _, passed := range []bool{false, true} {
		if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
			all, n, err := OpenShifts(ctx, r, passed, october)
			said := []string{fmt.Sprint(n)}
			for _, one := range all {
				since := "?"
				if one.Since != nil {
					since = one.Since.In(thai).Format("2006-01-02 15:04")
				}
				said = append(said, one.Device+" "+since+" "+one.Opener)
			}
			kinds = append(kinds, strings.Join(said, ", "))
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	return strings.Join(kinds, " | ")
}

func TestOpenShifts(t *testing.T) {
	s := setup(t)
	open := func(n, seq int, when string) string {
		return at(when, ofShift(n, seq, "open", `,"amountSatang":98765`))
	}
	closed := func(n, seq int) string { return ofShift(n, seq, "close", `,"amountSatang":1`) }
	const old, yesterday, last, midnight = "2026-01-02T09:00:00+07:00", "2026-09-30T09:00:00+07:00", "2026-09-30T23:59:59+07:00", "2026-10-01T00:00:00+07:00"
	const oldA, oldB = "หน้าร้าน (A) 2026-01-02 09:00 คนเปิด: สมมติ เจ้าของ", "หลังร้าน (B) 2026-01-02 09:00 คนเปิด: สมมติ เจ้าของ"
	for _, one := range []struct {
		scenario      string
		first, second []string // of devices 1 and 2
		want          string
	}{
		{"PAY-03/S116 of today", []string{open(1, 1, midnight)}, nil, "0 | 0"},
		{"PAY-03/S116 of yesterday, a second before today", []string{open(1, 1, last)}, nil, "1, หน้าร้าน (A) 2026-09-30 23:59 คนเปิด: สมมติ เจ้าของ | 0"},
		{"PAY-03/S116 older than 90 days", []string{open(1, 1, old)}, nil, "1, " + oldA + " | 0"},
		{"PAY-03/S116 closed", []string{open(1, 1, old), closed(1, 2)}, nil, "0 | 0"},
		{"PAY-03/S116 PAY-03/S118 nobody opened it", []string{at(old, ofShift(1, 2, "cash_in", `,"amountSatang":5,"reason":"x"`))}, nil, "1, หน้าร้าน (A) ? ยังไม่ได้รับรายการเปิดรอบ | 0"},
		{"PAY-03/S117 another one today", []string{open(1, 1, old), open(2, 2, midnight)}, nil, "0 | 1, " + oldA},
		{"PAY-03/S117 another one in another series", []string{open(1, 1, old), fromSeries("A2", open(2, 2, yesterday))}, nil, "1, หน้าร้าน (A) 2026-09-30 09:00 คนเปิด: สมมติ เจ้าของ | 1, " + oldA},
		{"PAY-03/S117 another one that is closed", []string{open(1, 1, old), open(2, 2, yesterday), closed(2, 3)}, nil, "0 | 1, " + oldA},
		{"PAY-03/S117 another one before it", []string{open(2, 1, old), closed(2, 2), open(1, 3, old)}, nil, "1, " + oldA + " | 0"},
		{"PAY-03/S117 another one of another device", []string{open(1, 1, old)}, []string{open(2, 2, yesterday), closed(2, 3)}, "1, " + oldA + " | 0"},
		{"PAY-03/S118 the oldest first", []string{open(1, 1, yesterday)}, []string{open(2, 1, old)}, "2, " + oldB + ", หน้าร้าน (A) 2026-09-30 09:00 คนเปิด: สมมติ เจ้าของ | 0"},
		{"PAY-03/S118 by the program", []string{at(old, ofShift(1, 1, "open", `,"isByProgram":true`))}, nil, "1, หน้าร้าน (A) 2026-01-02 09:00 โปรแกรมเปิดให้ตอน สมมติ เจ้าของ รับเงิน | 0"},
		{"PAY-03/S118 nobody knows that person", []string{strings.Replace(open(1, 1, old), `"staffId":1`, `"staffId":99`, 1)}, nil, "1, หน้าร้าน (A) 2026-01-02 09:00 คนเปิด: ไม่ทราบชื่อ (เลข 99) | 0"},
	} {
		s.run(t, "truncate sale.shift_event cascade")
		s.takes(t, till, one.first...)
		s.takes(t, second, one.second...)
		equal(t, one.scenario, s.openShifts(t, till), one.want)
		equal(t, "PAY-03/S119 "+one.scenario, s.openShifts(t, branch), "0 | 0")
	}

	s.run(t, "truncate sale.shift_event cascade; insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, created_at) select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), 1, 'open', '2026-08-01Z'")
	equal(t, "PAY-03/S118 PAY-03/S121 neither who nor when", s.openShifts(t, till), "1, หน้าร้าน (A) ? คนเปิด: ไม่ทราบ | 0")
	page := s.shiftPage(t, saleapi.ListShiftsParams{From: new("2026-08-01"), To: new("2026-08-01")})
	if len(page.Shifts) != 1 || page.Shifts[0].BeganAt != nil || page.Shifts[0].DeviceCode != "A" {
		t.Errorf("PAY-03/S121 one with only the time when it came: %s", body(page.Shifts))
	}

	s.run(t, "truncate sale.shift_event cascade; insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, happened_at) select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), n, 'open', '2026-08-01Z'::timestamptz + n * interval '1 minute' from generate_series(1, 26) n")
	got := s.openShifts(t, till)
	if _, passed, _ := strings.Cut(got, " | "); !strings.HasPrefix(passed, "25, หน้าร้าน (A) 2026-08-01 07:01 ") || strings.Count(passed, "หน้าร้าน") != mostOpen {
		t.Errorf("PAY-03/S118 more than are told: %s", got)
	}

	// 1 opened the first one and nobody knows who opened the next, in a series that the server gave later.
	s.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store, epoch) values (1, 1, 2, 'A2', gen_random_uuid(), 'made up')")
	for what, times := range map[string]string{
		"both right": "'2026-08-01Z', '2026-08-02Z'", "the first one ahead": "'2030-01-01Z', '2026-08-02Z'", "the next one back": "'2026-08-01Z', '2020-01-01Z'",
		"the first without a time": "null, '2026-08-02Z'", "the next without a time": "'2026-08-01Z', null",
	} {
		s.run(t, `truncate sale.shift_event cascade; insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, series, device_seq, kind, created_at, staff_id, happened_at)
			select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), (array['A', 'A2'])[n], 9 - n, 'open', '2026-08-03Z', (array[1, null])[n], (array[`+times+`]::timestamptz[])[n] from generate_series(1, 2) n`)
		can, passed, _ := strings.Cut(s.openShifts(t, till), " | ")
		if !strings.HasPrefix(can, "1, ") || !strings.HasSuffix(can, "คนเปิด: ไม่ทราบ") || !strings.HasPrefix(passed, "1, ") || !strings.HasSuffix(passed, "คนเปิด: สมมติ เจ้าของ") {
			t.Errorf("PAY-03/S117 the next one in a later series, the clock: %s: %s | %s", what, can, passed)
		}
	}

	s.run(t, "truncate sale.shift_event cascade")
	s.takes(t, till, open(1, 1, old))
	s.run(t, "update org.device set revoked_at = now(), revoked_by = 1, revoked_reason = 'x' where id = 1")
	equal(t, "PAY-03/S117 the device was revoked", s.openShifts(t, till), "0 | 1, "+oldA)
}
