package server

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestProductFromTillThroughHTTP(t *testing.T) {
	dbtest.Alone(t, "each source of the pending work has 1.5 seconds")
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
	asks("POS-03/S9", c.as(boss), "/api/pending", true, `],"kind":"product.from_till",`+waits)
	asks("POS-03/S9", c.as(boss), "/api/pending", true, `{"count":1,"isUrgent":false,"items":[`)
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

func TestTillProductsOneByOneThroughHTTP(t *testing.T) {
	dbtest.Alone(t, "comparing names has 0.9 seconds")
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	says := func(scenario, want string) {
		t.Helper()
		if _, body := c.send(t, c.as(boss), "GET", "/api/pending", ""); !strings.Contains(body, want) {
			t.Errorf("%s: no %s in %s", scenario, want, body)
		}
	}
	exec(`insert into org.device (shop_id, code, name, created_by) values (1, 'Y', 'made up one', 1), (2, 'Z', 'made up two', 1); insert into drugref.ingredient (code, name_en) values ('ING-90001', 'Made-up Product A');
		insert into catalog.product (organization_id, trade_name, kind, kind_at) select 1, case n when 3 then 'Made-up Product A' else 'ของสมมติ ' || n end, 'other', now() from generate_series(1, 201) n;
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product;
		insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product;
		insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) select 1, id, 'retail', 1, 2505, now(), 1 from catalog.product_unit where product_id = 1;
		insert into catalog.till_product (organization_id, product_id, from_shop, from_device, till_id, name, unit_name, price_satang, said_by, said_at, created_at)
			select 1, p.id, d.shop_id, d.id, gen_random_uuid(), 'ของสมมติ', 'ชิ้น', 100, 1, '2026-12-30T17:05:00Z', now() + p.id * interval '1 second' from catalog.product p join org.device d on d.code = case when p.id = 3 then 'Z' else 'Y' end`)
	const mine = `เครื่อง made up one · คนเพิ่ม ตามที่เครื่องบอก สมมติ เจ้าของ","openAt":"/catalog/products?fromTill=true\u0026ids=3\u0026ids=1\u0026ids=2\u0026`
	says("POS-03/S68 its price now, who, with what, and the address that opens it", `{"detail":"ราคาปลีก 25.05 บาท ต่อ 1 ชิ้น · `+mine)
	says("POS-03/S68 each opens another one", `\u0026ids=20\u0026open=2","since":"`)
	says("POS-03/S68 no price was set", `{"detail":"ยังไม่ได้ตั้งราคาปลีก · `+mine)
	says("POS-03/S68 of another shop", `{"count":201,"isUrgent":false,"items":[{"badge":"ชื่อคล้ายยา Made-up Product A","detail":"ยังไม่ได้ตั้งราคาปลีก · เพิ่มที่สาขาอื่น","isElsewhere":true,`)
	says("POS-03/S121 more than are compared", `แล้วตัวที่ค้างนานที่สุด · ตัวที่เพิ่มที่สาขาอื่นอยู่ท้ายของแต่ละกลุ่ม · เทียบชื่อยาเฉพาะ 200 ตัวที่ค้างนานที่สุด ที่เหลือยังไม่ได้เทียบ"`)
	exec("insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-prices', false)")
	says("POS-03/S68 may not see prices", `{"detail":"`+mine)
	says("POS-03/S68 of another shop, may not see prices", `"detail":"เพิ่มที่สาขาอื่น","isElsewhere":true,`)
	exec("revoke select on drugref.ingredient_alias from pharmaflow_app")
	says("POS-03/S121 the names cannot be compared", `"note":"ยังเทียบชื่อยาไม่ได้ จึงเรียงตามที่ค้างนานที่สุด ดูเองก่อนยืนยันว่าเป็นยาหรือไม่"`)
}
