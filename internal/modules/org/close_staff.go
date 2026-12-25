package org

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// closeStaff closes a person in every shop, or opens them again. Their rows stay: bills and registers name them.
func (s *Service) closeStaff(ctx context.Context, who db.Actor, id int64, version int32, active bool) error {
	action := staffDeactivated
	if active {
		action = staffReactivated
	}
	return refused(s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		may, err := lockAuthority(ctx, tx, id)
		if err != nil {
			return err
		}
		now, err := readStaff(ctx, tx, id, version, may.today)
		if err != nil {
			return err
		}
		if id == who.Staff {
			return errOwnRights
		}
		if now.left { // first: it says nothing about what this shop does not see, and closes nobody elsewhere
			return errLeft
		}
		if err := may.touches(now.staffForm, true); err != nil {
			return err
		}
		switch {
		case !now.mine:
			return errOtherShops
		case now.active == active: // pressed twice
			return nil
		}
		if active { // it gives everything back
			if err := may.gives(staffForm{salesScope: ownBills}, now.staffForm); err != nil {
				return err
			}
			if taken, err := nameTaken(ctx, tx, now.name, id); err != nil {
				return err
			} else if taken {
				return problem.Wrong(errName)
			}
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		return orgdb.New(tx).SaveStaff(ctx, orgdb.SaveStaffParams{Staff: id, Name: now.name, LicenseNo: now.licenseNo, SalesScope: now.salesScope, Active: active, By: who.Staff})
	}))
}
