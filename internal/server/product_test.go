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
		{"PRD-03/S14", boss, "GET", "/api/products/1", "", http.StatusNotFound, `"not_found"`},
		{"PRD-03/S1", boss, "POST", "/api/products", madeUpDrug, http.StatusCreated, `{"id":1}`},
		{"PRD-03/S13", helper, "GET", "/api/products/1", "", http.StatusForbidden, `"forbidden"`},
		{"PRD-03/S13", helper, "POST", "/api/products/1/change", change("1", madeUpDrug), http.StatusForbidden, `"forbidden"`},
		{"PRD-03/S5", boss, "POST", "/api/products/1/change", change("1", confirmed), http.StatusForbidden, `"pharmacist_only"`},
		{"PRD-03/S5", boss, "GET", "/api/products/1", "", http.StatusOK, `"canSell":false,"cannotSellBecause":["not_confirmed"],"checkedAt":null`},
		{"PRD-03/S6", pharm, "POST", "/api/products/1/change", change("1", confirmed), http.StatusNoContent, ""},
		{"PRD-03/S6", boss, "GET", "/api/products/1", "", http.StatusOK, `"canSell":true,"cannotSellBecause":[],"checkedAt":"2`},
		{"PRD-03/S12", boss, "POST", "/api/products/1/change", change("1", strings.Replace(madeUpDrug, "Tab", "Cap", 1)), http.StatusConflict, `"changed"`},
		{"PRD-03/S2", boss, "POST", "/api/products", strings.Replace(madeUpDrug, "Made-up Tab", "", 1), http.StatusUnprocessableEntity, `"field":"details.tradeName"`},
	} {
		status, body := c.send(t, c.as(one.staff), one.method, one.path, one.body)
		if status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %d %s %s: %d %s", one.scenario, one.staff, one.method, one.path, status, body)
		}
		if status == http.StatusOK {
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
