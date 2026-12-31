package org

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const lockAt3 = `{"eventId":"00000000-0000-4000-8000-000000000003","series":"A","seq":3,"kind":"lock","at":"2026-12-28T10:00:00+07:00"}`

// unlocked is the text of an unlock that a device sends, number seq of series A.
func unlocked(t *testing.T, key orgapi.PinKey, device, staff, seq int64, pin string) string {
	t.Helper()
	public, err := sealKEM.NewPublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	id := fmt.Sprintf("00000000-0000-4000-8000-%012d", seq)
	text, err := json.Marshal(map[string]any{"eventId": id, "series": "A", "seq": seq, "kind": "unlock", "at": "2026-12-28T10:00:00+07:00", "staffId": staff, "keyId": key.Id,
		"sealedPin": sealed(t, public, SealedFor{Kind: SealUnlock, Device: device, Event: id, Seq: &seq}, pin)})
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

// sends gives the answers to events, with a space between.
func sends(t *testing.T, s *Service, at Session, texts ...string) string {
	t.Helper()
	all, err := s.takeEvents(t.Context(), at, texts)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Trim(fmt.Sprint(all), "[]")
}

func wrongOf(t *testing.T, owner *pgxpool.Pool, staff int64) string {
	t.Helper()
	return rows(t, owner, fmt.Sprintf("select count(*)::text from org.pin_attempt where result = 'wrong' and staff_id = %d", staff))
}

const resultsNow = "select string_agg(device_seq || coalesce(result, '-') || case when in_pause then '!' else '' end || case when sealed_pin is null then '' else '?' end, ' ' order by device_seq) from org.device_event"

func TestEventsOfADevice(t *testing.T) {
	s, owner, at, token := tills(t)
	hasPIN(t, owner, nextPIN, both) // goodPIN is the one of before
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	one := func(staff, seq int64, pin string) string { return unlocked(t, key, till.Device, staff, seq, pin) }
	lost := key
	lost.Id = "00000000-0000-4000-8000-00000000dead"
	all := []string{one(helper, 9, goodPIN), one(helper, 1, wrongPIN), lockAt3, one(both, 5, goodPIN), unlocked(t, lost, till.Device, helper, 6, wrongPIN), one(other, 7, goodPIN), unlocked(t, key, 99, helper, 8, goodPIN)}
	const heard, held = "ok enter_pin ok enter_pin cannot_check cannot_check enter_pin", "1wrong 3- 5old 6unknown 7unknown 8wrong 9right"
	for _, name := range []string{"first", "again"} {
		if got := sends(t, s, till, all...); got != heard {
			t.Errorf("OFF-01/S191 OFF-01/S192 OFF-01/S193 OFF-01/S197 %s: %s", name, got)
		}
		if got := rows(t, owner, resultsNow); got != held || wrongOf(t, owner, helper) != "2" || wrongOf(t, owner, both) != "1" {
			t.Errorf("OFF-01/S193 OFF-01/S198 %s: %s, wrong %s and %s", name, got, wrongOf(t, owner, helper), wrongOf(t, owner, both))
		}
	}
	if now(t, s, token) != "locked" {
		t.Error("OFF-01/S191 a right PIN opened the device")
	}

	other1, series := strings.Replace(lockAt3, `"seq":3`, `"seq":4`, 1), "A"
	place := strings.Replace(one(helper, 10, wrongPIN), `"seq":10`, `"seq":9`, 1)
	if got := sends(t, s, till, other1, place, place, strings.NewReplacer("0003", "0033", `"A"`, `"A2"`).Replace(lockAt3)); got != "kept kept kept ok" {
		t.Errorf("OFF-01/S194 the same number for something else: %s", got)
	}
	if n := rows(t, owner, "select count(*) || ' ' || bool_or(convert_from(body, 'UTF8') ~ '[A-Za-z0-9+/]{50}') || ' ' || string_agg(distinct why, ' ') from org.device_event_other"); n != "2 false other_content" || wrongOf(t, owner, helper) != "2" {
		t.Errorf("OFF-01/S194 kept: %s", n)
	}
	if err := dbtest.Read(t, s.db, at[1], func(ctx context.Context, r db.Reader) error {
		for seq, want := range map[int64]string{1: "", 2: "1 wrong", 5: "3 ", 6: "5 old", 100: "9 right"} {
			last, ok, err := ScreenBefore(ctx, r, till.Device, &series, seq)
			if err != nil {
				return err
			}
			if got := strings.TrimLeft(last.Event[max(0, len(last.Event)-3):], "0") + " " + string(last.PIN); ok != (want != "") || ok && got != want || ok && last.IsLocked != (want == "3 ") {
				t.Errorf("OFF-01/S195 before %d: %q %+v", seq, got, last)
			}
		}
		_, ok, err := ScreenBefore(ctx, r, till.Device+1, &series, 100)
		if ok {
			t.Error("OFF-01/S195 of another device")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for name, sql := range map[string]string{"changed": "update org.device_event set result = 'right', checked_at = now()", "removed": "delete from org.device_event", "a column": "update org.device_event set staff_id = 1"} {
		if _ = asServer(t, s, sql); rows(t, owner, resultsNow+" where series = 'A'") != held {
			t.Errorf("OFF-01/S203 %s", name)
		}
	}
	if trail := rows(t, owner, "select coalesce(string_agg(l::text, ' '), '') from platform.audit_log l"); strings.Contains(trail, "device_event") {
		t.Error("OFF-01/S203 an event is in the audit log")
	}
	hasPIN(t, owner, goodPIN, pharm)
	if err := s.unlock(t.Context(), till, pharm, goodPIN); err != nil {
		t.Fatal(err)
	}
	if sends(t, s, till, one(helper, 50, goodPIN), strings.NewReplacer("0003", "0051", `"seq":3`, `"seq":51`).Replace(lockAt3)); now(t, s, token) != "2" {
		t.Errorf("OFF-01/S191 the one who works there is %s now", now(t, s, token))
	}
	if err := dbtest.Read(t, s.db, at[3], func(ctx context.Context, r db.Reader) error {
		var n int
		if err := r.QueryRow(ctx, "select count(*) from org.device_event").Scan(&n); err != nil || n != 0 {
			t.Errorf("OFF-01/S203 another shop sees %d: %v", n, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestUnlocksThatADeviceTellsOf(t *testing.T) {
	s, owner, a, b := twoDevices(t)
	till, second := device(t, s, a), device(t, s, b)
	if err := s.unlock(t.Context(), till, helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	if err := s.unlock(t.Context(), till, helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	exec(t, owner, "update org.staff_unlock set unlocked_at = now() - interval '4 minutes' where id = (select min(id) from org.staff_unlock where staff_id = 3)")
	told := func(staff, seq int64, ago time.Duration, more string) string {
		return fmt.Sprintf(`{"eventId":"00000000-0000-4000-8000-%012d","series":"A","seq":%[1]d,"kind":"opened","at":"%s"%s,"staffId":%d}`, seq, time.Now().Add(-ago).Format(time.RFC3339), more, staff)
	}
	tries := rows(t, owner, "select count(*)::text from org.pin_attempt")
	now3 := told(helper, 1, 0, "")
	if got := sends(t, s, till, told(helper, 9, 10*time.Minute, ""), told(boss, 8, -6*time.Minute, ""), now3, now3, told(helper, 2, time.Minute, ""), told(helper, 3, 0, ""), told(pharm, 4, 0, ""), told(99, 5, 0, "")); got != "ok ok ok ok ok ok ok ok" {
		t.Errorf("OFF-01/S311 %s", got)
	}
	if got := sends(t, s, second, told(boss, 1, 0, "")); got != "ok" {
		t.Errorf("OFF-01/S311 of another device: %s", got)
	}
	const found = `select string_agg(e.device_id || ':' || e.device_seq || e.result || case when e.staff_unlock_id is null then '' else ' ' || (select count(*) from org.staff_unlock u where u.staff_id = 3 and u.id < e.staff_unlock_id) end, ', ' order by e.device_id, e.device_seq) from org.device_event e`
	if got, want := rows(t, owner, found), fmt.Sprintf("%d:1right 1, %[1]d:2right 0, %[1]d:3unknown, %[1]d:4unknown, %[1]d:5unknown, %[1]d:8unknown, %[1]d:9unknown, %d:1unknown", till.Device, second.Device); got != want {
		t.Errorf("OFF-01/S311 found %s, want %s", got, want)
	}
	if n := rows(t, owner, "select count(*)::text from org.pin_attempt"); n != tries || now(t, s, a) != "3" || now(t, s, b) != "locked" {
		t.Errorf("OFF-01/S311 %s tries, not %s, or somebody else works there: %s, %s", n, tries, now(t, s, a), now(t, s, b))
	}
	nobody := strings.Replace(told(helper, 20, 0, ""), `,"staffId":3`, "", 1)
	if got := sends(t, s, till, nobody, told(helper, 21, 0, `,"keyId":"00000000-0000-4000-8000-000000000001"`), told(helper, 22, 0, `,"sealedPin":"AAAA"`), told(helper, 23, 0, `,"contentHash":"AAAA"`), told(-1, 24, 0, "")); got != "kept kept kept kept kept" {
		t.Errorf("OFF-01/S312 %s", got)
	}
	if people, err := revoke(t, s, b, second.Device, "owner-1"); err != nil || len(people) != 0 {
		t.Errorf("OFF-01/S312 nobody entered a PIN there, and these have to change theirs: %v, %v", people, err)
	}
}

func TestGuessesOfDevices(t *testing.T) {
	s, owner, at, token := tills(t)
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	for range 2 {
		if err := s.unlock(t.Context(), till, helper, wrongPIN); said(err) != "wrong_pin" {
			t.Fatal(err)
		}
	}
	all := []string{}
	for seq := range int64(5) {
		all = append(all, unlocked(t, key, till.Device, helper, seq+1, []string{wrongPIN, goodPIN}[seq/4]))
	}
	if got := sends(t, s, till, all...); got != "enter_pin enter_pin enter_pin later later" || wrongOf(t, owner, helper) != "5" {
		t.Errorf("OFF-01/S198 OFF-01/S199 in one request: %s, %s wrong", got, wrongOf(t, owner, helper))
	}
	if err := s.unlock(t.Context(), till, helper, goodPIN); said(err) != "pin_paused" {
		t.Errorf("OFF-01/S198 online after that: %v", err)
	}

	var second Session // of shop 2, where both works too
	if err := dbtest.Within(t, "the session of shop 2", func(ctx context.Context) error {
		return owner.QueryRow(ctx, "select id from org.device_session where shop_id = 2").Scan(&second.id)
	}); err != nil {
		t.Fatal(err)
	}
	second.Actor = at[2]
	from := []Session{till, second}
	errs := atOnce(t, 8, func(i int) error {
		_, err := s.takeEvents(context.WithoutCancel(t.Context()), from[i%2], []string{unlocked(t, key, from[i%2].Device, both, int64(20+i), wrongPIN)})
		return err
	})
	if n := rows(t, owner, "select count(*)::text from org.device_event where result = 'waiting' and staff_id = 5"); times(errs, "<nil>") != 8 || wrongOf(t, owner, both) != "5" || n != "3" {
		t.Errorf("OFF-01/S199 at once from two devices: %s wrong, %s wait, %v", wrongOf(t, owner, both), n, errs)
	}
	// The fifth wrong one is on its way when a right one comes.
	exec(t, owner, "insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result) select 1, 1, 1, 1, 'unlock', 'wrong' from generate_series(1, 4)")
	if err := meanwhile(t, owner, `do $$ begin perform from org.staff where id = 1 for no key update;
		insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result) values (1, 1, 1, 1, 'unlock', 'wrong'); end $$`, func() error {
		all, err := s.takeEvents(t.Context(), till, []string{unlocked(t, key, till.Device, boss, 30, goodPIN)})
		if fmt.Sprint(all) != "[later]" {
			t.Errorf("OFF-01/S199 it did not wait for the count: %v", all)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	same := unlocked(t, key, till.Device, pharm, 40, wrongPIN)
	errs = atOnce(t, 4, func(int) error { _, err := s.takeEvents(t.Context(), till, []string{same}); return err })
	if times(errs, "<nil>") != 4 || wrongOf(t, owner, pharm) != "1" {
		t.Errorf("OFF-01/S193 the same at once: %s wrong, %v", wrongOf(t, owner, pharm), errs)
	}
}

func TestPINsOfAPause(t *testing.T) {
	s, owner, at, token := tills(t)
	hasPIN(t, owner, nextPIN, both)
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	pause := func(staff int64, ago string) {
		exec(t, owner, fmt.Sprintf("insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result, at) select 1, %d, 1, 1, 'unlock', 'wrong', now() - interval '%s' from generate_series(1, 5)", staff, ago))
	}
	pause(both, "0")
	pause(helper, "0")
	lost := key
	lost.Id = "00000000-0000-4000-8000-00000000dead"
	all := []string{unlocked(t, key, till.Device, helper, 1, goodPIN), unlocked(t, key, till.Device, both, 2, nextPIN), unlocked(t, key, till.Device, both, 3, wrongPIN),
		unlocked(t, key, till.Device, both, 4, goodPIN), unlocked(t, lost, till.Device, both, 5, nextPIN)}
	check := func(when, held string) {
		t.Helper()
		if got := sends(t, s, till, all...); got != "later later later later later" {
			t.Errorf("OFF-01/S200 %s: %s", when, got)
		}
		if err := s.CheckWaitingPINs(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := rows(t, owner, resultsNow); got != held || wrongOf(t, owner, both) != "5" {
			t.Errorf("OFF-01/S200 OFF-01/S201 %s: %s, %s wrong", when, got, wrongOf(t, owner, both))
		}
	}
	check("in the pause", "1waiting!? 2waiting!? 3waiting!? 4waiting!? 5waiting!?")
	later(t, owner, "6 minutes")
	pause(helper, "0") // the first that waits is still paused, and keeps nobody else
	const checked = "1waiting!? 2right! 3wrong! 4old! 5unknown!"
	check("after the pause", checked)
	check("after they were checked", checked)
	if n := rows(t, owner, "select count(*)::text from org.pin_attempt where staff_id = 5"); n != "5" {
		t.Errorf("OFF-01/S201 a PIN of the pause was counted: %s", n)
	}
	if _, err := revoke(t, s, token, till.Device, "owner-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.takeEvents(t.Context(), till, []string{lockAt3}); said(err) != "device_revoked" {
		t.Errorf("OFF-01/S192 revoked after the guard: %v", err)
	}
}

// Everybody is there for one reason only, so that each reason is needed.
func TestWhoChangesThePIN(t *testing.T) {
	s, owner, at, token := tills(t)
	const right, wrong, old, unknown, left, pausedRight, pausedWrong, pausedOld, pausedUnknown, collided, broken, foreign, nobody = 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 99
	exec(t, owner, `insert into org.staff (id, organization_id, name) overriding system value select n, 1, 'สมมติ ' || n from generate_series(20, 31) n;
		insert into org.staff_shop (shop_id, staff_id, role) select case n when 31 then 3 else 1 end, n, 'assistant' from generate_series(20, 31) n;
		update org.staff_shop set valid_until = '2020-01-01' where staff_id = 24`)
	hasPIN(t, owner, goodPIN, right, wrong, old, unknown, left, pausedRight, pausedWrong, pausedOld, pausedUnknown, collided, broken, foreign)
	hasPIN(t, owner, nextPIN, old, pausedOld)
	exec(t, owner, "insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result) select 1, staff, 1, 1, 'unlock', 'wrong' from unnest(array[25, 26, 27, 28, 31]) staff, generate_series(1, 5)")
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	lost := key
	lost.Id = "00000000-0000-4000-8000-00000000dead"
	one := func(key orgapi.PinKey, staff, seq int64, pin string) string {
		return unlocked(t, key, till.Device, staff, seq, pin)
	}
	if got := sends(t, s, till, one(key, right, 1, goodPIN), one(key, wrong, 2, wrongPIN), one(key, old, 3, goodPIN), one(lost, unknown, 4, goodPIN), one(key, left, 5, goodPIN),
		one(key, pausedRight, 6, goodPIN), one(key, pausedWrong, 7, wrongPIN), one(key, pausedOld, 8, goodPIN), one(lost, pausedUnknown, 9, goodPIN),
		one(key, collided, 1, goodPIN), strings.Replace(one(key, broken, 10, goodPIN), `"series":"A",`, "", 1)); got != "ok enter_pin enter_pin cannot_check cannot_check later later later later kept kept" {
		t.Errorf("OFF-01/S202 %s", got)
	}
	if got := sends(t, s, till, one(key, foreign, 11, goodPIN), one(key, nobody, 12, goodPIN), one(lost, foreign, 1, goodPIN)); got != "cannot_check cannot_check kept" || wrongOf(t, owner, foreign) != "5" {
		t.Errorf("OFF-01/S204 somebody who never was in this shop, and nobody: %s", got)
	}
	who := func() string {
		people, err := []orgdb.WhoUsedDeviceRow{}, error(nil)
		if err := dbtest.Read(t, s.db, at[1], func(ctx context.Context, r db.Reader) error {
			people, err = orgdb.New(r).WhoUsedDevice(ctx, till.Device)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		ids := []int64{}
		for _, p := range people {
			ids = append(ids, p.ID)
		}
		slices.Sort(ids)
		return fmt.Sprint(ids)
	}
	want := fmt.Sprint([]int64{right, unknown, left, pausedRight, pausedWrong, pausedOld, pausedUnknown, collided, broken})
	if got := who(); got != want {
		t.Errorf("OFF-01/S202 while some wait: %s, want %s", got, want)
	}
	later(t, owner, "6 minutes")
	if err := s.CheckWaitingPINs(t.Context()); err != nil {
		t.Fatal(err)
	}
	if n := rows(t, owner, "select string_agg(result, ' ' order by device_seq) from org.device_event where in_pause"); n != "right wrong old unknown" {
		t.Fatalf("OFF-01/S202 the PINs of the pause: %s", n)
	}
	if got := who(); got != want {
		t.Errorf("OFF-01/S202 after they were checked: %s, want %s", got, want)
	}
	if people, err := revoke(t, s, token, till.Device, "owner-1"); err != nil || len(people) != 9 {
		t.Errorf("OFF-01/S202 the answer has %v, %v", people, err)
	}
}

// A till that writes the PIN in another way than it should must not leave it here.
func TestSealedPINIsNotKeptForPeople(t *testing.T) {
	s, owner, at, token := tills(t)
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	good := strings.Replace(unlocked(t, key, till.Device, helper, 1, goodPIN), `"seq":1`, `"seq":0`, 1) // never an event, however it says the PIN
	var e struct{ SealedPIN []byte }
	if err := json.Unmarshal([]byte(good), &e); err != nil {
		t.Fatal(err)
	}
	text := base64.StdEncoding.EncodeToString(e.SealedPIN)
	numbers, object, chunks := "", "", []string{}
	for i, b := range e.SealedPIN {
		numbers += fmt.Sprintf(",%d", b)
		object += fmt.Sprintf(`,"%d":%d`, i, b)
	}
	for part := range slices.Chunk([]byte(text), 20) {
		chunks = append(chunks, string(part))
	}
	numbers = numbers[1:]
	as := func(value string) string { return strings.Replace(good, `"`+text+`"`, value, 1) }
	for name, sent := range map[string]string{"text": good, "numbers": as("[" + numbers + "]"), "object": as("{" + object[1:] + "}"), "hex": as(fmt.Sprintf(`"%x"`, e.SealedPIN)),
		"pieces": as(`["` + strings.Join(chunks, `","`) + `"]`), "lines": as(`"` + strings.Join(chunks, `\n`) + `"`), "cut off": strings.TrimSuffix(as("["+numbers+"]"), "}"), "a PIN": as(`"` + goodPIN + `"`), "alone": numbers, "another name": strings.Replace(as("["+numbers+"]"), "sealedPin", "pin", 1)} {
		exec(t, owner, "delete from org.device_event_other")
		if got := sends(t, s, till, sent); got != "kept" {
			t.Errorf("OFF-01/S194 OFF-01/S196 %s: %s", name, got)
		}
		body := rows(t, owner, "select convert_from(body, 'UTF8') from org.device_event_other")
		if strings.Contains(body, chunks[1]) || strings.Contains(body, numbers[10:20]) || strings.Contains(body, object[20:30]) || strings.Contains(body, fmt.Sprintf("%x", e.SealedPIN[10:20])) || strings.Contains(body, goodPIN) {
			t.Errorf("OFF-01/S194 OFF-01/S196 %s: a PIN is in %s", name, body)
		}
		if name != "alone" && (!strings.Contains(body, `"staffId":3`) || !strings.Contains(body, `"at":"2026-12-28T10:00:00+07:00"`)) {
			t.Errorf("OFF-01/S196 %s: people do not see who and when: %s", name, body)
		}
	}
}

func TestBrokenEvents(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	s, owner, at, token := tills(t)
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	good := func(seq int64) string { return unlocked(t, key, till.Device, helper, seq, goodPIN) }
	dir := t.TempDir()
	closeLog := log.Open(dir)
	exec(t, owner, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception '% of %', new.result, new.staff_id; end $$;
		create trigger fail before insert on org.device_event for each row when (new.device_seq = 66) execute function public.fail()`)
	broken := []string{"", "{", "null", "[1]", strings.Replace(good(11), `"seq":11`, `"seq":0`, 1), strings.Replace(good(12), `"staffId":3`, `"staffId":"3"`, 1), strings.Replace(good(13), key.Id, "x", 1),
		strings.Replace(good(14), `"unlock"`, `"open"`, 1), strings.Replace(good(15), `"sealedPin":"`, `"sealedPin":"AAAA`, 1), strings.Replace(lockAt3, "2026", "x", 1), strings.Replace(lockAt3, `"A"`, `"\u0000"`, 1), strings.Replace(lockAt3, `"series":"A",`, "", 1)}
	all := append([]string{good(1)}, broken...)
	all = append(all, good(2), strings.Repeat(" ", longestEvent)+lockAt3, good(66), good(3), "{", good(4))
	want := "ok" + strings.Repeat(" kept", len(broken)) + " ok not_kept not_kept ok kept ok"
	if got := sends(t, s, till, all...); got != want {
		t.Errorf("OFF-01/S196 %s, want %s", got, want)
	}
	if got := rows(t, owner, resultsNow) + " " + rows(t, owner, "select count(*) || ' ' || bool_or(convert_from(body, 'UTF8') ~ '[A-Za-z0-9+/]{50}') from org.device_event_other"); got != fmt.Sprintf("1right 2right 3right 4right %d false", len(broken)) || wrongOf(t, owner, helper) != "0" {
		t.Errorf("OFF-01/S196 it holds %s", got)
	}
	exec(t, owner, "insert into org.device_event_other (shop_id, device_id, why, content, body) select 1, 1, 'unreadable', sha256(n::text::bytea), '' from generate_series(1, 100) n")
	if got := sends(t, s, till, "new", "{", good(5)); got != "not_kept kept ok" {
		t.Errorf("OFF-01/S196 when it is full: %s", got)
	}
	exec(t, owner, "update org.pin_key set private_key = decode(repeat('00', 32), 'hex')")
	if got := sends(t, s, till, good(6)); got != "cannot_check" {
		t.Errorf("OFF-01/S197 a damaged key: %s", got)
	}
	closeLog()
	files, _ := filepath.Glob(filepath.Join(dir, "*"))
	written, err := os.ReadFile(strings.Join(files, ""))
	if text := string(written); err != nil || !strings.Contains(text, "could not be kept") || !strings.Contains(text, "could not be opened") || strings.Contains(text, "right") || strings.Contains(text, goodPIN) {
		t.Errorf("OFF-01/S203 the log: %v %s", err, text)
	}
	exec(t, owner, "update org.device_session set ended_at = now(), ended_by = 1 where id = "+fmt.Sprint(till.id))
	if _, err := s.takeEvents(t.Context(), till, []string{lockAt3}); said(err) != "signed_out" {
		t.Errorf("OFF-01/S192 another browser took its place: %v", err)
	}
}
