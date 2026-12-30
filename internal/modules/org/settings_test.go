package org

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const pharmacistLock, otherLock = "pharmacist_lock_minutes", "other_lock_minutes"

// shopWithTwoTills has the devices 1 and 2 of shop 1 and the device 3 of shop 3.
func shopWithTwoTills(t *testing.T) (s *Service, owner *pgxpool.Pool, first, second string) {
	t.Helper()
	s, owner, first = shopWithAccounts(t)
	second = signIn(t, s, "", form1(func(f *deviceForm) { f.name = ptr("หลังร้าน") }))
	signIn(t, s, "", form1(func(f *deviceForm) { f.login, *f.shop, f.name = "owner-7", 3, ptr("ร้านอื่น") }))
	exec(t, owner, "delete from platform.audit_log")
	return s, owner, first, second
}

func on(shop, staff, device int64) db.Actor {
	return db.Actor{Shop: shop, Staff: staff, Device: device}
}

// set changes a setting as somebody who sees it now.
func set(t *testing.T, s *Service, who db.Actor, key, value string) error {
	t.Helper()
	all, _, err := s.settings(t.Context(), who)
	if err != nil {
		t.Fatal(err)
	}
	version := int32(0)
	for _, one := range all {
		if one.Key == key {
			version = one.Version
		}
	}
	return s.changeSetting(t.Context(), who, key, value, version)
}

// shows is what the API answers to somebody.
func shows(t *testing.T, s *Service, who db.Actor) string {
	t.Helper()
	c, err := s.Caller(t.Context(), who)
	if err != nil {
		t.Fatal(err)
	}
	out, err := handlers{s}.GetSettings(WithCaller(t.Context(), c), orgapi.GetSettingsRequestObject{})
	if err != nil {
		t.Fatal(err)
	}
	text, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

const allSettings = "select concat_ws(' ', shop_id, key, value, version, updated_by) from org.shop_setting union all select concat_ws(' ', 'device', id, color_mode, version, updated_by) from org.device order by 1"

// unusualTimes is what nobody set about the checks of a goods receipt (BUY-02/S15), and after it the rounding of cash (PAY-05/S1) the pictures (SYS-09/S49) and the two of SYS-09/S51.
const unusualTimes = `{"isSet":false,"key":"unusual_cost_times","value":"2","version":0},{"isSet":false,"key":"unusual_markup_times","value":"10","version":0},{"isSet":false,"key":"unusual_loss_times","value":"5","version":0},{"isSet":false,"key":"unusual_quantity_times","value":"10","version":0},{"isSet":false,"key":"cash_rounding","value":"0","version":0},{"isSet":false,"key":"show_pictures","value":"on","version":0},{"isSet":false,"key":"block_over_ceiling","value":"off","version":0},{"isSet":false,"key":"ask_pin_again","value":"off","version":0}`

func TestSettings(t *testing.T) {
	s, owner, _, _ := shopWithTwoTills(t)
	who := on(1, manager, 1)
	want := `{"colorMode":{"isSet":false,"value":"light","version":1},"shop":[{"isSet":false,"key":"theme","value":"mangosteen","version":0},{"isSet":false,"key":"pharmacist_lock_minutes","value":"2","version":0},{"isSet":false,"key":"other_lock_minutes","value":"10","version":0},` + unusualTimes + `],"theme":"mangosteen"}`
	if got := shows(t, s, who); got != want {
		t.Errorf("SYS-09/S1 nobody chose: %s", got)
	}
	for _, one := range [][2]string{{"theme", "pandan"}, {pharmacistLock, "2"}, {otherLock, "15"}, {otherLock, "3"}} {
		if err := set(t, s, who, one[0], one[1]); err != nil {
			t.Errorf("SYS-09/S1 %v: %v", one, err)
		}
	}
	if err := s.changeColorMode(t.Context(), who, "dark", 1); err != nil {
		t.Errorf("SYS-09/S1 %v", err)
	}
	want = `{"colorMode":{"isSet":true,"value":"dark","version":2},"shop":[{"isSet":true,"key":"theme","value":"pandan","version":1},{"isSet":true,"key":"pharmacist_lock_minutes","value":"2","version":1},{"isSet":true,"key":"other_lock_minutes","value":"3","version":2},` + unusualTimes + `],"theme":"pandan"}`
	if got := shows(t, s, who); got != want {
		t.Errorf("SYS-09/S1 somebody chose: %s", got)
	}
	for _, id := range []int64{pharm, helper, books, floats} {
		if got := shows(t, s, on(1, id, 1)); got != `{"colorMode":{"isSet":true,"value":"dark","version":2},"theme":"pandan"}` {
			t.Errorf("SYS-09/S7 %d reads %s", id, got)
		}
	}
	if got := shows(t, s, on(1, helper, 2)); got != `{"colorMode":{"isSet":false,"value":"light","version":1},"theme":"pandan"}` {
		t.Errorf("SYS-09/S8 the other device: %s", got)
	}
	if got := shows(t, s, on(3, other, 3)); !strings.HasPrefix(got, `{"colorMode":{"isSet":false,"value":"light"`) || strings.Contains(got, `"isSet":true`) {
		t.Errorf("SYS-09/S11 the other shop: %s", got)
	}
	entries := `8 settings.theme_changed org.shop_setting 1 {"key": "theme", "value": "pandan"}
8 settings.pharmacist_lock_changed org.shop_setting 1 {"key": "pharmacist_lock_minutes", "value": "2"}
8 settings.other_lock_changed org.shop_setting 1 {"key": "other_lock_minutes", "value": "15"}
8 settings.other_lock_changed org.shop_setting 1 {"value": "15"} {"value": "3"}
8 settings.color_mode_changed org.device 1 {"color_mode": null} {"color_mode": "dark"}`
	if got := rows(t, owner, "select concat_ws(' ', staff_id, action, entity, shop_id, before, after) from platform.audit_log order by id"); got != entries {
		t.Errorf("SYS-09/S12 got\n%s", got)
	}
	for _, key := range []string{costTimes, markupTimes, lossTimes, quantityTimes} {
		if err := set(t, s, who, key, "3"); err != nil {
			t.Errorf("BUY-02/S15 %s: %v", key, err)
		}
	}
	for _, value := range []string{"100", "25", "0", "50"} {
		if err := set(t, s, who, cashRounding, value); err != nil {
			t.Errorf("PAY-05/S1 %s: %v", value, err)
		}
	}
	if got := rows(t, owner, "select concat_ws(' ', before, after) from platform.audit_log where action = 'settings.cash_rounding_changed' order by id"); got != `{"key": "cash_rounding", "value": "100"}
{"value": "100"} {"value": "25"}
{"value": "25"} {"value": "0"}
{"value": "0"} {"value": "50"}` {
		t.Errorf("PAY-05/S1 got\n%s", got)
	}
	if got := rows(t, owner, "select org.setting(1, 'cash_rounding') || ' ' || org.setting(3, 'cash_rounding')"); got != "50 0" {
		t.Errorf("PAY-05/S1 this shop and another: %s", got)
	}
	for _, value := range []string{"off", "on", "off"} {
		if err := set(t, s, who, showPictures, value); err != nil {
			t.Errorf("SYS-09/S49 %s: %v", value, err)
		}
	}
	if got := rows(t, owner, "select concat_ws(' ', staff_id, shop_id, before, after) from platform.audit_log where action = 'settings.show_pictures_changed' order by id"); got != `8 1 {"key": "show_pictures", "value": "off"}
8 1 {"value": "off"} {"value": "on"}
8 1 {"value": "on"} {"value": "off"}` {
		t.Errorf("SYS-09/S49 got\n%s", got)
	}
	if got := rows(t, owner, "select org.setting(1, 'show_pictures') || ' ' || org.setting(3, 'show_pictures')"); got != "off on" {
		t.Errorf("SYS-09/S49 this shop and another: %s", got)
	}
	strict := func() string {
		return rows(t, owner, "select string_agg(org.setting(shop, key), ' ' order by shop, key desc) from unnest(array[1, 3]) shop, unnest(array['block_over_ceiling', 'ask_pin_again']) key")
	}
	if got := strict(); got != "off off off off" {
		t.Errorf("SYS-09/S51 nobody chose: %s", got)
	}
	for _, step := range [][3]string{{blockOverCeiling, "on", "on off off off"}, {askPinAgain, "on", "on on off off"}, {blockOverCeiling, "off", "off on off off"}} {
		if err := set(t, s, who, step[0], step[1]); err != nil {
			t.Errorf("SYS-09/S51 %v: %v", step, err)
		}
		if got := strict(); got != step[2] {
			t.Errorf("SYS-09/S51 %v: %s", step, got)
		}
	}
	if got := rows(t, owner, "select concat_ws(' ', action, staff_id, shop_id, before, after) from platform.audit_log where action in ('settings.block_over_ceiling_changed', 'settings.ask_pin_again_changed') order by id"); got != `settings.block_over_ceiling_changed 8 1 {"key": "block_over_ceiling", "value": "on"}
settings.ask_pin_again_changed 8 1 {"key": "ask_pin_again", "value": "on"}
settings.block_over_ceiling_changed 8 1 {"value": "on"} {"value": "off"}` {
		t.Errorf("SYS-09/S51 got\n%s", got)
	}
	done := strings.Split(rows(t, owner, "select distinct action from platform.audit_log order by 1"), "\n")
	known := slices.DeleteFunc(slices.Sorted(maps.Keys(Sentences)), func(action string) bool { return !strings.HasPrefix(action, "settings.") })
	if !slices.Equal(done, known) {
		t.Errorf("SYS-09/S12 actions %v, sentences for %v", done, known)
	}
}

func TestWhatASettingMayBe(t *testing.T) {
	s, owner, _, _ := shopWithTwoTills(t)
	who := on(1, boss, 1)
	for key, wrong := range map[string][]string{
		pharmacistLock:   {"0", "6", "", "-1", "1.5", "02", " 2", "2\n", "๒", "null", "2\x00"},
		otherLock:        {"0", "16", "", "100", "1e1", "never"},
		cashRounding:     {"", "10", "75", "200", "-25", "0.25", "025", "none", "25\n", "๒๕"}, // PAY-05/S2
		showPictures:     {"", "On", "true", "1", "off "},                                     // SYS-09/S49
		blockOverCeiling: {"", "On", "true", "1", "on ", "50"},                                // SYS-09/S51
		askPinAgain:      {"", "ON", "true", "30", "on\n", "null"},
		"theme":          {"", "Pandan", "red", "pandan ", "\x00"},
	} {
		for _, value := range wrong {
			if err := set(t, s, who, key, value); said(err) != "invalid value" {
				t.Errorf("SYS-09/S2 SYS-09/S3 %s %q: %v", key, value, err)
			}
		}
	}
	for _, value := range []string{"", "Dark", "system"} {
		if err := s.changeColorMode(t.Context(), who, value, 1); said(err) != "invalid value" {
			t.Errorf("SYS-09/S4 %q: %v", value, err)
		}
	}
	if err := set(t, s, who, "promptpay", "1"); said(err) != "invalid key" {
		t.Errorf("SYS-09/S13 a key that is not known: %v", err)
	}
	if got := rows(t, owner, allSettings+" limit 1"); got != "device 1 1" {
		t.Errorf("SYS-09/S2 something was saved: %s", got)
	}
	for key, right := range map[string][]string{pharmacistLock: {"1", "5"}, otherLock: {"1", "9", "10", "15"}} {
		for _, value := range right {
			if err := set(t, s, who, key, value); err != nil {
				t.Errorf("SYS-09/S2 %s %s: %v", key, value, err)
			}
		}
	}
	for i, value := range []string{"light", "auto", "dark"} {
		if err := s.changeColorMode(t.Context(), who, value, int32(i+1)); err != nil {
			t.Errorf("SYS-09/S4 %s: %v", value, err)
		}
	}
}

func TestThemesOfTheDesignSystem(t *testing.T) {
	s, owner, _, _ := shopWithTwoTills(t)
	text, err := os.ReadFile("../../../design-system/tokens.mjs")
	if err != nil {
		t.Fatal(err)
	}
	var drawn []string
	for _, found := range regexp.MustCompile(`\{ id: '([^']+)'`).FindAllStringSubmatch(string(text), -1) {
		drawn = append(drawn, found[1])
	}
	check, _, _ := strings.Cut(rows(t, owner, "select pg_get_constraintdef(oid) from pg_constraint where conname = 'shop_setting_known'"), pharmacistLock)
	var stored []string
	for _, found := range regexp.MustCompile(`'([^']+)'`).FindAllStringSubmatch(check, -1) {
		if found[1] != "theme" {
			stored = append(stored, found[1])
		}
	}
	slices.Sort(drawn)
	slices.Sort(stored)
	if len(drawn) != 11 || !slices.Equal(drawn, stored) {
		t.Errorf("SYS-09/S3 design-system has %v, the check shop_setting_known in db/migrations %v: a new migration makes them the same", drawn, stored)
	}
	for _, name := range drawn {
		if err := set(t, s, on(1, boss, 1), "theme", name); err != nil {
			t.Errorf("SYS-09/S3 %s: %v", name, err)
		}
	}
}

func TestLockTimeOfTheShop(t *testing.T) {
	s, owner, first, second := shopWithTwoTills(t)
	exec(t, owner, "insert into org.staff_shop (shop_id, staff_id, role) values (1, 2, 'assistant')")
	hasPIN(t, owner, goodPIN, pharm, helper)
	open := func(token string, id int64) {
		t.Helper()
		if err := s.unlock(t.Context(), device(t, s, token), id, goodPIN); err != nil {
			t.Fatal(err)
		}
	}
	idle := func(token, by string) {
		t.Helper()
		exec(t, owner, fmt.Sprintf("update org.staff_unlock set active_at = now() - interval '%s' where locked_at is null and device_id = %d", by, device(t, s, token).Device))
	}
	ended := func(device int64) string { // when, counted back from now and from the last use
		return rows(t, owner, fmt.Sprintf("select concat_ws(' ', locked_why, round(extract(epoch from now() - locked_at) / 60), round(extract(epoch from locked_at - active_at) / 60)) from org.staff_unlock where device_id = %d order by id desc limit 1", device))
	}
	for key, value := range map[string]string{pharmacistLock: "5", otherLock: "15"} { // org.session_of runs as the owner, so no policy keeps the shops apart
		if err := set(t, s, on(3, other, 3), key, value); err != nil {
			t.Fatal(err)
		}
	}
	if got := rows(t, owner, "select concat_ws(' ', org.idle_limit(1, 2), org.idle_limit(1, 3))"); got != "00:02:00 00:10:00" {
		t.Errorf("SYS-09/S11 the times of shop 3 in shop 1: %s", got)
	}
	for key, one := range map[string]struct {
		id         int64
		value, sec string
	}{pharmacistLock: {pharm, "4", "240"}, otherLock: {helper, "7", "420"}} {
		if err := set(t, s, on(1, boss, 1), key, one.value); err != nil {
			t.Fatal(err)
		}
		open(first, one.id)
		c, err := s.Caller(t.Context(), device(t, s, first).Actor)
		if err != nil {
			t.Fatal(err)
		}
		if m, err := s.me(t.Context(), c); err != nil || fmt.Sprint(m.idleSeconds) != one.sec {
			t.Errorf("SYS-09/S5 the page of %d hears %d: %v", one.id, m.idleSeconds, err)
		}
		if idle(first, one.value+" minutes 25 seconds"); now(t, s, first) != fmt.Sprint(one.id) {
			t.Errorf("SYS-09/S5 %d is locked too early", one.id)
		}
		if idle(first, one.value+" minutes 35 seconds"); now(t, s, first) != "locked" {
			t.Errorf("SYS-09/S5 %d is not locked", one.id)
		}
	}

	// Shorter: one was idle for longer than the new time, and one is there.
	open(first, helper)
	open(second, pharm)
	idle(first, "5 minutes")
	if err := set(t, s, on(1, boss, 2), otherLock, "1"); err != nil {
		t.Fatal(err)
	}
	if got := ended(1); got != "idle 0 5" {
		t.Errorf("SYS-09/S6 a shorter time locks at once, as of now: %q", got)
	}
	if is := now(t, s, second); is != fmt.Sprint(pharm) {
		t.Errorf("SYS-09/S6 who works goes on: %s", is)
	}
	// Longer: the time was over already, only nobody had asked.
	idle(second, "6 minutes")
	if err := set(t, s, on(1, boss, 1), pharmacistLock, "5"); err != nil {
		t.Fatal(err)
	}
	if got := ended(2); got != "idle 2 4" {
		t.Errorf("SYS-09/S6 a longer time opens nothing again: %q", got)
	}
	// Over the new time by less than the 30 seconds that a report may take.
	if err := set(t, s, on(1, boss, 1), otherLock, "7"); err != nil {
		t.Fatal(err)
	}
	open(first, helper)
	idle(first, "70 seconds")
	if err := set(t, s, on(1, boss, 1), otherLock, "1"); err != nil {
		t.Fatal(err)
	}
	if got := ended(1); got != "idle 0 1" {
		t.Errorf("SYS-09/S6 a little over the new time: %q", got)
	}
	if err := set(t, s, on(1, boss, 1), otherLock, "7"); err != nil {
		t.Fatal(err)
	}

	// A right of a pharmacist counts like the role, here for the helper.
	rights := func(id int64, changes ...rightChange) {
		t.Helper()
		f := form(t, s, at(1, boss), id)
		f.licenseNo, f.changes = ptr(fmt.Sprint("MADE-UP-", id)), changes
		if err := s.changeStaff(t.Context(), at(1, boss), id, f.version, f.staffForm); err != nil {
			t.Fatal(err)
		}
	}
	limit := func(id int64) string { return rows(t, owner, fmt.Sprintf("select org.idle_limit(1, %d)::text", id)) }
	open(first, helper)
	open(second, pharm)
	idle(first, "6 minutes")
	idle(second, "5 minutes 10 seconds")
	if rights(helper, rightChange{"edit-products", true}); limit(helper) != "00:07:00" || now(t, s, first) != fmt.Sprint(helper) {
		t.Errorf("SYS-09/S5 a right that needs no licence: %s", limit(helper))
	}
	if rights(helper, rightChange{Dispense, true}); limit(helper) != "00:05:00" || ended(1) != "idle 0 6" {
		t.Errorf("SYS-09/S5 SYS-09/S6 a right of a pharmacist: %s, %q", limit(helper), ended(1))
	}
	if is := now(t, s, second); is != fmt.Sprint(pharm) {
		t.Errorf("SYS-09/S6 somebody else was locked too: %s", is)
	}
	open(first, helper)
	idle(first, "6 minutes")
	if rights(helper); limit(helper) != "00:07:00" || ended(1) != "idle 1 5" {
		t.Errorf("SYS-09/S6 without the right again: %s, %q", limit(helper), ended(1))
	}
	if rights(pharm, rightChange{Dispense, false}, rightChange{"override-safety-gate", false}); limit(pharm) != "00:05:00" {
		t.Errorf("SYS-09/S5 a right taken from a pharmacist: %s", limit(pharm))
	}
}

func TestLockTimeThatStays(t *testing.T) {
	s, owner, first, _ := shopWithTwoTills(t)
	hasPIN(t, owner, goodPIN, helper)
	if err := s.unlock(t.Context(), device(t, s, first), helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	exec(t, owner, "update org.staff_unlock set active_at = now() - interval '10 minutes 10 seconds'")
	if err := set(t, s, on(1, boss, 2), pharmacistLock, "1"); err != nil {
		t.Fatal(err)
	}
	if is := now(t, s, first); is != fmt.Sprint(helper) {
		t.Errorf("SYS-09/S23 only the pharmacists have less time, and the helper is %s", is)
	}
	// A role that is over, and a right in another shop.
	exec(t, owner, `update org.staff set license_no = 'MADE-UP-' || id where id in (3, 6);
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 3, 'pharmacist', org.today() - 1);
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (2, 6, 'dispense-controlled', true)`)
	if got := rows(t, owner, "select concat_ws(' ', org.idle_limit(1, 3), org.idle_limit(1, 6), org.idle_limit(2, 6))"); got != "00:10:00 00:10:00 00:02:00" {
		t.Errorf("SYS-09/S23 what does not count: %s", got)
	}
}

func TestWhoChangesSettings(t *testing.T) {
	s, owner, first, _ := shopWithTwoTills(t)
	before := rows(t, owner, allSettings)
	for _, id := range []int64{pharm, helper, books, floats} {
		for key, value := range map[string]string{"theme": "sea", pharmacistLock: "1", otherLock: "1", blockOverCeiling: "on", askPinAgain: "on"} { // the last two: SYS-09/S51
			if err := set(t, s, on(1, id, 1), key, value); said(err) != "forbidden" {
				t.Errorf("SYS-09/S7 %d changes %s: %v", id, key, err)
			}
		}
	}
	if err := meanwhile(t, owner, "select from org.staff where id = 8 for update; delete from org.staff_permission where staff_id = 8", func() error { return s.changeSetting(t.Context(), on(1, manager, 1), "theme", "sea", 0) }); said(err) != "forbidden" {
		t.Errorf("SYS-09/S7 the right was taken at the same moment: %v", err)
	}
	if after := rows(t, owner, allSettings); after != before {
		t.Errorf("SYS-09/S7 something changed\n%s", after)
	}
	if err := s.changeColorMode(t.Context(), on(1, helper, 2), "auto", 1); err != nil {
		t.Errorf("SYS-09/S8 %v", err)
	}
	if got := rows(t, owner, allSettings); got != "device 1 1\ndevice 2 auto 2 3\ndevice 3 1" {
		t.Errorf("SYS-09/S8 only the own device: %q", got)
	}
	exec(t, owner, "update org.device set revoked_at = now() where id = 2")
	if err := s.changeColorMode(t.Context(), on(1, helper, 2), "dark", 2); said(err) != "signed_out" {
		t.Errorf("SYS-09/S8 a device that was revoked: %v", err)
	}
	if _, _, err := s.settings(t.Context(), on(1, helper, 2)); said(err) != "signed_out" {
		t.Errorf("SYS-09/S8 a device that was revoked reads: %v", err)
	}
	if err := set(t, s, on(1, boss, 1), "theme", "sea"); err != nil {
		t.Fatal(err)
	}
	l, err := s.lockScreen(t.Context(), device(t, s, first))
	if err != nil || l.theme != "sea" || l.mode != "light" {
		t.Errorf("SYS-09/S9 a locked device: %+v %v", l, err)
	}

	// A query that forgets the shop, and one that writes to another.
	try := func(sql string) error {
		return dbtest.Write(t, s.db, on(1, both, 1), func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "settings.tried", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
	}
	exec(t, owner, "insert into org.shop_setting (shop_id, key, value) values (2, 'theme', 'navy'), (3, 'theme', 'navy')")
	if err := try("with d as (update org.device set color_mode = 'dark') update org.shop_setting set value = 'ruby'"); err != nil {
		t.Fatal(err)
	}
	if got := rows(t, owner, "select concat_ws(' ', shop_id, value) from org.shop_setting union all select concat_ws(' ', 'device of', shop_id, color_mode) from org.device where shop_id = 3 order by 1"); got != "1 ruby\n2 navy\n3 navy\ndevice of 3" {
		t.Errorf("SYS-09/S11 got %q", got)
	}
	for name, sql := range map[string]string{
		"SYS-09/S11 another shop": "insert into org.shop_setting (shop_id, key, value) values (2, 'other_lock_minutes', '1')", "SYS-09/S13 a key nobody knows": "insert into org.shop_setting (shop_id, key, value) values (1, 'x', '1')",
		"SYS-09/S2 no lock": "insert into org.shop_setting (shop_id, key, value) values (1, 'other_lock_minutes', '0')", "SYS-09/S12 gone without a trace": "delete from org.shop_setting",
	} {
		if try(sql) == nil {
			t.Errorf("%s: allowed", name)
		}
	}
}

func TestUnusualTimes(t *testing.T) {
	s, _, _, _ := shopWithTwoTills(t)
	who := on(1, manager, 1)
	of := func(actor db.Actor) string {
		var times UnusualTimes
		if err := dbtest.Read(t, s.db, actor, func(ctx context.Context, r db.Reader) (err error) {
			times, err = UnusualTimesOf(ctx, r)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprint(times)
	}
	for i, key := range []string{costTimes, markupTimes, lossTimes, quantityTimes} {
		for _, value := range []string{"1", "21", "", "2.5", "0", "-3"} {
			if err := set(t, s, who, key, value); said(err) != "invalid value" {
				t.Errorf("BUY-02/S15 %s %q: %v", key, value, err)
			}
		}
		for _, value := range []string{"2", "20", fmt.Sprint(i + 11)} {
			if err := set(t, s, who, key, value); err != nil {
				t.Errorf("BUY-02/S15 %s %q: %v", key, value, err)
			}
		}
	}
	if got, others := of(who), of(on(3, other, 3)); got != "{11 12 13 14}" || others != "{2 10 5 10}" {
		t.Errorf("BUY-02/S15 this shop %s, another %s", got, others)
	}
}

func TestTwoChangeSettings(t *testing.T) {
	s, owner, _, _ := shopWithTwoTills(t)
	one, two := on(1, boss, 1), on(1, both, 2)
	theme := func(who db.Actor, value string, version int32) error {
		return s.changeSetting(t.Context(), who, "theme", value, version)
	}
	for version, values := range [][2]string{{"sea", "sky"}, {"navy", "ruby"}} { // the first time there is no row
		if first, second := theme(one, values[0], int32(version)), theme(two, values[1], int32(version)); first != nil || said(second) != "changed" {
			t.Errorf("SYS-09/S10 %v, then %v", first, second)
		}
	}
	if err := s.changeSetting(t.Context(), two, otherLock, "5", 0); err != nil {
		t.Errorf("SYS-09/S10 another setting: %v", err)
	}
	if err := s.changeColorMode(t.Context(), one, "dark", 1); err != nil {
		t.Fatal(err)
	}
	if err := s.changeColorMode(t.Context(), on(1, both, 1), "auto", 1); said(err) != "changed" {
		t.Errorf("SYS-09/S10 the colour mode: %v", err)
	}
	before := rows(t, owner, "select a::text from platform.audit_log a union all ("+allSettings+")")
	if err := theme(one, "navy", 1); err != nil {
		t.Errorf("SYS-09/S10 sent again: %v", err)
	}
	if err := s.changeColorMode(t.Context(), one, "dark", 1); err != nil {
		t.Errorf("SYS-09/S10 the colour mode sent again: %v", err)
	}
	if after := rows(t, owner, "select a::text from platform.audit_log a union all ("+allSettings+")"); after != before {
		t.Errorf("SYS-09/S10 sent again, and something changed\n%s", after)
	}
	// At the same moment, also for the first row of a setting.
	hold := "select from org.shop where id = 1 for no key update; "
	if err := meanwhile(t, owner, hold+"insert into org.shop_setting (shop_id, key, value) values (1, 'pharmacist_lock_minutes', '1')", func() error {
		return s.changeSetting(t.Context(), one, pharmacistLock, "5", 0)
	}); said(err) != "changed" {
		t.Errorf("SYS-09/S10 the first row at the same moment: %v", err)
	}
	if err := meanwhile(t, owner, "update org.device set color_mode = 'light', version = version + 1 where id = 1", func() error { return s.changeColorMode(t.Context(), one, "auto", 2) }); said(err) != "changed" {
		t.Errorf("SYS-09/S10 the colour mode at the same moment: %v", err)
	}
}

func TestSettingOfALaterVersion(t *testing.T) {
	s, owner, _, _ := shopWithTwoTills(t)
	exec(t, owner, "alter table org.shop_setting drop constraint shop_setting_known, add constraint shop_setting_known check (key <> 'theme' or value in ('mangosteen', 'pandan', 'new')); insert into org.shop_setting (shop_id, key, value) values (1, 'later', 'x')")
	if err := set(t, s, on(1, boss, 1), "theme", "pandan"); err != nil {
		t.Errorf("SYS-09/S13 %v", err)
	}
	if got := shows(t, s, on(1, boss, 1)); strings.Contains(got, "later") || !strings.Contains(got, `"theme":"pandan"`) {
		t.Errorf("SYS-09/S13 %s", got)
	}
	if got := rows(t, owner, allSettings+" limit 2"); got != "1 later x 1\n1 theme pandan 1 1" {
		t.Errorf("SYS-09/S13 %q", got)
	}
}
