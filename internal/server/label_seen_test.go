package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

// A device asks for the labels again only when labelKey of the set to sell with is not the one of the labels that it keeps.
func TestDeviceHearsOfAChosenLabel(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	d := dbtest.New(t)
	exec := func(sql string) {
		t.Helper()
		if err := dbtest.Exec(t, d.Owner, sql); err != nil {
			t.Fatal(err)
		}
	}
	// The shops 1 and 2 are of one legal entity, 3 of another one of the same group, and 4 of another group. Each has a device with its number, which its owner has signed in and a pharmacist has unlocked.
	exec(`drop index org.organization_only_one; insert into org.organization (name) values ('group'), ('other'); insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b'), (2, 'c');
		insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'), (2, 'three'), (3, 'four');
		insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัช', 'MADE-UP-5'), (2, 'สมมติ อีกเครือ', 'MADE-UP-6'), (1, 'สมมติ เจ้าของ', null), (2, 'สมมติ เจ้าของอีกเครือ', null);
		insert into org.staff_shop (shop_id, staff_id, role) select n, case n when 4 then 2 else 1 end + of.owner, of.role from generate_series(1, 4) n, (values (0, 'pharmacist'), (2, 'owner')) of (owner, role);
		insert into org.device (shop_id, code, name, created_by) select n, 'A', 'สมมติ', case n when 4 then 4 else 3 end from generate_series(1, 4) n;
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) select shop_id, id, created_by, sha256(convert_to(repeat(id::text, 43), 'UTF8')) from org.device order by id;
		insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) select shop_id, device_id, id, staff_id - 2 from org.device_session;
		insert into drugref.content (code, kind) values ('L5', 'label'), ('L6', 'label');
		insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'label', 1, 'สมมติ' from drugref.content where code in ('L5', 'L6') order by code;
		insert into drugref.label (revision_id, name_th, form_th, strength_th, audience, has_unsourced, dose_source) select r.id, 'ฉลากสมมติ', 'สมมติ', 'สมมติ', 'any', false, 'prescriber' from drugref.content_revision r join drugref.content c on c.id = r.content_id where c.code in ('L5', 'L6');
		insert into drugref.label_target (revision_id, formula) select revision_id, 'tablet|oral|MADE-UP-1:5mg' from drugref.label where name_th = 'ฉลากสมมติ'`)
	exec(`update drugref.content set current_revision_id = (select id from drugref.content_revision r where r.content_id = content.id) where code in ('L5', 'L6');
		insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist, dosage_form, route, has_ingredient, ingredients_complete) select o, 'Made-up', 'drug', o, now(), true, 'tablet', 'oral', true, true from unnest(array[1, 1, 2]) o;
		insert into catalog.product_ingredient (organization_id, product_id, position, ingredient_id, substance_name, strength, strength_unit) select p.organization_id, p.id, 1, i.id, 'Made-up 1', 5, 'mg' from catalog.product p, drugref.ingredient i where i.code = 'MADE-UP-1';
		insert into catalog.shop_product (shop_id, product_id) values (1, 1), (1, 2), (2, 1), (2, 2), (3, 1), (3, 2), (4, 3)`)
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	does := func(device int, method, path, body string, into any) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+strings.Repeat(fmt.Sprint(device), 43))
		req.Header.Set("Content-Type", "application/json")
		status, _, answer := send(t, app, req)
		if status >= 300 || into != nil && json.Unmarshal([]byte(answer), into) != nil {
			t.Fatalf("%s %s: %d %s", method, path, status, answer)
		}
	}
	type set struct {
		Products []struct {
			ID                    int
			Fingerprint, LabelKey string
		}
	}
	type kept struct {
		ID          int    `json:"id"`
		Fingerprint string `json:"fingerprint"`
	}
	has, keys := map[int][]kept{}, map[string]string{}
	// news is the products that each device gets when it asks for what changed, as "shop:product", and it keeps them.
	news := func(name string) string {
		t.Helper()
		var said []string
		for device := 1; device <= 4; device++ {
			body, err := json.Marshal(map[string]any{"products": append([]kept{}, has[device]...)})
			if err != nil {
				t.Fatal(err)
			}
			var changed, all, labels set
			does(device, "POST", "/api/sale-set/changes", string(body), &changed)
			does(device, "GET", "/api/sale-set", "", &all)
			does(device, "GET", "/api/sale-set/labels", "", &labels)
			for _, p := range changed.Products {
				said = append(said, fmt.Sprint(device, ":", p.ID))
			}
			has[device] = nil
			for n, p := range all.Products {
				has[device] = append(has[device], kept{p.ID, p.Fingerprint})
				if p.LabelKey == "" || labels.Products[n].ID != p.ID || labels.Products[n].LabelKey != p.LabelKey {
					t.Errorf("OFF-01/S385 %s: device %d has %q to sell with, and %+v for the labels", name, device, p.LabelKey, labels.Products[n])
				}
				keys[fmt.Sprint(device, ":", p.ID)] = p.LabelKey
			}
		}
		return strings.Join(said, " ")
	}
	choose := func(device, product int, code string) {
		t.Helper()
		var page struct {
			DrugKey string
			Labels  []struct {
				Code    string
				Release int
			}
			Chosen, ToChooseAgain []struct{ Version int }
		}
		path := fmt.Sprintf("/api/products/%d/", product)
		does(device, "GET", path+"labels", "", &page)
		one := map[string]any{"drugKey": page.DrugKey, "code": nil, "release": nil, "audience": "any", "symptom": nil, "version": 0}
		for _, l := range page.Labels {
			if l.Code == code {
				one["code"], one["release"] = code, l.Release
			}
		}
		for _, c := range append(page.Chosen, page.ToChooseAgain...) {
			one["version"] = c.Version
		}
		body, err := json.Marshal(one)
		if err != nil {
			t.Fatal(err)
		}
		does(device, "PUT", path+"chosen-label", string(body), nil)
	}
	// What a bill that was sold without the net is compared with when it comes in, as in PRD-01/S143.
	const changedAt = "select 'p' || id || ' ' || updated_at from catalog.product union all select 's' || shop_id || ' ' || product_id || ' ' || updated_at from catalog.shop_product union all select 'u' || id || ' ' || updated_at from catalog.product_unit order by 1"
	sold := dbtest.Rows(t, d.Owner, changedAt)
	if got := news("the first time"); got != "1:1 1:2 2:1 2:2 3:1 3:2 4:3" {
		t.Fatal(got)
	}
	unchosen := keys["1:1"]
	if unchosen != keys["1:2"] || unchosen != keys["3:1"] || strings.Contains(unchosen, ".") {
		t.Errorf("OFF-01/S385 for which nobody chose, it is as it was before: %v", keys)
	}
	for _, step := range []struct {
		name            string
		device, product int // 0: nobody does anything. -1: what the module of the products writes
		code, want      string
	}{
		{"nothing", 0, 0, "", ""},
		{"chosen", 1, 1, "L5", "1:1 2:1"},
		{"nothing since", 0, 0, "", ""},
		{"the same once more", 2, 1, "L5", ""},
		{"another one", 2, 1, "L6", "1:1 2:1"},
		{"by the other legal entity", 3, 1, "L5", "3:1"},
		{"the drug changed, and back", -1, 1, "", "1:1 2:1 3:1"},
		{"and another time", -1, 1, "", "1:1 2:1 3:1"},
		{"by the other group", 4, 3, "L5", "4:3"},
		{"chosen again", 1, 1, "L6", "1:1 2:1"},
		{"no longer", 1, 1, "", "1:1 2:1"},
		{"nothing since that", 0, 0, "", ""},
	} {
		if step.device == -1 {
			exec("insert into label.drug_change (organization_id, product_id, created_by) values (1, 1, 1)")
		} else if step.device != 0 {
			choose(step.device, step.product, step.code)
		}
		if got := news(step.name); got != step.want {
			t.Errorf("OFF-01/S385 %s: %q is new, want %q", step.name, got, step.want)
		}
	}
	if keys["1:1"] != unchosen || keys["1:2"] != unchosen {
		t.Errorf("OFF-01/S385 nobody chose now: %v", keys)
	}
	if got := dbtest.Rows(t, d.Owner, changedAt); got != sold {
		t.Errorf("OFF-01/S385 the products changed since a sale: %s, and before %s", got, sold)
	}
}
