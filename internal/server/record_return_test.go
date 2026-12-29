package server

import (
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestReturnsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const own, noBills = 5, 6 // bill 1 is of the owner
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ ดูบิลไม่ได้', 'all'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'owner'), (1, 6, 'owner');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 6, 'sell', false), (1, 6, 'view-sales-report', false);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('a')), (2, 2, 4, sha256('b'));
		insert into catalog.product (organization_id, trade_name, kind, needs_pharmacist, kind_by, kind_at) values (1, 'Made-up A', 'household', false, 1, now()); insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'x', 1, true);
		insert into stock.lot (shop_id, product_id) values (1, 1);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) values (1, 1, gen_random_uuid(), 1, '{"total":3000,"cash":{"amount":3000},"lines":[{"total":3000}]}', 'MADE-UP', 1);
		insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty, qty_base, total) values (1, 1, 1, 1, 'Made-up A', 'x', 1, 3, 3, 3000);
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 1, 'sellable', 3, 'receive', 'purchase.made_up:1'), (1, 1, 'sellable', -3, 'sale', 'sale.sale_line:1')`); err != nil {
		t.Fatal(err)
	}
	const (
		key  = "00000000-0000-4000-8000-000000000001"
		good = `{"reason":"typed-reason","amountSatang":1000,"isVoid":false,"lines":[{"line":1,"lotId":null,"qty":1,"condition":"sellable"}],"payments":[{"method":"cash","channel":null,"amountSatang":1000}]}`
	)
	first := ""
	for _, one := range []struct {
		scenario        string
		shop, staff     int64
		bill, key, body string
		status          int
		want            string
	}{
		{"BIL-03/S23 nobody", 1, 0, "1", key, good, 401, ""},
		{"BIL-03/S23 may not refund", 1, helper, "1", key, good, 403, `"forbidden"`},
		{"BIL-03/S23 may refund and not open bills", 1, noBills, "1", key, good, 403, `"forbidden"`},
		{"BIL-03/S23 another shop", 2, 4, "1", key, good, 404, `"not_found"`},
		{"BIL-03/S23 a bill of somebody else", 1, own, "1", key, good, 404, `"not_found"`},
		{"BIL-03/S22 no key", 1, boss, "1", "", good, 400, ""},
		{"BIL-03/S19", 1, boss, "1", key, strings.Replace(good, "1000", "1", 1), 409, `"amountSatang":1000,"code":"amount_changed"`},
		{"BIL-03/S11", 1, boss, "1", key, good, 200, `"no":"RF-MADE-UP-1"`},
		{"BIL-03/S22 again", 1, boss, "1", key, good, 200, `"no":"RF-MADE-UP-1"`},
		{"BIL-03/S22 something else", 1, boss, "1", key, strings.Replace(good, "typed", "other", 1), 409, `"request_reused"`},
	} {
		who := in(one.shop, one.staff)
		who.who.Device, who.key = one.shop, one.key // the only one of the shop
		status, body := c.send(t, who, "POST", "/api/bills/"+one.bill+"/returns", one.body)
		if status != one.status || !strings.Contains(body, one.want) || strings.Contains(body, "reason") {
			t.Errorf("%s: %d %s", one.scenario, status, body)
		}
		if status == 200 && first == "" {
			first = body
		} else if status == 200 && body != first {
			t.Errorf("%s: %s and then %s", one.scenario, first, body)
		}
	}
	if status, body := c.send(t, c.as(boss), "POST", "/api/shop/change", `{"version":1,"details":{"name":"one","addressShort":null,"taxAddress":null,"province":null,"phone":"02","licenseNo":null,"licenseHours":null,"taxBranch":null}}`); status != 204 {
		t.Fatal(status, body)
	}
	for _, staff := range []int64{own, noBills} { // they manage the shop, so they see the rest
		if status, body := c.send(t, c.as(staff), "GET", "/api/trace", ""); status != 200 || strings.Count(body, `"at":`) != 1 || !strings.Contains(body, `"label":"โทรศัพท์"`) {
			t.Errorf("BIL-03/S24 the trace for %d: %d %s", staff, status, body)
		}
		if status, body := c.send(t, c.as(staff), "GET", "/api/trace?about=bill", ""); status != 200 || strings.TrimSpace(body) != `{"saves":[]}` {
			t.Errorf("BIL-03/S24 the trace of bills for %d: %d %s", staff, status, body)
		}
	}
	status, body := c.send(t, c.as(boss), "GET", "/api/trace", "")
	for _, want := range []string{"คืนสินค้าจากบิล", `"label":"เลขภายในของบิล"`, "10.00 บาท", "สมมติ เจ้าของ"} {
		if status != 200 || strings.Count(body, want) == 0 || strings.Contains(body, "typed-reason") {
			t.Errorf("BIL-03/S24 the trace without %s: %d %s", want, status, body)
		}
	}
}
