package org

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const allBills, ownBills = "all", "own"

// staffForm is one person as the form shows them: what all shops share, and what they do in this shop.
type staffForm struct {
	name       string
	licenseNo  *string // nil: not known
	salesScope string
	roles      []staffRole
	changes    []rightChange
}

type staffRole struct {
	role       Role
	validUntil *string // the last day: 2026-12-31. nil: no end
}

type rightChange struct {
	right   Right
	allowed bool
}

// The words for a field that is wrong. None repeats what the user typed.
const (
	msgName        = "ใส่ชื่อ ไม่เกิน 100 ตัวอักษร"
	msgLicenceForm = "ใส่เลขไม่เกิน 50 ตัวอักษร หรือเว้นว่างถ้าไม่ทราบ"
	msgPharmacist  = "บทบาทเภสัชกรต้องมีเลขใบประกอบวิชาชีพ"
	msgLicensed    = "สิทธิ์นี้ให้ได้เฉพาะคนที่มีเลขใบประกอบวิชาชีพ"
	msgStillNeeds  = "ยังถือบทบาทหรือสิทธิ์ของเภสัชกรอยู่ ในสาขานี้หรือสาขาอื่น จึงลบเลขใบประกอบไม่ได้"
	msgLicenceOne  = "เลขนี้มีในทะเบียนของพนักงานอีกคนแล้ว"
	msgLastOwner   = "สาขาต้องมีเจ้าของที่ใช้งานอยู่และไม่มีวันหมดเขตอย่างน้อย 1 คน"
)

// clean makes one form of what was typed and says everything that is wrong at once.
func (f *staffForm) clean() (wrong []problem.Field) {
	add := func(field, message string) { wrong = append(wrong, problem.Field{Name: field, Message: message}) }
	if f.name = plain(f.name); !readable(f.name, 100) {
		add("name", msgName)
	}
	if f.licenseNo != nil {
		no := plain(*f.licenseNo)
		if f.licenseNo = &no; !readable(no, 50) {
			add("licenseNo", msgLicenceForm)
		}
	}
	if f.salesScope != allBills && f.salesScope != ownBills {
		add("salesScope", "เลือกว่าเห็นบิลของทุกคนหรือเฉพาะของตัวเอง")
	}
	if len(f.roles) == 0 {
		add("roles", "เลือกอย่างน้อย 1 บทบาท")
	}
	roles := map[Role]bool{}
	for i, r := range f.roles {
		field := fmt.Sprintf("roles.%d", i)
		if !slices.Contains(Roles, r.role) || roles[r.role] {
			add(field, "ไม่รู้จักบทบาทนี้ หรือเลือกซ้ำ")
		}
		roles[r.role] = true
		if r.validUntil != nil {
			if day, err := time.Parse(time.DateOnly, *r.validUntil); err != nil || day.Year() < 2000 || day.Year() > 2400 {
				add(field, "วันสุดท้ายไม่ถูกต้อง")
			}
		}
		if r.role == Pharmacist && f.licenseNo == nil {
			add(field, msgPharmacist)
		}
	}
	rights := map[Right]bool{}
	for i, c := range f.changes {
		field := fmt.Sprintf("changes.%d", i)
		if !Known(c.right) || rights[c.right] {
			add(field, "ไม่รู้จักสิทธิ์นี้ หรือเลือกซ้ำ")
		}
		rights[c.right] = true
		if c.allowed && known[c.right].limits&Licensed != 0 && f.licenseNo == nil {
			add(field, msgLicensed)
		}
	}
	return wrong
}

// readable reports whether s has something to read and nothing that cannot be. U+FFFD stands for what was lost.
func readable(s string, most int) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }) &&
		!strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) || r == utf8.RuneError }) && utf8.RuneCountInString(s) <= most
}

func (f staffForm) has(role Role) bool {
	return slices.ContainsFunc(f.roles, func(r staffRole) bool { return r.role == role })
}

// person of the form, as if no role had ended.
func (f staffForm) person() person {
	p := person{licensed: f.licenseNo != nil, roles: f.roles}
	for _, c := range f.changes {
		if c.allowed {
			p.given = append(p.given, c.right)
		} else {
			p.taken = append(p.taken, c.right)
		}
	}
	return p
}

// works reports whether some role has not ended.
func (f staffForm) works(today string) bool { return f.person().stays() >= lastDay(today) }

// takesAway reports whether to has less than from: a role, a longer time in it, a right or the bills of others.
func takesAway(from, to staffForm) bool {
	before, after := from.person(), to.person()
	for _, r := range from.roles {
		if after.until(r.role) < before.until(r.role) {
			return true
		}
	}
	rights := after.rights()
	for r, last := range before.rights() {
		if rights[r] < last {
			return true
		}
	}
	return to.salesScope == ownBills && from.salesScope != ownBills
}

// sameWork reports whether both have the same roles, changed rights and view of bills.
func sameWork(a, b staffForm) bool {
	return !takesAway(a, b) && !takesAway(b, a) && len(changedRights(a, b)) == 0
}

func same(a, b *string) bool { return a == b || a != nil && b != nil && *a == *b }

// nameTaken reports whether somebody active in this shop, other than staff, has this name. It is here to say so
// together with what else is wrong. What holds the rule, also at the same moment, is org.keep_name.
func nameTaken(ctx context.Context, tx *db.Tx, name string, staff int64) (bool, error) {
	if !readable(name, 100) { // wrong already, and PostgreSQL takes no NUL
		return false, nil
	}
	return orgdb.New(tx).NameIsTaken(ctx, orgdb.NameIsTakenParams{Name: name, Staff: staff})
}

var errName = problem.Field{Name: "name", Message: "มีพนักงานชื่อนี้ที่ใช้งานอยู่ในสาขาเดียวกันแล้ว เติมชื่อเล่นหรือนามสกุลให้ต่างกัน"}

// day is a date from a query, which gives "" for none.
func day(date string) *string {
	if date == "" {
		return nil
	}
	return &date
}

// staffNow is a person as they are in the database, locked until the end of the transaction.
type staffNow struct {
	staffForm
	active bool
	mine   bool // the caller owns every other shop where this person works, for as long as they do
	left   bool // no longer works in this shop
}

var (
	errNoStaff    = problem.New(problem.NotFound, "not_found", "ไม่พบพนักงานคนนี้")
	errChanged    = problem.New(problem.Conflict, "changed", "มีคนแก้พนักงานคนนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง")
	errLeft       = problem.New(problem.Forbidden, "has_left", "พนักงานคนนี้เลิกทำงานในสาขานี้แล้ว แก้ได้เฉพาะบทบาทและสิทธิ์ ให้เปิดบทบาทกลับมาก่อน")
	errOtherShops = problem.New(problem.Forbidden, "works_elsewhere", "พนักงานคนนี้ทำงานในอีกสาขาที่คุณไม่ได้เป็นเจ้าของ หรือเป็นเจ้าของได้ไม่นานเท่าที่เขาอยู่ แก้ได้เฉพาะบทบาทและสิทธิ์ของสาขานี้")
)

// readStaff reads a person of this shop after lockAuthority, and refuses when somebody changed them since version.
func readStaff(ctx context.Context, tx *db.Tx, id int64, version int32, today string) (now staffNow, err error) {
	now, is, err := readPerson(ctx, tx, id, today)
	if err == nil && is != version {
		err = errChanged
	}
	return now, err
}

// readPerson is readStaff for what does not change what the form shows. It also gives the version.
func readPerson(ctx context.Context, tx *db.Tx, id int64, today string) (now staffNow, version int32, err error) {
	q := orgdb.New(tx)
	s, err := q.ReadStaff(ctx, id)
	if db.NoRow(err) {
		return now, 0, errNoStaff
	} else if err != nil {
		return now, 0, err
	}
	now = staffNow{staffForm: staffForm{name: s.Name, licenseNo: s.LicenseNo, salesScope: s.SalesScope}, active: s.Active, mine: s.Mine}
	roles, err := q.RolesOf(ctx, id)
	if err != nil {
		return now, s.Version, err
	}
	for _, r := range roles {
		now.roles = append(now.roles, staffRole{Role(r.Role), day(r.ValidUntil)})
	}
	now.left = !now.works(today)
	changes, err := q.PermissionsOf(ctx, id)
	for _, c := range changes {
		now.changes = append(now.changes, rightChange{Right(c.Permission), c.Allowed})
	}
	return now, s.Version, err
}

// saveWork makes the roles and rights in this shop what the form says. A row that stays the same is not touched,
// so the audit log shows only what changed. New rows come first: an owner who gets another role is never without one.
// A right of a pharmacist changes the lock time of the person.
func saveWork(ctx context.Context, tx *db.Tx, id int64, f staffForm) error {
	q, by := orgdb.New(tx), tx.Actor().Staff
	roles, rights := []string{}, []string{}
	if err := q.LockIdle(ctx, orgdb.LockIdleParams{Staff: &id}); err != nil {
		return err
	}
	for _, r := range f.roles {
		roles = append(roles, string(r.role))
		if err := q.SaveRole(ctx, orgdb.SaveRoleParams{Staff: id, Role: string(r.role), ValidUntil: r.validUntil, By: by}); err != nil {
			return err
		}
	}
	if err := q.DropRoles(ctx, orgdb.DropRolesParams{Staff: id, Keep: roles}); err != nil {
		return err
	}
	for _, c := range f.changes {
		rights = append(rights, string(c.right))
	}
	if err := q.DropPermissions(ctx, orgdb.DropPermissionsParams{Staff: id, Keep: rights}); err != nil {
		return err
	}
	for _, c := range f.changes {
		if err := q.SavePermission(ctx, orgdb.SavePermissionParams{Staff: id, Permission: string(c.right), Allowed: c.allowed, By: by}); err != nil {
			return err
		}
	}
	return q.LockIdle(ctx, orgdb.LockIdleParams{Staff: &id, IsNew: true})
}

// refused turns what only the database can know into words. It also holds when a check above was forgotten.
func refused(err error) error {
	if p, ok := errors.AsType[*problem.Problem](err); ok {
		return p
	}
	switch db.Violated(err) {
	case "staff_license_no_once":
		return problem.Wrong(problem.Field{Name: "licenseNo", Message: msgLicenceOne})
	case "staff_license_no_check":
		return problem.Wrong(problem.Field{Name: "licenseNo", Message: msgLicenceForm})
	case "staff_name_check":
		return problem.Wrong(problem.Field{Name: "name", Message: msgName})
	case "staff_name_once":
		return problem.Wrong(errName)
	case "staff_shop_needs_licence", "staff_permission_needs_licence":
		return problem.Wrong(problem.Field{Name: "licenseNo", Message: msgStillNeeds})
	case "shop_keeps_owner":
		return problem.Wrong(problem.Field{Name: "roles", Message: msgLastOwner})
	case "shop_keeps_account":
		return problem.Wrong(problem.Field{Name: "roles", Message: "คนนี้เป็นเจ้าของคนเดียวของสาขาที่มีบัญชีเข้าใช้ ถ้าปิดหรือลดบทบาท ทุกเครื่องของสาขาจะเข้าใช้ไม่ได้"})
	}
	return err
}
