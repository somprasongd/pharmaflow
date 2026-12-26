package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestCentralItemsThroughHTTP(t *testing.T) {
	c, _ := start(t, api.Spec)
	const supply = `{"baseUnit":"ชิ้น","classSources":"unknown","conditionText":null,"dosageForm":null,"genericName":null,"id":3,"ingredientsKnown":"none","kind":"medical_supply","labelClass":null,"legalClass":null,"manufacturer":"ผู้ผลิตสมมติ","nameTh":"ของใช้สมมติ","productId":`
	const find, one = "/api/central-items?q=%E0%B8%82%E0%B8%AD%E0%B8%87%E0%B9%83%E0%B8%8A%E0%B9%89", `{"sellHere": true, "confirm": false, "items": [{"id": 3, "baseUnit": null}]}`
	for _, one := range []struct {
		scenario           string
		staff              int64
		method, path, body string
		status             int
		want               string
	}{
		{"PRD-02/S14", 0, "GET", find, "", http.StatusUnauthorized, ""},
		{"PRD-02/S14", helper, "GET", find, "", http.StatusForbidden, `"forbidden"`},
		{"PRD-02/S14", helper, "POST", "/api/central-items/copy", one, http.StatusForbidden, `"forbidden"`},
		{"PRD-02/S5", boss, "GET", find, "", http.StatusOK, `{"items":[` + supply + `null,`},
		{"PRD-02/S4", boss, "GET", "/api/central-items", "", http.StatusBadRequest, ""},
		{"PRD-02/S11", boss, "POST", "/api/central-items/copy", `{"sellHere": true, "confirm": false, "items": [` + strings.Repeat(`{"id": 3, "baseUnit": null},`, 50) + `{"id": 3, "baseUnit": null}]}`, http.StatusUnprocessableEntity, `"field":"items"`},
		{"PRD-02/S20", boss, "POST", "/api/central-items/copy", strings.Replace(one, `"confirm": false`, `"confirm": true`, 1), http.StatusForbidden, `"pharmacist_only"`},
		{"PRD-02/S7", boss, "POST", "/api/central-items/copy", one, http.StatusOK, `{"items":[{"id":3,"productId":1,"result":"added"}]}`},
		{"PRD-02/S10", boss, "POST", "/api/central-items/copy", one, http.StatusOK, `{"items":[{"id":3,"productId":1,"result":"already_there"}]}`},
		{"PRD-02/S5", boss, "GET", find, "", http.StatusOK, supply + `1,`},
	} {
		status, body := c.send(t, c.as(one.staff), one.method, one.path, one.body)
		if status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %d %s %s: %d %s", one.scenario, one.staff, one.method, one.path, status, body)
		}
	}
}
