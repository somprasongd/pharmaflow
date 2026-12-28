package server

import (
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestBillsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const noCosts, own, noSell, accountant = 5, 6, 7, 8
	// Bills 1 to 60 are of the owner, 61 and 62 of who sees only their own, 63 of nobody known, 64 of a shop of another legal entity and 65 of another shop of this one. 61 is as cheap as 1.
	if _, err := owner.Exec(t.Context(), `insert into org.shop (legal_entity_id, name) values (1, 'three'); insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ ไม่เห็นทุน', 'all'), (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ ขายไม่ได้', 'all'), (1, 'สมมติ บัญชี', 'all');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'owner'), (1, 6, 'assistant'), (1, 7, 'owner'), (1, 8, 'accountant'), (3, 6, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'view-cost', false), (1, 7, 'sell', false), (1, 7, 'view-sales-report', false), (1, 6, 'refund', true);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4), (3, 'A', 'หน้าร้าน', 1);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at) select case n when 64 then 2 when 65 then 3 else 1 end, case n when 64 then 2 else 1 end, gen_random_uuid(), greatest(n - 62, 1),
			'{}', 'MADE-UP-' || lpad(n::text, 3, '0'), case when n <= 60 then 1 when n = 63 then null else 6 end, '2026-12-01Z'::timestamptz + n * interval '1 minute' from generate_series(1, 65) n;
		insert into sale.sale_payment (shop_id, sale_id, method, amount) values (1, 60, 'card', 100), (1, 61, 'card', 100);
		insert into sale.sale_check (shop_id, sale_id, why) values (1, 1, 'below_cost'), (1, 2, 'total_other'), (1, 61, 'below_cost'), (1, 62, 'total_other')`); err != nil {
		t.Fatal(err)
	}
	const days = "/api/bills?from=2026-12-01&to=2026-12-01"
	numbers := regexp.MustCompile(`MADE-UP-0*([0-9]+)`)
	asks := func(scenario string, who *client, path string, status int, want string) {
		t.Helper()
		got, body := c.send(t, who, "GET", path, "")
		all := []string{}
		for _, no := range numbers.FindAllStringSubmatch(body, -1) {
			all = append(all, no[1])
		}
		if strings.Join(all, " ") != want || got != status || strings.Contains(body, "below") && who.who.Staff != boss {
			t.Errorf("%s %d asks %s: %d %.300s, want %d %s", scenario, who.who.Staff, path, got, body, status, want)
		}
	}
	for _, path := range []string{days, "/api/bills/1"} {
		for who, status := range map[*client]int{c.as(noSell): 403, c.as(0): 401, {}: 401} {
			asks("BIL-01/S131", who, path, status, "")
		}
	}
	asks("BIL-01/S131", c.as(accountant), "/api/bills/1", 200, "1")
	for filter, want := range map[string]string{"": "62 61", "&no=001": "", "&no=061": "61", "&no=6": "", "&no=0": "", "&method=card": "61", "&sellerId=1": "", "&sellerId=6": "62 61", "&deviceId=1": "62 61", "&waiting=true": "62", "&waiting=false": "61"} {
		asks("BIL-01/S132", c.as(own), days+filter, 200, want)
	}
	if _, body := c.send(t, c.as(own), "GET", days, ""); strings.Contains(body, `"next"`) {
		t.Error("BIL-01/S132 a page after the last tells that there are more bills")
	}
	if _, body := c.send(t, c.as(boss), "GET", days, ""); !strings.Contains(body, `"next"`) || !strings.Contains(body, "MADE-UP-063") {
		t.Errorf("BIL-01/S121 the owner has a second page: %.300s", body)
	}
	asks("BIL-01/S133", in(2, 4), days, 200, "64")
	asks("BIL-01/S133", in(3, own), days, 200, "65")
	asks("BIL-01/S133", c.as(boss), days+"&no=064", 200, "")
	asks("BIL-01/S133", c.as(boss), days+"&no=065", 200, "")
	asks("BIL-01/S134", c.as(boss), days+"&waiting=true", 200, "62 61 2 1")
	asks("BIL-01/S134", c.as(noCosts), days+"&waiting=true", 200, "62 2")
	asks("BIL-01/S134", c.as(noCosts), days+"&no=001", 200, "1")
	asks("BIL-01/S134", c.as(noCosts), "/api/bills/1", 200, "1")
	asks("BIL-01/S132", c.as(own), "/api/bills/61", 200, "61")
	asks("BIL-01/S124", c.as(boss), days+"&method=x", 422, "")

	// The assistant sells but may not open the queue. Bills 1 and 2 wait, and 60 does not.
	for _, path := range []string{days + "&waiting=true", days + "&waiting=false", "/api/bills?no=999&waiting=true", "/api/bills?waiting=false"} {
		asks("BIL-01/S138", c.as(helper), path, 403, "")
	}
	for _, id := range []string{"1", "2", "60"} {
		for _, path := range []string{"/api/bills/" + id, "/api/bills?no=" + fmt.Sprintf("%03s", id)} {
			asks("BIL-01/S138", c.as(helper), path, 200, id)
			_, not := c.send(t, c.as(helper), "GET", path, "")
			_, all := c.send(t, c.as(boss), "GET", path, "")
			for _, word := range []string{`"check"`, "isWaiting", "server", "reasons", "total_other"} {
				if strings.Contains(not, word) || word == `"check"` && !strings.Contains(all, word) {
					t.Errorf("BIL-01/S138 %s, %s: %.300s, and the owner gets %.300s", path, word, not, all)
				}
			}
		}
	}

	request := regexp.MustCompile(`"requestId":"[^"]*"`)
	none := func(who *client, id string) string {
		status, body := c.send(t, who, "GET", "/api/bills/"+id, "")
		if status != 404 {
			t.Errorf("BIL-01/S132 BIL-01/S133 %d opens %s: %d %s", who.who.Staff, id, status, body)
		}
		return request.ReplaceAllString(body, "")
	}
	for who, ids := range map[*client][]string{c.as(own): {"1", "2", "63", "64", "65"}, c.as(boss): {"64", "65"}, in(2, 4): {"1", "65"}, in(3, own): {"61", "64"}} {
		for _, id := range ids {
			if got, want := none(who, id), none(who, "999"); got != want {
				t.Errorf("BIL-01/S132 BIL-01/S133 bill %s is there: %s, and of none it says %s", id, got, want)
			}
		}
	}
}
