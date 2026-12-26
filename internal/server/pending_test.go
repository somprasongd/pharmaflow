package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestPendingWorkThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	// Shop 1: a drug that waits, two that can be sold, and one topic that is open. Shop 2: more of each.
	exec(`insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัช', 'MADE-UP-5');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist');
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, legal_class, needs_pharmacist)
			select 1, 'Made-up ' || n, 'drug', 1, now(), 'general', n in (1, 4, 5) from generate_series(1, 6) n;
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'เม็ด', 1, true from catalog.product;
		insert into catalog.shop_product (shop_id, product_id) select case when id < 4 then 1 else 2 end, id from catalog.product;
		insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', true, 'สมมติ', now(), 1, 1),
			(2, 'drug_bulk_price', true, 'สมมติ', now(), 4, 4), (2, 'drug_item_discount', true, 'สมมติ', now(), 4, 4)`)
	sees := func(scenario string, staff int64, status int, want string) (body string) {
		t.Helper()
		got, body := c.send(t, c.as(staff), "GET", "/api/pending", "")
		var all []struct {
			Kind  string
			Count json.Number
		}
		short := ""
		if got == http.StatusOK {
			if err := json.Unmarshal([]byte(body), &all); err != nil {
				t.Fatal(err)
			}
			for _, one := range all {
				short += one.Kind + " " + one.Count.String() + ";"
			}
		}
		if got != status || short != want {
			t.Errorf("%s %d sees %d %s, want %s", scenario, staff, got, short, want)
		}
		return body
	}
	body := sees("SYS-07/S5", pharm, http.StatusOK, "product.waiting 1;product.unchecked 2;")
	if !strings.Contains(body, `{"count":1,"isUrgent":true,"kind":"product.waiting","openAt":"/catalog/products?status=cannot_sell","title":"สินค้าที่รอเภสัชกรยืนยัน ยังขายไม่ได้"}`) {
		t.Errorf("SYS-07/S1 %s", body)
	}
	sees("SYS-07/S5", boss, http.StatusOK, "topic.unconfirmed 1;")
	if body := sees("SYS-07/S5", helper, http.StatusOK, ""); strings.TrimSpace(body) != "[]" {
		t.Errorf("SYS-07/S4 nothing to do: %s", body)
	}
	sees("SYS-07/S8", 0, http.StatusUnauthorized, "")
	for _, one := range pending {
		filter, isList := strings.CutPrefix(one.OpenAt, "/catalog/products?")
		if !isList {
			continue
		}
		want := map[string]int{"product.waiting": 1, "product.unchecked": 2}[one.Kind]
		if status, body := c.send(t, c.as(pharm), "GET", "/api/products?"+filter, ""); status != http.StatusOK || strings.Count(body, `"id":`) != want {
			t.Errorf("SYS-07/S2 the list that %s opens: %d %s", one.Kind, status, body)
		}
	}
	exec("insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'edit-products', false)")
	sees("SYS-07/S5", pharm, http.StatusOK, "")
}
