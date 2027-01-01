package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/server"
)

// With the program as it is put together, as one module tells the other that a drug is another one now.
func TestChosenLabelOfAChangedDrug(t *testing.T) {
	dbtest.Alone(t, "each request has a second")
	d := dbtest.New(t)
	exec := func(sql string) {
		t.Helper()
		if err := dbtest.Exec(t, d.Owner, sql); err != nil {
			t.Fatal(err)
		}
	}
	// 1 is a pharmacist in shops 1 and 2, of two legal entities, and has unlocked a device in each. 2 owns both without a licence, and has unlocked device 3.
	exec(`insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b'); insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two');
		insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัช', 'MADE-UP-5'), (1, 'สมมติ เจ้าของ', null); insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'pharmacist'), (2, 1, 'pharmacist'), (1, 2, 'owner'), (2, 2, 'owner');
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (2, 'A', 'อีกบริษัทสมมติ', 1), (1, 'B', 'หลังร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) select shop_id, id, 2, sha256(convert_to(repeat(id::text, 43), 'UTF8')) from org.device order by id;
		insert into org.staff_unlock (shop_id, device_id, session_id, staff_id) select shop_id, device_id, id, case device_id when 3 then 2 else 1 end from org.device_session;
		with c as (insert into drugref.content (code, kind) values ('L5', 'label') returning id), r as (insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'label', 1, 'สมมติ' from c returning id),
			l as (insert into drugref.label (revision_id, name_th, form_th, strength_th, audience, has_unsourced, dose_source) select id, 'ฉลากสมมติ', 'สมมติ', 'สมมติ', 'any', false, 'prescriber' from r returning revision_id)
			insert into drugref.label_target (revision_id, formula) select revision_id, 'tablet|oral|MADE-UP-1:5mg' from l;
		update drugref.content set current_revision_id = (select id from drugref.content_revision r where r.content_id = content.id) where code = 'L5'`)
	exec("insert into drugref.dosage_form (code, name_th, route, area) values ('capsule', 'ยาแคปซูลสมมติ', 'oral', 'systemic')")
	app := server.New("1.2.3", d.App, fstest.MapFS{}, nil)
	does := func(device int, method, path, body string, want int) string {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, "http://shop.test"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Cookie", "__Host-pharmaflow="+strings.Repeat(fmt.Sprint(device), 43))
		req.Header.Set("Content-Type", "application/json")
		status, _, answer := send(t, app, req)
		if status != want {
			t.Fatalf("%s %s: %d %s", method, path, status, answer)
		}
		return answer
	}
	details := func(strength, name string) string {
		return `"confirm": true, "details": {"kind": "drug", "legalClass": "general", "tradeName": "` + name + `", "nameTh": null, "genericName": null, "strengthText": null, "dosageForm": "tablet", "bottleMl": null, "route": "oral", "isKit": false,
			"ingredientsKnown": "complete", "ingredients": [{"code": "MADE-UP-1", "name": null, "strength": "` + strength + `", "strengthUnit": "mg", "perAmount": null, "perUnit": null}], "manufacturer": null, "registrationNo": null, "baseUnit": "เม็ด"}}`
	}
	for n := range 2 {
		does(1, "POST", "/api/products", "{"+details("5", fmt.Sprint("Made-up ", n)), http.StatusCreated)
	}
	exec("insert into catalog.shop_product (shop_id, product_id) select s, id from catalog.product, unnest(array[1, 2]) s")
	// Somebody is at the screens all the time. On a busy machine this test takes longer than the two minutes after which they lock.
	atTheScreens := func() {
		t.Helper()
		exec("update org.staff_unlock set active_at = now()")
	}
	version := 1
	change := func(device int, strength, name string, more ...string) { // more: what to write in place of what
		t.Helper()
		atTheScreens()
		body := details(strength, name)
		if len(more) > 0 && !strings.Contains(body, more[0]) {
			t.Fatal(more)
		}
		does(device, "POST", "/api/products/1/change", fmt.Sprintf(`{"version": %d, `, version)+strings.NewReplacer(more...).Replace(body), http.StatusNoContent)
		version++
	}
	choose := func(device, status int) string {
		t.Helper()
		var now struct {
			DrugKey               string
			Labels, ToChoose      []struct{ Release int }
			Chosen, ToChooseAgain []struct{ Version int }
		}
		if err := json.Unmarshal([]byte(does(device, "GET", "/api/products/1/labels", "", http.StatusOK)), &now); err != nil {
			t.Fatal(err)
		}
		seen := 0
		for _, c := range append(now.Chosen, now.ToChooseAgain...) {
			seen = c.Version
		}
		return does(device, "PUT", "/api/products/1/chosen-label", fmt.Sprintf(`{"drugKey": %q, "code": "L5", "release": %d, "audience": "any", "symptom": null, "version": %d}`, now.DrugKey, append(now.Labels, now.ToChoose...)[0].Release, seen), status)
	}
	const chosen = `"chosen":[{"audience":"any","code":"L5","symptom":null,"version":`
	is := func(what string, inUse bool, pending string) {
		t.Helper()
		for device := 1; device <= 2; device++ {
			page, set := does(device, "GET", "/api/products/1/labels", "", http.StatusOK), does(device, "GET", "/api/sale-set/labels", "", http.StatusOK)
			if strings.Contains(page, chosen) != inUse || strings.Contains(set, chosen) != inUse || strings.Contains(page, `"toChooseAgain":[]`) != inUse {
				t.Errorf("%s, in shop %d: %s, and the device has %s", what, device, page, set[strings.Index(set, `"products":`):])
			}
			if work := does(device, "GET", "/api/pending", "", http.StatusOK); strings.Contains(work, "label.choose_again") != (pending != "") || !strings.Contains(work, pending) {
				t.Errorf("LBL-03/S21 %s, in shop %d: %s", what, device, work)
			}
		}
	}
	choose(3, http.StatusForbidden)
	const warning = `{"text": "ง่วงสมมติ"}`
	does(3, "POST", "/api/label-warnings", warning, http.StatusForbidden)
	if kept := does(1, "POST", "/api/label-warnings", warning, http.StatusOK); !strings.Contains(kept, `"id":1,"isNew":true,"text":"ง่วงสมมติ"`) {
		t.Errorf("LBL-05/S1 %s", kept)
	}
	if list := does(3, "GET", "/api/label-phrases", "", http.StatusOK); !strings.Contains(list, `"warnings":[{"id":1,"text":"ง่วงสมมติ"}]`) {
		t.Errorf("LBL-05/S2 who writes drafts has %s", list)
	}
	does(3, "POST", "/api/label-warnings/1/retire", "{}", http.StatusForbidden) // LBL-05/S9
	does(2, "POST", "/api/label-warnings/1/retire", "{}", http.StatusNotFound)
	does(1, "POST", "/api/label-warnings/1/retire", "{}", http.StatusNoContent)
	does(1, "POST", "/api/label-warnings/1/retire", "{}", http.StatusNoContent)
	choose(1, http.StatusNoContent)
	choose(2, http.StatusNoContent)
	is("LBL-03/S18 chosen in both", true, "")
	change(1, "5", "Made-up new")
	is("LBL-03/S19 another name", true, "")
	const waits = `"count":1,"isUrgent":false,"items":[],"kind":"label.choose_again","openAt":"/catalog/products?ids=1"`
	change(1, "10", "Made-up new")
	is("LBL-03/S19 another strength", false, waits)
	change(2, "5", "Made-up new")
	is("LBL-03/S19 the strength from before", false, waits)
	if list := does(1, "GET", "/api/products?ids=1", "", http.StatusOK); strings.Count(list, `"id":`) != 1 || !strings.Contains(list, `"id":1,`) {
		t.Errorf("LBL-03/S21 the list of that work: %s", list)
	}
	if work := does(3, "GET", "/api/pending", "", http.StatusOK); strings.Contains(work, "choose_again") {
		t.Errorf("LBL-03/S21 the owner cannot do it: %s", work)
	}
	choose(1, http.StatusNoContent)
	choose(2, http.StatusNoContent)
	is("LBL-03/S19 chosen again", true, "")
	for _, one := range [][]string{{`"dosageForm": "tablet"`, `"dosageForm": "capsule"`}, {`"route": "oral"`, `"route": "topical"`}, {`"isKit": false`, `"isKit": true`}, {`"strengthText": null`, `"strengthText": "สมมติ"`}} {
		change(1, "5", "Made-up new", one...)
		is("LBL-03/S19 now "+one[1], false, waits)
		change(1, "5", "Made-up new")
		is("LBL-03/S19 no longer "+one[1], false, waits)
		choose(1, http.StatusNoContent)
		choose(2, http.StatusNoContent)
		is("LBL-03/S19 chosen again", true, "")
	}
	unknown := []string{`"strength": "5", "strengthUnit": "mg"`, `"strength": null, "strengthUnit": null`}
	change(1, "5", "Made-up new", unknown...)
	choose(1, http.StatusNoContent)
	choose(2, http.StatusNoContent)
	is("LBL-03/S23 nobody knows the strength", true, "")
	change(1, "5", "Made-up new", append([]string{`"manufacturer": null`, `"manufacturer": "สมมติ"`}, unknown...)...)
	is("LBL-03/S23 what says no strength", true, "")
	for _, name := range [][]string{{`"tradeName": "Made-up new"`, `"tradeName": "Made-up new 10"`}, {`"nameTh": null`, `"nameTh": "สมมติ 10"`}, {`"genericName": null`, `"genericName": "Made-up 10"`}} {
		change(1, "5", "Made-up new", append(name, unknown...)...)
		is("LBL-03/S23 now "+name[1], false, waits)
		change(1, "5", "Made-up new", unknown...)
		choose(1, http.StatusNoContent)
		choose(2, http.StatusNoContent)
		is("LBL-03/S23 chosen again", true, "")
	}
	// The owner writes a draft in shop 1, and the pharmacist decides. What nobody accepted is nowhere else.
	own := func(device int) string {
		var now struct{ DrugKey string }
		if err := json.Unmarshal([]byte(does(device, "GET", "/api/products/1/labels", "", http.StatusOK)), &now); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf(`{"id": null, "version": 0, "drugKey": %q, "text": {"name": "ร้านสมมติ", "audience": "any", "minAgeMonths": null, "maxAgeMonths": null, "lines": [{"field": "dose", "text": "ร่างสมมติ", "phrase": null, "numbers": []}]}}`, now.DrugKey)
	}
	does(3, "PUT", "/api/products/1/own-label", own(3), http.StatusNoContent)
	const draft = `"count":1,"isUrgent":false,"items":[],"kind":"label.own_waiting","openAt":"/catalog/products?ids=1"`
	for device, isThere := range map[int]bool{1: true, 2: false, 3: false} {
		if work := does(device, "GET", "/api/pending", "", http.StatusOK); strings.Contains(work, draft) != isThere || strings.Contains(work, "own_waiting") != isThere {
			t.Errorf("LBL-03/S31 of device %d: %s", device, work)
		}
		for _, path := range []string{"", "/labels", "/drugs"} {
			if set := does(device, "GET", "/api/sale-set"+path, "", http.StatusOK); strings.Contains(set, "ร่างสมมติ") {
				t.Errorf("LBL-03/S36 device %d gets the draft with %q", device, path)
			}
		}
	}
	const accept = `{"id": 1, "version": 1, "decision": "accept", "reason": null}`
	does(3, "PUT", "/api/products/1/own-label/decision", accept, http.StatusForbidden)
	does(2, "PUT", "/api/products/1/own-label/decision", accept, http.StatusConflict)
	does(1, "PUT", "/api/products/1/own-label/decision", accept, http.StatusNoContent)
	does(2, "PUT", "/api/products/1/own-label", own(2), http.StatusNoContent) // of a pharmacist
	for device := 1; device <= 2; device++ {
		page, work := does(device, "GET", "/api/products/1/labels", "", http.StatusOK), does(device, "GET", "/api/pending", "", http.StatusOK)
		if strings.Count(page, `"isAccepted":true`) != 1 || strings.Contains(page, `"isAccepted":null`) || strings.Contains(work, "own_waiting") {
			t.Errorf("LBL-03/S25 LBL-03/S26 LBL-03/S30 of device %d: %s %s", device, page, work)
		}
	}

	// With what is in it known in part or not at all, only words say which drug it is. Of the product 2 the shop knows everything until its turn.
	versions, legal := map[int]int{1: version, 2: 1}, map[int]int{}
	saves := func(product int, name string, more ...string) {
		t.Helper()
		atTheScreens()
		does(1, "POST", fmt.Sprintf("/api/products/%d/change", product), fmt.Sprintf(`{"version": %d, `, versions[product])+strings.NewReplacer(more...).Replace(details("5", name)), http.StatusNoContent)
		versions[product]++
	}
	type told struct {
		Products []struct {
			ID              int
			LabelKey        string
			Labels          []string
			Chosen          []struct{ Code string }
			IsToChooseAgain bool
		}
	}
	// writes saves the label of the shop again and chooses it, in both legal entities.
	writes := func(product int) {
		t.Helper()
		for device := 1; device <= 2; device++ {
			var page struct {
				DrugKey string
				Labels  []struct {
					Code    string
					Release int
				}
				Chosen, ToChooseAgain []struct{ Version int }
				Own                   []struct{ ID, Version int }
			}
			path := fmt.Sprintf("/api/products/%d/", product)
			reads := func() {
				if err := json.Unmarshal([]byte(does(device, "GET", path+"labels", "", http.StatusOK)), &page); err != nil {
					t.Fatal(err)
				}
			}
			reads()
			id, at := "null", 0
			if len(page.Own) > 0 {
				id, at = fmt.Sprint(page.Own[0].ID), page.Own[0].Version
			}
			does(device, "PUT", path+"own-label", fmt.Sprintf(`{"id": %s, "version": %d, "drugKey": %q, "text": {"name": "ร้านสมมติ", "audience": "any", "minAgeMonths": null, "maxAgeMonths": null, "lines": [{"field": "dose", "text": "ข้อความสมมติ", "phrase": null, "numbers": []}]}}`, id, at, page.DrugKey), http.StatusNoContent)
			reads()
			seen := 0
			for _, c := range append(page.Chosen, page.ToChooseAgain...) {
				seen = c.Version
			}
			does(device, "PUT", path+"chosen-label", fmt.Sprintf(`{"drugKey": %q, "code": %q, "release": %d, "audience": "any", "symptom": null, "version": %d}`, page.DrugKey, page.Labels[0].Code, page.Labels[0].Release, seen), http.StatusNoContent)
			legal[device] = page.Own[0].ID
		}
	}
	// used is whether every device has the label of the shop as the one that was chosen. If not, nothing is chosen and the pending work has it.
	used := func(what string, product int, want bool) (keys string) {
		t.Helper()
		for device := 1; device <= 2; device++ {
			var labels, sale told
			if json.Unmarshal([]byte(does(device, "GET", "/api/sale-set/labels", "", http.StatusOK)), &labels) != nil || json.Unmarshal([]byte(does(device, "GET", "/api/sale-set", "", http.StatusOK)), &sale) != nil {
				t.Fatal("cannot be read")
			}
			its, code, work := labels.Products[product-1], fmt.Sprint("OWN-", legal[device]), does(device, "GET", "/api/pending", "", http.StatusOK)
			isUsed, isWaiting := strings.Contains(fmt.Sprint(its.Labels), code) && strings.Contains(fmt.Sprint(its.Chosen), code), strings.Contains(work, "label.choose_again")
			if isUsed != want || its.IsToChooseAgain == want || isWaiting == want || !want && strings.Contains(fmt.Sprint(its.Labels), code) || sale.Products[product-1].LabelKey != its.LabelKey {
				t.Errorf("LBL-03/S47 product %d, %s, device %d: %+v, and it waits: %t", product, what, device, its, isWaiting)
			}
			keys += its.LabelKey + " "
		}
		return keys
	}
	in := `[{"code": "MADE-UP-1", "name": null, "strength": "5", "strengthUnit": "mg", "perAmount": null, "perUnit": null}]`
	for product := 1; product <= 2; product++ {
		saves(product, "Demo 5 mg")
		writes(product)
		used("all known", product, true)
		saves(product, "Demo 10 mg", `"registrationNo": null`, `"registrationNo": "สมมติ 10"`, `"nameTh": null`, `"nameTh": "สมมติ 10"`)
		used("all known, with other names", product, true)
		for what, some := range map[string][]string{"nothing known": {`"ingredientsKnown": "complete", "ingredients": ` + in, `"ingredientsKnown": "unknown", "ingredients": []`}, "known in part": {`"ingredientsKnown": "complete"`, `"ingredientsKnown": "partial"`},
			"no strength": unknown} {
			saves(product, "Demo 5 mg", some...)
			writes(product)
			before := used(what, product, true)
			saves(product, "Demo 5 mg", append([]string{`"manufacturer": null`, `"manufacturer": "สมมติ"`}, some...)...)
			if used(what+", another manufacturer", product, true) != before {
				t.Errorf("LBL-03/S47 %s: a manufacturer says nothing of the drug", what)
			}
			for _, field := range [][]string{{`"Demo 5 mg"`, `"Demo 10 mg"`}, {`"nameTh": null`, `"nameTh": "สมมติ 10"`}, {`"genericName": null`, `"genericName": "Made-up 10"`}, {`"registrationNo": null`, `"registrationNo": "สมมติ 10"`}, {`"strengthText": null`, `"strengthText": "10 mg"`}} {
				saves(product, "Demo 5 mg", append(field, some...)...)
				if used(what+", now "+field[1], product, false) == before {
					t.Errorf("LBL-03/S47 %s, now %s: no device asks again", what, field[1])
				}
				saves(product, "Demo 5 mg", some...)
				used(what+", no longer "+field[1], product, false)
				writes(product)
				before = used(what+", written again", product, true)
			}
		}
		saves(product, "Demo 5 mg")
		writes(product)
	}

	// What who writes a draft for the product 1 was warned of stays with it, also when somebody changes a product meanwhile.
	type written struct {
		ID, Version int
		Revisions   []struct {
			Warned *struct {
				Here                   []struct{ BottleMl int }
				Label                  *struct{ IsStrengthUnsure bool }
				IsOfOldDrug, IsUnknown bool
			}
		}
	}
	type page struct {
		ForVersion int
		DrugKey    string
		Own        []written
	}
	look := func(product int) (its page) {
		t.Helper()
		if err := json.Unmarshal([]byte(does(1, "GET", fmt.Sprintf("/api/products/%d/labels", product), "", http.StatusOK)), &its); err != nil {
			t.Fatal(err)
		}
		return its
	}
	newest := func() written {
		t.Helper()
		return slices.MaxFunc(look(1).Own, func(a, b written) int { return a.ID - b.ID })
	}
	words := 0
	// drafts saves other words: another revision of the last label, or a new label. began and seen: the product as the page had it first, and has it now. source: the version of the product 2 that they are a copy of, or 0.
	drafts := func(isNew bool, began, seen page, code string, release, source, status int) string {
		t.Helper()
		atTheScreens()
		words++
		id, version, copied := "null", 0, ""
		if !isNew {
			its := newest()
			id, version = fmt.Sprint(its.ID), its.Version
			code = strings.Replace(code, "OWN", "OWN-"+id, 1)
		}
		if source != 0 {
			copied = fmt.Sprintf(`"copied": {"productId": 2, "version": %d}, `, source)
		}
		answer := does(3, "PUT", "/api/products/1/own-label", fmt.Sprintf(`{"id": %s, "version": %d, "drugKey": %q, %s"began": {"drugKey": %q, "version": %d, "seenVersion": %d, "code": %q, "release": %d}, "text": {"name": "ร่าง %d", "audience": "any", "minAgeMonths": null, "maxAgeMonths": null, "lines": [{"field": "dose", "text": "ร่างสมมติ", "phrase": null, "numbers": []}]}}`,
			id, version, look(1).DrugKey, copied, began.DrugKey, began.ForVersion, seen.ForVersion, code, release, words), status)
		if status != http.StatusNoContent {
			return answer
		}
		said, its := "", newest().Revisions[0].Warned
		for _, h := range its.Here {
			said += fmt.Sprint(h.BottleMl, " ")
		}
		if its.Label != nil && its.Label.IsStrengthUnsure {
			said += "unsure "
		}
		return said + fmt.Sprint(its.IsOfOldDrug, its.IsUnknown)
	}
	tells := func(what, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s: %s, want %s", what, got, want)
		}
	}
	holds := func(ml int) page {
		t.Helper()
		saves(1, "Demo 5 mg", `"bottleMl": null`, fmt.Sprintf(`"bottleMl": %d`, ml))
		return look(1)
	}
	first, source := holds(60), look(2).ForVersion
	tells("LBL-05/S39 as it was compared", drafts(true, first, first, "L5", 1, source, http.StatusNoContent), "60 false false")
	next := holds(120)
	tells("LBL-05/S39 the next one, after another size", drafts(false, next, next, "OWN", 1, 0, http.StatusNoContent), "60 120 false false")
	last := holds(90)
	if got := drafts(false, next, next, "OWN", 2, source, http.StatusConflict); !strings.Contains(got, `"drug_changed"`) {
		t.Errorf("LBL-05/S40 the page did not know of that size: %s", got)
	}
	tells("LBL-05/S40 it was loaded again", drafts(false, next, last, "OWN", 2, source, http.StatusNoContent), "60 120 90 false true")
	tells("LBL-05/S39 and once more", drafts(false, last, last, "OWN", 3, source, http.StatusNoContent), "60 120 90 false true")

	saves(1, "Demo 5 mg", unknown...)
	first = look(1)
	saves(1, "Demo 5 mg")
	next = look(1)
	tells("LBL-05/S41 somebody put in the strength meanwhile", drafts(true, first, next, "L5", 1, 0, http.StatusNoContent), "unsure true false")
	tells("LBL-05/S41 it was there", drafts(true, next, next, "L5", 1, 0, http.StatusNoContent), "false false")
	saves(2, "Demo 5 mg", unknown...)
	source = look(2).ForVersion
	tells("LBL-05/S41 that of the other one is not known", drafts(true, next, next, "L5", 1, source, http.StatusNoContent), "0 unsure false false")
	saves(2, "Demo 5 mg")
	tells("LBL-05/S41 and was put in before it was sent again", drafts(false, next, next, "L5", 1, source, http.StatusNoContent), "0 unsure false false")
}
