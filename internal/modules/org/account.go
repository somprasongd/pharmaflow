package org

import (
	"context"
	"encoding/hex"
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var (
	loginForm = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{2,49}$`)

	// The same words for a name that does not exist, a wrong password and somebody who owns no shop any more.
	errWrongLogin = problem.New(problem.Forbidden, "wrong_login", "ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง")
)

func loginOf(typed string) string { return strings.ToLower(strings.TrimSpace(typed)) }

// proveOwner finds whose name and password these are. It does the same work, and gives the same answer, whether the name
// exists or not. Token is what the cookie of the browser holds, also of a session that has ended: such a browser is
// counted apart from those that nobody knows, so nobody outside can stop an owner in the shop. After the session it is
// also counted apart from the browser that is the device by then, for the name of the owner who signed it in.
func (s *Service) proveOwner(ctx context.Context, from slots, token, login, password string) (owner proof, err error) {
	login = loginOf(login)
	key := digest(login)
	if !loginForm.MatchString(login) { // no account has it, and PostgreSQL takes no NUL
		login = hex.EncodeToString(key)
	}
	free, err := from.take(ctx)
	if err != nil {
		return proof{}, err
	}
	defer free()
	var refusal error
	err = s.db.Unscoped(ctx, "sign-in", func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		a, err := q.BeginPassword(ctx, orgdb.BeginPasswordParams{Login: login, LoginHash: key, TokenHash: digest(token)})
		if err != nil {
			return err
		}
		if refusal = passwordPause.paused("password_paused", a.Wrong, a.LastWrong.Time, a.At.Time); refusal != nil {
			return nil // not looked at and not counted
		}
		right := matches(a.PasswordHash, norm.NFC.String(password))
		if owner = (proof{a.StaffID, a.PasswordHash}); !right {
			owner, refusal = proof{}, errWrongLogin
		}
		return q.EndPassword(ctx, orgdb.EndPasswordParams{LoginHash: key, Device: a.DeviceID, Staff: a.StaffID, WasRight: right})
	})
	if err != nil {
		return proof{}, err
	}
	return owner, refusal
}

// proof is an owner whose password was right a moment ago, and the hash that said so.
type proof struct {
	staff int64
	hash  string
}

// holds refuses somebody who is no owner of the shop of tx, and a password that is another one by now. After
// lockAuthority with this owner as the one who works in tx: whoever changes the password locks the same row.
func (p proof) holds(ctx context.Context, tx *db.Tx, may authority) error {
	if may.owner == "" {
		return ErrForbidden
	}
	same, err := orgdb.New(tx).IsPassword(ctx, orgdb.IsPasswordParams{Staff: p.staff, Hash: p.hash})
	if err == nil && !same {
		err = errWrongLogin
	}
	return err
}

// changePassword gives an owner a new password. Like revokeDevice it takes the account, at a device where somebody works
// who may manage the shop. Whatever was proved with the old password and is not saved yet fails (proof.holds). A device
// that is signed in goes on: its session belongs to the device. A code for a PIN that this owner made ends.
func (s *Service) changePassword(ctx context.Context, at Session, token, login, old, password string) error {
	password = norm.NFC.String(password)
	why := weakPassword(loginOf(login), password)
	if why == "" && password == norm.NFC.String(old) {
		why = "รหัสผ่านใหม่เหมือนรหัสเดิม ตั้งรหัสอื่น"
	}
	if why != "" { // before the old one is looked at, so this tells nothing about it
		return problem.Wrong(problem.Field{Name: "newPassword", Message: why})
	}
	owner, err := s.proveOwner(ctx, s.inside, token, login, old)
	if err != nil {
		return err
	}
	free, err := s.inside.take(ctx)
	if err != nil {
		return err
	}
	hash := hashOf(password)
	free()
	return s.db.Write(ctx, db.Actor{Shop: at.Shop, Staff: owner.staff, Device: at.Device}, func(ctx context.Context, tx *db.Tx) error {
		may, err := lockAuthority(ctx, tx, at.Staff)
		if err != nil {
			return err
		}
		if err := owner.holds(ctx, tx, may); err != nil {
			return err
		}
		q := orgdb.New(tx)
		if _, err := readAuthority(ctx, q, at.Staff); err != nil { // who unlocked the device that asks
			return err
		}
		if now, err := q.SessionOf(ctx, digest(token)); db.NoRow(err) {
			return errSignedOut
		} else if err != nil {
			return err
		} else if now.UnlockID != at.unlock {
			return ErrLocked
		}
		if err := audit.Do(ctx, tx, accountChanged, ""); err != nil {
			return err
		}
		if err := q.ChangePassword(ctx, orgdb.ChangePasswordParams{Staff: owner.staff, Old: owner.hash, New: hash}); err != nil {
			return err
		}
		// The account belongs to the group. This entry is the one that the trace of the shop shows.
		return audit.Event(ctx, tx, accountChanged, "", audit.Row{Table: "org.staff", ID: owner.staff})
	})
}

// FirstShop is what a new database needs before anybody can sign in.
type FirstShop struct{ Organization, LegalEntity, Shop, Owner, Login, Password string }

var errHasShop = problem.New(problem.Conflict, "has_shop", "ฐานข้อมูลนี้มีร้านอยู่แล้ว จึงไม่ได้สร้างอะไร")

// isShopNeeded says whether there is surely no shop yet. It answers anybody, so it may tell nothing else.
func (s *Service) isShopNeeded(ctx context.Context) (is bool, err error) {
	err = s.db.Unscoped(ctx, "first-shop", func(ctx context.Context, tx *db.Tx) error {
		is, err = orgdb.New(tx).IsShopNeeded(ctx)
		return err
	})
	return is, err
}

// CreateFirstShop makes the group, its legal entity, shop and owner, and the account of that owner, or nothing. Only one
// caller ever succeeds. Every field that is wrong is in the error.
func (s *Service) CreateFirstShop(ctx context.Context, f FirstShop) (shop int64, err error) {
	var wrong []problem.Field
	for _, one := range []struct {
		field, what string
		text        *string
	}{{"organization", "ชื่อกิจการ", &f.Organization}, {"legalEntity", "ชื่อนิติบุคคลหรือเจ้าของกิจการ", &f.LegalEntity}, {"shop", "ชื่อสาขา", &f.Shop}, {"owner", "ชื่อเจ้าของ", &f.Owner}} {
		if *one.text = plain(*one.text); !readable(*one.text, 100) {
			wrong = append(wrong, problem.Field{Name: one.field, Message: "ใส่" + one.what + " ไม่เกิน 100 ตัวอักษร"})
		}
	}
	if f.Login = loginOf(f.Login); !loginForm.MatchString(f.Login) {
		wrong = append(wrong, problem.Field{Name: "login", Message: "ชื่อเข้าใช้ใช้ได้เฉพาะ a-z 0-9 . _ - ยาว 3 ถึง 50 ตัว และขึ้นต้นด้วยตัวอักษรหรือตัวเลข"})
	}
	f.Password = norm.NFC.String(f.Password)
	if why := weakPassword(f.Login, f.Password); why != "" {
		wrong = append(wrong, problem.Field{Name: "password", Message: why})
	}
	if len(wrong) > 0 {
		return 0, problem.Wrong(wrong...)
	}
	free, err := s.inside.take(ctx)
	if err != nil {
		return 0, err
	}
	hash := hashOf(f.Password)
	free()
	err = s.db.Unscoped(ctx, "first-shop", func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, shopCreated, ""); err != nil {
			return err
		}
		shop, err = orgdb.New(tx).CreateFirstShop(ctx, orgdb.CreateFirstShopParams{
			Organization: f.Organization, LegalEntity: f.LegalEntity, Shop: f.Shop, Owner: f.Owner, Login: f.Login, PasswordHash: hash})
		return err
	})
	if db.Violated(err) == "organization_only_one" {
		return 0, errHasShop
	}
	return shop, err
}

// weakPassword says what is wrong with a new password, or "". Nothing else stands between it and the shop, so it has the
// 15 characters that NIST SP 800-63B-4 section 3.1.1.2 asks of a password that is used alone.
func weakPassword(login, password string) string {
	different := map[rune]bool{}
	for _, c := range password {
		different[c] = true
	}
	switch n := utf8.RuneCountInString(password); {
	case n < 15:
		return "รหัสผ่านต้องยาวอย่างน้อย 15 ตัวอักษร ใช้ประโยคที่จำง่ายได้"
	case n > 200:
		return "รหัสผ่านต้องไม่เกิน 200 ตัวอักษร"
	case len(different) < 6 || login != "" && strings.Contains(strings.ToLower(password), login):
		return "รหัสผ่านนี้เดาง่าย อย่าใช้ตัวซ้ำ ๆ หรือชื่อเข้าใช้"
	}
	return ""
}
