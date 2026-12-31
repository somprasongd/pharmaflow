package org

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var (
	// ErrForbidden is for somebody who is signed in and lacks the right.
	ErrForbidden = problem.New(problem.Forbidden, "forbidden", "คุณไม่มีสิทธิ์ทำรายการนี้ ให้เจ้าของร้านเปิดสิทธิ์หรือทำให้")

	errOwnerOnly   = problem.New(problem.Forbidden, "owner_only", "เฉพาะเจ้าของที่จัดการพนักงานที่เป็นเจ้าของได้")
	errHoldsMore   = problem.New(problem.Forbidden, "holds_more", "พนักงานคนนี้มีสิทธิ์มากกว่าคุณในสาขานี้ ให้เจ้าของจัดการ")
	errStaysLonger = problem.New(problem.Forbidden, "stays_longer", "พนักงานคนนี้อยู่ในสาขานี้นานกว่าวันสุดท้ายของคุณ ให้เจ้าของที่อยู่นานกว่าจัดการ")
	errGivesMore   = problem.New(problem.Forbidden, "gives_more", "คุณให้หรือเปลี่ยนได้เฉพาะสิทธิ์ที่คุณมีในสาขานี้ ให้เจ้าของทำ")
	errGivesLonger = problem.New(problem.Forbidden, "gives_longer", "ให้บทบาทหรือสิทธิ์นานกว่าวันสุดท้ายของคุณในสาขานี้ไม่ได้ ให้เจ้าของที่อยู่นานกว่าทำ")
	errOwnRights   = problem.New(problem.Forbidden, "own_rights", "ลดบทบาทหรือสิทธิ์ของตัวเอง หรือปิดการใช้งานตัวเองไม่ได้ ให้เจ้าของอีกคนทำ")
	errOwnMore     = problem.New(problem.Forbidden, "own_rights", "เพิ่มหรือเปลี่ยนบทบาทและสิทธิ์ของตัวเองไม่ได้ ให้เจ้าของทำ")
	errOwnLastDay  = problem.New(problem.Forbidden, "own_last_day", "ยืดวันสุดท้ายของตัวเอง หรือให้บทบาทตัวเองนานกว่านั้นไม่ได้ ให้เจ้าของอีกคนทำ")
)

// authority is what the caller may do to others in this shop, read in the transaction that writes: what the
// request was let in with may be gone by now.
type authority struct {
	owner    lastDay // as an owner, "" for somebody who is none
	stays    lastDay // in this shop
	allBills bool
	held     map[Right]lastDay
	today    string
}

// lockAuthority locks the caller and the person to change, and then reads what the caller may do. Whoever takes a
// right from the caller at this moment comes before it, and counts, or after all of it. Both are locked at once in
// one order, so two people who change each other do not wait for each other.
func lockAuthority(ctx context.Context, tx *db.Tx, staff ...int64) (a authority, err error) {
	q := orgdb.New(tx)
	if err := lockCaller(ctx, tx, q, staff...); err != nil {
		return a, err
	}
	return readAuthority(ctx, q, tx.Actor().Staff)
}

func lockCaller(ctx context.Context, tx *db.Tx, q *orgdb.Queries, staff ...int64) error {
	me := tx.Actor()
	if err := q.LockPeople(ctx, append(staff, me.Staff)); err != nil {
		return err
	}
	if me.Device != 0 { // none yet while it signs in
		if _, err := q.LockSessionOfDevice(ctx, me.Device); db.NoRow(err) { // revoked or signed out after the guard let it in
			return errSignedOut
		} else if err != nil {
			return err
		}
	}
	return nil
}

// LockRights is for a command of another module, before it locks anything else: like lockAuthority, but it refuses a
// caller who does not have all of these rights any more.
func LockRights(ctx context.Context, tx *db.Tx, rights ...Right) error {
	held, err := lockHeld(ctx, tx)
	for _, r := range rights {
		if err == nil && held[r] == "" {
			err = ErrForbidden
		}
	}
	return err
}

// LockOneRight is LockRights for a command that any one of these rights is enough for.
func LockOneRight(ctx context.Context, tx *db.Tx, rights ...Right) error {
	held, err := lockHeld(ctx, tx)
	if err == nil && !slices.ContainsFunc(rights, func(r Right) bool { return held[r] != "" }) {
		err = ErrForbidden
	}
	return err
}

func lockHeld(ctx context.Context, tx *db.Tx, staff ...int64) (map[Right]lastDay, error) {
	q := orgdb.New(tx)
	if err := lockCaller(ctx, tx, q, staff...); err != nil {
		return nil, err
	}
	return heldBy(ctx, q, tx.Actor().Staff)
}

// StillMay refuses a read of another module to a caller who lost this right after the guard let them in.
func StillMay(ctx context.Context, r db.Reader, right Right) error {
	held, err := heldBy(ctx, orgdb.New(r), r.Actor().Staff)
	if err == nil && held[right] == "" {
		err = ErrForbidden
	}
	return err
}

func heldBy(ctx context.Context, q *orgdb.Queries, staff int64) (map[Right]lastDay, error) {
	now, err := q.Working(ctx, staff)
	if db.NoRow(err) {
		return nil, errSignedOut
	} else if err != nil {
		return nil, err
	}
	return personOf(now).rights(), nil
}

// readAuthority is what somebody who may manage the shop may do now. Somebody else is refused.
func readAuthority(ctx context.Context, q *orgdb.Queries, staff int64) (a authority, err error) {
	now, err := q.Working(ctx, staff)
	if db.NoRow(err) {
		return a, errSignedOut
	} else if err != nil {
		return a, err
	}
	p := personOf(now)
	a = authority{p.until(Owner), p.stays(), now.SalesScope != ownBills, p.rights(), now.Today}
	if a.held[ManageShop] == "" {
		return a, ErrForbidden
	}
	return a, nil
}

// allows refuses what the caller may not do to somebody else.
func (a authority) allows(from, to staffForm) error {
	if err := a.touches(from, !sameWork(from, to)); err != nil {
		return err
	}
	if err := a.gives(from, to); err != nil {
		return err
	}
	// Also what makes no difference today: it would, when a role changes later.
	for _, r := range changedRights(from, to) {
		if a.owner == "" && a.held[r] == "" {
			return errGivesMore
		}
	}
	return nil
}

// touches refuses to change somebody who has more than the caller. Time counts: one who stays longer has more. It also
// counts a role that has ended, because it can be opened again. An owner may change everybody, but not the work of an
// owner who stays longer: the shop would be left to somebody who goes.
func (a authority) touches(who staffForm, work bool) error {
	them := who.person()
	switch {
	case a.owner != "" && work && them.until(Owner) > a.owner:
		return errStaysLonger
	case a.owner != "":
		return nil
	case who.has(Owner):
		return errOwnerOnly
	case !a.allBills && who.salesScope != ownBills:
		return errHoldsMore
	}
	longer := them.stays() > a.stays
	for r, last := range them.rights() {
		if a.held[r] == "" {
			return errHoldsMore
		}
		longer = longer || last > a.held[r]
	}
	if longer {
		return errStaysLonger
	}
	return nil
}

// gives refuses more, or for longer, than the caller has. Otherwise a manager would make a second person with every
// right and work as that one, or somebody with a last day would stay through a second person. An owner may give every
// right, as long as they are the owner. What was there before is not given.
func (a authority) gives(from, to staffForm) error {
	before, after := from.person(), to.person()
	switch {
	case a.owner != "":
	case to.has(Owner):
		return errOwnerOnly
	case !a.allBills && to.salesScope != ownBills && from.salesScope == ownBills:
		return errGivesMore
	}
	longer := false
	for _, r := range to.roles {
		most := a.stays
		if r.role == Owner {
			most = a.owner
		}
		last := after.until(r.role)
		longer = longer || last > before.until(r.role) && last > most
	}
	had := before.rights()
	for r, last := range after.rights() {
		if last <= had[r] {
			continue
		}
		most := max(a.owner, a.held[r])
		if most == "" {
			return errGivesMore
		}
		longer = longer || last > most
	}
	if longer {
		return errGivesLonger
	}
	return nil
}

// changesOwn refuses what nobody may do to themselves. Somebody who takes away their own rights cannot give them back,
// and nobody stays longer than somebody else decided. An owner may add to their own rights, because a shop with one
// owner has nobody else to make them the pharmacist. Others may not: they would raise themselves.
func (a authority) changesOwn(from, to staffForm) error {
	before, after := from.person(), to.person()
	for _, r := range from.roles {
		if after.until(r.role) > before.until(r.role) {
			return errOwnLastDay
		}
	}
	switch {
	case takesAway(from, to):
		return errOwnRights
	case a.owner == "" && !sameWork(from, to):
		return errOwnMore
	case a.gives(from, to) != nil: // an owner with a last day
		return errOwnLastDay
	}
	return nil
}

// changedRights are the rights that are not changed for one person in the same way in both.
func changedRights(a, b staffForm) (all []Right) {
	in := func(f staffForm) map[rightChange]bool {
		m := map[rightChange]bool{}
		for _, c := range f.changes {
			m[c] = true
		}
		return m
	}
	before, after := in(a), in(b)
	for c := range before {
		if !after[c] {
			all = append(all, c.right)
		}
	}
	for c := range after {
		if !before[c] {
			all = append(all, c.right)
		}
	}
	return all
}
