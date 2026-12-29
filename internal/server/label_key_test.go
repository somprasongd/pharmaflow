package server_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

// A device puts the label of one set with the strength in the other, and only the key tells whether both are of the same product as it is now.
func TestLabelKeyInBothSets(t *testing.T) {
	d := dbtest.New(t)
	exec := func(sql string) {
		t.Helper()
		if err := dbtest.Exec(t, d.Owner, sql); err != nil {
			t.Fatal(err)
		}
	}
	token := strings.Repeat("a", 43)
	exec(`insert into drugref.dosage_form (code, name_th, route, area) values ('capsule', 'แคปซูลสมมติ', 'oral', 'systemic'); insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a');
		insert into org.shop (legal_entity_id, name) values (1, 'one'); insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'); insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('` + token + `'));
		insert into catalog.product (organization_id, trade_name, dosage_form, route, has_ingredient, ingredients_complete) select 1, 'Sommut ' || n, 'tablet', 'oral', true, true from generate_series(1, 3) n;
		insert into catalog.product_ingredient (organization_id, product_id, position, substance_name, strength, strength_unit) select 1, 1, n, 'Made-up ' || n, 5, 'mg' from generate_series(1, 2) n;
		insert into catalog.shop_product (shop_id, product_id, suspended, suspended_reason) values (1, 1, false, null), (1, 2, true, 'x')`)
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	keys := func(path string) (keys map[int64]string, print string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://shop.test/api/sale-set"+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+token)
		res, err := app.Test(req, fiber.TestConfig{Timeout: 0})
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		var set struct {
			Products []struct {
				ID          int64
				Fingerprint string
				LabelKey    *string
			}
		}
		if err != nil || res.StatusCode != 200 || json.Unmarshal(body, &set) != nil {
			t.Fatalf("%s: %d, %v", path, res.StatusCode, err)
		}
		keys = map[int64]string{}
		for _, p := range set.Products {
			if p.LabelKey != nil {
				keys[p.ID] = *p.LabelKey
			}
			if p.ID == 1 {
				print = p.Fingerprint
			}
		}
		return keys, print
	}
	before, print := keys("")
	for _, step := range []struct {
		name, sql string
		isOther   bool
	}{
		{"nothing", "select", false},
		{"a trade name", "update catalog.product set trade_name = 'Sommut New' where id = 1", false},
		{"the kind", "update catalog.product set kind = 'drug', kind_by = 1, kind_at = now() where id = 1", true},
		{"a form", "update catalog.product set dosage_form = 'capsule' where id = 1", true},
		{"a route", "update catalog.product set route = 'vaginal' where id = 1", true},
		{"the strength of one of two", "update catalog.product_ingredient set strength = 10 where product_id = 1 and position = 2", true},
		{"a zero that says nothing", "update catalog.product_ingredient set strength = 10.0 where product_id = 1 and position = 2", false},
		{"in how much", "update catalog.product_ingredient set per_amount = 5, per_unit = 'mL' where product_id = 1 and position = 2", true},
		{"which ingredient", "with new as (insert into drugref.ingredient (code, name_en) values ('MADE-UP-9', 'Made-up 9') returning id) update catalog.product_ingredient set ingredient_id = (select id from new) where product_id = 1 and position = 1", true},
		{"not all is known", "update catalog.product set ingredients_complete = false where id = 1", true},
		{"a kit", "update catalog.product set is_kit = true where id = 1", true},
		{"the generic name", "update catalog.product set generic_name = 'Made-up' where id = 1", true},
		{"the strength as it is printed", "update catalog.product set strength_text = '10 mg' where id = 1", true},
	} {
		exec(step.sql)
		sale, now := keys("")
		labels, _ := keys("/labels")
		if fmt.Sprint(sale) != fmt.Sprint(labels) || len(sale) != 1 {
			t.Errorf("OFF-01/S379 %s: %v to sell with, and %v for the labels", step.name, sale, labels)
		}
		if (sale[1] != before[1]) != step.isOther || step.isOther && now == print {
			t.Errorf("OFF-01/S379 %s: from %q to %q, and the fingerprint from %q to %q", step.name, before[1], sale[1], print, now)
		}
		before, print = sale, now
	}
}
