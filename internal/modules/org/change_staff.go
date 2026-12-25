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
	wrong := f.clean()
	return refused(s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		may, err := lockAuthority(ctx, tx, id)
		if err != nil {
			return err
		}
		now, err := readStaff(ctx, tx, id, version)
		if err != nil {
			return err
		}
		newName := f.name != now.name || !same(f.licenseNo, now.licenseNo)
		if id != who.Staff {
			if err := may.allows(now.staffForm, f); err != nil {
				return err
			}
		}
		switch {
		// Somebody who takes away their own rights cannot give them back. An owner may add to their own, because a
		// shop with one owner has nobody else to make them the pharmacist. Others may not: they would raise themselves.
		case id == who.Staff && (takesAway(now.staffForm, f) || !may.owner && (!sameWork(now.staffForm, f) || len(changedRights(now.staffForm, f)) > 0)):
			return errOwnRights
		case !now.mine && (newName || f.salesScope != now.salesScope):
			return errOtherShops
		}
		wrong := wrong
		if now.active && f.name != now.name {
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
		if newName {
			if err := q.KeepName(ctx, orgdb.KeepNameParams{Staff: id, By: who.Staff}); err != nil {
				return err
			}
		}
		save := func() error {
			return q.SaveStaff(ctx, orgdb.SaveStaffParams{Staff: id, Name: f.name, LicenseNo: f.licenseNo, SalesScope: f.salesScope, Active: now.active, By: who.Staff})
		}
		work := func() error { return saveWork(ctx, tx, id, f) }
		// The database wants the licence number before the role, and the role gone before the number.
		steps := []func() error{save, work}
		if f.licenseNo == nil {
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
