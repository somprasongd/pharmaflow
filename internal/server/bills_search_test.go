package server

import (
	"net/url"
	"regexp"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
)

func TestWhoFindsBills(t *testing.T) {
	c, owner := start(t, api.Spec)
	const own, neither, accountant, noReport, ended, noCosts, pharmacist, ownAccountant, onlyReport = 5, 6, 7, 8, 9, 10, 11, 12, 13
	// Bill 1 is of the owner and has both products, 2 of who sees only their own, and 3 of a shop of another legal entity. Bill 1 waits, for two reasons.
	if _, err := owner.Exec(t.Context(), `insert into org.staff (organization_id, name, sales_scope, license_no) values (1, 'สมมติ เห็นบิลตัวเอง', 'own', null), (1, 'สมมติ ขายไม่ได้', 'all', null), (1, 'สมมติ บัญชี', 'all', null), (1, 'สมมติ บัญชีไม่ดูยอดขาย', 'all', null),
			(1, 'สมมติ เคยเป็นบัญชี', 'all', null), (1, 'สมมติ บัญชีไม่เห็นทุน', 'all', null), (1, 'สมมติ เภสัชกรขายไม่ได้', 'all', 'สมมติ 11'), (1, 'สมมติ บัญชีเห็นบิลตัวเอง', 'own', null), (1, 'สมมติ ดูแต่ยอดขาย', 'all', null);
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 5, 'assistant', null), (1, 6, 'owner', null), (1, 7, 'accountant', null), (1, 8, 'accountant', null), (1, 9, 'accountant', '2026-01-01'), (1, 9, 'assistant', null), (1, 10, 'accountant', null), (1, 11, 'pharmacist', null), (1, 12, 'accountant', null), (1, 13, 'assistant', null);
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'refund', true), (1, 6, 'sell', false), (1, 6, 'view-sales-report', false), (1, 8, 'view-sales-report', false), (1, 9, 'sell', false), (1, 13, 'sell', false), (1, 13, 'view-sales-report', true), (1, 10, 'view-cost', false), (1, 11, 'sell', false);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
		insert into catalog.product (id, organization_id, trade_name) overriding system value values (101, 1, 'สมมติ ก'), (102, 1, 'สมมติ ข');
		insert into catalog.product_unit (id, organization_id, product_id, name, factor, is_base) overriding system value values (101, 1, 101, 'ชิ้น', 1, true), (102, 1, 102, 'ชิ้น', 1, true);
		insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, 101, '2000000000022'), (1, 102, '2000000000039');
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) values (1, 1, gen_random_uuid(), 1, '{}', 'MADE-UP-1', 1), (1, 1, gen_random_uuid(), 1, '{}', 'MADE-UP-2', 5), (2, 2, gen_random_uuid(), 2, '{}', 'MADE-UP-3', 4);
		insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty) values (1, 1, 1, 101, 'Printed-One', 'ชิ้น', 1, 1), (1, 1, 2, 102, 'Printed-Two', 'ชิ้น', 1, 1), (1, 2, 1, 102, 'Printed-Two', 'ชิ้น', 1, 1), (2, 3, 1, 101, 'Printed-One', 'ชิ้น', 1, 1);
		insert into sale.sale_check (shop_id, sale_id, why) values (1, 1, 'total_other'), (1, 1, 'below_cost')`); err != nil {
		t.Fatal(err)
	}
	numbers, request := regexp.MustCompile(`MADE-UP-[0-9]`), regexp.MustCompile(`"requestId":"[^"]*"`)
	asks := func(scenario string, who *client, path string, status int, want string) string {
		t.Helper()
		got, body := c.send(t, who, "GET", path, "")
		if all := strings.ReplaceAll(strings.Join(numbers.FindAllString(body, -1), " "), "MADE-UP-", ""); got != status || all != want {
			t.Errorf("%s %d asks %s: %d %.400s, want %d %s", scenario, who.who.Staff, path, got, body, status, want)
		}
		return request.ReplaceAllString(body, "")
	}
	const list, one, two = "/api/bills", "/api/bills?product=printed-one", "/api/bills?barcode=2000000000039"
	for _, path := range []string{list, one, two, "/api/bills/1", "/api/bills/99"} {
		for _, staff := range []int64{neither, noReport, ended} {
			asks("BIL-01/S131 BIL-01/S147", c.as(staff), path, 403, "")
		}
		asks("BIL-01/S131", c.as(0), path, 401, "")
	}

	for path, want := range map[string]string{list: "2 1", one: "1", two: "2 1", "/api/bills?no=1": "1", "/api/bills/1": "1", "/api/bills/2": "2"} {
		for _, staff := range []int64{accountant, noCosts, onlyReport} {
			body := asks("BIL-01/S146", c.as(staff), path, 200, want)
			for _, word := range []string{`"check"`, "isWaiting", "server", "reasons", "total_other", "below_cost"} {
				if strings.Contains(body, word) {
					t.Errorf("BIL-01/S146 %d hears of %s from %s: %s", staff, word, path, body)
				}
			}
			if sees := strings.Contains(body, `"costs"`); sees != (staff == accountant && strings.HasPrefix(path, list+"/")) {
				t.Errorf("BIL-01/S146 %d and the costs of %s: %s", staff, path, body)
			}
		}
	}
	asks("BIL-01/S146", c.as(pharmacist), one+"&waiting=true", 200, "1") // who may refund, and does not sell
	for _, waiting := range []string{"true", "false"} {
		asks("BIL-01/S146", c.as(accountant), one+"&waiting="+waiting, 403, "")
		asks("BIL-01/S146", c.as(accountant), "/api/bills?product=none&waiting="+waiting, 403, "")
	}
	if there, none := asks("BIL-01/S146", c.as(accountant), "/api/bills/3", 404, ""), asks("BIL-01/S146", c.as(accountant), "/api/bills/99", 404, ""); there != none {
		t.Errorf("BIL-01/S146 the bill of another shop is there: %s, and of none it says %s", there, none)
	}
	asks("BIL-01/S146", in(2, accountant), list, 404, "")
	for path, body := range map[string]string{"/api/bill-series": `{"store":"00000000-0000-4000-8000-000000000001","held":null}`, "/api/bill-queue/close": `{"ref":"x","reason":"สมมติ"}`} {
		if status, said := c.send(t, c.as(accountant), "POST", path, body); status != 403 {
			t.Errorf("BIL-01/S147 %s: %d %s", path, status, said)
		}
	}
	asks("BIL-01/S147", c.as(accountant), "/api/bill-queue", 403, "")

	// What is only in the bill of another reads as what is in no bill.
	for _, who := range []*client{c.as(own), c.as(ownAccountant)} {
		none := asks("BIL-01/S148", who, "/api/bills?product=in-no-bill", 200, "")
		for _, path := range []string{one, "/api/bills?product=One", "/api/bills?barcode=2000000000022", "/api/bills?barcode=2000000000046", one + "&sellerId=1", one + "&deviceId=1"} {
			if got := asks("BIL-01/S148", who, path, 200, ""); got != none {
				t.Errorf("BIL-01/S148 %s says %s, and of what is in no bill %s", path, got, none)
			}
		}
	}
	asks("BIL-01/S148", c.as(own), two, 200, "2")
	asks("BIL-01/S148", c.as(own), "/api/bills?product=Printed", 200, "2")
	asks("BIL-01/S148", c.as(own), one+"&waiting=true", 200, "")
	asks("BIL-01/S146", c.as(boss), "/api/bills?product="+url.QueryEscape("printed-one")+"&waiting=true", 200, "1")
}
