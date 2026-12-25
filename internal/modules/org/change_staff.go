package org

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// changeStaff saves the whole form. The roles and rights are those of this shop: other shops keep theirs.
func (s *Service) changeStaff(ctx context.Context, who db.Actor, id int64, version int32, f staffForm) error {
	return refused(s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		may, err := lockAuthority(ctx, tx, id)
		if err != nil {
			return err
		}
		now, err := readStaff(ctx, tx, id, version, may.today)
		if err != nil {
			return err
		}
		f := f
		if now.left { // the shop does not see the number and the view of bills, so the form cannot mean to change them
			if may.owner == "" && !may.allBills { // and the answer does not say which bills this one saw
				return errHoldsMore
			}
			if f.licenseNo == nil {
				f.licenseNo = now.licenseNo
			}
			f.salesScope = now.salesScope
		}
		wrong := f.clean() // after that: a role may need the number that the form does not know
		if now.left && !f.works(may.today) && (f.name != now.name || !same(f.licenseNo, now.licenseNo)) {
			return errLeft
		}
		allows := may.allows
		if id == who.Staff {
			allows = may.changesOwn
		}
		if err := allows(now.staffForm, f); err != nil {
			return err
		}
		if !now.mine && (f.name != now.name || !same(f.licenseNo, now.licenseNo) || f.salesScope != now.salesScope) {
			return errOtherShops
		}
		if now.active && f.works(may.today) {
			if taken, err := nameTaken(ctx, tx, f.name, id); err != nil {
				return err
			} else if taken {
				wrong = append(wrong, errName)
			}
		}
		if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		if err := audit.Do(ctx, tx, staffChanged, ""); err != nil {
			return err
		}
		save := func() error {
			return q.SaveStaff(ctx, orgdb.SaveStaffParams{Staff: id, Name: f.name, LicenseNo: f.licenseNo, SalesScope: f.salesScope, Active: now.active, By: who.Staff})
		}
		work := func() error { return saveWork(ctx, tx, id, f) }
		// org.keep_name looks at once: a new name is there before a role that opens, and after one that ends.
		steps := []func() error{save, work}
		if !f.works(may.today) {
			steps = []func() error{work, save}
		}
		for _, step := range steps {
			if err := step(); err != nil {
				return err
			}
		}
		return nil
	}))
}
