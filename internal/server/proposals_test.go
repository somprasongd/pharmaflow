package server

import (
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestPriceProposalsThroughHTTP(t *testing.T) {
	dbtest.Alone(t, "each source of the pending work has 1.5 seconds")
	c, owner := start(t, api.Spec)
	bill := strings.Replace(madeUpBill, `"lines"`, `"newPrices":[{"productId":1,"unitId":2,"unitName":"กล่อง","unitFactor":10,"baseUnit":"เม็ด","seenSatang":null,"priceSatang":7000000}],"lines"`, 1)
	const (
		list, decide = "/api/price-proposals", "/api/price-proposals/1/decide"
		take         = `{"isTaken":true,"seen":{"nowSatang":null,"priceSatang":7000000,"isUnusual":false}}`
		work         = `"kind":"receipt.price_proposed","openAt":"/stock/price-proposals"`
		page         = `{"version":0,"readAt":"2099-01-01T00:00:00Z","unit":"กล่อง","baseUnit":"เม็ด","priceType":"retail","minQty":1,"priceSatang":8000000,"isTotal":false}`
	)
	other := func(rights string) string { // of the helper, who is an assistant
		return "delete from org.staff_permission where staff_id = 2; insert into org.staff_permission (shop_id, staff_id, permission, allowed) select 1, 2, unnest(array[" + rights + "]::text[]), true"
	}
	for _, one := range []struct {
		what, change string
		who          *client
		method, path string
		send         string
		status       int
		has, hasNot  string
	}{
		{"a product", "", c.as(boss), "POST", "/api/products", madeUpDrug, 201, "", ""},
		{"a draft", madeUpGoods, at(1, helper, firstKey), "POST", "/api/goods-receipts", `{"details":` + bill + `}`, 200, "", ""},
		{"confirmed", "", at(1, helper, ""), "POST", "/api/goods-receipts/1/confirm", `{"version":1,"sameBills":[]}`, 200, `"outcome":"proposed"`, ""},
		{"BUY-01/S80 the list", "", c.as(boss), "GET", list, "", 200, `"isUnusual":false,"keyedBy":"สมมติ ผู้ช่วย","nowSatang":null,"priceSatang":7000000,`, ""},
		{"BUY-01/S80 the pending work", "", c.as(boss), "GET", "/api/pending", "", 200, `{"count":1,"isUrgent":false,` + work, ""},
		{"BUY-01/S89 an assistant", "", c.as(helper), "GET", list, "", 403, "", ""},
		{"BUY-01/S89 an assistant decides", "", c.as(helper), "POST", decide, take, 403, "", ""},
		{"BUY-01/S89 no such work for an assistant", "", c.as(helper), "GET", "/api/pending", "", 200, "", work},
		{"BUY-01/S89 with every other right", other("'edit-prices', 'view-cost', 'edit-products'"), c.as(helper), "GET", list, "", 403, "", ""},
		{"BUY-01/S89 decides with every other right", "", c.as(helper), "POST", decide, take, 403, "", ""},
		{"BUY-01/S89 another legal entity", "", in(2, 4), "GET", list, "", 200, `{"proposals":[]}`, ""},
		{"BUY-01/S89 another legal entity decides", "", in(2, 4), "POST", decide, take, 404, `"price_proposal_not_found"`, ""},
		{"BUY-01/S89 no such work in another shop", "", in(2, 4), "GET", "/api/pending", "", 200, "", work},
		{"BUY-01/S89 not a proposal", "", c.as(boss), "POST", "/api/price-proposals/9/decide", take, 404, `"price_proposal_not_found"`, ""},
		{"BUY-01/S88 no cost for who may not see it", other("'price-on-receipt'"), c.as(helper), "GET", list, "", 200, `"priceSatang":7000000`, "cost"},
		{"BUY-01/S89 the right is gone", other(""), c.as(helper), "POST", decide, take, 403, "", ""},
		{"BUY-01/S82 without what they saw", "", c.as(boss), "POST", decide, `{"isTaken":true}`, 422, `"field":"seen"`, ""},
		{"BUY-01/S81 taken", "", c.as(boss), "POST", decide, take, 204, "", ""},
		{"BUY-01/S85 sent again", "", c.as(boss), "POST", decide, take, 204, "", ""},
		{"BUY-01/S86 the page with the prices from before", "", c.as(boss), "POST", "/api/products/1/units/2/prices", page, 409, `"changed"`, ""},
		{"BUY-01/S81 the price", "", c.as(boss), "GET", "/api/products/1/prices", "", 200, `"priceSatang":7000000`, "8000000"},
		{"BUY-01/S81 nothing to do", "", c.as(boss), "GET", "/api/pending", "", 200, "", work},
	} {
		if _, err := owner.Exec(t.Context(), one.change); err != nil {
			t.Fatal(err)
		}
		status, text := c.send(t, one.who, one.method, one.path, one.send)
		if status != one.status || !strings.Contains(text, one.has) || one.hasNot != "" && strings.Contains(text, one.hasNot) || strings.HasPrefix(one.path, list) && money.MatchString(text) {
			t.Errorf("%s: %d %s", one.what, status, text)
		}
	}
}
