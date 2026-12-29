package server

import (
	"encoding/json"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

// What the server sends of a product that somebody typed is in test/cases/bottle.json, and web/src/local/sale-set.test.ts counts bottles of that one.
func TestBottleFromTheFormToTheTill(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัช', 'MADE-UP-5'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist');
		insert into drugref.ingredient (code, name_en) values ('ING-00221', 'Dextromethorphan'); insert into drugref.dosage_form (code, name_th, route, area) values ('oral_liquid', 'ยาน้ำสมมติ', 'oral', 'systemic') on conflict do nothing;
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1)`); err != nil {
		t.Fatal(err)
	}
	body := strings.NewReplacer(`"legalClass": "general"`, `"legalClass": "dangerous"`, "Made-up Tab", "Made-up Cough Syrup", `"dosageForm": null, "bottleMl": null`, `"dosageForm": "oral_liquid", "bottleMl": 60`, "เม็ด", "ขวด",
		`"ingredientsKnown": "unknown", "ingredients": []`, `"ingredientsKnown": "complete", "ingredients": [{"code": "ING-00221", "name": null, "strength": null, "strengthUnit": null, "perAmount": null, "perUnit": null}]`).Replace(madeUpDrug)
	confirmed := strings.Replace(body, `"confirm": false`, `"confirm": true`, 1)
	with := func(ml string) string { return strings.Replace(body, `"bottleMl": 60`, `"bottleMl": `+ml, 1) }
	for _, one := range []struct {
		staff      int64
		path, body string
		status     int
		want       string
	}{
		{boss, "", with("0"), http.StatusUnprocessableEntity, `"field":"details.bottleMl"`},
		{boss, "", with("60.5"), http.StatusBadRequest, ""},
		{pharm, "", confirmed, http.StatusCreated, `{"id":1}`},
		{boss, "/1/shop", `{"version": 0, "baseUnit": "ขวด", "storagePlace": null, "reorderPoint": null}`, http.StatusNoContent, ""},
	} {
		if status, answer := c.send(t, c.as(one.staff), "POST", "/api/products"+one.path, one.body); status != one.status || !strings.Contains(answer, one.want) {
			t.Fatalf("PRD-01/S120 %s %s: %d %s", one.path, one.body, status, answer)
		}
	}
	till := in(1, 0)
	till.who.Device = 1
	sent := func() map[string]any {
		t.Helper()
		status, answer := c.send(t, till, "GET", "/api/sale-set", "")
		var set struct{ Products []map[string]any }
		if err := json.Unmarshal([]byte(answer), &set); err != nil || len(set.Products) != 1 {
			t.Fatalf("POS-07/S39 %d %s: %v", status, answer, err)
		}
		return set.Products[0]
	}
	text, err := os.ReadFile("../../test/cases/bottle.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct{ Product map[string]any }
	if err := json.Unmarshal(text, &file); err != nil {
		t.Fatal(err)
	}
	first := sent()
	print := first["fingerprint"]
	if first["fingerprint"] = file.Product["fingerprint"]; !reflect.DeepEqual(first, file.Product) {
		plain, err := json.Marshal(first)
		t.Errorf("POS-07/S38 POS-07/S39 not as in the file: %s %v", plain, err)
	}

	if status, answer := c.send(t, c.as(boss), "POST", "/api/products/1/change", strings.Replace(with("100"), "{", `{"version": 1, `, 1)); status != http.StatusNoContent {
		t.Fatal("PRD-01/S122", status, answer)
	}
	now := sent()
	if why, _ := json.Marshal(now["cannotSellBecause"]); now["bottleMl"] != 100.0 || now["fingerprint"] == print || string(why) != `["not_confirmed"]` {
		t.Errorf("PRD-01/S122 POS-07/S38 the till gets %v", now)
	}
}
