package org

import (
	"context"
	"slices"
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
	inCharge, err := inChargeAt(ctx, r, at)
	if err != nil || slices.Contains(inCharge, staff) {
		return "", err
	}
	return dutyNotInCharge, nil
}

func inChargeAt(ctx context.Context, r db.Reader, at time.Time) ([]int64, error) {
	return orgdb.New(r).InChargeAt(ctx, orgdb.InChargeAtParams{At: pgtype.Timestamptz{Time: at, Valid: true}, SavedUntil: pgtype.Timestamptz{Time: at.Add(aroundUnlock), Valid: true}})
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
// PharmacistAt decides about a bill with it.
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
		switch isOn := SealKind(row.Kind).isDuty(); {
		case !isWhole:
			d.Is = DutyUnknown
		case !isOn:
		case row.InPause: // whatever that PIN was, as nobody counts it
			d.Is = DutyUnknown
		case d.PIN == PINWrong || d.PIN == PINOld:
		case d.PIN != PINRight || d.Why == dutyUnknown:
			d.Is = DutyUnknown
		case d.Why == "":
			d.Is = DutyOn
		}
		all = append(all, d)
	}
	return all, nil
}

// PharmacistAt is whether somebody was on duty in the shop of the transaction at u.At who might hand over dangerous drugs then, and was in charge of the shop or stood in by
// what somebody had saved by then. It goes as gate 3 of the terminal does (packages/rules/src/gates/pharmacist.ts), so a duty has no end but the one that somebody told: a
// shop that forgot to end one yesterday sells on. DutyOff only when each device of the shop told everything until then, or the last of everybody
// who was in charge and all since: else somebody may be blamed for what did not come.
// hasAll: as in DutiesAt, and of no series and after 0 whether the server has all that the device ever numbered. The device of u is looked at first and mostly alone: a till sells
// such a drug only when somebody is on duty on it. Something may come
// after the duties were read and before hasAll counts it. So ask again when it is not DutyUnknown: that answer has all that was counted.
func PharmacistAt(ctx context.Context, r db.Reader, u Use, hasAll func(device int64, series string, after int64) (bool, error)) (DutyState, error) {
	return pharmacistAt(ctx, r, u, 0, hasAll)
}

// ThisPharmacistAt is the same of one person, whoever else was on duty. One who could not be on duty then was not, whatever did not come.
func ThisPharmacistAt(ctx context.Context, r db.Reader, u Use, staff int64, hasAll func(device int64, series string, after int64) (bool, error)) (DutyState, error) {
	no, err := whyNoDuty(ctx, r, staff, u.At)
	if err != nil {
		return DutyUnknown, err
	}
	if no != "" && no != dutyUnknown {
		return DutyOff, nil
	}
	return pharmacistAt(ctx, r, u, staff, hasAll)
}

// pharmacistAt: only is whom it is about. 0: anybody.
func pharmacistAt(ctx context.Context, r db.Reader, u Use, only int64, hasAll func(device int64, series string, after int64) (bool, error)) (DutyState, error) {
	why, isKnown := map[int64]string{}, map[[2]int64]bool{} // whoever could not be on duty then, whatever any device says, and of whom which device told the last
	for _, isAlone := range []bool{true, false} {
		all, err := DutiesAt(ctx, r, u, func(device int64, series string, after int64) (bool, error) {
			if isAlone && device != u.Device {
				return false, nil
			}
			return hasAll(device, series, after)
		})
		if err != nil {
			return DutyUnknown, err
		}
		isOpen := false
		for _, d := range all {
			if only != 0 && d.Staff != only {
				continue
			}
			isKnown[[2]int64{d.Device, d.Staff}] = true
			if d.Is == DutyOff || isAlone && d.Device != u.Device {
				continue
			}
			no, isAsked := why[d.Staff]
			if !isAsked {
				if no, err = whyNoDuty(ctx, r, d.Staff, u.At); err != nil {
					return DutyUnknown, err
				}
				why[d.Staff] = no
			}
			if d.Is == DutyOn && no == "" {
				return DutyOn, nil
			}
			isOpen = isOpen || no == "" || no == dutyUnknown
		}
		if isOpen && !isAlone {
			return DutyUnknown, nil
		}
	}
	inCharge, err := inChargeAt(ctx, r, u.At)
	if err != nil {
		return DutyUnknown, err
	}
	if only != 0 {
		inCharge = []int64{only}
	}
	devices, err := orgdb.New(r).DevicesAt(ctx, orgdb.DevicesAtParams{Device: u.Device, At: pgtype.Timestamptz{Time: u.At, Valid: true}})
	if err != nil {
		return DutyUnknown, err
	}
	for _, one := range devices {
		if len(inCharge) > 0 && !slices.ContainsFunc(inCharge, func(staff int64) bool { return !isKnown[[2]int64{one, staff}] }) {
			continue
		}
		if isWhole, err := hasAll(one, "", 0); err != nil || !isWhole {
			return DutyUnknown, err
		}
	}
	return DutyOff, nil
}

// HasClash is whether a device used a number from since to until of a series, or an event of that number, for two things. Then nobody can tell what it said.
func HasClash(ctx context.Context, r db.Reader, device int64, series string, since, until int64) (bool, error) {
	return orgdb.New(r).HasClash(ctx, orgdb.HasClashParams{Device: device, Series: series, Since: since, Until: until})
}

// NextAfter is the first number of a series, from since on, that a device gave to something of its screen, an approval or a duty after a time by its clock. 0: it told of
// nothing since, or its clock cannot be believed. A device that is in use locks its screen soon, so this tells how far the server knows it.
func NextAfter(ctx context.Context, r db.Reader, device int64, series string, since int64, at time.Time) (int64, error) {
	return orgdb.New(r).NextAfter(ctx, orgdb.NextAfterParams{Device: device, Series: series, Since: since, At: pgtype.Timestamptz{Time: at, Valid: true}})
}
