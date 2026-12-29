package org

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Why a duty does not count, whatever the PIN was. The texts are in org.device_event.
const (
	dutyNotHere     = "not_here"
	dutyNoRight     = "no_right"
	dutyNotInCharge = "not_in_charge"
	dutyUnknown     = "unknown" // somebody saved the person or a right since, so nobody knows what they were
)

// whyNoDuty says why this person could not go on duty in the shop of the transaction at that time, or nothing. A post that was saved a moment later still counts, as the
// clock of a device may be behind.
func whyNoDuty(ctx context.Context, r db.Reader, staff int64, at time.Time) (string, error) {
	all, err := PeopleAt(ctx, r, at, []int64{staff})
	if err != nil {
		return "", err
	}
	switch was := all[staff]; {
	case was.Standing == NobodyKnows:
		return dutyUnknown, nil
	case was.Standing != Worked:
		return dutyNotHere, nil
	case !was.Is(Pharmacist) || !was.May(Dispense):
		return dutyNoRight, nil
	}
	isInCharge, err := orgdb.New(r).WasInCharge(ctx, orgdb.WasInChargeParams{Staff: staff, At: pgtype.Timestamptz{Time: at, Valid: true}, SavedUntil: pgtype.Timestamptz{Time: at.Add(aroundUnlock), Valid: true}})
	if err != nil || isInCharge {
		return "", err
	}
	return dutyNotInCharge, nil
}

// DutyState is whether somebody was on duty. Its zero is that nobody can tell.
type DutyState int

const (
	DutyUnknown DutyState = iota // the PIN was not checked or could not be, it came in a pause, or something of the device did not come
	DutyOn
	DutyOff // they left, the device was revoked, or it did not count: Why or PIN says so
)

// Duty is the last that one device said of one person.
type Duty struct {
	Device, Staff int64
	Is            DutyState
	At            time.Time // by the clock of the device. After an own renewal it is that one
	PIN           PINResult // "" when they left. Never tell a device
	Why           string    // why it does not count, though the PIN may be right
}

// Duties are those of a shop at a time. The shop has one duty, on however many devices.
type Duties []Duty

// Of is whether this person was on duty on any device of the shop. Of whom no device said anything nobody can tell.
func (all Duties) Of(staff int64) DutyState {
	is, isTold := DutyOff, false
	for _, d := range all {
		if d.Staff != staff {
			continue
		}
		if d.Is == DutyOn {
			return DutyOn
		}
		if isTold = true; d.Is == DutyUnknown {
			is = DutyUnknown
		}
	}
	if !isTold {
		return DutyUnknown
	}
	return is
}

// DutiesAt gives who was on duty in the shop of the transaction at u.At, on which device, whatever order the events came in. In the series of u its number goes before
// the clock. Without a Seq all goes by the clock. The Staff and the Slack of u do not matter. hasAll: whether the server has all that a
// device numbered in this series after this number and until then. Only who knows the bills too can tell, and a number of which nothing came may be of somebody who left.
//
// Not yet good enough to decide about a bill. First these have to be settled (issue 485): what hasAll counts as here, also of other series and of what nobody could
// read, a device that told nothing of a person, a duty that ended without anybody saying so, how far the clock of a device may be off, and that a post counts at the time of the sale.
func DutiesAt(ctx context.Context, r db.Reader, u Use, hasAll func(device int64, series string, after int64) (bool, error)) (Duties, error) {
	rows, err := orgdb.New(r).DutiesAt(ctx, orgdb.DutiesAtParams{Device: u.Device, Series: u.Series, Seq: u.Seq, At: pgtype.Timestamptz{Time: u.At, Valid: true}})
	if err != nil {
		return nil, err
	}
	all := make(Duties, 0, len(rows))
	for _, row := range rows {
		d := Duty{Device: row.DeviceID, Staff: row.Staff, Is: DutyOff, At: row.HappenedAt.Time, PIN: PINResult(row.Result), Why: row.Why}
		if row.IsRevoked { // then nobody is on duty there any more, and nothing comes of it
			all = append(all, d)
			continue
		}
		isWhole, err := hasAll(row.DeviceID, row.Series, row.DeviceSeq)
		if err != nil {
			return nil, err
		}
		switch isOn := row.Kind == string(SealDuty); {
		case !isWhole:
			d.Is = DutyUnknown
		case !isOn || d.PIN == PINWrong || d.PIN == PINOld:
		case d.PIN != PINRight || row.InPause || d.Why == dutyUnknown:
			d.Is = DutyUnknown
		case d.Why == "":
			d.Is = DutyOn
		}
		all = append(all, d)
	}
	return all, nil
}
