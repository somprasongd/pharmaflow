package sale

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mostOpen is how many shifts the pending work tells one by one.
const mostOpen = 20

var (
	errNotPassed    = problem.New(problem.Conflict, "shift_not_passed", "รอบนี้ได้รับรายการปิดแล้ว หรือยังปิดที่เครื่องขายได้ จึงไม่ต้องรับทราบ")
	errAcknowledged = problem.New(problem.Conflict, "shift_acknowledged", "มีคนรับทราบไปแล้ว")
)

// OpenShift is one of which no closing came, for the pending work. It says nothing of its cash.
type OpenShift struct {
	ID             int64
	Device, Opener string     // in Thai
	Since          *time.Time // Opener opened it, by the clock of the device. Nil: not known
	Day            time.Time  // by which the list of shifts finds it
}

// OpenShifts are those of the shop of r that began before today and of which no closing came, without those that somebody acknowledged, the oldest first, and how many there are.
// passed: those that nobody can close any more. Else the others, without those that were cut: these wait for somebody to count, and nobody left them open.
func OpenShifts(ctx context.Context, r db.Reader, passed bool, now time.Time) (out []OpenShift, n int64, err error) {
	if err := db.PlanEachTime(ctx, r); err != nil {
		return nil, 0, err
	}
	_, today, err := daysOf(now, nil, nil)
	if err != nil {
		return nil, 0, err
	}
	waiting := new(false)
	if passed {
		waiting = nil
	}
	rows, devices, err := listShifts(ctx, r, saledb.ListShiftsParams{Closed: new(false), Passed: &passed, Waiting: waiting, Since: everyDay[0], Until: pgtype.Timestamptz{Time: today, Valid: true}, Most: mostOpen})
	if err != nil || len(rows) == 0 {
		return nil, 0, err
	}
	all, err := readShifts(ctx, r, rows, devices, false)
	for i, one := range all {
		var since *time.Time
		if at := one.begin; at != nil && !at.HappenedAt.Time.After(at.CreatedAt.Time.Add(fastClock)) {
			since = one.out.OpenedAt
		}
		out = append(out, OpenShift{one.out.Id, fmt.Sprintf("%s (%s)", one.out.DeviceName, one.out.DeviceCode), opener(one.out), since, rows[i].Began.Time.In(thai)})
	}
	return out, rows[0].Total, err
}

func opener(one saleapi.Shift) string {
	who := "ไม่ทราบ"
	switch {
	case slices.Contains(one.Checks, NotOpened):
		return "ยังไม่ได้รับรายการเปิดรอบ"
	case one.OpenedAtCut != nil:
		return "เปิดต่อจากการตัดยอด " + one.OpenedAtCut.In(thai).Format("15:04")
	case one.OpenedByName != nil:
		who = *one.OpenedByName
	case one.OpenedById != nil:
		who = fmt.Sprintf("ไม่ทราบชื่อ (เลข %d)", *one.OpenedById)
	}
	if one.IsByProgram != nil && *one.IsByProgram {
		return "โปรแกรมเปิดให้ตอน " + who + " รับเงิน"
	}
	return "คนเปิด: " + who
}

// DaysFrom is the part of the address of the list of shifts that shows the ones from day on, or a year of them when it cannot show more.
func DaysFrom(day, now time.Time) string {
	from := "&from=" + day.Format(time.DateOnly)
	if last := day.AddDate(0, 0, mostDays-1); last.Before(now) {
		return from + "&to=" + last.Format(time.DateOnly)
	}
	return from
}

// CountShiftsKept is how much of what came of shifts is only kept for people, and nobody acknowledged.
func CountShiftsKept(ctx context.Context, r db.Reader) (n int64, err error) {
	kept, err := saledb.New(r).KeptOfShifts(ctx, saledb.KeptOfShiftsParams{Shop: r.Actor().Shop})
	for _, one := range kept {
		n += one.N
	}
	return n, err
}

func (h handlers) AcknowledgeShift(ctx context.Context, r saleapi.AcknowledgeShiftRequestObject) (saleapi.AcknowledgeShiftResponseObject, error) {
	return saleapi.AcknowledgeShift204Response{}, h.s.acknowledge(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.Reason)
}

// acknowledge keeps that who looked at a shift that nobody can close any more, or at what is kept up to id. A closing that comes meanwhile is as one that comes later.
func (s *Service) acknowledge(ctx context.Context, who db.Actor, id int64, typed string) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ManageCash); err != nil {
			return err
		}
		reason, ok := org.Detail(&typed, 200)
		if !ok || reason == nil {
			return problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผลที่รับทราบ ไม่เกิน 200 ตัวอักษร"})
		}
		rows, _, err := listShifts(ctx, tx, saledb.ListShiftsParams{Event: &id, Since: everyDay[0], Until: everyDay[1], Most: 1})
		isShift := len(rows) > 0
		if err != nil {
			return err
		} else if isShift && rows[0].ID != id { // of another event of it
			return errNoShift
		}
		q := saledb.New(tx)
		if !isShift || rows[0].IsPassed {
			if n, err := q.AcknowledgeShift(ctx, saledb.AcknowledgeShiftParams{Shop: who.Shop, Event: id, Reason: *reason}); err != nil || n > 0 {
				return err
			}
		}
		was, err := q.ShiftAck(ctx, saledb.ShiftAckParams{Shop: who.Shop, Event: id})
		switch {
		case db.NoRow(err) && isShift:
			return errNotPassed
		case db.NoRow(err):
			return errNoShift
		case err == nil && (was.CreatedBy != who.Staff || was.Reason != *reason):
			return errAcknowledged
		}
		return err
	})
}
