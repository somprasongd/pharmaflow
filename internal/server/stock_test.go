package server

import (
	"cmp"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// The dates are far away, so the answers are the same every day.
const madeUpLots = `insert into catalog.product (organization_id, trade_name) values (1, 'Made-up A'), (1, 'Made-up B');
	insert into stock.lot (shop_id, product_id, lot_no, mfg_date, exp_date, unit_cost, created_at) values
		(1, 1, null, null, null, null, '2026-01-01Z'), (1, 1, 'MADE-UP-2', '2026-01-01', '2099-12-31', 33.333333, '2026-01-01Z'),
		(1, 1, 'MADE-UP-3', null, '2020-12-31', 1250, '2026-01-01Z'), (1, 1, 'MADE-UP-4', null, '2099-01-01', 0, '2026-01-01Z'), (2, 1, 'MADE-UP-5', null, null, 7777, '2026-01-01Z');
	insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values
		(1, 1, 'sellable', 1, 'receive', 'purchase.made_up:1', null), (1, 2, 'sellable', 20, 'receive', 'purchase.made_up:2', null), (1, 2, 'quarantined', 5, 'return', 'sale.made_up:1', 'x'), (1, 2, 'to_destroy', 2, 'adjust', 'stock.made_up:1', 'x'),
		(1, 3, 'sellable', 300, 'receive', 'purchase.made_up:3', null), (1, 4, 'sellable', 4, 'receive', 'purchase.made_up:4', null), (1, 4, 'sellable', -4, 'sale', 'sale.made_up:2', null),
		(2, 5, 'sellable', 5000, 'receive', 'purchase.made_up:5', null)`

func TestLotsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), madeUpLots); err != nil {
		t.Fatal(err)
	}
	// The whole answer, once with and once without what a cost adds to it.
	const all = `{"canTake":21,"lots":[` +
		`{COST"1250"},"expiresOn":"2020-12-31","id":3,"isExpired":true,"lotNo":"MADE-UP-3","madeOn":null,"quarantined":0,"receivedAt":"2026-01-01T00:00:00Z","sellable":300,"toDestroy":0},` +
		`{COST"33.333333"},"expiresOn":"2099-12-31","id":2,"isExpired":false,"lotNo":"MADE-UP-2","madeOn":"2026-01-01","quarantined":5,"receivedAt":"2026-01-01T00:00:00Z","sellable":20,"toDestroy":2},` +
		`{COSTnull},"expiresOn":null,"id":1,"isExpired":false,"lotNo":null,"madeOn":null,"quarantined":0,"receivedAt":"2026-01-01T00:00:00Z","sellable":1,"toDestroy":0}]}`
	seen := strings.ReplaceAll(all, "COST", `"cost":{"perUnit":`)
	hidden := strings.NewReplacer(`COST"1250"},`, "", `COST"33.333333"},`, "", `COSTnull},`, "").Replace(all)
	for _, one := range []struct {
		scenario string
		who      *client
		path     string
		status   int
		want     string
	}{
		{"STK-01/S7 STK-01/S8 the owner", c.as(boss), "/api/products/1/lots", http.StatusOK, seen},
		{"STK-01/S8 the assistant gets no cost", c.as(helper), "/api/products/1/lots", http.StatusOK, hidden},
		{"STK-01/S7 none", c.as(helper), "/api/products/2/lots", http.StatusOK, `{"canTake":0,"lots":[]}`},
	} {
		status, body := c.send(t, one.who, "GET", one.path, "")
		body = strings.NewReplacer("+07:00", "Z", "T07:00:00", "T00:00:00").Replace(strings.TrimSpace(body)) // the clock of the machine
		if status != one.status || body != one.want {
			t.Errorf("%s: %d\n%s, want\n%s", one.scenario, status, body, one.want)
		}
	}
	if status, _ := c.send(t, c.as(0), "GET", "/api/products/1/lots", ""); status != http.StatusUnauthorized {
		t.Errorf("STK-01/S8 a locked device: %d", status)
	}
}

func TestLotCostsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), madeUpLots+"; update stock.lot set unit_cost = 7654321 where id in (2, 5)"); err != nil {
		t.Fatal(err)
	}
	const path = "/api/lot-costs?ids="
	for _, one := range []struct {
		scenario string
		who      *client
		ids      string
		status   int
		want     string
	}{
		// The whole answer. 5 is of the other shop, and 99 of none. Nothing is left of 4, which a bill may still have taken.
		{"S181 S182 the owner", c.as(boss), "4,2,1,5,99", http.StatusOK, `{"lots":[{"cost":{"perUnit":null},"id":1},{"cost":{"perUnit":"7654321"},"id":2},{"cost":{"perUnit":"0"},"id":4}]}`},
		{"S181 the other shop", in(2, 4), "2,4", http.StatusOK, `{"lots":[]}`},
		{"S181 an assistant", c.as(helper), "1,2", http.StatusForbidden, `"forbidden"`},
		{"S181 a locked device", c.as(0), "1,2", http.StatusUnauthorized, ""},
		{"S181 more than a page", c.as(boss), "1" + strings.Repeat(",1", 50), http.StatusUnprocessableEntity, `"field":"ids"`},
		{"S181 no id", c.as(boss), "x", http.StatusUnprocessableEntity, `"field":"ids"`},
	} {
		status, body := c.send(t, one.who, "GET", path+one.ids, "")
		if body = strings.TrimSpace(body); status != one.status || status == http.StatusOK && body != one.want || !strings.Contains(body, one.want) || status != http.StatusOK && strings.Contains(body, "7654321") {
			t.Errorf("POS-02/%s: %d\n%s, want\n%s", one.scenario, status, body, one.want)
		}
	}
}

func TestEmptyLotsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), madeUpLots+"; update stock.lot set unit_cost = 7654321 where id = 4"); err != nil {
		t.Fatal(err)
	}
	const path, none = "/api/products/1/empty-lots", `{"lots":[]}`
	for _, one := range []struct {
		scenario string
		who      *client
		path     string
		status   int
		want     string
	}{
		// The whole answer, of who may see costs: there is none.
		{"S43 S45 the owner", c.as(boss), path, http.StatusOK, `{"lots":[{"expiresOn":"2099-01-01","id":4,"isExpired":false,"lotNo":"MADE-UP-4","madeOn":null,"quarantined":0,"receivedAt":"2026-01-01T00:00:00Z","sellable":0,"toDestroy":0}]}`},
		{"S44 before the last", c.as(boss), path + "?before=4", http.StatusOK, none},
		{"S45 no such product", c.as(boss), "/api/products/99/empty-lots", http.StatusOK, none},
		{"S45 another shop", in(2, 4), path, http.StatusOK, none},
		{"S45 an assistant", c.as(helper), path, http.StatusForbidden, `"forbidden"`},
		{"S45 a locked device", c.as(0), path, http.StatusUnauthorized, ""},
	} {
		status, body := c.send(t, one.who, "GET", one.path, "")
		body = strings.NewReplacer("+07:00", "Z", "T07:00:00", "T00:00:00").Replace(strings.TrimSpace(body)) // the clock of the machine
		if status != one.status || status == http.StatusOK && body != one.want || !strings.Contains(body, one.want) {
			t.Errorf("STK-05/%s: %d\n%s, want\n%s", one.scenario, status, body, one.want)
		}
	}
}

func TestBalancesThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), madeUpLots+"; insert into stock.lot (shop_id, product_id, lot_no, unit_cost) values (1, 2, 'MADE-UP-6', 7654321); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 6, 'sellable', 8, 'receive', 'purchase.made_up:6')"); err != nil {
		t.Fatal(err)
	}
	// The whole answer, so nothing comes in unseen, such as a cost or the number of a lot. 99 is not there.
	const want = `{"balances":[{"backordered":0,"canTake":21,"expired":300,"productId":1,"quarantined":5,"toDestroy":2,"wasReceived":true},` +
		`{"backordered":0,"canTake":8,"expired":0,"productId":2,"quarantined":0,"toDestroy":0,"wasReceived":true},` +
		`{"backordered":0,"canTake":0,"expired":0,"productId":99,"quarantined":0,"toDestroy":0,"wasReceived":false}]}`
	for name, who := range map[string]*client{"the owner": c.as(boss), "the assistant": c.as(helper)} {
		status, body := c.send(t, who, "GET", "/api/product-balances?ids=1,2,99", "")
		if status != http.StatusOK || strings.TrimSpace(body) != want || strings.Contains(body, "7654321") {
			t.Errorf("STK-05/S42 %s: %d %s", name, status, body)
		}
	}
	if status, _ := c.send(t, c.as(0), "GET", "/api/product-balances?ids=1", ""); status != http.StatusUnauthorized {
		t.Errorf("STK-05/S42 a locked device: %d", status)
	}
	if status, body := c.send(t, c.as(helper), "GET", "/api/product-balances?ids=1"+strings.Repeat(",1", 50), ""); status != http.StatusUnprocessableEntity || !strings.Contains(body, `"field":"ids"`) {
		t.Errorf("STK-05/S42 more than a page: %d %s", status, body)
	}
}

func TestExpiringLotsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), madeUpLots+"; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'เม็ดสมมติ', 1, true); insert into org.staff (organization_id, name) values (1, 'สมมติ บัญชี'), (1, 'สมมติ ปรับสต็อกอย่างเดียว'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'accountant'), (1, 6, 'assistant'); insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 6, 'receive-goods', false), (1, 6, 'adjust-stock', true)"); err != nil {
		t.Fatal(err)
	}
	const books, adjusts, path = 5, 6, "/api/expiring-lots?group="
	// Every name in the answer, so one that comes in later, such as a cost, does not pass by itself.
	const want = "200 MADE-UP-3 1 of 1: baseUnit daysLeft expiresOn id isExpired lotNo quarantined sellable storagePlace strengthText toDestroy tradeName"
	for who, one := range map[string]*client{"the owner": c.as(boss), "the assistant": c.as(helper), "who only adjusts": c.as(adjusts)} {
		status, body := c.send(t, one, "GET", path+"expired", "")
		var got struct {
			Counts struct{ Expired int }
			Lots   []map[string]any
		}
		if err := json.Unmarshal([]byte(body), &got); err != nil || len(got.Lots) == 0 {
			t.Errorf("STK-04/S7 %s: %d %s", who, status, body)
		} else if said := fmt.Sprintf("%d %v %d of %d: %s", status, got.Lots[0]["lotNo"], len(got.Lots), got.Counts.Expired, strings.Join(slices.Sorted(maps.Keys(got.Lots[0])), " ")); said != want {
			t.Errorf("STK-04/S7 %s got %s, want %s", who, said, want)
		}
	}
	for _, wrong := range []string{"", "made-up", "expired&page=made-up"} {
		if status, body := c.send(t, c.as(boss), "GET", path+wrong, ""); status != http.StatusUnprocessableEntity {
			t.Errorf("STK-04/S6 %q: %d %s", wrong, status, body)
		}
	}
	for who, want := range map[int64]int{books: http.StatusForbidden, 0: http.StatusUnauthorized} {
		if status, body := c.send(t, c.as(who), "GET", path+"expired", ""); status != want {
			t.Errorf("STK-04/S7 as %d: %d %s, want %d", who, status, body, want)
		}
	}
}

var times = regexp.MustCompile(`"(at|receivedAt)":"[^"]*"`)

func TestCorrectLotThroughHTTP(t *testing.T) {
	dbtest.Alone(t, "it reads the log of the program")
	dir := t.TempDir()
	done := log.Open(dir)
	t.Cleanup(done)
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), madeUpLots+`; insert into org.staff (organization_id, name) values (1, 'สมมติ ขายอย่างเดียว'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'assistant');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'receive-goods', false)`); err != nil {
		t.Fatal(err)
	}
	const one, fix, reason = "/api/lots/1", "/api/lots/1/correct", "สมมติ ดูจากกล่อง"
	const other = `"after":{"expiresOn":null,"lotNo":"MADE-UP-2","madeOn":null}`
	body := func(more string) string { return `{"version":0,"reason":"` + reason + `"` + more + `}` }
	for _, step := range []struct {
		scenario     string
		who          *client
		method, path string
		body         string
		status       int
		want         string
	}{
		{"S10 may not receive", c.as(seller), "GET", one, "", 403, `"forbidden"`},
		{"S10 may not receive", c.as(seller), "POST", fix, body(""), 403, `"forbidden"`},
		{"S10 a locked device", c.as(0), "POST", fix, body(""), 401, ""},
		{"S10 another shop", in(2, 4), "GET", one, "", 404, `"lot_not_found"`},
		{"S10 no such lot", in(2, 4), "GET", "/api/lots/99", "", 404, `"lot_not_found"`},
		{"S10 another shop", in(2, 4), "POST", fix, body(""), 404, `"lot_not_found"`},
		{"S3 no reason", c.as(helper), "POST", fix, `{"version":0,"lotNo":"X1"}`, 422, `"field":"reason"`},
		{"S2 null and nothing", c.as(helper), "POST", "/api/lots/2/correct", body(`,"lotNo":null,"madeOn":null`), 200, `"isChanged":false,"lot":{"expiresOn":"2099-12-31","id":2,"isExpired":false,"lotNo":"MADE-UP-2","madeOn":"2026-01-01"`},
		{"S4", c.as(helper), "POST", fix, body(`,"expiresOn":"2020-12-31"`), 409, `{"code":"lot_expired","lot":{"expiresOn":null,"id":1,`},
		{"S1 S5", c.as(helper), "POST", fix, body(`,"lotNo":"MADE-UP-2"`), 200, `"isChanged":true,"lot":{"expiresOn":null,"id":1,"isExpired":false,"lotNo":"MADE-UP-2",`},
		{"S5", c.as(helper), "POST", fix, body(`,"lotNo":"MADE-UP-2"`), 200, `"sameLots":[{"expiresOn":"2099-12-31","id":2,"isExpiryDifferent":null,"lotNo":"MADE-UP-2",`},
		{"S6", c.as(boss), "POST", fix, body(`,"lotNo":"X1"`), 409, `{"code":"changed","lot":{"expiresOn":null,"id":1,"isExpired":false,"lotNo":"MADE-UP-2",`},
		{"S1 the history", c.as(helper), "GET", one, "", 200, `{"changes":[{` + other + `,"at":`},
		{"S14", c.as(helper), "POST", "/api/lots/3/correct", body(`,"clear":["expiresOn"]`), 409, `{"code":"lot_sellable_again","lot":{"expiresOn":"2020-12-31","id":3,"isExpired":true,`},
		{"S14 seen", c.as(helper), "POST", "/api/lots/3/correct", body(`,"clear":["expiresOn"],"sellableAgainSeen":"2020-12-31"`), 200, `"isChanged":true,"lot":{"expiresOn":null,"id":3,"isExpired":false,`},
		{"S15", c.as(helper), "GET", one + "?before=1", "", 200, `{"changes":[],"lot":{`},
	} {
		status, got := c.send(t, step.who, step.method, step.path, step.body)
		if status != step.status || !strings.Contains(got, step.want) {
			t.Errorf("STK-11/%s: %d %s, want %d %s", step.scenario, status, got, step.status, step.want)
		}
		for _, cost := range []string{"cost", "Cost", "33.33", "1250"} { // a time may have the same digits
			if strings.Contains(times.ReplaceAllString(got, ""), cost) {
				t.Errorf("STK-11/S10 %s: a cost: %s", step.scenario, got)
			}
		}
	}
	if _, err := owner.Exec(t.Context(), `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up %', new.reason; end $$; create trigger fail before insert on stock.lot_change for each row execute function public.fail()`); err != nil {
		t.Fatal(err)
	}
	if status, got := c.send(t, c.as(boss), "POST", "/api/lots/2/correct", body(`,"lotNo":"X1"`)); status != http.StatusInternalServerError || strings.Contains(got, reason) {
		t.Errorf("STK-11/S10 the database refused: %d %s", status, got)
	}
	var left string
	if err := owner.QueryRow(t.Context(), "select concat_ws(' ', lot_no, (select count(*) from stock.lot_change where lot_id = 2), (select count(*) from platform.audit_log where entity = 'stock.lot' and entity_id = 2)) from stock.lot where id = 2").Scan(&left); err != nil || left != "MADE-UP-2 0 0" {
		t.Errorf("STK-11/S10 after that: %s %v", left, err)
	}
	done()
	written := ""
	files, _ := fs.Glob(os.DirFS(dir), "*")
	for _, name := range files {
		text, err := fs.ReadFile(os.DirFS(dir), name)
		if err != nil {
			t.Fatal(err)
		}
		written += string(text)
	}
	if !strings.Contains(written, "P0001") || strings.Contains(written, "สมมติ") || strings.Contains(written, "X1") {
		t.Errorf("STK-11/S10 the log:\n%s", written)
	}
}

func TestMoveLotThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if _, err := owner.Exec(t.Context(), madeUpLots); err != nil {
		t.Fatal(err)
	}
	const key = "00000000-0000-4000-8000-00000000000"
	for i, step := range []struct {
		scenario, key string
		who           *client
		lot           int
		body          string
		status        int
		want          string
	}{
		{"S11 an assistant", key + "1", c.as(helper), 2, `"sellable","to":"quarantined","qty":4`, 403, `"forbidden"`},
		{"S11 a locked device", key + "1", c.as(0), 2, `"sellable","to":"quarantined","qty":4`, 401, ""},
		{"S11 another shop", key + "1", in(2, 4), 2, `"sellable","to":"quarantined","qty":4`, 404, `"lot_not_found"`},
		{"S8 no key", "", c.as(boss), 2, `"sellable","to":"quarantined","qty":4`, 400, `"bad_request"`},
		{"S6", key + "1", c.as(boss), 2, `"sellable","to":"quarantined","qty":0`, 422, `"field":"qty"`},
		{"S7", key + "1", c.as(boss), 2, `"sellable","to":"quarantined","qty":21`, 409, `"available":20,"code":"not_enough"`},
		{"S5", key + "2", c.as(boss), 2, `"sellable","to":"quarantined","qty":4`, 200, `"moveId":`},
		{"S8", key + "2", c.as(boss), 2, `"sellable","to":"quarantined","qty":4`, 200, `"moveId":`},
		{"S8", key + "2", c.as(boss), 2, `"sellable","to":"quarantined","qty":5`, 409, `"request_reused"`},
		{"S12", key + "3", c.as(boss), 2, `"quarantined","to":"sellable","qty":1`, 403, `"needs_pharmacist"`},
		{"S13", key + "3", c.as(boss), 3, `"sellable","to":"quarantined","qty":1`, 200, `"moveId":`},
		{"S13", key + "4", c.as(boss), 3, `"quarantined","to":"sellable","qty":1`, 409, `"lot_expired"`},
	} {
		step.who.key = step.key
		status, got := c.send(t, step.who, "POST", fmt.Sprintf("/api/lots/%d/move", step.lot), fmt.Sprintf(`{"staffId":%d,"reason":"สมมติ","from":%s}`, step.who.who.Staff, step.body))
		if status != step.status || !strings.Contains(got, step.want) {
			t.Errorf("STK-05/%s, step %d: %d %s, want %d %s", step.scenario, i, status, got, step.status, step.want)
		}
	}
}

func TestHeldLotsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const own, noBills, noRefund = 5, 6, 7 // bill 1 is of the owner, and 2 of own
	if _, err := owner.Exec(t.Context(), madeUpLots+`; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'เม็ดสมมติ', 1, true);
		insert into org.staff (organization_id, name, sales_scope) values (1, 'สมมติ เห็นบิลตัวเอง', 'own'), (1, 'สมมติ เปิดบิลไม่ได้', 'all'), (1, 'สมมติ คืนเงินไม่ได้', 'all');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'owner'), (1, 6, 'owner'), (1, 7, 'owner');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 6, 'sell', false), (1, 6, 'view-sales-report', false), (1, 7, 'refund', false);
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) values (1, 1, gen_random_uuid(), 1, '{}', 'BILL-1', 1), (1, 1, gen_random_uuid(), 1, '{}', 'BILL-2', 5);
		insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) select 1, n, 1, 'สมมติ', 'สมมติ', 1, 1 from generate_series(1, 2) n;
		select set_config('pf.staff_id', '1', true), set_config('pf.shop_id', '1', true), set_config('pf.action', 'bill.returned', true);
		insert into sale.sale_return (shop_id, legal_entity_id, sale_id, n, return_no, event_id, content_hash, reason, amount, device_id) select 1, 1, n, 1, 'RF-' || n, gen_random_uuid(), '', 'typed-' || n, 0, 1 from generate_series(1, 2) n;
		insert into sale.sale_return_line (shop_id, return_id, line_id, lot_id, qty_base, condition, amount) values (1, 1, 1, 2, 1, 'unchecked', 0), (1, 2, 2, 2, 1, 'unsellable', 0);
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) select 1, 2, 'quarantined', 1, 'return', 'sale.sale_return_line:' || n, 'ลูกค้าคืนสินค้า' from generate_series(1, 2) n`); err != nil {
		t.Fatal(err)
	}
	const first, second = "BILL-1 RF-1 unchecked", "BILL-2 RF-2 unsellable"
	for _, one := range []struct {
		scenario string
		who      *client
		status   int
		want     string // of the second return, and then of the first
	}{
		{"STK-05/S3", c.as(boss), 200, second + " typed-2, " + first + " typed-1"},
		{"STK-05/S3 no refunds", c.as(noRefund), 200, second + " -, " + first + " -"},
		{"STK-05/S3 only their own bills", c.as(own), 200, second + " typed-2, none"},
		{"STK-05/S3 no bills", c.as(noBills), 200, "none, none"},
		{"STK-05/S17 an assistant", c.as(helper), 403, ""},
		{"STK-05/S17 a locked device", c.as(0), 401, ""},
	} {
		for _, path := range []string{"/api/held-lots", "/api/lots/2/moves"} {
			status, body := c.send(t, one.who, "GET", path, "")
			type moves []struct {
				Document       string
				CustomerReturn *struct{ BillNo, No, Condition, Reason string }
			}
			var got struct {
				Moves moves
				Lots  []struct{ Moves moves }
			}
			_ = json.Unmarshal([]byte(body), &got) // what is not there is not what is wanted
			if len(got.Lots) > 0 {
				got.Moves = got.Lots[0].Moves
			}
			text := []string{}
			for _, m := range got.Moves {
				if r := m.CustomerReturn; r != nil {
					text = append(text, strings.Join([]string{r.BillNo, r.No, r.Condition, cmp.Or(r.Reason, "-")}, " "))
				} else if strings.HasPrefix(m.Document, "sale.sale_return_line:") {
					text = append(text, "none")
				}
			}
			if said := strings.Join(text, ", "); status != one.status || said != one.want {
				t.Errorf("%s %s: %d %s, want %d %s", one.scenario, path, status, said, one.status, one.want)
			}
			if strings.Contains(strings.ToLower(body), "cost") || strings.Contains(body, "33.33") || one.who.who.Staff == noBills && regexp.MustCompile("BILL|RF-|typed").MatchString(body) {
				t.Errorf("STK-05/S1 %s: more than this one may see: %s", one.scenario, body)
			}
		}
	}
}
