package sale

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

type fields map[string]any

// took is a return that a device made alone, as number n of it and in order: one piece of line 1 of this bill for 10 baht in cash, by 1. more: what else it says.
func took(n int, bill byte, more fields) string {
	all := fields{"eventId": event(600 + n), "billEventId": fmt.Sprintf("%02x000000-0000-0000-0000-000000000000", bill), "billNo": "RX-9", "series": "A", "seq": n, "at": time.Now().Format(time.RFC3339), "staffId": 1, "epoch": nil, "setAt": nil,
		"reason": "typed-reason", "amountSatang": 1000, "isVoid": false, "lines": lines(back(1, 0, 1, unchecked)), "payments": inWays(1000)}
	maps.Copy(all, more)
	return body(all)
}

func lines(all ...saleapi.BillReturnLine) []saleapi.BillReturnLine { return all }

func inWays(cash int64) []saleapi.BillReturnedPayment {
	return []saleapi.BillReturnedPayment{{Method: inCash, AmountSatang: cash}}
}

func (s shop) brings(t *testing.T, device int64, clock string, texts ...string) (out string) {
	t.Helper()
	if err := dbtest.Within(t, "the answers for returns", func(ctx context.Context) error {
		all, err := s.takeOfflineReturns(ctx, db.Actor{Shop: 1, Staff: 4, Device: device}, clock, texts)
		out = strings.Trim(fmt.Sprint(all), "[]")
		return err
	}); err != nil {
		return err.Error()
	}
	return out
}

// last is the last return: why people look at it, with the line and how many, and its goods and money.
const last = `select concat_ws(' ', (select string_agg(concat_ws(':', l.position, substr(c.why, 8), c.qty), ' ' order by c.id) from sale.sale_check c left join sale.sale_line l on l.id = c.line_id where c.return_id = r.id), '|',
	(select string_agg(concat_ws(' ', lot_id, qty_base, condition, coalesce(amount::text, '?')), ', ' order by id) from sale.sale_return_line where return_id = r.id), '|', coalesce(r.amount::text, '?'),
	(select string_agg(concat_ws(' ', coalesce(method, '?'), coalesce(amount::text, '?')), ' ' order by id) from sale.sale_return_payment where return_id = r.id), case when r.is_void then 'void' end) from sale.sale_return r order by id desc limit 1`

func TestAReturnFromADevice(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	first, other := took(1, 1, fields{"lines": lines(back(1, 0, 1, sellable))}), took(1, 1, fields{"amountSatang": 900})
	equal(t, "BIL-03/S68", s.brings(t, 1, time.Now().Format(time.RFC3339), first), "ok")
	const all = "select concat_ws(' ', sale_id, return_no, reason, amount, is_void, coalesce(created_by::text, '-'), returned_by, device_id, series, device_seq, happened_at > now() - interval '1 minute') from sale.sale_return order by id"
	const is = "1 RF-RX-2569-12-A-000001-1 typed-reason 1000 f - 1 1 A 1 t"
	equal(t, "BIL-03/S68", s.rows(t, all), is)
	equal(t, "BIL-03/S68 BIL-03/S76 BIL-03/S78 nothing to look at, and it can be sold again", s.rows(t, last)+" "+s.rows(t, balances), "| 1 1 sellable 1000 | 1000 cash 1000 1 sellable 496")
	equal(t, "BIL-03/S68 nobody looks", s.entries(t, owner), "")
	for range 2 {
		equal(t, "BIL-03/S71 again", s.brings(t, 1, "", first), "ok")
		equal(t, "BIL-03/S71 something else", s.brings(t, 1, "", other), "kept")
	}
	equal(t, "BIL-03/S71", s.rows(t, all)+" "+s.entries(t, owner), is+" -1 +return_other")
	equal(t, "BIL-03/S85 the reason is in no trace and in no movement", s.rows(t, `select concat_ws(' ', (select count(*) from platform.audit_log a where a::text like '%typed-reason%'), (select count(*) from stock.stock_movement where reason like '%typed%'))`), "0 0")
	equal(t, "BIL-03/S85 nor in the queue", fmt.Sprint(strings.Contains(body(s.page(t, owner, nil)), "typed")), "false")
	equal(t, "BIL-03/S68 the rest", s.brings(t, 1, "", took(2, 1, fields{"lines": lines(back(1, 1, 3, unchecked)), "amountSatang": 3000, "payments": inWays(3000)}), took(3, 1, nil))+" "+s.rows(t, last), "ok ok | 1 1 unchecked 1000 | 1000 cash 1000")
	equal(t, "BIL-03/S68", s.gives(t, till, 1, 9, asks(1000, back(1, 0, 1, unchecked))), "returned_too_many 1")

	text, err := os.ReadFile("../../../test/cases/offline-return.json")
	r, isRead := asOfflineReturn(string(text))
	if err != nil || !isRead || r.hasMore {
		t.Errorf("BIL-03/S68 what both sides agree on: %v %v %v", err, isRead, r.hasMore)
	}
}

// noneApart is after somebody let go of all that waits, long ago.
const noneApart = "update stock.stock_balance set qty = 0 where status <> 'sellable'"

// Each of a bill of its own, with 2 pieces of lot 1 and 2 of lot 2, one of lot 1, and one of what never came in.
func TestWhatPeopleLookAtOfAReturn(t *testing.T) {
	s := withClosers(t)
	s.receive(t, 2, 2, 500, new("2099-12-31"), nil)
	now := time.Now()
	at := func(d time.Duration) string { return now.Add(d).Format(time.RFC3339) }
	one := lines(back(2, 0, 1, sellable))
	s.run(t, `update org.staff_shop set updated_at = '2026-01-01Z'; update org.staff_permission set updated_at = '2026-01-01Z'; update org.staff set created_at = '2026-01-01Z', active = id <> 4, updated_at = case when id = 5 then now() + interval '1 minute' else '2026-01-01Z' end;
		insert into org.device_event (shop_id, device_id, event_id, series, device_seq, kind, happened_at, content) values (1, 1, gen_random_uuid(), 'A', 60, 'lock', now() + interval '1 hour', sha256('x'))`)
	for i, c := range []struct {
		scenario, clock string
		more            fields
		want            string
	}{
		{"BIL-03/S73 less", "", fields{"amountSatang": 900, "payments": inWays(900)}, "amount_other | 1 1 unchecked 1000 | 900 cash 900"},
		{"BIL-03/S73 the ways do not make it", "", fields{"payments": inWays(600)}, "paid_other | 1 1 unchecked 1000 | 1000 cash 600 ? ?"},
		{"BIL-03/S73 a way that nobody knows", "", fields{"payments": []fields{{"method": "shells", "amountSatang": 1000}}}, "paid_other | 1 1 unchecked 1000 | 1000 ? 1000"},
		{"BIL-03/S73 below 0", "", fields{"payments": inWays(-1000)}, "paid_other | 1 1 unchecked 1000 | 1000 cash ?"},
		{"BIL-03/S73 nobody knows how much", "", fields{"amountSatang": nil}, "money_unknown | 1 1 unchecked 1000 | ? cash 1000"},
		{"BIL-03/S74 nobody says who", "", fields{"staffId": nil}, "staff_unknown | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S74 there is no such person", "", fields{"staffId": 999}, "staff_not_here | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S74 may not", "", fields{"staffId": 6}, "staff_no_right staff_not_unlocked | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S74 closed", "", fields{"staffId": 4}, "staff_closed staff_not_unlocked | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S74 changed since", "", fields{"staffId": 5}, "staff_changed staff_not_unlocked | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 no time", "", fields{"at": nil}, "time_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 a year that no answer can hold", "", fields{"at": "9999-12-31T23:59:59-12:00"}, "time_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 still to come", "", fields{"at": at(time.Hour)}, "time_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 before the sale", "", fields{"at": at(-time.Hour)}, "time_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 another clock", at(-time.Hour), nil, "clock_other | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 no number", "", fields{"seq": nil}, "number_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 a series of another", "", fields{"series": "B"}, "number_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 a number of before", "", fields{"seq": 1}, "number_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 the number of a lock", "", fields{"seq": 60}, "number_wrong | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 no reason", "", fields{"reason": " "}, "reason_missing | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S75 a field of later", "", fields{"later": 1}, "unknown_fields | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S76 the lot that it says", "", fields{"lines": lines(back(1, 2, 1, sellable))}, "| 2 1 sellable 1000 | 1000 cash 1000"},
		{"BIL-03/S77 it does not say which", "", fields{"lines": lines(back(1, 0, 1, sellable))}, "1:lot_unsure:1 1:held:1 | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S77 one that was not sold", "", fields{"lines": lines(back(1, 3, 1, unsellable))}, "1:lot_unsure:1 | 1 1 unsellable 1000 | 1000 cash 1000"},
		{"BIL-03/S72 BIL-03/S86 more than was sold, of two lots", "", fields{"lines": lines(back(1, 0, 6, unchecked)), "amountSatang": 6000, "payments": inWays(6000)}, "1:lot_unsure:4 1:too_many:2 amount_other | 1 2 unchecked 2000, 2 2 unchecked 2000 | 6000 cash 6000"},
		{"BIL-03/S72 more than of the lot", "", fields{"lines": lines(back(1, 2, 3, unchecked)), "amountSatang": 2000, "payments": inWays(2000)}, "1:too_many:1 | 2 2 unchecked 2000 | 2000 cash 2000"},
		{"BIL-03/S78 nobody can tell when, by a clock that is wrong", at(-time.Hour), fields{"lines": one}, "clock_other 2:held:1 | 1 1 unchecked 1000 | 1000 cash 1000"},
		{"BIL-03/S79 no lot", "", fields{"lines": lines(back(3, 0, 1, sellable))}, "3:no_lot:1 | | 1000 cash 1000"},
		{"BIL-03/S72 no such line", "", fields{"lines": lines(back(9, 0, 1, sellable))}, "line_wrong:1 amount_other | | 1000 cash 1000"},
		{"BIL-03/S80 all of it", "", fields{"isVoid": true, "lines": lines(back(1, 1, 2, unchecked), back(1, 2, 2, unchecked), one[0], back(3, 0, 1, unchecked)), "amountSatang": 6000, "payments": inWays(6000)},
			"3:no_lot:1 | 1 2 unchecked 2000, 2 2 unchecked 2000, 1 1 sellable 1000 | 6000 cash 6000 void"},
		{"BIL-03/S80 not all of it", "", fields{"isVoid": true}, "not_whole | 1 1 unchecked 1000 | 1000 cash 1000"},
	} {
		n := byte(i + 1)
		b := bill(i+1, pieces(2, 4, 1, 2, 2, 2), pieces(2, 1, 1, 1), pieces(1, 1))
		b.SoldAt = now.Format(time.RFC3339)
		s.record(t, till, n, b)
		if _, has := c.more["lines"]; !has {
			c.more = maps.Clone(c.more)
			if c.more == nil {
				c.more = fields{}
			}
			c.more["lines"] = lines(back(2, 0, 1, unchecked))
		}
		s.run(t, noneApart)
		equal(t, c.scenario, s.brings(t, 1, c.clock, took(i+1, n, c.more))+" "+s.rows(t, last), "ok "+c.want)
	}
	equal(t, "BIL-03/S74 whom it names", s.rows(t, "select string_agg(coalesce(returned_by::text, '-'), ' ' order by id) from sale.sale_return where id between 6 and 10"), "- - 6 4 5")
	equal(t, "BIL-03/S73 nothing more of a bill of which nobody knows what was paid", s.gives(t, till, 5, 9, asks(1000, back(2, 0, 1, unchecked))), "bill_amount_unknown")
	equal(t, "BIL-03/S79 what had no lot came back", s.gives(t, till, 28, 9, asks(1000, without(3, 1, unchecked))), "returned_too_many 3")
	equal(t, "BIL-03/S79 and once more", s.brings(t, 1, "", took(50, 28, fields{"lines": lines(back(3, 0, 1, unchecked))}))+" "+s.rows(t, last), "ok 3:too_many:1 amount_other | | 1000 cash 1000")
	of := fields{"lines": lines(back(1, 1, 1, sellable))}
	s.run(t, noneApart+"; update catalog.product set kind = 'drug', legal_class = 'dangerous', kind_by = 1, kind_at = now() where id = 2")
	equal(t, "BIL-03/S78 a drug, by who is no pharmacist", s.brings(t, 1, "", took(51, 6, of))+" "+s.rows(t, last), "ok 1:held:1 | 1 1 unchecked 1000 | 1000 cash 1000")
	s.run(t, noneApart+"; update catalog.product set kind = 'household', legal_class = null, kind_by = 1, kind_at = now() where id = 2")
	equal(t, "BIL-03/S78 no drug", s.brings(t, 1, "", took(52, 7, of))+" "+s.rows(t, last), "ok | 1 1 sellable 1000 | 1000 cash 1000")
	s.isUsedBy(t, 3)
	s.run(t, noneApart)
	equal(t, "BIL-03/S78 somebody else used the device", s.brings(t, 1, "", took(53, 8, of))+" "+s.rows(t, last), "ok staff_unproven 1:held:1 | 1 1 unchecked 1000 | 1000 cash 1000")
	s.run(t, noneApart+"; update stock.lot set exp_date = '2026-01-31' where id = 1; update org.staff_unlock set staff_id = 1")
	equal(t, "BIL-03/S78 expired", s.brings(t, 1, "", took(54, 9, of))+" "+s.rows(t, last), "ok 1:held:1 | 1 1 unchecked 1000 | 1000 cash 1000")
}

// waits is until so many wait for a lock.
func (s shop) waits(t *testing.T, n int) error {
	for range 1000 {
		if s.rows(t, "select count(distinct l.pid)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == fmt.Sprint(n) {
			return nil
		}
		time.Sleep(10 * time.Millisecond)
	}
	return errors.New("they do not wait")
}

func TestTwoDevicesTakeOnePieceBack(t *testing.T) {
	s := withClosers(t)
	for n := range byte(3) {
		s.record(t, till, n+1, bill(int(n+1), soaps(1, 1000)))
	}
	online := asks(1000, back(1, 0, 1, unchecked))
	equal(t, "BIL-03/S72 with the server first", s.gives(t, second, 1, 1, online), "RF-RX-2569-12-A-000001-1 1000")
	was := s.rows(t, "select r::text from sale.sale_return r")
	equal(t, "BIL-03/S72 then alone", s.brings(t, 1, "", took(1, 1, nil))+" "+s.rows(t, last), "ok 1:too_many:1 amount_other | | 1000 cash 1000")
	equal(t, "BIL-03/S72 the one before stays", s.rows(t, "select r::text from sale.sale_return r where id = 1"), was)
	equal(t, "BIL-03/S72 alone first", s.brings(t, 1, "", took(2, 2, nil))+" "+s.gives(t, second, 2, 2, online), "ok returned_too_many 1")

	answers, alone := make(chan string, 3), took(3, 3, nil)
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		if err := saledb.New(tx).LockReturns(ctx, saledb.LockReturnsParams{Shop: 1, Sale: 3}); err != nil {
			return err
		}
		go func() { answers <- s.brings(t, 1, "", alone) }()
		go func() { answers <- s.brings(t, 1, "", alone) }()
		go func() { answers <- s.gives(t, second, 3, 3, online) }()
		return s.waits(t, 3)
	}); err != nil {
		t.Fatal("BIL-03/S72 ", err)
	}
	all := " " + strings.Join([]string{soon.From(t, "one", answers), soon.From(t, "another", answers), soon.From(t, "the last", answers)}, " ") + " "
	equal(t, "BIL-03/S71 BIL-03/S72 at once: "+all, fmt.Sprint(strings.Count(all, "ok"), strings.Contains(all, "RF-") != strings.Contains(all, "returned_too_many")), "2 true")
	equal(t, "BIL-03/S72 no more came back than was sold", s.rows(t, "select concat_ws(' ', (select sum(qty_base) from sale.sale_return_line t join sale.sale_return r on r.id = t.return_id where r.sale_id = 3), (select count(*) from sale.sale_return where sale_id = 3 and content is not null))")+"|"+s.rows(t, balances), "1 1|1 sellable 497, 1 quarantined 3")

	entry := s.page(t, owner, nil).Entries[0]
	equal(t, "BIL-03/S86", fmt.Sprint(*entry.BillId, " ", *entry.Reasons[0].ReturnNo, " ", *entry.Reasons[0].Line, " ", entry.Reasons[0].Why, " ", *entry.Reasons[0].Qty), "1 RF-RX-2569-12-A-000001-2 1 return_too_many 1")
	equal(t, "BIL-03/S86 closed by who did not give the money", s.closes(t, 3, entry.Ref, "looked"), "สมมติ สาม false")
	s.brings(t, 1, "", took(4, 1, nil))
	if got := s.entries(t, owner); !strings.Contains(got, "1 1:return_too_many return_amount_other") || strings.Count(got, "return_too_many") > 2 {
		t.Errorf("BIL-03/S86 only what is new waits again: %s", got)
	}
}

func TestAReturnWithoutItsBill(t *testing.T) {
	s := withClosers(t)
	of := func(n, bill int) string { return took(n, 0, fields{"billEventId": event(bill)}) }
	equal(t, "BIL-03/S69", s.brings(t, 1, "", of(1, 1))+s.rows(t, returned)+s.entries(t, owner), "no_bill0 0 0 0")
	s.send(t, 1, event(1), "1", body(bill(1, soaps(1, 1000))))
	equal(t, "BIL-03/S69 after it", s.brings(t, 1, "", of(2, 1))+" "+s.rows(t, last), "ok | 1 1 unchecked 1000 | 1000 cash 1000")
	elsewhere, err := s.takeOfflineReturns(t.Context(), branch, "", []string{of(2, 1)})
	equal(t, "BIL-03/S69 of another shop", fmt.Sprint(elsewhere, err), "[no_bill] <nil>")
	s.run(t, "truncate sale.sale_sent cascade")
	s.send(t, 1, event(3), "3", "{")
	s.record(t, second, 2, bill(2, soaps(1, 1000)))
	s.run(t, "truncate sale.sale_check cascade")
	was := s.rows(t, returned) + s.rows(t, balances)
	fails, other := took(6, 1, fields{"billEventId": event(1), "reason": "fails"}), took(6, 1, fields{"billEventId": event(1), "reason": "fails", "amountSatang": 900})
	s.run(t, `create function public.fail() returns trigger language plpgsql as $$ begin if new.reason = 'fails' then raise exception 'made up'; end if; return new; end $$; create trigger fail before insert on sale.sale_return for each row execute function public.fail()`)
	huge := strings.Repeat("x", longestReturn+1)
	equal(t, "BIL-03/S69 BIL-03/S70 BIL-03/S82", s.brings(t, 1, "", of(4, 3), took(5, 2, fields{"checked": fields{"answer": "typed-answer"}}), "{", took(8, 1, fields{"lines": lines(back(1, 0, 0, unchecked))}), huge, fails, other), "kept kept kept kept not_kept kept kept")
	equal(t, "BIL-03/S69 BIL-03/S70 BIL-03/S82 nothing moves", s.rows(t, returned)+s.rows(t, balances), was)
	equal(t, "BIL-03/S82 BIL-03/S85", s.rows(t, "select concat_ws(' ', why, parties::text, position('typed-answer' in convert_from(body, 'utf8'))) from sale.sale_sent where why like 'return_%' order by id"),
		"return_bill_unread {1} 0, return_bill_elsewhere {1} 0, return_unreadable {} 0, return_unreadable {1} 0, return_failed {1} 0, return_failed {1} 0")
	for _, e := range s.page(t, owner, nil).Entries {
		if e.Kept[0].Why == ReturnBillElsewhere {
			equal(t, "BIL-03/S86 the cash that went out", fmt.Sprint(*e.No, " ", *e.TotalSatang, " ", *e.Kept[0].ReturnedCashSatang), "RX-9 1000 1000")
		}
	}
	s.run(t, "drop trigger fail on sale.sale_return")
	equal(t, "BIL-03/S94", s.brings(t, 1, "", fails)+" "+s.rows(t, last)+" "+fmt.Sprint(strings.Count(s.entries(t, owner), ReturnOther)), "ok 1:too_many:1 amount_other | | 1000 cash 1000 1")
	s.run(t, "insert into sale.sale_sent (shop_id, device_id, why, body) select 1, 1, 'unreadable', convert_to(i::text, 'utf8') from generate_series(1, 100) i")
	equal(t, "BIL-03/S82 too much waits, and the next one is still recorded", s.brings(t, 1, "", "{ ", took(9, 1, fields{"billEventId": event(1)})), "not_kept ok")
}

func TestWhoUsedTheDeviceOfAReturn(t *testing.T) {
	d, n := newDay(t), byte(0)
	const anybody = "1 สมมติ สาม false entry_closed สมมติ สาม"
	for steps, want := range map[string][3]string{ // why, how many wait for 3 and what they get who close it, 3 and then 4, and the parties of one that is only kept
		"on1": {"", anybody, "{1} t"}, "off1/right": {"", anybody, "{1} t"}, "on3": {"staff_not_unlocked ", "0 own_bill สมมติ สี่ false", "{1,3} t"}, "on1 locked lock": {"staff_not_unlocked ", anybody, "{1} t"},
		"off1/wrong": {"staff_pin_wrong ", anybody, "{1} t"}, "off1/right/paused": {"staff_in_pause ", anybody, "{1} t"}, "on1 idle gap": {"staff_unproven ", strings.Replace(anybody, "false", "unknown", 1), "{1} f"},
	} {
		d.begin(t)
		d.does(t, steps)
		n++
		d.record(t, till, n, with(bill(int(n), soaps(1, 1000)), func(b *Bill) { b.SoldAt = d.at.Format(time.RFC3339) }))
		more := fields{"at": d.at.Add(time.Minute).Format(time.RFC3339)}
		said := took(d.seq+1, n, more)
		equal(t, "BIL-03/S91 "+steps, d.brings(t, 1, "", said, said)+" "+d.rows(t, last), "ok ok "+want[0]+"| 1 1 unchecked 1000 | 1000 cash 1000")
		waiting, ref := int64(0), d.ref(t, 4)
		_ = dbtest.Read(t, d.db, of(3).Actor, func(ctx context.Context, r db.Reader) (err error) {
			waiting, err = CountToClose(ctx, r)
			return err
		})
		equal(t, "BIL-03/S92 "+steps, fmt.Sprint(waiting, " ", d.closes(t, 3, ref, why), " ", d.closes(t, 4, ref, why)), want[1])
		d.send(t, 1, event(999), "", "{")
		equal(t, "BIL-03/S92 only kept "+steps, d.brings(t, 1, "", took(d.seq+2, 0, fields{"at": more["at"], "billEventId": event(999)}))+" "+d.rows(t, "select concat_ws(' ', parties, has_all_parties) from sale.sale_sent where why = 'return_bill_unread'"), "kept "+want[2])
	}
}

func TestReturnedGoodsThatAreCounted(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(5, 1000)))
	of, n := fields{"lines": lines(back(1, 0, 1, sellable))}, 0
	after := func(moves, want string) { // each: to or out of which part of lot 1, how many, as what, and how many minutes ago
		n++
		s.run(t, fmt.Sprintf("insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason, created_at) select 1, 1, s, q, t, 'stock.lot_move:' || %d, 'x', now() - m * interval '1 minute' from (values %s) v (s, q, t, m)", n, moves))
		equal(t, "BIL-03/S93 "+moves, s.brings(t, 1, "", took(n, 1, of))+" "+s.rows(t, last), "ok "+want+" 1000 | 1000 cash 1000")
	}
	after("('quarantined', 1, 'quarantine_in', 60), ('quarantined', -1, 'quarantine_out', 50)", "| 1 1 sellable")
	after("('to_destroy', 1, 'to_destroy', 60)", "1:held:1 | 1 1 unchecked")
	s.run(t, noneApart)
	answer := make(chan string, 1)
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		err := s.stock.Move(ctx, tx, []stock.Movement{{Ref: "stock.lot_move:99", Type: stock.QuarantineIn, Lot: 1, From: stock.Sellable, To: stock.Quarantined, Qty: 1, Reason: "x"}})
		go func() { answer <- s.brings(t, 1, "", took(3, 1, of)) }()
		return cmp.Or(err, s.waits(t, 1))
	}); err != nil {
		t.Fatal("BIL-03/S93 ", err)
	}
	equal(t, "BIL-03/S93 at once", soon.From(t, "the return", answer)+" "+s.rows(t, last), "ok 1:held:1 | 1 1 unchecked 1000 | 1000 cash 1000")
	s.run(t, noneApart)
	n++
	after("('quarantined', 1, 'quarantine_in', 0), ('quarantined', -1, 'quarantine_out', 0)", "1:held:1 | 1 1 unchecked")
	s.record(t, till, 2, bill(2, soaps(1, 1000), pieces(1, 1)))
	s.record(t, till, 3, bill(3, pieces(1, 2)))
	s.brings(t, 1, "", took(5, 3, nil))
	s.run(t, "alter table sale.sale_line disable trigger keep; update sale.sale_line set qty_base = null where sale_id = 2 and position = 2")
	all := fields{"lines": lines(back(2, 0, math.MaxInt32, unchecked))}
	equal(t, "BIL-03/S73 a bill of which nobody knows the amounts", s.brings(t, 1, "", took(6, 2, fields{"lines": lines(back(1, 0, 1, unchecked), back(2, 0, 9, unchecked))}))+" "+s.rows(t, last), "ok 2:no_lot:9 amount_unknown | 1 1 unchecked ? | 1000 cash 1000")
	equal(t, "BIL-03/S95", s.brings(t, 1, "", took(7, 2, all), took(8, 2, all))+" "+s.rows(t, last)+" "+*s.returnsOf(t, 2).Why, "ok ok 2:too_many:2147483647 amount_unknown | | 1000 cash 1000 bill_amount_unknown")
	s.receive(t, 2, 1, 5, nil, nil)
	s.run(t, "delete from stock.backorder_drop; update stock.backorder_left set qty = 2 where backorder_id = 2") // as one that came before 00115 was
	s.run(t, "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, backorder_id, filled_by) select 1, 2, 'sellable', -2, 'sale', b.ref, b.id, 'purchase.goods_receipt_line:2' from stock.backorder b where b.id = 2")
	equal(t, "BIL-03/S79 after the goods came in", s.gives(t, till, 3, 8, asks(2000, back(1, 2, 2, unchecked)))+" "+s.gives(t, till, 3, 9, asks(1000, back(1, 2, 1, unchecked))), "returned_too_many 1 RF-RX-2569-12-A-000003-2 1000")
}

func TestCashOfAReturnFromADevice(t *testing.T) {
	in := fields{"billEventId": event(102), "at": "2026-08-01T10:03:00+07:00"}
	for _, c := range []struct {
		scenario string
		n        int
		more     fields
		want     string
	}{
		{"by its number", 3, nil, "1000 1 cash:1000 = 0 5000 5000 0, outside none"},
		{"by its time", 1, fields{"series": "A2"}, "1000 1 cash:1000 = 0 5000 5000 0 missing:1 by_time:1, outside none"},
		{"a transfer of which nobody knows the amount", 3, fields{"payments": []fields{{"method": "transfer", "amountSatang": nil}}}, "1000 1 = 1000 5000 6000 -1000, outside none"},
		{"the ways do not make it", 3, fields{"payments": inWays(400)}, "1000 1 cash:400 = 600 5000 5600 -600 cash_unknown:1, outside none"},
		{"after it, and nobody knows when", 1, fields{"series": "A2", "at": nil}, "1000 none = 1000 5000 6000 -1000 missing:1, outside 1 cash:1000"},
		{"only kept", 3, fields{"lines": nil}, "1000 none = 1000 5000 6000 -1000 unread:1, outside none"},
	} {
		s := withClosers(t)
		s.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store) values (1, 1, 2, 'A2', gen_random_uuid())")
		s.goes(t, ofShift(1, 1, "open", `,"amountSatang":5000`), forCash(2, 1000), ofShift(1, 4, "close", `,"amountSatang":5000`))
		more := maps.Clone(in)
		maps.Copy(more, c.more)
		said := took(c.n, 0, more) // as if it was kept before: BIL-03/S94
		s.run(t, fmt.Sprintf("insert into sale.sale_sent (shop_id, device_id, series, device_seq, event_id, why, body) select 1, 1, b ->> 'series', (b ->> 'seq')::bigint, (b ->> 'eventId')::uuid, 'return_failed', convert_to('%[1]s', 'UTF8') from (select '%[1]s'::json) x (b)", tidy([]byte(said))))
		s.brings(t, 1, "", said)
		equal(t, "BIL-03/S81 "+c.scenario, s.days(t), c.want)
	}
}

func TestReturnsAfterARestore(t *testing.T) {
	s, with := twice(t, func(shop) {})
	s.record(t, till, 1, bill(1, pieces(2, 1, 2, 1), pieces(2, 1, 2, 1)))
	by := func(n int32, staff int, lot int64) string {
		return took(int(n), 1, fields{"epoch": with.Epoch, "setAt": with.SetAt, "staffId": staff, "lines": lines(back(n, lot, 1, unchecked))})
	}
	mine, stranger := by(1, 1, 99), by(2, 3, 2)
	for range 2 {
		equal(t, "BIL-03/S83", s.brings(t, 1, "", mine, stranger), "ok ok")
	}
	equal(t, "BIL-03/S83 a number of now is of somebody else", s.rows(t, "select concat_ws(' ', coalesce(returned_by::text, '-'), (select string_agg(why, ' ') from sale.sale_check where return_id = r.id), (select lot_id from sale.sale_return_line where return_id = r.id)) from sale.sale_return r order by id"), "1 2, - return_staff_not_here 2")
}

func TestWhichLotsOfAReturnFromADevice(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/return-lots.json")
	var file struct {
		Cases []struct {
			Name    string
			Sold    [2]int32
			Returns []struct {
				Lines [][2]*int32
				Left  [2]int32
			}
		}
	}
	if err = cmp.Or(err, json.Unmarshal(text, &file)); err != nil || len(file.Cases) == 0 {
		t.Fatal("cases", err)
	}
	s, n := withClosers(t), 0
	s.receive(t, 2, 2, 500, new("2099-12-31"), nil)
	for i, c := range file.Cases {
		s.record(t, till, byte(i+1), bill(i+1, pieces(2, c.Sold[0]+c.Sold[1], 2, c.Sold[1], 1, c.Sold[0])))
		for _, r := range c.Returns {
			n++
			all, qty := []saleapi.BillReturnLine{}, int32(0)
			for _, l := range r.Lines {
				lot := int64(0)
				if l[0] != nil {
					lot = int64(*l[0]) + 1
				}
				all, qty = append(all, back(1, lot, *l[1], unchecked)), qty+*l[1]
			}
			is := s.brings(t, 1, "", took(n, byte(i+1), fields{"lines": all, "amountSatang": qty * 1000, "payments": inWays(int64(qty) * 1000)})) + " " + s.rows(t, last)
			left := s.rows(t, fmt.Sprintf(`select concat_ws(' ', %d - coalesce(sum(l.qty_base) filter (where l.lot_id = 1), 0), %d - coalesce(sum(l.qty_base) filter (where l.lot_id = 2), 0))
				from sale.sale_return_line l join sale.sale_return r on r.id = l.return_id where r.sale_id = (select max(id) from sale.sale)`, c.Sold[0], c.Sold[1]))
			equal(t, "BIL-03/S106 "+c.Name+", "+is, left+fmt.Sprint(" ", strings.Contains(is, "too_many") || strings.Contains(is, "amount_other")), fmt.Sprint(r.Left[0], r.Left[1], " ", false))
		}
	}
}
