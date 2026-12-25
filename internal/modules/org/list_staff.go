package org

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type staffLine struct {
	staffNow
	id      int64
	version int32
}

func (s *Service) listStaff(ctx context.Context, who db.Actor) (all []staffLine, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		people, err := q.ListStaff(ctx)
		if err != nil {
			return err
		}
		at := map[int64]*staffLine{}
		all = make([]staffLine, len(people))
		for i, p := range people {
			all[i] = staffLine{staffNow{staffForm{name: p.Name, licenseNo: p.LicenseNo, salesScope: p.SalesScope}, p.Active, p.Mine}, p.ID, p.Version}
			at[p.ID] = &all[i]
		}
		roles, err := q.ListRoles(ctx)
		if err != nil {
			return err
		}
		for _, r := range roles {
			at[r.StaffID].roles = append(at[r.StaffID].roles, staffRole{Role(r.Role), day(r.ValidUntil)})
		}
		changes, err := q.ListPermissions(ctx)
		if err != nil {
			return err
		}
		for _, c := range changes {
			if one := at[c.StaffID]; one != nil {
				one.changes = append(one.changes, rightChange{Right(c.Permission), c.Allowed})
			}
		}
		return nil
	})
	return all, err
}
