package org

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Session is a device that is signed in. Staff is who unlocked it, 0 while it is locked.
type Session struct {
	db.Actor
	id, unlock int64
}

// ErrLocked is for a device that is signed in, where nobody has entered a PIN.
var ErrLocked = problem.New(problem.SignedOut, "locked", "จอล็อกอยู่ เลือกชื่อแล้วใส่ PIN")

// find reads the session of a token, now. False: there is none that is good.
func (s *Service) find(ctx context.Context, token string) (at Session, ok bool, err error) {
	if token == "" {
		return at, false, nil
	}
	err = s.db.Unscoped(ctx, "sign-in", func(ctx context.Context, tx *db.Tx) error {
		r, err := orgdb.New(tx).SessionOf(ctx, digest(token))
		if db.NoRow(err) {
			return nil
		}
		at, ok = Session{db.Actor{Shop: r.ShopID, Staff: r.StaffID, Device: r.DeviceID}, r.SessionID, r.UnlockID}, err == nil
		return err
	})
	return at, ok && err == nil, err
}

type deviceForm struct {
	login, password string
	shop, device    *int64
	name            *string // of a new device
	takeOver        bool
}

// shopChoice is a shop that an owner may sign a device in to.
type shopChoice struct {
	id      int64
	name    string
	devices []orgdb.ListDevicesRow
}

var (
	errInUse      = problem.New(problem.Conflict, "device_in_use", "มีเบราว์เซอร์อื่นเข้าใช้เป็นเครื่องนี้อยู่ ถ้าแทนที่ เบราว์เซอร์นั้นจะใช้ต่อไม่ได้")
	errDeviceName = problem.Wrong(problem.Field{Name: "newDevice", Message: "ใส่ชื่อเครื่อง ไม่เกิน 60 ตัวอักษร"})
	errDeviceSame = problem.Wrong(problem.Field{Name: "newDevice", Message: "สาขานี้มีเครื่องชื่อนี้แล้ว ตั้งชื่ออื่น หรือเลือกเครื่องเดิม"})
	errOneDevice  = problem.Wrong(problem.Field{Name: "deviceId", Message: "เลือกเครื่องเดิมหรือตั้งชื่อเครื่องใหม่ อย่างใดอย่างหนึ่ง"})
)

// signIn makes the browser whose cookie holds old a device of a shop. It gives a new token, or what there is to choose.
func (s *Service) signIn(ctx context.Context, old string, f deviceForm) (token string, choices []shopChoice, err error) {
	if f.device != nil && f.name != nil {
		return "", nil, errOneDevice
	}
	if f.name != nil {
		name := plain(*f.name)
		if f.name = &name; !readable(name, 60) {
			return "", nil, errDeviceName
		}
	}
	owner, err := s.proveOwner(ctx, s.outside, old, f.login, f.password)
	if err != nil {
		return "", nil, err
	}
	before, _, err := s.find(ctx, old)
	if err != nil {
		return "", nil, err
	}
	shops, err := s.ownedShops(ctx, owner.staff, before.id)
	if err != nil {
		return "", nil, err
	}
	if len(shops) == 0 {
		return "", nil, errWrongLogin
	}
	if f.shop != nil {
		shops = slices.DeleteFunc(shops, func(one shopChoice) bool { return one.id != *f.shop })
		if len(shops) == 0 {
			return "", nil, errNoShop
		}
	}
	if len(shops) > 1 || f.device == nil && f.name == nil {
		return "", shops, nil
	}
	who := db.Actor{Shop: shops[0].id, Staff: owner.staff}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		if err := q.LockDevices(ctx); err != nil {
			return err
		}
		if may, err := lockAuthority(ctx, tx); err != nil {
			return err
		} else if err := owner.holds(ctx, tx, may); err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, deviceSignedIn, ""); err != nil {
			return err
		}
		device, err := chooseDevice(ctx, tx, f, owner.staff, before.id)
		if err != nil {
			return err
		}
		left := int64(0)
		if before.Shop == who.Shop { // this browser stops being the other device
			left = before.id
		}
		if err := endSession(ctx, tx, owner.staff, device, left); err != nil {
			return err
		}
		token = newToken()
		return q.AddSession(ctx, orgdb.AddSessionParams{Device: device, Staff: owner.staff, TokenHash: digest(token)})
	})
	if err != nil {
		return "", nil, err
	}
	if before.id != 0 && before.Shop != who.Shop {
		// This owner may have no part in the shop that the browser leaves, so nobody of that shop does it. When it
		// fails, the browser hears so and stays there.
		leaves := db.Actor{Shop: before.Shop, Device: before.Device, Job: "sign-in"}
		if err := s.db.Write(ctx, leaves, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, deviceSignedOut, ""); err != nil {
				return err
			}
			return endSession(ctx, tx, owner.staff, 0, before.id)
		}); err != nil {
			return "", nil, err
		}
	}
	return token, nil, nil
}

// signOut ends the session of a device. It takes the account of an owner, or anybody at the counter could stop the shop.
func (s *Service) signOut(ctx context.Context, at Session, token, login, password string) error {
	owner, err := s.proveOwner(ctx, s.inside, token, login, password)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, db.Actor{Shop: at.Shop, Staff: owner.staff, Device: at.Device}, func(ctx context.Context, tx *db.Tx) error {
		if may, err := lockAuthority(ctx, tx); err != nil {
			return err
		} else if err := owner.holds(ctx, tx, may); err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, deviceSignedOut, ""); err != nil {
			return err
		}
		return endSession(ctx, tx, owner.staff, 0, at.id)
	})
}

// endSession ends the session of a device, or the one with this id, and who works in it. The session first: a PIN on
// its way there waits for this row, or finds it ended.
func endSession(ctx context.Context, tx *db.Tx, by, device, session int64) error {
	q := orgdb.New(tx)
	if err := q.EndSession(ctx, orgdb.EndSessionParams{By: by, Device: device, Session: session}); err != nil {
		return err
	}
	return q.LockScreens(ctx, orgdb.LockScreensParams{Why: "signed_out", Device: device})
}

// chooseDevice finds or adds the device of the form, after LockDevices. Mine is the session of the browser that asks.
func chooseDevice(ctx context.Context, tx *db.Tx, f deviceForm, owner, mine int64) (int64, error) {
	q := orgdb.New(tx)
	if f.device == nil {
		if err := mayAdd(ctx, q, owner); err != nil {
			return 0, err
		}
		n, err := q.CountDevices(ctx)
		if err != nil {
			return 0, err
		}
		point, err := db.PointOf(ctx, tx)
		if err != nil {
			return 0, err
		}
		id, err := q.AddDevice(ctx, orgdb.AddDeviceParams{Code: deviceCode(n), Name: *f.name, By: owner, Epoch: point.Epoch})
		if db.Violated(err) == "device_name_once" {
			return 0, errDeviceSame
		}
		return id, err
	}
	all, err := q.ListDevices(ctx, mine)
	if err != nil {
		return 0, err
	}
	i := slices.IndexFunc(all, func(d orgdb.ListDevicesRow) bool { return d.ID == *f.device })
	switch {
	case i < 0:
		return 0, errNoShop
	case all[i].InUse && !f.takeOver:
		return 0, errInUse
	}
	return all[i].ID, nil
}

// deviceCode of the device after n others: A to Z, then AA.
func deviceCode(n int64) (code string) {
	for n++; n > 0; n = (n - 1) / 26 {
		code = string(rune('A'+(n-1)%26)) + code
	}
	return code
}

// ownedShops are the shops that somebody owns and may manage today. Mine is the session of the browser that asks.
func (s *Service) ownedShops(ctx context.Context, staff, mine int64) (all []shopChoice, err error) {
	ids, err := s.db.ShopsOf(ctx, staff)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		err := s.db.Read(ctx, db.Actor{Shop: id, Staff: staff}, func(ctx context.Context, r db.Reader) error {
			q := orgdb.New(r)
			now, err := q.Working(ctx, staff)
			if db.NoRow(err) {
				return nil
			} else if err != nil {
				return err
			}
			if p := personOf(now); p.until(Owner) == "" || p.rights()[ManageShop] == "" {
				return nil
			}
			one := shopChoice{id: id}
			if one.name, err = q.ShopName(ctx); err != nil {
				return err
			}
			one.devices, err = q.ListDevices(ctx, mine)
			all = append(all, one)
			return err
		})
		if err != nil {
			return nil, err
		}
	}
	return all, nil
}
