package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestLabelsThroughHTTP(t *testing.T) {
	c, _ := start(t, api.Spec)
	if status, body := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, body)
	}
	for _, one := range []struct {
		scenario string
		staff    int64
		path     string
		status   int
		want     string
	}{
		{"LBL-03/S8", 0, "/api/products/1/labels", http.StatusUnauthorized, ""},
		{"LBL-03/S8", helper, "/api/products/1/labels", http.StatusForbidden, `"forbidden"`},
		{"LBL-03/S8", boss, "/api/products/2/labels", http.StatusNotFound, `"not_found"`},
		{"LBL-03/S93", 0, "/api/label-phrases", http.StatusUnauthorized, ""},
		{"LBL-03/S93", helper, "/api/label-phrases", http.StatusForbidden, `"forbidden"`},
		{"LBL-03/S93", boss, "/api/label-phrases", http.StatusOK, `{"phrases":[`},
		{"LBL-05/S2", boss, "/api/label-phrases", http.StatusOK, `"warnings":[]}`},
		{"LBL-03/S5", boss, "/api/products/1/labels", http.StatusOK, `"labels":[],"noneBecause":"ingredients_unknown","own":[],"toChoose":[],"toChooseAgain":[]}`},
	} {
		if status, body := c.send(t, c.as(one.staff), "GET", one.path, ""); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %d %s: %d %s", one.scenario, one.staff, one.path, status, body)
		}
	}
}
