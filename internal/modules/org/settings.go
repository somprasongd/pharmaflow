package org

import (
	"context"
	"slices"
	"strconv"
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
	{costTimes, costTimesChanged, wrongTimes, false},
	{markupTimes, markupTimesChanged, wrongTimes, false},
	{lossTimes, lossTimesChanged, wrongTimes, false},
	{quantityTimes, quantityTimesChanged, wrongTimes, false},
	{cashRounding, cashRoundingChanged, "เลือกไม่ปัด หรือปัดลงทีละ 0.25 0.50 หรือ 1 บาท", false},
	{showPictures, showPicturesChanged, "เลือกแสดงหรือไม่แสดง", false},
	{blockOverCeiling, overCeilingChanged, "เลือกเปิดหรือปิด", false},
	{askPinAgain, pinAgainChanged, "เลือกเปิดหรือปิด", false},
}

const (
	costTimes, markupTimes, lossTimes, quantityTimes = "unusual_cost_times", "unusual_markup_times", "unusual_loss_times", "unusual_quantity_times"

	cashRounding = "cash_rounding"
	showPictures = "show_pictures"

	blockOverCeiling = "block_over_ceiling"
	askPinAgain      = "ask_pin_again"

	wrongTimes = "ใส่จำนวนเต็ม 2 ถึง 20 เท่า ปิดการตรวจไม่ได้"
)

// UnusualTimes is from how many times on something in a goods receipt is unusual in this shop: 2 to 20.
type UnusualTimes struct {
	Cost     int64 // against the last time, up or down
	Markup   int64 // the price above the cost
	Loss     int64 // the cost above the price
	Quantity int64 // above the most that came before
}

func UnusualTimesOf(ctx context.Context, r db.Reader) (t UnusualTimes, err error) {
	rows, err := orgdb.New(r).ReadSettings(ctx, []string{costTimes, markupTimes, lossTimes, quantityTimes})
	if err != nil {
		return t, err
	}
	for i, to := range []*int64{&t.Cost, &t.Markup, &t.Loss, &t.Quantity} {
		if *to, err = strconv.ParseInt(rows[i].Value, 10, 64); err != nil {
			return t, err
		}
	}
	return t, nil
}

// CashRoundingOf is to what this shop rounds cash down, in satang. 0: not at all.
func CashRoundingOf(ctx context.Context, r db.Reader) (int64, error) {
	its, err := SaleSettingsOf(ctx, r)
	return its.CashRounding, err
}

// SaleSettings are those that a device has to know to sell in this shop.
type SaleSettings struct {
	CashRounding      int64 // as CashRoundingOf
	ShowsPictures     bool  // of products, on the page to sell on
	BlocksOverCeiling bool  // a discount over the ceiling waits for whoever may approve it
	AsksPinAgain      bool  // of a pharmacist who sells, after half an hour
}

func SaleSettingsOf(ctx context.Context, r db.Reader) (its SaleSettings, err error) {
	rows, err := orgdb.New(r).ReadSettings(ctx, []string{cashRounding, showPictures, blockOverCeiling, askPinAgain})
	if err != nil {
		return its, err
	}
	its.ShowsPictures, its.BlocksOverCeiling, its.AsksPinAgain = rows[1].Value == "on", rows[2].Value == "on", rows[3].Value == "on"
	its.CashRounding, err = strconv.ParseInt(rows[0].Value, 10, 64)
	return its, err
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
		after := func() error { return nil }
		if about.isLockTime {
			if after, err = beforeNewLimits(ctx, q, nil); err != nil {
				return err
			}
		}
		if err := q.SaveSetting(ctx, orgdb.SaveSettingParams{Key: key, Value: value, By: who.Staff}); err != nil {
			return err
		}
		return after()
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
