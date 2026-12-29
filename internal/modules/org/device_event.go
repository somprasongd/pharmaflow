package org

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	longestEvent = 2000 // bytes
	mostOther    = 100  // of one device that wait for people. A device cannot fill the disk with them
	mostSeq      = 1<<53 - 1
	sealedSize   = sealPoint + 6 + 16 // the PIN, and what shows that nobody changed it
)

// PINResult is what the server found out about a PIN that a device sealed. The texts are in org.device_event.
type PINResult string

const (
	PINRight   PINResult = "right"
	PINWrong   PINResult = "wrong"
	PINOld     PINResult = "old"     // the one of before this person changed it. It counts as wrong, like everywhere
	PINUnknown PINResult = "unknown" // nobody can tell
	PINWaiting PINResult = "waiting" // not looked at yet
)

const (
	screenLocked = "lock"
	screenOpened = "opened"   // with the server, which looked at the PIN then
	leftDuty     = "off_duty" // with no PIN: it only takes something away
)

// aroundUnlock is how far the clock of a device may be from the one of the server when it tells of an unlock.
const aroundUnlock = 5 * time.Minute

// deviceEvent is DeviceEvents.events in openapi.yaml, which says what each field is.
type deviceEvent struct {
	EventID   string
	Series    *string
	Seq       int64
	Kind      string
	At        time.Time
	StaffID   int64
	KeyID     string
	SealedPIN []byte
	// ContentHash is only of an approval: SHA-256 of what was approved.
	ContentHash []byte
}

var (
	seriesForm = regexp.MustCompile(`^[0-9A-Za-z]{1,20}$`)
	// What people see of a text that is no event: only these, and each too short for a sealed PIN, in whatever way that was written.
	knownField = regexp.MustCompile(`(?i)"(?:eventId|series|seq|kind|at|staffId|keyId)"\s*:\s*(?:"(?:[^"\\]|\\.){0,40}"|-?\d{1,19}|null)`)
)

// whole reports whether e says everything that an event of its kind has.
func (e deviceEvent) whole() bool {
	if !uuidForm.MatchString(e.EventID) || e.Series != nil && !seriesForm.MatchString(*e.Series) || e.Seq < 1 || e.Seq > mostSeq || e.At.IsZero() {
		return false
	}
	if e.Kind == screenLocked || e.Kind == screenOpened || e.Kind == leftDuty {
		return (e.StaffID > 0) == (e.Kind != screenLocked) && e.StaffID >= 0 && e.KeyID == "" && e.SealedPIN == nil && e.ContentHash == nil
	}
	isApproval := e.Kind == string(SealApprove)
	return (isApproval || e.Kind == string(SealUnlock) || e.Kind == string(SealDuty)) && isApproval == (e.ContentHash != nil) && e.sealedFor(0).whole() &&
		e.StaffID > 0 && uuidForm.MatchString(e.KeyID) && len(e.SealedPIN) == sealedSize
}

// sealedFor is what the PIN of e has to be sealed for. The device seals an approval before it knows its number.
func (e deviceEvent) sealedFor(device int64) SealedFor {
	f := SealedFor{Kind: SealKind(e.Kind), Device: device, Event: e.EventID, Content: e.ContentHash}
	if f.Kind != SealApprove {
		f.Seq = &e.Seq
	}
	return f
}

// takeEvents keeps what a device did with its screen, what people approved on it and who went on or off duty, and says for each what became of it. Each has its own transaction,
// so one that fails takes nothing from the others. Of at only the shop and the device count: nobody has to stand there.
func (s *Service) takeEvents(ctx context.Context, at Session, texts []string) ([]orgapi.DeviceEventResult, error) {
	all := []orgapi.DeviceEventResult{}
	for _, text := range texts {
		one, err := s.takeEvent(ctx, at, text)
		_, isBusy := errors.AsType[*db.Unavailable](err)
		if isBusy || errors.Is(err, errBusy) || errors.Is(err, errSignedOut) || errors.Is(err, errOfRevoked) || ctx.Err() != nil {
			return nil, err
		} else if err != nil {
			log.Error(ctx, "an event of a device could not be kept", log.Err(err))
			one = orgapi.NotKept
		}
		all = append(all, one)
	}
	return all, nil
}

func (s *Service) takeEvent(ctx context.Context, at Session, text string) (out orgapi.DeviceEventResult, err error) {
	if len(text) > longestEvent {
		return orgapi.NotKept, nil
	}
	e := deviceEvent{Series: new("")} // which is wrong, and stays when the text does not say a series. A null takes it away
	isRead := json.Unmarshal([]byte(text), &e) == nil && e.whole()
	free, err := s.inside.take(ctx)
	if err != nil {
		return "", err
	}
	defer free()
	who := db.Actor{Shop: at.Shop, Device: at.Device, Job: "device-events"}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		if err := q.LockDeviceEvents(ctx, who.Device); err != nil {
			return err
		}
		if err := q.LockPeople(ctx, []int64{e.StaffID}); err != nil {
			return err
		}
		if _, err := q.LockSession(ctx, at.id); db.NoRow(err) { // as in try: whoever revokes the device hears of every PIN that was right there
			if err := MustNotBeRevoked(ctx, tx); err != nil {
				return err
			}
			return errSignedOut
		} else if err != nil {
			return err
		}
		if !isRead {
			out, err = keepOther(ctx, tx, "unreadable", text)
			return err
		}
		row := orgdb.AddEventParams{Event: e.EventID, Series: e.Series, Seq: e.Seq, Kind: e.Kind, At: pgtype.Timestamptz{Time: e.At, Valid: true}, Staff: e.StaffID, Content: digest(text), Approved: e.ContentHash}
		before, err := q.EventBefore(ctx, orgdb.EventBeforeParams{Device: who.Device, Event: e.EventID, Series: e.Series, Seq: e.Seq})
		switch {
		case err == nil && bytes.Equal(before.Content, row.Content):
			out = heard(before.Kind, PINResult(before.Result), before.InPause)
			return nil
		case err == nil:
			out, err = keepOther(ctx, tx, "other_content", text)
			return err
		case !db.NoRow(err):
			return err
		}
		switch e.Kind {
		case screenLocked, leftDuty:
		case screenOpened:
			if err := findUnlock(ctx, q, who.Device, &row); err != nil {
				return err
			}
		default:
			if err := s.checkEvent(ctx, tx, e, &row); err != nil {
				return err
			}
			if e.Kind == string(SealDuty) { // now, as what somebody was is forgotten when they are saved again
				if row.DutyWhy, err = whyNoDuty(ctx, tx, e.StaffID, e.At); err != nil {
					return err
				}
			}
		}
		out = heard(e.Kind, PINResult(row.Result), row.InPause)
		return q.AddEvent(ctx, row)
	})
	return out, err
}

// findUnlock looks for the unlock that an event tells of. Nobody believes the device without one, and it does not hear that.
func findUnlock(ctx context.Context, q *orgdb.Queries, device int64, row *orgdb.AddEventParams) error {
	at := func(d time.Duration) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: row.At.Time.Add(d), Valid: true}
	}
	id, err := q.UnlockToTell(ctx, orgdb.UnlockToTellParams{Device: device, Staff: row.Staff, At: at(0), Since: at(-aroundUnlock), Until: at(aroundUnlock)})
	if db.NoRow(err) {
		row.Result = string(PINUnknown)
		return nil
	}
	row.Result, row.Unlock = string(PINRight), &id
	return err
}

// checkEvent looks at the PIN of an unlock, an approval or a duty, or lets it wait while its person is paused. Whoever does not work here has no PIN here, and no
// device hears that they are paused. After LockPeople with that person, so of PINs that
// arrive together each one sees the count that the one before it left.
func (s *Service) checkEvent(ctx context.Context, tx *db.Tx, e deviceEvent, row *orgdb.AddEventParams) error {
	if has, err := orgdb.New(tx).HasPin(ctx, e.StaffID); err != nil || !has {
		row.Result = string(PINUnknown)
		return err
	}
	paused, err := pausedPIN(ctx, tx, e.StaffID)
	if err != nil {
		return err
	}
	if paused != nil {
		row.Result, row.InPause, row.Key, row.Sealed = string(PINWaiting), true, &e.KeyID, e.SealedPIN
		return nil
	}
	is, err := sealedPIN(ctx, tx, e)
	row.Result = string(is)
	if err != nil || is == PINUnknown {
		return err
	}
	try := orgdb.AddPinTryParams{Staff: e.StaffID, Device: tx.Actor().Device, Source: byUnlock, Result: "wrong"} // also for a duty: the list of sources has none for it
	if e.Kind == string(SealApprove) {
		try.Source = byApprove
	}
	if is == PINRight {
		try.Result = "right"
	}
	return orgdb.New(tx).AddPinTry(ctx, try)
}

// sealedPIN compares the PIN of an event with those of its person. In a slot, and it counts nothing.
func sealedPIN(ctx context.Context, tx *db.Tx, e deviceEvent) (PINResult, error) {
	pins, err := orgdb.New(tx).PinsOf(ctx, e.StaffID)
	if err != nil {
		return "", err
	}
	if len(pins) == 0 { // they do not work here any more, or never did
		return PINUnknown, nil
	}
	pin, how, err := OpenPIN(ctx, tx, e.KeyID, e.SealedPIN, e.sealedFor(tx.Actor().Device))
	if err != nil { // a damaged key stays damaged. After an error of the database nothing more works in tx, so that one is not lost
		log.Error(ctx, "a sealed PIN could not be opened", log.Err(err))
	}
	switch how {
	case SealNoKey:
		return PINUnknown, nil
	case SealWrong:
		return PINWrong, nil
	}
	if matches(pins[0].Hash, pin) {
		return PINRight, nil
	}
	for _, p := range pins[1:] {
		if p.Hint == hintOf(p.HintSalt, pin) && matches(p.Hash, pin) {
			return PINOld, nil
		}
	}
	return PINWrong, nil
}

// heard is what a device hears of an event. Of a PIN that came in a pause always the same, or it could be used to guess without an end.
func heard(kind string, is PINResult, inPause bool) orgapi.DeviceEventResult {
	switch {
	case inPause:
		return orgapi.Later
	case kind == screenLocked || kind == screenOpened || kind == leftDuty || is == PINRight:
		return orgapi.Ok
	case is == PINUnknown:
		return orgapi.CannotCheck
	}
	return orgapi.EnterPin
}

// keepOther keeps for people what is no event, or not the one that the device sent first. A PIN in it is not looked at, and not kept.
// But whose it was: they typed it on this device.
func keepOther(ctx context.Context, tx *db.Tx, why, text string) (orgapi.DeviceEventResult, error) {
	body := "{" + strings.Join(knownField.FindAllString(text, -1), ",") + "}"
	var e deviceEvent
	_ = json.Unmarshal([]byte(body), &e) // what is wrong in it leaves the rest
	isKept, err := orgdb.New(tx).AddOtherEvent(ctx, orgdb.AddOtherEventParams{Device: tx.Actor().Device, Why: why, Staff: e.StaffID, Content: digest(text), Body: []byte(body), Most: mostOther})
	if err != nil || !isKept {
		return orgapi.NotKept, err
	}
	return orgapi.Kept, nil
}

// CheckWaitingPINs looks at the PINs that came while their person was paused, of everybody whose pause is over. It counts none of them, so
// nobody can see in the count which ones were right.
func (s *Service) CheckWaitingPINs(ctx context.Context) error {
	var all []orgdb.PinsWaitingRow
	if err := s.db.Unscoped(ctx, "org.waiting_pins", func(ctx context.Context, tx *db.Tx) (err error) {
		all, err = orgdb.New(tx).PinsWaiting(ctx)
		return err
	}); err != nil {
		return err
	}
	var failed []error // one that fails does not keep the next one waiting
	isPaused := map[int64]bool{}
	for _, one := range all {
		if isPaused[one.StaffID] {
			continue
		}
		if ctx.Err() != nil {
			break
		}
		paused, err := s.checkWaiting(ctx, one)
		isPaused[one.StaffID] = paused
		failed = append(failed, err)
	}
	return errors.Join(append(failed, ctx.Err())...)
}

func (s *Service) checkWaiting(ctx context.Context, one orgdb.PinsWaitingRow) (isPaused bool, err error) {
	free, err := s.inside.take(ctx)
	if err != nil {
		return false, err
	}
	defer free()
	err = s.db.Write(ctx, db.Actor{Shop: one.ShopID, Device: one.DeviceID, Job: "org.waiting_pins"}, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		if err := q.LockPeople(ctx, []int64{one.StaffID}); err != nil {
			return err
		}
		paused, err := pausedPIN(ctx, tx, one.StaffID)
		if isPaused = paused != nil; isPaused || err != nil {
			return err
		}
		e, err := q.WaitingEvent(ctx, one.ID)
		if db.NoRow(err) {
			return nil
		} else if err != nil {
			return err
		}
		is, err := sealedPIN(ctx, tx, deviceEvent{EventID: e.Event, Seq: e.DeviceSeq, Kind: e.Kind, StaffID: one.StaffID, KeyID: e.Key, SealedPIN: e.SealedPin, ContentHash: e.ApprovedHash})
		if err != nil {
			return err
		}
		return q.EventChecked(ctx, orgdb.EventCheckedParams{ID: one.ID, Result: string(is)})
	})
	return isPaused, err
}

// Screen is what a device last did with its screen, as it numbered that.
type Screen struct {
	Event    string
	Seq      int64 // its number in the series that was asked for
	IsLocked bool
	Staff    int64     // who unlocked it, as the device said. 0 when it is locked, or when the device told of an unlock that the server does not know
	At       time.Time // by the clock of the device
	PIN      PINResult // "" when it is locked
	Unlock   int64     // the one with the server that it is. 0: another kind
	InPause  bool      // the PIN came while this person was paused, so what was done with it is for people to look at, even when it is right
}

// ScreenBefore is what a device last did with its screen before the thing that has this device_seq in this series. False: nothing that the
// server has. Never tell a device what PIN is: heard says what it may know.
func ScreenBefore(ctx context.Context, r db.Reader, device int64, series *string, seq int64) (last Screen, ok bool, err error) {
	e, err := orgdb.New(r).ScreenBefore(ctx, orgdb.ScreenBeforeParams{Device: device, Series: series, Seq: seq})
	if db.NoRow(err) {
		return last, false, nil
	}
	return screenOf(e), err == nil, err
}

func screenOf(e orgdb.ScreenBeforeRow) Screen {
	if e.Kind == screenOpened && e.Unlock == 0 {
		e.Staff = 0
	}
	return Screen{e.Event, e.DeviceSeq, e.Kind == screenLocked, e.Staff, e.HappenedAt.Time, PINResult(e.Result), e.Unlock, e.InPause}
}

// Approval is that somebody entered a PIN to approve something. It does not say that a bill is approved: for that ContentHash has to be the
// hash of what the bill says, and the person one who could approve that.
type Approval struct {
	Staff       int64     // as the device said
	At          time.Time // by the clock of the device
	PIN         PINResult // PINWaiting: not known yet
	InPause     bool      // as in Screen
	ContentHash []byte    // SHA-256 of the bytes that were approved. The PIN is right only for these
}

// Approvals gives those of these events, by event_id, that are approvals of this device in the shop of the transaction. The others have no
// entry, also a text that is no event_id. Never tell a device what PIN is: heard says what it may know.
func Approvals(ctx context.Context, r db.Reader, device int64, events []string) (map[string]Approval, error) {
	known := []string{}
	for _, event := range events {
		if uuidForm.MatchString(event) {
			known = append(known, event)
		}
	}
	rows, err := orgdb.New(r).Approvals(ctx, orgdb.ApprovalsParams{Device: device, Events: known})
	all := make(map[string]Approval, len(rows))
	for _, row := range rows {
		all[row.Event] = Approval{row.Staff, row.HappenedAt.Time, PINResult(row.Result), row.InPause, row.ApprovedHash}
	}
	return all, err
}

// Spans are stretches of what devices numbered in order, as lists of one length: in a series, from a number to another. Until 0: to the last one.
type Spans struct {
	Devices, Seqs, Untils []int64
	Series                []string // empty: the device had none
}

// EventNumbers are the numbers that went to an event of this kind, each with the place of its stretch, from 1. They are for who looks for
// numbers of which nothing came, and tell nothing of what happened.
func EventNumbers(ctx context.Context, r db.Reader, in Spans) (places []int32, seqs []int64, err error) {
	rows, err := orgdb.New(r).EventNumbers(ctx, orgdb.EventNumbersParams{Devices: in.Devices, Series: in.Series, Seqs: in.Seqs, Untils: in.Untils})
	for _, row := range rows {
		places, seqs = append(places, row.At), append(seqs, row.N)
	}
	return places, seqs, err
}
