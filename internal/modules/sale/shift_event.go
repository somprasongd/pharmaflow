package sale

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/cash"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	longestShiftEvent = 8000 // bytes
	mostPieces        = 20   // kinds of notes and coins
	mostPieceValue    = 100_000
	mostOfPiece       = 1_000_000
)

// What happened to the cash of a device. The database has the same ones.
const (
	shiftOpened  = "open"
	shiftCounted = "count"
	cashIn       = "cash_in"
	cashOut      = "cash_out"
	shiftClosed  = "close"
	shiftCut     = "cut"    // at a time of the shop. The next shift goes on at once
	shiftSettled = "settle" // the whole drawer was counted, for shifts that were cut before too. The database has it as a count, or a close when the shop was closed with it
	numberUnused = "unused" // the number went to a return that the server refused. In no shift when none was open
)

// Why people have to look at an event that counts. The money did move, so it is in the sums all the same. Unreadable and OtherContent are of
// what counts for nothing, and UnknownFields is here too.
const (
	TimeWrong     = "time_wrong"     // no time, or one that is still to come. Who did it was looked up as of when it came
	StaffUnknown  = "staff_unknown"  // it does not say who
	StaffNotHere  = "staff_not_here" // had no role in this shop then, or nobody has that number
	StaffClosed   = "staff_closed"
	StaffChanged  = "staff_changed"  // somebody saved the person, a role or a right since, so nobody can tell
	StaffNoRight  = "staff_no_right" // might not do this then
	ReasonMissing = "reason_missing" // of money that went in or out
	PiecesOther   = "pieces_other"   // the notes and coins do not make up what was counted
	CutOther      = "cut_other"      // the shop does not say now that its shifts are cut then. Somebody may have changed that while the device had no server

	// These four: as bySeller, of who moved cash or counted a shift that was cut. No device hears of them, and only who may see the cash of a shift does.
	StaffNotUnlocked = "staff_not_unlocked"
	StaffPINWrong    = "staff_pin_wrong"
	StaffInPause     = "staff_in_pause"
	StaffUnproven    = "staff_unproven"

	untilAllCame = "waits" // only in user_check: whoMovedCash says it
)

var seriesForm = regexp.MustCompile(`^[0-9A-Za-z]{1,20}$`)

// shiftEvent is ShiftEvents.events in openapi.yaml, which says what each field is.
type shiftEvent struct {
	EventID       string  `json:"eventId"`
	ShiftID       *string `json:"shiftId"`
	Series        *string `json:"series"`
	Seq           int64   `json:"seq"`
	Kind          string  `json:"kind"`
	At            string  `json:"at"`
	Staff         *int64  `json:"staffId"`
	Amount        *int64  `json:"amountSatang"`
	IsByProgram   *bool   `json:"isByProgram"`
	Reason        *string `json:"reason"`
	Pieces        []piece `json:"pieces"`
	Removed       *int64  `json:"removedSatang"`
	ShownExpected *int64  `json:"shownExpectedSatang"`
	ShownCash     *int64  `json:"shownCashSatang"`
	Epoch         *string `json:"epoch"`
	SetAt         *string `json:"setAt"`
	NextID        *string `json:"nextShiftId"`
	CutAt         *string `json:"cutAt"`

	Unknown []string `json:"unknownReturns"`

	Settles   []string `json:"settles"`
	IsClosing *bool    `json:"isClosing"`

	next pgtype.UUID // NextID
}

type piece struct {
	Value int64 `json:"valueSatang"`
	Qty   int64 `json:"qty"`
}

func (e shiftEvent) movesCash() bool { return e.Kind == cashIn || e.Kind == cashOut }

// isWhole reports whether e says what an event of its kind has to, and nothing of another kind.
func (e shiftEvent) isWhole() bool {
	isIn := func(n *int64, least int64) bool { return n == nil || *n >= least && *n <= mostSeq }
	settled := e.Kind == shiftSettled
	closed := e.Kind == shiftClosed || settled
	counted := e.Kind == shiftCounted || closed
	if settled != (len(e.Settles) > 0) || settled != (e.IsClosing != nil) || settled && (e.ShownExpected != nil || e.ShownCash != nil) {
		return false
	}
	least := int64(0)
	if e.movesCash() {
		least = 1
	}
	for _, p := range e.Pieces {
		if p.Value < 1 || p.Value > mostPieceValue || p.Qty < 0 || p.Qty > mostOfPiece {
			return false
		}
	}
	unused, cut := e.Kind == numberUnused, e.Kind == shiftCut
	if cut && (e.IsByProgram == nil || !*e.IsByProgram || e.Staff != nil || e.NextID == nil || e.CutAt == nil) || !cut && (e.NextID != nil || e.CutAt != nil) {
		return false
	}
	return (e.Kind == shiftOpened || (counted || e.movesCash()) && e.Amount != nil || (unused || cut) && e.Amount == nil) && (unused || e.ShiftID != nil) && isIn(e.Amount, least) &&
		e.Seq >= 1 && e.Seq <= mostSeq && (e.Series == nil || seriesForm.MatchString(*e.Series)) &&
		(e.IsByProgram == nil || cut || e.Kind == shiftOpened) && (e.Reason == nil || closed || e.movesCash()) && (e.Pieces == nil || counted) && len(e.Pieces) <= mostPieces &&
		(e.Unknown == nil || e.Kind == shiftCounted || settled) &&
		(closed || e.Removed == nil && e.ShownExpected == nil && e.ShownCash == nil) &&
		isIn(e.Removed, 0) && isIn(e.ShownExpected, -mostSeq) && isIn(e.ShownCash, -mostSeq)
}

// asShiftEvent reads what a device sent. Not read: it is no event, or leaves out what would become 0. now is when it came.
func asShiftEvent(said string, now time.Time) (e shiftEvent, row saledb.AddShiftEventParams, isRead bool) {
	if json.Unmarshal([]byte(said), &e) != nil {
		return e, row, false
	}
	again, err := json.Marshal(e)
	isAll, hasMore := compare(tree([]byte(said)), tree(again), new(bool))
	if err != nil || !isAll || !e.isWhole() || row.Event.Scan(e.EventID) != nil || e.ShiftID != nil && row.Shift.Scan(*e.ShiftID) != nil {
		return e, row, false
	}
	var isRight [2]bool
	row.Unanswered, isRight[0] = uuids(e.Unknown)
	row.Settled, isRight[1] = uuids(e.Settles)
	if isRight != [2]bool{true, true} || slices.Contains(row.Settled, row.Shift) {
		return e, row, false
	}
	row.Content, row.Series, row.Seq, row.Kind, row.Staff, row.IsByProgram = []byte(said), e.Series, &e.Seq, &e.Kind, e.Staff, e.IsByProgram
	row.Amount, row.Removed, row.Reason, row.ShownExpected, row.ShownCash = e.Amount, e.Removed, text(e.Reason), e.ShownExpected, e.ShownCash
	if e.IsClosing != nil {
		if row.Kind = new(shiftCounted); *e.IsClosing {
			row.Kind = new(shiftClosed)
		}
	}
	at, isMoment := moment(time.RFC3339, e.At)
	row.HappenedAt = pgtype.Timestamptz{Time: at, Valid: isMoment}
	if e.CutAt != nil {
		if row.CutAt.Time, row.CutAt.Valid = moment(time.RFC3339, *e.CutAt); !row.CutAt.Valid || e.next.Scan(*e.NextID) != nil || e.next == row.Shift {
			return e, row, false
		}
	}
	look := func(is bool, why string) {
		if is {
			row.Checks = append(row.Checks, why)
		}
	}
	look(!isMoment || at.After(now.Add(fastClock)) || at.Before(row.CutAt.Time), TimeWrong)
	look(e.movesCash() && (e.Reason == nil || strings.TrimSpace(*e.Reason) == ""), ReasonMissing)
	if e.Pieces != nil {
		sum := int64(0)
		for _, p := range e.Pieces {
			sum += p.Value * p.Qty
		}
		row.Pieces, _ = json.Marshal(e.Pieces) // of numbers, which cannot fail
		look(sum != *e.Amount, PiecesOther)
	}
	look(hasMore, UnknownFields)
	return e, row, true
}

func uuids(said []string) (all []pgtype.UUID, isRight bool) {
	for _, one := range said {
		var id pgtype.UUID
		if id.Scan(one) != nil {
			return nil, false
		}
		all = append(all, id)
	}
	return all, true
}

func (h handlers) SendShiftEvents(ctx context.Context, r saleapi.SendShiftEventsRequestObject) (saleapi.SendShiftEventsResponseObject, error) {
	all, err := h.s.takeShiftEvents(ctx, org.CallerOf(ctx).Actor, *cmp.Or(r.Body.Clock, new("")), r.Body.Events)
	return saleapi.SendShiftEvents200JSONResponse{Results: all}, err
}

// takeShiftEvents keeps what happened to the cash of the device of who, and says for each what became of it. Each has its own transaction, so
// one that fails takes nothing from the others. Of who only the shop and the device count: nobody has to stand there.
func (s *Service) takeShiftEvents(ctx context.Context, who db.Actor, clock string, texts []string) ([]saleapi.ShiftEventResult, error) {
	who = db.Actor{Shop: who.Shop, Device: who.Device, Job: "shift-events"}
	at, isMoment := moment(time.RFC3339, clock)
	isClockOther := clock != "" && (!isMoment || time.Since(at).Abs() > fastClock)
	all := make([]saleapi.ShiftEventResult, len(texts))
	for i, said := range texts {
		err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) (err error) {
			all[i], err = takeShiftEvent(ctx, tx, said, isClockOther, time.Now())
			return err
		})
		if _, isBusy := errors.AsType[*db.Unavailable](err); err != nil && (isBusy || ctx.Err() != nil) {
			return nil, err
		} else if err != nil {
			log.Error(ctx, "an event of a shift could not be kept", log.Err(err))
			all[i] = saleapi.NotKept
		}
	}
	return all, nil
}

func takeShiftEvent(ctx context.Context, tx *db.Tx, said string, isClockOther bool, now time.Time) (saleapi.ShiftEventResult, error) {
	if len(said) > longestShiftEvent {
		return saleapi.NotKept, nil
	}
	q, shop, device := saledb.New(tx), tx.Actor().Shop, tx.Actor().Device
	if err := q.LockDevice(ctx, saledb.LockDeviceParams{Shop: shop, Device: device}); err != nil {
		return "", err
	}
	e, row, isRead := asShiftEvent(said, now)
	if !isRead {
		return keepShiftEvent(ctx, tx, saledb.AddShiftEventParams{Content: []byte(said), Why: new(Unreadable)})
	}
	isStranger, err := e.namesStranger(ctx, tx)
	if err != nil {
		return "", err
	}
	if isStranger {
		row.Staff, e.Staff = nil, nil
		row.Checks = append(row.Checks, StaffNotHere)
	}
	before, err := q.ShiftEventBefore(ctx, saledb.ShiftEventBeforeParams{Shop: shop, Device: device, Event: row.Event, Series: row.Series, Seq: e.Seq})
	switch {
	case err == nil && bytes.Equal(before, row.Content):
		return saleapi.Ok, nil
	case err == nil:
		row.Why = new(OtherContent)
		return keepShiftEvent(ctx, tx, row)
	case !db.NoRow(err):
		return "", err
	}
	if e.Kind == shiftCut {
		return saleapi.Ok, cutShift(ctx, tx, e, row)
	}
	if !isStranger {
		why, err := lookAtStaff(ctx, tx, e, row.HappenedAt, now)
		if err != nil {
			return "", err
		}
		if why != "" {
			row.Checks = append(row.Checks, why)
		}
		if (e.movesCash() || e.Kind == shiftSettled) && why != StaffNotHere {
			by, err := whoSold(ctx, tx, Bill{Seller: e.Staff, SoldAt: e.At}, SoldWith{*cmp.Or(e.Epoch, new("")), *cmp.Or(e.SetAt, new(""))}, saledb.AddSentParams{Event: row.Event, Series: row.Series, Seq: row.Seq}, isClockOther)
			if err != nil {
				return "", err
			}
			switch {
			case by.isWaiting:
				row.UserCheck = new(untilAllCame)
			case by.isUnsure: // no other reason of this event says that
				row.UserCheck = new(StaffUnproven)
			case by.why != "":
				row.UserCheck = new(ofStaff(by))
			}
		}
	}
	return saleapi.Ok, addShiftEvent(ctx, q, row)
}

func ofStaff(by proof) string { return "staff_" + strings.TrimPrefix(by.why, "seller_") }

// whoMovedCash is why the unlocks of the device do not say that it was the person of e, or nothing, by all that came until now.
func whoMovedCash(ctx context.Context, r db.Reader, e saledb.EventsOfShiftsRow) (string, error) {
	if *e.UserCheck != untilAllCame {
		return *e.UserCheck, nil
	}
	use := org.Use{Device: e.DeviceID, Staff: *e.StaffID, Series: &e.Series, Seq: e.Seq, At: e.HappenedAt.Time, Slack: fastClock}
	is, err := org.WhoUsed(ctx, r, use)
	if err != nil {
		return "", err
	}
	by, err := byNow(ctx, r, use, is)
	if err != nil || by.why == "" {
		return "", err
	}
	return ofStaff(by), nil
}

// cutShift keeps that the device cut a shift and went on with the next, of which nobody knows what was in the drawer. Whatever is wrong with the time, the numbers tell what is in which.
func cutShift(ctx context.Context, tx *db.Tx, e shiftEvent, row saledb.AddShiftEventParams) error {
	next := row
	next.Shift, next.Kind, next.Checks = e.next, new(shiftOpened), nil
	plan, err := cash.CutoffsOf(ctx, tx)
	if err != nil {
		return err
	}
	if !plan.Cuts(row.CutAt.Time) {
		row.Checks = append(row.Checks, CutOther)
	}
	if err := addShiftEvent(ctx, saledb.New(tx), row); err != nil {
		return err
	}
	return addShiftEvent(ctx, saledb.New(tx), next)
}

// namesStranger reports whether the number of who did it is of somebody else since the server was restored, as with a bill.
func (e shiftEvent) namesStranger(ctx context.Context, r db.Reader) (bool, error) {
	if e.Epoch == nil || e.Staff == nil {
		return false, nil
	}
	before, err := SoldWith{*e.Epoch, *cmp.Or(e.SetAt, new(""))}.before(ctx, r)
	if err != nil || before == nil {
		return false, err
	}
	others, err := org.NotAddedBy(ctx, r, []int64{*e.Staff}, *before)
	return len(others) > 0, err
}

func addShiftEvent(ctx context.Context, q *saledb.Queries, row saledb.AddShiftEventParams) error {
	if row.Checks == nil {
		row.Checks = []string{}
	}
	return q.AddShiftEvent(ctx, row)
}

// keepShiftEvent keeps for people what counts for nothing. After LockDevice.
func keepShiftEvent(ctx context.Context, tx *db.Tx, row saledb.AddShiftEventParams) (saleapi.ShiftEventResult, error) {
	q := saledb.New(tx)
	have, err := q.ShiftEventsKept(ctx, saledb.ShiftEventsKeptParams{Shop: tx.Actor().Shop, Device: tx.Actor().Device, Content: row.Content})
	switch {
	case err != nil:
		return "", err
	case have.IsThere:
		return saleapi.Kept, nil
	case have.Kept >= mostKept:
		return saleapi.NotKept, nil
	}
	return saleapi.Kept, addShiftEvent(ctx, q, row)
}

// lookAtStaff says why somebody has to look at who did e, or nothing. Whoever sells may open, count and close (docs/design/03 section 3).
func lookAtStaff(ctx context.Context, r db.Reader, e shiftEvent, at pgtype.Timestamptz, now time.Time) (string, error) {
	if e.Staff == nil {
		return StaffUnknown, nil
	}
	if !at.Valid || at.Time.After(now) {
		at.Time = now
	}
	people, err := org.PeopleAt(ctx, r, at.Time, []int64{*e.Staff})
	if err != nil {
		return "", err
	}
	switch was := people[*e.Staff]; {
	case was.Standing == org.NotHere:
		return StaffNotHere, nil
	case was.Standing == org.Closed:
		return StaffClosed, nil
	case was.Standing == org.NobodyKnows:
		return StaffChanged, nil
	case e.Kind == numberUnused:
		if !was.May(org.Refund) {
			return StaffNoRight, nil
		}
	case e.Kind == labelsPrinted: // of who may only move cash too
		if !was.May(org.Sell) {
			return StaffNoRight, nil
		}
	case !was.May(org.ManageCash) && (e.movesCash() || !was.May(org.Sell)):
		return StaffNoRight, nil
	}
	return "", nil
}
