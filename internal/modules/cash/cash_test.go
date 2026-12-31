package cash

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/cash/internal/cashapi"
	"github.com/somprasongd/pharmaflow/internal/modules/cash/internal/cashdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Everybody is made up. Shops 1 and 2 belong to one legal entity, and 1 owns both. 2 owns shop 2.
const people = `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'); insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two');
	insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'), (1, 'สมมติ สาขาสอง');
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (2, 1, 'owner'), (2, 2, 'owner')`

var owner, elsewhere = db.Actor{Shop: 1, Staff: 1}, db.Actor{Shop: 2, Staff: 2}

func setup(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	d := dbtest.New(t)
	if err := dbtest.Exec(t, d.Owner, people); err != nil {
		t.Fatal(err)
	}
	return New(db.New(d.App)), d.Owner
}

func at(minute int32, isOn bool, weekdays ...int32) cashapi.CutoffTime {
	return cashapi.CutoffTime{Minute: minute, Weekdays: weekdays, IsOn: isOn}
}

func planWith(version int32, times ...cashapi.CutoffTime) cashapi.CutoffPlan {
	return cashapi.CutoffPlan{Mode: "cut", CountMinutes: 30, Times: times, Version: version}
}

// read is the plan of a shop as who gets it.
func read(t *testing.T, s *Service, who db.Actor, shop int64) (p plan) {
	t.Helper()
	if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) (err error) {
		p, err = planOf(ctx, cashdb.New(r), shop)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return p
}

// shows is that without since when.
func shows(t *testing.T, s *Service, who db.Actor, shop int64) string {
	t.Helper()
	p := read(t, s, who, shop)
	out := fmt.Sprintf("%d %s %d", p.version, p.mode, p.countMinutes)
	for _, one := range p.times {
		out += fmt.Sprint(" ", one.Minute, one.Weekdays(), one.isOn)
	}
	return out
}

func equal(t *testing.T, scenario, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s: got %s, want %s", scenario, got, want)
	}
}

// said is the code of a refusal with its fields.
func said(err error) string {
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok {
		return fmt.Sprint(err)
	}
	out := p.Code
	for _, f := range p.Fields {
		out += "|" + f.Name + " " + f.Message
	}
	return out
}

func saved(t *testing.T, s *Service, scenario string, who db.Actor, in cashapi.CutoffPlan) {
	t.Helper()
	if err := s.save(t.Context(), who, in); err != nil {
		t.Fatalf("%s: %s", scenario, said(err))
	}
}

func TestPlan(t *testing.T) {
	s, _ := setup(t)
	equal(t, "PAY-08/S1", shows(t, s, owner, 1), "0 cut 30")
	saved(t, s, "PAY-08/S2", owner, planWith(0, at(1290, true, 7, 6, 6), at(1439, false, 1), at(0, true, 1, 2, 3, 4, 5, 6, 7)))
	equal(t, "PAY-08/S2 by the hour", shows(t, s, owner, 1), "1 cut 30 0 [1 2 3 4 5 6 7] true 1290 [6 7] true 1439 [1] false")
	next := planWith(1, at(0, false, 1, 2, 3, 4, 5, 6, 7), at(1290, true, 6, 7))
	next.Mode, next.CountMinutes = "remind", 720
	saved(t, s, "PAY-08/S2", owner, next)
	equal(t, "PAY-08/S2 the one that was not sent is gone", shows(t, s, owner, 1), "2 remind 720 0 [1 2 3 4 5 6 7] false 1290 [6 7] true")
	equal(t, "PAY-08/S9 the other shop", shows(t, s, elsewhere, 2), "0 cut 30")
	saved(t, s, "PAY-08/S9", elsewhere, planWith(0, at(600, true, 1)))
	equal(t, "PAY-08/S9 this shop after the other saved", shows(t, s, owner, 1), "2 remind 720 0 [1 2 3 4 5 6 7] false 1290 [6 7] true")
	equal(t, "PAY-08/S9 this shop, asked for from the other", shows(t, s, elsewhere, 1), "0 cut 30")
	if err := dbtest.Write(t, s.db, elsewhere, func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "update cash.cutoff_plan set count_minutes = 5; delete from cash.shift_cutoff")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "PAY-08/S9 after the server changed all that it can", shows(t, s, owner, 1)+"|"+shows(t, s, elsewhere, 2), "2 remind 720 0 [1 2 3 4 5 6 7] false 1290 [6 7] true|1 cut 5")
}

func TestWrongPlan(t *testing.T) {
	s, pool := setup(t)
	saved(t, s, "PAY-08/S3", owner, planWith(0, at(1080, true, 1)))
	many := make([]cashapi.CutoffTime, 21)
	for i := range many {
		many[i] = at(int32(i), true, 1)
	}
	for _, c := range []struct {
		scenario string
		in       cashapi.CutoffPlan
		want     string
	}{
		{"PAY-08/S3 mode and minutes", cashapi.CutoffPlan{Mode: "close", CountMinutes: 4, Version: 1}, "invalid|mode เลือกตัดยอดเอง หรือเตือนอย่างเดียว|countMinutes ใส่จำนวนนาทีที่ค้างนับได้ เป็นจำนวนเต็ม 5 ถึง 720"},
		{"PAY-08/S3 more than fits in a smaller number", cashapi.CutoffPlan{Mode: "cut", CountMinutes: 65536 + 30, Version: 1}, "invalid|countMinutes ใส่จำนวนนาทีที่ค้างนับได้ เป็นจำนวนเต็ม 5 ถึง 720"},
		{"PAY-08/S3 times", planWith(1, at(0, true, 1), at(1440, true, 1), at(-1, true, 1), at(65536, true, 1)), "invalid|times.1.minute ชุดที่ 2: ใส่เวลา 00:00 ถึง 23:59|times.2.minute ชุดที่ 3: ใส่เวลา 00:00 ถึง 23:59|times.3.minute ชุดที่ 4: ใส่เวลา 00:00 ถึง 23:59"},
		{"PAY-08/S3 days", planWith(1, at(5, true), at(5, true, 0), at(5, true, 8), at(5, true, 1, 1000)), "invalid|times.0.weekdays ชุดที่ 1: เลือกวันอย่างน้อยหนึ่งวัน จันทร์ถึงอาทิตย์|times.1.weekdays ชุดที่ 2: เลือกวันอย่างน้อยหนึ่งวัน จันทร์ถึงอาทิตย์|times.2.weekdays ชุดที่ 3: เลือกวันอย่างน้อยหนึ่งวัน จันทร์ถึงอาทิตย์|times.3.weekdays ชุดที่ 4: เลือกวันอย่างน้อยหนึ่งวัน จันทร์ถึงอาทิตย์"},
		{"PAY-08/S3 too many", planWith(1, many...), "invalid|times ตั้งได้ไม่เกิน 20 ชุด"},
		{"PAY-08/S4 twice", planWith(1, at(1085, false, 1, 3, 7), at(1080, true, 3), at(1085, true, 2, 7)), "invalid|times.2.minute ชุดที่ 3: เวลา 18:05 วันอาทิตย์ ซ้ำกับชุดที่ 1"},
	} {
		equal(t, c.scenario, said(s.save(t.Context(), owner, c.in)), c.want)
	}
	equal(t, "PAY-08/S3 nothing changed", shows(t, s, owner, 1), "1 cut 30 1080 [1] true")
	saved(t, s, "PAY-08/S4 on other days", owner, planWith(1, at(1080, true, 1), at(1080, false, 2, 3)))
	saved(t, s, "PAY-08/S3 as many as fit", owner, planWith(2, many[:20]...))
	const add = "insert into cash.shift_cutoff (shop_id, minute, weekdays, is_on, created_by) "
	for sql, want := range map[string]string{
		"update cash.cutoff_plan set mode = 'close'":                                               "cutoff_plan_mode_check",
		"update cash.cutoff_plan set count_minutes = 4":                                            "cutoff_plan_count_minutes_check",
		"update cash.cutoff_plan set count_minutes = 721":                                          "cutoff_plan_count_minutes_check",
		"update cash.shift_cutoff set minute = -1 where minute = 0":                                "shift_cutoff_minute_check",
		"update cash.shift_cutoff set minute = 1440 where minute = 0":                              "shift_cutoff_minute_check",
		"update cash.shift_cutoff set weekdays = 0":                                                "shift_cutoff_weekdays_check",
		"update cash.shift_cutoff set weekdays = 128":                                              "shift_cutoff_weekdays_check",
		add + "values (1, 100, 1, true, 1)":                                                        "shift_cutoff_fits",
		add + "values (2, 100, 1, true, 1)":                                                        "shift_cutoff_shop_id_fkey",
		"delete from cash.shift_cutoff; " + add + "values (1, 9, 3, false, 1), (1, 9, 6, true, 1)": "shift_cutoff_fits",
	} {
		equal(t, "PAY-08/S5 "+sql, db.Violated(dbtest.Exec(t, pool, sql)), want)
	}
}

func TestTwoPeopleSaveAPlan(t *testing.T) {
	s, pool := setup(t)
	mine := planWith(0, at(1080, true, 1))
	equal(t, "PAY-08/S6 at once, and the first of the shop", said(dbtest.Meanwhile(t, pool, "select pg_advisory_xact_lock(hashtextextended('cash.cutoff_plan', 1)); insert into cash.cutoff_plan (shop_id, mode, count_minutes, updated_by) values (1, 'remind', 60, 1)", func() error { return s.save(t.Context(), owner, mine) })), "changed")
	equal(t, "PAY-08/S6 what the first one saved", shows(t, s, owner, 1), "1 remind 60")
	mine.Version = 1
	saved(t, s, "PAY-08/S6", owner, mine)
	const entries = "select count(*)::text from platform.audit_log"
	before := dbtest.Rows(t, pool, entries)
	saved(t, s, "PAY-08/S6 sent again", owner, mine)
	equal(t, "PAY-08/S6 sent again", shows(t, s, owner, 1)+" "+dbtest.Rows(t, pool, entries), "2 cut 30 1080 [1] true "+before)
	equal(t, "PAY-08/S6 later", said(s.save(t.Context(), owner, planWith(1, at(1081, true, 1)))), "changed")
	equal(t, "PAY-08/S6", shows(t, s, owner, 1), "2 cut 30 1080 [1] true")
}

func TestSinceWhenATimeHolds(t *testing.T) {
	s, pool := setup(t)
	version, last := int32(0), map[int16]time.Time{}
	six, off, ten := at(1080, true, 1, 2), at(600, false, 1), at(1320, true, 1)
	for _, step := range []struct {
		name    string
		minutes int32
		mode    cashapi.CutoffMode
		times   []cashapi.CutoffTime
		stays   []int16 // those that hold since as long as before
	}{
		{"the first", 30, "cut", []cashapi.CutoffTime{six, off}, nil},
		{"nothing", 30, "cut", []cashapi.CutoffTime{off, at(1080, true, 2, 1)}, []int16{1080, 600}},
		{"only the minutes to count", 45, "cut", []cashapi.CutoffTime{six, off}, []int16{1080, 600}},
		{"one more", 45, "cut", []cashapi.CutoffTime{six, off, ten}, []int16{1080, 600}},
		{"one less", 45, "cut", []cashapi.CutoffTime{six, ten}, []int16{1080, 1320}},
		{"the mode", 45, "remind", []cashapi.CutoffTime{six, ten}, nil},
		{"the hour", 45, "remind", []cashapi.CutoffTime{at(1081, true, 1, 2), ten}, []int16{1320}},
		{"other days, in two", 45, "remind", []cashapi.CutoffTime{at(1081, true, 1), at(1081, true, 3), ten}, []int16{1320}},
		{"off", 45, "remind", []cashapi.CutoffTime{at(1081, false, 1, 3), ten}, []int16{1320}},
		{"on", 45, "remind", []cashapi.CutoffTime{at(1081, true, 1, 3), ten}, []int16{1320}},
	} {
		start, now := dbtest.Rows(t, pool, "select clock_timestamp()::text"), map[int16]time.Time{}
		saved(t, s, "PAY-08/S7 "+step.name, owner, cashapi.CutoffPlan{Mode: step.mode, CountMinutes: step.minutes, Times: step.times, Version: version})
		for _, one := range read(t, s, owner, 1).times {
			now[one.Minute] = one.Since
			isNew := dbtest.Rows(t, pool, "select ($1::text::timestamptz between $2::text::timestamptz and clock_timestamp())::text", one.Since.Format(time.RFC3339Nano), start) == "true"
			if stays := slices.Contains(step.stays, one.Minute); isNew == stays || stays && !one.Since.Equal(last[one.Minute]) {
				t.Errorf("PAY-08/S7 %s: %d from %s to %s", step.name, one.Minute, last[one.Minute], one.Since)
			}
		}
		if last = now; step.name != "nothing" {
			version++
		}
	}
}

func TestWhoSavesAPlan(t *testing.T) {
	s, pool := setup(t)
	equal(t, "PAY-08/S8 PAY-08/S9 an owner of another shop", said(s.save(t.Context(), db.Actor{Shop: 1, Staff: 2}, planWith(0, at(1, true, 1)))), "forbidden")
	if err := dbtest.Exec(t, pool, "insert into org.staff_shop (shop_id, staff_id, role) values (1, 2, 'owner')"); err != nil {
		t.Fatal(err)
	}
	equal(t, "PAY-08/S8 who lost the right on the way", said(dbtest.Meanwhile(t, pool, "select from org.staff where id = 1 for update; update org.staff_shop set role = 'assistant' where shop_id = 1 and staff_id = 1", func() error {
		return s.save(t.Context(), owner, planWith(0, at(1, true, 1)))
	})), "forbidden")
	for staff, want := range map[int64]string{1: "forbidden", 2: "<nil>", 3: "signed_out"} { // the guard let them in before
		_, err := handlers{s}.GetCutoffPlan(org.WithCaller(t.Context(), org.Caller{Session: org.Session{Actor: db.Actor{Shop: 1, Staff: staff}}}), cashapi.GetCutoffPlanRequestObject{})
		equal(t, fmt.Sprint("PAY-08/S8 reads, ", staff), said(err), want)
	}
	equal(t, "PAY-08/S8 plans", dbtest.Rows(t, pool, "select count(*)::text from cash.cutoff_plan"), "0")
}

func TestTheFirstTimeSince(t *testing.T) {
	on := func(when string) time.Time {
		at, err := time.Parse("2006-01-02 15:04:05-07", when+"+07")
		if err != nil {
			t.Fatal(err)
		}
		return at
	}
	const saturday, all = 1 << 5, 127
	six, night := Time{Minute: 1080, days: all, Since: on("2026-01-01 00:00:00")}, Time{Minute: 5, days: saturday, Since: on("2026-01-01 00:00:00")}
	late := six
	late.Since = on("2026-08-03 18:00:01")
	for _, one := range []struct{ name, mode, since, now, want string }{
		{"the time itself, now", "cut", "2026-08-01 17:59:59", "2026-08-01 18:00:00", "2026-08-01 18:00:00"},
		{"not yet", "cut", "2026-08-01 17:00:00", "2026-08-01 17:59:59", ""},
		{"it was then", "cut", "2026-08-01 18:00:00", "2026-08-02 17:00:00", ""},
		{"the first of several", "cut", "2026-08-01 18:00:00", "2026-08-05 09:00:00", "2026-08-02 18:00:00"},
		{"just after midnight, on that day of the week only", "cut", "2026-07-31 18:30:00", "2026-08-01 09:00:00", "2026-08-01 00:05:00"},
		{"two on one day", "cut", "2026-07-31 18:30:00", "2026-08-01 19:00:00", "2026-08-01 00:05:00"},
		{"only to remind", "remind", "2026-08-01 17:00:00", "2026-08-05 09:00:00", ""},
	} {
		for _, times := range [][]Time{{six, night}, {night, six}} {
			got := ""
			if at := (&Cutoffs{Mode: one.mode, Times: times}).First(on(one.since).UTC(), on(one.now).UTC()); at != nil {
				got = at.Format(time.DateTime)
			}
			equal(t, "PAY-08/S113 "+one.name, got, one.want)
		}
	}
	if at := (&Cutoffs{Mode: "cut", Times: []Time{late}}).First(time.Time{}.AddDate(2025, 0, 0), on("2026-08-05 09:00:00")); at == nil || !at.Equal(on("2026-08-04 18:00:00")) {
		t.Errorf("PAY-08/S113 a time that was saved later: %s", at)
	}
	if at := (*Cutoffs)(nil).First(on("2026-08-01 17:00:00"), on("2026-08-05 09:00:00")); at != nil {
		t.Errorf("PAY-08/S111 a shop without times: %s", at)
	}
}
