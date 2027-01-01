package sale

import (
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Product 1 is a made-up dangerous drug and 2 is a soap. 3 and 4 are pharmacists, and 5 an assistant. 3 was in charge until 30 hours ago, and 4 is since 60 days.
const pharmacy = `update catalog.product set kind = 'drug', legal_class = 'dangerous' where id = 1; update org.device set created_at = '2026-01-01Z';
	insert into org.staff (organization_id, name, license_no, created_at, updated_at) values (1, 'สมมติ เภสัชสาม', 'สมมติ 3', '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ เภสัชสี่', 'สมมติ 4', '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ ผู้ช่วย', null, '2026-01-01Z', '2026-01-01Z');
	insert into org.staff_shop (shop_id, staff_id, role, updated_at) values (1, 3, 'pharmacist', '2026-01-01Z'), (1, 4, 'pharmacist', '2026-01-01Z'), (1, 5, 'assistant', '2026-01-01Z');
	insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, created_by, created_at) values (1, 3, 'in_charge', org.today() - 60, 1, now() - interval '60 days'), (1, 4, 'in_charge', org.today() - 60, 1, now() - interval '60 days');
	insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, created_by, created_at, replaces_id, is_cancelled, reason) values (1, 3, 'in_charge', org.today() - 60, 1, now() - interval '30 hours', 1, true, 'made up')`

// tills are devices 1 and 2 of a shop, whose clocks go together.
type tills struct {
	day
	seqs [3]int
	name [3]string
}

func newTills(t *testing.T) *tills {
	t.Helper()
	d := &tills{day: day{shop: setup(t)}}
	d.receive(t, 1, 2, 500, new("2099-12-31"), nil)
	d.run(t, pharmacy)
	return d
}

func (d *tills) begin(t *testing.T) {
	t.Helper()
	d.run(t, `truncate org.device_event, org.device_event_other, sale.sale_sent, sale.shift_event, sale.bill_series cascade;
		alter table org.device disable trigger user; update org.device set revoked_at = null, revoked_by = null; alter table org.device enable trigger user;
		insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_by, created_at) select 1, n, 1, case n when 1 then 'A' else 'B' end, gen_random_uuid(), 'made up', 1, '2026-01-01Z' from generate_series(1, 2) n`)
	d.seqs, d.name, d.at = [3]int{}, [3]string{"", "A", "B"}, time.Now().Add(-20*time.Hour)
}

// does takes one step after another, 10 minutes apart or as many as it has before a colon, on device 1, or on 2 after an @. It gives for each bill what the queue says of the duty:
// - nothing, none NoPharmacist, ? DutyUnproven. on4 is a duty of 4 whose PIN is right (/wrong, and /right/paused), left4 its end, b a bill with the drug and soap one without,
// lock something of the screen, later the same after all bills, ahead a duty of 4 that came before its time, shift, gap a number of which nothing came, broken one that nobody could read, clash an off_duty with the number of what came before it, series another series, and revoked the end of the device.
func (d *tills) does(t *testing.T, steps string) string {
	t.Helper()
	var said []string
	for step := range strings.FieldsSeq(steps) {
		minutes := 10
		if wait, rest, isSaid := strings.Cut(step, ":"); isSaid {
			minutes, _ = strconv.Atoi(wait)
			step = rest
		}
		step, _, isSecond := strings.Cut(step, "@")
		on := map[bool]int{false: 1, true: 2}[isSecond]
		d.at = d.at.Add(time.Duration(minutes) * time.Minute)
		d.seqs[on]++
		seq, at := d.seqs[on], d.at.Format(time.RFC3339)
		what, pin, _ := strings.Cut(step, "/")
		kind := strings.TrimRight(what, "0123456789")
		staff := strings.TrimPrefix(what, kind)
		event := func(kind, staff, pin string) {
			pin, _, inPause := strings.Cut(pin, "/")
			d.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, created_at)
				values (1, %d, gen_random_uuid(), '%s', %d, '%s', '%[5]s', %s, sha256('x'), nullif('%s', ''), %t, greatest('%[5]s', now() - interval '20 hours'))`, on, d.name[on], seq, kind, at, staff, pin, inPause))
		}
		switch kind {
		case "on":
			if pin == "" {
				pin = "right"
			}
			event("duty", staff, pin)
		case "left":
			event("off_duty", staff, "")
		case "lock":
			event("lock", "null", "")
		case "later": // long after the bills here
			at = d.at.Add(18 * time.Hour).Format(time.RFC3339)
			event("lock", "null", "")
		case "ahead":
			event("duty", "4", "right")
			d.run(t, "alter table org.device_event disable trigger user; update org.device_event set created_at = happened_at - interval '6 minutes'; alter table org.device_event enable trigger user")
		case "shift":
			d.run(t, fmt.Sprintf(`insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, series, device_seq, kind, amount, removed, reason, pieces, shown_expected, shown_cash, happened_at)
				select 1, %d, 'x', gen_random_uuid(), gen_random_uuid(), '%s', %d, 'open', 0, null, null, null, null, null, '%s'`, on, d.name[on], seq, at))
		case "broken":
			d.run(t, fmt.Sprintf(`insert into org.device_event_other (shop_id, device_id, why, content, body) values (1, %d, 'unreadable', sha256('%d'), '{"series":"%s","seq":%[2]d}')`, on, seq, d.name[on]))
		case "clash":
			d.seqs[on]--
			d.run(t, fmt.Sprintf(`insert into org.device_event_other (shop_id, device_id, why, content, body) values (1, %d, 'other_content', sha256('%d'), '{"series":"%s","seq":%[2]d,"kind":"off_duty"}')`, on, seq-1, d.name[on]))
		case "gap":
		case "series":
			d.name[on], d.seqs[on] = d.name[on]+"2", 0
			d.run(t, fmt.Sprintf("insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_by, created_at) values (1, %d, 2, '%s', gen_random_uuid(), 'made up', 1, '%s')", on, d.name[on], at))
		case "revoked":
			d.run(t, fmt.Sprintf("update org.device set revoked_at = '%s', revoked_by = 1 where id = %d", at, on))
		case "b", "soap":
			d.sale(t, on, SoldWith{}, "", d.name[on], strconv.Itoa(seq), kind == "b")
			said = append(said, d.duty(t))
		default:
			t.Fatalf("no such step: %s", step)
		}
	}
	return strings.Join(said, " ")
}

func (d *tills) sale(t *testing.T, on int, with SoldWith, clock, series, seq string, hasDrug bool) string {
	t.Helper()
	d.bills++
	b := bill(d.bills, soaps(1, 1000))
	if hasDrug {
		b = bill(d.bills, soaps(1, 1000), pieces(1, 1))
	}
	b.SoldAt = d.at.Format(time.RFC3339)
	is, err := d.Send(t.Context(), db.Actor{Shop: 1, Device: int64(on)}, event(d.bills), series, seq, with, clock, []byte(body(b)))
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprint(is.Result, " ", is.Checks)
}

// duty is what the queue says of the last bill.
func (d *tills) duty(t *testing.T) string {
	t.Helper()
	got := d.rows(t, fmt.Sprintf("select coalesce(string_agg(c.why || case when c.line_id is null then '' else ' of a line' end, '+' order by c.id), '-') from sale.sale s join sale.sale_check c on c.sale_id = s.id where s.event_id = '%s' and c.why in ('%s')",
		event(d.bills), strings.Join(byDuty, "', '")))
	return strings.NewReplacer(NoPharmacist, "none", DutyUnproven, "?", PharmacistNotOnDuty, "not them", PharmacistDutyUnknown, "them?").Replace(got)
}

func TestABillNeedsAPharmacistOnDuty(t *testing.T) {
	d := newTills(t)
	for _, c := range []struct{ scenario, steps, want string }{
		{"SYS-04/S61 nobody, and all came", "revoked@2 lock b soap b", "none - none"},
		{"SYS-04/S61 only a soap", "gap soap", "-"},
		{"SYS-04/S62 all day", "on4 b lock b shift soap b left4 b", "- - - - ?"},
		{"SYS-04/S62 until somebody leaves", "revoked@2 on4 b 600:b left4 b on4 b", "- - none -"},
		{"SYS-04/S62 another device says nothing", "on4@2 gap@2 on4 b", "-"},
		{"SYS-04/S64 something did not come", "on4 b gap b", "- ?"},
		{"SYS-04/S64 nobody could read it", "on4 broken b", "?"},
		{"SYS-04/S64 before the duty", "gap on4 b", "-"},
		{"SYS-04/S64 they were away before", "revoked@2 gap lock b", "?"},
		{"SYS-04/S65 the device was cleared", "revoked@2 on4 b series b on4 b", "- ? -"},
		{"SYS-04/S65 something of the series before did not come", "revoked@2 gap series b", "?"},
		{"SYS-04/S65 nor when it told more since", "revoked@2 gap series lock b", "?"},
		{"SYS-04/S65 on duty in the new one", "revoked@2 gap series on4 b left4 b", "- none"},
		{"SYS-04/S66 the series before of the other one", "gap@2 series@2 later@2 lock b", "?"},
		{"SYS-04/S66 which told more before the sale", "gap@2 series@2 lock@2 later@2 lock b", "?"},
		{"SYS-04/S66 which got another after the sale", "gap@2 lock 60:series@2 later@2 -30:b", "?"},
		{"SYS-04/S66 whoever left it in the new one", "gap@2 series@2 on4@2 left4@2 later@2 lock b", "none"},
		{"SYS-04/S67 an end of the duty that was only kept", "on4 lock clash b on4 b", "? -"},
		{"SYS-04/S67 with the number of the duty", "on4 clash b", "?"},
		{"SYS-04/S66 on the other one, which told nothing since", "on4@2 lock@2 lock b", "?"},
		{"SYS-04/S66 on the other one, which told more since", "on4@2 lock later@2 b", "-"},
		{"SYS-04/S66 they left it", "on4@2 left4@2 lock later@2 b", "none"},
		{"SYS-04/S66 something of it did not come", "on4@2 gap@2 later@2 b", "?"},
		{"SYS-04/S66 nor before the first that it told", "gap@2 later@2 b", "?"},
		{"SYS-04/S66 it was cleared", "on4@2 series@2 later@2 b", "?"},
		{"SYS-04/S66 its clock was ahead", "ahead@2 later@2 b", "?"},
		{"SYS-04/S66 nobody was on duty on it", "later@2 lock b", "none"},
		{"SYS-04/S66 it knows nothing, and nobody is on duty here", "lock b", "?"},
		{"SYS-04/S66 the other one was revoked", "on4@2 revoked@2 lock b", "none"},
		{"SYS-04/S68 no longer in charge", "revoked@2 on3 b", "none"},
		{"SYS-04/S68 nobody who may", "revoked@2 on5 b", "none"},
		{"SYS-04/S69 a wrong PIN", "revoked@2 on4/wrong b on4/old b", "none none"},
		{"SYS-04/S69 nobody can tell of the PIN", "revoked@2 on4/unknown b on4/right/paused b on4/wrong/paused b on4/old/paused b", "? ? ? ?"},
	} {
		d.begin(t)
		equal(t, c.scenario+": "+c.steps, d.does(t, c.steps), c.want)
	}
	d.begin(t)
	d.at = time.Now().Add(-6 * 24 * time.Hour)
	equal(t, "SYS-04/S62 nobody ended it for days", d.does(t, "on4 b 5000:b lock b"), "- - -")
	d.begin(t)
	d.at = time.Now().Add(-48 * time.Hour)
	equal(t, "SYS-04/S65 somebody else was in charge too", d.does(t, "revoked@2 gap series on4 left4 b"), "?")
	d.begin(t)
	d.run(t, "update org.device set created_at = now() where id = 1")
	equal(t, "SYS-04/S64 the device was added after the sale by its clock", d.does(t, "revoked@2 gap lock b"), "?")
}

// event is a duty of 4, or its end, as number seq of device 1 at a time.
func (d *tills) event(t *testing.T, kind string, seq int, at time.Time, result string) {
	t.Helper()
	d.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result) values (1, 1, gen_random_uuid(), 'A', %d, '%s', '%s', 4, sha256('x'), nullif('%s', ''))`,
		seq, kind, at.Format(time.RFC3339), result))
}

func TestWhatDecidesOnDuty(t *testing.T) {
	d := newTills(t)
	d.run(t, "alter table org.device disable trigger user; update org.device set revoked_at = '2026-02-01Z', revoked_by = 1 where id = 2")
	bill := func(seq string) string { d.sale(t, 1, SoldWith{}, "", "A", seq, true); return d.duty(t) }
	fresh := func() {
		d.begin(t)
		d.run(t, "update org.device set revoked_at = '2026-02-01Z', revoked_by = 1 where id = 2")
	}
	hours := func(n float64) time.Time { return d.at.Add(time.Duration(n * float64(time.Hour))) }

	fresh()
	d.event(t, "duty", 2, hours(-1), "right")
	equal(t, "SYS-04/S63 on duty by the clock, and not by the number", bill("1"), "none")
	fresh()
	d.event(t, "duty", 1, hours(1), "right")
	d.event(t, "off_duty", 3, hours(-1), "")
	equal(t, "SYS-04/S63 away by the clock, and not by the number", bill("2"), "-")

	now := time.Now().Format(time.RFC3339)
	for what, c := range map[string]struct{ clock, series, seq, want string }{
		"all of it": {now, "A", "2", "-"}, "no number": {now, "A", "x", "?"}, "no series": {now, "", "2", "?"}, "a series that nobody gave": {now, "Z", "2", "?"}, "a number that is used": {now, "A", "9", "?"},
		"another clock": {"2020-01-01T00:00:00Z", "A", "2", "?"},
	} {
		fresh()
		d.event(t, "duty", 1, hours(-1), "right")
		if c.seq == "9" {
			d.sale(t, 1, SoldWith{}, "", "A", "9", false)
		}
		d.sale(t, 1, SoldWith{}, c.clock, c.series, c.seq, true)
		equal(t, "SYS-04/S67 "+what, d.duty(t), c.want)
	}

	for _, steps := range []string{"on4 left4", "on4 lock", "on4 shift"} {
		fresh()
		d.does(t, steps)
		equal(t, "SYS-04/S67 the number of something else: "+steps, bill("2"), "?")
	}
	fresh()
	d.event(t, "duty", 1, hours(-1), "right")
	d.sale(t, 1, SoldWith{Epoch: "made up", SetAt: time.Now().Add(time.Minute).Format(time.RFC3339)}, "", "A", "2", true)
	equal(t, "SYS-04/S67 a database of before", d.duty(t), "?")

	posts := func(sql string) {
		fresh()
		d.run(t, "truncate org.pharmacist_post; insert into org.pharmacist_post (shop_id, id, staff_id, type, starts_on, created_by, created_at) overriding system value values "+
			strings.NewReplacer("SALE", "'"+d.at.Format(time.RFC3339)+"'::timestamptz", "DAY", "('"+d.at.Format(time.RFC3339)+"'::timestamptz at time zone 'Asia/Bangkok')::date").Replace(sql))
		d.event(t, "duty", 1, hours(-1), "right")
	}
	const ends = `; insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, ends_on, created_by, created_at, replaces_id, is_cancelled, reason) values (1, 4, 'in_charge', DAY - 9, `
	for _, c := range []struct{ what, sql, want string }{
		{"in charge", "(1, 901, 4, 'in_charge', DAY, 1, SALE - interval '1 day')", "-"},
		{"saved a moment later", "(1, 902, 4, 'in_charge', DAY, 1, SALE + interval '4 minutes')", "-"},
		{"saved after the sale", "(1, 903, 4, 'in_charge', DAY - 9, 1, SALE + interval '6 minutes')", "none"},
		{"changed after the sale", "(1, 904, 4, 'in_charge', DAY - 9, 1, SALE - interval '1 day')" + ends + "DAY - 1, 1, SALE + interval '1 minute', 904, false, 'made up')", "-"},
		{"cancelled after the sale", "(1, 905, 4, 'in_charge', DAY - 9, 1, SALE - interval '1 day')" + ends + "null, 1, SALE + interval '1 minute', 905, true, 'made up')", "-"},
		{"cancelled while on duty", "(1, 906, 4, 'in_charge', DAY - 9, 1, SALE - interval '1 day')" + ends + "null, 1, SALE - interval '1 minute', 906, true, 'made up')", "none"},
		{"over since yesterday", "(1, 907, 4, 'in_charge', DAY - 9, 1, SALE - interval '1 day')" + ends + "DAY - 1, 1, SALE - interval '9 hours', 907, false, 'made up')", "none"},
	} {
		posts(c.sql)
		equal(t, "SYS-04/S68 "+c.what, bill("2"), c.want)
	}
	for _, c := range []struct{ what, sql, want string }{
		{"saved again since", "update org.staff set updated_at = now() where id = 4", "?"},
		{"closed before", "update org.staff set updated_at = '2026-01-01Z', active = false where id = 4", "none"},
	} {
		posts("(1, 908, 4, 'in_charge', DAY, 1, SALE - interval '1 day')")
		d.run(t, "alter table org.staff disable trigger user; "+c.sql)
		equal(t, "SYS-04/S68 the person was "+c.what, bill("2"), c.want)
	}
}

func TestTheDutyIsOnlyForWhatNeedsIt(t *testing.T) {
	d, at := newTills(t), &meanwhile{}
	d.traced(t, at)
	asked := func(sql string, hasDrug bool) (bool, string) {
		d.begin(t)
		d.run(t, sql)
		*at = meanwhile{"DutiesAt", func() {}}
		d.sale(t, 1, SoldWith{}, "", "A", "1", hasDrug)
		return at.do == nil, d.duty(t)
	}
	for _, c := range []struct {
		what, sql string
		hasDrug   bool
		want      string
	}{
		{"a soap", "select 1", false, "false -"},
		{"a dangerous drug", "select 1", true, "true ?"},
		{"a specially controlled drug", "insert into drugref.legal_class (code, name_th, rank) values ('special', 'สมมติ', 98) on conflict do nothing; update catalog.product set legal_class = 'special' where id = 1", true, "true ?"},
		{"nobody is sure", "update catalog.product set needs_pharmacist = true, legal_class = 'general' where id = 1", true, "true ?"},
		{"a general drug", "update catalog.product set needs_pharmacist = false where id = 1", true, "false -"},
		{"nobody knows what it was", "update catalog.product set updated_at = now(), legal_class = 'dangerous' where id = 1", true, "false -"},
	} {
		is, said := asked(c.sql, c.hasDrug)
		equal(t, "SYS-04/S61 "+c.what, fmt.Sprint(is, " ", said), c.want)
	}
	equal(t, "SYS-04/S61 which another reason says", d.rows(t, "select count(*) from sale.sale_check c join sale.sale s on s.id = c.sale_id where c.why = 'product_changed' and s.event_id = '"+event(d.bills)+"'"), "1")
}

func TestADeviceHearsNothingOfTheDuty(t *testing.T) {
	d := newTills(t)
	heard := map[string]bool{}
	for _, steps := range []string{"revoked@2 on4", "revoked@2 lock", "revoked@2 on4/wrong", "revoked@2 on4/unknown", "on4/right/paused", "on4/wrong/paused", "lock"} {
		d.begin(t)
		d.does(t, steps)
		first := d.sale(t, 1, SoldWith{}, "", "A", "2", true)
		was := d.duty(t)
		d.run(t, "delete from sale.sale_sent where event_id is null")
		d.bills--
		again := d.sale(t, 1, SoldWith{}, "", "A", "2", true)
		heard[first+", "+again] = true
		equal(t, "SYS-04/S69 the reason stays, "+steps, d.duty(t), was)
	}
	if len(heard) != 1 {
		t.Errorf("SYS-04/S69 the device hears %v", heard)
	}
}

func TestADutyComesWhileABillIsRecorded(t *testing.T) {
	d, at := newTills(t), &meanwhile{}
	d.traced(t, at)
	for _, c := range []struct{ before, comes, first string }{{"revoked@2 lock", "on4", "-"}, {"revoked@2 on4", "left4", "none"}} {
		for _, name := range []string{"LockDevice", "IsNumberGood", "DutiesAt", "EventsBetween", "LacksNumbers", "PeopleAt", "InChargeAt", "DevicesAt", "SentBefore"} {
			d.begin(t)
			d.does(t, c.before)
			*at = meanwhile{name, func() { d.does(t, c.comes) }}
			d.sale(t, 1, SoldWith{}, "", "A", strconv.Itoa(d.seqs[1]+2), true)
			if got := d.duty(t); got != c.first && got != "?" {
				t.Errorf("SYS-04/S70 %q, and then %s before %s: %s", c.before, c.comes, name, got)
			}
		}
	}

	d.begin(t)
	equal(t, "SYS-04/S70 before it came", d.does(t, "on4 gap b"), "?")
	last := d.bills
	d.seqs[1] = 1
	d.does(t, "0:lock")
	d.seqs[1] = 3
	equal(t, "SYS-04/S70 the next one after it came", d.does(t, "b"), "-")
	d.bills, last = last, d.bills
	equal(t, "SYS-04/S70 and the one of before stays", d.duty(t), "?")
	d.bills = last

	d.begin(t)
	d.does(t, "on4")
	d.run(t, "alter table org.pharmacist_post rename to away")
	said := d.sale(t, 1, SoldWith{}, "", "A", "2", true)
	d.run(t, "alter table org.away rename to pharmacist_post")
	equal(t, "SYS-04/S70 the database fails", d.duty(t)+" "+strings.Fields(said)[0], "? recorded")
}

// The whole way of a bill that is right: what the terminal says, the PIN, the duty and the queue.
func TestABillOfADrugThatIsRightWaitsForNobody(t *testing.T) {
	d := newTills(t)
	d.receive(t, 2, 1, 500, new("2099-12-31"), nil)
	d.run(t, regulated+`; insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-90004', 'Madeup D', 'สมมติ', 1); update stock.lot set created_at = '2026-01-01Z';
		alter table org.staff_shop disable trigger user; insert into org.staff_shop (shop_id, staff_id, role, updated_at) values (1, 5, 'assistant', '2026-01-01Z') on conflict do nothing; alter table org.staff_shop enable trigger user;`+has("ING-90004"))
	for _, c := range []struct {
		what, class, steps string
		seller             int64
		gates              []int
		asked              string
		isApproved         bool
		change             func(*Bill)
		want               string
	}{
		{"BIL-01/S204 a dangerous drug that the pharmacist on duty sells", "dangerous", "on4", 4, claimable, allAsked, false, nil, ""},
		{"BIL-01/S203 BIL-01/S204 and nobody was asked", "dangerous", "on4", 4, claimable, noneAsked, false, nil, ""},
		{"BIL-01/S204 an assistant sells it, and the pharmacist gave the PIN", "dangerous", "on4", 5, claimable, someAsked, true, nil, ""},
		{"BIL-01/S204 a general drug with nobody on duty", "general", "", 5, []int{6, 7, 8, 25}, allAsked, false, nil, ""},
		{"BIL-01/S203 a general drug, and nobody was asked", "general", "", 5, []int{6, 7, 8, 25}, noneAsked, false, nil, ""},
		{"BIL-01/S204 nobody approved it", "dangerous", "on4", 5, claimable, allAsked, false, nil, "needs_pharmacist"},
		{"BIL-01/S204 nobody is on duty", "dangerous", "revoked@2 lock", 4, claimable, allAsked, false, nil, "no_pharmacist_on_duty"},
		{"BIL-01/S204 another price", "general", "", 5, []int{6, 7, 8, 25}, allAsked, false, func(b *Bill) { b.Lines[0].Normal = new(int64(1)) }, "line_total_other"},
		{"BIL-01/S204 nobody said what it is", "", "on4", 4, claimable, allAsked, false, nil, "legal_class_unknown not_confirmed drug_rules_unchecked"},
	} {
		d.begin(t)
		d.run(t, "update catalog.product set legal_class = nullif('"+c.class+"', ''), needs_pharmacist = '"+c.class+"' = '', updated_at = '2026-01-01Z' where id = 1")
		d.does(t, c.steps)
		d.seqs[1]++
		d.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result) values (1, 1, gen_random_uuid(), 'A', %d, 'unlock', '%s', %d, sha256('x'), 'right')`,
			d.seqs[1], d.at.Add(time.Minute).Format(time.RFC3339), c.seller))
		d.at = d.at.Add(2 * time.Minute)
		d.bills++
		b := with(bill(d.bills, box()), func(b *Bill) {
			b.No, b.SoldAt, b.Seller, b.Approvals, b.Checked = fmt.Sprintf("RX-2569-12-A-%06d", d.bills), d.at.Format(time.RFC3339), &c.seller, []Approval{}, &Checked{[]*CheckedLine{{c.gates, 1}}, c.asked}
			if c.change != nil {
				c.change(b)
			}
		})
		if c.isApproved {
			of := asSeen(event(d.bills), b, 4, ofControlled)
			d.entered(t, d.bills, 4, b.SoldAt, "right", false, body(of))
			b.Approvals = of.with(d.bills)
		}
		is, err := d.Send(t.Context(), db.Actor{Shop: 1, Device: 1}, event(d.bills), "A", strconv.Itoa(d.seqs[1]+1), SoldWith{}, "", []byte(body(b)))
		if err != nil {
			t.Fatal(err)
		}
		equal(t, c.what, d.rows(t, fmt.Sprintf("select coalesce(string_agg(c.why, ' ' order by c.id), '') from sale.sale s left join sale.sale_check c on c.sale_id = s.id where s.event_id = '%s'", event(d.bills))), c.want)
		equal(t, c.what+", as the device hears", fmt.Sprint(is.Result, is.Checks == 0), fmt.Sprint("recorded", c.want == "" || c.want == NoPharmacist)) // which is not told of the duty
	}
}

// A bill with the drug when 4 is on duty, and mostly 6, who is in charge too, confirmed or sold it. onePIN: of 4, who is on duty only since that.
func TestWhoConfirmedWasOnDuty(t *testing.T) {
	d := newTills(t)
	d.run(t, `insert into org.staff (organization_id, name, license_no, created_at, updated_at) values (1, 'สมมติ เภสัชหก', 'สมมติ 6', '2026-01-01Z', '2026-01-01Z'); insert into org.staff_shop (shop_id, staff_id, role, updated_at) values (1, 6, 'pharmacist', '2026-01-01Z');
		insert into org.pharmacist_post (shop_id, staff_id, type, starts_on, created_by, created_at) values (1, 6, 'in_charge', org.today() - 60, 1, now() - interval '60 days')`)
	send := func(b Bill) string {
		t.Helper()
		is, err := d.Send(t.Context(), db.Actor{Shop: 1, Device: 1}, event(d.bills), "A", strconv.Itoa(d.seqs[1]), SoldWith{}, "", []byte(body(b)))
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprint(is.Result, " ", is.Checks)
	}
	// sells gives the bill too. by 0: nobody confirmed it, and with the kind "old" its device cannot say so. pin: of which kind that event is.
	sells := func(class, steps string, seller, by int64, kind, pin string, gates ...int) (Bill, string) {
		t.Helper()
		d.begin(t)
		d.run(t, "update catalog.product set legal_class = '"+class+"', updated_at = '2026-01-01Z' where id = 1")
		d.does(t, steps)
		d.bills++
		d.at = d.at.Add(2 * time.Minute)
		b := with(bill(d.bills, soaps(1, 1000), pieces(1, 1)), func(b *Bill) { b.SoldAt, b.Seller, b.Approvals = d.at.Format(time.RFC3339), &seller, []Approval{} })
		if kind == "old" {
			b.Approvals = nil
		}
		if by != 0 {
			d.seqs[1]++
			of := asSeen(event(d.bills), b, by, gates...)
			d.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, approved_hash) values (1, 1, '%s', 'A', %d, '%s', '%s', %d, sha256('x'), '%s', sha256(convert_to('%s', 'UTF8')))`,
				pinEvent(d.bills), d.seqs[1], kind, b.SoldAt, by, pin, body(of)))
			b.Approvals = of.with(d.bills)
		}
		d.seqs[1]++
		return b, send(b)
	}
	for _, c := range []struct {
		what, steps string
		seller, by  int64
		kind        string
		gates       []int
		want        string
	}{
		{"BIL-01/S280 one PIN for the bill and the duty", "revoked@2 lock", 5, 4, "duty_approve", []int{4}, "-"},
		{"BIL-01/S280 one PIN when the other device says nothing", "gap@2", 5, 4, "duty_approve", []int{4, 7}, "-"},
		{"BIL-01/S280 on duty before", "on4 b", 5, 4, "approve", []int{4}, "-"},
		{"BIL-01/S280 two on duty", "on4 on6", 5, 6, "approve", []int{4}, "-"},
		{"BIL-01/S280 on another device", "on4 on6@2 later@2", 5, 6, "approve", []int{4}, "-"},
		{"BIL-01/S280 they sell it", "on4", 4, 0, "", nil, "-"},
		{"BIL-01/S281 who never was", "revoked@2 on4", 5, 6, "approve", []int{4}, "not them"},
		{"BIL-01/S281 who left before the sale", "revoked@2 on4 on6 left6", 5, 6, "approve", []int{4}, "not them"},
		{"BIL-01/S281 who is not in charge any more", "on4 on3", 5, 3, "approve", []int{4}, "not them"},
		{"BIL-01/S281 gate 6", "revoked@2 on4", 4, 6, "approve", []int{6}, "not them"},
		{"BIL-01/S281 gate 7", "revoked@2 on4", 4, 6, "approve", []int{7}, "not them"},
		{"BIL-01/S281 gate 8, and a discount", "revoked@2 on4", 4, 6, "approve", []int{8, 15}, "not them"},
		{"BIL-01/S281 who sold it", "revoked@2 on4", 6, 0, "", nil, "not them"},
		{"BIL-01/S281 who sold it, and confirmed only gate 7", "revoked@2 on4", 6, 4, "approve", []int{7}, "not them"},
		{"BIL-01/S282 who left here, and the other device says nothing", "on4 on6 left6", 5, 6, "approve", []int{4}, "them?"},
		{"BIL-01/S282 the other device says nothing", "on4", 5, 6, "approve", []int{4}, "them?"},
		{"BIL-01/S282 their PIN for the duty", "on4 on6/unknown", 5, 6, "approve", []int{4}, "them?"},
		{"BIL-01/S283 only a discount", "revoked@2 on4", 4, 6, "approve", []int{15}, "-"},
		{"BIL-01/S283 who may not hand over sells it", "revoked@2 on4", 5, 0, "", nil, "-"},
		{"BIL-01/S283 who sold it with an older program", "revoked@2 on4", 6, 0, "old", nil, "-"},
		{"BIL-01/S284 nobody is", "revoked@2 lock", 5, 6, "approve", []int{4}, "none"},
		{"BIL-01/S284 nobody can tell", "lock", 5, 6, "approve", []int{4}, "?"},
	} {
		sells("dangerous", c.steps, c.seller, c.by, c.kind, "right", c.gates...)
		equal(t, c.what, d.duty(t), c.want)
	}
	sells("general", "revoked@2 on4", 5, 6, "approve", "right", 7)
	equal(t, "BIL-01/S283 a general drug", d.duty(t), "-")
	sells("dangerous", "revoked@2 lock", 5, 4, "duty_approve", "wrong", 4)
	equal(t, "BIL-01/S284 one PIN that was wrong", d.duty(t), "none")

	_, right := sells("dangerous", "revoked@2 on4 on6", 5, 6, "approve", "right", 4)
	_, away := sells("dangerous", "revoked@2 on4", 5, 6, "approve", "right", 4)
	equal(t, "BIL-01/S285 what the device hears", away, right)
	b, _ := sells("dangerous", "revoked@2 gap on4", 5, 6, "approve", "right", 4)
	equal(t, "BIL-01/S285 before all came", d.duty(t), "them?")
	d.event(t, "duty", 1, d.at.Add(-time.Hour), "right")
	d.run(t, "alter table org.device_event disable trigger user; update org.device_event set staff_id = 6 where device_seq = 1 and series = 'A'; alter table org.device_event enable trigger user")
	equal(t, "BIL-01/S285 sent again after they turn out to be on duty", strings.Fields(send(b))[0]+" "+d.duty(t), "same them?")
}
