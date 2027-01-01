package org

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/argon2"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const (
	phrase   = "ประโยคสมมติสำหรับทดสอบ"
	goodPIN  = "271604"
	nextPIN  = "830592"
	wrongPIN = "495138"
)

// A test does not say that the program is busy because the machine is.
func init() { patience = time.Minute }

// shopWithAccounts has an account for boss, both and other, with the same password, and a device that boss signed in.
func shopWithAccounts(t *testing.T) (s *Service, owner *pgxpool.Pool, token string) {
	t.Helper()
	s, owner = setup(t)
	exec(t, owner, `insert into org.account (organization_id, staff_id, login, password_hash) select 1, id, 'owner-' || id, '`+hashOf(phrase)+`' from org.staff where id in (1, 5, 7)`)
	return s, owner, signIn(t, s, "", form1(func(f *deviceForm) { f.name = ptr("หน้าร้าน") }))
}

// form1 signs in to shop 1 as boss.
func form1(how func(*deviceForm)) deviceForm {
	shop := int64(1)
	f := deviceForm{login: "owner-1", password: phrase, shop: &shop}
	if how != nil {
		how(&f)
	}
	return f
}

func as(device int64, takeOver bool) func(*deviceForm) {
	return func(f *deviceForm) { f.device, f.takeOver = &device, takeOver }
}

func signIn(t *testing.T, s *Service, old string, f deviceForm) string {
	t.Helper()
	token, _, err := s.signIn(t.Context(), old, f)
	if err != nil || token == "" {
		t.Fatalf("not signed in: %v", err)
	}
	return token
}

// now is what the program knows about a token: "out", "locked", or who unlocked it.
func now(t *testing.T, s *Service, token string) string {
	t.Helper()
	at, ok, err := s.find(t.Context(), token)
	switch {
	case err != nil:
		t.Fatal(err)
	case !ok:
		return "out"
	case at.Staff == 0:
		return "locked"
	}
	return fmt.Sprint(at.Staff)
}

func device(t *testing.T, s *Service, token string) Session {
	t.Helper()
	at, ok, err := s.find(t.Context(), token)
	if err != nil || !ok {
		t.Fatalf("not signed in: %v", err)
	}
	return at
}

// hasPIN gives a PIN to people, as if they had set it.
func hasPIN(t *testing.T, owner *pgxpool.Pool, pin string, staff ...int64) {
	t.Helper()
	salt := random(16)
	for _, id := range staff {
		if err := dbtest.Exec(t, owner, "insert into org.staff_pin (organization_id, staff_id, hash, hint_salt, hint) values (1, $1, $2, $3, $4)", id, hashOf(pin), salt, hintOf(salt, pin)); err != nil {
			t.Fatal(err)
		}
	}
}

// pinTries has what somebody tried. The server also writes in that table that its clock went back (SYS-03/S34), and that of a
// virtual machine does so now and then, also while a test runs.
const pinTries = "org.pin_attempt where source <> 'clock'"

// later lets time pass: everything that was tried or used moves back.
func later(t *testing.T, owner *pgxpool.Pool, by string) {
	t.Helper()
	exec(t, owner, strings.ReplaceAll(`update org.pin_attempt set at = at - interval 'T'; update org.password_attempt set at = at - interval 'T';
		update org.staff_unlock set active_at = active_at - interval 'T'; update org.pin_code set valid_until = valid_until - interval 'T', created_at = created_at - interval 'T'`, "T", by))
}

func atOnce(t *testing.T, n int, do func(i int) error) []error {
	t.Helper()
	all := make([]error, n)
	var wait sync.WaitGroup
	for i := range n {
		wait.Go(func() { all[i] = do(i) })
	}
	soon.Ended(t, "all that began at once", wait.Wait)
	return all
}

func times(all []error, code string) (n int) {
	for _, err := range all {
		if said(err) == code {
			n++
		}
	}
	return n
}

func TestChooseShopAndDevice(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	exec(t, owner, "insert into org.device (shop_id, code, name, created_by) values (3, 'A', 'ของบริษัทอื่น', 7)")
	asBoth := func(f *deviceForm) { f.login, f.shop = " Owner-5 ", nil }
	token, shops, err := s.signIn(t.Context(), "", form1(asBoth))
	if err != nil || token != "" || len(shops) != 2 || shops[0].name != "one" || len(shops[0].devices) != 1 || !shops[0].devices[0].InUse || shops[1].name != "two" || len(shops[1].devices) != 0 {
		t.Errorf("SYS-03/S2 two shops: %+v %v", shops, err)
	}
	if token, shops, err := s.signIn(t.Context(), "", form1(nil)); err != nil || token != "" || len(shops) != 1 || len(shops[0].devices) != 1 {
		t.Errorf("SYS-03/S2 no device: %+v %v", shops, err)
	}
	for name, how := range map[string]func(*deviceForm){
		"another shop":             func(f *deviceForm) { *f.shop = 3 },
		"no shop":                  func(f *deviceForm) { *f.shop = 99 },
		"a device of others":       as(2, true),
		"a device that is not":     as(99, true),
		"another shop, new":        func(f *deviceForm) { *f.shop = 2; f.name = ptr("x") },
		"a shop of the same group": func(f *deviceForm) { f.login = "owner-7"; f.name = ptr("x") },
	} {
		if _, _, err := s.signIn(t.Context(), "", form1(how)); said(err) != "not_found" {
			t.Errorf("SYS-03/S2 %s: %v", name, err)
		}
	}
	exec(t, owner, "update org.device set revoked_at = now() where shop_id = 1")
	if _, _, err := s.signIn(t.Context(), "", form1(as(1, true))); said(err) != "not_found" {
		t.Errorf("SYS-03/S8 a device that was revoked: %v", err)
	}
	if n := rows(t, owner, "select count(*)::text from org.device_session"); n != "1" {
		t.Errorf("SYS-03/S2 %s sessions, want the first one", n)
	}
}

func TestDevices(t *testing.T) {
	s, owner, first := shopWithAccounts(t)
	for name, f := range map[string]*string{"no name": ptr(" "), "a long name": ptr(strings.Repeat("ก", 61)), "the same name": ptr("หน้าร้าน "), "looks the same": ptr("หน้า\u200bร้าน")} {
		if _, _, err := s.signIn(t.Context(), "", form1(func(d *deviceForm) { d.name = f })); said(err) != "invalid newDevice" {
			t.Errorf("SYS-03/S4 %s: %v", name, err)
		}
	}
	exec(t, owner, "update org.device set created_at = now() - interval '2 days'") // no more than five a day (SYS-05/S12)
	// Two owners: one of them alone waits for their own row, which would hide a missing lock.
	s.outside = make(slots, 4)
	owners := func(i int) string { return []string{"owner-1", "owner-5"}[i%2] }
	all := atOnce(t, 10, func(i int) error {
		_, _, err := s.signIn(t.Context(), "", form1(func(f *deviceForm) { f.login, f.name = owners(i), ptr(fmt.Sprint("เครื่อง ", i)) }))
		return err
	})
	if codes := rows(t, owner, "select string_agg(code, ' ' order by code) from org.device where shop_id = 1"); times(all, "<nil>") != 10 || codes != "A B C D E F G H I J K" {
		t.Errorf("SYS-03/S4 %v, codes %s", all, codes)
	}
	if err := s.db.Read(t.Context(), db.Actor{Shop: 1, Staff: boss}, func(ctx context.Context, r db.Reader) error {
		now, err := db.PointOf(ctx, r)
		if noted := rows(t, owner, "select string_agg(distinct epoch, ' ') from org.device where code <> 'A'"); noted != now.Epoch {
			t.Errorf("OFF-01/S103 the database that added them is noted as %q, want %q", noted, now.Epoch)
		}
		return err
	}); err != nil {
		t.Error(err)
	}
	for n, want := range map[int64]string{0: "A", 25: "Z", 26: "AA", 51: "AZ", 52: "BA", 701: "ZZ", 702: "AAA"} {
		if got := deviceCode(n); got != want {
			t.Errorf("SYS-03/S4 the device after %d is %s, want %s", n, got, want)
		}
	}

	if _, _, err := s.signIn(t.Context(), "", form1(as(1, false))); said(err) != "device_in_use" || now(t, s, first) != "locked" {
		t.Errorf("SYS-03/S3 without saying so: %v, the older one is %s", err, now(t, s, first))
	}
	hasPIN(t, owner, goodPIN, helper)
	if err := s.unlock(t.Context(), device(t, s, first), helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	old := device(t, s, first)
	tokens := make([]string, 6)
	all = atOnce(t, len(tokens), func(i int) (err error) {
		f := form1(as(1, true))
		f.login = owners(i)
		tokens[i], _, err = s.signIn(t.Context(), "", f)
		return err
	})
	live := 0
	for _, token := range tokens {
		if now(t, s, token) == "locked" {
			live++
		}
	}
	if times(all, "<nil>") != len(tokens) || live != 1 || now(t, s, first) != "out" {
		t.Errorf("SYS-03/S3 %d live, the older one is %s: %v", live, now(t, s, first), all)
	}
	// What was on its way when the session ended.
	if err := s.unlock(t.Context(), old, helper, goodPIN); said(err) != "signed_out" {
		t.Errorf("SYS-03/S3 a PIN of the older browser: %v", err)
	}
	if left := rows(t, owner, "select locked_why from org.staff_unlock"); left != "signed_out" {
		t.Errorf("SYS-03/S3 who worked there: %q", left)
	}

	// A browser is one device: what it was before is free again.
	id := func(code string) (id int64) {
		if err := dbtest.Within(t, "the number of a device", func(ctx context.Context) error {
			return owner.QueryRow(ctx, "select id from org.device where shop_id = 1 and code = $1", code).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	was := signIn(t, s, "", form1(as(id("B"), true)))
	is := signIn(t, s, was, form1(as(id("C"), true)))
	if now(t, s, was) != "out" || now(t, s, is) != "locked" {
		t.Errorf("SYS-03/S3 the browser was %s and is %s", now(t, s, was), now(t, s, is))
	}
	signIn(t, s, "", form1(as(id("B"), false)))
}

func TestWrongPassword(t *testing.T) {
	s, owner, known := shopWithAccounts(t)
	exec(t, owner, `insert into org.staff (organization_id, name) values (1, 'สมมติ อดีตเจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 9, 'assistant');
		insert into org.account (organization_id, staff_id, login, password_hash) select 1, 9, 'owner-9', password_hash from org.account where staff_id = 1;
		delete from org.password_attempt`)
	try := func(token, login, password string) error {
		_, err := s.proveOwner(t.Context(), s.outside, token, login, password)
		return err
	}
	in := func(login, password string) string {
		_, _, err := s.signIn(t.Context(), "", form1(func(f *deviceForm) { f.login, f.password = login, password }))
		return err.Error()
	}
	same := in("owner-1", "ผิด")
	for name, one := range map[string][2]string{"no such name": {"nobody", phrase}, "not a name": {"a\x00' or", phrase}, "nothing": {"", ""}, "an owner before": {"owner-9", phrase}} {
		if got := in(one[0], one[1]); got != same {
			t.Errorf("SYS-03/S5 %s: %q, a wrong password: %q", name, got, same)
		}
	}

	// The same for a name that exists and one that does not.
	for _, login := range []string{"owner-1", "nobody"} {
		exec(t, owner, "delete from org.password_attempt")
		for i, want := range []string{"wrong_login", "wrong_login", "wrong_login", "wrong_login", "wrong_login", "password_paused", "password_paused"} {
			if err := try("", login, "ผิด"); said(err) != want {
				t.Errorf("SYS-03/S6 %s, wrong password %d: %v", login, i+1, err)
			}
		}
		for _, wait := range []struct{ short, rest string }{{"50 seconds", "11 seconds"}, {"110 seconds", "11 seconds"}, {"230 seconds", "11 seconds"}, {"470 seconds", "11 seconds"}, {"890 seconds", "11 seconds"}, {"890 seconds", "11 seconds"}} {
			later(t, owner, wait.short)
			if err := try("", login, phrase); said(err) != "password_paused" {
				t.Errorf("SYS-03/S6 %s after %s: %v", login, wait.short, err)
			}
			later(t, owner, wait.rest)
			if err := try("", login, "ผิด"); said(err) != "wrong_login" {
				t.Errorf("SYS-03/S6 %s after %s more: %v", login, wait.rest, err)
			}
		}
	}

	exec(t, owner, "delete from org.password_attempt")
	many := make(slots, 10) // the one slot of outsiders would hide a missing lock
	if all := atOnce(t, 20, func(int) error { _, err := s.proveOwner(t.Context(), many, "", "owner-1", "ผิด"); return err }); times(all, "wrong_login") != 5 || times(all, "password_paused") != 15 {
		t.Errorf("SYS-03/S6 20 at once: %v", all)
	}
	if err := try("", "owner-1", phrase); said(err) != "password_paused" {
		t.Errorf("SYS-03/S7 a browser that nobody knows: %v", err)
	}
	if err := try(known, "owner-1", phrase); err != nil {
		t.Errorf("SYS-03/S7 a device of the shop: %v", err)
	}
	exec(t, owner, "update org.device_session set ended_at = now(), ended_by = 1")
	if err := try(known, "owner-1", phrase); err != nil {
		t.Errorf("SYS-03/S7 a device that has to sign in again: %v", err)
	}
	for range 5 {
		_ = try(known, "owner-1", "ผิด")
	}
	if err := try(known, "owner-1", phrase); said(err) != "password_paused" {
		t.Errorf("SYS-03/S7 a known browser has its own count: %v", err)
	}
	// Names that nobody has are not kept.
	later(t, owner, "25 hours")
	_ = try("", "owner-1", "ผิด")
	_ = try("", "nobody", "ผิด")
	later(t, owner, "25 hours")
	_ = try("", "owner-1", "ผิด")
	if n := rows(t, owner, "select count(*)::text from org.password_attempt where staff_id is null"); n != "0" {
		t.Errorf("SYS-03/S6 %s tries for names that nobody has are older than a day", n)
	}
}

// The same work for a name that does not exist. Counted, because time differs from run to run.
func TestSameWorkForEveryName(t *testing.T) {
	if matches("", "x") || matches(nobodys(), "x") {
		t.Error("SYS-03/S5 nobody has a password")
	}
	for _, hash := range []string{nobodys(), hashOf(phrase)} {
		if !strings.HasPrefix(hash, "$argon2id$v=19$m=19456,t=2,p=1$") {
			t.Errorf("SYS-03/S5 the cost is %.35s", hash)
		}
	}
	if took := testing.Benchmark(func(b *testing.B) {
		for b.Loop() {
			matches("", "x")
		}
	}).AllocedBytesPerOp(); took < hashMemory*1024 {
		t.Errorf("SYS-03/S5 it takes %d bytes to say no for nobody", took)
	}
	for _, broken := range []string{"x", "$argon2id$v=19$m=19456,t=2,p=1$", "$argon2id$v=19$m=19456,t=2,p=1$AAAA$", "$argon2id$v=16$m=8,t=1,p=1$AAAA$AAAA"} {
		if matches(broken, "") {
			t.Errorf("SYS-03/S5 %q is right", broken)
		}
	}
}

// Counted, not timed: a name that nobody has costs exactly what a real one does.
func TestEveryNameIsHashedOnce(t *testing.T) {
	dbtest.Alone(t, "it counts what all of them hash")
	s, owner, token := shopWithAccounts(t)
	exec(t, owner, "insert into org.account (organization_id, staff_id, login, password_hash) select 1, 8, 'owner-8', password_hash from org.account where staff_id = 1")
	matches("", "") // makes the hash of nobody
	var ran atomic.Int32
	stretch = func(password, salt []byte, time, memory uint32, threads uint8, keyLen uint32) []byte {
		ran.Add(1)
		return argon2.IDKey(password, salt, time, memory, threads, keyLen)
	}
	defer func() { stretch = argon2.IDKey }()
	for name, login := range map[string]string{"a real one": "owner-1", "nobody has it": "owner-99", "no owner any more": "owner-8", "no name at all": "ชื่อ\x00", "empty": ""} {
		for _, from := range []string{token, ""} {
			ran.Store(0)
			if _, _, err := s.signIn(t.Context(), from, deviceForm{login: login, password: "x"}); said(err) != "wrong_login" {
				t.Errorf("SYS-03/S5 %s: %v", name, err)
			}
			if n := ran.Load(); n != 1 {
				t.Errorf("SYS-03/S5 %s: hashed %d times, want 1", name, n)
			}
		}
	}
}

func TestSessionEnds(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	for name, sql := range map[string][2]string{
		"the owner is closed":       {"update org.staff set active = false where id = 1", "update org.staff set active = true where id = 1"},
		"is no owner now":           {"update org.staff_shop set valid_until = org.today() - 1 where shop_id = 1 and staff_id = 1", "update org.staff_shop set valid_until = null where shop_id = 1 and staff_id = 1"},
		"may not manage it":         {"insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'manage-shop', false)", "delete from org.staff_permission where staff_id = 1"},
		"the device is revoked":     {"update org.device set revoked_at = now()", "alter table org.device disable trigger keep_revoked; update org.device set revoked_at = null; alter table org.device enable trigger keep_revoked"},
		"nobody for 30 days":        {"update org.device_session set created_at = now() - interval '30 days 1 minute'", "update org.device_session set created_at = now() - interval '29 days'"},
		"a token that was never so": {"update org.device_session set token_hash = sha256(token_hash)", "update org.device_session set token_hash = '\\x" + fmt.Sprintf("%x", digest(token)) + "'"},
	} {
		exec(t, owner, sql[0])
		if is := now(t, s, token); is != "out" {
			t.Errorf("SYS-03/S8 %s: %s", name, is)
		}
		exec(t, owner, sql[1])
		if is := now(t, s, token); is != "locked" {
			t.Errorf("SYS-03/S8 %s, and back: %s", name, is)
		}
	}
	exec(t, owner, "update org.device_session set created_at = now() - interval '90 days'")
	hasPIN(t, owner, goodPIN, helper)
	exec(t, owner, "insert into org.staff_unlock (shop_id, device_id, session_id, staff_id, active_at, locked_at, locked_why) values (1, 1, 1, 3, now() - interval '29 days', now(), 'locked')")
	if is := now(t, s, token); is != "locked" {
		t.Errorf("SYS-03/S8 used 29 days ago: %s", is)
	}
}

func TestLastAccountStays(t *testing.T) {
	s, _, _ := shopWithAccounts(t)
	if err := s.closeStaff(t.Context(), at(2, both), both, 1, false); said(err) != "own_rights" {
		t.Fatal(err)
	}
	// Shop 1 has two owners with an account, shop 3 has one. Shop 1 gets a third without one.
	third, err := s.addStaff(t.Context(), at(1, boss), newcomer(roles(Owner)))
	if err != nil {
		t.Fatal(err)
	}
	refusals := 0
	for range 2 { // each of the two is closed by the new one, and the second time it is the last
		for _, id := range []int64{boss, both} {
			err := change(t, s, at(1, third), id, roles(Assistant))
			if err != nil && said(err) != "invalid roles" {
				t.Errorf("SYS-03/S9 %d: %v", id, err)
			} else if err != nil {
				refusals++
			}
		}
	}
	if refusals != 2 {
		t.Errorf("SYS-03/S9 refused %d times, want the last one twice", refusals)
	}
}

func TestLastAccountStaysAtOnce(t *testing.T) {
	_, owner, _ := shopWithAccounts(t)
	exec(t, owner, "insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของสาม'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 9, 'owner')")
	for name, sql := range map[string]string{
		"close":           "update org.staff set active = false where id = %d",
		"another role":    "update org.staff_shop set role = 'assistant' where shop_id = 1 and role = 'owner' and staff_id = %d",
		"take the role":   "delete from org.staff_shop where shop_id = 1 and role = 'owner' and staff_id = %d",
		"give a last day": "update org.staff_shop set valid_until = '2099-12-31' where shop_id = 1 and role = 'owner' and staff_id = %d",
		"take the right":  "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, %d, 'manage-shop', false)",
	} {
		all := atOnce(t, 2, func(i int) error {
			err := dbtest.Exec(t, owner, fmt.Sprintf(sql, []int64{boss, both}[i]))
			return err
		})
		refused := 0
		for _, err := range all {
			if db.Violated(err) == "shop_keeps_account" {
				refused++
			}
		}
		if refused != 1 {
			t.Errorf("SYS-03/S9 %s, both at once: %v", name, all)
		}
		exec(t, owner, `delete from org.staff_permission where permission = 'manage-shop' and not allowed; update org.staff set active = true;
			update org.staff_shop set valid_until = null; insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (1, 5, 'owner') on conflict do nothing;
			delete from org.staff_shop where shop_id = 1 and staff_id in (1, 5) and role <> 'owner'`)
	}
}

func TestUnlock(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper, pharm, floats)
	at := device(t, s, token)
	unlock := func(staff int64) {
		t.Helper()
		if err := s.unlock(t.Context(), at, staff, goodPIN); err != nil {
			t.Fatal(err)
		}
	}
	unlock(helper)
	if is := device(t, s, token); is.Staff != helper || is.Shop != 1 || is.Device != 1 {
		t.Errorf("SYS-03/S11 %+v", is.Actor)
	}
	before := device(t, s, token)
	unlock(pharm)
	if is := now(t, s, token); is != fmt.Sprint(pharm) {
		t.Errorf("SYS-03/S11 somebody else: %s", is)
	}
	// What the one before still sends reaches nothing of the next one.
	if err := s.lock(t.Context(), before); err != nil || now(t, s, token) != fmt.Sprint(pharm) {
		t.Errorf("SYS-03/S12 a late lock of the one before: %v, now %s", err, now(t, s, token))
	}
	if err := s.lock(t.Context(), device(t, s, token)); err != nil || now(t, s, token) != "locked" {
		t.Errorf("SYS-03/S12 %v, now %s", err, now(t, s, token))
	}
	if got := rows(t, owner, "select concat_ws(' ', staff_id, device_id, locked_why) from org.staff_unlock order by id"); got != "3 1 next_person\n2 1 locked" {
		t.Errorf("SYS-03/S11 who worked here: %s", got)
	}
	// Two at once: one of them has it, and the other one is written down as done.
	if all := atOnce(t, 6, func(i int) error { return s.unlock(t.Context(), at, []int64{helper, floats}[i%2], goodPIN) }); times(all, "<nil>") != 6 {
		t.Errorf("SYS-03/S11 at once: %v", all)
	}
	if n := rows(t, owner, "select count(*) filter (where locked_at is null) || ' of ' || count(*) from org.staff_unlock"); n != "1 of 8" {
		t.Errorf("SYS-03/S11 at once: %s are open", n)
	}

	for name, one := range map[string]struct {
		staff int64
		sql   string
	}{
		"closed":       {helper, "update org.staff set active = false where id = 3"},
		"the last day": {floats, "update org.staff_shop set valid_until = org.today() - 1 where shop_id = 1 and staff_id = 6"},
		"no role here": {pharm, "delete from org.staff_shop where shop_id = 1 and staff_id = 2"},
	} {
		unlock(one.staff)
		exec(t, owner, one.sql)
		if is := now(t, s, token); is != "locked" {
			t.Errorf("SYS-03/S14 %s: %s", name, is)
		}
		if err := s.unlock(t.Context(), at, one.staff, goodPIN); said(err) != "not_found" {
			t.Errorf("SYS-03/S14 %s, and a right PIN: %v", name, err)
		}
	}
	for _, id := range []int64{other, 99, 0} {
		if err := s.unlock(t.Context(), at, id, goodPIN); err == nil || said(err) == "wrong_pin" || said(err) == "no_pin" {
			t.Errorf("SYS-03/S14 %d does not work here: %v", id, err)
		}
	}
}

func TestIdle(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	exec(t, owner, "insert into org.staff_shop (shop_id, staff_id, role) values (1, 6, 'pharmacist') on conflict do nothing; update org.staff set license_no = 'MADE-UP-6' where id = 6")
	hasPIN(t, owner, goodPIN, helper, pharm, floats)
	passed := func(by string) {
		t.Helper()
		exec(t, owner, "update org.staff_unlock set active_at = active_at - interval '"+by+"' where locked_at is null")
	}
	for id, limit := range map[int64][2]string{helper: {"10 minutes 25 seconds", "10 minutes"}, pharm: {"2 minutes 25 seconds", "2 minutes"}, floats: {"2 minutes 25 seconds", "2 minutes"}} {
		if err := s.unlock(t.Context(), device(t, s, token), id, goodPIN); err != nil {
			t.Fatal(err)
		}
		passed(limit[0])
		at := device(t, s, token)
		if at.Staff != id {
			t.Errorf("SYS-03/S13 %d after %s: %s", id, limit[0], now(t, s, token))
		}
		c, err := s.Caller(t.Context(), at.Actor)
		if err == nil {
			_, err = s.me(t.Context(), c)
		}
		if err != nil {
			t.Fatal(err)
		}
		passed("6 seconds") // the requests above were no sign of anybody
		if is := now(t, s, token); is != "locked" {
			t.Errorf("SYS-03/S13 %d: %s", id, is)
		}
		// Another one, who reports in time.
		if err := s.unlock(t.Context(), device(t, s, token), id, goodPIN); err != nil {
			t.Fatal(err)
		}
		passed(limit[0])
		if err := s.stayActive(t.Context(), device(t, s, token)); err != nil {
			t.Fatal(err)
		}
		passed(limit[0])
		if is := now(t, s, token); is != fmt.Sprint(id) {
			t.Errorf("SYS-03/S13 %d reported: %s", id, is)
		}
		if got := rows(t, owner, "select (locked_at = active_at + interval '"+limit[1]+"' and locked_why = 'idle')::text from org.staff_unlock where locked_at is not null order by id desc limit 1"); got != "true" {
			t.Errorf("SYS-03/S13 %d: when the idle one ended: %s", id, got)
		}
		at = device(t, s, token)
		if err := s.lock(t.Context(), at); err != nil {
			t.Fatal(err)
		}
		if err := s.stayActive(t.Context(), at); err != nil || now(t, s, token) != "locked" {
			t.Errorf("SYS-03/S13 a report opens it again: %v", err)
		}
	}
	// A report that comes too late does not open it either.
	if err := s.unlock(t.Context(), device(t, s, token), helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	at := device(t, s, token)
	passed("11 minutes")
	if err := s.stayActive(t.Context(), at); err != nil || now(t, s, token) != "locked" {
		t.Errorf("SYS-03/S13 a late report: %v, now %s", err, now(t, s, token))
	}
}

func TestLockScreenShowsNames(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	exec(t, owner, "update org.staff_shop set valid_until = org.today() - 1 where shop_id = 1 and staff_id = 4; update org.staff set active = false where id = 6")
	l, err := s.lockScreen(t.Context(), device(t, s, token))
	if got := fmt.Sprintf("%s %s %v", l.shop, l.device, l.people); err != nil || got != "one หน้าร้าน [{1 สมมติ เจ้าของ} {8 สมมติ ผู้จัดการ} {3 สมมติ ผู้ช่วย} {2 สมมติ เภสัช} {5 สมมติ สองสาขา}]" {
		t.Errorf("SYS-03/S10 %s %v", got, err)
	}
}

func TestWrongPIN(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, floats, helper)
	second := signIn(t, s, "", form1(func(f *deviceForm) { f.login = "owner-5"; *f.shop = 2; f.name = ptr("สาขาสอง") }))
	first := device(t, s, token)
	devices := []Session{first, device(t, s, second)}
	try := func(i int, pin string) string {
		t.Helper()
		return said(s.unlock(t.Context(), devices[i%2], floats, pin))
	}
	if got := try(0, goodPIN); got != "<nil>" {
		t.Fatal(got)
	}
	for i, want := range []string{"wrong_pin", "wrong_pin", "wrong_pin", "wrong_pin"} {
		if got := try(i, wrongPIN); got != want {
			t.Errorf("SYS-03/S17 wrong PIN %d: %s", i+1, got)
		}
	}
	if got := try(1, goodPIN); got != "<nil>" { // the count stays
		t.Errorf("SYS-03/S18 a right PIN after 4 wrong ones: %s", got)
	}
	for _, minutes := range []int{5, 10, 20, 40, 60, 60} {
		if got := try(minutes/5, wrongPIN); got != "pin_paused" {
			t.Errorf("SYS-03/S17 the wrong PIN before %d minutes: %s", minutes, got)
		}
		later(t, owner, fmt.Sprintf("%d minutes", minutes-1))
		tries := rows(t, owner, "select count(*)::text from "+pinTries)
		for i := range 4 {
			if got := try(i, goodPIN); got != "pin_paused" {
				t.Errorf("SYS-03/S17 SYS-03/S18 a right PIN in the pause of %d minutes: %s", minutes, got)
			}
		}
		if n := rows(t, owner, "select count(*)::text from "+pinTries); n != tries {
			t.Errorf("SYS-03/S18 the pause counts: %s tries, were %s", n, tries)
		}
		if is := now(t, s, second); is != fmt.Sprint(floats) && minutes == 5 {
			t.Errorf("SYS-03/S18 who is in stays in: %s", is)
		}
		later(t, owner, "61 seconds")
	}
	if got := try(0, goodPIN); got != "<nil>" {
		t.Errorf("SYS-03/S17 the pause is over: %s", got)
	}
	if err := s.unlock(t.Context(), first, helper, wrongPIN); said(err) != "wrong_pin" {
		t.Errorf("SYS-03/S17 somebody else has another count: %v", err)
	}
	later(t, owner, "24 hours")
	for i := range 4 {
		if got := try(i, wrongPIN); got != "wrong_pin" {
			t.Errorf("SYS-03/S17 a day later, wrong PIN %d: %s", i+1, got)
		}
	}

	exec(t, owner, "delete from org.pin_attempt")
	s.inside = make(slots, 10) // two at a time would hide a missing lock now and then
	if all := atOnce(t, 20, func(i int) error { return s.unlock(t.Context(), devices[i%2], floats, wrongPIN) }); times(all, "wrong_pin") != 4 || times(all, "pin_paused") != 16 {
		t.Errorf("SYS-03/S19 %v", all)
	}
	if n := rows(t, owner, "select count(*) || ' ' || count(*) filter (where result = 'wrong') from "+pinTries); n != "5 5" {
		t.Errorf("SYS-03/S19 %s were checked, want 5", n)
	}
}

// The answer about a wrong PIN comes after it is saved, and not at all when it cannot be saved.
func TestWrongPINIsSavedFirst(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper)
	at := device(t, s, token)
	// The commit waits for a lock that this test holds.
	exec(t, owner, `create function public.slow() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(1); return null; end $$;
		create constraint trigger slow after insert on org.pin_attempt deferrable initially deferred for each row execute function public.slow()`)
	var hold pgx.Tx
	if err := dbtest.Within(t, "the lock of this test", func(ctx context.Context) (err error) {
		if hold, err = owner.Begin(ctx); err == nil {
			_, err = hold.Exec(ctx, "select pg_advisory_xact_lock(1)")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	answer := make(chan error, 1)
	go func() { answer <- s.unlock(t.Context(), at, helper, wrongPIN) }()
	free := func() error { return dbtest.Within(t, "giving the lock back", hold.Rollback) }
	defer func() { _ = free() }()
	waits := "select count(*)::text from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())"
	never := time.After(time.Minute)
	for rows(t, owner, waits) != "1" {
		select {
		case <-never:
			t.Fatal("SYS-03/S16 nothing waits for the lock")
		case err := <-answer:
			t.Fatalf("SYS-03/S16 it answers %v and saves nothing", err)
		case <-time.After(20 * time.Millisecond):
		}
	}
	select {
	case err := <-answer:
		t.Errorf("SYS-03/S16 it answers %v before the attempt is saved", err)
	case <-time.After(300 * time.Millisecond):
	}
	_ = free()
	if err := soon.From(t, "the answer after the attempt is saved", answer); said(err) != "wrong_pin" {
		t.Errorf("SYS-03/S16 after it is saved: %v", err)
	}
	if got := rows(t, owner, "select concat_ws(' ', staff_id, at_shop_id, device_id, source, result) from "+pinTries); got != "3 1 1 unlock wrong" {
		t.Errorf("SYS-03/S16 saved %q", got)
	}
	exec(t, owner, "create or replace function public.slow() returns trigger language plpgsql as $$ begin raise exception 'the disk is full'; end $$")
	if err := s.unlock(t.Context(), at, helper, wrongPIN); err == nil || said(err) == "wrong_pin" {
		t.Errorf("SYS-03/S16 it cannot be saved: %v", err)
	}
}

func TestLiftPause(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper, boss)
	at := device(t, s, token)
	wrong := func() string { t.Helper(); return said(s.unlock(t.Context(), at, helper, wrongPIN)) }
	lift := func(login, password string) string {
		t.Helper()
		return said(s.liftPause(t.Context(), at, token, helper, login, password))
	}
	for range 5 {
		wrong()
	}
	// Owner-8 owns another shop, and may manage this one.
	exec(t, owner, `insert into org.account (organization_id, staff_id, login, password_hash) select 1, 8, 'owner-8', password_hash from org.account where staff_id = 1;
		insert into org.staff_shop (shop_id, staff_id, role) values (2, 8, 'owner'); delete from platform.audit_log`)
	for _, one := range [][3]string{{"owner-7", phrase, "forbidden"}, {"owner-8", phrase, "forbidden"}, {"owner-1", goodPIN, "wrong_login"}} {
		if got := lift(one[0], one[1]); got != one[2] {
			t.Errorf("SYS-03/S20 %s: %s, want %s", one[0], got, one[2])
		}
	}
	if got := said(s.unlock(t.Context(), at, helper, goodPIN)); got != "pin_paused" {
		t.Errorf("SYS-03/S20 nobody ended it: %s", got)
	}
	for range 2 { // the second time there is nothing to end, and nothing to write down
		if got := lift("owner-1", phrase); got != "<nil>" {
			t.Errorf("SYS-03/S20 %s", got)
		}
	}
	if got := rows(t, owner, "select concat_ws(' ', staff_id, device_id, action, entity, entity_id) from platform.audit_log"); got != "1 1 pin.pause_lifted org.staff 3" {
		t.Errorf("SYS-03/S20 the trace: %q", got)
	}
	if got := rows(t, owner, "select concat_ws(' ', staff_id, created_by) from org.pin_attempt where result = 'lifted'"); got != "3 1" {
		t.Errorf("SYS-03/S20 kept: %q", got)
	}
	if err := s.unlock(t.Context(), at, helper, goodPIN); err != nil {
		t.Errorf("SYS-03/S20 after it: %v", err)
	}
	if got := wrong(); got != "pin_paused" {
		t.Errorf("SYS-03/S20 one more wrong PIN: %s", got)
	}
	later(t, owner, "9 minutes")
	if got := said(s.unlock(t.Context(), at, helper, goodPIN)); got != "pin_paused" {
		t.Errorf("SYS-03/S20 the next pause is longer: %s", got)
	}
	if got := said(s.liftPause(t.Context(), at, token, other, "owner-1", phrase)); got != "not_found" {
		t.Errorf("SYS-03/S20 somebody of another shop: %s", got)
	}
}

// Floats works in shops 1 and 2. Two owners own both, and each helps from one of them.
func TestLiftsAndCodesOfADay(t *testing.T) {
	s, owner, first := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, floats, helper)
	shop := int64(2)
	second := signIn(t, s, "", deviceForm{login: "owner-5", password: phrase, shop: &shop, name: ptr("สาขาสอง")})
	at := map[string]Session{first: device(t, s, first), second: device(t, s, second)}
	exec(t, owner, "insert into org.staff_shop (shop_id, staff_id, role) values (2, 1, 'owner')")
	by := map[string]string{first: "owner-1", second: "owner-5"}
	wrong := func(token string) string {
		t.Helper()
		return said(s.unlock(t.Context(), at[token], floats, wrongPIN))
	}
	lift := func(token string) error {
		return s.liftPause(t.Context(), at[token], token, floats, by[token], phrase)
	}
	issue := func(token string) (string, error) {
		return s.issueCode(t.Context(), at[token], token, floats, by[token], phrase)
	}
	for range 5 {
		wrong(first)
	}
	if _, err := issue(second); err != nil || wrong(first) != "pin_paused" {
		t.Fatalf("SYS-03/S66 a code ends the first pause: %v", err)
	}
	if err := lift(second); err != nil {
		t.Errorf("SYS-03/S66 the second: %v", err)
	}
	for range 3 {
		if err := lift(first); err != nil {
			t.Errorf("SYS-03/S66 there is no pause: %v", err)
		}
	}
	wrong(second)
	if all := atOnce(t, 4, func(i int) error { return lift([]string{first, second}[i%2]) }); times(all, "<nil>") != 4 || wrong(first) != "pin_paused" {
		t.Errorf("SYS-03/S66 the third, asked for at once: %v", all)
	}
	exec(t, owner, "delete from platform.audit_log")
	all := atOnce(t, 4, func(i int) error { return lift([]string{first, second}[i%2]) })
	if times(all, "lifts_used") != 4 || !strings.Contains(message(all[0]), "ออกรหัสตั้ง PIN") || said(s.unlock(t.Context(), at[first], floats, goodPIN)) != "pin_paused" {
		t.Errorf("SYS-03/S66 one more: %v", all)
	}
	if n := rows(t, owner, "select count(*)::text from platform.audit_log"); n != "0" {
		t.Errorf("SYS-03/S66 %s entries say that it was lifted", n)
	}
	for range 5 {
		_ = s.unlock(t.Context(), at[first], helper, wrongPIN)
	}
	if err := s.liftPause(t.Context(), at[first], first, helper, "owner-1", phrase); err != nil || s.unlock(t.Context(), at[first], helper, goodPIN) != nil {
		t.Errorf("SYS-03/S66 of somebody else: %v", err)
	}

	// Codes go on. One of the five was made above.
	code, err := issue(first)
	if err != nil || said(s.setPINWithCode(t.Context(), at[first], floats, code, nextPIN)) != "<nil>" {
		t.Errorf("SYS-03/S67 a code after three lifts: %v", err)
	}
	later(t, owner, "2 hours")
	codes := make([]string, 6)
	all = atOnce(t, 6, func(i int) (err error) { codes[i], err = issue([]string{first, second}[i%2]); return err })
	if times(all, "<nil>") != 3 || times(all, "codes_used") != 3 {
		t.Errorf("SYS-03/S67 six more at once: %v", all)
	}
	if _, err := issue(first); !strings.Contains(message(err), "อีกราว 22 ชั่วโมง") {
		t.Errorf("SYS-03/S67 when there is one again: %v", err)
	}
	if n := rows(t, owner, "select count(*)::text from org.pin_code"); n != "5" {
		t.Errorf("SYS-03/S67 %s codes were made", n)
	}
	wrong(first)
	if err := lift(first); said(err) != "lifts_used" || !strings.Contains(message(err), "อีกราว 22 ชั่วโมง") {
		t.Errorf("SYS-03/S66 neither a lift nor a code is left: %v, %s", err, message(err))
	}
	exec(t, owner, "update org.pin_attempt set result = 'right' where result = 'wrong'") // no pause while the codes are tried
	last := 0
	for _, code := range codes { // the one that was made last works
		if code != "" && s.setPINWithCode(t.Context(), at[first], floats, code, "604183") == nil {
			last++
		}
	}
	if last != 1 {
		t.Errorf("SYS-03/S67 %d of the codes work", last)
	}
	if _, err := s.issueCode(t.Context(), at[first], first, helper, "owner-1", phrase); err != nil {
		t.Errorf("SYS-03/S67 for somebody else: %v", err)
	}
	later(t, owner, "22 hours 1 minute")
	if _, err := issue(first); err != nil {
		t.Errorf("SYS-03/S67 a day after the first: %v", err)
	}
	for range 5 {
		wrong(first)
	}
	if err := lift(first); err != nil {
		t.Errorf("SYS-03/S66 a day later: %v", err)
	}
	// The clock of the server was a month ahead and is put right.
	for range 2 {
		wrong(first)
		_ = lift(first)
	}
	later(t, owner, "-30 days")
	if _, err := issue(first); err != nil {
		t.Errorf("SYS-03/S67 after the clock went back: %v", err)
	}
	for range 5 {
		wrong(first)
	}
	if err := lift(first); err != nil {
		t.Errorf("SYS-03/S67 a lift after the clock went back: %v", err)
	}
}

func TestBrowserAfterItsSession(t *testing.T) {
	s, owner, old := shopWithAccounts(t)
	exec(t, owner, "delete from org.password_attempt")
	try := func(token, password string) string {
		_, err := s.proveOwner(t.Context(), s.outside, token, "owner-1", password)
		return said(err)
	}
	until := func(token string) {
		t.Helper()
		for range 5 {
			try(token, "ผิด")
		}
		if got := try(token, phrase); got != "password_paused" {
			t.Fatalf("SYS-03/S68 five wrong ones: %s", got)
		}
	}
	replaced := signIn(t, s, "", form1(as(1, true)))
	is := signIn(t, s, "", form1(as(1, true)))
	until(old)
	if got := try(is, phrase); got != "<nil>" {
		t.Errorf("SYS-03/S68 the browser that is the device now: %s", got)
	}
	if err := s.signOut(t.Context(), device(t, s, is), is, "owner-1", phrase); err != nil {
		t.Fatal(err)
	}
	until("")
	if got := try(replaced, phrase); got != "<nil>" {
		t.Errorf("SYS-03/S68 another one that was the device: %s", got)
	}
	is = signIn(t, s, is, form1(as(1, false)))

	// The name of another owner counts with those outside, however often this one signs in.
	exec(t, owner, "delete from org.password_attempt")
	var all []error
	for range 3 {
		ended := is
		is = signIn(t, s, "", form1(as(1, true)))
		for range 4 {
			_, err := s.proveOwner(t.Context(), s.outside, ended, "owner-5", "ผิด")
			all = append(all, err)
		}
	}
	_, err := s.proveOwner(t.Context(), s.outside, "", "owner-5", phrase)
	if times(all, "wrong_login") != 5 || times(all, "password_paused") != 7 || said(err) != "password_paused" {
		t.Errorf("SYS-03/S68 another owner's name: %v, and outside: %v", all, err)
	}
}

// message is what a person reads about a refusal.
func message(err error) string {
	if p, ok := errors.AsType[*problem.Problem](err); ok {
		return p.Message
	}
	return ""
}

// waits is how long a refusal says that somebody has to wait, in whole minutes, or -1 when it is none.
func waits(err error) int {
	if p, ok := errors.AsType[*problem.Problem](err); ok && p.Wait > 0 {
		return int(math.Ceil(p.Wait.Minutes()))
	}
	return -1
}

// The clock of the server is wrong and is put right: everything that is stored moves, and the clock of the test stays.
func TestClockMovesPIN(t *testing.T) {
	for _, by := range []string{"1 day", "30 days"} {
		s, owner, token := shopWithAccounts(t)
		hasPIN(t, owner, goodPIN, helper)
		at := device(t, s, token)
		try := func(pin string) error { t.Helper(); return s.unlock(t.Context(), at, helper, pin) }
		wrong := func(n int, want string) {
			t.Helper()
			for i := range n {
				if got := said(try(wrongPIN)); got != want {
					t.Errorf("SYS-03/S34 %s, wrong PIN %d: %s, want %s", by, i+1, got, want)
				}
			}
		}
		works := func(when string) {
			t.Helper()
			if err := try(goodPIN); err != nil {
				t.Errorf("SYS-03/S34 %s, %s: %v", by, when, err)
			}
		}
		paused := func(when string, minutes int) {
			t.Helper()
			if err := try(goodPIN); said(err) != "pin_paused" || waits(err) != minutes {
				t.Errorf("SYS-03/S34 %s, %s: %v for %d minutes, want %d", by, when, err, waits(err), minutes)
			}
		}

		wrong(4, "wrong_pin")
		later(t, owner, "-"+by)
		works("4 wrong ones that lie ahead")
		wrong(1, "pin_paused") // the fifth
		paused("the fifth wrong one", 5)
		later(t, owner, "-"+by)
		paused("a pause that lies ahead", 5)
		later(t, owner, "3 minutes")
		paused("and the next try does not begin it again", 2)
		if n := rows(t, owner, "select count(*)::text from org.pin_attempt where result = 'clock'"); n != "2" {
			t.Errorf("SYS-03/S34 %s, %s notes about a clock that went back twice", by, n)
		}
		later(t, owner, "2 minutes 1 second")
		works("the pause is over")
		wrong(1, "pin_paused")
		paused("the count is still there", 10)

		later(t, owner, "-"+by)
		if err := s.liftPause(t.Context(), at, token, helper, "owner-1", phrase); err != nil {
			t.Fatal(err)
		}
		works("an owner ended the pause")
		wrong(1, "pin_paused")
		later(t, owner, "-"+by)
		code, err := s.issueCode(t.Context(), at, token, helper, "owner-1", phrase)
		if err == nil {
			err = s.setPINWithCode(t.Context(), at, helper, code, nextPIN)
		}
		if err != nil {
			t.Errorf("SYS-03/S34 %s, a code: %v", by, err)
		}
		exec(t, owner, "delete from org.staff_pin where hint_salt = (select hint_salt from org.staff_pin order by id desc limit 1)")

		wrong(1, "pin_paused")
		later(t, owner, "-"+by)
		paused("a pause that lies ahead again", 40)
		later(t, owner, "23 hours 59 minutes")
		works("the wrong ones will soon be there again, or not for long")
		later(t, owner, "2 minutes")
		works("a day later no pause comes back")
		wrong(4, "wrong_pin")
		wrong(1, "pin_paused")
		later(t, owner, by)
		later(t, owner, "1 minute") // from the first wrong one to the last there are some seconds
		wrong(4, "wrong_pin")       // the other way it is as if that much time had passed
	}
}

func TestClockMovesPassword(t *testing.T) {
	for _, by := range []string{"1 day", "30 days"} {
		s, owner, token := shopWithAccounts(t)
		for who, from := range map[string][2]string{"a known browser": {"owner-1", token}, "another browser": {"owner-1", ""}, "a name that nobody has": {"owner-99", ""}} {
			real := from[0] == "owner-1"
			try := func(password string) error {
				t.Helper()
				_, err := s.proveOwner(t.Context(), s.inside, from[1], from[0], password)
				return err
			}
			wrong := func(n int) {
				t.Helper()
				for i := range n {
					if got := said(try("x")); got != "wrong_login" {
						t.Errorf("SYS-03/S34 %s, %s, wrong password %d: %s", by, who, i+1, got)
					}
				}
			}
			works := func(when string) {
				t.Helper()
				if got := said(try(phrase)); real && got != "<nil>" || !real && got != "wrong_login" {
					t.Errorf("SYS-03/S34 %s, %s, %s: %s", by, who, when, got)
				}
			}
			paused := func(when string, minutes int) {
				t.Helper()
				note := "select count(*)::text from org.password_attempt where was_right is null"
				err, noted := try(phrase), rows(t, owner, note)
				if _ = try(phrase); rows(t, owner, note) != noted {
					t.Errorf("SYS-03/S34 %s, %s, %s: every try writes a note", by, who, when)
				}
				if said(err) != "password_paused" || waits(err) != minutes {
					t.Errorf("SYS-03/S34 %s, %s, %s: %v for %d minutes, want %d", by, who, when, err, waits(err), minutes)
				}
			}
			wrong(3)
			later(t, owner, "-"+by)
			works("3 wrong ones that lie ahead")
			if wrong(1); real { // for a name that nobody has, the try before was a wrong one too
				wrong(1)
			}
			paused("the fifth wrong one", 1)
			later(t, owner, "-"+by)
			paused("a pause that lies ahead", 1)
			later(t, owner, "40 seconds")
			paused("and the next try does not begin it again", 1)
			later(t, owner, "21 seconds")
			wrong(1)
			paused("the count is still there", 2)
			later(t, owner, "-"+by)
			paused("ahead once more", 2)
			later(t, owner, "23 hours 59 minutes")
			if real { // for the other one it would be one more wrong one
				works("the wrong ones will soon be there again, or not for long")
			}
			later(t, owner, "2 minutes")
			works("a day later no pause comes back")
			works("nor after the old notes were removed")
			later(t, owner, by)
			later(t, owner, "1 minute")
			wrong(4)
			works("the other way it is as if that much time had passed")
			later(t, owner, "60 days")
		}
	}
}

func TestClockMovesScreen(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper)
	for _, by := range []string{"-30 days", "-1 day", "-31 seconds", "1 day", "30 days"} {
		if err := s.unlock(t.Context(), device(t, s, token), helper, goodPIN); err != nil {
			t.Fatal(err)
		}
		at := device(t, s, token)
		later(t, owner, by)
		if is := now(t, s, token); is != "locked" {
			t.Errorf("SYS-03/S34 %s, the screen: %s", by, is)
		}
		if err := s.stayActive(t.Context(), at); err != nil || now(t, s, token) != "locked" {
			t.Errorf("SYS-03/S34 %s, a report opens it: %v", by, err)
		}
	}
}

func TestLockedScreenStaysLocked(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper)
	lastDay := func(day string) {
		t.Helper()
		exec(t, owner, "alter table org.staff_shop disable trigger end_unlocks; update org.staff_shop set valid_until = "+day+" where shop_id = 1 and staff_id = 3; alter table org.staff_shop enable trigger end_unlocks")
	}
	for name, change := range map[string][2]func(){
		"a day back":          {func() { later(t, owner, "-1 day") }, func() { later(t, owner, "1 day") }},
		"a minute back":       {func() { later(t, owner, "-1 minute") }, func() { later(t, owner, "1 minute") }},
		"a day ahead":         {func() { later(t, owner, "1 day") }, func() { later(t, owner, "-1 day") }},
		"over their last day": {func() { lastDay("org.today() - 1") }, func() { lastDay("null") }}, // no row changes at midnight, so no trigger runs
	} {
		if err := s.unlock(t.Context(), device(t, s, token), helper, goodPIN); err != nil {
			t.Fatal(err)
		}
		change[0]()
		if is := now(t, s, token); is != "locked" {
			t.Errorf("SYS-03/S39 the clock goes %s: %s", name, is)
		}
		change[1]()
		if is := now(t, s, token); is != "locked" {
			t.Errorf("SYS-03/S39 the clock goes %s, and is right again: %s", name, is)
		}
		if live := rows(t, owner, "select count(*)::text from org.staff_unlock where locked_at is null or locked_at > now()"); live != "0" {
			t.Errorf("SYS-03/S39 the clock goes %s: %s unlocks have not ended", name, live)
		}
	}
}

// What somebody outside hears, for as long as a wrong password can count.
func TestSameAnswersForEveryName(t *testing.T) {
	s, owner, _ := shopWithAccounts(t)
	answers := func(login, password string, waits ...string) (all []string) {
		exec(t, owner, "delete from org.password_attempt")
		for i, wait := range waits {
			later(t, owner, wait)
			_, _, _ = s.signIn(t.Context(), "", form1(func(f *deviceForm) { f.login = fmt.Sprint("somebody-", i) })) // it removes what is old
			_, _, err := s.signIn(t.Context(), "", form1(func(f *deviceForm) { f.login, f.password = login, password }))
			all = append(all, said(err))
		}
		return all
	}
	waits := []string{"0", "0", "0", "0", "23 hours 59 minutes 30 seconds", "40 seconds", "30 seconds"}
	real, none := answers("owner-1", "ผิด", waits...), answers("nobody", "ผิด", waits...)
	if !slices.Equal(real, none) || real[5] != "password_paused" {
		t.Errorf("SYS-03/S40 a name that exists: %v, one that does not: %v", real, none)
	}
	exec(t, owner, `insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของสาม'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 9, 'owner');
		insert into org.account (organization_id, staff_id, login, password_hash) select 1, 9, 'owner-9', password_hash from org.account where staff_id = 1`)
	for name, sql := range map[string][2]string{
		"closed":      {"update org.staff set active = false where id = 9", "update org.staff set active = true where id = 9"},
		"no owner":    {"update org.staff_shop set role = 'assistant' where staff_id = 9", "update org.staff_shop set role = 'owner' where staff_id = 9"},
		"not to rule": {"insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 9, 'manage-shop', false)", "delete from org.staff_permission"},
	} {
		exec(t, owner, sql[0])
		waits := make([]string, 7)
		for i := range waits {
			waits[i] = "0"
		}
		if right, wrong := answers("owner-9", phrase, waits...), answers("owner-9", "ผิด", waits...); !slices.Equal(right, wrong) || wrong[6] != "password_paused" {
			t.Errorf("SYS-03/S40 an owner who is %s, right: %v, wrong: %v", name, right, wrong)
		}
		exec(t, owner, "delete from org.password_attempt")
		at := Session{Actor: db.Actor{Shop: 1, Device: 1}, id: 1}
		if _, err := s.issueCode(t.Context(), at, "", helper, "owner-9", phrase); said(err) != "wrong_login" {
			t.Errorf("SYS-03/S47 a code from an owner who is %s: %v", name, err)
		}
		if err := s.liftPause(t.Context(), at, "", helper, "owner-9", phrase); said(err) != "wrong_login" {
			t.Errorf("SYS-03/S47 the pause, by an owner who is %s: %v", name, err)
		}
		if err := s.signOut(t.Context(), at, "", "owner-9", phrase); said(err) != "wrong_login" {
			t.Errorf("SYS-03/S47 signing out, by an owner who is %s: %v", name, err)
		}
		exec(t, owner, sql[1])
	}
}

func TestSignOut(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper)
	if err := s.unlock(t.Context(), device(t, s, token), helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	at := device(t, s, token)
	exec(t, owner, `insert into org.account (organization_id, staff_id, login, password_hash) select 1, 8, 'owner-8', password_hash from org.account where staff_id = 1; insert into org.staff_shop (shop_id, staff_id, role) values (2, 8, 'owner')`)
	for name, one := range map[string][3]string{"a wrong password": {"owner-1", "ผิด", "wrong_login"}, "the owner of another shop": {"owner-7", phrase, "forbidden"}, "one who also manages this one": {"owner-8", phrase, "forbidden"}, "a PIN": {"owner-1", goodPIN, "wrong_login"}} {
		if err := s.signOut(t.Context(), at, token, one[0], one[1]); said(err) != one[2] || now(t, s, token) != "3" {
			t.Errorf("SYS-03/S41 %s: %v, now %s", name, err, now(t, s, token))
		}
	}
	second := signIn(t, s, "", form1(func(f *deviceForm) { f.name = ptr("หลังร้าน") }))
	if err := s.signOut(t.Context(), at, token, "owner-5", phrase); err != nil || now(t, s, token) != "out" {
		t.Fatalf("SYS-03/S41 %v, now %s", err, now(t, s, token))
	}
	if now(t, s, second) != "locked" {
		t.Error("SYS-03/S41 another device is signed out too")
	}
	if left := rows(t, owner, "select coalesce(locked_why, 'open') from org.staff_unlock"); left != "signed_out" {
		t.Errorf("SYS-03/S41 who worked there: %q", left)
	}
	if by := rows(t, owner, "select string_agg(staff_id || ' ' || entity || ' ' || entity_id, ',') from platform.audit_log where action = 'device.signed_out'"); by != "5 org.device_session 1" {
		t.Errorf("SYS-03/S41 the trace: %q", by)
	}
	if err := s.unlock(t.Context(), at, helper, goodPIN); said(err) != "signed_out" {
		t.Errorf("SYS-03/S41 a PIN that was on its way: %v", err)
	}
}

func TestDeviceInUse(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	inUse := func(old string) string {
		t.Helper()
		_, shops, err := s.signIn(t.Context(), old, form1(nil))
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprint(shops[0].devices[0].InUse)
	}
	if other, own := inUse(""), inUse(token); other != "true" || own != "false" {
		t.Errorf("SYS-03/S42 in use for another browser: %s, for its own: %s", other, own)
	}
	is := signIn(t, s, token, form1(as(1, false)))
	if now(t, s, token) != "out" || now(t, s, is) != "locked" {
		t.Errorf("SYS-03/S42 the same browser again: it was %s and is %s", now(t, s, token), now(t, s, is))
	}
	exec(t, owner, "update org.device_session set created_at = now() - interval '31 days'")
	if got := inUse(""); got != "false" {
		t.Errorf("SYS-03/S42 a session that has run out: %s", got)
	}
	signIn(t, s, "", form1(as(1, false)))
	exec(t, owner, "update org.staff set active = false where id = 1")
	if _, shops, err := s.signIn(t.Context(), "", form1(func(f *deviceForm) { f.login = "owner-5" })); err != nil || shops[0].devices[0].InUse {
		t.Errorf("SYS-03/S42 the owner who signed it in is closed: %+v %v", shops, err)
	}
}

func TestMoveToAnotherShop(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper)
	if err := s.unlock(t.Context(), device(t, s, token), helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	// Owner 7 has no part in the shop that the browser leaves.
	move := func(name string) (string, error) {
		shop := int64(3)
		moved, _, err := s.signIn(t.Context(), token, deviceForm{login: "owner-7", password: phrase, shop: &shop, name: &name})
		return moved, err
	}
	if _, err := move(""); said(err) != "invalid newDevice" || now(t, s, token) != "3" {
		t.Errorf("SYS-03/S43 it did not move: %v, now %s", err, now(t, s, token))
	}
	is, err := move("เครื่องใหม่")
	if err != nil || now(t, s, is) != "locked" || now(t, s, token) != "out" {
		t.Fatalf("SYS-03/S43 %v, it was %s", err, now(t, s, token))
	}
	if left := rows(t, owner, "select u.locked_why || ' ' || s.ended_by from org.staff_unlock u join org.device_session s on s.id = u.session_id"); left != "signed_out 7" {
		t.Errorf("SYS-03/S43 who worked there: %q", left)
	}
	signIn(t, s, "", form1(as(1, false)))
}

func TestChangePINTwice(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, "604183", helper)
	hasPIN(t, owner, goodPIN, helper)
	if err := s.unlock(t.Context(), device(t, s, token), helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	who := device(t, s, token)
	for range 7 { // more often than anybody may be wrong
		if err := s.changePIN(t.Context(), who, goodPIN, nextPIN); err != nil {
			t.Fatalf("SYS-03/S45 the same change again: %v", err)
		}
	}
	if n := rows(t, owner, "select count(*) || ' ' || (select count(*) from org.pin_attempt where result = 'wrong') from org.staff_pin where staff_id = 3"); n != "3 0" {
		t.Errorf("SYS-03/S45 PINs and wrong tries: %s", n)
	}
	for name, pins := range map[string][2]string{"another PIN from before": {wrongPIN, nextPIN}, "an older one": {"604183", nextPIN}, "another new PIN": {goodPIN, "938275"}} {
		if err := s.changePIN(t.Context(), who, pins[0], pins[1]); said(err) != "wrong_pin" {
			t.Errorf("SYS-03/S45 %s: %v", name, err)
		}
	}
	if n := rows(t, owner, "select count(*)::text from org.pin_attempt where result = 'wrong'"); n != "3" {
		t.Errorf("SYS-03/S45 %s of 3 wrong tries count", n)
	}
}

func TestNoSuchNumber(t *testing.T) {
	s, _, token := shopWithAccounts(t)
	at := device(t, s, token)
	for _, id := range []int64{0, -1, math.MinInt64} {
		_, code := s.issueCode(t.Context(), at, token, id, "owner-1", phrase)
		for name, err := range map[string]error{"unlock": s.unlock(t.Context(), at, id, goodPIN), "set a PIN": s.setPINWithCode(t.Context(), at, id, "12345678", goodPIN),
			"a code": code, "the pause": s.liftPause(t.Context(), at, token, id, "owner-1", phrase)} {
			if said(err) != "not_found" {
				t.Errorf("SYS-03/S46 %s for number %d: %v", name, id, err)
			}
		}
	}
}

func TestChangedPersonUnlocksAgain(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, both, helper)
	exec(t, owner, "insert into org.staff_shop (shop_id, staff_id, role) values (2, 3, 'assistant')")
	name := func(shop int64, name string) string {
		return signIn(t, s, "", form1(func(f *deviceForm) { f.login = "owner-5"; *f.shop = shop; f.name = ptr(name) }))
	}
	// Helper is on three devices in two shops, and somebody else on a fourth.
	here, there, far, others := token, name(1, "สอง"), name(2, "สาขาสอง"), name(1, "สาม")
	unlock := func(pin string) {
		t.Helper()
		for _, token := range []string{here, there, far} {
			if err := s.unlock(t.Context(), device(t, s, token), helper, pin); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := s.unlock(t.Context(), device(t, s, others), both, goodPIN); err != nil {
		t.Fatal(err)
	}
	is := func(what, want string) {
		t.Helper()
		if got := strings.Join([]string{now(t, s, here), now(t, s, there), now(t, s, far), now(t, s, others)}, " "); got != want+" 5" {
			t.Errorf("SYS-03/S35 %s: %s, want %s 5", what, got, want)
		}
	}
	unlock(goodPIN)
	who := device(t, s, here)
	if got := said(s.changePIN(t.Context(), who, wrongPIN, nextPIN)); got != "wrong_pin" {
		t.Fatal(got)
	}
	is("nothing changed", "3 3 3")
	if err := s.changePIN(t.Context(), who, goodPIN, nextPIN); err != nil {
		t.Fatal(err)
	}
	is("a new PIN", "3 locked locked")
	if got := rows(t, owner, "select string_agg(distinct locked_why, ' ') || ' ' || count(*) from org.staff_unlock where locked_at is not null"); got != "changed 2" {
		t.Errorf("SYS-03/S35 written down: %s", got)
	}
	unlock(nextPIN)
	code, err := s.issueCode(t.Context(), device(t, s, others), others, helper, "owner-5", phrase)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.setPINWithCode(t.Context(), device(t, s, others), helper, code, "604183"); err != nil {
		t.Fatal(err)
	}
	is("a new PIN with a code, on the device of somebody else", "locked locked locked")

	unlock("604183")
	if err := change(t, s, at(1, both), helper, roles(Accountant)); err != nil {
		t.Fatal(err)
	}
	is("another role", "locked locked locked")
	unlock("604183")
	for _, active := range []bool{false, true} {
		version := rows(t, owner, "select version::text from org.staff where id = 3")
		var n int32
		_, _ = fmt.Sscan(version, &n)
		if err := s.closeStaff(t.Context(), at(1, both), helper, n, active); err != nil {
			t.Fatal(err)
		}
	}
	is("closed, and open again", "locked locked locked")
	unlock("604183")
	exec(t, owner, "update org.staff_unlock set active_at = active_at - interval '20 minutes' where staff_id = 3 and locked_at is null; delete from org.staff_shop where shop_id = 1 and staff_id = 3")
	if got := rows(t, owner, "select count(*)::text from org.staff_unlock where locked_why = 'idle' and locked_at = active_at + interval '10 minutes'"); got != "3" {
		t.Errorf("SYS-03/S35 %s of 3 ended when they were idle", got)
	}
}

func TestSetPIN(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	at := device(t, s, token)
	issue := func(staff int64) string {
		t.Helper()
		code, err := s.issueCode(t.Context(), at, token, staff, "owner-1", phrase)
		if err != nil {
			t.Fatal(err)
		}
		return code
	}
	set := func(staff int64, code, pin string) string {
		t.Helper()
		return said(s.setPINWithCode(t.Context(), at, staff, code, pin))
	}
	of := issue(pharm)
	old := issue(helper)
	code := issue(helper)
	for old == code { // once in a hundred million
		code = issue(helper)
	}
	if got := set(helper, old, goodPIN); got != "wrong_code" {
		t.Errorf("SYS-03/S21 a newer one was made: %s", got)
	}
	if got := set(helper, of, goodPIN); got != "wrong_code" {
		t.Errorf("SYS-03/S21 of somebody else: %s", got)
	}
	for _, code := range []string{"", "1234567", code + "1", "abcdefgh"} {
		if got := set(helper, code, goodPIN); got != "invalid code" {
			t.Errorf("SYS-03/S21 not a code: %s", got)
		}
	}
	all := atOnce(t, 2, func(i int) error {
		return s.setPINWithCode(t.Context(), at, helper, code, []string{goodPIN, nextPIN}[i])
	})
	if times(all, "<nil>") != 1 || times(all, "wrong_code") != 1 {
		t.Errorf("SYS-03/S21 the same code at once: %v", all)
	}
	if got := rows(t, owner, "select string_agg(source || ' ' || result, ', ' order by id) from "+pinTries); got != "code wrong, code wrong, code right, code wrong" {
		t.Errorf("SYS-03/S21 counted: %s", got)
	}
	exec(t, owner, "delete from org.pin_attempt; delete from org.staff_pin where staff_id = 3")
	hasPIN(t, owner, goodPIN, helper)

	code = issue(helper)
	if got := set(helper, code, goodPIN); got != "invalid newPin" {
		t.Errorf("SYS-03/S25 the PIN of today: %s", got)
	}
	later(t, owner, "14 minutes")
	if got := set(helper, code, nextPIN); got != "<nil>" {
		t.Errorf("SYS-03/S25 the code still works: %s", got)
	}
	code = issue(helper)
	later(t, owner, "15 minutes 1 second")
	if got := set(helper, code, "604183"); got != "wrong_code" {
		t.Errorf("SYS-03/S21 after 15 minutes: %s", got)
	}

	// Changing it, with the one from before.
	who := Session{db.Actor{Shop: 1, Staff: helper, Device: 1}, at.id, 0}
	changePIN := func(old, pin string) string { t.Helper(); return said(s.changePIN(t.Context(), who, old, pin)) }
	for want, one := range map[string][2]string{"wrong_pin": {goodPIN, "604183"}, "invalid pin": {"", "604183"}, "invalid newPin": {nextPIN, goodPIN}} {
		if got := changePIN(one[0], one[1]); got != want {
			t.Errorf("SYS-03/S23 %s to %s: %s, want %s", one[0], one[1], got, want)
		}
	}
	if got := changePIN(nextPIN, "604183"); got != "<nil>" {
		t.Errorf("SYS-03/S23 %s", got)
	}
	if got := rows(t, owner, "select string_agg(source || ' ' || result, ', ' order by id) from org.pin_attempt where source = 'change'"); got != "change wrong, change right" {
		t.Errorf("SYS-03/S23 counted: %s", got)
	}
	if got := said(s.unlock(t.Context(), at, helper, nextPIN)); got != "wrong_pin" {
		t.Errorf("SYS-03/S23 the old one still opens: %s", got)
	}
	if err := s.unlock(t.Context(), at, helper, "604183"); err != nil {
		t.Errorf("SYS-03/S23 the new one: %v", err)
	}
	if got := rows(t, owner, "select count(*) || ' ' || count(distinct hash) || ' ' || count(pin_code_id) from org.staff_pin where staff_id = 3"); got != "3 3 1" {
		t.Errorf("SYS-03/S25 the history: %s", got)
	}
	if got := rows(t, owner, "select distinct concat_ws(' ', staff_id, device_id, action, change, after ->> 'staff_id') from platform.audit_log where entity = 'org.staff_pin'"); got != "3 1 pin.set insert 3" {
		t.Errorf("SYS-03/S25 the trace: %s", got)
	}
}

func TestWhoGetsACode(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	at := device(t, s, token)
	issue := func(login string, staff int64) string {
		t.Helper()
		_, err := s.issueCode(t.Context(), at, token, staff, login, phrase)
		return said(err)
	}
	if got := issue("owner-1", floats); got != "works_elsewhere" {
		t.Errorf("SYS-03/S22 somebody who also works elsewhere: %s", got)
	}
	if got := issue("owner-5", floats); got != "<nil>" {
		t.Errorf("SYS-03/S22 by the owner of both shops: %s", got)
	}
	if got := issue("owner-7", helper); got != "forbidden" {
		t.Errorf("SYS-03/S22 by the owner of another shop: %s", got)
	}
	for id, name := range map[int64]string{other: "another shop", 99: "nobody"} {
		if got := issue("owner-1", id); got != "not_found" {
			t.Errorf("SYS-03/S22 for %s: %s", name, got)
		}
	}
	// An owner with a last day gives no code to one who stays longer.
	exec(t, owner, "update org.staff_shop set valid_until = org.today() + 30 where shop_id = 1 and staff_id = 1; delete from org.pin_code")
	exec(t, owner, "insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของสาม'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 9, 'owner')")
	if got := issue("owner-1", 9); got == "<nil>" || got == "not_found" {
		t.Errorf("SYS-03/S22 for an owner who stays longer: %s", got)
	}
	if n := rows(t, owner, "select count(*)::text from org.pin_code"); n != "0" {
		t.Errorf("SYS-03/S22 %s codes were made", n)
	}
	// A code ends the pause of the one who forgot the PIN.
	hasPIN(t, owner, goodPIN, helper)
	for range 5 {
		_ = s.unlock(t.Context(), at, helper, wrongPIN)
	}
	if got := issue("owner-1", helper); got != "<nil>" {
		t.Fatal(got)
	}
	if err := s.unlock(t.Context(), at, helper, goodPIN); err != nil {
		t.Errorf("SYS-03/S21 a code ends the pause: %v", err)
	}
}

func TestEasyPINs(t *testing.T) {
	for _, pin := range []string{
		"", "12345", "1234567", "12345a", "๑๒๓๔๕๖", "12 456",
		"111111", "123456", "654321", "890123", "135791", "111222", "123321", "123123", "121212", "112233", "998877", "100001",
		"251289", "891225", "010170", "290267", "290204", "311299", "991231", "151990", "199015", "512533", "253351",
	} {
		if easyPIN(pin) == "" {
			t.Errorf("SYS-03/S24 %q is fine", pin)
		}
	}
	fine := 0
	for i := range 1_000_000 {
		if easyPIN(fmt.Sprintf("%06d", i)) == "" {
			fine++
		}
	}
	for _, pin := range []string{goodPIN, nextPIN, wrongPIN, "604183", "300275"} {
		if why := easyPIN(pin); why != "" {
			t.Errorf("SYS-03/S24 %s: %s", pin, why)
		}
	}
	if fine < 850_000 {
		t.Errorf("SYS-03/S24 %d PINs are left", fine)
	}
}

func TestServerReadsNoSecret(t *testing.T) {
	s, owner, token := shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, helper, other)
	run := func(sql string) error {
		return dbtest.Write(t, s.db, at(1, boss), func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "staff.tried", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
	}
	for _, sql := range []string{
		"select hash from org.staff_pin", "select count(*) from org.staff_pin", "select hash from org.pin_code", "select password_hash from org.account", "select login from org.account",
		"select token_hash from org.device_session", "select login_hash from org.password_attempt",
		"update org.staff_pin set hash = 'x'", "delete from org.staff_pin", "delete from org.pin_attempt", "update org.pin_attempt set result = 'right'",
		"update org.device_session set staff_id = 5", "delete from org.device_session", "update org.staff_unlock set staff_id = 1", "delete from org.staff_unlock",
		"update org.account set password_hash = 'x'", "insert into org.account (organization_id, staff_id, login, password_hash) values (1, 3, 'x-x', '$argon2id$x')", "update org.device set code = 'Z'",
	} {
		if err := run(sql); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("SYS-03/S26 %s: %v", sql, err)
		}
	}
	for name, one := range map[string]struct {
		who   db.Actor
		staff int64
		want  int
	}{"somebody of the shop": {at(1, boss), helper, 1}, "somebody of another shop": {at(1, boss), other, 0}, "from their shop": {at(3, other), other, 1}} {
		n := 0
		if err := dbtest.Write(t, s.db, one.who, func(ctx context.Context, tx *db.Tx) error {
			return tx.QueryRow(ctx, "select count(*) from org.pins_of($1)", one.staff).Scan(&n)
		}); err != nil || n != one.want {
			t.Errorf("SYS-03/S26 %s: %d PINs, %v", name, n, err)
		}
	}
	// Outside a shop, nothing but what a function gives for one name or one token.
	if err := dbtest.Unscoped(t, s.db, func(ctx context.Context, tx *db.Tx) error {
		for _, sql := range []string{"select from org.staff", "select from org.shop", "select from org.device", "select from org.pin_attempt", "select from org.pins_of(3)", "select from org.pin_code_of(3)",
			"select from org.session_of(sha256('x'))"} {
			if tag, err := tx.Exec(ctx, sql); err != nil || tag.RowsAffected() != 0 {
				t.Errorf("SYS-03/S26 without a shop, %s: %s %v", sql, tag, err)
			}
		}
		return nil
	}); err != nil {
		t.Error(err)
	}
	if token == "" {
		t.Error("no token")
	}
}

func TestSlots(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := New(nil)
		var held []func()
		for range cap(s.outside) {
			free, err := s.outside.take(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			held = append(held, free)
		}
		began := time.Now()
		if _, err := s.outside.take(t.Context()); said(err) != "busy" || time.Since(began) != patience {
			t.Errorf("SYS-03/S28 one more: %v after %v", err, time.Since(began))
		}
		if free, err := s.inside.take(t.Context()); err != nil || time.Since(began) != patience {
			t.Errorf("SYS-03/S28 a PIN waits for outsiders: %v", err)
		} else {
			free()
		}
		go func() { time.Sleep(time.Second); held[0]() }()
		if free, err := s.outside.take(t.Context()); err != nil {
			t.Errorf("SYS-03/S28 one that waited: %v", err)
		} else {
			free()
		}
		gone, cancel := context.WithCancel(t.Context())
		cancel()
		for range cap(s.outside) {
			if _, err := s.outside.take(t.Context()); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.outside.take(gone); !errors.Is(err, context.Canceled) {
			t.Errorf("SYS-03/S28 whoever asked is gone: %v", err)
		}
		// Which requests wait for which. There is no database here, so one that got a slot panics.
		busy := func(what string, do func() error) {
			defer func() {
				if recover() != nil {
					t.Errorf("SYS-03/S28 %s got a slot", what)
				}
			}()
			if err := do(); said(err) != "busy" {
				t.Errorf("SYS-03/S28 %s: %v", what, err)
			}
		}
		busy("an outsider while their slot is taken", func() error { _, _, err := s.signIn(t.Context(), "", form1(nil)); return err })
		for range cap(s.inside) {
			if _, err := s.inside.take(t.Context()); err != nil {
				t.Fatal(err)
			}
		}
		busy("a PIN while all slots are taken", func() error { return s.unlock(t.Context(), Session{}, helper, goodPIN) })
		busy("a password on a device that is signed in", func() error {
			_, err := s.issueCode(t.Context(), Session{}, "", helper, "owner-1", phrase)
			return err
		})
		if n := cap(s.inside) + cap(s.outside); n*hashMemory > 60*1024 {
			t.Errorf("SYS-03/S28 %d hashes at once take %d MiB", n, n*hashMemory/1024)
		}
	})
}

func TestFirstShop(t *testing.T) {
	d := dbtest.New(t)
	s := New(db.New(d.App))
	first := FirstShop{"กลุ่มสมมติ", "บริษัทสมมติ", "ร้านสมมติ", "สมมติ เจ้าของ", "Made-Up", phrase}
	for want, how := range map[string]func(*FirstShop){
		"invalid organization": func(f *FirstShop) { f.Organization = " " }, "invalid legalEntity": func(f *FirstShop) { f.LegalEntity = "" }, "invalid shop": func(f *FirstShop) { f.Shop = strings.Repeat("ก", 101) },
		"invalid owner": func(f *FirstShop) { f.Owner = "\u200b" }, "invalid login": func(f *FirstShop) { f.Login = "ก" },
	} {
		wrong := first
		how(&wrong)
		if _, err := s.CreateFirstShop(t.Context(), wrong); said(err) != want {
			t.Errorf("SYS-03/S33 want %s: %v", want, err)
		}
	}
	for _, password := range []string{"", "สั้นไป", "14 letters is.", strings.Repeat("x", 30), strings.Repeat("ab12c", 5), "my MADE-UP password", strings.Repeat("ประโยค", 40)} {
		wrong := first
		wrong.Password = password
		if _, err := s.CreateFirstShop(t.Context(), wrong); said(err) != "invalid password" || password != "" && strings.Contains(fmt.Sprintf("%+v", err), password) {
			t.Errorf("SYS-03/S33 %q: %v", password, err)
		}
	}
	if n := rows(t, d.Owner, "select count(*)::text from org.organization"); n != "0" {
		t.Fatalf("SYS-03/S33 %s groups were made", n)
	}
	if all := atOnce(t, 4, func(int) error { _, err := s.CreateFirstShop(t.Context(), first); return err }); times(all, "<nil>") != 1 || times(all, "has_shop") != 3 {
		t.Errorf("SYS-03/S32 at once: %v", all)
	}
	if _, err := s.CreateFirstShop(t.Context(), first); said(err) != "has_shop" {
		t.Errorf("SYS-03/S32 again: %v", err)
	}
	if got := rows(t, d.Owner, `select concat_ws(' ', (select count(*) from org.organization), (select count(*) from org.legal_entity), (select count(*) from org.shop),
		s.name, s.created_by, p.role, p.valid_until, p.created_by, a.login, a.created_by) from org.staff s join org.staff_shop p on p.staff_id = s.id join org.account a on a.staff_id = s.id`); got != "1 1 1 สมมติ เจ้าของ owner made-up" {
		t.Errorf("SYS-03/S31 %q", got)
	}
	if got := rows(t, d.Owner, "select distinct concat_ws(' ', staff_id, job, action) from platform.audit_log"); got != "first-shop shop.created" {
		t.Errorf("SYS-03/S31 the trace: %s", got)
	}

	// The rest of the way leaves a trace too, and each kind has a sentence for the page.
	token := signIn(t, s, "", deviceForm{login: "made-up", password: phrase, name: ptr("หน้าร้าน")})
	at := device(t, s, token)
	code, err := s.issueCode(t.Context(), at, token, 1, "made-up", phrase)
	if err == nil {
		err = s.setPINWithCode(t.Context(), at, 1, code, goodPIN)
	}
	if err != nil {
		t.Fatal(err)
	}
	for range 5 {
		_ = s.unlock(t.Context(), at, 1, wrongPIN)
	}
	if err := s.liftPause(t.Context(), at, token, 1, "made-up", phrase); err != nil {
		t.Fatal(err)
	}
	at.Staff = 1
	signIn(t, s, "", deviceForm{login: "made-up", password: phrase, name: ptr("หลังร้าน")})
	if err := s.renameDevice(t.Context(), at.Actor, 2, 1, "ชื่อใหม่"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.revokeDevice(t.Context(), at, token, 2, why, "made-up", phrase); err != nil {
		t.Fatal(err)
	}
	if err := s.changePassword(t.Context(), at, token, "made-up", phrase, nextPhrase); err != nil {
		t.Fatal(err)
	}
	if err := s.signOut(t.Context(), at, token, "made-up", nextPhrase); err != nil {
		t.Fatal(err)
	}
	done := strings.Split(rows(t, d.Owner, "select distinct action from platform.audit_log order by 1"), "\n")
	known := slices.DeleteFunc(slices.Sorted(maps.Keys(Sentences)), func(action string) bool {
		return action == labelSeen || strings.HasPrefix(action, "staff.") || strings.HasPrefix(action, "details.") || strings.HasPrefix(action, "settings.") || strings.HasPrefix(action, "logo.") || strings.HasPrefix(action, "unconfirmed.") || strings.HasPrefix(action, "pay_channel.") || strings.HasPrefix(action, "cutoff_plan.") || strings.HasPrefix(action, "pharmacist_post.") || strings.HasPrefix(action, "bill.")
	}) // TestTraceOfWhoSawALabel, TestTraceOfShopDetails, TestSettings, TestShopLogo, TestTraceOfTopics, TestPayChannels, TestPharmacistPosts, and TestReturnsThroughHTTP and TestCutoffPlanThroughHTTP of internal/server
	if !slices.Equal(done, known) {
		t.Errorf("SYS-03/S31 actions %v, sentences for %v", done, known)
	}
}
