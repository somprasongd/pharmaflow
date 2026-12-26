package org

import (
	"context"
	"crypto/rand"
	"fmt"
	"math/big"
	"regexp"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// What a PIN or a code was entered for, in org.pin_attempt.
const byUnlock, byChange, byCode, byOwner, byApprove = "unlock", "change", "code", "owner", "approve"

const msgPINForm = "ใส่ PIN เป็นตัวเลข 6 หลัก"

var (
	pinForm  = regexp.MustCompile(`^[0-9]{6}$`)
	codeForm = regexp.MustCompile(`^[0-9]{8}$`)

	errWrongPIN  = problem.New(problem.Forbidden, "wrong_pin", "PIN ไม่ถูกต้อง")
	errWrongCode = problem.New(problem.Forbidden, "wrong_code", "รหัสตั้ง PIN ไม่ถูกต้อง ใช้ไปแล้ว หรือหมดเวลา")
	errLiftsUsed = problem.New(problem.Conflict, "lifts_used", "ปลดพักให้คนนี้ครบ 3 ครั้งใน 24 ชั่วโมงแล้ว ให้ออกรหัสตั้ง PIN แทน")
	errNoPIN     = problem.New(problem.Conflict, "no_pin", "ยังไม่ได้ตั้ง PIN ให้ขอรหัสตั้ง PIN จากเจ้าของ")
)

func badPIN(field, message string) error {
	return problem.Wrong(problem.Field{Name: field, Message: message})
}

// try checks a PIN or code of who, in their shop. A wrong one is saved before anybody hears that it was wrong: fn of
// Write gives no error for it. A right one does what then says in the same transaction, or nothing. Until then who is
// only a claim, and nothing is written in the audit log. The person is locked first, so of requests that arrive
// together each one sees the count that the one before it left. Done says from their PINs, when typed is wrong, that this
// was already done: then nobody was wrong. It is nil where that cannot be. A right one counts only while the session of
// at lasts, so whoever revokes the device hears of every PIN that was right there. Also are others whom then needs locked.
func (s *Service) try(ctx context.Context, at Session, source, typed string, done func(pins []orgdb.PinsOfRow) bool, then func(ctx context.Context, tx *db.Tx, code int64) error, also ...int64) error {
	who := at.Actor
	if who.Staff <= 0 { // what a request can say, and an Actor cannot be
		return errNoStaff
	}
	free, err := s.inside.take(ctx)
	if err != nil {
		return err
	}
	defer free()
	var refusal error
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		refusal = nil
		q := orgdb.New(tx)
		if err := q.LockPeople(ctx, append(also, who.Staff)); err != nil {
			return err
		}
		if now, err := q.Working(ctx, who.Staff); db.NoRow(err) || err == nil && len(now.Roles) == 0 {
			return errNoStaff
		} else if err != nil {
			return err
		}
		var err error
		if refusal, err = pausedPIN(ctx, tx, who.Staff); refusal != nil || err != nil {
			return err // not looked at and not counted
		}
		hash, code, wrong, result := "", int64(0), errWrongPIN, "wrong"
		var pins []orgdb.PinsOfRow
		if source == byCode {
			c, err := q.PinCodeOf(ctx, who.Staff)
			if err != nil && !db.NoRow(err) {
				return err
			}
			hash, code, wrong = c.Hash, c.ID, errWrongCode
		} else {
			if pins, err = q.PinsOf(ctx, who.Staff); err != nil {
				return err
			}
			if len(pins) == 0 {
				return errNoPIN
			}
			hash = pins[0].Hash
		}
		right := matches(hash, typed)
		again := !right && done != nil && done(pins)
		if right || again {
			result = "right"
			if _, err := q.LockSession(ctx, at.id); db.NoRow(err) { // it was revoked, or another browser became it
				return errSignedOut
			} else if err != nil {
				return err
			}
		}
		if err := q.AddPinTry(ctx, orgdb.AddPinTryParams{Staff: who.Staff, Device: who.Device, Source: source, Result: result}); err != nil {
			return err
		}
		if again {
			return nil
		}
		if right {
			return then(ctx, tx, code)
		}
		if refusal, err = pausedPIN(ctx, tx, who.Staff); refusal == nil {
			refusal = wrong
		}
		return err
	})
	if err != nil {
		return err
	}
	return refusal
}

// pausedPIN is why this person may not try now, or nil. After LockPeople.
func pausedPIN(ctx context.Context, tx *db.Tx, staff int64) (refusal, err error) {
	q := orgdb.New(tx)
	if err := q.NoteClock(ctx, orgdb.NoteClockParams{Staff: staff, Device: tx.Actor().Device}); err != nil {
		return nil, err
	}
	t, err := q.PinTries(ctx, staff)
	if err != nil || t.Lifted {
		return nil, err
	}
	return pinPause.paused("pin_paused", t.Wrong, t.LastWrong.Time, t.At.Time), nil
}

// setPIN keeps a new PIN of the one who works in tx, unless they had it before. In a slot of try. The trigger end_unlocks
// ends what they have open on other devices.
func setPIN(ctx context.Context, tx *db.Tx, pin string, code int64) error {
	q, me := orgdb.New(tx), tx.Actor().Staff
	before, err := q.PinsOf(ctx, me)
	if err != nil {
		return err
	}
	for _, p := range before { // the hint leaves out nearly all of them, and never one that is the same
		if p.Hint == hintOf(p.HintSalt, pin) && matches(p.Hash, pin) {
			return badPIN("newPin", "PIN นี้เคยใช้แล้ว ตั้งเลขอื่น")
		}
	}
	if err := audit.Do(ctx, tx, pinSet, ""); err != nil {
		return err
	}
	salt := random(16)
	return q.AddPin(ctx, orgdb.AddPinParams{Staff: me, Code: code, Hash: hashOf(pin), HintSalt: salt, Hint: hintOf(salt, pin)})
}

// setPINWithCode sets the PIN of a person who got a code from an owner.
func (s *Service) setPINWithCode(ctx context.Context, at Session, staff int64, code, pin string) error {
	if why := easyPIN(pin); why != "" {
		return badPIN("newPin", why)
	}
	if !codeForm.MatchString(code) {
		return badPIN("code", "ใส่รหัสตั้ง PIN เป็นตัวเลข 8 หลัก")
	}
	at.Staff = staff
	return s.try(ctx, at, byCode, code, nil, func(ctx context.Context, tx *db.Tx, code int64) error { return setPIN(ctx, tx, pin, code) })
}

func (s *Service) changePIN(ctx context.Context, at Session, old, pin string) error {
	if why := easyPIN(pin); why != "" {
		return badPIN("newPin", why)
	}
	if !pinForm.MatchString(old) {
		return badPIN("pin", msgPINForm)
	}
	// The answer to the first request was lost. Both PINs have to fit, or this would be a second guess for one try.
	done := func(pins []orgdb.PinsOfRow) bool {
		return len(pins) > 1 && matches(pins[1].Hash, old) && matches(pins[0].Hash, pin)
	}
	return s.try(ctx, at, byChange, old, done, func(ctx context.Context, tx *db.Tx, _ int64) error { return setPIN(ctx, tx, pin, 0) })
}

// codeMinutes is how long a code can be used. The query AddPinCode has the same.
const codeMinutes = 15

// How often in 24 hours one person gets help, over all shops and devices: each time gives one more try before the pause
// is over. ADR 0031 says how long guessing takes with these. A pause that ended because of a code is a lift too.
const mostLifts, mostCodes = 3, 5

// used is the refusal when there is no code left for what was asked. Hours: until there is one again.
func used(code, what string, hours int32) error {
	return problem.New(problem.Conflict, code, fmt.Sprintf("%sครบ %d รหัสใน 24 ชั่วโมงแล้ว ออกรหัสใหม่ได้ในอีกราว %d ชั่วโมง", what, mostCodes, hours))
}

// issueCode makes a code for one person. An owner asks, and proves it with the account.
func (s *Service) issueCode(ctx context.Context, at Session, token string, staff int64, login, password string) (string, error) {
	owner, err := s.proveOwner(ctx, s.inside, token, login, password)
	if err != nil {
		return "", err
	}
	n, err := rand.Int(rand.Reader, big.NewInt(100_000_000))
	if err != nil {
		return "", err
	}
	free, err := s.inside.take(ctx)
	if err != nil {
		return "", err
	}
	code := fmt.Sprintf("%08d", n)
	hash := hashOf(code)
	free()
	err = s.db.Write(ctx, db.Actor{Shop: at.Shop, Staff: owner.staff, Device: at.Device}, func(ctx context.Context, tx *db.Tx) error {
		may, person, err := ownerFor(ctx, tx, owner, staff)
		if err != nil {
			return err
		}
		// Whoever sets this PIN can work as this person, in every shop where they work. So it takes what changing their
		// work and their name takes.
		if err := may.touches(person.staffForm, true); err != nil {
			return err
		}
		if !person.mine {
			return errOtherShops
		}
		q := orgdb.New(tx)
		if day, err := q.CodesOfDay(ctx, staff); err != nil {
			return err
		} else if day.Made >= mostCodes {
			return used("codes_used", "ออกรหัสตั้ง PIN ให้คนนี้", day.Hours)
		}
		if err := audit.Do(ctx, tx, pinCodeIssued, ""); err != nil {
			return err
		}
		if err := q.AddPinCode(ctx, orgdb.AddPinCodeParams{Staff: staff, Hash: hash, By: owner.staff}); err != nil {
			return err
		}
		// Also after the last lift of the day: the code is what helps then.
		if paused, err := pausedPIN(ctx, tx, staff); err != nil || paused == nil {
			return err
		}
		return lift(ctx, tx, staff)
	})
	if err != nil {
		return "", err
	}
	return code, nil
}

// liftPause lets somebody try again. The count stays, so one more wrong PIN pauses them for longer than before.
func (s *Service) liftPause(ctx context.Context, at Session, token string, staff int64, login, password string) error {
	owner, err := s.proveOwner(ctx, s.inside, token, login, password)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, db.Actor{Shop: at.Shop, Staff: owner.staff, Device: at.Device}, func(ctx context.Context, tx *db.Tx) error {
		if _, _, err := ownerFor(ctx, tx, owner, staff); err != nil {
			return err
		}
		if paused, err := pausedPIN(ctx, tx, staff); err != nil || paused == nil {
			return err
		}
		if n, err := orgdb.New(tx).LiftsOfDay(ctx, staff); err != nil {
			return err
		} else if n >= mostLifts {
			if day, err := orgdb.New(tx).CodesOfDay(ctx, staff); err != nil {
				return err
			} else if day.Made >= mostCodes {
				return used("lifts_used", "ปลดพักให้คนนี้ครบ 3 ครั้ง และออกรหัสตั้ง PIN ", day.Hours)
			}
			return errLiftsUsed
		}
		if err := lift(ctx, tx, staff); err != nil {
			return err
		}
		return audit.Event(ctx, tx, pauseLifted, "", audit.Row{Table: "org.staff", ID: staff})
	})
}

// lift ends the pause of somebody who has one.
func lift(ctx context.Context, tx *db.Tx, staff int64) error {
	return orgdb.New(tx).AddPinTry(ctx, orgdb.AddPinTryParams{Staff: staff, Device: tx.Actor().Device, Source: byOwner, Result: "lifted", By: tx.Actor().Staff})
}

// ownerFor locks the owner who works in tx and a person who works in this shop now.
func ownerFor(ctx context.Context, tx *db.Tx, owner proof, staff int64) (may authority, person staffNow, err error) {
	if may, err = lockAuthority(ctx, tx, staff); err != nil {
		return may, person, err
	}
	if err = owner.holds(ctx, tx, may); err != nil {
		return may, person, err
	}
	if person, _, err = readPerson(ctx, tx, staff, may.today); err == nil && (person.left || !person.active) {
		err = errNoStaff
	}
	return may, person, err
}

// easyPIN says why a new PIN is refused, or "".
func easyPIN(pin string) string {
	if !pinForm.MatchString(pin) {
		return msgPINForm
	}
	var step [5]int
	even, different := true, map[byte]bool{pin[0]: true}
	for i := range step {
		step[i] = (int(pin[i+1]) - int(pin[i]) + 10) % 10
		even = even && step[i] == step[0]
		different[pin[i+1]] = true
	}
	run := func(i int) bool { return step[i] == step[i+1] && (step[i] <= 1 || step[i] == 9) } // 111, 123 or 321
	switch {
	case even, run(0) && run(3), pin[:3] == pin[3:], len(different) < 3,
		step[0]+step[2]+step[4] == 0 && step[1] == step[3]: // 112233
		return "PIN นี้เดาง่าย อย่าใช้เลขซ้ำหรือเลขเรียง"
	}
	if isDay("020106", pin) || isDay("060102", pin) || isDay("212006", pin) || isDay("122006", pin) {
		return "PIN นี้อ่านเป็นวันที่ได้ อย่าใช้วันเกิดหรือวันสำคัญ"
	}
	return ""
}

// isDay reports whether pin is a day in this form. A year of two digits is any year, B.E. or C.E., so 29 February
// always is one. A year of four is of the last or next hundred years.
func isDay(form, pin string) bool {
	switch form {
	case "020106":
		return validDay(pin[2:4], pin[:2])
	case "060102":
		return validDay(pin[2:4], pin[4:])
	case "212006": // 5 1 1990
		return validDay("0"+pin[1:2], "0"+pin[:1]) && nearYear(pin[2:])
	default: // 1990 5 1
		return validDay("0"+pin[4:5], "0"+pin[5:]) && nearYear(pin[:4])
	}
}

func validDay(month, day string) bool {
	_, err := time.Parse("20060102", "2000"+month+day) // a leap year
	return err == nil
}

func nearYear(y string) bool { return y >= "1900" && y <= "2099" || y >= "2443" && y <= "2642" }
