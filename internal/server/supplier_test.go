package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestSuppliersThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const books, seller = 5, 6 // pays suppliers and receives nothing, and does neither
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name) values (1, 'สมมติ บัญชี'), (1, 'สมมติ ขายอย่างเดียว');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'accountant'), (1, 6, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 6, 'receive-goods', false)`); err != nil {
		t.Fatal(err)
	}
	const all = `{"name":"สมมติ ค้าส่ง","taxId":null,"phone":null,"contact":null,"address":null,"fdaPartnerType":null,"fdaPartnerCode":null}`
	for _, one := range []struct {
		method, path, body string
		receives, pays     int
	}{
		{"POST", "/api/suppliers", `{"name":"สมมติ ค้าส่ง"}`, 200, 403},
		{"GET", "/api/suppliers", "", 200, 200},
		{"GET", "/api/suppliers/1", "", 200, 200},
		{"POST", "/api/suppliers/1/change", `{"version":1,"details":` + all + `}`, 204, 403},
		{"POST", "/api/suppliers/1/credit-days", `{"version":1,"creditDays":30}`, 403, 204},
		{"POST", "/api/suppliers/1/retire", "{}", 204, 403},
		{"POST", "/api/suppliers/1/resume", "{}", 204, 403},
		{"POST", "/api/suppliers/1/licenses", `{"licenseNo":"MADE-UP 1","expiresOn":"2020-12-31"}`, 200, 403},
		{"POST", "/api/suppliers/1/licenses/1/retire", "{}", 204, 403},
	} {
		for who, want := range map[int64]int{helper: one.receives, books: one.pays, seller: 403, 0: 401} {
			if status, body := c.send(t, c.as(who), one.method, one.path, one.body); status != want {
				t.Errorf("BUY-03/S14 %s %s as %d: %d %s, want %d", one.method, one.path, who, status, body, want)
			}
		}
	}
	if status, body := c.send(t, c.as(helper), "GET", "/api/suppliers/1", ""); status != http.StatusOK ||
		strings.TrimSpace(body) != `{"creditDays":30,"details":{"address":null,"contact":null,"fdaPartnerCode":null,"fdaPartnerType":null,"name":"สมมติ ค้าส่ง","phone":null,"taxId":null},"id":1,"isRetired":false,"licenseStatus":"missing","licenses":[{"expiresOn":"2020-12-31","id":1,"isExpired":true,"isRetired":true,"licenseNo":"MADE-UP 1"}],"version":2}` {
		t.Errorf("BUY-03/S8 BUY-03/S14 the whole answer: %d %s", status, body)
	}
}
