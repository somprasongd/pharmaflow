package org

import (
	"context"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const themeKey = "theme"

type knownSetting struct {
	key, action string
	wrong       string // said when the database refuses the value
	isLockTime  bool
}

// shopSettings are the settings of a shop that this version knows. What each may be is in the database, in the check
// shop_setting_known, and its default in org.setting. An entry of the audit log about a new value does not name the
// key, so each has its own action.
var shopSettings = []knownSetting{
	{themeKey, themeChanged, "เลือกธีมจากรายการของโปรแกรม", false},
	{"pharmacist_lock_minutes", pharmacistLockChanged, "ใส่จำนวนเต็ม 1 ถึง 5 นาที ปิดการล็อกจอไม่ได้", true},
	{"other_lock_minutes", otherLockChanged, "ใส่จำนวนเต็ม 1 ถึง 15 นาที ปิดการล็อกจอไม่ได้", true},
}

type (
	setting   = orgdb.ReadSettingsRow // version 0: nobody set it yet
	colorMode = orgdb.ReadColorModeRow
)

// settings are all of this shop and the colour mode of this device. The handler leaves out what the caller may not see.
func (s *Service) settings(ctx context.Context, who db.Actor) (shop []setting, mode colorMode, err error) {
	keys := make([]string, len(shopSettings))
	for i, one := range shopSettings {
		keys[i] = one.key
	}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := orgdb.New(r)
		if shop, err = q.ReadSettings(ctx, keys); err != nil {
			return err
		}
		mode, err = q.ReadColorMode(ctx, who.Device)
		return err
	})
	if db.NoRow(err) { // revoked after the guard let it in
		err = errSignedOut
	}
	return shop, mode, err
}

func (s *Service) changeSetting(ctx context.Context, who db.Actor, key, value string, version int32) error {
	i := slices.IndexFunc(shopSettings, func(one knownSetting) bool { return one.key == key })
	if i < 0 {
		return problem.Wrong(problem.Field{Name: "key", Message: "โปรแกรมรุ่นนี้ไม่มีค่าตั้งนี้"})
	}
	about := shopSettings[i]
	if strings.ContainsRune(value, 0) { // PostgreSQL takes no NUL, so its check never sees it
		return problem.Wrong(problem.Field{Name: "value", Message: about.wrong})
	}
	err := s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		if _, err := lockAuthority(ctx, tx); err != nil {
			return err
		}
		if err := q.LockShop(ctx); err != nil { // there may be no row of the setting to lock
			return err
		}
		all, err := q.ReadSettings(ctx, []string{key})
		if err != nil {
			return err
		}
		if now := all[0]; now.IsSet && now.Value == value { // also sent again, because the first answer was lost
			return nil
		} else if now.Version != version {
			return errDetailsChanged
		}
		if err := audit.Do(ctx, tx, about.action, ""); err != nil {
			return err
		}
		if about.isLockTime {
			if err := q.LockIdle(ctx, orgdb.LockIdleParams{}); err != nil {
				return err
			}
		}
		if err := q.SaveSetting(ctx, orgdb.SaveSettingParams{Key: key, Value: value, By: who.Staff}); err != nil || !about.isLockTime {
			return err
		}
		return q.LockIdle(ctx, orgdb.LockIdleParams{IsNew: true})
	})
	if db.Violated(err) == "shop_setting_known" {
		return problem.Wrong(problem.Field{Name: "value", Message: about.wrong})
	}
	return err
}

// changeColorMode is for the device that asks, and for no other.
func (s *Service) changeColorMode(ctx context.Context, who db.Actor, value string, version int32) error {
	if value != "light" && value != "dark" && value != "auto" {
		return problem.Wrong(problem.Field{Name: "value", Message: "เลือกสว่าง มืด หรือตามเครื่อง"})
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		q := orgdb.New(tx)
		if err := q.LockDevice(ctx, who.Device); err != nil {
			return err
		}
		now, err := q.ReadColorMode(ctx, who.Device)
		if db.NoRow(err) { // revoked after the guard let it in
			return errSignedOut
		} else if err != nil {
			return err
		}
		if now.IsSet && now.Value == value {
			return nil
		} else if now.Version != version {
			return errDetailsChanged
		}
		if err := audit.Do(ctx, tx, colorModeChanged, ""); err != nil {
			return err
		}
		return q.SaveColorMode(ctx, orgdb.SaveColorModeParams{Value: value, By: who.Staff, Device: who.Device})
	})
}
