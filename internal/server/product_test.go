package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

// The made-up pharmacist with a licence number, whom only this test has.
const pharm = 5

const madeUpDrug = `{"confirm": false, "details": {"kind": "drug", "legalClass": "general", "tradeName": "Made-up Tab", "nameTh": null, "genericName": null, "strengthText": null,
	"dosageForm": null, "route": null, "isKit": false, "ingredientsKnown": "unknown", "ingredients": [], "manufacturer": null, "registrationNo": null, "baseUnit": "เม็ด"}}`

func TestProductsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัช', 'MADE-UP-5');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist')`); err != nil {
		t.Fatal(err)
	}
	confirmed := strings.Replace(madeUpDrug, `"confirm": false`, `"confirm": true`, 1)
	change := func(version, body string) string { return strings.Replace(body, "{", `{"version": `+version+", ", 1) }
	for _, one := range []struct {
		scenario           string
		staff              int64
		method, path, body string
		status             int
		want               string
	}{
		{"PRD-03/S13", 0, "POST", "/api/products", madeUpDrug, http.StatusUnauthorized, ""},
		{"PRD-03/S13", helper, "POST", "/api/products", madeUpDrug, http.StatusForbidden, `"forbidden"`},
		{"PRD-03/S5", boss, "POST", "/api/products", confirmed, http.StatusForbidden, `"pharmacist_only"`},
		{"PRD-03/S19", helper, "GET", "/api/product-choices", "", http.StatusForbidden, `"forbidden"`},
		{"PRD-03/S19", boss, "GET", "/api/product-choices", "", http.StatusOK, `{"code":"oral","nameTh":null}`},
		{"PRD-03/S20", helper, "GET", "/api/ingredients?q=a", "", http.StatusForbidden, `"forbidden"`},
		{"PRD-03/S20", boss, "GET", "/api/ingredients?q=-", "", http.StatusUnprocessableEntity, `"field":"q"`},
		{"PRD-03/S14", boss, "GET", "/api/products/1", "", http.StatusNotFound, `"not_found"`},
		{"PRD-03/S1", boss, "POST", "/api/products", madeUpDrug, http.StatusCreated, `{"id":1}`},
		{"PRD-01/S8", boss, "POST", "/api/products/1/shop", `{"version": 0, "baseUnit": "เม็ด", "storagePlace": null, "reorderPoint": null}`, http.StatusNoContent, ""},
		{"PRD-03/S13", helper, "GET", "/api/products/1", "", http.StatusForbidden, `"forbidden"`},
		{"PRD-03/S13", helper, "POST", "/api/products/1/change", change("1", madeUpDrug), http.StatusForbidden, `"forbidden"`},
		{"PRD-03/S5", boss, "POST", "/api/products/1/change", change("1", confirmed), http.StatusForbidden, `"pharmacist_only"`},
		{"PRD-03/S5", boss, "GET", "/api/products/1", "", http.StatusOK, `"canSell":false,"cannotSellBecause":["not_confirmed"],"checkedAt":null`},
		{"PRD-03/S6", pharm, "POST", "/api/products/1/change", change("1", confirmed), http.StatusNoContent, ""},
		{"PRD-03/S6", boss, "GET", "/api/products/1", "", http.StatusOK, `"canSell":true,"cannotSellBecause":[],"checkedAt":"2`},
		{"PRD-03/S21", boss, "GET", "/api/products/1", "", http.StatusOK, `"checkedBy":"สมมติ เภสัช"`},
		{"PRD-03/S12", boss, "POST", "/api/products/1/change", change("1", strings.Replace(madeUpDrug, "Tab", "Cap", 1)), http.StatusConflict, `"changed"`},
		{"PRD-03/S2", boss, "POST", "/api/products", strings.Replace(madeUpDrug, "Made-up Tab", "", 1), http.StatusUnprocessableEntity, `"field":"details.tradeName"`},
	} {
		status, body := c.send(t, c.as(one.staff), one.method, one.path, one.body)
		if status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %d %s %s: %d %s", one.scenario, one.staff, one.method, one.path, status, body)
		}
		if status == http.StatusOK && one.path == "/api/products/1" {
			var in struct{ Details json.RawMessage }
			if err := json.Unmarshal([]byte(body), &in); err != nil || !strings.Contains(string(in.Details), `"manufacturer":null`) {
				t.Errorf("PRD-03/S1 what is not known: %v %s", err, body)
			}
		}
	}
	var n int
	if err := owner.QueryRow(t.Context(), "select count(*) from catalog.product").Scan(&n); err != nil || n != 1 {
		t.Errorf("PRD-03/S13 %d products, want 1: %v", n, err)
	}
}

func TestProductsOfAShopThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const inShop = `{"version": 0, "baseUnit": "เม็ด", "storagePlace": "A-2", "reorderPoint": 5}`
	const suspend = `{"version": 1, "suspend": true, "reason": "สมมติ รอตรวจ"}`
	for _, one := range []struct {
		scenario           string
		staff              int64
		method, path, body string
		status             int
		want               string
	}{
		{"PRD-01/S8", boss, "POST", "/api/products", madeUpDrug, http.StatusCreated, `{"id":1}`},
		{"PRD-01/S12", helper, "POST", "/api/products/1/shop", inShop, http.StatusForbidden, `"forbidden"`},
		{"PRD-01/S9", boss, "POST", "/api/products/1/suspend", suspend, http.StatusNotFound, `"not_in_shop"`},
		{"PRD-01/S8", boss, "POST", "/api/products/1/shop", inShop, http.StatusNoContent, ""},
		{"PRD-01/S12", helper, "POST", "/api/products/1/suspend", suspend, http.StatusForbidden, `"forbidden"`},
		{"PRD-01/S9", boss, "POST", "/api/products/1/suspend", suspend, http.StatusNoContent, ""},
		{"PRD-01/S9", boss, "GET", "/api/products/1", "", http.StatusOK, `"shop":{"reorderPoint":5,"storagePlace":"A-2","suspendedBecause":"สมมติ รอตรวจ","version":2}`},
		{"PRD-01/S4", helper, "GET", "/api/products?status=can_sell", "", http.StatusOK, `{"products":[]}`},
		{"PRD-01/S4", helper, "GET", "/api/products?status=all&kind=tobacco", "", http.StatusUnprocessableEntity, `"field":"status"`},
		{"PRD-01/S7", 0, "GET", "/api/products", "", http.StatusUnauthorized, ""},
	} {
		status, body := c.send(t, c.as(one.staff), one.method, one.path, one.body)
		if status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %d %s %s: %d %s", one.scenario, one.staff, one.method, one.path, status, body)
		}
	}
	// The whole answer: a field that is added here is for everybody.
	const all = `{"products":[{"baseUnit":"เม็ด","canSell":false,"cannotSellBecause":["not_confirmed","suspended"],"genericName":null,"id":1,"isChecked":false,"kind":"drug","legalClass":"general","nameTh":null,"storagePlace":"A-2","strengthText":null,"tradeName":"Made-up Tab"}]}`
	if status, body := c.send(t, c.as(helper), "GET", "/api/products?q=made", ""); status != http.StatusOK || strings.TrimSpace(body) != all {
		t.Errorf("PRD-01/S7 %d %s", status, body)
	}
	var n int
	if err := owner.QueryRow(t.Context(), "select count(*) from catalog.shop_product where version = 2").Scan(&n); err != nil || n != 1 {
		t.Errorf("PRD-01/S12 %d rows, want 1 that was saved twice: %v", n, err)
	}
}
