package org

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var (
	// ErrForbidden is for somebody who is signed in and lacks the right.
	ErrForbidden = problem.New(problem.Forbidden, "forbidden", "คุณไม่มีสิทธิ์ทำรายการนี้ ให้เจ้าของร้านเปิดสิทธิ์หรือทำให้")

	errOwnerOnly = problem.New(problem.Forbidden, "owner_only", "เฉพาะเจ้าของที่จัดการพนักงานที่เป็นเจ้าของได้")
	errHoldsMore = problem.New(problem.Forbidden, "holds_more", "พนักงานคนนี้มีสิทธิ์มากกว่าคุณในสาขานี้ ให้เจ้าของจัดการ")
	errGivesMore = problem.New(problem.Forbidden, "gives_more", "คุณให้หรือเปลี่ยนได้เฉพาะสิทธิ์ที่คุณมีในสาขานี้ ให้เจ้าของทำ")
)

// authority is what the caller may do to others in this shop, read in the transaction that writes: what the
// request was let in with may be gone by now.
type authority struct {
	owner    bool
	allBills bool
	held     map[Right]bool
}

// lockAuthority locks the caller and the person to change, and then reads what the caller may do. Whoever takes a
// right from the caller at this moment comes before it, and counts, or after all of it. Both are locked at once in
// one order, so two people who change each other do not wait for each other.
func lockAuthority(ctx context.Context, tx *db.Tx, staff ...int64) (a authority, err error) {
	q, me := orgdb.New(tx), tx.Actor().Staff
	if err := q.LockPeople(ctx, append(staff, me)); err != nil {
		return a, err
	}
	now, err := q.Working(ctx, me)
	if db.NoRow(err) {
		return a, errSignedOut
	} else if err != nil {
		return a, err
	}
	p := personOf(now)
	a = authority{p.has(Owner), now.SalesScope != ownBills, p.rights()}
	if !a.held[ManageShop] {
		return a, ErrForbidden
	}
	return a, nil
}

// allows refuses what the caller may not do to somebody else. Nobody gives what they do not have, or a manager
// would make a second person with every right, and work as that one. An owner may do everything.
func (a authority) allows(from, to staffForm) error {
	switch {
	case a.owner:
		return nil
	case from.has(Owner) || to.has(Owner):
		return errOwnerOnly
	case !a.covers(from):
		return errHoldsMore
	case !a.covers(to):
		return errGivesMore
	}
	// Also what makes no difference today: it would, when a role changes later.
	for _, r := range changedRights(from, to) {
		if !a.held[r] {
			return errGivesMore
		}
	}
	return nil
}

// covers reports whether the caller has every right of f. It counts a role that has ended: it can be opened again.
func (a authority) covers(f staffForm) bool {
	for r := range f.rights() {
		if !a.held[r] {
			return false
		}
	}
	return a.allBills || f.salesScope == ownBills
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
