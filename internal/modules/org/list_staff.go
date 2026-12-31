package org

import (
	"context"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// staffLine of somebody who left has no licence number, view of bills, active or mine.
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
			all[i] = staffLine{staffNow{staffForm: staffForm{name: p.Name, licenseNo: p.LicenseNo, salesScope: p.SalesScope}, active: p.Active, mine: p.Mine}, p.ID, p.Version}
			at[p.ID] = &all[i]
		}
		roles, err := q.ListRoles(ctx)
		if err != nil {
			return err
		}
		for _, r := range roles {
			at[r.StaffID].roles = append(at[r.StaffID].roles, staffRole{Role(r.Role), day(r.ValidUntil)})
		}
		for i, one := range all { // what is new about somebody who left is not for this shop
			if !one.works(people[i].Today) {
				all[i].left, all[i].licenseNo, all[i].salesScope, all[i].active, all[i].mine = true, nil, "", false, false
			}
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
		// By name, in three groups. It uses what the answer shows, so the place in the list does not say more.
		group := func(l staffLine) int {
			switch {
			case l.left:
				return 2
			case !l.active:
				return 1
			}
			return 0
		}
		slices.SortStableFunc(all, func(a, b staffLine) int { return group(a) - group(b) })
		return nil
	})
	return all, err
}

// Today is the Thai day of today, such as 2026-12-31. It stays the same until the transaction ends.
func Today(ctx context.Context, r db.Reader) (string, error) { return orgdb.New(r).Today(ctx) }

// NameOf is what somebody of the group is called now, for a record that says who did something. nil: nobody of the group.
// Send it only with something that the reader may see.
func NameOf(ctx context.Context, r db.Reader, staff int64) (*string, error) {
	names, err := orgdb.New(r).NameOfStaff(ctx, staff)
	if err != nil || len(names) == 0 {
		return nil, err
	}
	return &names[0], nil
}

// NamesHere is what those of these people are called now who have or had a role in this shop, by their numbers. For numbers
// that nobody checked, such as those that a device sent.
func NamesHere(ctx context.Context, r db.Reader, staff []int64) (map[int64]string, error) {
	rows, err := orgdb.New(r).NamesOfShop(ctx, staff)
	names := map[int64]string{}
	for _, one := range rows {
		names[one.ID] = one.Name
	}
	return names, err
}

// DeviceNames is what the devices of this shop are called now, also those that were revoked.
func DeviceNames(ctx context.Context, r db.Reader) (map[int64]string, error) {
	all, err := Devices(ctx, r)
	names := map[int64]string{}
	for id, one := range all {
		names[id] = one.Name
	}
	return names, err
}

// Device is one of this shop. A revoked one may have the name of another, but never its code.
type Device struct {
	Name, Code string
	IsRevoked  bool // nothing comes from it any more
}

// SeenDevices is when each device of the shop of r was last signed in, or somebody last worked on it with the server.
func SeenDevices(ctx context.Context, r db.Reader) (map[int64]time.Time, error) {
	rows, err := orgdb.New(r).ReadRegister(ctx, 0)
	at := map[int64]time.Time{}
	for _, one := range rows {
		at[one.ID] = one.SeenAt.Time
	}
	return at, err
}

// Devices are those of DeviceNames.
func Devices(ctx context.Context, r db.Reader) (map[int64]Device, error) {
	rows, err := orgdb.New(r).NamesOfDevices(ctx)
	all := map[int64]Device{}
	for _, one := range rows {
		all[one.ID] = Device{one.Name, one.Code, one.IsRevoked}
	}
	return all, err
}
