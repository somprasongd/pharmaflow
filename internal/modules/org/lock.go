package org

import (
	"context"
	"maps"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// unlock opens a device for one person. Whoever used it before is done.
func (s *Service) unlock(ctx context.Context, at Session, staff int64, pin string) error {
	if !pinForm.MatchString(pin) {
		return badPIN("pin", msgPINForm)
	}
	who := db.Actor{Shop: at.Shop, Staff: staff, Device: at.Device}
	return s.try(ctx, who, byUnlock, pin, nil, func(ctx context.Context, tx *db.Tx, _ int64) error {
		q := orgdb.New(tx)
		if _, err := q.LockSession(ctx, at.id); db.NoRow(err) { // another browser became this device meanwhile
			return errSignedOut
		} else if err != nil {
			return err
		}
		if err := q.LockScreens(ctx, orgdb.LockScreensParams{Why: "next_person", Device: at.Device}); err != nil {
			return err
		}
		return q.Unlock(ctx, orgdb.UnlockParams{Device: at.Device, Session: at.id, Staff: staff})
	})
}

func (s *Service) lock(ctx context.Context, at Session) error {
	return s.db.Write(ctx, at.Actor, func(ctx context.Context, tx *db.Tx) error { return orgdb.New(tx).LockScreen(ctx, at.unlock) })
}

// stayActive says that somebody is there. A request by itself says nothing: a page asks for new data by itself too.
func (s *Service) stayActive(ctx context.Context, at Session) error {
	return s.db.Write(ctx, at.Actor, func(ctx context.Context, tx *db.Tx) error { return orgdb.New(tx).StayActive(ctx, at.unlock) })
}

type lockScreen struct {
	shop, device string
	theme, mode  string
	people       []orgdb.ListPeopleRow
}

// lockScreen is what a locked device may know: names to choose from, and nothing else about anybody, and how it should look.
func (s *Service) lockScreen(ctx context.Context, at Session) (l lockScreen, err error) {
	who := db.Actor{Shop: at.Shop, Device: at.Device, Job: "lock-screen"} // nobody has said who they are
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		d, err := q.ReadDevice(ctx, at.Device)
		if db.NoRow(err) { // revoked after the guard let it in
			return errSignedOut
		} else if err != nil {
			return err
		}
		l.device = d.Name
		if l.shop, err = q.ShopName(ctx); err != nil {
			return err
		}
		look, err := q.ReadSettings(ctx, []string{themeKey})
		if err != nil {
			return err
		}
		mode, err := q.ReadColorMode(ctx, at.Device)
		if err != nil {
			return err
		}
		l.theme, l.mode = look[0].Value, mode.Value
		l.people, err = q.ListPeople(ctx)
		return err
	})
	return l, err
}

type myself struct {
	name, shop  string
	device      orgdb.ReadDeviceRow
	idleSeconds int32
	roles       []string
	rights      []Right
}

func (s *Service) me(ctx context.Context, who Caller) (m myself, err error) {
	m.rights = slices.Sorted(maps.Keys(who.rights))
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		one, err := q.Me(ctx, who.Staff)
		if db.NoRow(err) { // closed after the guard let them in
			return ErrLocked
		} else if err != nil {
			return err
		}
		m.name, m.idleSeconds, m.roles = one.Name, one.IdleSeconds, one.Roles
		if m.shop, err = q.ShopName(ctx); err != nil {
			return err
		}
		if m.device, err = q.ReadDevice(ctx, who.Device); db.NoRow(err) {
			return errSignedOut
		}
		return err
	})
	return m, err
}
