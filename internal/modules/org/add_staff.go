package org

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

func (s *Service) addStaff(ctx context.Context, who db.Actor, f staffForm) (id int64, err error) {
	wrong := f.clean()
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		may, err := lockAuthority(ctx, tx)
		if err != nil {
			return err
		}
		if err := may.allows(staffForm{salesScope: ownBills}, f); err != nil { // nobody holds nothing
			return err
		}
		wrong := wrong
		if f.works(may.today) {
			if taken, err := nameTaken(ctx, tx, f.name, 0); err != nil {
				return err
			} else if taken {
				wrong = append(wrong, errName)
			}
		}
		if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		if err := audit.Do(ctx, tx, staffAdded, ""); err != nil {
			return err
		}
		if id, err = q.AddStaff(ctx, orgdb.AddStaffParams{Name: f.name, LicenseNo: f.licenseNo, SalesScope: f.salesScope, By: who.Staff}); err != nil {
			return err
		}
		return saveWork(ctx, tx, id, f)
	})
	return id, refused(err)
}
