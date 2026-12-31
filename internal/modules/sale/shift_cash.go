package sale

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// madeShift is a shift and what it was made of.
type madeShift struct {
	out                 saleapi.Shift
	events              []saledb.EventsOfShiftsRow
	begin, end, counted *saledb.EventsOfShiftsRow // counted: the first count while it was open, or the one for the shifts that were cut before it. Nil: there is none
	bills               saledb.BillsOfShiftsRow
	back                []saledb.ReturnsOfShiftsRow
	upTo                *madeShift // only what its numbers up to counted leave unsure. Nil: nobody counted
	isElsewhere         bool       // the numbers of the series that it was opened in do not prove that nothing is missing
}

// mostCash is the most that one event can say went in or out, 10,000 million baht, as for a bill in sale.cash_of. So no sum of them is too large.
const mostCash = 1_000_000_000_000

// addCash works out the cash of these shifts, for who may see it. Nothing of it is kept, because a bill may come late.
func addCash(ctx context.Context, r db.Reader, all []madeShift) error {
	q, shop := saledb.New(r), r.Actor().Shop
	asks, in, places, begins := saledb.BillsOfShiftsParams{Shop: shop}, org.Spans{}, []*madeShift{}, []int64{}
	for i := range all {
		one := &all[i]
		one.out.Cash = &saleapi.ShiftCash{Unsure: []saleapi.ShiftUnsure{}}
		if one.begin == nil {
			continue
		}
		counted, until := int64(0), one.begin.NextSeq
		if one.counted != nil {
			counted = one.counted.ID
		}
		if isAfter(one.end, one.begin) {
			until = one.end.Seq
		}
		for _, e := range one.events {
			if e.Kind == shiftOpened {
				asks.Openings, asks.Places, asks.Counts = append(asks.Openings, e.ID), append(asks.Places, int64(i)), append(asks.Counts, counted)
			}
		}
		in.Devices, in.Series, in.Seqs, in.Untils = append(in.Devices, one.begin.DeviceID), append(in.Series, one.begin.Series), append(in.Seqs, one.begin.Seq), append(in.Untils, until)
		places, begins = append(places, one), append(begins, one.begin.ID)
		if one.counted != nil && one.counted.Settled != nil {
			one.upTo = &madeShift{out: saleapi.Shift{Cash: &saleapi.ShiftCash{}}}
			in.Devices, in.Series, in.Seqs, in.Untils = append(in.Devices, one.begin.DeviceID), append(in.Series, one.begin.Series), append(in.Seqs, one.begin.Seq), append(in.Untils, one.counted.Seq)
			places, begins = append(places, one.upTo), append(begins, one.begin.ID)
		}
	}
	bills, err := q.BillsOfShifts(ctx, asks)
	if err != nil {
		return err
	}
	for _, b := range bills {
		all[b.Place].bills = b
	}
	back, err := q.ReturnsOfShifts(ctx, saledb.ReturnsOfShiftsParams(asks))
	if err != nil {
		return err
	}
	for _, b := range back {
		all[b.Place].back = append(all[b.Place].back, b)
	}
	at, others, err := org.EventNumbers(ctx, r, in)
	if err != nil {
		return err
	}
	numbers, err := q.NumbersOfShifts(ctx, saledb.NumbersOfShiftsParams{Shop: shop, Devices: in.Devices, Series: in.Series, Seqs: in.Seqs, Untils: in.Untils, Begins: begins, OtherAts: at, Others: others})
	if err != nil {
		return err
	}
	for i, n := range numbers {
		places[i].unsure(n.Missing > 0, saleapi.Missing, n.Missing)
		places[i].unsure(n.Unread > 0, saleapi.Unread, n.Unread)
		places[i].unsure(n.Clashes > 0, saleapi.Clash, n.Clashes)
		places[i].isElsewhere = n.IsElsewhere
	}
	for i := range all {
		all[i].addUp()
	}
	return nil
}

// unsure says why the sums may still change or be wrong, and of how many things.
func (one *madeShift) unsure(is bool, why saleapi.ShiftUnsureWhy, n int64) {
	if is {
		one.out.Cash.Unsure = append(one.out.Cash.Unsure, saleapi.ShiftUnsure{Why: why, Count: n})
	}
}

// givenBack is what went back, and the last return in it and the last of which nobody can tell all of the money.
type givenBack struct {
	to            *saleapi.ShiftReturns
	last, unknown int64
}

// add adds one way that money of a return went back. The rows of a return come one after the other. method "": there was no money, or isUnknown.
func (g *givenBack) add(id int64, method string, satang int64, isUnknown bool) {
	if g.to == nil {
		g.to = &saleapi.ShiftReturns{Paid: []saleapi.ShiftReturnPaid{}}
	}
	to := g.to
	if id != g.last {
		g.last = id
		to.Count++
	}
	if isUnknown {
		if id != g.unknown {
			g.unknown, to.UnknownCount = id, new(orZero(to.UnknownCount)+1)
		}
		return
	}
	if method == "" {
		return
	}
	at := slices.IndexFunc(to.Paid, func(p saleapi.ShiftReturnPaid) bool { return string(p.Method) == method })
	if at < 0 {
		at, to.Paid = len(to.Paid), append(to.Paid, saleapi.ShiftReturnPaid{Method: saleapi.BillPayMethod(method)})
	}
	to.Paid[at].AmountSatang += satang
}

func orZero(n *int64) int64 {
	if n == nil {
		return 0
	}
	return *n
}

// giveBack adds what went back, and says how much of it was cash, in all and before the count, and how many returns do not say how much was cash, are of a series that is not of the
// device, or are here by the time only.
func (one *madeShift) giveBack() (cash, before, unknown, notGiven, byTime int64) {
	all, last := givenBack{}, int64(0)
	for _, b := range one.back {
		if b.ReturnID != all.last {
			notGiven, byTime = notGiven+oneIf(!b.IsGiven), byTime+oneIf(b.IsByTime)
		}
		if b.IsCashUnknown && b.ReturnID != last {
			last, unknown = b.ReturnID, unknown+1
		}
		if all.add(b.ReturnID, b.Method, b.Amount, b.IsUnknown); b.Method == inCash {
			cash, before = cash+b.Amount, before+b.Amount*oneIf(b.IsBefore)
		}
	}
	one.out.Cash.Returns = all.to
	return cash, before, unknown, notGiven, byTime
}

func oneIf(is bool) int64 {
	if is {
		return 1
	}
	return 0
}

// addUp adds what was in the drawer, the cash of the bills, and what went in and out until it was closed. Nothing that is not known counts as 0.
func (one *madeShift) addUp() {
	begin, end, bills, to := one.begin, one.end, one.bills, one.out.Cash
	back, before, unknown, notGiven, byTime := one.giveBack()
	before, notGiven, byTime = bills.CashBefore-before, bills.NotGiven+notGiven, bills.ByTime+byTime // before: until somebody counted
	unknown += bills.Unknown
	for i := range one.events {
		e := &one.events[i]
		if !e.IsGiven {
			notGiven++
		}
		one.isElsewhere = one.isElsewhere || begin != nil && e.Series != begin.Series
		amount := e.Amount
		if e.Kind == shiftCounted { // for shifts that were cut before: taken out after that, so it went out of this one
			amount = e.Removed
		}
		if e.Kind != cashIn && e.Kind != cashOut && e.Kind != shiftCounted || amount == nil || isAfter(e, end) {
			continue
		}
		moved := *amount
		if moved > mostCash {
			unknown++
			continue
		}
		if e.Kind == cashIn {
			to.InSatang += moved
		} else {
			to.OutSatang, moved = to.OutSatang+moved, -moved
		}
		if isAfter(one.counted, e) {
			before += moved
		}
	}
	one.unsure(unknown > 0, saleapi.CashUnknown, unknown)
	one.unsure(notGiven > 0, saleapi.SeriesNotGiven, notGiven)
	one.unsure(byTime > 0 || one.isElsewhere, saleapi.ByTime, byTime)
	for _, why := range []string{NotOpened, OpenedAgain, ClosedAgain, Overlap, BeforeOpen, AfterClose, OrderUnknown} {
		one.unsure(slices.Contains(one.out.Checks, why), saleapi.ShiftUnsureWhy(why), 0)
	}
	isCounted := end != nil && end.Kind == shiftClosed // what somebody counts after a cut has the cash of the next shift in it too
	if isCounted {
		to.ShownExpectedSatang, to.ShownCashSatang = end.ShownExpected, end.ShownCash
	}
	if isCounted && end.Unpaid > 0 {
		to.UnpaidSatang = &end.Unpaid
	}
	if begin == nil {
		return
	}
	net := bills.Cash - back + to.InSatang - to.OutSatang
	to.BillCount, to.BillsSatang, to.NetSatang, to.FloatSatang = &bills.Bills, &bills.Cash, &net, begin.Amount
	if begin.Amount == nil && one.counted != nil {
		to.FloatSatang, to.IsFloatFromCount = new(*one.counted.Amount-one.counted.Unpaid-before), true
	}
	if to.FloatSatang == nil {
		return
	}
	to.ExpectedSatang = new(*to.FloatSatang + net)
	if isCounted {
		to.DifferenceSatang = new(*end.Amount - end.Unpaid - *to.ExpectedSatang)
	}
}
