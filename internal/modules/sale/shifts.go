package sale

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Why people have to look at a shift, besides the checks of its events. Nothing keeps these: what comes later may take them away.
const (
	NotOpened    = "not_opened"
	OpenedAgain  = "opened_again" // more than one opening, in whatever series
	ClosedAgain  = "closed_again"
	Overlap      = "overlap"
	BeforeOpen   = "before_open"
	AfterClose   = "after_close"
	OrderUnknown = "order_unknown" // money or a count in another series than the close
)

var errNoShift = problem.New(problem.NotFound, "not_found", "ไม่พบรอบขายนี้")

// maySeeShifts says who asks, and whether they may see what a device showed to who closed one. The contract names one right for a request, so
// this asks here.
func maySeeShifts(ctx context.Context) (who db.Actor, seesShown bool, err error) {
	c := org.CallerOf(ctx)
	if !c.May(org.Sell) && !c.May(org.ManageCash) && !c.May(org.ViewExpected) {
		return who, false, org.ErrForbidden
	}
	return c.Actor, c.May(org.ViewExpected), nil
}

func (h handlers) ListShifts(ctx context.Context, r saleapi.ListShiftsRequestObject) (saleapi.ListShiftsResponseObject, error) {
	who, _, err := maySeeShifts(ctx)
	if err != nil {
		return nil, err
	}
	out, err := h.s.shifts(ctx, who, time.Now(), r.Params)
	return saleapi.ListShifts200JSONResponse(out), err
}

func (h handlers) GetShift(ctx context.Context, r saleapi.GetShiftRequestObject) (saleapi.GetShiftResponseObject, error) {
	who, seesShown, err := maySeeShifts(ctx)
	if err != nil {
		return nil, err
	}
	out, err := h.s.shift(ctx, who, seesShown, r.Id)
	return saleapi.GetShift200JSONResponse(out), err
}

func (s *Service) shifts(ctx context.Context, who db.Actor, now time.Time, p saleapi.ListShiftsParams) (out saleapi.ShiftPage, err error) {
	first, last, err := daysOf(now, typed(p.From), typed(p.To))
	if err != nil {
		return out, err
	}
	out = saleapi.ShiftPage{Kept: []saleapi.ShiftKept{}, From: first.Format(time.DateOnly), To: last.Format(time.DateOnly)}
	ask := saledb.ListShiftsParams{Shop: who.Shop, Device: p.DeviceId, Closed: p.Closed, Most: onPage + 1,
		Since: pgtype.Timestamptz{Time: first, Valid: true}, Until: pgtype.Timestamptz{Time: last.AddDate(0, 0, 1), Valid: true}}
	if p.Page != nil {
		at := billPages.FindStringSubmatch(*p.Page)
		if at == nil {
			return out, errBadPage
		}
		micro, _ := strconv.ParseInt(at[1], 10, 64) // the pattern lets through only what fits
		ask.BeforeID, _ = strconv.ParseInt(at[2], 10, 64)
		ask.Before = pgtype.Timestamptz{Time: time.UnixMicro(micro), Valid: true}
	}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if err := db.PlanEachTime(ctx, r); err != nil {
			return err
		}
		q := saledb.New(r)
		rows, err := q.ListShifts(ctx, ask)
		if err != nil {
			return err
		}
		if len(rows) > onPage {
			rows = rows[:onPage]
			out.Next = new(fmt.Sprintf("%d.%d", rows[onPage-1].Began.Time.UnixMicro(), rows[onPage-1].ID))
		}
		if out.Shifts, _, err = readShifts(ctx, r, rows); err != nil {
			return err
		}
		kept, err := q.KeptOfShifts(ctx, saledb.KeptOfShiftsParams{Shop: who.Shop, Device: p.DeviceId})
		if err != nil {
			return err
		}
		devices, err := org.DeviceNames(ctx, r)
		for _, k := range kept {
			out.Kept = append(out.Kept, saleapi.ShiftKept{DeviceId: k.DeviceID, DeviceName: devices[k.DeviceID], Why: k.Why, Count: k.N, LastAt: k.Last.Time})
		}
		return err
	})
	return out, err
}

func (s *Service) shift(ctx context.Context, who db.Actor, seesShown bool, id int64) (out saleapi.ShiftDetails, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if err := db.PlanEachTime(ctx, r); err != nil {
			return err
		}
		rows, err := saledb.New(r).ListShifts(ctx, saledb.ListShiftsParams{Shop: who.Shop, Event: &id, Since: everyDay[0], Until: everyDay[1], Most: 1})
		if err != nil {
			return err
		} else if len(rows) == 0 {
			return errNoShift
		}
		all, events, err := readShifts(ctx, r, rows)
		if err != nil {
			return err
		}
		out = saleapi.ShiftDetails{Shift: all[0], Events: make([]saleapi.ShiftEvent, len(events[0]))}
		names := map[*int64]**string{}
		for i, e := range events[0] {
			to := &out.Events[i]
			*to = saleapi.ShiftEvent{Kind: e.Kind, At: when(e.HappenedAt), ReceivedAt: e.CreatedAt.Time, StaffId: e.StaffID, AmountSatang: e.Amount, Reason: e.Reason, Checks: e.Checks}
			if e.Kind == shiftClosed {
				if to.Reason = nil; seesShown {
					to.Shown = &saleapi.ShiftShown{ExpectedSatang: e.ShownExpected, CashSatang: e.ShownCash, Reason: e.Reason}
				}
			}
			if e.Pieces != nil {
				if err := json.Unmarshal(e.Pieces, &to.Pieces); err != nil {
					return err
				}
			}
			names[e.StaffID] = &to.StaffName
		}
		return nameEach(ctx, r, names)
	})
	return out, err
}

// readShifts makes shifts out of rows, in their order, and gives the events of each.
func readShifts(ctx context.Context, r db.Reader, rows []saledb.ListShiftsRow) ([]saleapi.Shift, [][]saledb.EventsOfShiftsRow, error) {
	ids, all, of := make([]pgtype.UUID, len(rows)), make([]saleapi.Shift, len(rows)), make([][]saledb.EventsOfShiftsRow, len(rows))
	for i, row := range rows {
		ids[i] = row.ShiftID
	}
	events, err := saledb.New(r).EventsOfShifts(ctx, saledb.EventsOfShiftsParams{Shop: r.Actor().Shop, Shifts: ids})
	if err != nil {
		return nil, nil, err
	}
	devices, err := org.DeviceNames(ctx, r)
	if err != nil {
		return nil, nil, err
	}
	names := map[*int64]**string{}
	for i, row := range rows {
		for _, e := range events {
			if e.DeviceID == row.DeviceID && e.ShiftID == row.ShiftID {
				of[i] = append(of[i], e)
			}
		}
		one := &all[i]
		*one = asShift(of[i])
		one.Id, one.DeviceId, one.DeviceName, one.BeganAt = row.ID, row.DeviceID, devices[row.DeviceID], row.Began.Time
		names[one.OpenedById], names[one.ClosedById] = &one.OpenedByName, &one.ClosedByName
	}
	return all, of, nameEach(ctx, r, names)
}

// asShift finds what opened and closed a shift among its events, and what is odd about it. The numbers of the events tell, never the order in
// which they came. A close after the opening in the same series ends it before one of which nobody can tell that.
func asShift(events []saledb.EventsOfShiftsRow) (out saleapi.Shift) {
	var begin, end *saledb.EventsOfShiftsRow
	count := map[string]int{}
	for i := range events {
		e := &events[i]
		if count[e.Kind]++; e.Kind == shiftOpened && begin == nil {
			begin = e
		}
	}
	for i := range events {
		if e := &events[i]; e.Kind == shiftClosed && (end == nil || isAfter(e, begin) && !isAfter(end, begin)) {
			end = e
		}
	}
	out.Checks = []string{}
	look := func(is bool, why string) {
		if is && !slices.Contains(out.Checks, why) {
			out.Checks = append(out.Checks, why)
		}
	}
	look(begin == nil, NotOpened)
	look(count[shiftOpened] > 1, OpenedAgain)
	look(count[shiftClosed] > 1, ClosedAgain)
	for i := range events {
		e := &events[i]
		for _, why := range e.Checks {
			look(true, why)
		}
		look(isAfter(begin, e), BeforeOpen)
		look(isAfter(e, end), AfterClose)
		look(end != nil && e.Series != end.Series && e.Kind != shiftOpened && e.Kind != shiftClosed, OrderUnknown)
		look(e.Kind == shiftOpened && (e.IsOver || isPassed(e, end)), Overlap)
	}
	if begin != nil {
		out.OpenedAt, out.OpenedById, out.IsByProgram, out.FloatSatang = when(begin.HappenedAt), begin.StaffID, begin.IsByProgram, begin.Amount
	}
	if out.IsClosed = end != nil; out.IsClosed {
		out.ClosedAt, out.ClosedById, out.CountedSatang, out.RemovedSatang = when(end.HappenedAt), end.StaffID, end.Amount, end.Removed
	}
	return out
}

// isAfter reports whether the numbers say that e came after other. Not when one of them is nil.
func isAfter(e, other *saledb.EventsOfShiftsRow) bool {
	return e != nil && other != nil && e.Series == other.Series && e.Seq > other.Seq
}

// isPassed reports whether the device opened another shift after e opened this one and before end closed it. Nil: nothing did.
func isPassed(e, end *saledb.EventsOfShiftsRow) bool {
	isElsewhere := e.NextAt.InfinityModifier == pgtype.Finite // in another series, where only the clock tells
	switch {
	case end == nil:
		return e.NextSeq > 0 || isElsewhere
	case end.Series == e.Series:
		return e.NextSeq > 0 && e.NextSeq < end.Seq
	}
	return e.NextSeq > 0 || isElsewhere && end.HappenedAt.Valid && e.NextAt.Time.Before(end.HappenedAt.Time)
}
