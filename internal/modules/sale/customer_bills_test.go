package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const (
	patient, buyer = "00000000-0000-4000-8000-000000000201", "00000000-0000-4000-8000-000000000202"
)

// saying puts fields at the front of a bill, as a device would send it.
func saying(b Bill, fields string) string {
	return strings.Replace(body(b), "{", "{"+fields, 1)
}

// result is the answer without the number of the bill.
func result(t *testing.T, answer string) string {
	t.Helper()
	var out Sent
	if json.Unmarshal([]byte(answer), &out) != nil {
		return answer
	}
	return fmt.Sprint(out.Result, " ", out.Checks)
}

func (s shop) addFile(t *testing.T, entity, shop int64, key string) {
	t.Helper()
	s.run(t, fmt.Sprintf("insert into customer.customer (legal_entity_id, key, name, phone, created_shop_id, created_by, updated_by) values (%d, '%s', 'ลูกค้าสมมติ', '0000000001', %d, 1, 1)", entity, key, shop))
}

// ofCustomer is a page as it is sent, or why there is none.
func (s shop) ofCustomer(t *testing.T, who db.Actor, key string, page *string) (out saleapi.CustomerBillPage, all string) {
	t.Helper()
	err := dbtest.Within(t, "the bills of a customer", func(ctx context.Context) (err error) {
		out, err = s.customerBills(ctx, who, idOf(key), page)
		return err
	})
	if err != nil {
		return out, err.Error()
	}
	for _, b := range out.Bills {
		all += fmt.Sprint(b.ShopName, ":", *b.No, " ")
	}
	return out, fmt.Sprint(all, out.HasFile)
}

func TestABillSaysWhomItIsFor(t *testing.T) {
	s := setup(t)
	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct{ Customers json.RawMessage }
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	example := strings.Trim(strings.TrimSpace(string(file.Customers)), "{}") + ","
	s.addFile(t, 1, 1, patient)
	s.addFile(t, 2, 2, buyer) // of another legal entity
	without := result(t, s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 1)))))
	both := saying(bill(2, pieces(1, 1)), example)
	for _, one := range []struct{ what, text, want string }{
		{"CUS-02/S1 both, and CUS-02/S3 one of another legal entity", both, without},
		{"CUS-02/S2 again", both, strings.Replace(without, "recorded", "same", 1)},
		{"CUS-02/S2 for somebody else", strings.Replace(both, patient, buyer, 1), "other 1"},
	} {
		equal(t, one.what, result(t, s.send(t, 1, event(2), "2", one.text)), one.want)
	}
	for i, one := range []struct{ what, said string }{
		{"CUS-02/S1 one", `"buyerCustomer":"` + patient + `",`}, {"CUS-02/S3 nobody has it", `"customer":"00000000-0000-4000-8000-000000000999",`},
	} {
		n := 3 + i
		equal(t, one.what, result(t, s.send(t, 1, event(n), fmt.Sprint(n), saying(bill(n, pieces(1, 1)), one.said))), without)
	}
	equal(t, "CUS-02/S1 CUS-02/S2 kept once, and only the keys", s.rows(t, "select string_agg(concat_ws(' ', right(s.event_id::text, 1), c.role, right(c.customer_key::text, 3)), ', ' order by s.id, c.role desc) from sale.sale_customer c join sale.sale s on s.id = c.sale_id"),
		"2 patient 201, 2 buyer 202, 3 buyer 201, 4 patient 999")
	equal(t, "CUS-02/S1 a bill that says nothing is kept as before", s.rows(t, "select count(*)::text from sale.sale where event_id = '"+event(1)+"' and content::text not ilike '%customer%'"), "1")
	equal(t, "CUS-02/S3 no reason to look", s.rows(t, "select count(*)::text from sale.sale_check where why like '%customer%'"), "0")
	for _, sql := range []string{"update sale.sale_customer set role = 'buyer' where role = 'patient'", "delete from sale.sale_customer", "insert into sale.sale_customer (shop_id, legal_entity_id, sale_id, role, customer_key) select 1, 1, id, 'patient', gen_random_uuid() from sale.sale where event_id = '" + event(1) + "'"} {
		if err := dbtest.Exec(t, s.pool, sql); err == nil || !strings.Contains(err.Error(), "a bill stays as it is") {
			t.Errorf("CUS-02/S5 %s: %v", sql, err)
		}
	}
}

// A server from before a bill said whom it is for kept it without that, with all of it beside as unknown_fields. Or nobody could read it, and all of it waits.
func TestABillAgainAfterAnUpdate(t *testing.T) {
	s := setup(t)
	said := `"customer":"` + patient + `","buyerCustomer":"` + buyer + `",`
	plain := result(t, s.send(t, 1, event(99), "99", body(bill(99, pieces(1, 1)))))
	older := func(n int, text string) {
		t.Helper()
		equal(t, "the first time", result(t, s.send(t, 1, event(n), fmt.Sprint(n), text)), plain)
		s.run(t, fmt.Sprintf(`alter table sale.sale disable trigger keep; alter table sale.sale_sent disable trigger keep; alter table sale.sale_customer disable trigger keep; alter table sale.sale_check disable trigger keep;
			delete from sale.sale_customer c using sale.sale s where s.id = c.sale_id and s.event_id = '%[1]s'; update sale.sale set content = content - 'customer' - 'buyerCustomer' where event_id = '%[1]s';
			update sale.sale_sent set why = 'unknown_fields', body = convert_to('%[2]s', 'UTF8') where event_id = '%[1]s'; insert into sale.sale_check (shop_id, sale_id, why) select shop_id, id, 'unknown_fields' from sale.sale where event_id = '%[1]s';
			alter table sale.sale enable trigger keep; alter table sale.sale_sent enable trigger keep; alter table sale.sale_customer enable trigger keep; alter table sale.sale_check enable trigger keep`, event(n), text))
	}
	again := func(what string, n int, text, want string) {
		t.Helper()
		if got := result(t, s.send(t, 1, event(n), fmt.Sprint(n), text)); !strings.HasPrefix(got, want+" ") {
			t.Errorf("%s: %s", what, got)
		}
	}
	kept := func(n int) string {
		return s.rows(t, fmt.Sprintf("select concat_ws(' ', (select count(*) from sale.sale where event_id = '%[1]s'), (select count(*) from sale.sale_other o join sale.sale s on s.id = o.sale_id where s.event_id = '%[1]s'), (select count(*) from sale.sale_sent where event_id = '%[1]s' and body is not null))", event(n)))
	}
	text := saying(bill(1, pieces(1, 1)), said)
	older(1, text)
	for range 2 {
		again("CUS-02/S60 the same bill", 1, text, "same")
	}
	equal(t, "CUS-02/S60 one bill, and nothing else beside it", kept(1), "1 0 1")
	for i, other := range []string{strings.Replace(text, patient, buyer, 1), strings.Replace(text, `"total":`, `"total":1`, 1), strings.Replace(text, said, "", 1), strings.Replace(text, "{", `{"coupon":1,`, 1)} {
		n := 10 + i
		older(n, text)
		again(fmt.Sprint("CUS-02/S60 another one ", i), n, other, "other")
		again(fmt.Sprint("CUS-02/S60 and then the same ", i), n, text, "same")
	}
	older(20, strings.Replace(text, "{", `{"coupon":1,`, 1))
	again("CUS-02/S60 with something that nobody knows yet", 20, strings.Replace(text, "{", `{"coupon":1,`, 1), "same")
	again("CUS-02/S60 of which another one came", 20, strings.Replace(text, "{", `{"coupon":2,`, 1), "other")
	s.send(t, 1, event(30), "30", body(bill(30, pieces(1, 1))))
	again("CUS-02/S60 nobody was ever in it before", 30, saying(bill(30, pieces(1, 1)), said), "other")

	waits := saying(bill(2, pieces(1, 1)), said)
	s.run(t, fmt.Sprintf("insert into sale.sale_sent (shop_id, device_id, device_seq, event_id, why, body) values (1, 1, 2, '%s', 'failed', convert_to('%s', 'UTF8'))", event(2), waits))
	equal(t, "CUS-02/S61 it is no bill yet", kept(2), "0 0 1")
	again("CUS-02/S61 it is one now", 2, waits, "recorded")
	again("CUS-02/S61 once", 2, waits, "same")
	equal(t, "CUS-02/S61 one bill, and for whom", kept(2)+" "+s.rows(t, "select string_agg(c.role, ' ' order by c.role) from sale.sale_customer c join sale.sale s on s.id = c.sale_id where s.event_id = '"+event(2)+"'"), "1 0 1 buyer patient")
}

func TestWhomABillIsForThatCannotBeRead(t *testing.T) {
	s := setup(t)
	without := result(t, s.send(t, 1, event(99), "99", body(bill(99, pieces(1, 1)))))
	more := strings.Replace(without, without[len(without)-1:], string(without[len(without)-1]+1), 1)
	for i, said := range []string{
		`"customer":null,`, `"customer":"",`, `"customer":"SECRET",`, `"customer":{"name":"SECRET"},`, `"customer":1112223334,`, `"buyerCustomer":["SECRET"],`, `"CUSTOMER":"SECRET",`, `"cu\u017ftomer":"SECRET",`,
		`"customer":"` + strings.ReplaceAll(patient, "-", "") + `",`, `"customer":"` + strings.ReplaceAll(patient, "-", "x") + `",`, `"customer":"SECRET","customer":"` + patient + `",`,
	} {
		n := i + 1
		equal(t, "CUS-02/S4 "+said, result(t, s.send(t, 1, event(n), fmt.Sprint(n), saying(bill(n, pieces(1, 1)), said))), more)
		equal(t, "CUS-02/S4 in the queue for "+said, s.rows(t, "select string_agg(c.why, ' ') from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '"+event(n)+"' and c.why ~ 'customer|unknown_f'"), CustomerUnreadable)
	}
	equal(t, "CUS-02/S4 one of two can be read", result(t, s.send(t, 1, event(50), "50", saying(bill(50, pieces(1, 1)), `"customer":"SECRET","buyerCustomer":"`+buyer+`",`))), more)
	equal(t, "CUS-02/S4 only what was right is kept", s.rows(t, "select string_agg(role || right(customer_key::text, 3), ' ') from sale.sale_customer"), "buyer202")
	if got := s.rows(t, "select content::text from sale.sale union all select convert_from(body, 'UTF8') from sale.sale_sent where body is not null"); strings.Contains(got, "SECRET") || strings.Contains(got, "1112223334") {
		t.Errorf("CUS-02/S4 it is kept: %s", got)
	}
}

// listedFor makes one bill of a shop and of who sold it, on a day, for patient and buyer as said.
func listedFor(shop, entity, device, seller int64, no, day string, keys ...string) string {
	rows := []string{}
	for i, key := range keys {
		rows = append(rows, fmt.Sprintf("('%s', '%s'::uuid)", []string{"patient", "buyer"}[i], key))
	}
	return fmt.Sprintf(`with b as (insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, sold_at, seller_id, total) values (%d, %d, gen_random_uuid(), %d, '{}', '%s', '%s', %d, 100) returning id)
		insert into sale.sale_customer (shop_id, legal_entity_id, sale_id, role, customer_key) select %[1]d, %[2]d, b.id, r.role, r.key from b, (values %[7]s) r (role, key); `, shop, entity, device, no, day, seller, strings.Join(rows, ", "))
}

func TestBillsOfACustomer(t *testing.T) {
	s := setup(t)
	// Shops 3 to 6 are of the first legal entity, and shop 2 is not. 1 works in all of them: as an owner, and without the right to sell and to see the report in 4, and without that to see customers in 5. In 6 somebody else does.
	s.run(t, `insert into org.shop (legal_entity_id, name) values (1, 'three'), (1, 'four'), (1, 'five'), (1, 'six');
		insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ ไม่เห็นบิล', 'all');
		insert into org.staff_shop (shop_id, staff_id, role) values (2, 1, 'owner'), (3, 1, 'owner'), (4, 1, 'assistant'), (5, 1, 'assistant'), (6, 2, 'owner'), (1, 3, 'assistant'), (3, 3, 'assistant'), (1, 4, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (4, 1, 'sell', false), (4, 1, 'view-sales-report', false), (5, 1, 'view-customers', false), (1, 4, 'sell', false), (1, 4, 'view-sales-report', false);
		insert into org.device (shop_id, code, name, created_by) values (3, 'A', 'x', 1), (4, 'A', 'x', 1), (5, 'A', 'x', 1), (6, 'A', 'x', 1);`+
		listedFor(1, 1, 1, 1, "a", "2026-12-01T01:00Z", patient)+listedFor(3, 1, 4, 3, "b", "2026-12-02T01:00Z", patient, patient)+listedFor(1, 1, 1, 3, "c", "2026-12-03T01:00Z", buyer, patient)+
		listedFor(2, 2, 3, 1, "other entity", "2026-12-04T01:00Z", patient)+listedFor(4, 1, 5, 1, "no bills", "2026-12-04T01:00Z", patient)+listedFor(5, 1, 6, 1, "no customers", "2026-12-04T01:00Z", patient)+listedFor(6, 1, 7, 2, "no work", "2026-12-04T01:00Z", patient))
	s.addFile(t, 2, 2, patient)
	_, got := s.ofCustomer(t, till, patient, nil)
	equal(t, "CUS-02/S8 only another legal entity has the file, CUS-02/S3 and the bills are here", got, "one:c three:b one:a false")
	_, got = s.ofCustomer(t, till, "00000000-0000-4000-8000-000000000999", nil)
	equal(t, "CUS-02/S8 nobody has it", got, "false")
	s.addFile(t, 1, 1, patient)
	page, got := s.ofCustomer(t, till, patient, nil)
	equal(t, "CUS-02/S3 CUS-02/S6 CUS-02/S7 it came later", got, "one:c three:b one:a true")
	fields := map[string]any{}
	*page.Bills[1].SoldAt, page.Bills[1].ListedAt = page.Bills[1].SoldAt.UTC(), page.Bills[1].ListedAt.UTC()
	_ = json.Unmarshal([]byte(body(page.Bills[1])), &fields)
	delete(fields, "billId")
	equal(t, "CUS-02/S6 nothing of what was sold", body(fields), `{"listedAt":"2026-12-02T01:00:00Z","no":"b","shopId":3,"shopName":"three","soldAt":"2026-12-02T01:00:00Z","totalSatang":100}`)
	equal(t, "CUS-02/S7 no sign of others", body(page.Next), "null")

	_, got = s.ofCustomer(t, db.Actor{Shop: 1, Staff: 3, Device: 1}, patient, nil)
	equal(t, "CUS-02/S7 only their own", got, "one:c three:b true")
	_, got = s.ofCustomer(t, db.Actor{Shop: 1, Staff: 4, Device: 1}, patient, nil)
	equal(t, "CUS-02/S9 who sees no bills", got, "problem: forbidden")
	_, got = s.ofCustomer(t, db.Actor{Shop: 5, Staff: 1}, patient, nil)
	equal(t, "CUS-02/S9 lost after the request was let in, though another shop would let them", got, "problem: forbidden")
	_, got = s.ofCustomer(t, till, patient, new("x"))
	equal(t, "CUS-02/S6 no such page", got, errBadPage.Error())

	equal(t, "CUS-02/S10 each that got an answer", s.rows(t, "select concat_ws(' ', a.shop_id, a.staff_id, a.device_id, a.entity, c.legal_entity_id, a.change, a.before::text, a.after::text) from platform.audit_log a left join customer.customer c on c.id = a.entity_id where a.action = 'customer.bills_seen' order by a.id"),
		"1 1 1 event, 1 1 1 event, 1 1 1 customer.customer 1 event, 1 3 1 customer.customer 1 event")
	if Sentences[customerBillsSeen] == "" {
		t.Error("CUS-02/S10 no words for the trace")
	}

	many := ""
	for n := range onPage {
		many += listedFor([]int64{1, 3}[n%2], 1, []int64{1, 4}[n%2], 1, fmt.Sprint(n), "2026-12-05T01:00Z", patient) // all at one moment
	}
	s.run(t, many)
	first, _ := s.ofCustomer(t, till, patient, nil)
	if len(first.Bills) != onPage || first.Next == nil || *first.Bills[0].No != "49" || *first.Bills[onPage-1].No != "0" {
		t.Fatalf("CUS-02/S6 the first page: %s", body(first))
	}
	_, got = s.ofCustomer(t, till, patient, first.Next)
	equal(t, "CUS-02/S6 the second page", got, "one:c three:b one:a true")

	s.run(t, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on platform.audit_log for each row execute function public.fail()")
	if page, got := s.ofCustomer(t, till, patient, nil); !strings.Contains(got, "made up") || len(page.Bills) > 0 || page.Next != nil {
		t.Errorf("CUS-02/S10 an answer without a trace: %s %s", got, body(page))
	}
}

func TestBillsOfMergedFiles(t *testing.T) {
	s := setup(t)
	// Shop 3 is of this legal entity too. 1 works there, and 3 sees only their own bills.
	s.run(t, `insert into org.shop (legal_entity_id, name) values (1, 'three'); insert into org.device (shop_id, code, name, created_by) values (3, 'A', 'x', 1);
		insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ ไม่เห็นบิล', 'all');
		insert into org.staff_shop (shop_id, staff_id, role) values (3, 1, 'owner'), (1, 3, 'assistant'), (1, 4, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, 'sell', false), (1, 4, 'view-sales-report', false)`)
	s.addFile(t, 1, 1, patient)
	s.addFile(t, 1, 1, buyer)
	s.run(t, listedFor(1, 1, 1, 1, "a", "2026-12-01T01:00Z", patient)+listedFor(3, 1, 4, 1, "b", "2026-12-02T01:00Z", buyer)+listedFor(1, 1, 1, 3, "c", "2026-12-03T01:00Z", patient, buyer))
	const bills = "select string_agg(b::text, ' ' order by b.sale_id, b.role) from sale.sale_customer b"
	before := s.rows(t, bills)
	own, none, always := db.Actor{Shop: 1, Staff: 3, Device: 1}, db.Actor{Shop: 1, Staff: 4, Device: 1}, time.Time{}
	counts := func(who db.Actor, since time.Time) string {
		out := ""
		for _, key := range []string{patient, buyer} {
			n, err := s.CountCustomerBills(t.Context(), who, idOf(key), since)
			if err != nil {
				return err.Error()
			} else if n == nil {
				out += "- "
			} else {
				out += fmt.Sprint(*n, " ")
			}
		}
		return out
	}
	equal(t, "CUS-03/S14 each by itself", counts(till, always), "2 2 ")
	s.run(t, "insert into customer.customer_merge (legal_entity_id, customer_id, into_id, into_version, created_by) values (1, 1, 2, 1, 1)")
	equal(t, "CUS-03/S14 of all files, only their own, and who sees none", counts(till, always)+counts(own, always)+counts(none, always), "3 3 1 1 - - ")
	at := time.Date(2026, 12, 2, 1, 0, 0, 0, time.UTC)
	equal(t, "CUS-03/S17 of one key since a moment", counts(till, at)+counts(till, at.Add(time.Second))+counts(own, at)+counts(none, at), "1 2 1 1 1 1 - - ")

	const all = "one:c three:b one:a true "
	page, got := s.ofCustomer(t, till, patient, nil)
	equal(t, "CUS-03/S15 by the key of the merged one", got+" "+body(page.MainKey), all+`"`+buyer+`"`)
	page, got = s.ofCustomer(t, till, buyer, nil)
	equal(t, "CUS-03/S15 by that of the main one", got+" "+body(page.MainKey), all+"null")
	_, got = s.ofCustomer(t, own, patient, nil)
	equal(t, "CUS-03/S15 only their own", got, "one:c true")
	_, got = s.ofCustomer(t, none, patient, nil)
	equal(t, "CUS-03/S15 who sees no bills", got, "problem: forbidden")
	equal(t, "CUS-03/S15 every file in the trace", s.rows(t, "select string_agg(entity_id || ' ' || staff_id, ', ' order by id) from platform.audit_log where action = 'customer.bills_seen'"), "2 1, 1 1, 2 1, 1 1, 2 3, 1 3")

	late, without := bill(1, pieces(1, 1)), bill(2, pieces(1, 1))
	equal(t, "CUS-03/S16 a till that does not know it", result(t, s.send(t, 1, event(1), "1", saying(late, `"customer":"`+patient+`",`))), result(t, s.send(t, 1, event(2), "2", body(without))))
	equal(t, "CUS-03/S16 it is at the main one", counts(till, always), "4 4 ")
	s.run(t, "update customer.customer_merge set undone_at = now(), undone_by = 1")
	equal(t, "CUS-03/S17 each has its own again, with the late one", counts(till, always), "3 2 ")
	_, got = s.ofCustomer(t, till, buyer, nil)
	equal(t, "CUS-03/S17 the main one", got, "one:c three:b true")
	if after := s.rows(t, bills); !strings.HasPrefix(after, before) {
		t.Errorf("CUS-03/S15 a row of a bill changed: %s, before %s", after, before)
	}
}
