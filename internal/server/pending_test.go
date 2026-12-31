package server

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/api"
	"github.com/somprasongd/pharmaflow/internal/modules/sale"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

func TestPendingWorkThroughHTTP(t *testing.T) {
	dbtest.Alone(t, "each source has 1.5 seconds")
	c, owner := start(t, api.Spec)
	exec := func(sql string) {
		t.Helper()
		if _, err := owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	// Shop 1: a drug that waits, two that can be sold, a food, something of no kind, and two topics that are open. Shop 2: more.
	exec(`insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัช', 'MADE-UP-5');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist');
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, legal_class, needs_pharmacist)
			select 1, 'Made-up ' || n, 'drug', 1, now(), 'general', n in (1, 4, 5) from generate_series(1, 6) n;
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist) values (1, 'Made-up 7', 'food', 1, now(), false), (1, 'Made-up 8', null, null, null, false);
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'เม็ด', 1, true from catalog.product;
		insert into catalog.shop_product (shop_id, product_id) select case when id in (4, 5, 6) then 2 else 1 end, id from catalog.product;
		insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', true, 'สมมติ', now(), 1, 1), (1, 'sell_tramadol', true, 'สมมติ', now(), 1, 1),
			(2, 'drug_bulk_price', true, 'สมมติ', now(), 4, 4), (2, 'drug_item_discount', true, 'สมมติ', now(), 4, 4)`)
	sees := func(scenario string, staff int64, status int, want string) (body string) {
		t.Helper()
		got, body := c.send(t, c.as(staff), "GET", "/api/pending", "")
		var all []struct {
			Kind  string
			Count json.Number
		}
		short := ""
		if got == http.StatusOK {
			if err := json.Unmarshal([]byte(body), &all); err != nil {
				t.Fatal(err)
			}
			for _, one := range all {
				short += one.Kind + " " + one.Count.String() + ";"
			}
		}
		if got != status || short != want {
			t.Errorf("%s %d sees %d %s, want %s", scenario, staff, got, short, want)
		}
		return body
	}
	body := sees("SYS-07/S5", pharm, http.StatusOK, "product.waiting 1;product.kind_unknown 1;product.unchecked 3;")
	if !strings.Contains(body, `{"count":1,"isUrgent":true,"kind":"product.waiting","openAt":"/catalog/products?status=cannot_sell","title":"สินค้าที่รอเภสัชกรยืนยัน ยังขายไม่ได้"}`) {
		t.Errorf("SYS-07/S1 %s", body)
	}
	if body := sees("SYS-07/S5", boss, http.StatusOK, "product.kind_unknown 1;topic.unconfirmed 1;topic.needs_pharmacist 1;"); strings.Count(body, `"openAt":"/settings/shop#topics"`) != 2 {
		t.Errorf("SYS-07/S16 both open the part of the page with the topics: %s", body)
	}
	if body := sees("SYS-07/S5", helper, http.StatusOK, ""); strings.TrimSpace(body) != "[]" {
		t.Errorf("SYS-07/S4 nothing to do: %s", body)
	}
	sees("SYS-07/S8", 0, http.StatusUnauthorized, "")
	for _, one := range pending {
		filter, isList := strings.CutPrefix(one.OpenAt, "/catalog/products?")
		if !isList {
			continue
		}
		want := map[string]int{"product.waiting": 2, "product.kind_unknown": 2, "product.unchecked": 3}[one.Kind] // the first two open one list
		if status, body := c.send(t, c.as(pharm), "GET", "/api/products?"+filter, ""); status != http.StatusOK || strings.Count(body, `"id":`) != want {
			t.Errorf("SYS-07/S2 the list that %s opens: %d %s", one.Kind, status, body)
		}
	}
	exec(`insert into platform.file_object (organization_id, kind, storage_key, mime, size) values (1, 'product_picture', repeat('a', 64), 'image/png', 1);
		insert into catalog.sent_picture (organization_id, product_id, file_id, event_id, from_shop, created_by) select 1, 1, id, gen_random_uuid(), 1, 1 from platform.file_object`)
	sees("PRD-01/S90", pharm, http.StatusOK, "product.waiting 1;product.kind_unknown 1;product.unchecked 3;product.picture_waiting 1;")
	sees("PRD-01/S90", helper, http.StatusOK, "")
	for staff, want := range map[int64]int{pharm: http.StatusOK, helper: http.StatusForbidden} {
		if status, body := c.send(t, c.as(staff), "GET", "/api/waiting-pictures", ""); status != want || strings.Contains(body, `"waitingPictureId":1}`) != (want == http.StatusOK) {
			t.Errorf("PRD-01/S88 %d gets %d %s", staff, status, body)
		}
	}
	exec("update catalog.sent_picture set outcome = 'declined', ended_at = now(), ended_by = 5")
	exec("insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 5, 'edit-products', false), (1, 1, 'enable-unverified', false)")
	sees("SYS-07/S5", pharm, http.StatusOK, "")
	sees("SYS-07/S5", boss, http.StatusOK, "product.kind_unknown 1;topic.needs_pharmacist 1;")
}

func TestPendingShiftsBeginWithTheOldest(t *testing.T) {
	now := time.Now()
	its, err := listed(func(context.Context, db.Reader, time.Time) ([]sale.OpenShift, int64, error) {
		return []sale.OpenShift{{Day: now}, {Day: now.AddDate(0, 0, -3)}}, 2, nil
	})(t.Context(), nil)
	if want := sale.DaysFrom(now.AddDate(0, 0, -3), now); err != nil || its.More != want {
		t.Errorf("PAY-08/S113 the list of all begins with %q, want %q: %v", its.More, want, err)
	}
}
