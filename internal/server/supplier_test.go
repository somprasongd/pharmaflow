package server

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestSuppliersThroughHTTP(t *testing.T) {
	dbtest.Alone(t, "each source of the pending work has 1.5 seconds")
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

	// Of these 1 has no licence, 2 no day, 3 an expired one and 4 a good one. 5 and 6 are retired.
	if _, err := owner.Exec(t.Context(), `insert into purchase.supplier (organization_id, name, retired_at, retired_by) select 1, 'สมมติ ' || n, case when n > 4 then now() end, case when n > 4 then 1 end from generate_series(2, 6) n;
		insert into purchase.supplier_license (organization_id, supplier_id, license_no, expires_on) values (1, 2, 'MADE-UP 2', null), (1, 3, 'MADE-UP 3', '2020-12-31'), (1, 4, 'MADE-UP 4', '2099-12-31'), (1, 6, 'MADE-UP 6', '2020-12-31')`); err != nil {
		t.Fatal(err)
	}
	works := func(who int64) string {
		_, body := c.send(t, c.as(who), "GET", "/api/pending", "")
		return strings.TrimSpace(body)
	}
	const incomplete = `{"count":2,"isUrgent":false,"kind":"supplier.license_incomplete","openAt":"/stock/suppliers?license=incomplete","title":"ผู้ขายที่ไม่มีเลขใบอนุญาต หรือไม่ทราบวันหมดอายุ"}`
	const expired = `{"count":1,"isUrgent":false,"kind":"supplier.license_expired","openAt":"/stock/suppliers?license=expired","title":"ผู้ขายที่ใบอนุญาตหมดอายุ"}`
	if got := works(helper); got != "["+incomplete+","+expired+"]" {
		t.Errorf("BUY-03/S13 who receives goods sees %s", got)
	}
	if got := works(books); got != "[]" {
		t.Errorf("BUY-03/S13 who may not add a licence sees %s", got)
	}
	for filter, want := range map[string]int{"incomplete": 2, "expired": 1} {
		if _, body := c.send(t, c.as(helper), "GET", "/api/suppliers?license="+filter, ""); strings.Count(body, `"id":`) != want {
			t.Errorf("BUY-03/S13 the list of %s: %s", filter, body)
		}
	}
	if status, body := c.send(t, c.as(helper), "POST", "/api/suppliers/3/licenses", `{"licenseNo":"MADE-UP 7","expiresOn":"`+time.Now().AddDate(1, 0, 0).Format(time.DateOnly)+`"}`); status != http.StatusOK {
		t.Fatal(status, body)
	}
	if got := works(helper); got != "["+incomplete+"]" {
		t.Errorf("BUY-03/S13 the renewed one is gone: %s", got)
	}
}
