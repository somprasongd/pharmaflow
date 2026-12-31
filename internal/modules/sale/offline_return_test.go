package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// alone writes one piece of line 1 of bill 1 that device 1 took back for 10 baht while it had no server, as the server will. by: null when nobody knows. No reason, and one thing to look at.
func alone(n int, by, at, series string, seq int) string {
	return fmt.Sprintf(`select set_config('pf.staff_id', '', true), set_config('pf.job', 'offline-returns', true), set_config('pf.shop_id', '1', true), set_config('pf.device_id', '1', true), set_config('pf.action', 'bill.returned', true);
		insert into sale.sale_return (legal_entity_id, sale_id, n, return_no, event_id, content_hash, content, returned_by, happened_at, amount, series, device_seq) values (1, 1, %d, 'RF-ALONE-%[1]d', gen_random_uuid(), '', '{"reason":"made-up-reason"}', %s, %s, 1000, '%s', %d);
		insert into sale.sale_return_line (return_id, line_id, lot_id, qty_base, condition) select max(id), 1, 1, 1, 'unchecked' from sale.sale_return;
		insert into sale.sale_return_payment (return_id, method, amount) select max(id), 'cash', 1000 from sale.sale_return;
		insert into sale.sale_check (sale_id, return_id, line_id, why, qty) select 1, max(id), 1, 'return_made_up', 1 from sale.sale_return`, n, by, at, series, seq)
}

func TestAReturnMadeAloneStays(t *testing.T) {
	s := setupReturns(t)
	s.run(t, alone(1, "1", "'2026-08-01 10:03+07'", "A", 3))
	s.run(t, alone(2, "null", "null", "A", 4))
	equal(t, "BIL-03/S64", s.rows(t, "select concat_ws(' ', coalesce(created_by::text, '-'), coalesce(returned_by::text, '-'), coalesce(reason, '-'), convert_from(content, 'utf8'), happened_at is null, listed_at = coalesce(happened_at, created_at)) from sale.sale_return order by id"),
		`- 1 - {"reason":"made-up-reason"} f t, - - - {"reason":"made-up-reason"} t t`)
	equal(t, "BIL-03/S64 the same reason of two returns", s.rows(t, "select concat_ws(' ', return_id, why, qty) from sale.sale_check where return_id is not null order by id"), "1 return_made_up 1, 2 return_made_up 1")
	const as = "select set_config('pf.staff_id', '1', true), set_config('pf.shop_id', '1', true), set_config('pf.device_id', '1', true), set_config('pf.action', 'bill.returned', true); "
	with := func(more, values string) string {
		return "insert into sale.sale_return (legal_entity_id, sale_id, n, return_no, event_id, content_hash" + more + ") values (1, 1, 9, 'x', gen_random_uuid(), ''" + values + ")"
	}
	const whole, all = ", amount, reason", ", 0, 'x'"
	part := "; insert into sale.sale_return_%s (return_id, %s) select max(id), %s from sale.sale_return"
	for sql, want := range map[string]string{
		"update sale.sale_return set returned_by = 2":                                     "a return stays as it is",
		"update sale.sale_check set qty = 2":                                              "a bill stays as it is",
		"delete from sale.sale_check":                                                     "a bill stays as it is",
		"insert into sale.sale_check (sale_id, return_id, why) values (1, 1, 'return_x')": "a bill stays as it is",
		"insert into sale.sale_check (sale_id, why) values (1, 'x')":                      "a bill stays as it is",
		// With the server.
		with(", amount", ", 0"):   "sale_return_made",
		with(", reason", ", 'x'"): "sale_return_made",
		"select set_config('pf.staff_id', '', true); " + with(whole, all):                                                         "sale_return_made",
		with(whole+", happened_at", all+", now()"):                                                                                "sale_return_made",
		with(whole+", returned_by", all+", 1"):                                                                                    "sale_return_made",
		with(whole, all) + fmt.Sprintf(part, "line", "line_id, lot_id, qty_base, condition", "1, 1, 1, 'unchecked'"):              "says every amount",
		with(whole, all) + fmt.Sprintf(part, "payment", "method", "'cash'"):                                                       "says every amount",
		with(whole, all) + fmt.Sprintf(part, "payment", "amount", "1"):                                                            "says every amount",
		with(whole, all) + "; insert into sale.sale_check (sale_id, return_id, why) select 1, max(id), 'x' from sale.sale_return": "sale_check_word",
		// Alone.
		with(", content", ", '{}'"): "sale_return_made", // somebody stands there
		"select set_config('pf.staff_id', '', true); " + with(", content, happened_at", ", '{}', 'infinity'"): "sale_return_happened_at_check",
	} {
		if err := dbtest.Exec(t, s.pool, as+sql); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("BIL-03/S64 %s: %v", sql, err)
		}
	}
	const word = "insert into sale.sale (legal_entity_id, event_id, content, bill_no) values (1, gen_random_uuid(), '{}', 'x'); insert into sale.sale_check (sale_id, why%s) select max(id), %s from sale.sale"
	for _, sql := range []string{fmt.Sprintf(word, "", "'return_x'"), fmt.Sprintf(word, ", qty", "'x', 1")} {
		if err := dbtest.Exec(t, s.pool, as+sql); err == nil || !strings.Contains(err.Error(), "sale_check_word") {
			t.Errorf("BIL-03/S64 a reason of a bill: %v", err)
		}
	}
	s.record(t, second, 2, bill(2, pieces(2, 1, 1, 1)))
	if err := dbtest.Exec(t, s.pool, strings.Replace(alone(3, "1", "null", "A", 5), "why, qty) select 1,", "why, qty) select 2,", 1)); err == nil || !strings.Contains(err.Error(), "a bill stays as it is") {
		t.Errorf("BIL-03/S64 a reason of another bill: %v", err)
	}
}

func TestAReturnMadeAloneIsInItsShift(t *testing.T) {
	const at = "'2026-08-01 10:03+07'"
	unknown := func(paid string) string { // method and amount of each way. "": it says none
		one, more, _ := strings.Cut(alone(1, "1", at, "A", 3), "insert into sale.sale_return_payment")
		if _, checks, _ := strings.Cut(more, ";"); paid != "" {
			return one + "insert into sale.sale_return_payment (return_id, method, amount) select max(r.id), v.* from sale.sale_return r, (values (" + paid + ")) v (method, amount) group by v.method, v.amount;" + checks
		} else {
			return one + checks
		}
	}
	for _, one := range []struct{ scenario, sql, want string }{
		{"by its number", alone(1, "1", at, "A", 3), "0 1 cash:1000 = -1000 5000 4000 1000 missing:1, outside none"},
		{"by its number, with no time", alone(1, "1", "null", "A", 3), "0 1 cash:1000 = -1000 5000 4000 1000 missing:1, outside none"},
		{"by its time", alone(1, "1", at, "A2", 1), "0 1 cash:1000 = -1000 5000 4000 1000 missing:2 by_time:1, outside none"},
		{"by its time, and the next one is open", alone(1, "1", at, "A2", 1), "0 none = 0 0 0 null by_time:0, 0 1 cash:1000 = -1000 5000 4000 1000 missing:2 by_time:1, outside none"},
		{"nobody knows when, in a series that it was not opened in", alone(1, "1", "null", "A2", 1), "0 none = 0 0 0 null by_time:0, 0 none = 0 5000 5000 0 missing:2, outside 1 cash:1000"},
		{"a way that nobody knows", unknown("null, 1000"), "0 1 = 0 5000 5000 0 missing:1 cash_unknown:1, outside none"},
		{"an amount that nobody knows", unknown("'cash', null), ('cash', 300"), "0 1 cash:300 = -300 5000 4700 300 missing:1 cash_unknown:1, outside none"},
		{"nobody knows how it was paid", unknown(""), "0 1 = 0 5000 5000 0 missing:1 cash_unknown:1, outside none"},
		{"after it was closed", alone(1, "1", at, "A", 5), "0 none = 0 5000 5000 0 missing:2, outside none"},
	} {
		s := setupReturns(t)
		s.run(t, "insert into sale.bill_series (shop_id, device_id, n, name, store) values (1, 1, 2, 'A2', gen_random_uuid())")
		s.goes(t, ofShift(1, 1, "open", `,"amountSatang":5000`), ofShift(1, 4, "close", `,"amountSatang":5000`))
		if strings.HasPrefix(one.want, "0 none = 0 0 0") {
			s.goes(t, ofShift(2, 5, "open", `,"amountSatang":0`))
		}
		s.run(t, one.sql)
		equal(t, "BIL-03/S65 "+one.scenario, s.days(t), one.want)
		if one.scenario == "after it was closed" {
			day := new("2026-08-01")
			equal(t, "BIL-03/S65 outside, of the day when it was made", wentBack(s.shiftsFor(t, true, saleapi.ListShiftsParams{From: day, To: day, DeviceId: new(int64(1))}).Outside.Returns), "1 cash:1000")
		}
	}
}

func TestWhoGaveMoneyBackAloneDoesNotClose(t *testing.T) {
	s := withClosers(t)
	b := wrong(1, soaps(5, 1000))
	s.send(t, 1, event(1), "1", body(b))
	s.asBefore(t)
	counted := func(staff int64) (n string) {
		if err := dbtest.Read(t, s.db, of(staff).Actor, func(ctx context.Context, r db.Reader) error {
			all, err := CountToClose(ctx, r)
			n = fmt.Sprint(all)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := counted(3) + " " + counted(4)
	s.run(t, alone(1, "3", "now()", "A", 2))
	equal(t, "BIL-03/S66 who gave it back does not have it in the menu", before+", "+counted(3)+" "+counted(4), "1 1, 0 1")
	equal(t, "BIL-03/S66", s.closes(t, 3, s.ref(t, 3), why)+" "+s.closes(t, 4, s.ref(t, 4), why), "own_bill สมมติ สี่ false")
	s.run(t, "alter table sale.sale disable trigger keep; update sale.sale set created_at = now() - interval '2 days'")
	s.run(t, alone(2, "null", "now()", "A", 3))
	if since := s.page(t, of(4), nil).Entries[0].Since; time.Since(since) > time.Hour {
		t.Error("BIL-03/S66 the entry waits since the return came, not since the bill did: ", since)
	}
	equal(t, "BIL-03/S66 nobody knows who", s.closes(t, 4, s.ref(t, 4), why), "สมมติ สี่ unknown")
}

func TestAReturnMadeAloneCountsAsAnyOther(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 3, nil, nil)
	b := body(bill(1, soaps(3, 1000)))
	s.send(t, 1, event(1), "1", b)
	was := s.send(t, 1, event(1), "1", b)
	s.run(t, alone(1, "1", "now() - interval '40 minutes'", "A", 2))
	s.run(t, alone(2, "null", "null", "A", 3))
	equal(t, "BIL-03/S67 the bill again", s.send(t, 1, event(1), "1", b), was)
	out, err := s.returns(t.Context(), manager, true, 1)
	if err != nil {
		t.Fatal(err)
	}
	one, two := out.Returns[0], out.Returns[1]
	equal(t, "BIL-03/S67", fmt.Sprint(*one.StaffId, " ", *one.StaffName, " ", time.Since(*one.At).Round(10*time.Minute), " ", one.Reason == nil, " ", one.Lines[0].AmountSatang == nil), "1 สมมติ เจ้าของ 40m0s true true")
	equal(t, "BIL-03/S67 nobody knows who, or when", fmt.Sprint(two.StaffId == nil, two.StaffName == nil, two.At == nil, one.ReceivedAt == nil, " ", time.Since(*two.ReceivedAt).Round(10*time.Minute)), "true true true true 0s")
	equal(t, "BIL-03/S67 what is left", fmt.Sprint(out.Lines[0].Lots[0].ReturnedQty, " ", out.Lines[0].Lots[0].LeftQty, " ", *out.LeftSatang), "2 1 1000")
	equal(t, "BIL-03/S67 more than that", s.gives(t, till, 1, 1, asks(2000, back(1, 0, 2, unchecked))), "returned_too_many 1")
	equal(t, "BIL-03/S67 the last one", s.gives(t, till, 1, 2, asks(1000, back(1, 0, 1, unchecked))), "RF-RX-2569-12-A-000001-3 1000")
	equal(t, "BIL-03/S67 the trace", s.rows(t, "select concat_ws(' ', coalesce(after->>'returned_by', '-'), after->>'amount') from platform.audit_log where action = 'bill.returned' and entity = 'sale.sale_return' order by id"), "1 1000, - 1000, - 1000")

	s.run(t, strings.Replace(strings.Replace(alone(4, "1", "now()", "A", 5), "now(), 1000,", "now(), null,", 1), "'cash', 1000", "null, null", 1))
	out, err = s.returns(t.Context(), manager, true, 1)
	if err != nil {
		t.Fatal(err)
	}
	last := out.Returns[3]
	equal(t, "BIL-03/S67 nobody knows how much", fmt.Sprint(last.AmountSatang == nil, last.Payments[0].Method == nil, last.Payments[0].AmountSatang == nil, out.LeftSatang == nil, " ", *out.Why), "true true true true bill_amount_unknown")
}
