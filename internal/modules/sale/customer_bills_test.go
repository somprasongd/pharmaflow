package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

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
