package server

import (
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestBillReturnsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const own, noSell, accountant = 5, 6, 7 // bill 1 is of the owner, 2 of own, and 3 of a shop of another legal entity
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ ขายไม่ได้', 'all'), (1, 'สมมติ บัญชี', 'all');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'owner'), (1, 6, 'owner'), (1, 7, 'accountant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 6, 'sell', false), (1, 6, 'view-sales-report', false);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) values (1, 1, gen_random_uuid(), 1, '{}', 'a', 1), (1, 1, gen_random_uuid(), 1, '{}', 'b', 5), (2, 2, gen_random_uuid(), 2, '{}', 'c', 4);
		select set_config('pf.staff_id', '1', true), set_config('pf.shop_id', '1', true), set_config('pf.action', 'bill.returned', true);
		insert into sale.sale_return (shop_id, legal_entity_id, sale_id, n, return_no, event_id, content_hash, reason, amount, device_id) select 1, 1, n, 1, 'MADE-UP', gen_random_uuid(), '', 'typed-reason', 0, 1 from generate_series(1, 2) n`); err != nil {
		t.Fatal(err)
	}
	atTill := c.as(own)
	atTill.who.Device = 1
	if status, me := c.send(t, atTill, "GET", "/api/me", ""); status != 200 || !strings.Contains(me, `"salesScope":"own"`) {
		t.Errorf("BIL-03/S129 %d %s", status, me)
	}
	none := ""
	for _, one := range []struct {
		scenario  string
		who       *client
		bill      string
		status    int
		hasReason bool
	}{
		{"BIL-03/S8", c.as(boss), "1", 200, true}, {"BIL-03/S8", c.as(own), "2", 200, true}, {"BIL-03/S8", c.as(accountant), "1", 200, false},
		{"BIL-03/S9", c.as(boss), "99", 404, false}, {"BIL-03/S9", c.as(boss), "3", 404, false}, {"BIL-03/S9", c.as(own), "1", 404, false},
		{"BIL-03/S9", c.as(noSell), "1", 403, false}, {"BIL-03/S9", c.as(0), "1", 401, false},
	} {
		status, body := c.send(t, one.who, "GET", "/api/bills/"+one.bill+"/returns", "")
		if status != one.status || strings.Contains(body, "MADE-UP") != (status == 200) || strings.Contains(body, "reason") != one.hasReason || strings.Contains(body, "typed-reason") != one.hasReason {
			t.Errorf("%s %d asks for bill %s: %d %s", one.scenario, one.who.who.Staff, one.bill, status, body)
		}
		got, labels := c.send(t, one.who, "GET", "/api/bills/"+one.bill+"/labels", "")
		if labels, _, _ = strings.Cut(labels, `"requestId"`); got != status || (status == 200) != strings.Contains(labels, `"prints":[]`) || status == 404 && !strings.HasPrefix(body, labels) {
			t.Errorf("LBL-04/S17 %d asks for the labels of bill %s: %d %s", one.who.who.Staff, one.bill, got, labels)
		}
		if status == 404 {
			if body, _, _ = strings.Cut(body, `"requestId"`); none == "" {
				none = body
			} else if body != none {
				t.Errorf("%s bill %s has another answer than none: %s", one.scenario, one.bill, body)
			}
		}
	}

	const printed = `insert into sale.label_print (shop_id, print_id, content_hash, bill_event_id, device_id, is_before_sale, checks, has_person) select 1, gen_random_uuid(), '', event_id, 1, false, '{}', true from sale.sale where id = 1;
		insert into sale.label_print_person (shop_id, id, name) values (1, 1, 'สมมติ ผู้รับยา');`
	if _, err := owner.Exec(t.Context(), printed); err != nil {
		t.Fatal(err)
	}
	for _, one := range []struct {
		who    int64
		right  string
		isSeen bool
	}{{boss, "view-health", true}, {accountant, "receive-debts", false}, {accountant, "view-health", true}, {accountant, "sell", true}} { // the owner has the right to sell, and has not the first one
		if _, err := owner.Exec(t.Context(), "with old as (delete from org.staff_permission where staff_id = 7) insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, $1, $2, $3)", one.who, one.right, one.who == accountant); err != nil {
			t.Fatal(err)
		}
		status, got := c.send(t, c.as(one.who), "GET", "/api/bills/1/labels", "")
		if status != 200 || strings.Contains(got, `"name":"สมมติ ผู้รับยา"`) != one.isSeen || strings.Contains(got, `"isPersonHidden":true`) == one.isSeen {
			t.Errorf("LBL-04/S22 %d with %s: %d %s", one.who, one.right, status, got)
		}
	}
}
