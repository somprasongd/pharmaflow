package org

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const nextPhrase = "ประโยคใหม่ที่สมมติขึ้นมา"

// changed is what the page of the trace shows of a new password.
const changed = `{"device":"หน้าร้าน","did":[{"reason":null,"sentence":"เปลี่ยนรหัสผ่านของบัญชีเจ้าของ"}],"isSystem":false,"moreRows":0,"rows":[{"change":"event","fields":[],"kind":"staff","label":"พนักงาน","name":"สมมติ เจ้าของ"}],"who":"สมมติ เจ้าของ"}`

func TestChangePassword(t *testing.T) {
	s, owner, a, b := twoDevices(t)
	exec(t, owner, `insert into org.account (organization_id, staff_id, login, password_hash) select 1, 8, 'owner-8', password_hash from org.account where staff_id = 1;
		insert into org.staff_shop (shop_id, staff_id, role) values (3, 8, 'owner'); delete from org.password_attempt`)
	hashes := func() string {
		return rows(t, owner, "select staff_id || password_hash from org.account order by staff_id")
	}
	before := hashes()
	on := device(t, s, a)
	assistant := on
	assistant.Staff = helper // whose right is gone since the request was let in
	for what, one := range map[string]struct {
		on                    Session
		login, old, new, want string
	}{
		"an assistant":             {assistant, "owner-1", phrase, nextPhrase, "forbidden"},
		"the owner of other shops": {on, "owner-7", phrase, nextPhrase, "forbidden"},
		"who manages this one too": {on, "owner-8", phrase, nextPhrase, "forbidden"},
	} {
		if err := s.changePassword(t.Context(), one.on, a, one.login, one.old, one.new); said(err) != one.want {
			t.Errorf("SYS-03/S73 %s: %v", what, err)
		}
	}
	// Refused before the old one is looked at, so it says the same whatever that is, and does not count.
	for _, old := range []string{phrase, "ผิด"} {
		for what, password := range map[string]string{"short": "สั้น", "easy": strings.Repeat("ab", 10), "the login name": "x owner-1 x owner-1", "long": strings.Repeat("ยาวมาก", 40), "the old one": old} {
			if err := s.changePassword(t.Context(), on, a, "owner-1", old, password); said(err) != "invalid newPassword" {
				t.Errorf("SYS-03/S74 %s: %v", what, err)
			}
		}
	}
	if n := rows(t, owner, "select count(*)::text from org.password_attempt where not was_right"); n != "0" || hashes() != before {
		t.Errorf("SYS-03/S74 %s wrong tries, or a password was changed", n)
	}

	// The wrong ones of every place where this browser types it are one count.
	for i := range 5 {
		var err error
		if i%2 == 0 {
			err = s.changePassword(t.Context(), on, a, "owner-1", "ผิด", nextPhrase)
		} else {
			err = s.signOut(t.Context(), on, a, "owner-1", "ผิด")
		}
		if said(err) != "wrong_login" {
			t.Errorf("SYS-03/S74 wrong password %d: %v", i+1, err)
		}
	}
	if err := s.changePassword(t.Context(), on, a, "owner-1", phrase, nextPhrase); said(err) != "password_paused" || hashes() != before {
		t.Errorf("SYS-03/S74 the right one during the pause: %v", err)
	}

	exec(t, owner, "delete from org.password_attempt; delete from platform.audit_log")
	if err := s.changePassword(t.Context(), on, a, " Owner-1", phrase, nextPhrase); err != nil {
		t.Fatalf("SYS-03/S73 %v", err)
	}
	if after := strings.Split(hashes(), "\n"); after[0] == strings.Split(before, "\n")[0] || !slices.Equal(after[1:], strings.Split(before, "\n")[1:]) {
		t.Errorf("SYS-03/S73 one account, and no other, has a new password: %q", after)
	}
	if now(t, s, a) != "1" || now(t, s, b) != "locked" || s.unlock(t.Context(), device(t, s, b), helper, goodPIN) != nil {
		t.Errorf("SYS-03/S75 the device that asked is %s, the other one %s", now(t, s, a), now(t, s, b))
	}
	if _, _, err := s.signIn(t.Context(), b, form1(as(2, true))); said(err) != "wrong_login" {
		t.Errorf("SYS-03/S73 the old password: %v", err)
	}
	if _, shops, err := s.signIn(t.Context(), b, form1(func(f *deviceForm) { f.password = nextPhrase })); err != nil || len(shops) != 1 {
		t.Errorf("SYS-03/S73 the new password: %v", err)
	}

	if got := traceOf(t, s, at(1, boss), orgapi.ListTraceParams{}); got != changed {
		t.Errorf("SYS-03/S76 got\n%s\nwant\n%s", got, changed)
	}
	if all := rows(t, owner, "select l::text from platform.audit_log l"); !strings.Contains(all, "password_hash") || strings.Contains(all, "argon2") || strings.Contains(all, phrase) || strings.Contains(all, nextPhrase) {
		t.Errorf("SYS-03/S76 the audit log: %s", all)
	}

	exec(t, owner, "update org.staff_unlock set locked_at = now(), locked_why = 'locked' where locked_at is null")
	if err := s.changePassword(t.Context(), on, a, "owner-1", nextPhrase, phrase); said(err) != "locked" {
		t.Errorf("SYS-03/S73 the screen is locked: %v", err)
	}
}

func TestCodesOfTheOldPassword(t *testing.T) {
	s, owner, a, _ := twoDevices(t)
	on := device(t, s, a)
	code := func(password string) string {
		made, err := s.issueCode(t.Context(), on, a, helper, "owner-1", password)
		if err != nil {
			t.Fatal(err)
		}
		return made
	}
	exec(t, owner, "delete from platform.audit_log")
	made := code(phrase)
	if err := s.changePassword(t.Context(), on, a, "owner-1", phrase, nextPhrase); err != nil {
		t.Fatal(err)
	}
	if err := s.setPINWithCode(t.Context(), on, helper, made, nextPIN); said(err) != "wrong_code" {
		t.Errorf("SYS-03/S75 a code that the old password made: %v", err)
	}
	// Making a code changes nothing of the shop, so the page has only the password.
	if got := traceOf(t, s, at(1, boss), orgapi.ListTraceParams{}); got != changed {
		t.Errorf("SYS-03/S76 with a code that was not used: got\n%s\nwant\n%s", got, changed)
	}

	// The change is saved while somebody uses the code.
	made = code(nextPhrase)
	if err := meanwhile(t, owner, "update org.pin_code set valid_until = now() where staff_id = 3", func() error { return s.setPINWithCode(t.Context(), on, helper, made, nextPIN) }); said(err) != "wrong_code" {
		t.Errorf("SYS-03/S75 a code in use: %v", err)
	}

	made = code(nextPhrase)
	exec(t, owner, "update org.pin_code set created_by = 8 where valid_until > now()")
	if err := s.changePassword(t.Context(), on, a, "owner-1", nextPhrase, phrase); err != nil {
		t.Fatal(err)
	}
	if err := s.setPINWithCode(t.Context(), on, helper, made, nextPIN); err != nil {
		t.Errorf("SYS-03/S75 a code of another owner: %v", err)
	}
	// The same for using one.
	if got := traceOf(t, s, at(1, boss), orgapi.ListTraceParams{}); got != changed+"\n"+changed {
		t.Errorf("SYS-03/S76 the codes that were made and used: got\n%s", got)
	}
	if all := rows(t, owner, "select l::text from platform.audit_log l"); !strings.Contains(all, "org.pin_code") || !strings.Contains(all, "org.staff_pin") || strings.Contains(all, "argon2") || strings.Contains(all, made) {
		t.Errorf("SYS-03/S76 the audit log: %s", all)
	}
}

// Each is held up between the right password and its change, and meanwhile the password becomes another one.
func TestOldPasswordOnItsWay(t *testing.T) {
	s, owner, a, _ := twoDevices(t)
	on := device(t, s, a)
	was := rows(t, owner, "select password_hash from org.account where staff_id = 1")
	set := func(hash string) string {
		return "update org.account set password_hash = '" + hash + "' where staff_id = 1"
	}
	first := "select from org.staff where id = 1 for no key update; " + set(hashOf(nextPhrase))
	state := func() string {
		return rows(t, owner, `select concat_ws(' ', (select count(*) from org.device), (select count(*) from org.device_session where ended_at is null), (select count(*) from org.device where revoked_at is null),
			(select count(*) from org.pin_code), (select count(*) from org.pin_attempt where result = 'lifted'), (select count(*) from platform.audit_log))`)
	}
	before := state()
	for what, do := range map[string]func() error{
		"signing in": func() error {
			_, _, err := s.signIn(t.Context(), "", form1(added("อีกเครื่อง")))
			return err
		},
		"signing out": func() error { return s.signOut(t.Context(), on, a, "owner-1", phrase) },
		"a code":      func() error { _, err := s.issueCode(t.Context(), on, a, helper, "owner-1", phrase); return err },
		"a pause":     func() error { return s.liftPause(t.Context(), on, a, helper, "owner-1", phrase) },
		"revoking":    func() error { _, err := revoke(t, s, a, 2, "owner-1"); return err },
		"another new password": func() error {
			return s.changePassword(t.Context(), on, a, "owner-1", phrase, nextPhrase+" อีก")
		},
	} {
		if err := meanwhile(t, owner, first, do); said(err) != "wrong_login" {
			t.Errorf("SYS-03/S75 %s: %v", what, err)
		}
		if after := state(); after != before {
			t.Errorf("SYS-03/S75 %s changed something: %s, before %s", what, after, before)
		}
		exec(t, owner, set(was))
	}
}

func TestServerChangesNoPasswordItself(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	hash := rows(t, owner, "select password_hash from org.account where staff_id = 1")
	for sql, want := range map[string]string{
		"update org.account set password_hash = 'x'":                                 "permission denied",
		"select org.change_password(1, '$argon2id$x', '$argon2id$y')":                "the password is another one by now",
		"select org.change_password(5, '" + hash[:len(hash)-1] + "', '$argon2id$y')": "the password is another one by now",
	} {
		if err := asServer(t, s, sql); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("SYS-03/S76 %s: %v", sql, err)
		}
	}
	if err := dbtest.Unscoped(t, s.db, func(ctx context.Context, tx *db.Tx) error {
		is := true
		if err := tx.QueryRow(ctx, "select org.is_password(1, $1)", hash).Scan(&is); err != nil || is {
			t.Errorf("SYS-03/S76 without a shop it says %t, %v", is, err)
		}
		return nil
	}); err != nil {
		t.Error(err)
	}
}
