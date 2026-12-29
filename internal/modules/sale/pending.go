package sale

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// mostOpen is how many shifts the pending work tells one by one.
const mostOpen = 20

// OpenShift is one of which no closing came, for the pending work. It says nothing of its cash.
type OpenShift struct {
	ID             int64
	Device, Opener string     // in Thai
	Since          *time.Time // it was opened, by the clock of the device. Nil: not known
}

// OpenShifts are those of the shop of r that began before today and of which no closing came, the oldest first, and how many there are.
// passed: those that nobody can close any more. Else the others.
func OpenShifts(ctx context.Context, r db.Reader, passed bool, now time.Time) (out []OpenShift, n int64, err error) {
	if err := db.PlanEachTime(ctx, r); err != nil {
		return nil, 0, err
	}
	_, today, err := daysOf(now, nil, nil)
	if err != nil {
		return nil, 0, err
	}
	rows, devices, err := listShifts(ctx, r, saledb.ListShiftsParams{Closed: new(false), Passed: &passed, Since: everyDay[0], Until: pgtype.Timestamptz{Time: today, Valid: true}, Most: mostOpen})
	if err != nil || len(rows) == 0 {
		return nil, 0, err
	}
	all, err := readShifts(ctx, r, rows, devices, false)
	for _, one := range all {
		since := one.out.BeganAt
		if one.begin == nil { // that is the time of something else
			since = nil
		}
		out = append(out, OpenShift{one.out.Id, fmt.Sprintf("%s (%s)", one.out.DeviceName, one.out.DeviceCode), opener(one.out), since})
	}
	return out, rows[0].Total, err
}

func opener(one saleapi.Shift) string {
	who := "ไม่ทราบ"
	switch {
	case slices.Contains(one.Checks, NotOpened):
		return "ยังไม่ได้รับรายการเปิดรอบ"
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
