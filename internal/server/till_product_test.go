package server

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestProductFromTillThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const id = "00000000-0000-4000-8000-000000000001"
	if _, err := owner.Exec(t.Context(), `insert into org.device (shop_id, code, name, created_by) values (1, 'Y', 'made up one', 1), (1, 'Z', 'made up two', 1);
		insert into catalog.product (organization_id, trade_name, kind, kind_at) values (1, 'ของสมมติ', 'other', now());
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at) values (1, 'Made-up 2', 'food', 1, now());
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product;
		insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product;
		insert into catalog.till_product (organization_id, product_id, from_shop, from_device, till_id, name, unit_name, price_satang, said_by, said_at) select 1, 1, 1, id, '`+id+`', 'ของสมมติ', 'ชิ้น', 100, 1, '2026-12-30T17:05:00Z' from org.device where code = 'Y'`); err != nil {
		t.Fatal(err)
	}
	var first, second int64
	if err := owner.QueryRow(t.Context(), "select min(id) filter (where code = 'Y'), min(id) filter (where code = 'Z') from org.device").Scan(&first, &second); err != nil {
		t.Fatal(err)
	}
	const waits = `"openAt":"/catalog/products?fromTill=true","title":"สินค้าที่เพิ่มจากหน้าขาย ยังไม่ได้เติมข้อมูลหรือยังไม่ยืนยันบาร์โค้ด"`
	asks := func(scenario string, who *client, path string, has bool, want string) {
		t.Helper()
		if status, body := c.send(t, who, "GET", path, ""); status != http.StatusOK || strings.Contains(body, want) != has {
			t.Errorf("%s %s: %d %s", scenario, path, status, body)
		}
	}
	asks("POS-03/S9", c.as(boss), "/api/pending", true, `{"count":1,"isUrgent":false,"kind":"product.from_till",`+waits)
	asks("POS-03/S9 may not edit products", c.as(helper), "/api/pending", false, "product.from_till")
	asks("POS-03/S9 the list", c.as(boss), "/api/products?fromTill=true", true, "ของสมมติ")
	asks("POS-03/S9 the list", c.as(boss), "/api/products?fromTill=true", false, "Made-up 2")
	saidAt := time.Date(2026, 12, 30, 17, 5, 0, 0, time.UTC).Local().Format(time.RFC3339) // the clock of the machine
	asks("POS-03/S11", c.as(boss), "/api/products/1", true, `"fromTill":{"saidAt":"`+saidAt+`","saidBy":"`)
	asks("POS-03/S11 another one", c.as(boss), "/api/products/2", false, "fromTill")

	device := func(id int64) *client { return &client{who: org.Session{Actor: db.Actor{Shop: 1, Device: id}}} }
	asks("POS-03/S12", device(first), "/api/sale-set", true, `"tillId":"`+id+`"`)
	asks("POS-03/S12 another device", device(second), "/api/sale-set", true, "ของสมมติ")
	asks("POS-03/S12 another device", device(second), "/api/sale-set", false, "tillId")
	if _, body := c.send(t, device(first), "GET", "/api/sale-set", ""); strings.Count(body, "tillId") != 1 {
		t.Errorf("POS-03/S12 a product that no till added has it: %s", body)
	}
}

func TestConfirmProductFromTillThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), `insert into org.device (shop_id, code, name, created_by) values (1, 'Y', 'made up one', 1); insert into catalog.product (organization_id, trade_name, kind, kind_at) values (1, 'ของสมมติ ก', 'other', now()), (1, 'ของสมมติ ข', 'other', now());
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product;
		insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product;
		insert into catalog.till_product (organization_id, product_id, from_shop, from_device, till_id, name, unit_name, price_satang, said_by) select 1, p.id, 1, d.id, gen_random_uuid(), p.trade_name, 'ชิ้น', 100, 1 from org.device d, catalog.product p where d.code = 'Y'`); err != nil {
		t.Fatal(err)
	}
	for _, one := range []struct {
		scenario     string
		who          int64
		method, body string
		status       int
		want         string
	}{
		{"POS-03/S65 may not edit products", helper, "GET", "", http.StatusForbidden, "forbidden"},
		{"POS-03/S65 may not edit products", helper, "POST", `{"version":1}`, http.StatusForbidden, "forbidden"},
		{"POS-03/S60", boss, "GET", "", http.StatusOK, `"device":"made up one"`},
		{"POS-03/S71 a price that is not there", boss, "POST", `{"version":1,"priceSatang":100}`, http.StatusConflict, "changed"},
		{"POS-03/S61", boss, "POST", `{"version":1}`, http.StatusNoContent, ""},
	} {
		if status, body := c.send(t, c.as(one.who), one.method, "/api/products/1/from-till", one.body); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s: %d %s", one.scenario, status, body)
		}
	}
	if _, body := c.send(t, c.as(boss), "GET", "/api/products?fromTill=true", ""); strings.Contains(body, "ของสมมติ ก") || !strings.Contains(body, "ของสมมติ ข") {
		t.Errorf("POS-03/S61 the list has %s", body)
	}
	if _, err := owner.Exec(t.Context(), "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, $1, 'edit-products', true)", helper); err != nil {
		t.Fatal(err)
	}
	for body, want := range map[string]int{`{"version":1,"priceSatang":100}`: http.StatusForbidden, `{"version":1}`: http.StatusNoContent} {
		if status, answer := c.send(t, c.as(helper), "POST", "/api/products/2/from-till", body); status != want {
			t.Errorf("POS-03/S71 of who may not edit prices: %s got %d %s", body, status, answer)
		}
	}
}
