package sale

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/cash"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mostOpen is how many shifts the pending work tells one by one.
const mostOpen = 20

// mostToCount is of how many shifts that nobody closed or counted the server looks which device has them.
const mostToCount = 1000

var (
	errNotPassed    = problem.New(problem.Conflict, "shift_not_passed", "รอบนี้ได้รับรายการปิดแล้ว หรือยังนับและปิดที่เครื่องขายได้ จึงรับทราบแทนไม่ได้")
	errAcknowledged = problem.New(problem.Conflict, "shift_acknowledged", "มีคนรับทราบไปแล้ว")
)

// OpenShift is one of which no closing came, for the pending work. It says nothing of its cash.
type OpenShift struct {
	ID             int64
	Device, Detail string     // in Thai
	Since          *time.Time // when it was opened, by the clock of the device, or for ShiftsToCount when it was cut or should have been. Nil: not known
	Day            time.Time  // by which the list of shifts finds it
}

// OpenShifts are those of the shop of r that began before today and of which no closing came, without those that somebody acknowledged, the oldest first, and how many there are.
// passed: those that nobody can close any more, and of what was cut also that of today. Else the others, without those of ShiftsToCount.
func OpenShifts(ctx context.Context, r db.Reader, passed bool, now time.Time) (out []OpenShift, n int64, err error) {
	if err := db.PlanEachTime(ctx, r); err != nil {
		return nil, 0, err
	}
	_, today, err := daysOf(now, nil, nil)
	if err != nil {
		return nil, 0, err
	}
	ask := saledb.ListShiftsParams{Closed: new(false), Passed: &passed, Since: everyDay[0], Until: pgtype.Timestamptz{Time: today, Valid: true}, Most: mostOpen}
	if !passed {
		ask.Waiting = new(false)
		_, dues, err := cutShifts(ctx, r, now)
		if err != nil {
			return nil, 0, err
		}
		for _, one := range dues {
			ask.But = append(ask.But, one.ID)
		}
	}
	rows, devices, err := listShifts(ctx, r, ask)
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

// toCount is what a device has to count: once for all of its shifts that were cut.
type toCount struct {
	first             saledb.ListShiftsRow // that waits, or the one that is open when the server knows of none
	n                 int                  // how many wait
	at, heard         time.Time            // when the first was cut or should have been, and when the server last heard of the device
	isLate, isUnknown bool                 // the time to count is over, and whether somebody counted meanwhile only the device knows
	device            org.Device
}

// cutShifts are those of the shop of r that wait for a count, by their devices, the one that waits longest first, and those that are open though the time to cut them went by unheard.
func cutShifts(ctx context.Context, r db.Reader, now time.Time) (all []toCount, dues []saledb.ListShiftsRow, err error) {
	plan, err := cash.CutoffsOf(ctx, r)
	if err != nil {
		return nil, nil, err
	}
	if plan == nil { // after the server was restored a device may still send that it cut one
		plan = &cash.Cutoffs{ToCount: cash.DefaultToCount}
	}
	rows, devices, err := listShifts(ctx, r, saledb.ListShiftsParams{Closed: new(false), Passed: new(false), Since: everyDay[0], Until: everyDay[1], Most: mostToCount})
	if err != nil || len(rows) == 0 {
		return nil, nil, err
	}
	heard, err := org.SeenDevices(ctx, r)
	if err != nil {
		return nil, nil, err
	}
	came, err := saledb.New(r).HeardOfShifts(ctx, r.Actor().Shop)
	for _, one := range came {
		if one.At.Time.After(heard[one.DeviceID]) {
			heard[one.DeviceID] = one.At.Time
		}
	}
	of := func(row saledb.ListShiftsRow) int {
		return slices.IndexFunc(all, func(one toCount) bool { return one.first.DeviceID == row.DeviceID })
	}
	for _, row := range rows {
		if i := of(row); row.CutAt.Valid && i >= 0 {
			all[i].n++
		} else if row.CutAt.Valid {
			all = append(all, toCount{first: row, n: 1, at: row.CutAt.Time, isUnknown: plan.First(heard[row.DeviceID], now) != nil})
		}
	}
	for _, row := range rows {
		due := plan.First(heard[row.DeviceID], now)
		if row.CutAt.Valid || due == nil {
			continue
		}
		if dues = append(dues, row); of(row) < 0 {
			all = append(all, toCount{first: row, at: *due, isUnknown: true})
		}
	}
	for i := range all {
		one := &all[i]
		end := one.at.Add(plan.ToCount)
		one.heard, one.device, one.isLate = heard[one.first.DeviceID], devices[one.first.DeviceID], now.After(end)
		one.isUnknown = one.isUnknown || one.isLate && one.heard.Before(end)
	}
	return all, dues, err
}

// isOld reports whether it is long since the server heard of the device, so that people have to know when that was.
func (c *toCount) isOld(now time.Time) bool { return now.Sub(c.heard) > 5*time.Minute }

// readUnheard is readShifts, and says of those that wait what the pending work says: since when nobody here can tell whether somebody counted, or of when it is that nobody did.
func readUnheard(ctx context.Context, r db.Reader, rows []saledb.ListShiftsRow, devices map[int64]org.Device, seesCash bool, now time.Time) ([]madeShift, error) {
	all, err := readShifts(ctx, r, rows, devices, seesCash)
	if err != nil || !slices.ContainsFunc(all, func(one madeShift) bool { return !one.out.IsClosed && !one.out.IsPassed }) {
		return all, err
	}
	waits, dues, err := cutShifts(ctx, r, now)
	for i, row := range rows {
		out, isDue := &all[i].out, slices.ContainsFunc(dues, func(due saledb.ListShiftsRow) bool { return due.ID == row.ID })
		at, isWaiting := slices.IndexFunc(waits, func(one toCount) bool { return one.first.DeviceID == row.DeviceID }), row.CutAt.Valid && !out.IsClosed && !out.IsPassed
		switch {
		case at >= 0 && waits[at].isUnknown && (isDue || isWaiting):
			out.UnheardSince = &waits[at].heard
		case at >= 0 && isWaiting && waits[at].isOld(now):
			out.HeardAt = &waits[at].heard
		}
	}
	return all, err
}

// ShiftsToCount tells of each device whose cash waits for a count after a cut, the first shift of it. late: the time that the shop gives for that is over. unknown: nobody here can tell whether somebody counted, as the server did not hear of the device since.
func ShiftsToCount(ctx context.Context, r db.Reader, late, unknown bool, now time.Time) (out []OpenShift, n int64, err error) {
	if err := db.PlanEachTime(ctx, r); err != nil {
		return nil, 0, err
	}
	all, _, err := cutShifts(ctx, r, now)
	for _, one := range all {
		if one.isLate != late || one.isUnknown != unknown {
			continue
		}
		if n++; n > mostOpen {
			continue
		}
		detail := fmt.Sprintf("รอนับเงินหลังตัดยอด %d รอบ", one.n)
		if one.isOld(now) {
			detail += " ตามข่าวล่าสุดจากเครื่องเมื่อ " + shortTime(one.heard)
		}
		if one.isUnknown {
			detail = fmt.Sprintf("ยังไม่ทราบว่านับแล้วหรือยัง เซิร์ฟเวอร์ไม่ได้ข่าวจากเครื่องตั้งแต่ %s · ", shortTime(one.heard))
			if one.n > 0 {
				detail += fmt.Sprintf("ตัดยอดแล้ว %d รอบ", one.n)
			} else {
				detail += "ถึงเวลาปิดยอด"
			}
		}
		out = append(out, OpenShift{one.first.ID, fmt.Sprintf("%s (%s)", one.device.Name, one.device.Code), detail, &one.at, one.first.Began.Time.In(thai)})
	}
	return out, n, err
}

var months = [...]string{"ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."}

// shortTime is as the pages of the web app show it.
func shortTime(at time.Time) string {
	at = at.In(thai)
	return fmt.Sprintf("%d %s %d %s", at.Day(), months[at.Month()-1], at.Year()+543, at.Format("15:04"))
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
