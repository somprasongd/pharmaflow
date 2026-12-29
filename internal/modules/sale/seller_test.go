package sale

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// day is what device 1 did, one thing after another.
type day struct {
	shop
	series string
	seq    int       // the last number that the device gave in it
	at     time.Time // of the last thing
	bills  int       // all that were ever sent
}

// begin forgets what the device did before.
func (d *day) begin(t *testing.T) {
	t.Helper()
	d.run(t, `truncate org.staff_unlock, org.device_event, org.device_event_other, sale.sale_sent, sale.shift_event, sale.bill_series cascade;
		insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_by, created_at) values (1, 1, 1, 'A', gen_random_uuid(), 'made up', 1, '2026-01-01Z')`)
	d.run(t, "truncate sale.sale_return cascade")
	d.series, d.seq, d.at = "A", 0, time.Now().Add(-100*time.Hour)
}

// does takes one step after another, each an hour after the one before, or as many minutes as it has before a colon, and gives the reason of
// each bill about who sold it. With the server: on3 (3 unlocks), and locked, idle, changed and signed_out. Without: off3/right (the PIN, and /paused), and lock.
// opened3 is that the device tells of the last unlock of 3 of which it told nothing (/unknown: that none was found), in3 is on3 with that, and shut is locked and lock.
// b3 is a bill by 3, shift something of a shift, gap a number of which nothing came, broken one of what nobody could read, and series another series.
// return is one of the last bill, and again that the next thing has the number of the one before.
func (d *day) does(t *testing.T, steps string) string {
	t.Helper()
	var said []string
	for step := range strings.FieldsSeq(steps) {
		minutes := 60
		if wait, rest, isSaid := strings.Cut(step, ":"); isSaid {
			minutes, _ = strconv.Atoi(wait)
			step = rest
		}
		d.at = d.at.Add(time.Duration(minutes) * time.Minute)
		at, name := d.at.Format(time.RFC3339), strings.TrimRight(step, "0123456789")
		staff := strings.TrimPrefix(step, name)
		switch {
		case name == "on":
			d.run(t, fmt.Sprintf(`update org.staff_unlock set locked_at = '%[1]s', locked_why = 'next_person' where device_id = 1 and locked_at is null;
				insert into org.staff_unlock (shop_id, device_id, session_id, staff_id, unlocked_at, active_at) select 1, 1, id, %[2]s, '%[1]s', '%[1]s' from org.device_session where device_id = 1`, at, staff))
		case strings.HasPrefix(step, "off"):
			who, pin, _ := strings.Cut(strings.TrimPrefix(step, "off"), "/")
			d.screen(t, "unlock", at, who, pin)
		case strings.HasPrefix(step, "opened"):
			who, _, isUnknown := strings.Cut(strings.TrimPrefix(step, "opened"), "/")
			d.seq++
			d.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, staff_unlock_id)
				select 1, 1, gen_random_uuid(), '%s', %d, 'opened', '%s', %[4]s, sha256('x'), case when u.id is null then 'unknown' else 'right' end, u.id from (select max(o.id) as id from org.staff_unlock o
					where o.staff_id = %[4]s and not %[5]t and not exists (select from org.device_event e where e.staff_unlock_id = o.id)) u`, d.series, d.seq, at, who, isUnknown))
		case name == "in":
			d.does(t, "0:on"+staff+" 0:opened"+staff)
		case step == "shut":
			d.does(t, "0:locked 0:lock")
		case step == "lock":
			d.screen(t, "lock", at, "null", "")
		case step == "shift":
			d.seq++
			d.run(t, fmt.Sprintf(`insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, series, device_seq, kind, amount, removed, reason, pieces, shown_expected, shown_cash, happened_at)
				select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), '%s', %d, 'open', 0, null, null, null, null, null, '%s'`, d.series, d.seq, at))
		case step == "broken":
			d.seq++
			d.run(t, fmt.Sprintf(`insert into org.device_event_other (shop_id, device_id, why, content, body) values (1, 1, 'unreadable', sha256('%d'), '{"series":"%s","seq":%[1]d}')`, d.seq, d.series))
		case step == "return":
			d.seq++
			d.placed(t, d.series, d.seq)
		case step == "again": // the number of before
			d.seq--
		case step == "gap":
			d.seq++
		case step == "series":
			d.series, d.seq = "A2", 0
			d.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store, epoch, created_by, created_at) values (1, 1, 2, 'A2', gen_random_uuid(), 'made up', 1, '"+at+"')")
		case name == "b":
			d.seq++
			n, _ := strconv.ParseInt(staff, 10, 64)
			d.sells(t, SoldWith{}, "", d.series, strconv.Itoa(d.seq), n, nil)
			said = append(said, d.why(t))
		default:
			d.run(t, fmt.Sprintf("update org.staff_unlock set locked_at = '%s', locked_why = '%s' where device_id = 1 and locked_at is null", at, step))
		}
	}
	return strings.Join(said, " ")
}

func (d *day) screen(t *testing.T, kind, at, staff, pin string) {
	t.Helper()
	d.seq++
	pin, _, inPause := strings.Cut(pin, "/")
	d.run(t, fmt.Sprintf(`insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, staff_id, content, result, in_pause, pin_key_id, sealed_pin)
		values (1, 1, gen_random_uuid(), '%s', %d, '%s', '%s', %s, sha256('x'), nullif('%[6]s', ''), %t, case when '%[6]s' = 'waiting' then gen_random_uuid() end, case when '%[6]s' = 'waiting' then '\x00'::bytea end)`,
		d.series, d.seq, kind, at, staff, pin, inPause))
}

// sells sends one more bill of now, by the clock of the day.
func (d *day) sells(t *testing.T, with SoldWith, clock, series, seq string, seller int64, more func(*Bill)) string {
	t.Helper()
	d.bills++
	b := bill(d.bills, soaps(1, 1000))
	b.SoldAt, b.Seller = d.at.Format(time.RFC3339), &seller
	if more != nil {
		more(&b)
	}
	return d.sent(t, with, clock, event(d.bills), series, seq, b)
}

func (d *day) sent(t *testing.T, with SoldWith, clock, event, series, seq string, b Bill) (out string) {
	t.Helper()
	if err := dbtest.Within(t, "the answer for a bill", func(ctx context.Context) error {
		is, err := d.Send(ctx, db.Actor{Shop: 1, Device: 1}, event, series, seq, with, clock, []byte(body(b)))
		out = fmt.Sprint(is.Result, " ", is.Checks)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// why is what the queue says of who sold the last bill.
func (d *day) why(t *testing.T) string {
	t.Helper()
	return d.rows(t, fmt.Sprintf(`select coalesce(string_agg(substr(c.why, 8), '+' order by c.id), '-') from sale.sale s join sale.sale_check c on c.sale_id = s.id
		where s.event_id = '%s' and c.why in ('%s')`, event(d.bills), strings.Join(bySeller, "', '")))
}

// newDay has 3 and 4 too, who may sell.
func newDay(t *testing.T) *day {
	t.Helper()
	d := &day{shop: withClosers(t)}
	d.begin(t)
	return d
}

func TestWhoSoldUsedTheDevice(t *testing.T) {
	d := newDay(t)
	for _, c := range []struct{ scenario, steps, want string }{
		{"BIL-01/S183 all day", "on1 b1 b1 shift b1", "- - -"},
		{"BIL-01/S183 the net is gone, and the server locked by itself", "on1 b1 idle b1 shift b1 b1", "- - - -"},
		{"BIL-01/S183 or somebody changed the PIN", "on1 changed b1 b1", "- -"},
		{"BIL-01/S183 or the session ended", "on1 signed_out b1 b1", "- -"},
		{"BIL-01/S183 locked and unlocked again", "on1 b1 idle on1 b1 locked on1 b1", "- - -"},
		{"BIL-01/S183 one after another", "on1 b1 on3 b3 b3 on1 b1", "- - - -"},
		{"BIL-01/S183 a slow clock, and a fast one", "on1 -4:b1 on3 4:b1 b3 locked 4:b3", "- - - -"},
		{"BIL-01/S184 without the server", "off3/right b3 shift b3 on1 b1 idle off3/right b3 b3", "- - - - -"},
		{"BIL-01/S184 somebody else before and after", "on1 b1 off3/right b3 lock off1/right b1", "- - -"},
		{"BIL-01/S184 another series", "off3/right b3 series b3 b3", "- - -"},
		{"BIL-01/S184 and unlocked with the server before it", "on1 b1 idle series b1 b1", "- - -"},
		{"BIL-01/S185 locked by somebody", "on1 b1 locked b1", "- not_unlocked"},
		{"BIL-01/S185 locked without the server", "on1 lock b1", "not_unlocked"},
		{"BIL-01/S185 the same after both", "on1 idle off1/right lock b1", "not_unlocked"},
		{"BIL-01/S185 somebody else", "on1 b3", "not_unlocked"},
		{"BIL-01/S185 also after the server locked", "on1 idle b3", "not_unlocked"},
		{"BIL-01/S185 somebody else without the server", "on3 off1/right b3 b1", "not_unlocked -"},
		{"BIL-01/S185 whatever that PIN was", "off1/wrong b3", "not_unlocked"},
		{"BIL-01/S185 the one before", "off3/right b3 on1 b3", "- not_unlocked"},
		{"BIL-01/S185 nobody ever", "b1", "not_unlocked"},
		{"BIL-01/S185 a wrong PIN", "off3/wrong b3 b3", "pin_wrong pin_wrong"},
		{"BIL-01/S185 the one of before", "on1 off3/old b3", "pin_wrong"},
		{"BIL-01/S185 a wrong PIN, and then with the server", "off3/wrong b3 on3 b3 lock on3 b3", "pin_wrong - -"},
		{"BIL-01/S186 something did not come", "on1 idle gap b1", "unproven"},
		{"BIL-01/S186 after a PIN that was right", "off3/right b3 gap b3", "- unproven"},
		{"BIL-01/S186 after a lock", "lock gap b1", "unproven"},
		{"BIL-01/S186 while somebody else has it", "on1 gap b3", "unproven"},
		{"BIL-01/S186 after a wrong PIN, and during a pause", "off3/wrong gap b3 off3/right/paused gap b3", "unproven unproven"},
		{"BIL-01/S186 but the server knows", "on1 gap b1", "-"},
		{"BIL-03/S38 a return came with that number", "on1 b1 return b3 idle return b1", "- not_unlocked -"},
		{"BIL-03/S38 the bill has the number of a return", "on1 b1 return again b3", "- unproven"},
		{"BIL-01/S186 something that nobody could read", "on1 idle broken b1 off3/right broken b3", "unproven unproven"},
		{"BIL-01/S186 a day after the server locked, and then more", "on1 idle 1440:b1 1:b1 b3", "- unproven unproven"},
		{"BIL-01/S186 long before", "gap b1 on1 b1 idle b1", "unproven - -"},
		{"BIL-01/S186 before a PIN that was right", "gap off3/right b3", "-"},
		{"BIL-01/S186 nobody can tell about the PIN", "off3/unknown b3", "unproven"},
		{"BIL-01/S186 the server locked what the device never heard of", "off3/wrong on3 locked b3 off3/right on3 locked b3", "unproven unproven"},
	} {
		d.begin(t)
		equal(t, c.scenario+": "+c.steps, d.does(t, c.steps), c.want)
	}
	d.begin(t)
	d.does(t, "on1 lock")
	d.sells(t, SoldWith{}, "", "A", "2", 1, nil)
	equal(t, "BIL-01/S185 it is recorded and takes from the stock", d.rows(t, "select string_agg(t.qty_base::text, ' ') from sale.sale_line_lot t join sale.sale_line l on l.id = t.line_id where l.sale_id = (select max(id) from sale.sale)"), "1")
}

// All within minutes, so that the time alone says nothing.
func TestTheOrderSaysWhoSold(t *testing.T) {
	d := newDay(t)
	for _, c := range []struct{ scenario, steps, want string }{
		{"BIL-01/S192 after a lock", "in1 1:b1 1:shut 1:b1", "- not_unlocked"},
		{"BIL-01/S192 that the server did not hear of", "in1 1:b1 1:lock 1:b1", "- not_unlocked"},
		{"BIL-01/S192 after somebody else", "in1 1:b1 1:in3 1:b1 1:b3", "- not_unlocked -"},
		{"BIL-01/S192 and before them without the server", "off3/right 1:in1 1:b3 1:b1 1:off3/right 1:b1 1:b3", "not_unlocked - not_unlocked -"},
		{"BIL-01/S193 the same person again", "in1 1:in1 1:b1 1:shut 1:in1 1:b1", "- -"},
		{"BIL-01/S193 one after another", "in1 1:b1 1:in3 1:b3 1:shut 1:in1 1:b1 1:in3 1:b3", "- - - -"},
		{"BIL-01/S193 the server locked by itself", "in1 idle b1 in1 changed b1", "- -"},
		{"BIL-01/S186 a day after that", "in1 b1 idle 1440:b1 1:b1 b3 1500:b1 in1 b1", "- - unproven unproven unproven -"},
		{"BIL-01/S186 for whoever had it", "in1 idle 1440:b3 1:b3", "not_unlocked unproven"},
		{"BIL-01/S186 but not after a PIN that was right", "in1 idle off1/right 3000:b1 b3", "- not_unlocked"},
		{"BIL-01/S186 nor while the server did not lock", "in1 3000:b1 idle", "-"},
		{"BIL-01/S193 a slow clock", "on1 -4:opened1 1:b1 5:on3 -4:opened3 1:b3 1:b1", "- - not_unlocked"},
		{"BIL-01/S193 a fast one", "on1 4:opened1 1:b1 -3:on3 4:opened3 1:b3 1:b1", "- - not_unlocked"},
		{"BIL-01/S194 a lock did not come", "in1 1:locked 0:gap 1:b1", "unproven"},
		{"BIL-01/S194 somebody else did not come", "in1 1:on3 0:gap 1:b1 1:b3", "unproven -"},
		{"BIL-01/S194 something, and the server still has this person", "in1 gap b1", "-"},
		{"BIL-01/S195 the server knows of no such unlock", "in1 1:opened3/unknown 1:b3 1:b1", "unproven unproven"},
		{"BIL-01/S195 the clock was wrong", "on1 6:opened1/unknown 1:b1", "unproven"},
		{"BIL-01/S196 two pages at once", "on1 0:on3 0:opened3 0:opened1 1:b3 10:b3", "- -"},
		{"OFF-01/S310 an unlock that could not be kept", "in1 1:shut 1:on1 1:b1 10:b1 1:on3 1:b3 10:b3 1:b1", "- - - - not_unlocked"},
		{"OFF-01/S310 a lock that could not be kept", "in1 1:locked 10:b1", "not_unlocked"},
	} {
		d.begin(t)
		equal(t, c.scenario+": "+c.steps, d.does(t, c.steps), c.want)
	}
	parties := func() string {
		return d.rows(t, "select concat_ws(' ', parties, has_all_parties) from sale.sale order by id desc limit 1")
	}
	for _, c := range []struct {
		steps        string
		seller       int64
		why, parties string
	}{{"1:in1 1:gap 1:shut", 1, "-", "{1} t"}, {"1:in1 1:gap 1:in3", 1, "-", "{1} t"}, {"1:in1 1:gap 1:in3", 3, "not_unlocked", "{3,1} t"}} {
		d.begin(t)
		d.does(t, c.steps)
		d.at = d.at.Add(-time.Minute)
		d.sells(t, SoldWith{}, "", "A", "2", c.seller, nil)
		equal(t, "BIL-01/S192 a bill of before that comes later: "+c.steps, d.why(t)+" "+parties(), c.why+" "+c.parties)
	}
	d.begin(t)
	equal(t, "BIL-01/S194 before it came", d.does(t, "in1 1:locked 0:gap 1:b1")+" "+parties(), "unproven {1} f")
	d.seq = 1
	d.does(t, "0:lock")
	d.seq = 3
	equal(t, "BIL-01/S194 the next one after it came", d.does(t, "1:b1"), "not_unlocked")
	d.begin(t)
	equal(t, "BIL-01/S195 nobody is a party", d.does(t, "in1 1:opened3/unknown 1:b3")+" "+parties(), "unproven {3} f")
	d.begin(t)
	equal(t, "BIL-01/S186 nor a day after the server locked", d.does(t, "in1 idle 1500:b3")+" "+parties(), "unproven {3} f")
}

func TestWhatCannotBeCompared(t *testing.T) {
	d := newDay(t)
	now := func() string { return time.Now().Format(time.RFC3339) }
	for _, c := range []struct {
		what               string
		with               SoldWith
		clock, series, seq string
		want               string
	}{
		{what: "all of it can", clock: now(), series: "A", seq: "2", want: "not_unlocked"},
		{what: "no number", series: "A", seq: "x", want: "unproven"},
		{what: "no series", seq: "2", want: "unproven"},
		{what: "a series that nobody gave", series: "Z", seq: "2", want: "unproven"},
		{what: "another clock", clock: "2020-01-01T00:00:00Z", series: "A", seq: "2", want: "unproven"},
		{what: "a database of before", with: SoldWith{Epoch: "made up", SetAt: now()}, series: "A", seq: "2", want: "unproven"},
	} {
		d.begin(t)
		d.does(t, "on1 lock")
		d.sells(t, c.with, c.clock, c.series, c.seq, 1, nil)
		equal(t, "BIL-01/S186 "+c.what, d.why(t), c.want)
		d.begin(t)
		d.does(t, "gap on1")
		d.sells(t, c.with, c.clock, c.series, c.seq, 1, nil)
		equal(t, "BIL-01/S186 and unlocked, "+c.what, d.why(t), "-")
		d.begin(t)
		d.does(t, "on1 idle shift")
		d.sells(t, c.with, c.clock, c.series, c.seq, 1, nil)
		want := map[bool]string{true: "unproven", false: "-"}[c.with.Epoch != ""] // the others have a reason of their own
		equal(t, "BIL-01/S186 the server locked, "+c.what, d.why(t), want)
	}
	d.begin(t)
	d.does(t, "lock series")
	d.sells(t, SoldWith{}, "", "A", "2", 1, nil)
	equal(t, "BIL-01/S186 a series that was replaced", d.why(t), "unproven")

	d.begin(t)
	d.does(t, "on1 gap")
	d.screen(t, "lock", d.at.Add(-time.Minute).Format(time.RFC3339), "null", "") // the clock went back, and it came first
	d.sells(t, SoldWith{}, "", "A", "1", 1, nil)
	equal(t, "BIL-01/S184 what the device did after the bill", d.why(t), "-")

	d.begin(t)
	equal(t, "BIL-01/S186 before it came", d.does(t, "on1 idle gap b1"), "unproven")
	last := d.bills
	d.seq = 0
	equal(t, "BIL-01/S186 the next one after it came", d.does(t, "shift gap b1"), "-")
	equal(t, "BIL-01/S186 and the one of before stays", d.rows(t, "select c.why from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '"+event(last)+"' and c.why ~ '^seller'"), "seller_unproven")

	for what, more := range map[string]func(*Bill){"nobody": func(b *Bill) { b.Seller = nil }, "no time": func(b *Bill) { b.SoldAt = "" }, "still to come": func(b *Bill) { b.SoldAt = time.Now().Add(time.Hour).Format(time.RFC3339) }} {
		d.begin(t)
		d.sells(t, SoldWith{}, "", "A", "1", 1, more)
		equal(t, "BIL-01/S186 "+what, d.why(t), "-")
	}
}

// What a device hears never tells it what became of a PIN, and of a PIN during a pause nobody hears.
func TestADeviceHearsNothingOfWhoUsedIt(t *testing.T) {
	d := newDay(t)
	heard := map[string]bool{}
	approved := func(b *Bill) { b.Approvals = asSeen(event(d.bills), *b, 1, ofDiscount).with(9) }
	for _, steps := range []string{"on3", "on1", "lock", "gap off3/right", "gap off3/right gap", "off3/right", "off3/wrong", "off3/old", "off3/unknown", "off3/waiting/paused", "off3/right/paused", "off3/wrong/paused", "off1/right/paused"} {
		for _, more := range []func(*Bill){nil, approved} {
			d.begin(t)
			d.does(t, steps)
			seq := strconv.Itoa(d.seq + 1)
			first := d.sells(t, SoldWith{}, "", "A", seq, 3, more)
			before := d.rows(t, "select concat_ws(' ', sale_id, why) from sale.sale_check order by id")
			b := bill(d.bills, soaps(1, 1000))
			if b.SoldAt, b.Seller = d.at.Format(time.RFC3339), new(int64(3)); more != nil {
				more(&b)
			}
			d.run(t, "delete from org.staff_unlock")
			heard[fmt.Sprint(more != nil, " ", first, " ", d.sent(t, SoldWith{}, "", event(d.bills), "A", seq, b))] = true
			equal(t, "BIL-01/S187 the reasons stay, "+steps, d.rows(t, "select concat_ws(' ', sale_id, why) from sale.sale_check order by id"), before)
		}
	}
	if len(heard) != 2 {
		t.Errorf("BIL-01/S187 the device hears %v", heard)
	}

	for _, seller := range []int64{1, 3} {
		found := map[string]bool{}
		for _, pin := range []string{"right", "wrong", "old", "unknown", "waiting"} {
			d.begin(t)
			d.does(t, "on1 off3/"+pin+"/paused")
			d.sells(t, SoldWith{}, "", "A", "2", seller, nil)
			found[d.rows(t, "select s.parties::text || (select string_agg(c.why, ' ' order by c.id) from sale.sale_check c where c.sale_id = s.id) from sale.sale s order by id desc limit 1")] = true
		}
		want := map[int64]string{1: "{1,3}", 3: "{3}"}[seller]
		for one := range found {
			if len(found) != 1 || !strings.HasPrefix(one, want) || !strings.HasSuffix(one, " seller_in_pause") && one != want+"seller_in_pause" {
				t.Errorf("BIL-01/S188 sold by %d: %v", seller, found)
			}
		}
	}
}

func TestWhoUsedTheDeviceClosesNothing(t *testing.T) {
	d := newDay(t)
	parties := func(steps string, with SoldWith, seller int64) string {
		d.begin(t)
		d.does(t, steps)
		d.sells(t, with, "", "A", strconv.Itoa(d.seq+1), seller, nil)
		return d.rows(t, "select concat_ws(' ', parties, has_all_parties) from sale.sale order by id desc limit 1")
	}
	equal(t, "BIL-01/S189 who sold it", parties("on1", SoldWith{}, 1), "{1} t")
	equal(t, "BIL-01/S189 a PIN that was wrong", parties("off3/wrong", SoldWith{}, 1), "{1} t")
	equal(t, "BIL-01/S189 nobody any more", parties("on3 lock", SoldWith{}, 1), "{1} t")
	equal(t, "BIL-01/S189 nobody can tell", parties("on3 gap", SoldWith{}, 1), "{1} f")
	equal(t, "BIL-01/S189 without the server", parties("on1 off3/right", SoldWith{}, 1), "{1,3} t")
	equal(t, "BIL-01/S189 with a number of before, and then somebody else", parties("off3/right", SoldWith{Epoch: "made up", SetAt: "2025-01-01T00:00:00Z"}, 1), "{} f")
	d = newDay(t)
	equal(t, "BIL-01/S189 with the server", parties("on3", SoldWith{}, 1), "{1,3} t")
	d.at = d.at.Add(time.Hour)
	other := bill(d.bills, soaps(2, 1000))
	other.SoldAt, other.Seller = d.at.Format(time.RFC3339), new(int64(4))
	d.sent(t, SoldWith{}, "", event(d.bills), "A", "1", other)
	equal(t, "BIL-01/S189 of another content too", d.rows(t, "select concat_ws(' ', parties, has_all_parties) from sale.sale_other"), "{4,3} t")
	d = newDay(t)
	parties("on3", SoldWith{}, 1)
	ref := d.ref(t, 4)
	equal(t, "BIL-01/S189 neither of them", d.closes(t, 1, ref, why)+" "+d.closes(t, 3, ref, why), "own_bill own_bill")
	d.run(t, "update org.staff set active = false where id in (1, 4)")
	equal(t, "BIL-01/S189 when nobody else can", d.closes(t, 3, ref, why), "สมมติ สาม true")
}

// traced lets tracer see each query of the service.
func (d *day) traced(t *testing.T, tracer pgx.QueryTracer) {
	t.Helper()
	conf := d.app.Config()
	conf.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	server := db.New(pool)
	d.Service = New(server, stock.New(server))
}

// meanwhile does something once, when the query with this name is about to run.
type meanwhile struct {
	name string
	do   func()
}

func (m *meanwhile) TraceQueryStart(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryStartData) context.Context {
	if do := m.do; do != nil && strings.Contains(q.SQL, "-- name: "+m.name+" ") {
		m.do = nil
		do()
	}
	return ctx
}
func (*meanwhile) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// Another connection commits an event of the screen between any two queries of a bill.
func TestAnEventComesWhileABillIsRecorded(t *testing.T) {
	d, at := newDay(t), &meanwhile{}
	d.traced(t, at)
	for _, c := range []struct {
		before, comes string
		seller        int64
		first         string // when it came before the bill
	}{
		{"on1 idle", "off3/right", 3, "- {3} t"},
		{"", "off3/right", 3, "- {3} t"},
		{"on1 idle", "off1/wrong", 1, "pin_wrong {1} t"},
		{"on1 idle", "lock", 1, "not_unlocked {1} t"},
		{"on1 idle", "off3/right", 1, "not_unlocked {1,3} t"},
		{"in1 idle", "in3", 3, "- {3} t"},
		{"in1 idle", "in3", 1, "not_unlocked {1,3} t"},
	} {
		seen := map[string]bool{}
		for _, name := range []string{"LockDevice", "ScreenBefore", "ScreenByTime", "UnlocksAround", "IsNumberGood", "NumberSoldBefore", "EventsBetween", "LacksNumbers", "AddBill", "SentBefore"} {
			d.begin(t)
			d.does(t, c.before)
			seq := strconv.Itoa(d.seq + 2)
			*at = meanwhile{name, func() { d.does(t, c.comes) }}
			b := bill(d.bills+1, soaps(1, 1000))
			d.bills++
			b.SoldAt, b.Seller = d.at.Add(2*time.Hour).Format(time.RFC3339), &c.seller
			d.sent(t, SoldWith{}, "", event(d.bills), "A", seq, b)
			got := d.why(t) + " " + d.rows(t, "select concat_ws(' ', parties, has_all_parties) from sale.sale order by id desc limit 1")
			if seen[got] = true; got != c.first && got != fmt.Sprintf("unproven {%d} f", c.seller) {
				t.Errorf("BIL-01/S191 %q, and then %s before %s: %s", c.before, c.comes, name, got)
			}
			// Nothing needs the first when nobody unlocked it with the server, nor the second when this series has an event.
			if at.do != nil && name != "NumberSoldBefore" && (name != "ScreenByTime" || !strings.HasPrefix(c.before, "in")) {
				t.Errorf("BIL-01/S191 nothing asked %s", name)
			}
		}
		if len(seen) != 2 {
			t.Errorf("BIL-01/S191 %q and %s gave only %v", c.before, c.comes, seen)
		}
	}
}

func TestWhoUsedAsksOnce(t *testing.T) {
	d, asked := newDay(t), &counter{}
	d.traced(t, asked)
	asks := func(steps string) int {
		d.begin(t)
		d.does(t, steps)
		before := asked.n
		d.sells(t, SoldWith{}, "", "A", strconv.Itoa(d.seq+1), 1, nil)
		return asked.n - before
	}
	asks("on1") // the first use of a connection may ask more
	one, many := asks("on3 on1 idle off3/right on1 idle b1"), asks(strings.Repeat("on3 on1 idle off3/right shift b1 b1 on1 idle b1 ", 10))
	if sure := asks("on1"); one != many || one-sure > 7 {
		t.Errorf("BIL-01/S190 %d statements, %d after ten times as much, and %d when nobody has to look for numbers", one, many, sure)
	}
}
