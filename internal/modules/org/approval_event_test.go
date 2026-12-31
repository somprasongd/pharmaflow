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

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const made, madeOther = `{"สินค้าสมมติ": 2}`, `{"สินค้าสมมติ": 3}`

// approved is the text of an approval of what, that a device sends as number seq of series A.
func approved(t *testing.T, key orgapi.PinKey, device, staff, seq int64, pin, what string) string {
	t.Helper()
	public, err := sealKEM.NewPublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	f, fields := SealedFor{Kind: SealApprove, Device: device, Event: eventOf(seq), Content: digest(what)}, map[string]any{}
	if err := json.Unmarshal([]byte(unlocked(t, key, device, staff, seq, pin)), &fields); err != nil {
		t.Fatal(err)
	}
	fields["kind"], fields["contentHash"], fields["sealedPin"] = f.Kind, f.Content, sealed(t, public, f, pin)
	text, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func eventOf(seq int64) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", seq) }

func hashText(what string) string { return base64.StdEncoding.EncodeToString(digest(what)) }

// approvals gives what the part for sales hears of these events, in their order.
func approvals(t *testing.T, s *Service, who db.Actor, device int64, events ...string) string {
	t.Helper()
	out := []string{}
	if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
		all, err := Approvals(ctx, r, device, events)
		for _, event := range events {
			if a, ok := all[event]; ok {
				what := map[string]string{string(digest(made)): "made", string(digest(madeOther)): "other"}[string(a.ContentHash)]
				out = append(out, fmt.Sprint(a.Staff, " ", a.PIN, " ", a.InPause, " ", what, " ", a.At.UTC().Format("15:04")))
			}
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return strings.Join(out, ", ")
}

func TestApprovalsGoLikeUnlocks(t *testing.T) {
	s, owner, at, token := tills(t)
	hasPIN(t, owner, nextPIN, both) // goodPIN is the one of before
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	lost := key
	lost.Id = "00000000-0000-4000-8000-00000000dead"
	for i, one := range []struct {
		key         orgapi.PinKey
		staff       int64
		pin         string
		heard, held string
	}{{key, helper, goodPIN, "ok", "right"}, {key, helper, wrongPIN, "enter_pin", "wrong"}, {key, both, goodPIN, "enter_pin", "old"}, {lost, helper, goodPIN, "cannot_check", "unknown"}, {key, other, goodPIN, "cannot_check", "unknown"}} {
		seq := int64(2*i + 1)
		unlock, approval := unlocked(t, one.key, till.Device, one.staff, seq, one.pin), approved(t, one.key, till.Device, one.staff, seq+1, one.pin, made)
		for range 2 {
			if got := sends(t, s, till, unlock, approval); got != one.heard+" "+one.heard {
				t.Errorf("OFF-01/S269 OFF-01/S271 %s: %s", one.held, got)
			}
		}
		if got := rows(t, owner, fmt.Sprintf("select string_agg(result || ' ' || (sealed_pin is null and pin_key_id is null and checked_at is not null), ' ') from org.device_event where device_seq in (%d, %d)", seq, seq+1)); got != one.held+" true "+one.held+" true" {
			t.Errorf("OFF-01/S269 it holds %s, want %s", got, one.held)
		}
	}
	if got := rows(t, owner, "select string_agg(concat_ws(' ', staff_id, source, result), ', ' order by id) from org.pin_attempt"); got != "3 unlock right, 3 approve right, 3 unlock wrong, 3 approve wrong, 5 unlock wrong, 5 approve wrong" {
		t.Errorf("OFF-01/S269 OFF-01/S271 counted: %s", got)
	}

	first, second := approved(t, key, till.Device, helper, 2, goodPIN, madeOther), strings.Replace(approved(t, key, till.Device, pharm, 2, goodPIN, made), eventOf(2), eventOf(70), 1)
	if got := sends(t, s, till, first, second, approved(t, key, till.Device, pharm, 2, goodPIN, made)); got != "kept kept kept" {
		t.Errorf("OFF-01/S271 the same number for something else: %s", got)
	}
	if got := approvals(t, s, at[1], till.Device, eventOf(2), eventOf(70)); got != "3 right false made 03:00" {
		t.Errorf("OFF-01/S271 the first one is %s now", got)
	}
	if got := rows(t, owner, "select count(*) || ' ' || string_agg(distinct why, ' ') from org.device_event_other") + " " + rows(t, owner, "select count(*)::text from org.pin_attempt"); got != "3 other_content 6" {
		t.Errorf("OFF-01/S271 for people: %s", got)
	}
}

func TestApprovalsOfAPause(t *testing.T) {
	s, owner, at, token := tills(t)
	hasPIN(t, owner, nextPIN, both)
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	exec(t, owner, "insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result) select 1, staff, 1, 1, 'unlock', 'wrong' from unnest(array[3, 5]) staff, generate_series(1, 5)")
	all := []string{approved(t, key, till.Device, both, 1, nextPIN, made), approved(t, key, till.Device, both, 2, wrongPIN, made), approved(t, key, till.Device, both, 3, goodPIN, made),
		strings.Replace(approved(t, key, till.Device, both, 4, nextPIN, made), hashText(made), hashText(madeOther), 1), approved(t, key, till.Device, helper, 5, wrongPIN, made)}
	events := []string{eventOf(1), eventOf(2), eventOf(3), eventOf(4), eventOf(5)}
	check := func(when, held, heard string) {
		t.Helper()
		if got := sends(t, s, till, all...); got != "later later later later later" {
			t.Errorf("OFF-01/S270 %s: %s", when, got)
		}
		if err := s.CheckWaitingPINs(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := rows(t, owner, resultsNow); got != held {
			t.Errorf("OFF-01/S270 %s: %s, want %s", when, got, held)
		}
		if got := approvals(t, s, at[1], till.Device, events...); got != heard {
			t.Errorf("OFF-01/S270 OFF-01/S275 %s: %s, want %s", when, got, heard)
		}
		if n := rows(t, owner, "select count(*)::text from org.pin_attempt"); n != "10" {
			t.Errorf("OFF-01/S270 %s: %s were counted", when, n)
		}
	}
	check("in the pause", "1waiting!? 2waiting!? 3waiting!? 4waiting!? 5waiting!?", "5 waiting true made 03:00, 5 waiting true made 03:00, 5 waiting true made 03:00, 5 waiting true other 03:00, 3 waiting true made 03:00")
	later(t, owner, "6 minutes")
	for range 2 {
		check("after the pause", "1right! 2wrong! 3old! 4wrong! 5wrong!", "5 right true made 03:00, 5 wrong true made 03:00, 5 old true made 03:00, 5 wrong true other 03:00, 3 wrong true made 03:00")
	}

	lost := key
	lost.Id = "00000000-0000-4000-8000-00000000dead"
	if got := sends(t, s, till, approved(t, key, till.Device, pharm, 6, goodPIN, made), approved(t, lost, till.Device, boss, 7, goodPIN, made), approved(t, key, till.Device, manager, 8, wrongPIN, made)); got != "ok cannot_check enter_pin" {
		t.Fatalf("OFF-01/S278 %s", got)
	}
	people, err := revoke(t, s, token, till.Device, "owner-1")
	ids := []int64{}
	for _, p := range people {
		ids = append(ids, p.ID)
	}
	slices.Sort(ids)
	if want := []int64{boss, pharm, helper, both}; err != nil || !slices.Equal(ids, want) {
		t.Errorf("OFF-01/S278 who has to change the PIN: %v, want %v, %v", ids, want, err)
	}
}

func TestWhatIsNoApproval(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	s, owner, at, token := tills(t)
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	dir := t.TempDir()
	closeLog := log.Open(dir)
	good := func(seq int64) string { return approved(t, key, till.Device, helper, seq, goodPIN, made) }
	hash, field := `"`+hashText(made)+`"`, `"contentHash":"`+hashText(made)+`",`
	for name, text := range map[string]string{
		"no hash": strings.Replace(good(1), field, "", 1), "null": strings.Replace(good(2), hash, "null", 1), "empty": strings.Replace(good(3), hash, `""`, 1),
		"31 bytes": strings.Replace(good(4), hash, `"`+base64.StdEncoding.EncodeToString(digest(made)[1:])+`"`, 1), "no base64": strings.Replace(good(5), hash, `"-"`, 1),
		"hex": strings.Replace(good(6), hash, fmt.Sprintf(`"%x"`, digest(made)), 1), "an unlock": strings.Replace(unlocked(t, key, till.Device, helper, 7, goodPIN), "{", "{"+field, 1),
		"an unlock with an empty one": strings.Replace(unlocked(t, key, till.Device, helper, 8, goodPIN), "{", `{"contentHash":"",`, 1), "a lock": strings.Replace(lockAt3, "{", "{"+field, 1),
	} {
		if got := sends(t, s, till, text); got != "kept" {
			t.Errorf("OFF-01/S272 %s: %s", name, got)
		}
	}
	if got := rows(t, owner, "select concat_ws(' ', (select count(*) from org.device_event), (select count(*) from org.pin_attempt), (select count(*) from org.device_event_other where why = 'unreadable'))"); got != "0 0 9" {
		t.Errorf("OFF-01/S272 events, tries and what is for people: %s", got)
	}

	asApproval := strings.NewReplacer(`"unlock"`, `"approve"`, "{", "{"+field).Replace(unlocked(t, key, till.Device, helper, 11, goodPIN))
	asUnlock := strings.NewReplacer(`"approve"`, `"unlock"`, field, "").Replace(good(12))
	if got := sends(t, s, till, strings.Replace(good(10), hashText(made), hashText(madeOther), 1), asApproval, asUnlock, good(13)); got != "enter_pin enter_pin enter_pin ok" {
		t.Errorf("OFF-01/S273 %s", got)
	}

	// The database says in its error all that the row holds.
	exec(t, owner, "alter table org.device_event add constraint made_up check (device_seq <> 66)")
	exec(t, owner, "update org.pin_key set private_key = decode(repeat('00', 32), 'hex')")
	bad := good(66)
	if got := sends(t, s, till, bad, good(67)); got != "not_kept cannot_check" {
		t.Errorf("OFF-01/S277 %s", got)
	}
	closeLog()
	files, _ := filepath.Glob(filepath.Join(dir, "*"))
	written, err := os.ReadFile(strings.Join(files, ""))
	if err != nil || !strings.Contains(string(written), "could not be kept") || !strings.Contains(string(written), "could not be opened") {
		t.Fatalf("OFF-01/S277 the log: %v %s", err, written)
	}
	_, seal, _ := strings.Cut(bad, `"sealedPin":"`)
	for name, text := range map[string]string{"the log": string(written), "the audit log": rows(t, owner, "select coalesce(string_agg(l::text, ' '), '') from platform.audit_log l"),
		"what is for people": rows(t, owner, "select string_agg(convert_from(body, 'UTF8'), ' ') from org.device_event_other")} {
		for _, secret := range []string{goodPIN, seal[:20], hashText(made)[:20], fmt.Sprintf("%x", digest(made))[:20], "contentHash", "sealedPin"} {
			if strings.Contains(text, secret) {
				t.Errorf("OFF-01/S277 %s has %q: %s", name, secret, text)
			}
		}
	}
}

func TestAnApprovalIsNothingOfTheScreen(t *testing.T) {
	s, owner, at, token := tills(t)
	key, till := offline(t, s, at[1]).Key, device(t, s, token)
	approval := func(seq int64) string { return approved(t, key, till.Device, pharm, seq, goodPIN, made) }
	if got := sends(t, s, till, approval(1), unlocked(t, key, till.Device, helper, 2, goodPIN), approval(4)); got != "ok ok ok" || now(t, s, token) != "locked" {
		t.Errorf("OFF-01/S274 %s, and the device is %s", got, now(t, s, token))
	}
	if err := s.unlock(t.Context(), till, helper, goodPIN); err != nil {
		t.Fatal(err)
	}
	if got := sends(t, s, till, approval(5), strings.NewReplacer("0003", "0007", `"seq":3`, `"seq":7`).Replace(lockAt3), approval(8)); got != "ok ok ok" || now(t, s, token) != fmt.Sprint(helper) {
		t.Errorf("OFF-01/S274 %s, and %s works there", got, now(t, s, token))
	}
	series := "A"
	if err := dbtest.Read(t, s.db, at[1], func(ctx context.Context, r db.Reader) error {
		for seq, want := range map[int64]string{2: "", 5: eventOf(2), 7: eventOf(2), 9: eventOf(7)} {
			last, ok, err := ScreenBefore(ctx, r, till.Device, &series, seq)
			if err != nil {
				return err
			}
			if last.Event != want || ok != (want != "") || last.IsLocked != (want == eventOf(7)) || last.Staff == pharm {
				t.Errorf("OFF-01/S274 before %d: %+v, want %q", seq, last, want)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	exec(t, owner, "insert into org.device (shop_id, code, name, created_by) values (1, 'ZZ', 'เครื่องสมมติสอง', 1)")
	exec(t, owner, "insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, approved_hash) select 1, id, '"+eventOf(9)+"', 'B', 1, 'approve', '2026-12-28T04:00Z', 1, sha256('x'), 'wrong', sha256('x') from org.device where code = 'ZZ'")
	var second int64
	if err := dbtest.Within(t, "the second device", func(ctx context.Context) error {
		return owner.QueryRow(ctx, "select id from org.device where code = 'ZZ'").Scan(&second)
	}); err != nil {
		t.Fatal(err)
	}
	for name, one := range map[string]struct {
		who    db.Actor
		device int64
		want   string
	}{"its own": {at[1], till.Device, "2 right false made 03:00"}, "another device": {at[1], second, "1 wrong false  04:00"}, "another shop, of somebody who works in both": {at[2], till.Device, ""}, "a shop of another group": {at[3], till.Device, ""}} {
		// An unlock, one of another device, one that nobody sent, and what is no event.
		if got := approvals(t, s, one.who, one.device, eventOf(4), eventOf(2), eventOf(9), eventOf(99), "", "x", strings.ToUpper(eventOf(4))+"'"); got != one.want {
			t.Errorf("OFF-01/S275 %s: %q", name, got)
		}
	}
	if got := approvals(t, s, at[1], till.Device); got != "" {
		t.Errorf("OFF-01/S275 of no events: %s", got)
	}
}
