package server

import (
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestWhoReadsGateReasons(t *testing.T) {
	c, owner := start(t, api.Spec)
	const pharmacist, own, noBills, accountant, asked = 5, 6, 7, 8, 9 // bill 1 is of the owner, 2 of own, and 3 of a shop of another legal entity
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope, license_no) values (1, 'สมมติ เภสัชกร', 'all', 'สมมติ 11'), (1, 'สมมติ เห็นบิลตัวเอง', 'own', 'สมมติ 12'), (1, 'สมมติ ไม่เห็นบิล', 'all', 'สมมติ 13'), (1, 'สมมติ บัญชี', 'all', null), (1, 'สมมติ ได้สิทธิ์เพิ่ม', 'all', null);
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist'), (1, 6, 'pharmacist'), (1, 7, 'pharmacist'), (1, 8, 'accountant'), (1, 9, 'accountant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 7, 'sell', false), (1, 7, 'view-sales-report', false), (1, 9, 'view-health', true);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) values (1, 1, gen_random_uuid(), 1, '{}', 'a', 1), (1, 1, gen_random_uuid(), 1, '{}', 'b', 6), (2, 2, gen_random_uuid(), 2, '{}', 'c', 4);
		insert into sale.sale_reason (shop_id, bill_event_id, device_id, pin_event_id, gates, staff_id, words, is_late) select shop_id, event_id, device_id, gen_random_uuid(), '{6}', 5, 'typed-reason', false from sale.sale`); err != nil {
		t.Fatal(err)
	}
	for _, one := range []struct {
		who, bill string
		staff     int64
		status    int
	}{
		{"a pharmacist", "1", pharmacist, 200}, {"who got the right", "1", asked, 200}, {"of their own", "2", own, 200},
		{"an owner", "1", boss, 403}, {"an accountant", "1", accountant, 403}, {"who may not open bills", "1", noBills, 403}, {"nobody", "1", 0, 401},
		{"of somebody else", "1", own, 404}, {"of another shop", "3", pharmacist, 404}, {"none", "99", pharmacist, 404},
	} {
		status, body := c.send(t, c.as(one.staff), "GET", "/api/bills/"+one.bill+"/gate-reasons", "")
		if status != one.status || strings.Contains(body, "typed-reason") != (status == 200) {
			t.Errorf("BIL-01/S269 %s, bill %s: %d %s", one.who, one.bill, status, body)
		}
	}
	for _, staff := range []int64{boss, pharmacist, accountant} {
		for _, path := range []string{"/api/bills/1", "/api/bills", "/api/bill-queue", "/api/bills/1/returns", "/api/bills/1/labels", "/api/pending"} {
			if _, body := c.send(t, c.as(staff), "GET", path, ""); strings.Contains(body, "typed-reason") || path == "/api/bills/1" && !strings.Contains(body, `"hasGateReasons":true`) {
				t.Errorf("BIL-01/S269 BIL-01/S271 %d reads %s: %s", staff, path, body)
			}
		}
	}
	var seen string
	if err := owner.QueryRow(t.Context(), "select string_agg(concat_ws(' ', shop_id, staff_id, entity_id), ', ' order by id) from platform.audit_log where action = 'bill.reasons_seen'").Scan(&seen); err != nil || seen != "1 5 1, 1 9 1, 1 6 2" {
		t.Errorf("BIL-01/S270 who looked: %q %v", seen, err)
	}
}

func TestWhoReadsGateReasonsOfTheQueue(t *testing.T) {
	c, owner := start(t, api.Spec)
	const pharmacist, own, noQueue, accountant = 5, 6, 7, 8 // event 1 is of this shop, and 2 of a shop of another legal entity
	const event = "00000000-0000-4000-8000-00000000000"
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope, license_no) values (1, 'สมมติ เภสัชกร', 'all', 'สมมติ 11'), (1, 'สมมติ เห็นบิลตัวเอง', 'own', 'สมมติ 12'), (1, 'สมมติ ไม่เห็นคิว', 'all', 'สมมติ 13'), (1, 'สมมติ บัญชี', 'all', null);
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist'), (1, 6, 'pharmacist'), (1, 7, 'pharmacist'), (1, 8, 'accountant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 7, 'refund', false), (1, 8, 'refund', true);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into sale.sale_sent (shop_id, device_id, device_seq, event_id, why, body) values (1, 1, 1, '`+event+`1', 'failed', '{}'), (2, 2, 1, '`+event+`2', 'failed', '{}');
		insert into sale.sale_reason (shop_id, bill_event_id, device_id, pin_event_id, gates, staff_id, words, is_late) select shop_id, event_id, device_id, gen_random_uuid(), '{6}', 5, 'typed-reason', false from sale.sale_sent`); err != nil {
		t.Fatal(err)
	}
	for _, one := range []struct {
		who, n string
		staff  int64
		status int
	}{
		{"a pharmacist", "1", pharmacist, 200}, {"an owner", "1", boss, 403}, {"who may not see health data", "1", accountant, 403}, {"who does not see the queue", "1", noQueue, 403}, {"nobody", "1", 0, 401},
		{"who sees only their own bills", "1", own, 404}, {"of another shop", "2", pharmacist, 404}, {"none", "3", pharmacist, 404},
	} {
		status, body := c.send(t, c.as(one.staff), "GET", "/api/bill-queue/gate-reasons?ref="+event+one.n+".0.1", "")
		if status != one.status || strings.Contains(body, "typed-reason") != (status == 200) {
			t.Errorf("BIL-01/S301 %s: %d %s", one.who, status, body)
		}
	}
	for staff, want := range map[int64]string{boss: `"hasGateReasons":true`, accountant: `"hasGateReasons":true`, pharmacist: `"gateReasonCount":1`} {
		if _, body := c.send(t, c.as(staff), "GET", "/api/bill-queue", ""); !strings.Contains(body, want) || strings.Contains(body, "gateReasonCount") != (staff == pharmacist) || strings.Contains(body, "typed-reason") {
			t.Errorf("BIL-01/S300 %d reads the queue: %s", staff, body)
		}
	}
	var seen string
	if err := owner.QueryRow(t.Context(), "select string_agg(concat_ws(' ', shop_id, staff_id, entity), ', ' order by id) from platform.audit_log where action = 'bill.reasons_seen'").Scan(&seen); err != nil || seen != "1 5 sale.sale_sent" {
		t.Errorf("BIL-01/S302 who looked: %q %v", seen, err)
	}
}
