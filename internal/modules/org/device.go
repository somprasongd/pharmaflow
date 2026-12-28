package org

import (
	"context"
	"fmt"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mostDevices is how many devices one owner may add in 24 hours, over all shops. The first of a shop that has none can
// always be added, and counts: a shop is never left without a way in.
const mostDevices = 5

var (
	errRevoked = problem.New(problem.Conflict, "device_revoked", "เครื่องนี้ถูกเพิกถอนแล้ว แก้ไขหรือใช้ต่อไม่ได้")
	errReason  = problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผล ไม่เกิน 200 ตัวอักษร"})
)

// devices is the register of the shop, also with the revoked ones.
func (s *Service) devices(ctx context.Context, who db.Actor) (all []orgdb.ReadRegisterRow, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		if _, err := readAuthority(ctx, q, who.Staff); err != nil { // the right may be gone since the guard looked
			return err
		}
		all, err = q.ReadRegister(ctx, 0)
		return err
	})
	return all, err
}

// lockDevice reads one device after LockDevices and lockAuthority, in this order as in signIn.
func lockDevice(ctx context.Context, tx *db.Tx, id int64, staff ...int64) (d orgdb.ReadRegisterRow, may authority, err error) {
	q := orgdb.New(tx)
	if err := q.LockDevices(ctx); err != nil {
		return d, may, err
	}
	if may, err = lockAuthority(ctx, tx, staff...); err != nil {
		return d, may, err
	}
	if id <= 0 { // what a request can say. 0 would be all of them
		return d, may, errNoShop
	}
	all, err := q.ReadRegister(ctx, id)
	if err == nil && len(all) == 0 {
		err = errNoShop
	}
	if err != nil {
		return d, may, err
	}
	return all[0], may, nil
}

func (s *Service) renameDevice(ctx context.Context, who db.Actor, id int64, version int32, name string) error {
	name = plain(name)
	err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		now, _, err := lockDevice(ctx, tx, id)
		switch {
		case err != nil:
			return err
		case now.RevokedAt.Valid:
			return errRevoked
		case now.Name == name: // also sent again, because the first answer was lost
			return nil
		case now.Version != version:
			return errDetailsChanged
		case !readable(name, 60):
			return problem.Wrong(problem.Field{Name: "name", Message: errDeviceName.Fields[0].Message})
		}
		if err := audit.Do(ctx, tx, deviceRenamed, ""); err != nil {
			return err
		}
		return orgdb.New(tx).RenameDevice(ctx, orgdb.RenameDeviceParams{Device: id, Name: name, By: who.Staff})
	})
	if db.Violated(err) == "device_name_once" {
		return problem.Wrong(problem.Field{Name: "name", Message: "สาขานี้มีเครื่องชื่อนี้แล้ว ตั้งชื่ออื่น"})
	}
	return err
}

// revokeDevice stops a device for good, and gives whose PIN was typed there. Like signOut it takes the account of an
// owner: anybody at a screen that is open could stop the shop otherwise, and nobody can undo this.
func (s *Service) revokeDevice(ctx context.Context, at Session, token string, id int64, reason, login, password string) (changePIN []orgdb.WhoUsedDeviceRow, err error) {
	if reason = plain(reason); !readable(reason, 200) {
		return nil, errReason
	}
	owner, err := s.proveOwner(ctx, s.inside, token, login, password)
	if err != nil {
		return nil, err
	}
	err = s.db.Write(ctx, db.Actor{Shop: at.Shop, Staff: owner.staff, Device: at.Device}, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		now, may, err := lockDevice(ctx, tx, id, at.Staff)
		if err != nil {
			return err
		} else if err := owner.holds(ctx, tx, may); err != nil {
			return err
		}
		if _, err := readAuthority(ctx, q, at.Staff); err != nil { // who unlocked the device that asks
			return err
		}
		if !now.RevokedAt.Valid {
			if day, err := q.DevicesOfDay(ctx, orgdb.DevicesOfDayParams{Owner: owner.staff, But: id, Most: mostDevices}); err != nil {
				return err
			} else if day.Made >= mostDevices && !day.Others {
				return problem.New(problem.Conflict, "last_device", fmt.Sprintf("สาขานี้เหลือเครื่องนี้เครื่องเดียว และบัญชีนี้ตั้งเครื่องใหม่ครบ %d เครื่องใน 24 ชั่วโมงแล้ว เพิกถอนได้ในอีกราว %d ชั่วโมง ระหว่างนี้ให้ออกจากบัญชีร้านแทน", mostDevices, day.Hours))
			}
			if err := audit.Do(ctx, tx, deviceRevoked, reason); err != nil {
				return err
			}
			if err := endSession(ctx, tx, owner.staff, id, 0); err != nil {
				return err
			}
			if err := q.RevokeDevice(ctx, orgdb.RevokeDeviceParams{Device: id, By: owner.staff, Reason: reason}); err != nil {
				return err
			}
		}
		changePIN, err = q.WhoUsedDevice(ctx, id)
		return err
	})
	return changePIN, err
}

// mayAdd refuses one device too many of an owner in a day. After lockAuthority, so that two shops do not count at once.
func mayAdd(ctx context.Context, q *orgdb.Queries, owner int64) error {
	day, err := q.DevicesOfDay(ctx, orgdb.DevicesOfDayParams{Owner: owner, Most: mostDevices})
	if err != nil || day.Made < mostDevices || !day.Others {
		return err
	}
	return problem.New(problem.Conflict, "devices_used", fmt.Sprintf("บัญชีนี้ตั้งเครื่องใหม่ครบ %d เครื่องใน 24 ชั่วโมงแล้ว ตั้งเพิ่มได้ในอีกราว %d ชั่วโมง หรือเลือกเครื่องเดิม", mostDevices, day.Hours))
}

// DeviceCode is the code of the device that asked, for the number of a document that it makes. A code is never used again,
// so neither is such a number.
func DeviceCode(ctx context.Context, r db.Reader) (string, error) {
	row, err := orgdb.New(r).ReadDevice(ctx, r.Actor().Device)
	if db.NoRow(err) { // revoked after the guard let it in
		return "", errSignedOut
	}
	return row.Code, err
}

// DeviceAddedAt is when the device that asked was added. A server that was restored gives the numbers of devices that were added
// after the backup once more, and this tells the two apart.
func DeviceAddedAt(ctx context.Context, r db.Reader) (time.Time, error) {
	row, err := orgdb.New(r).ReadDevice(ctx, r.Actor().Device)
	return row.CreatedAt.Time, err
}

// HasDevicesFromBefore reports whether this shop has a device that another database added, so that this one was restored from a
// backup since, and may have forgotten what it gave to any device, also to one that is not here any more.
func HasDevicesFromBefore(ctx context.Context, r db.Reader, now db.Point) (bool, error) {
	return orgdb.New(r).HasDevicesFromBefore(ctx, now.Epoch)
}
