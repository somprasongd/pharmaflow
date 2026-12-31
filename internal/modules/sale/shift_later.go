package sale

import (
	"context"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Why people have to look at a shift that was counted after it was cut. As those of shifts.go, nothing keeps these.
const (
	CountedAgain   = "counted_again"    // the first one stays
	CountSkipped   = "count_skipped"    // one before it waits
	CountUnproven  = "count_unproven"   // nobody can tell what of the sum was its own
	CountNotBefore = "count_not_before" // closed with a count that left out the shift before, so nobody knows what was in the drawer at first
	CountOther     = "count_other"      // somebody counted here for one that is not there, or that nobody cut
)

type shiftKey struct {
	device int64
	shift  pgtype.UUID
}

// laterCounts is what was counted for shifts after they were cut, and how the shifts of these devices follow each other. Nil maps: nobody ever did that.
// The last shift that one count is for is the one that was cut when the shift went on in which somebody counted. It alone has the sum and the difference of all of them.
type laterCounts struct {
	all    []saledb.CountsOfCutShiftsRow
	shifts map[shiftKey]saledb.ChainOfShiftsRow
	after  map[shiftKey]shiftKey                     // the shift that went on when this one was cut
	of     map[shiftKey]*saledb.CountsOfCutShiftsRow // the first that is for this shift, by the order of the device
	in     map[shiftKey]int64                        // the count in this shift that has the sum of the one before it
	again  map[shiftKey]bool
}

func countsLater(ctx context.Context, r db.Reader, rows []saledb.ListShiftsRow) (c laterCounts, err error) {
	devices := []int64{}
	for _, row := range rows {
		if !slices.Contains(devices, row.DeviceID) {
			devices = append(devices, row.DeviceID)
		}
	}
	q, shop := saledb.New(r), r.Actor().Shop
	if c.all, err = q.CountsOfCutShifts(ctx, saledb.CountsOfCutShiftsParams{Shop: shop, Devices: devices}); err != nil || len(c.all) == 0 {
		return c, err
	}
	chain, err := q.ChainOfShifts(ctx, saledb.ChainOfShiftsParams{Shop: shop, Devices: devices})
	if err != nil {
		return c, err
	}
	c.shifts, c.after, c.of, c.in, c.again = map[shiftKey]saledb.ChainOfShiftsRow{}, map[shiftKey]shiftKey{}, map[shiftKey]*saledb.CountsOfCutShiftsRow{}, map[shiftKey]int64{}, map[shiftKey]bool{}
	for _, one := range chain {
		key := shiftKey{one.DeviceID, one.ShiftID}
		if c.shifts[key] = one; one.Before.Valid {
			c.after[shiftKey{one.DeviceID, one.Before}] = key
		}
	}
	for i := range c.all {
		one := &c.all[i]
		for _, id := range one.Settled {
			key := shiftKey{one.DeviceID, id}
			switch {
			case !c.shifts[key].IsCut:
			case c.of[key] == nil:
				c.of[key] = one
			case c.of[key] != one:
				c.again[key] = true
			}
		}
		at := shiftKey{one.DeviceID, one.ShiftID}
		if before := (shiftKey{one.DeviceID, c.shifts[at].Before}); c.of[before] == one {
			c.in[at] = one.ID
		}
	}
	// Each of them is of the whole drawer, also one that left out the shift before. Once somebody counted that one from another shift, the first count here tells its sum.
	for i := range c.all {
		one := &c.all[i]
		at := shiftKey{one.DeviceID, one.ShiftID}
		before := shiftKey{one.DeviceID, c.shifts[at].Before}
		if _, is := c.in[at]; !is && c.shifts[at].IsClosed && c.of[before] != nil {
			c.in[at], c.of[before] = one.ID, one
		}
	}
	return c, nil
}

// sumOf is the shift that has the sum and the difference of one that was counted later: itself, or the next one that has any. No chain is longer than all shifts, also when a device says one that goes round.
func (c laterCounts) sumOf(key shiftKey) (shiftKey, bool) {
	for range c.shifts {
		next, isCut := c.after[key]
		if !isCut {
			break
		}
		if _, isCounted := c.in[next]; isCounted {
			return key, true
		}
		key = next
	}
	return key, false
}

// chainTo is what may tell what should have been in the drawer at the end of a shift: this one and those before it, back to the last count that has a sum, or to the one that nothing was cut before.
func (c laterCounts) chainTo(key shiftKey) (all []shiftKey) {
	for range c.shifts {
		all = append(all, key)
		_, isCounted := c.in[key]
		if key.shift = c.shifts[key].Before; isCounted || !key.shift.Valid {
			break
		}
	}
	return all
}

// with adds to rows the shifts whose cash the sums of these need.
func (c laterCounts) with(rows []saledb.ListShiftsRow) []saledb.ListShiftsRow {
	have := map[shiftKey]bool{}
	for _, row := range rows {
		have[shiftKey{row.DeviceID, row.ShiftID}] = true
	}
	for _, row := range slices.Clone(rows) {
		key := shiftKey{row.DeviceID, row.ShiftID}
		if sum, is := c.sumOf(key); !is || sum != key {
			continue
		}
		for _, more := range append(c.chainTo(key), c.after[key]) {
			if !have[more] {
				have[more], rows = true, append(rows, saledb.ListShiftsRow{ID: c.shifts[more].ID, DeviceID: more.device, ShiftID: more.shift})
			}
		}
	}
	return rows
}

func (c laterCounts) place(key shiftKey) *saleapi.ShiftElsewhere {
	return &saleapi.ShiftElsewhere{Id: c.shifts[key].ID, CutAt: c.shifts[key].CutAt.Time}
}

// tell says of a shift who counted it later, and where the difference is. After arrange.
func (c laterCounts) tell(one *madeShift, key shiftKey) {
	out := &one.out
	look := func(is bool, why string) {
		if is {
			out.Checks = append(out.Checks, why)
		}
	}
	for i := range one.events {
		e := &one.events[i]
		if e.ID == c.in[key] && isAfter(e, one.begin) && !isAfter(e, one.end) {
			one.counted = e
		}
		if slices.ContainsFunc(e.Settled, func(id pgtype.UUID) bool { return !c.shifts[shiftKey{key.device, id}].IsCut }) && !slices.Contains(out.Checks, CountOther) {
			look(true, CountOther)
		}
	}
	if _, is := c.in[key]; is {
		out.DifferenceIn = c.place(shiftKey{key.device, c.shifts[key].Before})
		out.FloatFrom = out.DifferenceIn
	} else {
		look(one.begin != nil && one.end != nil && one.end.Settled != nil && out.FloatSatang == nil && one.counted == nil, CountNotBefore)
	}
	by := c.of[key]
	if by == nil {
		return
	}
	out.IsClosed, out.ClosedAt, out.ClosedById, out.CountedSatang, out.RemovedSatang = true, when(by.HappenedAt), nil, nil, nil
	if by.StaffID != nil {
		out.ClosedById = new(*by.StaffID) // each has its own, as the names are found by it
	}
	out.CountedInId = new(c.shifts[shiftKey{by.DeviceID, by.ShiftID}].ID)
	sum, isKnown := c.sumOf(key)
	look(c.again[key], CountedAgain)
	look(!isKnown, CountUnproven)
	switch out.DifferenceIn = nil; {
	case isKnown && sum != key:
		out.DifferenceIn = c.place(sum)
	case isKnown:
		out.CountedSatang, out.RemovedSatang = &by.Amount, by.Removed
		look(slices.ContainsFunc(c.chainTo(key), func(k shiftKey) bool { return c.of[k] == nil && c.shifts[k].IsCut && !c.shifts[k].IsClosed }), CountSkipped)
	}
}

// compare works out what was in the drawer when a shift was cut, from what was counted in the next one, and what should have been. After addCash. All is read before any of it changes.
func (c laterCounts) compare(rows []saledb.ListShiftsRow, all []madeShift) {
	places, made := map[shiftKey]*madeShift{}, map[shiftKey]*saleapi.ShiftCash{}
	for i, row := range rows {
		places[shiftKey{row.DeviceID, row.ShiftID}] = &all[i]
	}
	for key, one := range places {
		next := places[c.after[key]]
		if sum, is := c.sumOf(key); !is || sum != key || next == nil {
			continue
		}
		to := *one.out.Cash
		made[key], to.FloatSatang, to.IsFloatFromCount = &to, nil, false
		to.Unsure = slices.Clone(to.Unsure)
		for _, why := range next.out.Cash.Unsure { // what came after the count changes no sum of this one
			if next.upTo == nil || slices.Contains([]saleapi.ShiftUnsureWhy{saleapi.CashUnknown, saleapi.SeriesNotGiven, saleapi.ByTime, OpenedAgain, BeforeOpen}, why.Why) {
				addUnsure(&to, []saleapi.ShiftUnsure{why})
			}
		}
		if next.upTo != nil {
			addUnsure(&to, next.upTo.out.Cash.Unsure)
		}
		var net int64
		var first int   // the shift of what is known farthest back
		var isSaid bool // by somebody, when it was opened
		chain := c.chainTo(key)
		for i, at := range chain {
			was := places[at].out.Cash
			if at != key {
				addUnsure(&to, was.Unsure)
			}
			if was.NetSatang == nil {
				break
			}
			if net += *was.NetSatang; was.FloatSatang != nil { // the one farthest back stays, so that what was missing before a count during a shift is not lost
				_, isSum := c.in[at]
				first, to.ExpectedSatang, to.IsFloatFromCount, isSaid = i, new(*was.FloatSatang+net), was.IsFloatFromCount && !isSum, !was.IsFloatFromCount && !isSum
			}
		}
		if to.IsFloatFromCount && next.counted != nil {
			late, isKnown := next.stillIn(places[chain[first]].counted, append(chain[:first+1:first+1], c.after[key]), places)
			if *to.ExpectedSatang -= late; !isKnown {
				to.ExpectedSatang, to.IsFloatFromCount = nil, false
				if !slices.ContainsFunc(to.Unsure, func(u saleapi.ShiftUnsure) bool { return u.Why == saleapi.Missing }) {
					addUnsure(&to, []saleapi.ShiftUnsure{{Why: saleapi.Missing, Count: int64(len(next.counted.Untold))}})
				}
			}
		}
		if to.ExpectedSatang != nil {
			to.FloatSatang = new(*to.ExpectedSatang - *to.NetSatang)
		}
		if next.counted == nil || next.counted.ID != c.in[c.after[key]] {
			continue // in another series than the opening, so nobody can tell what came before it
		}
		counted := *next.out.Cash.FloatSatang
		var paid int64
		if isSaid { // the money of a return from before that was in both, and the float of the next one is without it
			paid, _ = next.stillIn(&saledb.EventsOfShiftsRow{}, append(chain[:first+1:first+1], c.after[key]), places)
			counted += paid
		}
		to.CountedSatang = &counted
		if unpaid := next.counted.Unpaid - paid; unpaid > 0 { // what was taken off
			to.UnpaidSatang = &unpaid
		}
		if to.ExpectedSatang != nil {
			to.DifferenceSatang = new(counted - *to.ExpectedSatang)
		}
	}
	for key, to := range made {
		places[key].out.Cash = to
	}
}

// stillIn is the cash of the returns that the count in this shift tells of, and that was in the one before it, which told the float and did not tell of them. Those of in are in the sums. Not known: while nobody heard the outcome of one.
func (one *madeShift) stillIn(told *saledb.EventsOfShiftsRow, in []shiftKey, places map[shiftKey]*madeShift) (cash int64, isKnown bool) {
	isTold := func(id pgtype.UUID) bool { return slices.Contains(told.Unanswered, id) }
	for i, id := range one.counted.Given {
		if !isTold(id) && !slices.ContainsFunc(in, func(at shiftKey) bool {
			return slices.ContainsFunc(places[at].back, func(b saledb.ReturnsOfShiftsRow) bool { return b.EventID == id })
		}) {
			cash += one.counted.GivenCash[i]
		}
	}
	return cash, !slices.ContainsFunc(one.counted.Untold, func(id pgtype.UUID) bool { return !isTold(id) })
}

// addUnsure adds the reasons of another shift, each once.
func addUnsure(to *saleapi.ShiftCash, more []saleapi.ShiftUnsure) {
	for _, one := range more {
		if at := slices.IndexFunc(to.Unsure, func(has saleapi.ShiftUnsure) bool { return has.Why == one.Why }); at < 0 {
			to.Unsure = append(to.Unsure, one)
		} else {
			to.Unsure[at].Count += one.Count
		}
	}
}
