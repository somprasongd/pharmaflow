package server

import (
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestTraceThroughHTTP(t *testing.T) {
	c, _ := start(t, api.Spec)
	if status, body := c.send(t, c.as(boss), "POST", "/api/shop/change", `{"version":1,"details":{"name":"one","addressShort":null,"taxAddress":null,"province":null,"phone":"02","licenseNo":null,"licenseHours":null,"taxBranch":null}}`); status != 204 {
		t.Fatal(status, body)
	}
	for _, one := range []struct {
		scenario, query string
		staff           int64
		status          int
		want            string
	}{
		{"SYS-06/S36", "", boss, 200, `"label":"โทรศัพท์"`},
		{"SYS-06/S32", "?since=2026-01-01T00:00:00%2B07:00&until=2200-01-01T00:00:00Z&staffId=1&about=shop", boss, 200, `"label":"โทรศัพท์"`},
		{"SYS-06/S32", "?until=2026-01-01T00:00:00Z", boss, 200, `{"saves":[]}`},
		{"SYS-06/S36", "?about=payroll", boss, 422, `"field":"about"`},
		{"SYS-06/S32", "?since=yesterday", boss, 400, `"bad_request"`},
		{"SYS-06/S31", "?page=x", boss, 422, `"field":"page"`},
		{"SYS-06/S25", "", helper, 403, `"forbidden"`},
	} {
		if status, body := c.send(t, c.as(one.staff), "GET", "/api/trace"+one.query, ""); status != one.status || !strings.Contains(body, one.want) {
			t.Errorf("%s %s by %d: %d %s", one.scenario, one.query, one.staff, status, body)
		}
	}
	if status, body := c.send(t, in(2, 4), "GET", "/api/trace", ""); status != 200 || strings.TrimSpace(body) != `{"saves":[]}` {
		t.Errorf("SYS-06/S26 the other shop: %d %s", status, body)
	}
}
