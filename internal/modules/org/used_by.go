package org

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Use is that somebody says that they did something on a device.
type Use struct {
	Device, Staff int64
	Series        *string
	Seq           int64         // in the series. 0: it has none
	At            time.Time     // by the clock of the device
	Slack         time.Duration // how much that clock may be off
}

// Proof is what the unlocks of a device say about a Use.
type Proof int

const (
	NotProven   Proof = iota // nobody can tell
	Proven                   // this person used it
	ProofOther               // the screen was locked, somebody else used it, or nobody ever unlocked it
	ProofWrong               // this person, with a PIN that was wrong or the one of before
	ProofPaused              // whoever used it entered the PIN during a pause. Nothing else is told, as nobody may learn what became of that PIN
)

// longestGoing is how long after the server locked by itself somebody may still be the one who uses a device that did not hear of it.
const longestGoing = 24 * time.Hour

// UsedBy is who used a device. Unless IsSure, it holds only when the server has all that the device numbered since then, as a lock may still come.
type UsedBy struct {
	Proof  Proof
	IsSure bool
	Others []int64   // who used it, when that is ProofOther, ProofWrong or ProofPaused. Not whom a wrong PIN only names
	After  int64     // since this number in the series,
	Since  time.Time // and since the last one that the device gave before this, by its clock. Zero: it does not matter
}

// WhoUsed compares a Use with what the device numbered, by those numbers, and with the unlocks of the server of which it told nothing, by the time. One of the
// two is enough. What surely came later stands for what came before. A few queries, however much the device did. Never tell a device any of it.
// Something may come while these run: who counts what came has to do so before the call whose answer counts.
func WhoUsed(ctx context.Context, r db.Reader, u Use) (is UsedBy, err error) {
	q := orgdb.New(r)
	last, hasLast, err := ScreenBefore(ctx, r, u.Device, u.Series, u.Seq)
	if err != nil {
		return is, err
	}
	if !hasLast { // it may have got the series since
		e, err := q.ScreenByTime(ctx, orgdb.ScreenByTimeParams{Device: u.Device, Series: u.Series, Seq: u.Seq, At: pgtype.Timestamptz{Time: u.At, Valid: true}})
		if err != nil && !db.NoRow(err) {
			return is, err
		}
		last, hasLast = screenOf(orgdb.ScreenBeforeRow(e)), err == nil
	}
	unlocks, err := q.UnlocksAround(ctx, orgdb.UnlocksAroundParams{Device: u.Device, Series: u.Series, Since: pgtype.Timestamptz{Time: u.At.Add(-u.Slack), Valid: true}, Until: pgtype.Timestamptz{Time: u.At.Add(u.Slack), Valid: true}})
	if err != nil {
		return is, err
	}
	if !hasLast {
		return u.judge(nil, unlocks), nil
	}
	return u.judge(&last, unlocks), nil
}

// inOrder gives those of the unlocks that still count for u by what the device numbered, and what it last did. When two pages unlock at once, the device may hear of
// them the other way round. Then the last one is the one that the server did last.
func (u Use) inOrder(last *Screen, all []orgdb.UnlocksAroundRow) (*Screen, []orgdb.UnlocksAroundRow) {
	still := []orgdb.UnlocksAroundRow{}
	for _, one := range all {
		switch {
		case one.Seq == 0 || u.Seq == 0: // the device did not say where it belongs
		case one.Seq > u.Seq:
			continue
		case last != nil && one.Seq < last.Seq:
			if last.Unlock == 0 || one.ID < last.Unlock {
				continue
			}
			later := *last
			later.Staff, later.Unlock = one.StaffID, one.ID
			last = &later
		}
		still = append(still, one)
	}
	return last, still
}

// judge: last is what the device last did with its screen, and unlocks are those of UnlocksAround.
func (u Use) judge(last *Screen, unlocks []orgdb.UnlocksAroundRow) (is UsedBy) {
	last, unlocks = u.inOrder(last, unlocks)
	if last != nil {
		is.After = last.Seq
	}
	begin, isOld, isEnded := u.At.Add(-u.Slack), false, false
	for _, one := range unlocks {
		if last != nil && last.At.After(one.UnlockedAt.Time.Add(u.Slack)) {
			continue // the device did something with its screen after it
		}
		if is.Since.IsZero() {
			is.Since = one.UnlockedAt.Time.Add(-u.Slack)
		}
		// Only what somebody locked is locked for a device without a net. What the server did by itself it does not know, and that person goes on until the next one.
		isOver := one.LockedAt.Valid && one.LockedAt.Time.Before(begin)
		isTold := last != nil && last.Unlock == one.ID
		if isOver && one.Why == "locked" {
			isEnded = isEnded || isTold
			continue
		}
		if isOver && u.At.Sub(one.LockedAt.Time) > longestGoing {
			isOld, isEnded = true, isEnded || isTold // that the device numbered it does not make it hold for longer
			continue
		}
		if one.StaffID == u.Staff {
			// A device that numbers its unlocks numbers its locks too. When somebody ended this one around then, those numbers say what came first.
			isClose := isTold && (one.Why == "locked" || one.Why == "next_person") && !one.LockedAt.Time.After(u.At.Add(u.Slack))
			is.Proof, is.IsSure = Proven, is.IsSure || !isOver && !isClose
		}
		is.Others = append(is.Others, one.StaffID)
	}
	if is.Proof == Proven {
		is.Others = nil
		return is
	}
	is.Proof = ProofOther
	isLater := len(unlocks) > 0 && last != nil && (unlocks[0].UnlockedAt.Time.After(last.At.Add(u.Slack)) || last.Unlock > 0 && unlocks[0].ID > last.Unlock) && !unlocks[0].UnlockedAt.Time.After(begin)
	switch {
	case last == nil:
	case isLater:
		if last.Staff == u.Staff && unlocks[0].StaffID == u.Staff { // the server locked again when its answer was lost, and the device went on
			is.Proof = NotProven
		}
	case isEnded:
	case !last.IsLocked && last.Staff == 0: // nobody knows whom the device let in
		is.Proof, is.Others, is.Since = NotProven, nil, time.Time{}
	default:
		is.Since = time.Time{}
		isWrong := !last.InPause && (last.PIN == PINWrong || last.PIN == PINOld)
		if !last.IsLocked && !isWrong {
			is.Others = append(is.Others, last.Staff)
		}
		switch {
		case last.InPause:
			is.Proof = ProofPaused
		case last.IsLocked || last.Staff != u.Staff:
		case last.PIN == PINRight:
			is.Proof, is.Others = Proven, nil
		case isWrong:
			is.Proof = ProofWrong
		default:
			is.Proof = NotProven
		}
	}
	if is.Proof == ProofOther && isOld && len(is.Others) == 0 {
		is.Proof = NotProven
	}
	return is
}

// EventsBetween are the numbers after one and before another of a series that went to an unlock, a lock or an approval which could be read.
func EventsBetween(ctx context.Context, r db.Reader, device int64, series string, after, until int64) ([]int64, error) {
	return orgdb.New(r).EventsBetween(ctx, orgdb.EventsBetweenParams{Device: device, Series: series, After: after, Until: until})
}
