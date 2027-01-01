package server

import (
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestBillsOfCustomerThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const noCustomers, noBills, key = 5, 6, "00000000-0000-4000-8000-000000000201"
	// The bill is for a customer, and its content says so as a device sent it.
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name) values (1, 'สมมติ ไม่เห็นลูกค้า'), (1, 'สมมติ ไม่เห็นบิล');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'assistant'), (1, 6, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'view-customers', false), (1, 6, 'sell', false), (1, 6, 'view-sales-report', false);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into customer.customer (legal_entity_id, key, name, phone, created_shop_id, created_by, updated_by) values (1, '`+key+`', 'ลูกค้าสมมติ', '0000000001', 1, 1, 1);
		with b as (insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at, total) values (1, 1, gen_random_uuid(), 1, '{"customer":"`+key+`"}', 'MADE-UP-001', 1, '2026-12-01Z', 100) returning id)
			insert into sale.sale_customer (shop_id, legal_entity_id, sale_id, role, customer_key) select 1, 1, id, 'patient', '`+key+`' from b`); err != nil {
		t.Fatal(err)
	}
	const path = "/api/customers/" + key + "/bills"
	for _, one := range []struct {
		who    *client
		path   string
		status int
		want   string
	}{
		{c.as(boss), path, 200, `"no":"MADE-UP-001"`}, {c.as(boss), path, 200, `"hasFile":true`}, {c.as(boss), path + "?page=x", 422, ""}, {c.as(boss), "/api/customers/x/bills", 400, ""},
		{c.as(noCustomers), path, 403, ""}, {c.as(noBills), path, 403, ""}, {c.as(0), path, 401, ""}, {&client{}, path, 401, ""},
	} {
		if status, body := c.send(t, one.who, "GET", one.path, ""); status != one.status || !strings.Contains(body, one.want) || strings.Contains(body, "ลูกค้าสมมติ") || status != 200 && strings.Contains(body, "MADE-UP") {
			t.Errorf("CUS-02/S6 CUS-02/S9 %d asks %s: %d %.300s, want %d %s", one.who.who.Staff, one.path, status, body, one.status, one.want)
		}
	}
	for _, path := range []string{"/api/bills?from=2026-12-01&to=2026-12-01", "/api/bills/1"} {
		if status, body := c.send(t, c.as(boss), "GET", path, ""); status != 200 || !strings.Contains(body, "MADE-UP-001") || strings.Contains(strings.ToLower(body), "customer") || strings.Contains(body, key) {
			t.Errorf("CUS-02/S11 %s tells of a customer: %s", path, fmt.Sprint(status, " ", body))
		}
	}
}
