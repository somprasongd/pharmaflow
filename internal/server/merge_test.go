package server

import (
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestMergeThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), `insert into org.device (shop_id, code, name, created_by) values (1, 'Y', 'made up one', 1);
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist) values (1, 'ของสมมติ', 'food', 1, now(), false), (1, 'Made-up 2', 'food', 1, now(), false);
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product order by id;
		insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product;
		insert into catalog.till_product (organization_id, product_id, from_shop, from_device, till_id, name, unit_name, price_satang, said_by) select 1, 1, 1, id, gen_random_uuid(), 'ของสมมติ', 'ชิ้น', 100, 1 from org.device where code = 'Y';
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) select 1, 1, gen_random_uuid(), id, '{"lines":[{"name":"ของสมมติ 3","unitName":"ชิ้น","factor":1,"qty":1,"newProduct":"00000000-0000-4000-8000-000000000101"}],"newProducts":[{"id":"00000000-0000-4000-8000-000000000101","name":"ของสมมติ 3","unit":"ชิ้น","satang":300}]}', 'MADE-UP-1', 1 from org.device where code = 'Y';
		insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) values (1, 1, 1, 'ของสมมติ 3', 'ชิ้น', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	const merge, line, same = `{"version":1,"intoId":2,"intoVersion":1,"unitId":2}`, "/api/bills/1/lines/1/merge", `{"intoId":2,"intoVersion":1,"unitId":2}`
	for _, one := range []struct {
		scenario, before   string
		who                int64
		method, path, body string
		status             int
		want               string
	}{
		{"POS-03/S155 may not edit products", "", helper, "POST", "/api/products/1/merge", merge, 403, "forbidden"},
		{"POS-03/S174 may not edit products", "", helper, "POST", line, same, 403, "forbidden"},
		{"POS-03/S181 names the shop", "", boss, "POST", line, same, 409, `"shops":["`},
		{"POS-03/S159", "", boss, "POST", "/api/products/1/merge", merge, 409, `"shops":["`},
		{"POS-03/S155", "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 2, 'retail', 1, 100, now(), 1)", boss, "POST", "/api/products/1/merge", merge, 200, `{"isNowDrug":false}`},
		{"POS-03/S156", "", boss, "POST", "/api/products/1/merge", strings.Replace(merge, `"intoId":2`, `"intoId":1`, 1), 409, `"code":"same_product"`},
		{"POS-03/S166 may not edit products", "", helper, "GET", "/api/products/2/merged", "", 403, "forbidden"},
		{"POS-03/S166", "", boss, "GET", "/api/products/2/merged", "", 200, `"mergeId":1,`},
		{"POS-03/S166 only so much is asked to split them", "", boss, "GET", "/api/products/2/merged", "", 200, `"needsClassifier":false`},
		{"POS-03/S165 may not edit products", "", helper, "POST", "/api/products/1/split", `{"mergeId":1}`, 403, "forbidden"},
		{"POS-03/S165", "", boss, "POST", "/api/products/1/split", `{"mergeId":2}`, 404, `"code":"merge_not_found"`},
		{"POS-03/S165", "", boss, "POST", "/api/products/1/split", `{"mergeId":1}`, 204, ""},
		{"POS-03/S165", "", boss, "GET", "/api/products/2/merged", "", 200, `{"products":[]}`},
		{"POS-03/S173 it says more than it may", "", boss, "POST", line, strings.Replace(same, "{", `{"name":"other","tradeName":"other",`, 1), 200, `{"isNowDrug":false}`},
		{"POS-03/S173 the name of the bill", "", boss, "GET", "/api/products/2/merged", "", 200, `"tradeName":"ของสมมติ 3"`},
		{"POS-03/S182 no such line", "", boss, "POST", "/api/bills/1/lines/2/merge", same, 404, `"code":"line_not_found"`},
		{"POS-03/S183", "", boss, "GET", "/api/bills/1", "", 200, `"mergedInto":{"factor":1,"productId":2,`},
		{"POS-03/S157", "insert into stock.lot (shop_id, product_id) values (1, 1)", boss, "POST", "/api/products/1/merge", strings.Replace(merge, `"version":1`, `"version":2`, 1), 409, `"code":"had_lots"`},
	} {
		if _, err := owner.Exec(t.Context(), one.before); err != nil {
			t.Fatal(err)
		}
		if status, body := c.send(t, c.as(one.who), one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %s: %d %s", one.scenario, one.path, status, body)
		}
	}
}
