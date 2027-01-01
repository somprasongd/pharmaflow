package server

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const (
	seller   = 5 // an assistant who may not receive goods
	firstKey = "00000000-0000-4000-8000-000000000001"
	nextKey  = "00000000-0000-4000-8000-000000000002"
)

// The goods of the receipts here: a made-up product with a box of 10, a supplier, and a signed-in device in each shop.
const madeUpGoods = `insert into org.staff (organization_id, name) values (1, 'สมมติ ขายอย่างเดียว'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'assistant');
	insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'receive-goods', false);
	insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'หน้าร้าน', 4);
	insert into org.device_session (shop_id, device_id, staff_id, token_hash) select shop_id, id, created_by, sha256('x') from org.device;
	insert into purchase.supplier (organization_id, name) values (1, 'สมมติ ค้าส่ง');
	insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'กล่อง', 10, false)`

const madeUpBill = `{"supplierId":1,"billNo":"MADE-UP 1","receivedOn":"2026-01-31","dueOn":null,"taxMode":"none","vatRate":null,"billDiscount":43219876,"billTotal":null,
	"lines":[{"productId":1,"unitId":2,"unitName":"กล่อง","unitFactor":10,"baseUnit":"เม็ด","qty":10,"freeQty":0,"unitPrice":null,"lineTotal":98765432,"lineDiscount":12345678,"lotNo":null,"madeOn":null,"expiresOn":null}]}`

// money is what madeUpBill says, and the cost that comes from it.
var money = regexp.MustCompile("98765432|12345678|43219876|43199878|431.?99878")

// at is somebody at the device of the shop, with the key of one request.
func at(shop, staff int64, key string) *client {
	c := in(shop, staff)
	c.who.Device, c.key = shop, key
	return c
}

// checksOfState are looked at in TestReceiptChecksThroughHTTP.
var checksOfState = regexp.MustCompile(`"state":\{"checks":.*?,"unitChanges"`)

func TestReceiptsThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	if status, body := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, body)
	}
	exec(madeUpGoods)
	exec(`drop index org.organization_only_one; insert into org.organization (name) values ('other group'); insert into catalog.product (organization_id, trade_name) values (2, 'Made-up Other');
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (2, 2, 'ขวด', 1, true)`)
	const list, one = "/api/goods-receipts", "/api/goods-receipts/1"
	begin, change := `{"details":`+madeUpBill+`}`, func(version int, bill string) string {
		return fmt.Sprintf(`{"version":%d,"details":%s}`, version, bill)
	}
	for _, step := range []struct {
		scenario     string
		who          *client
		method, path string
		body         string
		status       int
		want         string
		money        bool
	}{
		{"BUY-01/S1 without a key", at(1, helper, ""), "POST", list, begin, 400, "", false},
		{"BUY-01/S1 with something else", at(1, helper, "x"), "POST", list, begin, 400, "", false},
		{"BUY-01/S1", at(1, helper, firstKey), "POST", list, begin, 200, `{"id":1,"isNew":true,"state":{"unitChanges":[],"unitPrices":[{"priceSatang":null,"productId":1,"unit":{"baseUnit":"เม็ด","unitFactor":1,"unitId":1,"unitName":"เม็ด"}},{"priceSatang":null,"productId":1,"unit":{"baseUnit":"เม็ด","unitFactor":10,"unitId":2,"unitName":"กล่อง"}}],"version":1,"warnings":{"isSupplierRetired":false,"license":"missing","sameBills":[]}},"status":"draft"}`, false},
		{"BUY-01/S1 again", at(1, helper, firstKey), "POST", list, begin, 200, `{"id":1,"isNew":false,"state"`, false},
		{"BUY-01/S15 their own draft", at(1, helper, ""), "GET", one, "", 200, `"isMoneyHidden":false`, true},
		{"BUY-01/S15 the owner sees the cost", at(1, boss, ""), "GET", one, "", 200, `"costs":[43199878]`, true},
		{"BUY-01/S15 no money when it is wrong", at(1, helper, ""), "POST", one + "/change", change(1, strings.Replace(madeUpBill, `"qty":10`, `"qty":-1`, 1)), 422, `"details.lines.0.qty"`, false},
		{"BUY-01/S15 the owner saves it", at(1, boss, ""), "POST", one + "/change", change(1, strings.Replace(madeUpBill, "MADE-UP 1", "MADE-UP 2", 1)), 200, `"version":2`, false},
		{"BUY-01/S15 the draft of another", at(1, helper, ""), "GET", one, "", 200, `"isMoneyHidden":true`, false},
		{"BUY-01/S15 the draft of another", at(1, helper, ""), "POST", one + "/change", change(2, madeUpBill), 403, `"receipt_of_other"`, false},
		{"BUY-01/S15 the draft of another", at(1, helper, ""), "POST", one + "/discard", `{"version":2}`, 403, `"receipt_of_other"`, false},
		{"BUY-01/S15 the draft of another", at(1, helper, ""), "POST", one + "/confirm", `{"version":2,"sameBills":[]}`, 403, `"receipt_of_other"`, false},
		{"BUY-01/S15 the list", at(1, helper, ""), "GET", list, "", 200, `{"receipts":[{"billNo":"MADE-UP 2","id":1,"receiptNo":null,"receivedOn":"2026-01-31","status":"draft","supplierName":"สมมติ ค้าส่ง"}]}`, false},
		{"BUY-01/S16 another shop", at(2, 4, ""), "GET", one, "", 404, `"receipt_not_found"`, false},
		{"BUY-01/S16 another shop", at(2, 4, ""), "GET", list, "", 200, `{"receipts":[]}`, false},
		{"BUY-01/S16 another shop", at(2, 4, ""), "POST", one + "/change", change(2, madeUpBill), 404, `"receipt_not_found"`, false},
		{"BUY-01/S16 another shop", at(2, 4, ""), "POST", one + "/confirm", `{"version":2,"sameBills":[]}`, 404, `"receipt_not_found"`, false},
		{"BUY-01/S16 another shop", at(2, 4, ""), "POST", one + "/discard", `{"version":2}`, 404, `"receipt_not_found"`, false},

		{"BUY-01/S15 one of their own", at(1, helper, nextKey), "POST", list, begin, 200, `{"id":3,"isNew":true,"state"`, false},
		{"BUY-01/S15 they confirm it", at(1, helper, ""), "POST", "/api/goods-receipts/3/confirm", `{"version":1,"sameBills":[]}`, 200, `"isAgain":false,"receiptNo":"RC-`, false},
		{"BUY-01/S7 BUY-01/S15 again", at(1, helper, ""), "POST", "/api/goods-receipts/3/confirm", `{"version":1,"sameBills":[]}`, 200, `"isAgain":true,"receiptNo":"RC-`, false},
		{"BUY-01/S15 confirmed", at(1, helper, ""), "GET", "/api/goods-receipts/3", "", 200, `"isMoneyHidden":true`, false},
		{"BUY-01/S15 confirmed, the owner", at(1, boss, ""), "GET", "/api/goods-receipts/3", "", 200, `"costs":[43199878]`, true},
		{"BUY-01/S15 the lots", at(1, helper, ""), "GET", "/api/products/1/lots", "", 200, `"sellable":100`, false},
		{"BUY-01/S8", at(1, boss, ""), "POST", "/api/goods-receipts/3/discard", `{"version":1}`, 409, `"receipt_confirmed"`, false},
		{"BUY-01/S1 a filter", at(1, helper, ""), "GET", list + "?status=confirmed", "", 200, `"id":3`, false},
		{"BUY-01/S32 a filter", at(1, helper, ""), "GET", list + "?lotIncomplete=true&status=confirmed", "", 200, `{"receipts":[{"billNo":"MADE-UP 1","id":3,`, false},
		{"BUY-01/S32 the pending work", at(1, helper, ""), "GET", "/api/pending", "", 200, `{"count":1,"isUrgent":false,"kind":"receipt.lot_incomplete","openAt":"/stock/receipts?lotIncomplete=true",`, false},
		{"BUY-01/S32 nothing to do", at(2, 4, ""), "GET", list + "?lotIncomplete=true", "", 200, `{"receipts":[]}`, false},
		{"BUY-01/S20 not of this group, and not there", at(1, helper, ""), "GET", "/api/products-to-receive?ids=1,2,99", "", 200, `{"products":[{"id":1,"pictureId":null,"strengthText":null,"tradeName":"Made-up Tab","units":[{"baseUnit":"เม็ด","unitFactor":1,"unitId":1,"unitName":"เม็ด"},{"baseUnit":"เม็ด","unitFactor":10,"unitId":2,"unitName":"กล่อง"}],"version":1}]}`, false},
		{"BUY-01/S20 may not receive", at(1, seller, ""), "GET", "/api/products-to-receive?ids=1", "", 403, "", false},
		{"BUY-01/S20 no ids", at(1, helper, ""), "GET", "/api/products-to-receive?ids=x", "", 422, `"field":"ids"`, false},
		{"BUY-01/S58 a new price", at(1, helper, "00000000-0000-4000-8000-000000000003"), "POST", list, strings.Replace(begin, `"lines"`, `"newPrices":[{"productId":1,"unitId":1,"unitName":"เม็ด","unitFactor":1,"baseUnit":"เม็ด","seenSatang":null,"priceSatang":500000}],"lines"`, 1), 200, `{"id":4,"isNew":true,`, false},
		{"BUY-01/S58 read again", at(1, helper, ""), "GET", "/api/goods-receipts/4", "", 200, `"newPrices":[{"baseUnit":"เม็ด","priceSatang":500000,"productId":1,"seenSatang":null,"unitFactor":1,"unitId":1,"unitName":"เม็ด"}]`, true},
		{"BUY-01/S60 an assistant confirms it", at(1, helper, ""), "POST", "/api/goods-receipts/4/confirm", `{"version":1,"sameBills":[3]}`, 200, `"priceOutcomes":[{"outcome":"proposed","unitId":1}]`, false},
		{"BUY-01/S1 no such filter", at(1, helper, ""), "GET", list + "?status=x", "", 422, `"field":"status"`, false},
	} {
		status, body := c.send(t, step.who, step.method, step.path, step.body)
		if status != step.status || !strings.Contains(checksOfState.ReplaceAllString(body, `"state":{"unitChanges"`), step.want) || money.MatchString(body) != step.money {
			t.Errorf("%s: %d %s", step.scenario, status, body)
		}
		if step.who.who.Staff == helper && strings.Contains(body, `"costs"`) {
			t.Errorf("%s: the assistant got costs: %s", step.scenario, body)
		}
	}
	// Something of the lot of receipt 3 filled what line 1 of a made-up bill sold before.
	exec(`insert into stock.backorder (shop_id, ref, product_id, qty, why, sold_at) values (1, 'sale.sale_line:1', 1, 2, 'short', now());
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, backorder_id, filled_by) select shop_id, lot_id, status, -2, 'sale', 'sale.sale_line:1', 1, ref from stock.stock_movement where type = 'receive' and lot_id = 1`)
	for _, step := range []struct{ method, want string }{{"GET", `"canVoid":true,"prices":[],"short":[],"waitAgain":1`}, {"POST", `"waitAgain":1`}} {
		if status, body := c.send(t, at(1, boss, ""), step.method, "/api/goods-receipts/3/void", `{"reason":"สมมติ"}`); status != http.StatusOK || !strings.Contains(body, step.want) {
			t.Errorf("BUY-04/S61 %s: %d %s", step.method, status, body)
		}
	}
	for _, path := range []string{list, one + "/change", one + "/discard", one + "/confirm"} {
		for who, want := range map[int64]int{seller: http.StatusForbidden, 0: http.StatusUnauthorized} {
			if status, body := c.send(t, at(1, who, firstKey), "POST", path, "{}"); status != want {
				t.Errorf("BUY-01/S15 %s as %d: %d %s", path, who, status, body)
			}
		}
	}
	var log string
	if err := owner.QueryRow(t.Context(), "select string_agg(concat(reason, before, after, other_columns), ' ') from platform.audit_log").Scan(&log); err != nil || !strings.Contains(log, "MADE-UP 2") || money.MatchString(log) {
		t.Errorf("BUY-01/S15 the log: %v %s", err, log)
	}
}

func TestReceiptChecksThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if status, body := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, body)
	}
	if _, err := owner.Exec(t.Context(), madeUpGoods); err != nil {
		t.Fatal(err)
	}
	const one, accept = "/api/goods-receipts/1", "/api/goods-receipts/1/accept"
	bill := strings.NewReplacer(`"billTotal":null`, `"billTotal":87654321`, `"unitPrice":null`, `"unitPrice":76543219`).Replace(madeUpBill)
	typed := regexp.MustCompile("87654321|76543219")
	token := regexp.MustCompile(`"seen":"([0-9a-f]+)"`)
	says := func(scenario string, who *client, method, path, body string, status int, want string, isShown bool) string {
		t.Helper()
		got, text := c.send(t, who, method, path, body)
		if got != status || !strings.Contains(text, want) || typed.MatchString(text) != isShown {
			t.Errorf("%s: %d %s, want %d %s", scenario, got, text, status, want)
		}
		return text
	}
	says("BUY-02/S5", at(1, boss, firstKey), "POST", "/api/goods-receipts", `{"details":`+bill+`}`, 200, `{"acceptedAt":null,"acceptedBy":null,"check":"amount"}`, false)
	says("BUY-02/S13 the draft of another", at(1, helper, ""), "GET", one, "", 200, `"check":"total"`, false)
	text := says("BUY-02/S13 who may", at(1, boss, ""), "GET", one, "", 200, `"compared"`, true)
	seen := token.FindAllStringSubmatch(text, -1) // the bill, and then the line
	if len(seen) != 2 {
		t.Fatal(text)
	}
	line, total := `{"version":1,"line":0,"seen":"`+seen[1][1]+`"}`, `{"version":1,"line":null,"seen":"`+seen[0][1]+`"}`
	says("BUY-02/S13 the draft of another", at(1, helper, ""), "POST", accept, line, 403, `"receipt_of_other"`, false)
	says("BUY-02/S13 may not receive", at(1, seller, ""), "POST", accept, line, 403, "", false)
	says("BUY-02/S13 not signed in", at(1, 0, ""), "POST", accept, line, 401, "", false)
	says("BUY-02/S14 another shop", at(2, 4, ""), "POST", accept, line, 404, `"receipt_not_found"`, false)
	says("BUY-02/S9 nobody accepted", at(1, boss, ""), "POST", one+"/confirm", `{"version":1,"sameBills":[]}`, 409, `"unusual"`, false)
	says("BUY-02/S9 the line", at(1, boss, ""), "POST", accept, line, 200, `"check":"amount"`, false)
	says("BUY-02/S9 the total", at(1, boss, ""), "POST", accept, total, 200, `"version":1`, false)
	says("BUY-02/S9 it goes on", at(1, boss, ""), "POST", one+"/confirm", `{"version":1,"sameBills":[]}`, 200, `"receiptNo":"RC-`, false)
}

// waiting goes on when so many requests wait for a lock. None of them may have an answer yet.
func waiting(t *testing.T, owner *pgxpool.Pool, answers chan string, n int) {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		var now int
		if err := owner.QueryRow(t.Context(), "select count(distinct l.pid) from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()").Scan(&now); err != nil {
			t.Fatal(err)
		}
		if now == n {
			return
		}
		if len(answers) > 0 || time.Now().After(end) {
			t.Errorf("%d wait, want %d", now, n)
			return
		}
	}
}

func TestBaseUnitOfReceivedGoods(t *testing.T) {
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	says := func(scenario string, who *client, path, body string, status int, want string) {
		t.Helper()
		if got, text := c.send(t, who, "POST", path, body); got != status || !strings.Contains(text, want) {
			t.Errorf("%s: %d %s, want %d %s", scenario, got, text, status, want)
		}
	}
	rename := func(version int, from, to string) string {
		return strings.Replace(strings.Replace(madeUpDrug, "{", fmt.Sprintf(`{"version": %d, `, version), 1), from, to, 1)
	}
	const product, confirm = "/api/products/1/change", "/api/goods-receipts/1/confirm"
	says("BUY-01/S18", c.as(boss), "/api/products", madeUpDrug, http.StatusCreated, "")
	exec(madeUpGoods)
	says("BUY-01/S18", at(1, boss, firstKey), "/api/goods-receipts", `{"details":`+madeUpBill+`}`, http.StatusOK, "")
	says("BUY-01/S18 renamed first", c.as(boss), product, rename(1, "เม็ด", "แผง"), http.StatusNoContent, "")
	says("BUY-01/S18 renamed first", at(1, boss, ""), confirm, `{"version":1,"sameBills":[]}`, http.StatusUnprocessableEntity, `"details.lines.0.unitId"`)
	says("BUY-01/S18 saved again", at(1, boss, ""), "/api/goods-receipts/1/change", `{"version":1,"details":`+madeUpBill+`}`, http.StatusOK, `"now":{"baseUnit":"แผง","unitFactor":10,"unitId":2,"unitName":"กล่อง"},"was":{"baseUnit":"เม็ด"`)
	says("BUY-01/S18 nobody saw the new name", at(1, boss, ""), confirm, `{"version":1,"sameBills":[]}`, http.StatusUnprocessableEntity, `ตอนคีย์หน่วยเป็น กล่อง (10 เม็ด) ตอนนี้เปลี่ยนเป็น กล่อง (10 แผง)`)
	says("BUY-01/S18 seen", at(1, boss, ""), "/api/goods-receipts/1/change", `{"version":1,"details":`+strings.Replace(madeUpBill, "เม็ด", "แผง", 1)+`}`, http.StatusOK, `"unitChanges":[],"unitPrices":[{"priceSatang":null,"productId":1,"unit":{"baseUnit":"แผง","unitFactor":1,"unitId":1,"unitName":"แผง"}},{"priceSatang":null,"productId":1,"unit":{"baseUnit":"แผง","unitFactor":10,"unitId":2,"unitName":"กล่อง"}}],"version":2`)

	// The receipt goes first and stops at its line, so that the new name comes in the middle of it. Each request has read who
	// sends it before it waits.
	hold, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := hold.Exec(t.Context(), "select from purchase.goods_receipt_line for update"); err != nil {
		t.Fatal(err)
	}
	answers := make(chan string, 2)
	ask := func(who *client, path, body string) {
		status, text := c.send(t, who, "POST", path, body)
		answers <- fmt.Sprint(path, " ", status, " ", text)
	}
	go ask(at(1, boss, ""), confirm, `{"version":2,"sameBills":[]}`)
	waiting(t, owner, answers, 1)
	go ask(in(2, 4), product, rename(2, "เม็ด", "ขวด")) // from another shop: one person does one thing at a time
	waiting(t, owner, answers, 2)
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := soon.From(t, "one", answers) + soon.From(t, "the other", answers)
	if !strings.Contains(got, confirm+" 200") || !strings.Contains(got, product+" 409") || !strings.Contains(got, `"unit_in_use"`) {
		t.Errorf("BUY-01/S18 received first: %s", got)
	}

	exec("insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) select shop_id, lot_id, status, -qty, 'sale', 'sale.made_up:1' from stock.stock_balance")
	says("BUY-01/S17 all of it is gone", c.as(boss), product, rename(2, "เม็ด", "ขวด"), http.StatusConflict, `"unit_in_use"`)
	says("BUY-01/S17 something else", c.as(boss), product, strings.Replace(rename(2, "เม็ด", "แผง"), "Made-up Tab", "Made-up Other", 1), http.StatusNoContent, "")
}

// Each request stops at something that the test holds, after it took the lock of the product. The other one waits for that.
func TestPriceOfReceiptAndOfThePageAtOnce(t *testing.T) {
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	if status, text := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, text)
	}
	exec(madeUpGoods)
	exec(fmt.Sprintf("insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, %d, 'edit-prices', true)", helper))
	readAt := time.Now().Add(time.Minute).UTC().Format(time.RFC3339) // after all that is set here, so that only the version tells
	for i, one := range []struct {
		scenario, hold string
		isPageFirst    bool
		receipt, page  string // the answers
		prices         string
	}{
		{"BUY-01/S69 the receipt was first", "select from purchase.goods_receipt_line for update", false, `200 {"isAgain":false,"priceOutcomes":[{"outcome":"set","unitId":2}]`, `409 {"code":"changed"`, "6000000"},
		{"BUY-01/S69 the page was first", "lock table catalog.product_price in share mode", true, `409 {"code":"price_changed"`, "204 ", "6000000 7000000"},
	} {
		seen, version := "null", 0
		if i > 0 {
			seen, version = "6000000", 1
		}
		typed := fmt.Sprintf(`[{"productId":1,"unitId":2,"unitName":"กล่อง","unitFactor":10,"baseUnit":"เม็ด","seenSatang":%s,"priceSatang":%d}]`, seen, 6000000+i)
		bill := strings.Replace(strings.Replace(madeUpBill, "MADE-UP 1", fmt.Sprint("MADE-UP ", i), 1), `"lines"`, `"newPrices":`+typed+`,"lines"`, 1)
		if status, text := c.send(t, at(1, boss, fmt.Sprintf("00000000-0000-4000-8000-%012d", i)), "POST", "/api/goods-receipts", `{"details":`+bill+`}`); status != http.StatusOK {
			t.Fatal(status, text)
		}
		hold, err := owner.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = hold.Rollback(context.WithoutCancel(t.Context())) }()
		if _, err := hold.Exec(t.Context(), one.hold); err != nil {
			t.Fatal(err)
		}
		receipt, page := make(chan string, 1), make(chan string, 1)
		ask := func(answer chan string, who *client, path, body string) {
			status, text := c.send(t, who, "POST", path, body)
			answer <- fmt.Sprint(status, " ", text)
		}
		confirm := func() {
			ask(receipt, at(1, boss, ""), fmt.Sprintf("/api/goods-receipts/%d/confirm", i+1), `{"version":1,"sameBills":[],"seenPrices":`+typed+`}`)
		}
		set := func() {
			ask(page, in(1, helper), "/api/products/1/units/2/prices", fmt.Sprintf(`{"version":%d,"readAt":%q,"unit":"กล่อง","baseUnit":"เม็ด","priceType":"retail","minQty":1,"priceSatang":7000000,"isTotal":false}`, version, readAt))
		}
		first, second, answers := confirm, set, receipt
		if one.isPageFirst {
			first, second, answers = set, confirm, page
		}
		go first()
		waiting(t, owner, answers, 1)
		go second()
		waiting(t, owner, answers, 2)
		if err := hold.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := soon.From(t, "the receipt", receipt); !strings.HasPrefix(got, one.receipt) {
			t.Errorf("%s: the receipt %s", one.scenario, got)
		}
		if got := soon.From(t, "the page", page); !strings.HasPrefix(got, one.page) {
			t.Errorf("%s: the page %s", one.scenario, got)
		}
		var prices string
		if err := owner.QueryRow(t.Context(), "select string_agg(price_satang::text, ' ' order by id) from catalog.product_price").Scan(&prices); err != nil || prices != one.prices {
			t.Errorf("%s: %s %v, want %s", one.scenario, prices, err, one.prices)
		}
	}
}

func TestNextPriceInReceiptNeedsItsRight(t *testing.T) {
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	if status, text := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, text)
	}
	exec(madeUpGoods)
	exec("insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, 700000, clock_timestamp() + interval '1 day', 1)")
	if status, text := c.send(t, at(1, helper, firstKey), "POST", "/api/goods-receipts", `{"details":`+madeUpBill+`}`); status != http.StatusOK {
		t.Fatal(status, text)
	}
	for _, one := range []struct {
		what   string
		who    int64
		rights string // of the helper, who is an assistant
		sees   bool
	}{
		{"the owner", boss, "", true},
		{"an assistant", helper, "", false},
		{"an assistant with every other right about prices and costs", helper, "'edit-prices', 'view-cost', 'edit-products'", false},
		{"an assistant with this one", helper, "'price-on-receipt'", true},
	} {
		exec(fmt.Sprintf("delete from org.staff_permission where staff_id = %d", helper))
		if one.rights != "" {
			exec(fmt.Sprintf("insert into org.staff_permission (shop_id, staff_id, permission, allowed) select 1, %d, unnest(array[%s]), true", helper, one.rights))
		}
		for path, send := range map[string][2]string{"/api/goods-receipts/1": {"GET", ""}, "/api/goods-receipts/1/change": {"POST", `{"version":1,"details":` + madeUpBill + `}`}} {
			status, text := c.send(t, at(1, one.who, ""), send[0], path, send[1])
			if status != http.StatusOK || !strings.Contains(text, `"unitPrices"`) || strings.Contains(text, `"next":{"priceSatang":700000,`) != one.sees || strings.Contains(text, "700000") != one.sees {
				t.Errorf("BUY-01/S66 %s, %s: %d %s", one.what, path, status, text)
			}
		}
	}
}

func TestVoidReceiptThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const one, void, reason = "/api/goods-receipts/1", "/api/goods-receipts/1/void", "สมมติ คีย์ผิดใบ"
	const rights = "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 2, 'adjust-stock', true)"
	send := `{"reason":"` + reason + `"}`
	const seen = `[{"productId":1,"unitId":2,"unitName":"กล่อง","unitFactor":10,"baseUnit":"เม็ด","seenSatang":null,"priceSatang":7000000}]`
	bill := strings.Replace(madeUpBill, `"lines"`, `"newPrices":`+seen+`,"lines"`, 1)
	move := func(qty, ref int) string {
		return fmt.Sprintf("insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'sellable', %d, 'adjust', 'stock.made_up:%d', 'x')", qty, ref)
	}
	for _, step := range []struct {
		scenario, change   string
		who                *client
		method, path, body string
		status             int
		want               string
	}{
		{"a product", "", c.as(boss), "POST", "/api/products", madeUpDrug, 201, ""},
		{"a draft", madeUpGoods, at(1, helper, firstKey), "POST", "/api/goods-receipts", `{"details":` + bill + `}`, 200, ""},
		{"S2 a draft", "", at(1, boss, ""), "POST", void, send, 409, `"receipt_draft"`},
		{"confirmed by the owner", "", at(1, boss, ""), "POST", one + "/confirm", `{"version":1,"sameBills":[],"seenPrices":` + seen + `}`, 200, `"outcome":"set"`},
		{"S10 only receives goods", "", at(1, helper, ""), "GET", void, "", 403, `"forbidden"`},
		{"S10 only receives goods", "", at(1, helper, ""), "POST", void, send, 403, `"forbidden"`},
		{"S10 another shop", "", at(2, 4, ""), "GET", void, "", 404, `"receipt_not_found"`},
		{"S10 another shop", "", at(2, 4, ""), "POST", void, send, 404, `"receipt_not_found"`},
		{"S2 no reason", rights, at(1, helper, ""), "POST", void, `{"reason":" "}`, 422, `"field":"reason"`},
		{"S5 S12", move(-23, 1), at(1, helper, ""), "GET", void, "", 200, `{"canVoid":false,"prices":[{"beforeSatang":null,"nowSatang":7000000,"priceSatang":7000000,`},
		{"S5", "", at(1, helper, ""), "POST", void, send, 409, `"short":[{"line":0,"lotNo":null,"missing":23,"productId":1,"unit":{"baseUnit":"เม็ด","unitFactor":10,"unitId":2,"unitName":"กล่อง"}}]}`},
		{"S15", "", at(1, boss, nextKey), "POST", one + "/correct", send, 409, `"code":"goods_gone","message":"ยกเลิกใบนี้ไม่ได้ ของบางส่วนออกจากร้านไปแล้ว ยังไม่มีอะไรเปลี่ยน ดูบรรทัดที่ขาด","short":[{"line":0,`},
		{"S1 S9", move(23, 2), at(1, helper, ""), "POST", void, send, 200, `{"isAgain":false,"prices":[{"beforeSatang":null,"nowSatang":7000000,"priceSatang":7000000,"productId":1,`},
		{"S7 S10", "", at(1, boss, ""), "POST", void, send, 409, `สมมติ ผู้ช่วย`},
		{"S1 S10 no cost", "", at(1, helper, ""), "GET", one, "", 200, `"isMoneyHidden":true`},
		{"S1 who and why", "", at(1, helper, ""), "GET", one, "", 200, `"by":"สมมติ ผู้ช่วย","reason":"` + reason + `"}`},
		{"S8 near expiry", "", at(1, helper, ""), "GET", "/api/expiring-lots?group=unknown", "", 200, `"lots":[]`},
		{"S21 the owner confirmed it", "", at(1, helper, nextKey), "POST", one + "/correct", "{}", 403, `"receipt_of_other"`},
		{"S21 another shop", "", at(2, 4, nextKey), "POST", one + "/correct", "{}", 404, `"receipt_not_found"`},
		{"S20 S23", "", at(1, boss, nextKey), "POST", one + "/correct", "{}", 200, `"nowSatang":7000000,"priceSatang":7000000,`},
		{"S16 the other one", "", at(1, helper, ""), "GET", one, "", 200, `"replacedBy":{"id":2,"receiptNo":null,"status":"draft"}`},
		{"S16 the new one", "", at(1, helper, ""), "GET", "/api/goods-receipts/2", "", 200, `"replaces":{"id":1,"receiptNo":"RC-`},
	} {
		if _, err := owner.Exec(t.Context(), step.change); err != nil {
			t.Fatal(err)
		}
		status, body := c.send(t, step.who, step.method, step.path, step.body)
		if status != step.status || !strings.Contains(body, step.want) || money.MatchString(body) || strings.Contains(body, `"costs"`) {
			t.Errorf("BUY-05/%s: %d %s", step.scenario, status, body)
		}
	}
}

// The receipt tells its number, the bills what came back, and the corrected receipt has the same lot under another number of its own.
func TestUndoAndCorrectThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	const receipts, fills, waiting = "/api/goods-receipts", "/api/backorder-fills", "/api/backorders"
	if status, body := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, body)
	}
	for i, step := range []struct {
		scenario, change, method, path, body, want string
	}{
		{"a draft", madeUpGoods + `; insert into stock.backorder (shop_id, ref, product_id, qty, why, sold_at) values (1, 'sale.sale_line:1', 1, 3, 'short', '2026-02-01T03:00Z'), (1, 'sale.sale_line:2', 1, 4, 'short', '2026-02-01T03:00Z')`,
			"POST", receipts, `{"details":` + strings.Replace(madeUpBill, `"lotNo":null`, `"lotNo":"MADE-UP 1"`, 1) + `}`, `"id":1`},
		{"BUY-04/S15", "", "POST", receipts + "/1/confirm", `{"version":1,"sameBills":[]}`, `"closed":2`},
		{"BUY-04/S65 the number of the receipt", "", "GET", fills, "", `"receipt":{"receiptId":1,"receiptNo":"RC-`},
		{"BUY-04/S66", "", "POST", fills + "/2/undo", `{"qty":3,"to":"sellable","staffId":1,"reason":"x1"}`, `"to":"sellable"`},
		{"BUY-04/S81 only the other one waits again because of that", "", "GET", receipts + "/1/void", "", `"waitAgain":1`},
		{"BUY-04/S81", "", "POST", receipts + "/1/correct", `{"reason":"x1"}`, `"waitAgain":1`},
		{"the draft", "", "POST", receipts + "/2/confirm", `{"version":1,"sameBills":[]}`, `"closed":1`},
		{"BUY-04/S80 the corrected receipt fills only the other one", "", "GET", waiting, "", `"qty":3,"soldAt":"2026-02-01T`},
		{"BUY-04/S80 why", "", "GET", waiting, "", `"counts":[{"count":1,"why":"undone_by_hand"}]`},
	} {
		if _, err := owner.Exec(t.Context(), step.change); err != nil {
			t.Fatal(err)
		}
		if status, body := c.send(t, at(1, boss, fmt.Sprintf("00000000-0000-4000-8000-%012d", i+1)), step.method, step.path, step.body); status >= 300 || !strings.Contains(body, step.want) {
			t.Fatalf("%s: %d %s", step.scenario, status, body)
		}
	}
}

func TestBackordersThroughHTTP(t *testing.T) {
	c, owner := start(t, api.Spec)
	if status, body := c.send(t, c.as(boss), "POST", "/api/products", madeUpDrug); status != http.StatusCreated {
		t.Fatal(status, body)
	}
	if err := dbtest.Exec(t, owner, madeUpGoods+`; update org.staff set sales_scope = 'own' where id = 2;
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id) select 1, legal_entity_id, gen_random_uuid(), 1, '{"customer": "สมมติ ลูกค้า"}', 'MADE-UP 1', 1 from org.shop where id = 1;
		insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty, qty_base) values (1, 1, 1, 1, 'x', 'x', 1, 3, 3);
		insert into stock.lot (shop_id, product_id, unit_cost, received_on) values (1, 1, 7770001, '2026-01-31'); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 1, 'sellable', 2, 'receive', 'a.b:1');
		insert into stock.backorder (shop_id, ref, product_id, qty, why, sold_at) values (1, 'sale.sale_line:1', 1, 3, 'short', '2026-02-01T03:00Z')`); err != nil {
		t.Fatal(err)
	}
	const list, work = "/api/backorders", `{"count":1,"isUrgent":false,"kind":"stock.backorder_open","openAt":"/stock/receipts?view=backorders"`
	one := func(bill string) string {
		return `{"backorders":[{"baseUnit":"เม็ด",` + bill + `"boxExpiresOn":null,"id":1,"productId":1,"qty":3,"soldAt":"2026-02-01T03:00:00Z","strengthText":null,"tradeName":"Made-up Tab","why":"not_enough"}],"counts":[{"count":1,"why":"not_enough"}]}`
	}
	for _, step := range []struct {
		scenario string
		who      *client
		path     string
		status   int
		want     string
	}{
		{"BUY-04/S32 BUY-04/S35 the owner", at(1, boss, ""), list, 200, one(`"bill":{"billId":1,"billNo":"MADE-UP 1"},`)},
		{"BUY-04/S35 who sees only their own bills", at(1, helper, ""), list, 200, one("")},
		{"BUY-04/S41 the pending work", at(1, helper, ""), "/api/pending", 200, work},
		{"BUY-04/S41 may not receive", at(1, seller, ""), list, 403, ""},
		{"BUY-04/S41 nobody", at(1, 0, ""), list, 401, ""},
		{"BUY-04/S41 another shop", at(2, 4, ""), list, 200, `{"backorders":[],"counts":[]}`},
		{"BUY-04/S32 no such reason", at(1, boss, ""), list + "?why=x", 422, `"field":"why"`},
	} {
		status, body := c.send(t, step.who, "GET", step.path, "")
		body = strings.ReplaceAll(body, "2026-02-01T10:00:00+07:00", "2026-02-01T03:00:00Z")
		if status != step.status || !strings.Contains(body, step.want) || strings.Contains(body, "7770001") || strings.Contains(strings.ToLower(body), "cost") || strings.Contains(body, "ลูกค้า") {
			t.Errorf("%s: %d %s", step.scenario, status, body)
		}
	}
	const lots, fill, sold = list + "/1/lots", list + "/1/fill", "/api/goods-receipts/99/fill-sold"
	today := time.Now().In(time.FixedZone("", 7*60*60)).Format(time.DateOnly)
	const filled, undo = "/api/backorder-fills", `{"qty":2,"to":"sellable","staffId":1,"reason":"สมมติ ผิดล็อต"}`
	says := func(staff, qty int) string {
		return fmt.Sprintf(`{"staffId":%d,"lotId":1,"qty":%d,"unfit":[]}`, staff, qty)
	}
	for _, step := range []struct {
		scenario     string
		who          *client
		method, path string
		body         string
		status       int
		want         string
	}{
		{"BUY-04/S36 the lots", at(1, helper, ""), "GET", lots, "", 200, `"lots":[{"expiresOn":null,"isExpired":false,"lotId":1,"lotNo":null,"qty":2,"receivedOn":"2026-01-31","recordedOn":"` + today + `","unfit":[]}]}`},
		{"BUY-04/S41 the lots, may not receive", at(1, seller, ""), "GET", lots, "", 403, ""},
		{"BUY-04/S41 the lots, another shop", at(2, 4, ""), "GET", lots, "", 404, `"backorder_not_found"`},
		{"BUY-04/S41 may not receive", at(1, seller, firstKey), "POST", fill, says(seller, 2), 403, ""},
		{"BUY-04/S41 nobody", at(1, 0, firstKey), "POST", fill, says(helper, 2), 401, ""},
		{"BUY-04/S41 another shop", at(2, 4, firstKey), "POST", fill, says(4, 2), 404, `"backorder_not_found"`},
		{"BUY-04/S39 without a key", at(1, helper, ""), "POST", fill, says(helper, 2), 400, ""},
		{"BUY-04/S76 from a receipt, may not receive", at(1, seller, firstKey), "POST", sold, `{"staffId":3}`, 403, ""},
		{"BUY-04/S74 from a receipt, without a key", at(1, helper, ""), "POST", sold, `{"staffId":2}`, 400, ""},
		{"BUY-04/S76 from a receipt that is not there", at(1, helper, firstKey), "POST", sold, `{"staffId":2}`, 404, `"receipt_not_found"`},
		{"BUY-04/S37 more than the lot has", at(1, helper, firstKey), "POST", fill, says(helper, 3), 409, `{"available":2,"code":"not_enough","message":"`},
		{"BUY-04/S37", at(1, helper, firstKey), "POST", fill, says(helper, 2), 200, `"fillId":1}`},
		{"BUY-04/S39 again", at(1, helper, firstKey), "POST", fill, says(helper, 2), 200, `"fillId":1}`},
		{"BUY-04/S37 the rest waits", at(1, helper, ""), "GET", list, "", 200, `"qty":1,`},
		{"BUY-04/S65 what was filled", at(1, helper, ""), "GET", filled, "", 200, `"byName":"สมมติ ผู้ช่วย","canUndo":2,`},
		{"BUY-04/S82 what was filled, may not receive", at(1, seller, ""), "GET", filled, "", 403, ""},
		{"BUY-04/S82 what was filled, another shop", at(2, 4, ""), "GET", filled, "", 200, `{"fills":[]}`},
		{"BUY-04/S82 may not adjust stock", at(1, helper, nextKey), "POST", filled + "/2/undo", undo, 403, ""},
		{"BUY-04/S82 nobody", at(1, 0, nextKey), "POST", filled + "/2/undo", undo, 401, ""},
		{"BUY-04/S82 another shop", at(2, 4, nextKey), "POST", filled + "/2/undo", undo, 404, `"backorder_fill_not_found"`},
		{"BUY-04/S69 without a key", at(1, boss, ""), "POST", filled + "/2/undo", undo, 400, ""},
		{"BUY-04/S67 not as many", at(1, boss, nextKey), "POST", filled + "/2/undo", strings.Replace(undo, "2", "1", 1), 409, `{"available":2,"code":"undo_other","message":"`},
		{"BUY-04/S90 not where they saw it go", at(1, boss, nextKey), "POST", filled + "/2/undo", strings.Replace(undo, "sellable", "quarantined", 1), 409, `"undoesTo":"sellable"}`},
		{"BUY-04/S66", at(1, boss, nextKey), "POST", filled + "/2/undo", undo, 200, `"to":"sellable"}`},
		{"BUY-04/S65 why it was undone, for who may not adjust stock", at(1, helper, ""), "GET", filled, "", 200, `"undone":{"at":`},
		{"BUY-04/S56 may only receive", at(1, helper, nextKey), "POST", list + "/1/end", `{"staffId":2,"qty":1,"reason":"made up"}`, 403, ""},
		{"BUY-04/S55 BUY-04/S99 more than waits after the undo", at(1, boss, nextKey), "POST", list + "/1/end", `{"staffId":1,"qty":4,"reason":"made up"}`, 409, `{"available":3,"code":"backorder_filled","message":"`},
		{"BUY-04/S55", at(1, boss, nextKey), "POST", list + "/1/end", `{"staffId":1,"qty":1,"reason":"made up"}`, 200, `"endId":1,"qty":1}`},
		{"BUY-04/S56 may only receive, the list", at(1, helper, ""), "GET", "/api/backorder-ends", "", 403, ""},
		{"BUY-04/S98 the list", at(1, boss, ""), "GET", "/api/backorder-ends", "", 200, `"canUndoQty":1,"id":1,"productId":1,"qty":1,"reason":"made up",`},
		{"BUY-04/S59 the owner", at(1, boss, ""), "GET", "/api/owner-list", "", 200, `"backorderEnds":{"count":1,"latest":[{`},
		{"BUY-04/S56 another shop", at(2, 4, firstKey), "POST", "/api/backorder-ends/1/undo", `{"staffId":4,"reason":"made up"}`, 404, `"backorder_end_not_found"`},
		{"BUY-04/S56 may only receive, back again", at(1, helper, firstKey), "POST", "/api/backorder-ends/1/undo", `{"staffId":2,"reason":"made up"}`, 403, ""},
		{"BUY-04/S95 the number of the end", at(1, boss, nextKey), "POST", "/api/backorder-ends/1/undo", `{"staffId":1,"reason":"made up"}`, 409, `"request_reused"`},
		{"BUY-04/S58", at(1, boss, firstKey), "POST", "/api/backorder-ends/1/undo", `{"staffId":1,"reason":"made up"}`, 200, `"endId":2,"qty":1}`},
	} {
		if status, body := c.send(t, step.who, step.method, step.path, step.body); status != step.status || !strings.Contains(body, step.want) || strings.Contains(body, "7770001") || strings.Contains(strings.ToLower(body), "cost") {
			t.Errorf("%s: %d %s", step.scenario, status, body)
		}
	}
	if _, body := c.send(t, at(1, helper, ""), "GET", filled, ""); strings.Contains(body, "สมมติ ผิดล็อต") {
		t.Errorf("BUY-04/S65 the reason, for who may not adjust stock: %s", body)
	}
	for _, who := range []*client{at(1, seller, ""), at(2, 4, "")} {
		if _, body := c.send(t, who, "GET", "/api/pending", ""); strings.Contains(body, "stock.backorder_open") {
			t.Errorf("BUY-04/S41 the pending work of %d: %s", who.who.Staff, body)
		}
	}
}
