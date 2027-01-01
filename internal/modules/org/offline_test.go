package org

import (
	"context"
	"crypto/hpke"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// tills has a device in each shop, all signed in: 1 and 2 of one legal entity, 3 of another. Everybody but books has a PIN.
func tills(t *testing.T) (s *Service, owner *pgxpool.Pool, at [4]db.Actor, first string) {
	t.Helper()
	s, owner, first = shopWithAccounts(t)
	hasPIN(t, owner, goodPIN, boss, pharm, helper, both, floats, other, manager)
	for shop, who := range map[int64]struct {
		staff int64
		login string
	}{1: {boss, ""}, 2: {both, "owner-5"}, 3: {other, "owner-7"}} {
		token := first
		if who.login != "" {
			token = signIn(t, s, "", form1(func(f *deviceForm) {
				f.login, f.shop, f.name = who.login, &shop, ptr("เครื่องสมมติ")
			}))
		}
		at[shop] = db.Actor{Shop: shop, Staff: who.staff, Device: device(t, s, token).Device}
	}
	return s, owner, at, first
}

func offline(t *testing.T, s *Service, who db.Actor) orgapi.OfflineUnlock {
	t.Helper()
	o, err := s.offline(t.Context(), who)
	if err != nil {
		t.Fatal(err)
	}
	return o.answer(who.Device)
}

// text is one person of an answer as a till gets it, "" for somebody who is not there.
func text(t *testing.T, o orgapi.OfflineUnlock, staff int64) string {
	t.Helper()
	i := slices.IndexFunc(o.People, func(p orgapi.OfflinePerson) bool { return p.Id == staff })
	if i < 0 {
		return ""
	}
	one, err := json.Marshal(o.People[i])
	if err != nil {
		t.Fatal(err)
	}
	return string(one)
}

func TestWhatUnlocksWithoutAServer(t *testing.T) {
	s, owner, at, _ := tills(t)
	exec(t, owner, "update org.staff_shop set valid_until = org.today() + 7 where staff_id = 3; update org.staff_shop set valid_until = org.today() + 8 where staff_id = 2; update org.staff_shop set valid_until = org.today() - 1 where staff_id = 6 and shop_id = 1; update org.staff set active = false where id = 8")
	lastDay := rows(t, owner, "select (org.today() + 7)::text")
	o := offline(t, s, db.Actor{Shop: 1, Staff: helper, Device: at[1].Device}) // who may not read the list of staff
	if o.DeviceId != at[1].Device || time.Since(o.IssuedAt).Abs() > time.Minute || o.ExpiresAt.Sub(o.IssuedAt) != 7*24*time.Hour || len(o.Key.PublicKey) != 65 || len(o.People) != 5 {
		t.Errorf("OFF-01/S168 %+v", o)
	}
	for _, id := range []int64{floats, other, manager} { // over the last day, of another shop, closed
		if got := text(t, o, id); got != "" {
			t.Errorf("OFF-01/S168 %d cannot unlock here: %s", id, got)
		}
	}
	for id, want := range map[int64][]string{
		helper: {`"name":"สมมติ ผู้ช่วย"`, `"roles":[{"role":"assistant","validUntil":"` + lastDay + `"}]`, `{"right":"sell","validUntil":"` + lastDay + `"}`, `"idleSeconds":600`, `"salt":"`},
		// The day after is not said: the till has nothing to do with it.
		pharm: {`"roles":[{"role":"pharmacist","validUntil":null}]`, `{"right":"dispense-controlled","validUntil":null}`, `"idleSeconds":120`},
		books: {`"role":"accountant"`, `"pinCheck":null`},
	} {
		for _, part := range want {
			if got := text(t, o, id); !strings.Contains(got, part) {
				t.Errorf("OFF-01/S168 OFF-01/S169 %s is not in %s", part, got)
			}
		}
	}
	all, err := json.Marshal(o)
	if err != nil || strings.Contains(string(all), "argon2") || strings.Contains(string(all), "MADE-UP") || strings.Contains(text(t, o, helper), "dispense-controlled") {
		t.Errorf("OFF-01/S169 more than unlocking needs: %s %v", all, err)
	}
}

func TestOneCheckForAPIN(t *testing.T) {
	s, owner, at, _ := tills(t)
	before := offline(t, s, at[1])
	one := text(t, before, both)
	if one == "" || text(t, offline(t, s, at[1]), both) != one {
		t.Errorf("OFF-01/S169 another check for the same PIN: %s", one)
	}
	check := func(o orgapi.OfflineUnlock) string {
		_, after, _ := strings.Cut(text(t, o, both), `"pinCheck":`)
		after, _, _ = strings.Cut(after, "}")
		return after
	}
	if was := check(before); check(offline(t, s, at[2])) != was {
		t.Errorf("OFF-01/S169 another check in another shop, not %s", was)
	}
	hasPIN(t, owner, nextPIN, both)
	want := rows(t, owner, `select format('{"salt":"%s","value":%s', encode(hint_salt, 'base64'), hint) from org.staff_pin where staff_id = 5 order by id desc limit 1`)
	if got := check(offline(t, s, at[1])); got == check(before) || got != want {
		t.Errorf("OFF-01/S169 OFF-01/S171 after a new PIN: %s, want %s", got, want)
	}
}

func TestWhoGetsWhatUnlocks(t *testing.T) {
	s, owner, at, token := tills(t)
	// The guard let these in a moment ago: S170 in internal/server has the guard itself.
	exec(t, owner, "update org.staff set active = false where id = 3")
	if _, err := s.offline(t.Context(), db.Actor{Shop: 1, Staff: helper, Device: at[1].Device}); said(err) != "locked" {
		t.Errorf("OFF-01/S170 somebody who was closed: %v", err)
	}
	if _, err := revoke(t, s, token, at[1].Device, "owner-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.offline(t.Context(), at[1]); said(err) != "signed_out" {
		t.Errorf("OFF-01/S170 a revoked device: %v", err)
	}
	if n := rows(t, owner, "select count(*)::text from org.pin_key"); n != "0" {
		t.Errorf("OFF-01/S170 %s keys were made for them", n)
	}
}

func TestChangesReachTheNextAnswer(t *testing.T) {
	s, owner, at, _ := tills(t)
	lastDay := rows(t, owner, "select (org.today() + 7)::text")
	for _, one := range []struct{ how, sql, want string }{
		{"a role", "insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 3, 'accountant', '" + lastDay + "')", `{"role":"accountant","validUntil":"` + lastDay + `"}`},
		{"a right", "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'refund', true)", `{"right":"refund","validUntil":null}`},
		{"a lock time", "insert into org.shop_setting (shop_id, key, value, updated_by) values (1, 'other_lock_minutes', '4', 1)", `"idleSeconds":240`},
		{"whose bills (BIL-03/S129)", "update org.staff set sales_scope = 'own' where id = 3", `"salesScope":"own"`},
	} {
		if got := text(t, offline(t, s, at[1]), helper); strings.Contains(got, one.want) {
			t.Fatalf("OFF-01/S171 %s is there already: %s", one.how, got)
		}
		exec(t, owner, one.sql)
		if got := text(t, offline(t, s, at[1]), helper); !strings.Contains(got, one.want) {
			t.Errorf("OFF-01/S171 %s: %s", one.how, got)
		}
	}
	exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'sell', false)")
	if got := text(t, offline(t, s, at[1]), helper); strings.Contains(got, `"sell"`) {
		t.Errorf("OFF-01/S171 a right that was taken: %s", got)
	}
	exec(t, owner, "update org.staff set active = false where id = 3")
	if got := text(t, offline(t, s, at[1]), helper); got != "" {
		t.Errorf("OFF-01/S171 closed: %s", got)
	}
}

// aged lets time pass for the keys.
func aged(t *testing.T, owner *pgxpool.Pool, by string) {
	t.Helper()
	exec(t, owner, strings.ReplaceAll("update org.pin_key set created_at = created_at - interval 'T', replaced_at = replaced_at - interval 'T'", "T", by))
}

// opens seals a PIN with a key and says how the server opens it.
func opens(t *testing.T, s *Service, who db.Actor, key orgapi.PinKey) SealResult {
	t.Helper()
	public, err := sealKEM.NewPublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	f := SealedFor{Kind: SealUnlock, Device: who.Device, Event: "00000000-0000-4000-8000-000000000001"}
	_, how := opened(t, s, who, key.Id, sealed(t, public, f, goodPIN), f)
	return how
}

func sealed(t *testing.T, to hpke.PublicKey, f SealedFor, pin string) []byte {
	t.Helper()
	enc, from, err := hpke.NewSender(to, sealKDF, sealAEAD, []byte(sealInfo))
	if err != nil {
		t.Fatal(err)
	}
	out, err := from.Seal(f.bound(), []byte(pin))
	if err != nil {
		t.Fatal(err)
	}
	return append(enc, out...)
}

func opened(t *testing.T, s *Service, who db.Actor, key string, sealed []byte, f SealedFor) (pin string, how SealResult) {
	t.Helper()
	if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) (err error) {
		pin, how, err = OpenPIN(ctx, r, key, sealed, f)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return pin, how
}

func TestKeysTakeTurns(t *testing.T) {
	s, owner, at, _ := tills(t)
	first := offline(t, s, at[1]).Key
	if two, three := offline(t, s, at[2]).Key, offline(t, s, at[3]).Key; two.Id != first.Id || three.Id == first.Id {
		t.Errorf("OFF-01/S172 %s, a shop of the same legal entity has %s and one of another %s", first.Id, two.Id, three.Id)
	}
	aged(t, owner, "89 days 23 hours")
	if now := offline(t, s, at[1]).Key; now.Id != first.Id {
		t.Error("OFF-01/S172 another key before 90 days")
	}
	aged(t, owner, "1 hour")
	next := offline(t, s, at[1]).Key
	if next.Id == first.Id || opens(t, s, at[1], first) != SealOpened || opens(t, s, at[1], next) != SealOpened {
		t.Error("OFF-01/S172 after 90 days a new key, and both open")
	}
	forget := func(want string) {
		t.Helper()
		if err := s.ForgetPINKeys(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := rows(t, owner, "select count(private_key) || ' of ' || count(*) from org.pin_key where legal_entity_id = 1"); got != want {
			t.Errorf("OFF-01/S172 secret halves: %s, want %s", got, want)
		}
	}
	aged(t, owner, "59 days 23 hours")
	if forget("2 of 2"); opens(t, s, at[1], first) != SealOpened {
		t.Error("OFF-01/S172 the old key before its 60 days are over")
	}
	aged(t, owner, "1 hour")
	if opens(t, s, at[1], first) != SealNoKey { // also before the job came
		t.Error("OFF-01/S172 the old key after 60 days")
	}
	if forget("1 of 2"); opens(t, s, at[1], first) != SealNoKey || opens(t, s, at[1], next) != SealOpened {
		t.Error("OFF-01/S172 OFF-01/S176 the old key is gone, and the other is not")
	}
}

func TestTwoMakeAKeyAtOnce(t *testing.T) {
	s, owner, at, _ := tills(t)
	var got orgapi.OfflineUnlock
	if err := meanwhile(t, owner, `do $$ begin perform pg_advisory_xact_lock(hashtextextended('org.pin_key', 1));
		insert into org.pin_key (legal_entity_id, public_key, private_key) values (1, decode(repeat('04', 65), 'hex'), decode(repeat('01', 32), 'hex')); end $$`, func() error {
		o, err := s.offline(t.Context(), at[1])
		got = o.answer(at[1].Device)
		return err
	}); err != nil {
		t.Fatal("OFF-01/S172 the second:", err)
	}
	if all := rows(t, owner, "select id::text from org.pin_key"); all != got.Key.Id {
		t.Errorf("OFF-01/S172 the second got %s, and there is %s", got.Key.Id, all)
	}
}

func TestClockMovesKeys(t *testing.T) {
	s, owner, at, _ := tills(t)
	first := offline(t, s, at[1]).Key
	aged(t, owner, "-12 hours") // a small step says nothing
	if offline(t, s, at[1]).Key.Id != first.Id {
		t.Error("OFF-01/S173 another key after a small step back")
	}
	aged(t, owner, "-5 days") // the key was in use for 80 days, and then the clock went back by 85.5
	if offline(t, s, at[1]).Key.Id == first.Id {
		t.Error("OFF-01/S173 a key from a time that is still to come")
	}
	aged(t, owner, "85 days 12 hours") // the clock is right again
	if err := s.ForgetPINKeys(t.Context()); err != nil || opens(t, s, at[1], first) != SealOpened {
		t.Errorf("OFF-01/S173 the first key was removed too early: %v", err)
	}
}

// The clock ran 543 years ahead, as with a Thai year in it, and is right again.
func TestKeysOfAClockThatRanAhead(t *testing.T) {
	s, owner, at, _ := tills(t)
	first := offline(t, s, at[1]).Key
	exec(t, owner, "update org.pin_key set replaced_at = now() + interval '543 years'")
	ahead := rows(t, owner, "insert into org.pin_key (legal_entity_id, public_key, private_key, created_at) select 1, public_key, private_key, now() + interval '543 years' from org.pin_key returning id::text")
	if now := offline(t, s, at[1]).Key.Id; now == first.Id || now == ahead {
		t.Fatal("OFF-01/S173 no new key")
	}
	for _, one := range [][2]string{{"59 days", "3"}, {"1 day", "1"}} {
		aged(t, owner, one[0])
		if err := s.ForgetPINKeys(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := rows(t, owner, "select count(private_key)::text from org.pin_key"); got != one[1] {
			t.Errorf("OFF-01/S173 %s later: %s secret halves, want %s", one[0], got, one[1])
		}
	}
}

func TestSecretOfAKeyStays(t *testing.T) {
	s, owner, at, _ := tills(t)
	key := offline(t, s, at[1]).Key
	for _, sql := range []string{"select private_key from org.pin_key", "select * from org.pin_key", "update org.pin_key set replaced_at = now()", "delete from org.pin_key",
		"insert into org.pin_key (legal_entity_id, public_key, private_key) values (1, decode(repeat('04', 65), 'hex'), decode(repeat('01', 32), 'hex'))"} {
		if err := asServer(t, s, sql); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("OFF-01/S174 %s: %v", sql, err)
		}
	}
	if err := asServer(t, s, "select org.keep_pin_key(decode(repeat('04', 65), 'hex'), decode(repeat('01', 32), 'hex'))"); err != nil || offline(t, s, at[1]).Key.Id != key.Id {
		t.Errorf("OFF-01/S174 a key that is still good was replaced: %v", err)
	}
	if got := opens(t, s, at[3], key); got != SealNoKey {
		t.Errorf("OFF-01/S174 OFF-01/S176 another legal entity: %d", got)
	}
	if err := dbtest.Unscoped(t, s.db, func(ctx context.Context, tx *db.Tx) error {
		var secret []byte
		var hints, keys int
		err := tx.QueryRow(ctx, "select org.pin_key_secret($1), (select count(*) from org.pin_hints()), (select count(*) from org.pin_key)", key.Id).Scan(&secret, &hints, &keys)
		if secret != nil || hints != 0 || keys != 0 {
			t.Errorf("OFF-01/S174 without a shop: %d bytes, %d checks, %d keys", len(secret), hints, keys)
		}
		return err
	}); err != nil {
		t.Error("OFF-01/S174", err)
	}
	secret := rows(t, owner, "select encode(private_key, 'hex') from org.pin_key")
	if log := rows(t, owner, "select l::text from platform.audit_log l"); strings.Contains(log, secret) || strings.Contains(log, "pin_key") {
		t.Error("OFF-01/S174 the key is in the audit log")
	}
	exec(t, owner, "update org.pin_key set private_key = decode(repeat('00', 32), 'hex')") // no key of P-256
	if err := dbtest.Read(t, s.db, at[1], func(ctx context.Context, r db.Reader) error {
		_, _, err := OpenPIN(ctx, r, key.Id, make([]byte, 87), SealedFor{Kind: SealUnlock, Device: 1, Event: key.Id})
		return err
	}); err == nil || !strings.HasSuffix(err.Error(), "for PINs is damaged") {
		t.Errorf("OFF-01/S174 a damaged key: %v", err)
	}
}

func TestSealIsForOneThing(t *testing.T) {
	s, _, at, _ := tills(t)
	key := offline(t, s, at[1]).Key
	public, err := sealKEM.NewPublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	const event = "00000000-0000-4000-8000-000000000001"
	seven, eight := int64(7), int64(8)
	f := SealedFor{SealUnlock, 1, event, &seven, nil}
	good := sealed(t, public, f, goodPIN)
	if pin, how := opened(t, s, at[1], key.Id, good, f); pin != goodPIN || how != SealOpened {
		t.Errorf("OFF-01/S175 for what it was sealed: %d", how)
	}
	changed := slices.Clone(good)
	changed[len(changed)-1] ^= 1
	for name, one := range map[string]struct {
		key    string
		sealed []byte
		f      SealedFor
		want   SealResult
	}{
		"OFF-01/S175 another kind":           {key.Id, good, SealedFor{SealDuty, 1, event, &seven, nil}, SealWrong},
		"OFF-01/S175 another device":         {key.Id, good, SealedFor{SealUnlock, 2, event, &seven, nil}, SealWrong},
		"OFF-01/S175 another event":          {key.Id, good, SealedFor{SealUnlock, 1, strings.Replace(event, "1", "2", 1), &seven, nil}, SealWrong},
		"OFF-01/S175 another number":         {key.Id, good, SealedFor{SealUnlock, 1, event, &eight, nil}, SealWrong},
		"OFF-01/S175 no number":              {key.Id, good, SealedFor{SealUnlock, 1, event, nil, nil}, SealWrong},
		"OFF-01/S176 a key that never was":   {event, good, f, SealNoKey},
		"OFF-01/S176 no number of a key":     {"' or true", good, f, SealWrong},
		"OFF-01/S176 no event":               {key.Id, good, SealedFor{SealUnlock, 1, event + "\n7", nil, nil}, SealWrong},
		"OFF-01/S176 nothing":                {key.Id, nil, f, SealWrong},
		"OFF-01/S176 only the point":         {key.Id, good[:65], f, SealWrong},
		"OFF-01/S176 too short":              {key.Id, good[:70], f, SealWrong},
		"OFF-01/S176 too long":               {key.Id, append(slices.Clone(good), 0), f, SealWrong},
		"OFF-01/S176 no point of the curve":  {key.Id, make([]byte, 87), f, SealWrong},
		"OFF-01/S176 changed":                {key.Id, changed, f, SealWrong},
		"OFF-01/S176 what is sealed is none": {key.Id, sealed(t, public, f, "27160x"), f, SealWrong},
	} {
		if pin, how := opened(t, s, at[1], one.key, one.sealed, one.f); pin != "" || how != one.want {
			t.Errorf("%s: %d, want %d", name, how, one.want)
		}
	}
}

func TestSealOfAnApproval(t *testing.T) {
	s, _, at, _ := tills(t)
	key := offline(t, s, at[1]).Key
	public, err := sealKEM.NewPublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	approval := func(content []byte) SealedFor {
		return SealedFor{Kind: SealApprove, Device: 1, Event: "00000000-0000-4000-8000-000000000001", Content: content}
	}
	good := approval(digest("ชุดที่อนุมัติ"))
	unlock := good
	unlock.Kind = SealUnlock
	for name, one := range map[string]struct {
		sealed, f SealedFor
		want      SealResult
	}{
		"what was approved":    {good, good, SealOpened},
		"something else":       {good, approval(digest("ชุดที่อนุมัติ แก้แล้ว")), SealWrong},
		"no hash":              {approval(nil), approval(nil), SealWrong},
		"half a hash":          {approval(good.Content[:16]), approval(good.Content[:16]), SealWrong},
		"a hash for unlocking": {unlock, unlock, SealWrong},
	} {
		if _, how := opened(t, s, at[1], key.Id, sealed(t, public, one.sealed, goodPIN), one.f); how != one.want {
			t.Errorf("OFF-01/S175 %s: %d, want %d", name, how, one.want)
		}
	}
}

func TestSealedByAPage(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/sealed-pin.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Key struct {
			PublicKey []byte
			MadeFrom  string
		}
		Seals []struct {
			Use struct {
				Kind      SealKind
				DeviceID  int64
				EventID   string
				DeviceSeq *int64
			}
			Approved, PIN string
			Sealed        []byte
		}
		Checks []struct {
			Salt  []byte
			Value int16
			PIN   string
			Fits  bool
		}
	}
	if err := json.Unmarshal(text, &file); err != nil || len(file.Seals) != 5 || len(file.Checks) != 4 {
		t.Fatal(err, len(file.Seals), len(file.Checks))
	}
	private, err := sealKEM.NewPrivateKey(digest(file.Key.MadeFrom))
	if err != nil || !slices.Equal(private.PublicKey().Bytes(), file.Key.PublicKey) {
		t.Fatalf("OFF-01/S177 the two halves of the key: %v", err)
	}
	for _, one := range file.Seals {
		f := SealedFor{one.Use.Kind, one.Use.DeviceID, one.Use.EventID, one.Use.DeviceSeq, nil}
		if one.Approved != "" {
			f.Content = digest(one.Approved)
		}
		if pin, how := openSeal(private, one.Sealed, f); pin != one.PIN || how != SealOpened {
			t.Errorf("OFF-01/S177 %s: %q, %d", one.Use.Kind, pin, how)
		}
	}
	for _, one := range file.Checks {
		if got := hintOf(one.Salt, one.PIN) == one.Value; got != one.Fits {
			t.Errorf("OFF-01/S177 the check of %q: %v", one.PIN, got)
		}
	}
}
