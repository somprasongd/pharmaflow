// Package cash looks after when a shop wants its shifts cut (PAY-08). The shifts themselves and the money that goes in and out
// belong to sale, as what a shift should have is worked out from its bills.
package cash

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/cash/internal/cashapi"
	"github.com/somprasongd/pharmaflow/internal/modules/cash/internal/cashdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type Service struct{ db *db.DB }

func New(d *db.DB) *Service { return &Service{d} }

const (
	planChanged = "cutoff_plan.changed" // its sentence is in org.Sentences, for the page of the trace
	mostTimes   = 20
)

var errChanged = problem.New(problem.Conflict, "changed", "มีคนแก้ข้อมูลนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง")

// Time is one time of the day in Thailand, on some days of the week.
type Time struct {
	Minute int16 // 1080 is 18:00
	days   int16 // as weekdays in the database
	isOn   bool
	Since  time.Time // when it was saved, or the mode changed after that. No device cuts at a time of it before this. Zero in what is to be saved
}

// Weekdays are those of it: 1 is Monday and 7 is Sunday.
func (t Time) Weekdays() []int32 {
	out := []int32{}
	for day := range int32(7) {
		if t.days&(1<<day) != 0 {
			out = append(out, day+1)
		}
	}
	return out
}

// DefaultToCount is ToCount of a shop that never said, as ReadPlan has it too.
const DefaultToCount = 30 * time.Minute

// Cutoffs are what a device has to know of the plan of its shop.
type Cutoffs struct {
	Mode    string
	Times   []Time        // only those that are on
	ToCount time.Duration // from the cut until the owner hears that nobody counted
}

// Cuts reports whether at is one of these times, and not before that time began to count. Not when the devices only remind, and nil has none.
func (c *Cutoffs) Cuts(at time.Time) bool {
	here := at.In(time.FixedZone("Asia/Bangkok", 7*60*60))
	minute, day := int16((here.Hour()*60+here.Minute())%(24*60)), int16(1)<<((here.Weekday()+6)%7)
	return c != nil && c.Mode == string(cashapi.Cut) && here.Truncate(time.Minute).Equal(at) &&
		slices.ContainsFunc(c.Times, func(t Time) bool { return t.Minute == minute && t.days&day != 0 && !at.Before(t.Since) })
}

// First is the first of these times after since and not after now, as Cuts has it. Nil: there is none.
func (c *Cutoffs) First(since, now time.Time) (first *time.Time) {
	here := since.In(time.FixedZone("Asia/Bangkok", 7*60*60))
	for day := time.Date(here.Year(), here.Month(), here.Day(), 0, 0, 0, 0, here.Location()); c != nil && first == nil && !day.After(now); day = day.AddDate(0, 0, 1) {
		for _, t := range c.Times {
			if at := day.Add(time.Duration(t.Minute) * time.Minute); at.After(since) && !at.After(now) && (first == nil || at.Before(*first)) && c.Cuts(at) {
				first = &at
			}
		}
	}
	return first
}

// CutoffsOf is nil when this shop never said when.
func CutoffsOf(ctx context.Context, r db.Reader) (*Cutoffs, error) {
	p, err := planOf(ctx, cashdb.New(r), r.Actor().Shop)
	if err != nil || p.version == 0 {
		return nil, err
	}
	return &Cutoffs{p.mode, slices.DeleteFunc(p.times, func(t Time) bool { return !t.isOn }), time.Duration(p.countMinutes) * time.Minute}, nil
}

type plan struct {
	mode         string
	countMinutes int16
	version      int32 // 0: nobody saved one yet
	times        []Time
}

func planOf(ctx context.Context, q *cashdb.Queries, shop int64) (p plan, err error) {
	rows, err := q.ReadPlan(ctx, shop)
	for _, row := range rows {
		p.mode, p.countMinutes, p.version = row.Mode, row.CountMinutes, row.Version
		if row.Minute != nil {
			p.times = append(p.times, Time{*row.Minute, *row.Weekdays, *row.IsOn, row.Since.Time})
		}
	}
	return p, err
}

// save puts a plan in the place of the one that is there. Nothing is saved when it is as that already.
func (s *Service) save(ctx context.Context, who db.Actor, in cashapi.CutoffPlan) error {
	want, err := checked(in)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ManageShop); err != nil {
			return err
		}
		q := cashdb.New(tx)
		if err := q.LockPlan(ctx, who.Shop); err != nil {
			return err
		}
		now, err := planOf(ctx, q, who.Shop)
		if err != nil {
			return err
		}
		gone, added := without(now.times, want.times), without(want.times, now.times)
		if now.mode == want.mode && now.countMinutes == want.countMinutes && len(gone)+len(added) == 0 { // also sent again, because the first answer was lost
			return nil
		} else if now.version != in.Version {
			return errChanged
		}
		if err := audit.Do(ctx, tx, planChanged, ""); err != nil {
			return err
		}
		if err := q.SavePlan(ctx, cashdb.SavePlanParams{Mode: want.mode, CountMinutes: want.countMinutes, By: who.Staff}); err != nil {
			return err
		}
		for _, t := range gone {
			if err := q.RemoveTime(ctx, cashdb.RemoveTimeParams{Shop: who.Shop, Minute: t.Minute, Weekdays: t.days}); err != nil {
				return err
			}
		}
		for _, t := range added {
			if err := q.AddTime(ctx, cashdb.AddTimeParams{Minute: t.Minute, Weekdays: t.days, IsOn: t.isOn, By: who.Staff}); err != nil {
				return err
			}
		}
		return nil
	})
}

func without(all, those []Time) (rest []Time) {
	for _, t := range all {
		if !slices.ContainsFunc(those, func(o Time) bool { return o.Minute == t.Minute && o.days == t.days && o.isOn == t.isOn }) {
			rest = append(rest, t)
		}
	}
	return rest
}

var dayNames = []string{"จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์", "อาทิตย์"}

// checked says all that is wrong, with the place of each time in the list from 1 on, as the page shows it.
func checked(in cashapi.CutoffPlan) (p plan, err error) {
	var wrong []problem.Field
	say := func(field, format string, a ...any) {
		wrong = append(wrong, problem.Field{Name: field, Message: fmt.Sprintf(format, a...)})
	}
	if !in.Mode.Valid() {
		say("mode", "เลือกตัดยอดเอง หรือเตือนอย่างเดียว")
	}
	if in.CountMinutes < 5 || in.CountMinutes > 720 {
		say("countMinutes", "ใส่จำนวนนาทีที่ค้างนับได้ เป็นจำนวนเต็ม 5 ถึง 720")
	}
	if len(in.Times) > mostTimes {
		say("times", "ตั้งได้ไม่เกิน %d ชุด", mostTimes)
		return p, problem.Wrong(wrong...)
	}
	for i, one := range in.Times {
		t, field, isRight := Time{isOn: one.IsOn}, fmt.Sprintf("times.%d.", i), len(one.Weekdays) > 0
		for _, day := range one.Weekdays {
			if day < 1 || day > 7 {
				isRight = false
				break
			}
			t.days |= 1 << (day - 1)
		}
		if !isRight {
			say(field+"weekdays", "ชุดที่ %d: เลือกวันอย่างน้อยหนึ่งวัน จันทร์ถึงอาทิตย์", i+1)
		}
		if one.Minute < 0 || one.Minute >= 24*60 {
			say(field+"minute", "ชุดที่ %d: ใส่เวลา 00:00 ถึง 23:59", i+1)
			t.days = 0
		}
		t.Minute = int16(one.Minute % (24 * 60))
		for j, before := range p.times {
			if both := (Time{days: before.days & t.days}).Weekdays(); before.Minute == t.Minute && len(both) > 0 {
				say(field+"minute", "ชุดที่ %d: เวลา %02d:%02d วัน%s ซ้ำกับชุดที่ %d", i+1, t.Minute/60, t.Minute%60, dayNames[both[0]-1], j+1)
				break
			}
		}
		p.times = append(p.times, t)
	}
	if len(wrong) > 0 {
		return p, problem.Wrong(wrong...)
	}
	p.mode, p.countMinutes = string(in.Mode), int16(in.CountMinutes%721) // it is at most 720
	return p, nil
}
