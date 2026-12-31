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

// maySeeShifts says who asks, and whether they may see the cash of one and what a device showed to who closed it. The contract names one right for a request, so
// this asks here.
func maySeeShifts(ctx context.Context) (who db.Actor, seesCash bool, err error) {
	c := org.CallerOf(ctx)
	if !c.May(org.Sell) && !c.May(org.ManageCash) && !c.May(org.ViewExpected) {
		return who, false, org.ErrForbidden
	}
	return c.Actor, c.May(org.ViewExpected), nil
}

func (h handlers) ListShifts(ctx context.Context, r saleapi.ListShiftsRequestObject) (saleapi.ListShiftsResponseObject, error) {
	who, seesCash, err := maySeeShifts(ctx)
	if err != nil {
		return nil, err
	}
	out, err := h.s.shifts(ctx, who, seesCash, time.Now(), r.Params)
	return saleapi.ListShifts200JSONResponse(out), err
}

func (h handlers) GetShift(ctx context.Context, r saleapi.GetShiftRequestObject) (saleapi.GetShiftResponseObject, error) {
	who, seesCash, err := maySeeShifts(ctx)
	if err != nil {
		return nil, err
	}
	out, err := h.s.shift(ctx, who, seesCash, r.Id)
	return saleapi.GetShift200JSONResponse(out), err
}

func (s *Service) shifts(ctx context.Context, who db.Actor, seesCash bool, now time.Time, p saleapi.ListShiftsParams) (out saleapi.ShiftPage, err error) {
	first, last, err := daysOf(now, typed(p.From), typed(p.To))
	if err != nil {
		return out, err
	}
	out = saleapi.ShiftPage{Shifts: []saleapi.Shift{}, Kept: []saleapi.ShiftKept{}, From: first.Format(time.DateOnly), To: last.Format(time.DateOnly)}
	ask := saledb.ListShiftsParams{Device: p.DeviceId, Closed: p.Closed, Waiting: p.Waiting, Most: onPage + 1,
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
		rows, devices, err := listShifts(ctx, r, ask)
		if err != nil {
			return err
		}
		if len(rows) > onPage {
			rows = rows[:onPage]
			out.Next = new(fmt.Sprintf("%d.%d", rows[onPage-1].Began.Time.UnixMicro(), rows[onPage-1].ID))
		}
		all, err := readUnheard(ctx, r, rows, devices, seesCash, now)
		if err != nil {
			return err
		}
		for _, one := range all {
			out.Shifts = append(out.Shifts, one.out)
		}
		if seesCash && p.Page == nil { // once is enough, as it reads the bills of all these days
			o, err := q.BillsOutside(ctx, saledb.BillsOutsideParams{Shop: who.Shop, Device: p.DeviceId, Since: ask.Since, Until: ask.Until})
			if err != nil {
				return err
			}
			out.Outside = &saleapi.ShiftOutside{BillCount: o.Bills, UnknownCount: o.Unknown, CashSatang: o.Cash}
			back, err := q.ReturnsOutside(ctx, saledb.ReturnsOutsideParams{Shop: who.Shop, Device: p.DeviceId, Since: ask.Since, Until: ask.Until})
			if err != nil {
				return err
			}
			all := givenBack{}
			for _, b := range back {
				all.add(b.ReturnID, b.Method, b.Amount, b.IsUnknown)
			}
			out.Outside.Returns = all.to
		}
		kept, err := q.KeptOfShifts(ctx, saledb.KeptOfShiftsParams{Shop: who.Shop, Device: p.DeviceId})
		for _, k := range kept {
			at := devices[k.DeviceID]
			out.Kept = append(out.Kept, saleapi.ShiftKept{DeviceId: k.DeviceID, DeviceName: at.Name, DeviceCode: at.Code, Why: k.Why, Count: k.N, LastAt: k.Last.Time, LastId: k.LastID})
		}
		return err
	})
	return out, err
}

func (s *Service) shift(ctx context.Context, who db.Actor, seesCash bool, id int64) (out saleapi.ShiftDetails, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		if err := db.PlanEachTime(ctx, r); err != nil {
			return err
		}
		rows, devices, err := listShifts(ctx, r, saledb.ListShiftsParams{Event: &id, Since: everyDay[0], Until: everyDay[1], Most: 1})
		if err != nil {
			return err
		} else if len(rows) == 0 {
			return errNoShift
		}
		all, err := readUnheard(ctx, r, rows, devices, seesCash, time.Now())
		if err != nil {
			return err
		}
		out = saleapi.ShiftDetails{Shift: all[0].out, Events: make([]saleapi.ShiftEvent, len(all[0].events))}
		names := map[*int64]**string{}
		for i, e := range all[0].events {
			to := &out.Events[i]
			*to = saleapi.ShiftEvent{Kind: e.Kind, At: when(e.HappenedAt), ReceivedAt: e.CreatedAt.Time, StaffId: e.StaffID, AmountSatang: e.Amount, Reason: e.Reason, Checks: e.Checks, CutAt: when(e.CutAt)}
			if e.Kind == shiftClosed {
				if to.Reason = nil; seesCash {
					to.Shown = &saleapi.ShiftShown{ExpectedSatang: e.ShownExpected, CashSatang: e.ShownCash, Reason: e.Reason}
				}
			}
			if e.Settled != nil {
				to.Kind, to.IsClosing, to.RemovedSatang, to.Shown = shiftSettled, new(e.Kind == shiftClosed), e.Removed, nil
				if to.Reason = nil; seesCash {
					to.Reason = e.Reason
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

// listShifts is the query with the shop and the devices of r.
func listShifts(ctx context.Context, r db.Reader, ask saledb.ListShiftsParams) ([]saledb.ListShiftsRow, map[int64]org.Device, error) {
	devices, err := org.Devices(ctx, r)
	if err != nil {
		return nil, nil, err
	}
	ask.Shop, ask.Revoked, ask.But = r.Actor().Shop, []int64{}, append([]int64{}, ask.But...)
	for id, one := range devices {
		if one.IsRevoked {
			ask.Revoked = append(ask.Revoked, id)
		}
	}
	rows, err := saledb.New(r).ListShifts(ctx, ask)
	return rows, devices, err
}

// readShifts makes shifts out of rows, in their order.
func readShifts(ctx context.Context, r db.Reader, rows []saledb.ListShiftsRow, devices map[int64]org.Device, seesCash bool) ([]madeShift, error) {
	later, err := countsLater(ctx, r, rows)
	if err != nil {
		return nil, err
	}
	asked := len(rows)
	if seesCash {
		rows = later.with(rows)
	}
	ids, all := make([]pgtype.UUID, len(rows)), make([]madeShift, len(rows))
	for i, row := range rows {
		ids[i] = row.ShiftID
	}
	events, err := saledb.New(r).EventsOfShifts(ctx, saledb.EventsOfShiftsParams{Shop: r.Actor().Shop, Shifts: ids})
	if err != nil {
		return nil, err
	}
	names := map[*int64]**string{}
	for i, row := range rows {
		for _, e := range events {
			if e.DeviceID == row.DeviceID && e.ShiftID == row.ShiftID {
				if seesCash && e.UserCheck != nil { // nobody else hears of what the unlocks say
					why, err := whoMovedCash(ctx, r, e)
					if err != nil {
						return nil, err
					}
					if why != "" {
						e.Checks = append(e.Checks, why)
					}
				}
				all[i].events = append(all[i].events, e)
			}
		}
		all[i].arrange()
		later.tell(&all[i], shiftKey{row.DeviceID, row.ShiftID})
		one := &all[i].out
		at := devices[row.DeviceID]
		one.Id, one.DeviceId, one.DeviceName, one.DeviceCode, one.BeganAt, one.IsPassed = row.ID, row.DeviceID, at.Name, at.Code, when(row.ByClock), row.IsPassed
		if row.AckBy != nil {
			one.Acknowledged = &saleapi.ShiftAck{At: row.AckAt.Time, ById: *row.AckBy}
			if names[row.AckBy] = &one.Acknowledged.ByName; seesCash {
				one.Acknowledged.Reason = row.AckReason
			}
		}
		names[one.OpenedById], names[one.ClosedById] = &one.OpenedByName, &one.ClosedByName
	}
	if seesCash {
		if err := addCash(ctx, r, all); err != nil {
			return nil, err
		}
		later.compare(rows, all)
	}
	return all[:asked], nameEach(ctx, r, names)
}

// arrange finds what opened and what closed or cut a shift among its events, and what is odd about it. The numbers of the events tell, never the order in
// which they came. A close after the opening in the same series ends it before one of which nobody can tell that.
func (one *madeShift) arrange() {
	var begin, end, closed *saledb.EventsOfShiftsRow // end: closed, or what cut it before that
	events, out, count := one.events, &one.out, map[string]int{}
	for i := range events {
		e := &events[i]
		if count[e.Kind]++; e.Kind == shiftOpened && begin == nil {
			begin = e
		}
	}
	for i := range events {
		e := &events[i]
		isFirst := func(than *saledb.EventsOfShiftsRow) bool {
			return than == nil || isAfter(e, begin) && !isAfter(than, begin)
		}
		if e.Kind == shiftClosed && isFirst(closed) {
			closed = e
		}
		if (e.Kind == shiftClosed || e.Kind == shiftCut) && isFirst(end) {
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
	look(count[shiftClosed]+count[shiftCut] > 1, ClosedAgain)
	for i := range events {
		e := &events[i]
		if e.Kind == shiftCut && begin != nil && !slices.Contains(e.Checks, CutOther) &&
			(begin.CutAt.Valid && e.CutAt.Time.Before(begin.CutAt.Time) || !begin.CutAt.Valid && begin.HappenedAt.Valid && e.CutAt.Time.Before(begin.HappenedAt.Time.Add(-fastClock))) {
			e.Checks = append(e.Checks, CutOther) // no shift is cut before it began
		}
		for _, why := range e.Checks {
			look(true, why)
		}
		look(isAfter(begin, e), BeforeOpen)
		look(isAfter(e, end), AfterClose)
		if (e.Kind == shiftCounted || e.Settled != nil) && one.counted == nil && isAfter(e, begin) && !isAfter(e, end) {
			one.counted = e
		}
		look(end != nil && e.Series != end.Series && !slices.Contains([]string{shiftOpened, shiftClosed, shiftCut, numberUnused}, e.Kind), OrderUnknown)
		look(e.Kind == shiftOpened && (e.IsOver || isPassed(e, end)), Overlap)
	}
	if begin != nil {
		out.OpenedAt, out.OpenedById, out.IsByProgram, out.FloatSatang = when(begin.HappenedAt), begin.StaffID, begin.IsByProgram, begin.Amount
		out.OpenedAtCut = when(begin.CutAt)
	}
	if end != nil && end.Kind == shiftCut {
		out.CutAt = when(end.CutAt)
	}
	if out.IsClosed = closed != nil; out.IsClosed {
		out.ClosedAt, out.ClosedById, out.CountedSatang, out.RemovedSatang = when(closed.HappenedAt), closed.StaffID, closed.Amount, closed.Removed
	}
	one.begin, one.end = begin, end
}

// isAfter reports whether the numbers say that e came after other. Not when one of them is nil.
func isAfter(e, other *saledb.EventsOfShiftsRow) bool {
	return e != nil && other != nil && e.Series == other.Series && e.Seq > other.Seq
}

// isPassed reports whether the device opened another shift after e opened this one and before end closed it. Nil: nothing did.
func isPassed(e, end *saledb.EventsOfShiftsRow) bool {
	isGiven, isElsewhere := len(e.NextGiven) > 0, e.NextAt.InfinityModifier == pgtype.Finite // in another series: a later one of the server, or where only the clock tells
	switch {
	case end == nil:
		return e.NextSeq > 0 || isGiven || isElsewhere
	case end.Series == e.Series:
		return e.NextSeq > 0 && e.NextSeq < end.Seq
	case isGiven && end.SeriesN > 0 && slices.Compare(e.NextGiven, []int64{end.SeriesN, end.Seq}) < 0:
		return true
	}
	next := e.NextAt
	if end.SeriesN == 0 { // no place among the others, so only the clock tells what came before it
		next = e.NextAny
	}
	return e.NextSeq > 0 || next.InfinityModifier == pgtype.Finite && end.HappenedAt.Valid && next.Time.Before(end.HappenedAt.Time)
}
