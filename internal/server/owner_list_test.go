package server

import (
	"net/http"
	"regexp"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestOwnerListThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const own, noReport, accountant, path = 5, 6, 7, "/api/owner-list?from=2026-12-01&to=2026-12-01"
	// Bill 1 is of the owner, 2 of who sees only their own, and 3 of the other shop.
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ ไม่เห็นรายงาน', 'all'), (1, 'สมมติ บัญชี', 'all');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'owner'), (1, 6, 'owner'), (1, 7, 'accountant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 6, 'view-sales-report', false), (1, 5, 'view-cost', false);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at) select greatest(n - 1, 1), greatest(n - 1, 1), gen_random_uuid(), greatest(n - 1, 1),
			'{"recipientName":"สมมติ ผู้รับ"}', 'MADE-UP-' || n, (array[1, 5, 4])[n], '2026-12-01Z'::timestamptz + n * interval '1 minute' from generate_series(1, 3) n;
		insert into sale.sale_review (shop_id, sale_id, topic, staff_id, amount) select shop_id, id, topic, seller_id, amount from sale.sale, (values ('discount', 100), ('below_cost', 7654321)) v (topic, amount)`); err != nil {
		t.Fatal(err)
	}
	numbers := regexp.MustCompile(`MADE-UP-[0-9]|"billCount":[0-9]+|7654321`)
	const all = `MADE-UP-2 7654321 MADE-UP-2 MADE-UP-1 7654321 MADE-UP-1 "billCount":1 "billCount":1 7654321 "billCount":1 7654321 "billCount":1`
	for who, one := range map[*client]struct {
		status int
		want   string // the bills with each topic, the made-up cost for who may see it, and how many bills each person has
	}{
		c.as(boss): {200, all}, c.as(accountant): {200, all}, c.as(own): {200, `MADE-UP-2 "billCount":1`}, in(2, 4): {200, `MADE-UP-3 7654321 MADE-UP-3 "billCount":1 7654321 "billCount":1`},
		c.as(noReport): {403, ""}, c.as(helper): {403, ""}, c.as(0): {401, ""}, {}: {401, ""},
	} {
		status, body := c.send(t, who, "GET", path, "")
		if got := strings.Join(numbers.FindAllString(body, -1), " "); status != one.status || got != one.want || strings.Contains(body, "ผู้รับ") {
			t.Errorf("BIL-01/S218 BIL-01/S232 %+v: %d %s, want %d %s", who.who.Actor, status, body, one.status, one.want)
		}
	}
	for _, wrong := range []string{"&page=x", "&page=1.2", "&topic=x"} {
		if status, body := c.send(t, c.as(boss), "GET", path+wrong, ""); status != http.StatusUnprocessableEntity {
			t.Errorf("BIL-01/S216 BIL-01/S233 %s: %d %s", wrong, status, body)
		}
	}
	if status, body := c.send(t, c.as(own), "GET", path+"&topic=below_cost", ""); status != http.StatusOK || !strings.Contains(body, `"items":[]`) {
		t.Errorf("BIL-01/S232 %d %s", status, body)
	}
}
