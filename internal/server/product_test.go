package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/api"
)

// The made-up pharmacist with a licence number, whom only this test has.
const pharm = 5

const madeUpDrug = `{"confirm": false, "details": {"kind": "drug", "legalClass": "general", "tradeName": "Made-up Tab", "nameTh": null, "genericName": null, "strengthText": null,
	"dosageForm": null, "bottleMl": null, "route": null, "isKit": false, "ingredientsKnown": "unknown", "ingredients": [], "manufacturer": null, "registrationNo": null, "baseUnit": "เม็ด"}}`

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
		{"PRD-01/S9", boss, "GET", "/api/products/1", "", http.StatusOK, `"shop":{"isQuick":false,"reorderPoint":5,"storagePlace":"A-2","suspendedBecause":"สมมติ รอตรวจ","version":2}`},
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
	const all = `{"products":[{"baseUnit":"เม็ด","canSell":false,"cannotSellBecause":["not_confirmed","suspended"],"genericName":null,"id":1,"isChecked":false,"kind":"drug","legalClass":"general","nameTh":null,"pictureId":null,"pictureToCheck":false,"price":{"hasPrice":false,"startsAt":null},"storagePlace":"A-2","strengthText":null,"tradeName":"Made-up Tab","version":1}]}`
	if status, body := c.send(t, c.as(helper), "GET", "/api/products?q=made", ""); status != http.StatusOK || strings.TrimSpace(body) != all {
		t.Errorf("PRD-01/S7 %d %s", status, body)
	}
	var n int
	if err := owner.QueryRow(t.Context(), "select count(*) from catalog.shop_product where version = 2").Scan(&n); err != nil || n != 1 {
		t.Errorf("PRD-01/S12 %d rows, want 1 that was saved twice: %v", n, err)
	}
}

func TestUnitsAndBarcodesThroughHTTP(t *testing.T) {
	c, _ := start(t, api.Spec)
	const strip, code = `{"version": 1, "name": "แผง", "factor": 10}`, `{"version": 2, "barcode": "2000000000039"}`
	for _, one := range []struct {
		scenario           string
		staff              int64
		method, path, body string
		status             int
		want               string
	}{
		{"PRD-04/S1", boss, "POST", "/api/products", madeUpDrug, http.StatusCreated, `{"id":1}`},
		{"PRD-04/S7", helper, "POST", "/api/products/1/units", strip, http.StatusForbidden, `"forbidden"`},
		{"PRD-04/S2", boss, "POST", "/api/products/1/units", `{"version": 1, "name": "แผง", "factor": 1}`, http.StatusUnprocessableEntity, `"field":"factor"`},
		{"PRD-04/S1", boss, "POST", "/api/products/1/units", strip, http.StatusOK, `{"id":2}`},
		{"PRD-04/S7", helper, "GET", "/api/products/1/units", "", http.StatusForbidden, `"forbidden"`},
		{"PRD-04/S7", helper, "POST", "/api/products/1/units/2/change", strip, http.StatusForbidden, `"forbidden"`},
		{"PRD-04/S7", helper, "POST", "/api/products/1/units/2/retire", `{"version": 2}`, http.StatusForbidden, `"forbidden"`},
		{"PRD-05/S10", helper, "POST", "/api/products/1/units/2/barcodes", code, http.StatusForbidden, `"forbidden"`},
		{"PRD-05/S1", boss, "POST", "/api/products/1/units/2/barcodes", code, http.StatusOK, `{"barcode":"2000000000039","id":1}`},
		{"PRD-05/S11", boss, "POST", "/api/products/1/units/1/barcodes", `{"version": 2, "barcode": "2000000000046"}`, http.StatusConflict, `"changed"`},
		{"PRD-05/S3", boss, "POST", "/api/products/1/units/1/barcodes", `{"version": 3, "barcode": "2000000000039"}`, http.StatusConflict, `{"at":{"productId":1,"tradeName":"Made-up Tab","unit":"แผง"},"code":"barcode_taken"`},
		{"PRD-05/S7", helper, "GET", "/api/barcode?code=2000000000039", "", http.StatusOK, `"canScan":true,"canSell":false,"factor":10,"isConfirmed":true,"priceSatang":null,"product":{"baseUnit":"เม็ด"`},
		{"PRD-05/S8", helper, "GET", "/api/barcode?code=2000000000046", "", http.StatusNotFound, `"barcode_not_found"`},
		{"PRD-05/S10", 0, "GET", "/api/barcode?code=2000000000039", "", http.StatusUnauthorized, ""},
		{"PRD-05/S10", helper, "POST", "/api/products/1/barcodes/1/remove", `{"version": 3}`, http.StatusForbidden, `"forbidden"`},
		{"PRD-05/S5", boss, "POST", "/api/products/1/barcodes/1/remove", `{"version": 3}`, http.StatusNoContent, ""},
		{"PRD-04/S4", boss, "POST", "/api/products/1/units/2/change", `{"version": 4, "name": "แผง", "factor": 12}`, http.StatusOK, `{"id":3}`},
		{"PRD-04/S13", boss, "POST", "/api/products/1/units/0/change", `{"version": 5, "name": "ลัง", "factor": 500}`, http.StatusNotFound, `"unit_not_found"`},
		{"PRD-04/S5", boss, "POST", "/api/products/1/units/3/retire", `{"version": 5}`, http.StatusNoContent, ""},
		{"PRD-04/S5", boss, "GET", "/api/products/1/units", "", http.StatusOK, `{"units":[{"barcodes":[],"factor":1,"id":1,"isBase":true,"name":"เม็ด"}],"version":6}`},
	} {
		if status, body := c.send(t, c.as(one.staff), one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %d %s %s: %d %s", one.scenario, one.staff, one.method, one.path, status, body)
		}
	}
}

func TestWhatEverybodyReadsOfAPrice(t *testing.T) {
	c, _ := start(t, api.Spec)
	const units = "/api/products/1/units/1"
	later := time.Now().Add(24 * time.Hour).Format(time.RFC3339) // in the time zone of this machine, as the server answers
	set := func(version int, rest string) string {
		return fmt.Sprintf(`{"version": %d, "readAt": %q, "unit": "เม็ด", "baseUnit": "เม็ด", "priceType": "retail", "minQty": 1, "isTotal": false, %s}`, version, time.Now().Add(time.Minute).UTC().Format(time.RFC3339), rest)
	}
	send := func(path, body string) {
		t.Helper()
		if status, answer := c.send(t, c.as(boss), "POST", path, body); status >= http.StatusBadRequest {
			t.Fatal(path, status, answer)
		}
	}
	send("/api/products", madeUpDrug)
	send("/api/products/1/shop", `{"version": 0, "baseUnit": "เม็ด", "storagePlace": "A-2", "reorderPoint": 5}`)
	send(units+"/barcodes", `{"version": 1, "barcode": "2000000000039"}`)
	// The whole answer, of a product that has a price and of one that only gets one later: nothing comes in unseen.
	check := func(price, satang string) {
		t.Helper()
		product := `{"baseUnit":"เม็ด","canSell":false,"cannotSellBecause":["not_confirmed"],"genericName":null,"id":1,"isChecked":false,"kind":"drug","legalClass":"general","nameTh":null,"pictureId":null,"pictureToCheck":false,"price":` + price + `,"storagePlace":"A-2","strengthText":null,"tradeName":"Made-up Tab","version":2}`
		for path, want := range map[string]string{
			"/api/products":                   `{"products":[` + product + `]}`,
			"/api/barcode?code=2000000000039": `{"canScan":true,"canSell":false,"factor":1,"isConfirmed":true,"priceSatang":` + satang + `,"product":` + product + `,"unit":"เม็ด","unitId":1}`,
		} {
			if status, body := c.send(t, c.as(helper), "GET", path, ""); status != http.StatusOK || strings.TrimSpace(body) != want {
				t.Errorf("PRD-01/S131 PRD-01/S135 %s: %d %s, want %s", path, status, body, want)
			}
		}
	}
	send(units+"/prices", set(0, `"priceSatang": 7654321`))
	check(`{"hasPrice":true,"startsAt":null}`, "7654321") // a scan always told the price of its unit to who sells
	send(units+"/prices", set(1, `"priceSatang": null`))
	send(units+"/prices", set(2, `"priceSatang": 8765432, "startsAt": "`+later+`"`))
	check(`{"hasPrice":false,"startsAt":"`+later+`"}`, "null")
}

func TestPricesThroughHTTP(t *testing.T) {
	c, _ := start(t, api.Spec)
	later := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	readAt := fmt.Sprintf(`"readAt": %q`, time.Now().Add(time.Minute).UTC().Format(time.RFC3339)) // after all that is set here
	retail := func(version int, satang string) string {
		return fmt.Sprintf(`{"version": %d, %s, "unit": "เม็ด", "baseUnit": "เม็ด", "priceType": "retail", "minQty": 1, "priceSatang": %s, "isTotal": false`, version, readAt, satang)
	}
	cancel := fmt.Sprintf(`{"version": 2, %s, "unit": "เม็ด", "baseUnit": "เม็ด", "priceType": "retail", "minQty": 1, "startsAt": %q}`, readAt, later)
	const set = "/api/products/1/units/1/prices"
	for _, one := range []struct {
		scenario           string
		staff              int64
		method, path, body string
		status             int
		want               string
	}{
		{"PRD-08/S1", boss, "POST", "/api/products", madeUpDrug, http.StatusCreated, `{"id":1}`},
		{"PRD-08/S11", helper, "POST", set, retail(0, "1000") + "}", http.StatusForbidden, `"forbidden"`},
		{"PRD-08/S11", helper, "POST", set + "/cancel", cancel, http.StatusForbidden, `"forbidden"`},
		{"PRD-08/S11", helper, "GET", "/api/products/1/prices", "", http.StatusForbidden, `"forbidden"`},
		{"PRD-08/S11", helper, "GET", "/api/products/1/prices/history", "", http.StatusForbidden, `"forbidden"`},
		{"PRD-08/S2", boss, "POST", set, retail(0, "0") + "}", http.StatusUnprocessableEntity, `"field":"priceSatang"`},
		{"PRD-08/S1", boss, "POST", set, retail(0, "1000") + "}", http.StatusNoContent, ""},
		{"PRD-08/S4", boss, "POST", set, retail(1, "null") + fmt.Sprintf(`, "startsAt": %q}`, later), http.StatusNoContent, ""},
		{"PRD-08/S12", boss, "POST", set, retail(1, "1100") + "}", http.StatusConflict, `"changed"`},
		{"PRD-08/S4", boss, "GET", "/api/products/1/prices", "", http.StatusOK, `"later":[{"id":2,"isTotal":false,"minQty":1,"priceSatang":null`},
		{"PRD-08/S23", boss, "POST", set, strings.Replace(retail(2, "1100")+"}", `"unit": "เม็ด"`, `"unit": "แคปซูล"`, 1), http.StatusConflict, `"changed"`},
		{"PRD-08/S23", boss, "POST", set + "/cancel", strings.Replace(cancel, `"baseUnit": "เม็ด"`, `"baseUnit": "แคปซูล"`, 1), http.StatusConflict, `"changed"`},
		{"PRD-08/S26", boss, "POST", set, strings.Replace(retail(2, "1100")+"}", readAt, `"readAt": "2026-01-01T00:00:00.123456Z"`, 1), http.StatusConflict, `"changed"`},
		{"PRD-08/S26", boss, "POST", set + "/cancel", strings.Replace(cancel, readAt, `"readAt": "2026-01-01T00:00:00.123456Z"`, 1), http.StatusConflict, `"changed"`},
		{"PRD-08/S4", boss, "POST", set + "/cancel", cancel, http.StatusNoContent, ""},
		{"PRD-08/S5", boss, "GET", "/api/products/1/prices/history?before=3", "", http.StatusOK, `"price":{"id":2,`},
	} {
		if status, body := c.send(t, c.as(one.staff), one.method, one.path, one.body); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %d %s %s: %d %s", one.scenario, one.staff, one.method, one.path, status, body)
		}
	}
}
