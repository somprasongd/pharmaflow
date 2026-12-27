package org

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const why = "เครื่องหาย"

// twoDevices has the device A of shopWithAccounts, where boss works, and B, both in shop 1.
func twoDevices(t *testing.T) (s *Service, owner *pgxpool.Pool, a, b string) {
	t.Helper()
	s, owner, a = shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, boss, helper, floats, other)
	b = signIn(t, s, "", form1(added("หลังร้าน")))
	if err := s.unlock(t.Context(), device(t, s, a), boss, goodPIN); err != nil {
		t.Fatal(err)
	}
	return s, owner, a, b
}

func added(name string) func(*deviceForm) { return func(f *deviceForm) { f.name = &name } }

func register(t *testing.T, s *Service, who db.Actor) map[string]orgdb.ReadRegisterRow {
	t.Helper()
	all, err := s.devices(t.Context(), who)
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]orgdb.ReadRegisterRow{}
	for _, d := range all {
		by[d.Code] = d
	}
	return by
}

// revoke is asked for at the device of token, with the account of an owner. Boss is there when nobody unlocked it.
func revoke(t *testing.T, s *Service, token string, id int64, login string) ([]orgdb.WhoUsedDeviceRow, error) {
	t.Helper()
	on := device(t, s, token)
	if on.Staff == 0 {
		on.Staff = boss
	}
	return s.revokeDevice(t.Context(), on, token, id, " เครื่อง\u200bหาย ", login, phrase)
}

func TestRegister(t *testing.T) {
	s, owner, a, b := twoDevices(t)
	exec(t, owner, "insert into org.device (shop_id, code, name, created_by) select 1, code, 'เครื่อง ' || code, 1 from unnest(array['AA', 'C']) code; insert into org.device (shop_id, code, name, created_by) values (3, 'A', 'ของบริษัทอื่น', 7)")
	if err := s.signOut(t.Context(), device(t, s, b), b, "owner-1", phrase); err != nil {
		t.Fatal(err)
	}
	exec(t, owner, "update org.device_session set created_at = now() - interval '3 days'; update org.staff_unlock set active_at = now() - interval '1 hour'")
	all, err := s.devices(t.Context(), at(1, boss))
	if err != nil || len(all) != 4 {
		t.Fatalf("SYS-05/S1 %d devices, %v", len(all), err)
	}
	for i, want := range []string{"A หน้าร้าน true 1h0m0s", "B หลังร้าน false 72h0m0s", "C เครื่อง C false ", "AA เครื่อง AA false "} {
		d, seen := all[i], ""
		if d.SeenAt.Valid {
			seen = time.Since(d.SeenAt.Time).Round(time.Hour).String()
		}
		if got := fmt.Sprint(d.Code, " ", d.Name, " ", d.SignedIn, " ", seen); got != want || d.RevokedAt.Valid || d.RevokedBy != nil || d.RevokedReason != nil {
			t.Errorf("SYS-05/S1 %q, want %q", got, want)
		}
	}
	if _, err := revoke(t, s, a, 2, "owner-5"); err != nil {
		t.Fatal(err)
	}
	if d := register(t, s, at(1, boss))["B"]; d.SignedIn || !d.RevokedAt.Valid || d.RevokedBy == nil || *d.RevokedBy != "สมมติ สองสาขา" || d.RevokedReason == nil || *d.RevokedReason != why {
		t.Errorf("SYS-05/S1 the revoked one: %+v", d)
	}
}

func TestWhoChangesDevices(t *testing.T) {
	s, owner, a, b := twoDevices(t)
	shop := int64(3)
	third := signIn(t, s, "", deviceForm{login: "owner-7", password: phrase, shop: &shop, name: ptr("ของบริษัทอื่น")})
	name := func(who db.Actor, id int64) string {
		return said(s.renameDevice(t.Context(), who, id, 1, "ชื่อใหม่"))
	}
	on := device(t, s, a)
	on.Staff = helper // whose right is gone since the request was let in
	_, list := s.devices(t.Context(), on.Actor)
	_, revoked := s.revokeDevice(t.Context(), on, a, 2, why, "owner-1", phrase)
	if got := name(on.Actor, 1); got != "forbidden" || said(list) != "forbidden" || said(revoked) != "forbidden" {
		t.Errorf("SYS-05/S2 an assistant: a name %s, the list %v, revoking %v", got, list, revoked)
	}
	for _, id := range []int64{device(t, s, third).Device, 99, 0, -1} {
		if _, err := revoke(t, s, a, id, "owner-1"); name(at(1, boss), id) != "not_found" || said(err) != "not_found" {
			t.Errorf("SYS-05/S2 device %d: %v", id, err)
		}
	}
	if got := name(at(1, manager), 2); got != "<nil>" {
		t.Errorf("SYS-05/S2 somebody who may manage the shop: %s", got)
	}
	exec(t, owner, `insert into org.account (organization_id, staff_id, login, password_hash) select 1, 8, 'owner-8', password_hash from org.account where staff_id = 1;
		insert into org.staff_shop (shop_id, staff_id, role) values (3, 8, 'owner')`)
	for what, one := range map[string]struct{ login, password, reason, want string }{
		"a wrong password":         {"owner-1", "ผิด", why, "wrong_login"},
		"the owner of other shops": {"owner-7", phrase, why, "forbidden"},
		"who manages this one too": {"owner-8", phrase, why, "forbidden"},
		"no reason":                {"owner-1", phrase, " - ", "invalid reason"},
		"a long reason":            {"owner-1", phrase, strings.Repeat("ก", 201), "invalid reason"},
	} {
		if _, err := s.revokeDevice(t.Context(), device(t, s, a), a, 2, one.reason, one.login, one.password); said(err) != one.want {
			t.Errorf("SYS-05/S5 %s: %v", what, err)
		}
	}
	if now(t, s, b) != "locked" || rows(t, owner, "select count(*)::text from org.device where revoked_at is not null") != "0" {
		t.Errorf("SYS-05/S5 something was revoked")
	}
}

func TestRenameDevice(t *testing.T) {
	s, owner, a, _ := twoDevices(t)
	name := func(version int32, name string) string {
		return said(s.renameDevice(t.Context(), at(1, boss), 1, version, name))
	}
	for _, wrong := range []string{" ", "-", strings.Repeat("ก", 61), "หลัง\u200bร้าน "} {
		if got := name(1, wrong); got != "invalid name" {
			t.Errorf("SYS-05/S3 %q: %s", wrong, got)
		}
	}
	all := atOnce(t, 2, func(i int) error {
		return s.renameDevice(t.Context(), at(1, []int64{boss, both}[i]), 1, 1, fmt.Sprint("ชื่อ ", i))
	})
	if times(all, "<nil>") != 1 || times(all, "changed") != 1 {
		t.Errorf("SYS-05/S3 two at once: %v", all)
	}
	if got := name(2, " เคาน์เตอร์  1"); got != "<nil>" {
		t.Errorf("SYS-05/S3 %s", got)
	}
	exec(t, owner, "delete from platform.audit_log")
	if again, older := name(2, "เคาน์เตอร์ 1"), name(2, "ชื่ออื่น"); again != "<nil>" || older != "changed" {
		t.Errorf("SYS-05/S3 sent again: %s, an older version: %s", again, older)
	}
	if n := rows(t, owner, "select count(*)::text from platform.audit_log"); n != "0" {
		t.Errorf("SYS-05/S3 %s entries for nothing", n)
	}
	if d := register(t, s, at(1, boss))["A"]; d.Name != "เคาน์เตอร์ 1" || d.Version != 3 || now(t, s, a) != "1" {
		t.Errorf("SYS-05/S3 %+v, and there works %s", d, now(t, s, a))
	}
	for _, sql := range []string{"update org.device set code = 'Z'", "update org.device set created_by = 5", "update org.device set created_at = now()", "delete from org.device"} {
		if err := asServer(t, s, sql); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("SYS-05/S4 %s: %v", sql, err)
		}
	}
}

func asServer(t *testing.T, s *Service, sql string) error {
	t.Helper()
	return dbtest.Write(t, s.db, at(1, boss), func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, "device.tried", ""); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, sql)
		return err
	})
}

func TestRevokeDevice(t *testing.T) {
	s, owner, a, b := twoDevices(t)
	on := device(t, s, b)
	for _, staff := range []int64{helper, floats} {
		if err := s.unlock(t.Context(), on, staff, goodPIN); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.unlock(t.Context(), on, pharm, wrongPIN); said(err) != "no_pin" {
		t.Fatal(err)
	}
	exec(t, owner, "delete from org.staff_shop where shop_id = 1 and staff_id = 6") // floats works only in shop 2 now
	code, err := s.issueCode(t.Context(), device(t, s, a), a, pharm, "owner-1", phrase)
	if err != nil {
		t.Fatal(err)
	}
	people, err := revoke(t, s, a, 2, "owner-1")
	if err != nil || len(people) != 2 || people[0].ID != helper && people[1].ID != helper || people[0].ID != floats && people[1].ID != floats {
		t.Errorf("SYS-05/S11 who used it: %+v, %v", people, err)
	}
	if now(t, s, b) != "out" || now(t, s, a) != "1" || rows(t, owner, "select count(*)::text from org.staff_unlock where device_id = 2 and locked_at is null") != "0" {
		t.Errorf("SYS-05/S6 the device is %s, the other one %s", now(t, s, b), now(t, s, a))
	}
	late := said(s.unlock(t.Context(), on, helper, goodPIN))
	_, screen := s.lockScreen(t.Context(), on)
	_, me := s.me(t.Context(), Caller{Session: Session{Actor: db.Actor{Shop: 1, Staff: helper, Device: 2}}})
	if late != "signed_out" || said(screen) != "signed_out" || said(me) != "signed_out" {
		t.Errorf("SYS-05/S6 on its way: a PIN %s, the screen %v, who am I %v", late, screen, me)
	}
	on.Staff = manager
	for what, err := range map[string]error{
		"a PIN with a code": s.setPINWithCode(t.Context(), on, pharm, code, nextPIN),
		"a new PIN":         s.changePIN(t.Context(), Session{db.Actor{Shop: 1, Staff: helper, Device: 2}, on.id, 0}, goodPIN, nextPIN),
		"a name":            s.renameDevice(t.Context(), on.Actor, 1, 1, "ชื่อใหม่"),
		"a setting":         s.changeSetting(t.Context(), on.Actor, "other_lock_minutes", "9", 0),
		"a person":          s.closeStaff(t.Context(), on.Actor, helper, 1, false),
	} {
		if said(err) != "signed_out" {
			t.Errorf("SYS-05/S6 on its way: %s, %v", what, err)
		}
	}
	before := register(t, s, at(1, boss))["B"]
	exec(t, owner, "update org.staff set active = false where id = 3; delete from platform.audit_log")
	people, err = s.revokeDevice(t.Context(), device(t, s, a), a, 2, "เหตุอื่น", "owner-5", phrase)
	if err != nil || len(people) != 1 || people[0].ID != floats {
		t.Errorf("SYS-05/S11 again: %+v, %v", people, err)
	}
	if after := register(t, s, at(1, boss))["B"]; after.RevokedAt != before.RevokedAt || *after.RevokedBy != *before.RevokedBy || *after.RevokedReason != why || rows(t, owner, "select count(*)::text from platform.audit_log") != "0" {
		t.Errorf("SYS-05/S11 the second one changed something: %+v", after)
	}

	if _, _, err := s.signIn(t.Context(), "", form1(as(2, true))); said(err) != "not_found" {
		t.Errorf("SYS-05/S7 sign in as it: %v", err)
	}
	if _, shops, err := s.signIn(t.Context(), "", form1(nil)); err != nil || len(shops[0].devices) != 1 {
		t.Errorf("SYS-05/S7 what there is to choose: %+v, %v", shops, err)
	}
	if got := said(s.renameDevice(t.Context(), at(1, boss), 2, 2, "ชื่อใหม่")); got != "device_revoked" {
		t.Errorf("SYS-05/S7 a new name: %s", got)
	}
	if err := asServer(t, s, "update org.device set revoked_at = null, revoked_by = null, revoked_reason = null, name = 'x' where id = 2"); err == nil || !strings.Contains(err.Error(), "a revoked device stays as it is") {
		t.Errorf("SYS-05/S7 the server changes a revoked device: %v", err)
	}
	exec(t, owner, "insert into org.device (shop_id, code, name, created_by, revoked_at) values (1, 'Z', 'ก่อนมีทะเบียน', 1, now())")
	if err := asServer(t, s, "update org.device set revoked_at = null where code = 'Z'"); err == nil || !strings.Contains(err.Error(), "a revoked device stays as it is") {
		t.Errorf("SYS-05/S7 one from before anybody wrote down who did it: %v", err)
	}
	exec(t, owner, "delete from org.device where code = 'Z'")
	_, _, err = s.signIn(t.Context(), b, form1(added("หลังร้าน")))
	if d := register(t, s, at(1, boss))["C"]; err != nil || !d.SignedIn || d.Name != "หลังร้าน" {
		t.Errorf("SYS-05/S8 the device that was found: %+v, %v", d, err)
	}
}

func TestRevokeAndSignInAtOnce(t *testing.T) {
	s, _, a, _ := twoDevices(t)
	s.outside = make(slots, 4)
	on := device(t, s, a)
	tokens := make([]string, 6)
	atOnce(t, len(tokens), func(i int) (err error) {
		if i == 3 {
			_, err = s.revokeDevice(t.Context(), on, a, 2, why, "owner-1", phrase)
			return err
		}
		f := form1(as(2, true))
		f.login = []string{"owner-1", "owner-5"}[i%2]
		tokens[i], _, err = s.signIn(t.Context(), "", f)
		return err
	})
	for _, token := range tokens {
		if got := now(t, s, token); got != "out" {
			t.Errorf("SYS-05/S7 a browser that signed in at that moment is %s", got)
		}
	}
	if d := register(t, s, at(1, boss))["B"]; !d.RevokedAt.Valid || d.SignedIn {
		t.Errorf("SYS-05/S7 %+v", d)
	}
}

func TestLastDevice(t *testing.T) {
	s, owner, a := shopWithAccounts(t)
	if people, err := revoke(t, s, a, 1, "owner-1"); err != nil || len(people) != 0 || now(t, s, a) != "out" {
		t.Errorf("SYS-05/S9 the device that asks: %+v, %v, it is %s", people, err, now(t, s, a))
	}
	// Four more, each time the only one of the shop. The one above counts too.
	last := ""
	for i := range 4 {
		if last != "" {
			if _, err := revoke(t, s, last, device(t, s, last).Device, "owner-1"); err != nil {
				t.Fatalf("SYS-05/S10 device %d: %v", i, err)
			}
		}
		last = signIn(t, s, "", form1(added("หน้าร้าน")))
	}
	id := device(t, s, last).Device
	if _, err := revoke(t, s, last, id, "owner-1"); said(err) != "last_device" || !strings.Contains(message(err), "อีกราว 24 ชั่วโมง") || now(t, s, last) != "locked" {
		t.Errorf("SYS-05/S13 the last one, and no more today: %v %s", err, message(err))
	}
	if _, err := revoke(t, s, last, id, "owner-5"); err != nil {
		t.Errorf("SYS-05/S13 another owner can add one: %v", err)
	}
	last, _, err := s.signIn(t.Context(), "", form1(added("หน้าร้าน")))
	if err != nil {
		t.Fatalf("SYS-05/S13 the first of a shop, after five others: %v", err)
	}
	exec(t, owner, "update org.device set created_at = created_at - interval '22 hours' where code = 'A'") // no room when this one is a day old
	if _, _, err := s.signIn(t.Context(), "", form1(added("อีกเครื่อง"))); said(err) != "devices_used" || !strings.Contains(message(err), "อีกราว 24 ชั่วโมง") {
		t.Errorf("SYS-05/S13 after the first of a shop: %v %s", err, message(err))
	}
	if codes := rows(t, owner, "select string_agg(code, ' ' order by id) from org.device where shop_id = 1"); codes != "A B C D E F" {
		t.Errorf("SYS-05/S8 codes %s", codes)
	}
	// Another owner revokes the other one of the last two, and has not saved it yet. It holds what LockDevices locks.
	exec(t, owner, "insert into org.device (shop_id, code, name, created_by) values (1, 'G', 'หลังร้าน', 5)")
	const first = "select pg_advisory_xact_lock(hashtextextended('org.device', 1)); update org.device set revoked_at = now() where code = 'G'"
	if err := meanwhile(t, owner, first, func() error { _, err := revoke(t, s, last, device(t, s, last).Device, "owner-1"); return err }); said(err) != "last_device" || !strings.Contains(message(err), "อีกราว 24 ชั่วโมง") {
		t.Errorf("SYS-05/S13 the last two at once: %v %s", err, message(err))
	}
}

func TestDevicesOfADay(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	s.outside = make(slots, 4)
	add := func(login string, shop int64, name string) error {
		_, _, err := s.signIn(t.Context(), "", deviceForm{login: login, password: phrase, shop: &shop, name: &name})
		return err
	}
	if err := add("owner-1", 2, "x"); said(err) != "not_found" {
		t.Fatal(err)
	}
	all := atOnce(t, 10, func(i int) error { return add("owner-5", int64(1+i%2), fmt.Sprint("เครื่อง ", i)) })
	made := rows(t, owner, "select count(*)::text from org.device where created_by = 5")
	if times(all, "<nil>") != 5 || times(all, "devices_used") != 5 || made != "5" {
		t.Errorf("SYS-05/S12 ten at once in two shops: %s were made, %v", made, all)
	}
	exec(t, owner, "delete from org.device_session where device_id > 1; delete from org.device where id = (select max(id) from org.device)")
	// Another shop adds the fifth and has not saved it yet. It holds the row of the owner, as lockAuthority does.
	fifth := "select from org.staff where id = 5 for no key update; insert into org.device (shop_id, code, name, created_by) values (2, 'Z', 'เครื่องที่ห้า', 5)"
	if err := meanwhile(t, owner, fifth, func() error { return add("owner-5", 1, "เครื่องที่หก") }); said(err) != "devices_used" {
		t.Errorf("SYS-05/S12 two shops at one moment: %v", err)
	}
	exec(t, owner, "update org.device set created_at = created_at - interval '3 hours'")
	if err := add("owner-5", 1, "อีก"); said(err) != "devices_used" || !strings.Contains(message(err), "อีกราว 21 ชั่วโมง") {
		t.Errorf("SYS-05/S12 the sixth: %v %s", err, message(err))
	}
	outside := 1
	if err := dbtest.Unscoped(t, s.db, func(ctx context.Context, tx *db.Tx) error {
		return tx.QueryRow(ctx, "select made from org.devices_added(5, 5)").Scan(&outside)
	}); err != nil || outside != 0 {
		t.Errorf("SYS-05/S12 without a shop it shows %d, %v", outside, err)
	}
	f := form1(as(1, true))
	f.login = "owner-5"
	signIn(t, s, "", f) // instead of another browser
	if err := add("owner-1", 1, "ของอีกคน"); err != nil {
		t.Errorf("SYS-05/S12 another owner: %v", err)
	}
	exec(t, owner, "update org.device set created_at = created_at + interval '30 days'")
	if err := add("owner-5", 1, "หลังนาฬิกาถอย"); err != nil {
		t.Errorf("SYS-05/S12 after the clock went back: %v", err)
	}
}

func TestTraceOfDevices(t *testing.T) {
	s, owner, a, _ := twoDevices(t)
	exec(t, owner, "delete from platform.audit_log")
	if err := s.renameDevice(t.Context(), at(1, manager), 2, 1, "ใหม่"); err != nil {
		t.Fatal(err)
	}
	if _, err := revoke(t, s, a, 2, "owner-5"); err != nil {
		t.Fatal(err)
	}
	want := `8 device.renamed - 2 {"name": "หลังร้าน"} {"name": "ใหม่"}
5 device.revoked เครื่องหาย 2 {"revoked_at": null} {"revoked_at": "T"} revoked_by,revoked_reason`
	if got := rows(t, owner, `select concat_ws(' ', staff_id, action, coalesce(reason, '-'), entity_id, before, regexp_replace(after::text, '20[^"]*', 'T'), nullif(array_to_string(other_columns, ','), '')) from platform.audit_log where entity = 'org.device' order by id`); got != want {
		t.Errorf("SYS-05/S14 got\n%s\nwant\n%s", got, want)
	}
}
