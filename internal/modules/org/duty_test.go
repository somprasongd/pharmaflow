package org

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// onDuty is the text of somebody who goes on duty at a time, that a device sends as number seq of series A.
func onDuty(t *testing.T, key orgapi.PinKey, device, staff, seq int64, when time.Time, pin string) string {
	t.Helper()
	public, err := sealKEM.NewPublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	fields := map[string]any{}
	if err := json.Unmarshal([]byte(unlocked(t, key, device, staff, seq, pin)), &fields); err != nil {
		t.Fatal(err)
	}
	fields["kind"], fields["at"] = "duty", when.Format(time.RFC3339)
	fields["sealedPin"] = sealed(t, public, SealedFor{Kind: SealDuty, Device: device, Event: eventOf(seq), Seq: &seq}, pin)
	text, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func offDuty(staff, seq int64, when time.Time) string {
	return fmt.Sprintf(`{"eventId":"%s","series":"A","seq":%d,"kind":"off_duty","at":"%s","staffId":%d}`, eventOf(seq), seq, when.Format(time.RFC3339), staff)
}

// pharmacy is a shop whose people were saved two days ago.
func pharmacy(t *testing.T) (s *Service, owner *pgxpool.Pool, at [4]db.Actor, token string) {
	t.Helper()
	s, owner, at, token = tills(t)
	exec(t, owner, pharmacists)
	hasPIN(t, owner, goodPIN, second, far, gone)
	for _, table := range []string{"staff", "staff_shop", "staff_permission"} {
		exec(t, owner, strings.ReplaceAll("alter table org.T disable trigger user; update org.T set created_at = now() - interval '2 days', updated_at = now() - interval '2 days'; alter table org.T enable trigger user", "T", table))
	}
	return s, owner, at, token
}

const dutiesNow = `select string_agg(concat_ws(' ', device_seq, coalesce(result, '-') || case when in_pause then '!' else '' end || case when sealed_pin is null then '' else '?' end, duty_why), ', ' order by device_seq) from org.device_event`

func TestDutyOfADevice(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	s, owner, at, token := pharmacy(t)
	key, till, now := offline(t, s, at[1]).Key, device(t, s, token), time.Now()
	dir := t.TempDir()
	closeLog := log.Open(dir)
	ago := func(m int) time.Time { return now.Add(-time.Duration(m) * time.Minute) }
	// pharm was in charge until somebody cancelled that half an hour ago. The one of second was saved four minutes after an hour ago.
	exec(t, owner, `insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, created_by, created_at) values
		(1, 2, 'in_charge', org.today() - 5, 1, now() - interval '1 day'), (1, 3, 'in_charge', org.today() - 5, 1, now() - interval '1 day'),
		(1, 6, 'in_charge', org.today() - 5, 1, now() - interval '1 day'), (1, 9, 'in_charge', org.today() - 5, 1, now() - interval '56 minutes');
		insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, created_by, created_at, replaces_id, is_cancelled, reason) values (1, 2, 'in_charge', org.today() - 5, 1, now() - interval '30 minutes', 1, true, 'made up')`)
	exec(t, owner, "update org.staff set updated_at = now() where id = 6") // saved since, so nobody knows what they were
	one := func(staff, seq int64, m int, pin string) string {
		return onDuty(t, key, till.Device, staff, seq, ago(m), pin)
	}
	all := []string{one(pharm, 1, 60, goodPIN), one(pharm, 2, 10, goodPIN), one(second, 3, 60, goodPIN), one(second, 4, 63, goodPIN), one(helper, 5, 60, goodPIN), one(far, 6, 60, goodPIN),
		one(gone, 7, 60, goodPIN), one(floats, 8, 60, goodPIN), one(pharm, 9, 60, wrongPIN), strings.Replace(one(pharm, 10, 60, goodPIN), `"seq":10`, `"seq":11`, 1), offDuty(pharm, 12, now)}
	const heard = "ok ok ok ok ok cannot_check cannot_check ok enter_pin enter_pin ok"
	const held = "1 right, 2 right not_in_charge, 3 right, 4 right not_in_charge, 5 right no_right, 6 unknown not_here, 7 unknown not_here, 8 right unknown, 9 wrong, 11 wrong, 12 -"
	for range 2 {
		if got := sends(t, s, till, all...); got != heard {
			t.Errorf("SYS-04/S56 SYS-04/S57 it hears %s", got)
		}
		if got := rows(t, owner, dutiesNow); got != held || wrongOf(t, owner, pharm) != "2" {
			t.Errorf("SYS-04/S56 SYS-04/S57 it holds %s, %s wrong", got, wrongOf(t, owner, pharm))
		}
	}
	// One entry of a PIN that also approves a bill is two events, and each of them counts.
	if got := sends(t, s, till, approved(t, key, till.Device, boss, 17, wrongPIN, made), one(boss, 18, 0, wrongPIN)); got != "enter_pin enter_pin" || wrongOf(t, owner, boss) != "2" {
		t.Errorf("SYS-04/S56 to approve and to go on duty: %s, %s wrong", got, wrongOf(t, owner, boss))
	}
	asUnlock := strings.Replace(unlocked(t, key, till.Device, pharm, 13, goodPIN), `"unlock"`, `"duty"`, 1)
	noPIN, nobody := strings.Replace(offDuty(pharm, 14, now), "off_duty", "duty", 1), strings.Replace(offDuty(pharm, 15, now), `,"staffId":2`, "", 1)
	if got := sends(t, s, till, asUnlock, noPIN, nobody, strings.Replace(one(pharm, 16, 0, goodPIN), `"duty"`, `"off_duty"`, 1)); got != "enter_pin kept kept kept" {
		t.Errorf("SYS-04/S56 the seal of an unlock, and what is not whole: %s", got)
	}
	exec(t, owner, "insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result) select 1, 9, 1, 1, 'unlock', 'wrong' from generate_series(1, 5)")
	if got := sends(t, s, till, one(second, 20, 50, goodPIN), offDuty(manager, 21, now)); got != "later ok" {
		t.Errorf("SYS-04/S56 in a pause: %s", got)
	}
	later(t, owner, "6 minutes")
	if err := s.CheckWaitingPINs(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := rows(t, owner, dutiesNow+" where device_seq > 19"); got != "20 right!, 21 -" {
		t.Errorf("SYS-04/S56 after the pause: %s", got)
	}
	exec(t, owner, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$;
		create trigger fail before insert on org.device_event for each row execute function public.fail()`)
	if got := sends(t, s, till, one(pharm, 30, 0, goodPIN)); got != "not_kept" {
		t.Errorf("SYS-04/S60 what the database refuses: %s", got)
	}
	if people, err := revoke(t, s, token, till.Device, "owner-1"); err != nil || strings.Contains(fmt.Sprint(people), "สมมติ ผู้จัดการ") || !strings.Contains(fmt.Sprint(people), "สมมติ เภสัชสอง") {
		t.Errorf("SYS-04/S56 who has to change their PIN, which is not who only left: %v, %v", people, err)
	}
	closeLog()
	files, _ := filepath.Glob(filepath.Join(dir, "*"))
	written, err := os.ReadFile(strings.Join(files, ""))
	kept := string(written) + rows(t, owner, "select coalesce(string_agg(l::text, ' '), '') from platform.audit_log l") + rows(t, owner, "select string_agg(convert_from(body, 'UTF8'), ' ') from org.device_event_other")
	var sent struct{ SealedPin string }
	if err := json.Unmarshal([]byte(all[0]), &sent); err != nil {
		t.Fatal(err)
	}
	if err != nil || !strings.Contains(kept, "could not be kept") || strings.Contains(kept, goodPIN) || strings.Contains(kept, wrongPIN) || strings.Contains(kept, sent.SealedPin[:20]) || strings.Contains(kept, "sealedPin\":\"B") {
		t.Errorf("SYS-04/S60 a PIN or a seal is in what is kept: %v", err)
	}
}

// bothOf is the text of one PIN that approves what and puts somebody on duty, that a device sends as number seq of series A.
func bothOf(t *testing.T, key orgapi.PinKey, device, staff, seq int64, when time.Time, pin, what string) string {
	t.Helper()
	public, err := sealKEM.NewPublicKey(key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	f, fields := SealedFor{Kind: SealDutyApprove, Device: device, Event: eventOf(seq), Seq: &seq, Content: digest(what)}, map[string]any{}
	if err := json.Unmarshal([]byte(unlocked(t, key, device, staff, seq, pin)), &fields); err != nil {
		t.Fatal(err)
	}
	fields["kind"], fields["at"], fields["contentHash"], fields["sealedPin"] = f.Kind, when.Format(time.RFC3339), f.Content, sealed(t, public, f, pin)
	text, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func TestOnePINForADutyAndABill(t *testing.T) {
	s, owner, at, token := pharmacy(t)
	key, till, now := offline(t, s, at[1]).Key, device(t, s, token), time.Now()
	exec(t, owner, `insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, created_by, created_at) select 1, staff, 'in_charge', org.today() - 5, 1, now() - interval '1 day' from unnest(array[2, 9]) staff`)
	one := func(staff, seq int64, pin string) string {
		return bothOf(t, key, till.Device, staff, seq, now.Add(-time.Hour), pin, made)
	}
	ofBill := func(seqs ...int64) string {
		events := []string{}
		for _, seq := range seqs {
			events = append(events, eventOf(seq))
		}
		return strings.ReplaceAll(approvals(t, s, at[1], till.Device, events...), now.Add(-time.Hour).UTC().Format(" 15:04"), "")
	}
	onNow := func(staff int64) (is DutyState) {
		t.Helper()
		if err := dbtest.Read(t, s.db, at[1], func(ctx context.Context, r db.Reader) error {
			all, err := DutiesAt(ctx, r, Use{At: now}, func(int64, string, int64) (bool, error) { return true, nil })
			is = all.Of(staff)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return is
	}
	sent := []string{one(pharm, 1, goodPIN), one(second, 2, wrongPIN), one(helper, 3, goodPIN)}
	for range 2 {
		if got := sends(t, s, till, sent...); got != "ok enter_pin ok" {
			t.Errorf("SYS-04/S74 it hears %s", got)
		}
		if got := rows(t, owner, dutiesNow); got != "1 right, 2 wrong, 3 right no_right" {
			t.Errorf("SYS-04/S74 SYS-04/S76 it holds %s", got)
		}
		if got := rows(t, owner, "select string_agg(concat_ws(' ', staff_id, source, result), ', ' order by id) from "+pinTries); got != "2 approve right, 9 approve wrong, 3 approve right" {
			t.Errorf("SYS-04/S74 one entry of a PIN counts once: %s", got)
		}
	}
	if got := ofBill(1, 2, 3); got != "2 right false made, 9 wrong false made, 3 right false made" {
		t.Errorf("SYS-04/S74 what the bill hears: %s", got)
	}
	if onNow(pharm) != DutyOn || onNow(second) == DutyOn || onNow(helper) == DutyOn {
		t.Errorf("SYS-04/S74 SYS-04/S76 on duty: %v %v %v", onNow(pharm), onNow(second), onNow(helper))
	}

	as := func(seq int64, old, now string) string { return strings.Replace(one(pharm, seq, goodPIN), old, now, 1) }
	moved := []string{as(10, `"seq":10`, `"seq":11`), as(12, hashText(made), hashText(madeOther)), as(13, `"duty_approve"`, `"approve"`), as(14, eventOf(14), eventOf(15)),
		strings.Replace(approved(t, key, till.Device, pharm, 16, goodPIN, made), `"approve"`, `"duty_approve"`, 1)}
	if got := sends(t, s, till, moved...); got != "enter_pin enter_pin enter_pin enter_pin enter_pin" {
		t.Errorf("SYS-04/S75 a seal of something else: %s", got)
	}
	noHash, nobody := as(20, `"contentHash":"`+hashText(made)+`",`, ""), as(21, `,"staffId":2`, "")
	noPIN := fmt.Sprintf(`{"eventId":"%s","series":"A","seq":22,"kind":"duty_approve","at":"%s","staffId":2,"contentHash":"%s"}`, eventOf(22), now.Format(time.RFC3339), hashText(made))
	if got := sends(t, s, till, noHash, nobody, noPIN); got != "kept kept kept" {
		t.Errorf("SYS-04/S75 what is not whole: %s", got)
	}

	// With the one of before that is as many as a pause takes.
	exec(t, owner, "insert into org.pin_attempt (organization_id, staff_id, at_shop_id, device_id, source, result) select 1, 9, 1, 1, 'unlock', 'wrong' from generate_series(1, 4)")
	before := wrongOf(t, owner, second)
	if got := sends(t, s, till, one(second, 30, goodPIN), one(second, 31, wrongPIN)); got != "later later" || ofBill(30, 31) != "9 waiting true made, 9 waiting true made" || onNow(second) != DutyUnknown {
		t.Errorf("SYS-04/S74 in a pause: %s, %s, %v", got, ofBill(30, 31), onNow(second))
	}
	later(t, owner, "6 minutes")
	if err := s.CheckWaitingPINs(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := rows(t, owner, dutiesNow+" where device_seq > 29"); got != "30 right!, 31 wrong!" || ofBill(30, 31) != "9 right true made, 9 wrong true made" || wrongOf(t, owner, second) != before {
		t.Errorf("SYS-04/S74 after the pause: %s, %s", got, ofBill(30, 31))
	}
}

func TestTwoEventsOfOnePINStillCount(t *testing.T) {
	s, owner, at, token := pharmacy(t)
	key, till, now := offline(t, s, at[1]).Key, device(t, s, token), time.Now()
	exec(t, owner, `insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, created_by, created_at) values (1, 2, 'in_charge', org.today() - 5, 1, now() - interval '1 day')`)
	if got := sends(t, s, till, approved(t, key, till.Device, pharm, 1, goodPIN, made), onDuty(t, key, till.Device, pharm, 2, now.Add(-time.Hour), goodPIN)); got != "ok ok" {
		t.Errorf("SYS-04/S77 it hears %s", got)
	}
	if got := approvals(t, s, at[1], till.Device, eventOf(1), eventOf(2)); got != "2 right false made 03:00" {
		t.Errorf("SYS-04/S77 only the approval approves: %s", got)
	}
	if got := rows(t, owner, dutiesNow); got != "1 right, 2 right" {
		t.Errorf("SYS-04/S77 it holds %s", got)
	}
	if err := dbtest.Read(t, s.db, at[1], func(ctx context.Context, r db.Reader) error {
		all, err := DutiesAt(ctx, r, Use{At: now}, func(int64, string, int64) (bool, error) { return true, nil })
		if len(all) != 1 || all.Of(pharm) != DutyOn {
			t.Errorf("SYS-04/S77 on duty: %v", all)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestWhoIsOnDuty(t *testing.T) {
	s, owner, at, token := pharmacy(t)
	a, b := device(t, s, token).Device, device(t, s, signIn(t, s, "", form1(added("หลังร้าน")))).Device
	n := 0
	// says keeps what a device said so many minutes ago. how: of a duty, its result and why it does not count, with ! for a pause.
	says := func(device, staff, seq int64, series, kind string, ago float64, how string) {
		n++
		result, why, _ := strings.Cut(how, " ")
		result, inPause := strings.CutSuffix(result, "!")
		waits := result == "waiting"
		exec(t, owner, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, checked_at, pin_key_id, sealed_pin, duty_why)
			select 1, %d, gen_random_uuid(), '%s', %d, '%s', now() - interval '%f minutes', %d, sha256('%d'), nullif('%s', ''), %t, case when %t or '%[8]s' = '' then null else now() end, case when %[10]t then gen_random_uuid() end, case when %[10]t then 'x'::bytea end, nullif('%[11]s', '')`,
			device, series, seq, kind, ago, staff, n, result, inPause, waits, why))
	}
	missing := map[string]bool{} // device and series
	var bill Use                 // what is asked about, but for its time
	who := func(shop db.Actor, ago float64, people ...int64) string {
		t.Helper()
		bill.At = time.Now().Add(-time.Duration(ago * float64(time.Minute)))
		out, text := Duties{}, []string{}
		if err := dbtest.Read(t, s.db, shop, func(ctx context.Context, r db.Reader) (err error) {
			out, err = DutiesAt(ctx, r, bill, func(device int64, series string, after int64) (bool, error) {
				return !missing[fmt.Sprint(device, series, after)], nil
			})
			return err
		}); err != nil {
			t.Fatal(err)
		}
		name := map[DutyState]string{DutyUnknown: "?", DutyOn: "on", DutyOff: "off"}
		for _, d := range out {
			text = append(text, fmt.Sprint(map[int64]string{a: "a", b: "b"}[d.Device], d.Staff, name[d.Is]))
		}
		for _, id := range people {
			text = append(text, fmt.Sprint(id, "=", name[out.Of(id)]))
		}
		return strings.Join(text, " ")
	}
	is := func(name, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s: %s, want %s", name, got, want)
		}
	}
	forget := func() {
		exec(t, owner, "alter table org.device_event disable trigger user; delete from org.device_event; alter table org.device_event enable trigger user")
	}

	story := []func(){
		func() { says(a, pharm, 1, "A", "duty", 60, "right") }, func() { says(b, pharm, 1, "B", "duty", 50, "right") }, func() { says(a, second, 2, "A", "duty", 40, "right") },
		func() { says(a, pharm, 3, "A", "off_duty", 30, "") }, func() { says(b, pharm, 2, "B", "off_duty", 10, "") },
	}
	for name, order := range map[string][]int{"in order": {0, 1, 2, 3, 4}, "backwards": {4, 3, 2, 1, 0}, "mixed": {3, 0, 4, 2, 1}} {
		forget()
		for _, i := range order {
			story[i]()
		}
		is("SYS-04/S58 SYS-04/S59 before anything "+name, who(at[1], 65, pharm), "2=?")
		is("SYS-04/S58 on two devices "+name, who(at[1], 45, pharm, second), "a2on b2on 2=on 9=?")
		is("SYS-04/S58 off on one of them "+name, who(at[1], 20, pharm, second), "a2off a9on b2on 2=on 9=on")
		is("SYS-04/S58 off on both "+name, who(at[1], 0, pharm, second), "a2off a9on b2off 2=off 9=on")
	}
	missing[fmt.Sprint(b, "B", 1)], missing[fmt.Sprint(a, "A", 2)] = true, true
	is("SYS-04/S59 something after it did not come", who(at[1], 20, pharm, second), "a2off a9? b2? 2=? 9=?")
	is("SYS-04/S59 on somewhere else for sure", who(at[1], 45, pharm), "a2on b2? 2=on")
	clear(missing)
	is("SYS-04/S58 another shop", who(at[3], 0, pharm), "2=?")
	exec(t, owner, fmt.Sprintf("update org.device set revoked_at = now() - interval '15 minutes', revoked_by = 1 where id = %d", a))
	is("SYS-04/S58 the device before it was revoked", who(at[1], 20, second), "a2off a9on b2on 9=on")
	is("SYS-04/S58 the device after it was revoked", who(at[1], 12, second), "a2off a9off b2on 9=off")

	forget()
	says(b, pharm, 5, "A", "duty", 20, "right")
	says(b, pharm, 6, "A", "off_duty", 25, "") // the clock was set back
	is("SYS-04/S58 the number goes before the clock", who(at[1], 0, pharm), "b2off 2=off")
	says(b, pharm, 1, "C", "duty", 5, "right")
	is("SYS-04/S58 a newer series", who(at[1], 0, pharm), "b2on 2=on")
	forget()
	says(b, pharm, 5, "A", "duty", 20, "right")
	says(b, pharm, 6, "A", "off_duty", -60, "") // the clock was ahead, and somebody set it right
	says(b, second, 3, "A", "off_duty", 30, "")
	says(b, second, 4, "A", "duty", -60, "right")
	says(b, second, 9, "A", "off_duty", 15, "")
	says(b, second, 1, "C", "duty", 5, "right") // of another series: by the clock, after what this one has
	says(a, pharm, 9, "A", "off_duty", 5, "")   // of another device
	bill = Use{Device: b, Series: new("A"), Seq: 7}
	is("SYS-04/S58 the number of the bill goes before the clock", who(at[1], 0, pharm, second), "a2off b2off b9on 2=off 9=on")
	bill.Seq = 6
	is("SYS-04/S58 a bill before they left", who(at[1], 0, pharm), "a2off b2on b9on 2=on")
	bill = Use{}
	for how, want := range map[string]string{"right": "on", "wrong": "off", "old": "off", "unknown": "?", "waiting!": "?", "right!": "?", "wrong!": "?", "old!": "?", "right not_in_charge": "off", "right no_right": "off", "unknown not_here": "?", "right unknown": "?"} {
		forget()
		says(b, pharm, 1, "A", "duty", 20, how)
		is("SYS-04/S59 "+how, who(at[1], 0, pharm), "b2"+want+" 2="+want)
	}
}
