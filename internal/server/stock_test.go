package server

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/api"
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
