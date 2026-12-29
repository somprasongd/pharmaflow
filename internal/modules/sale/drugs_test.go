package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Made up, all of it: A, B, which was merged into A, and C, with a topic of allergy that warns against them. The shop sells
// after goods: 6 a kit of A, 7 with B and A, 8 with C and something that is not in the register, 9 that says nothing of what is in it,
// 10 drops for the eye with C, for which there is no warning, and 11 a tablet with C.
const drugs = `insert into drugref.ingredient (code, name_en, name_th, is_group, warning_sources) values ('ING-90001', 'Madeup A', 'สมมติ ก', false, 0), ('ING-90003', 'Madeup C', null, false, 0);
	insert into drugref.ingredient (code, name_en, name_th, is_group, warning_sources, merged_into_id, merged_release_id) select 'ING-90002', 'Madeup B', 'สมมติ ข', true, 2, id, 1 from drugref.ingredient where code = 'ING-90001';
	insert into drugref.ingredient_alias (alias, ingredient_id, kind) select 'madeup ' || right(code, 1) || ' salt', id, 'salt' from drugref.ingredient where code like 'ING-9000_';
	insert into drugref.ingredient_alias (alias, ingredient_id, kind) select 'madeup c', id, 'name' from drugref.ingredient where code = 'ING-90003';
	insert into drugref.dosage_form (code, name_th, route, area) values ('madeup drops', 'ยาหยอดสมมติ', 'eye', 'eye');
	insert into drugref.warning_topic (code, name_th, kind) values ('allergy_0', 'แพ้สมมติ', 'allergy'), ('demo_1', 'โรคสมมติ', 'disease'), ('demo_2', 'ยีนสมมติ', 'gene'), ('demo_3', 'ภาวะสมมติ', 'state'), ('demo_4', 'อายุสมมติ', 'age'), ('demo_5', 'ทั่วไปสมมติ', 'general');
	insert into drugref.warning_gap (ingredient_id, topic) select id, 'allergy_0' from drugref.ingredient where code in ('ING-90001', 'ING-90002');
	insert into drugref.content (code, kind) values ('WRN-90001', 'warning'), ('WRN-90002', 'warning');
	insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'warning', 1, 'สมมติ' from drugref.content where code like 'WRN-9%';
	insert into drugref.warning (revision_id, topic, topic_kind, drug_group_th, severity, message_th, advice_th) select r.id, 'allergy_0', 'allergy', c.code, 'avoid', 'ข้อความสมมติ', 'คำแนะนำสมมติ' from drugref.content_revision r join drugref.content c on c.id = r.content_id where c.code like 'WRN-9%';
	insert into drugref.warning_ingredient (revision_id, ingredient_id, areas, named_in_source) select w.revision_id, i.id, case when i.code = 'ING-90001' then '{systemic}' else '{local,systemic}' end::text[], i.code = 'ING-90001'
		from drugref.warning w, drugref.ingredient i where w.topic = 'allergy_0' and i.code like 'ING-9000_';
	update drugref.content c set current_revision_id = r.id, withdrawn_at = case when c.code = 'WRN-90002' then now() end, withdrawn_reason = case when c.code = 'WRN-90002' then 'x' end from drugref.content_revision r where r.content_id = c.id and c.code like 'WRN-9%';
	insert into catalog.product (organization_id, trade_name, dosage_form, route, is_kit, has_ingredient, ingredients_complete, kind, kind_by, kind_at, checked_by, checked_at, needs_pharmacist) values
		(1, 'Sommut F', 'tablet', 'oral', true, true, true, 'supplement', 1, now(), 1, now(), false), (1, 'Sommut G', 'tablet', 'oral', false, true, true, 'supplement', 1, now(), 1, now(), false),
		(1, 'Sommut H', 'tablet', 'vaginal', false, true, true, null, null, null, null, null, true), (1, 'Sommut I', 'tablet', null, false, true, false, null, null, null, null, null, true),
		(1, 'Sommut J', 'madeup drops', 'eye', false, true, true, null, null, null, null, null, true), (1, 'Sommut K', 'tablet', 'oral', false, true, true, null, null, null, null, null, true);
	insert into catalog.product_ingredient (organization_id, product_id, position, substance_name, ingredient_id) select 1, v.product, v.position, 'x', (select id from drugref.ingredient where code = v.code)
		from (values (6, 1, 'ING-90001'), (7, 1, 'ING-90002'), (7, 2, 'ING-90001'), (8, 1, 'ING-90003'), (8, 2, null), (10, 1, 'ING-90003'), (11, 1, 'ING-90003')) v (product, position, code);
	insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product where id > 5`

func (s shop) drugSet(t *testing.T, who db.Actor, have *string) (out saleapi.DrugSet) {
	t.Helper()
	if err := dbtest.Within(t, "the drugs", func(ctx context.Context) (err error) {
		out, err = s.drugs(ctx, who, have)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func withDrugs(t *testing.T) shop {
	t.Helper()
	s := stocked(t)
	if err := dbtest.Exec(t, s.pool, drugs); err != nil {
		t.Fatal(err)
	}
	return s
}

func plain(t *testing.T, x any) string {
	t.Helper()
	text, err := json.Marshal(x)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func TestDrugSet(t *testing.T) {
	s := withDrugs(t)
	var a, b, c int64
	if _, err := fmt.Sscan(s.rows(t, "select string_agg(id::text, ' ' order by code) from drugref.ingredient where code like 'ING-9000_'"), &a, &b, &c); err != nil {
		t.Fatal(err)
	}
	out := s.drugSet(t, db.Actor{Shop: 1, Device: 1}, nil)
	products := func(all []saleapi.ProductDrugs) (is string) {
		for _, p := range all {
			area := "?"
			if p.Area != nil {
				area = *p.Area
			}
			is += fmt.Sprint(p.Id, " ", p.IngredientsKnown, p.IngredientIds, " ", area, " ", p.IsChecked, "; ")
		}
		return is
	}
	equal(t, "OFF-01/S80 the products", products(out.Data.Products), fmt.Sprintf("2 unknown[] ? false; 3 partial[] ? false; 4 none[] ? false; 6 complete[%d] ? true; 7 complete[%d] systemic true; 8 partial[%d] ? false; 9 unknown[] ? false; 10 complete[%d] eye false; 11 complete[%d] systemic false; ", a, a, c, c, c))
	other := s.drugSet(t, branch, nil)
	equal(t, "OFF-01/S80 another shop", fmt.Sprint(other.ShopId, other.DeviceId, " ", products(other.Data.Products)), "2 3 1 unknown[] ? false; 3 partial[] ? false; ")

	mine := slices.DeleteFunc(slices.Clone(out.Data.Ingredients), func(i saleapi.IngredientInSet) bool { return i.Id < a })
	equal(t, "OFF-01/S81 the register", plain(t, mine), fmt.Sprintf(`[{"hasSources":true,"id":%d,"isGroup":true,"mergedIds":[%d],"nameEn":"Madeup A","nameTh":"สมมติ ก","otherNames":["madeup 1 salt","Madeup B","สมมติ ข","madeup 2 salt"]},{"hasSources":false,"id":%d,"isGroup":false,"mergedIds":[],"nameEn":"Madeup C","nameTh":null,"otherNames":["madeup 3 salt"]}]`, a, b, c))
	equal(t, "OFF-01/S81 all that are main ones", fmt.Sprint(len(out.Data.Ingredients)), s.rows(t, "select count(*)::text from drugref.ingredient where merged_into_id is null"))

	equal(t, "OFF-01/S82 one topic", plain(t, out.Data.AllergyTopics[0]), fmt.Sprintf(`{"code":"allergy_0","nameTh":"แพ้สมมติ","notCoveredIngredientIds":[%d],"warnings":[{"adviceTh":"คำแนะนำสมมติ","code":"WRN-90001","drugsTh":"WRN-90001","isChecked":false,"messageTh":"ข้อความสมมติ","severity":"avoid","warnsAgainst":[{"areas":["local","systemic"],"ingredientId":%d,"isNamedInSource":true},{"areas":["local","systemic"],"ingredientId":%d,"isNamedInSource":false}]}]}`, a, a, c))
	equal(t, "OFF-01/S82 the topics, and whether the members of a group are known", fmt.Sprint(len(out.Data.AllergyTopics), out.Data.KnowsGroupMembers), "1 false")
	for id, want := range map[int64]string{4: "nothing found", 11: "warned", 10: "not all", 8: "warned, not all", 2: "not all", 5: "not all"} {
		equal(t, fmt.Sprint("OFF-01/S82 what the contract makes of product ", id), saidOf(*out.Data, out.Data.AllergyTopics[0], id), want)
	}
	equal(t, "OFF-01/S84 the release of the central data", fmt.Sprint(out.CentralVersion), s.rows(t, "select max(version)::text from drugref.release"))
	equal(t, "OFF-01/S83 a disease and a test of genes, and no more", plain(t, out.Data.Conditions), `[{"code":"demo_1","kind":"disease","nameTh":"โรคสมมติ"},{"code":"demo_2","kind":"gene","nameTh":"ยีนสมมติ"}]`)
}

// saidOf reads the set as the contract tells a device to, for somebody who is allergic to the topic.
func saidOf(data saleapi.DrugData, topic saleapi.AllergyTopic, product int64) string {
	at := slices.IndexFunc(data.Products, func(p saleapi.ProductDrugs) bool { return p.Id == product })
	if at < 0 {
		return "not all"
	}
	p, isWarned := data.Products[at], false
	isAll := p.IngredientsKnown == saleapi.IngredientsNone || p.IngredientsKnown == saleapi.IngredientsComplete
	for _, id := range p.IngredientIds {
		isAll = isAll && !slices.Contains(topic.NotCoveredIngredientIds, id)
		for _, w := range topic.Warnings {
			for _, against := range w.WarnsAgainst {
				if against.IngredientId == id {
					fits := p.Area != nil && slices.Contains(against.Areas, *p.Area)
					isAll, isWarned = isAll && fits, isWarned || fits || p.Area == nil
				}
			}
		}
	}
	switch {
	case isWarned && isAll:
		return "warned"
	case isWarned:
		return "warned, not all"
	case !isAll:
		return "not all"
	}
	return "nothing found"
}

func TestDrugSetVersion(t *testing.T) {
	s := withDrugs(t)
	first := s.drugSet(t, till, nil)
	last := first.Version
	for _, step := range []struct {
		name, sql string
		isOther   bool
	}{
		{"nothing", "select", false},
		{"a price, a name and the stock", `insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 4, 'retail', 1, 1100, now(), 1); update catalog.product set trade_name = 'Sommut New' where id = 3;
			insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 1, 'sellable', -4, 'sale', 'a.b:20')`, false},
		{"a release that changes nothing here", "insert into drugref.release (version) values (99)", false},
		{"what another shop sells", "delete from catalog.shop_product where shop_id = 2 and product_id = 3", false},
		{"suspended", "update catalog.shop_product set suspended = true, suspended_reason = 'x' where shop_id = 1 and product_id = 7", true},
		{"not suspended any more", "update catalog.shop_product set suspended = false, suspended_reason = null where shop_id = 1 and product_id = 7", true},
		{"sold now", "insert into catalog.shop_product (shop_id, product_id) values (1, 1)", true},
		{"an ingredient is taken out", "delete from catalog.product_ingredient where product_id = 8 and ingredient_id is null", true},
		{"nobody confirms it any more", "update catalog.product set checked_by = null, checked_at = null where id = 7", true},
		{"nobody knows any more whether that is all", "update catalog.product set ingredients_complete = false where id = 7", true},
		{"another form", "update catalog.product set dosage_form = null where id = 7", true},
		{"a name in the register", "update drugref.ingredient set name_th = 'สมมติ ค' where code = 'ING-90003'", true},
		{"another name for one", "insert into drugref.ingredient_alias (alias, ingredient_id, kind) select 'madeup c again', id, 'name' from drugref.ingredient where code = 'ING-90003'", true},
		{"a warning is withdrawn", "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'x' where code = 'WRN-90001'", true},
		{"one that is not covered", "delete from drugref.warning_gap where topic = 'allergy_0'", true},
		{"a condition", "update drugref.warning_topic set name_th = 'โรคสมมติใหม่' where code = 'demo_1'", true},
	} {
		if err := dbtest.Exec(t, s.pool, step.sql); err != nil {
			t.Fatal(step.name, err)
		}
		out := s.drugSet(t, till, &last)
		if (out.Version != last) != step.isOther || (out.Data != nil) != step.isOther {
			t.Errorf("OFF-01/S84 %s: another version %t, with data %t", step.name, out.Version != last, out.Data != nil)
		}
		if step.name == "not suspended any more" {
			equal(t, "OFF-01/S84 as it was at first", out.Version, first.Version)
		}
		last = out.Version
	}
	if out := s.drugSet(t, till, &last); out.CentralVersion != 99 || out.Data != nil {
		t.Errorf("OFF-01/S84 the release beside a version that the device has: %d", out.CentralVersion)
	}
	if out := s.drugSet(t, till, new("what is this")); out.Version != last || out.Data == nil {
		t.Errorf("OFF-01/S84 a version that nobody knows: %s, with data %t", out.Version, out.Data != nil)
	}
}

// Made up too. A, B, which was merged into A, and C as in drugs, and D and E. INT-90001 is for A with C, for C with B, for A with B, and for D with A and
// with C, of which all is the same. INT-90002 was withdrawn, and INT-90003 has an older revision, for D with E.
const interactions = `insert into drugref.ingredient (code, name_en, warning_sources) values ('ING-90004', 'Madeup D', 3), ('ING-90005', 'Madeup E', 3);
	insert into drugref.content (code, kind) values ('INT-90003', 'interaction'), ('INT-90002', 'interaction'), ('INT-90001', 'interaction');
	insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'interaction', 1, 'old' from drugref.content where code = 'INT-90003';
	insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'interaction', 1, 'new' from drugref.content where code like 'INT-9%';
	insert into drugref.interaction (revision_id, drugs_a_th, drugs_b_th, severity, effect_th, management_th) select r.id, 'x', 'y', 'avoid', c.code || r.source, 'วิธีสมมติ' from drugref.content_revision r join drugref.content c on c.id = r.content_id where c.code like 'INT-9%';
	update drugref.content c set current_revision_id = r.id, withdrawn_at = case when c.code = 'INT-90002' then now() end, withdrawn_reason = case when c.code = 'INT-90002' then 'x' end from drugref.content_revision r where r.content_id = c.id and r.source = 'new' and c.code like 'INT-9%';
	insert into drugref.interaction_pair (revision_id, ingredient_a_id, ingredient_b_id, areas_a, areas_b, applies_th, named_in_source, severity, effect_th, management_th)
		select i.revision_id, a.id, b.id, v.areas_a::text[], v.areas_b::text[], v.applies, v.named, v.severity, v.effect, v.management
		from (values ('INT-90001new', 1, 3, '{systemic}', '{systemic,local}', 'ชนิดกินสมมติ', false, null, null, null), ('INT-90001new', 3, 2, '{eye}', '{systemic}', null, true, 'stop', 'ผลเฉพาะคู่', 'วิธีเฉพาะคู่'),
			('INT-90001new', 1, 2, '{systemic}', '{systemic}', null, true, null, null, null), ('INT-90001new', 1, 4, '{systemic}', '{systemic}', null, true, null, null, null), ('INT-90001new', 3, 4, '{systemic}', '{systemic}', null, true, null, null, null),
			('INT-90002new', 1, 3, '{systemic}', '{systemic}', null, true, null, null, null), ('INT-90003old', 4, 5, '{systemic}', '{systemic}', null, true, null, null, null), ('INT-90003new', 1, 4, '{systemic}', '{systemic}', null, true, null, null, null)
		) v (rule, a, b, areas_a, areas_b, applies, named, severity, effect, management)
		join drugref.interaction i on i.effect_th = v.rule join drugref.ingredient a on a.code = 'ING-9000' || v.a join drugref.ingredient b on b.code = 'ING-9000' || v.b;
	insert into drugref.interaction_gap (ingredient_id, said_th) select id, 'ห้ามใช้กับยากลุ่มสมมติ' from drugref.ingredient where code in ('ING-90001', 'ING-90002', 'ING-90003');
	insert into drugref.interaction_gap (ingredient_id, said_th) select id, 'ก่อนข้ออื่น' from drugref.ingredient where code = 'ING-90002'`

func TestDrugSetInteractions(t *testing.T) {
	s := withDrugs(t)
	if err := dbtest.Exec(t, s.pool, interactions); err != nil {
		t.Fatal(err)
	}
	var a, b, c, d int64
	if _, err := fmt.Sscan(s.rows(t, "select string_agg(id::text, ' ' order by code) from drugref.ingredient where code between 'ING-90001' and 'ING-90004'"), &a, &b, &c, &d); err != nil {
		t.Fatal(err)
	}
	out := s.drugSet(t, till, nil)
	its := out.Data.Interactions
	if len(its.Rules) != 2 || len(its.Rules[0].Cases) != 3 {
		t.Fatalf("OFF-01/S340 the rules in use, and the pairs of one: %s", plain(t, its.Rules))
	}
	first := its.Rules[0]
	equal(t, "OFF-01/S340 what is the same goes once", plain(t, first.Cases[0]), fmt.Sprintf(`{"appliesTh":"ชนิดกินสมมติ","areasA":["systemic"],"areasB":["systemic","local"],"isNamedInSource":false,"pairs":[[%d,%d]]}`, a, c))
	equal(t, "OFF-01/S340 two pairs of which all is the same", plain(t, first.Cases[1]), fmt.Sprintf(`{"appliesTh":null,"areasA":["systemic"],"areasB":["systemic"],"isNamedInSource":true,"pairs":[[%d,%d],[%d,%d]]}`, a, d, c, d))
	equal(t, "OFF-01/S340 OFF-01/S342 what a pair says itself, and one that was merged keeps its side", plain(t, first.Cases[2]),
		fmt.Sprintf(`{"appliesTh":null,"areasA":["eye"],"areasB":["systemic"],"effectTh":"ผลเฉพาะคู่","isNamedInSource":true,"managementTh":"วิธีเฉพาะคู่","pairs":[[%d,%d]],"severity":"stop"}`, c, a))
	second := its.Rules[1]
	equal(t, "OFF-01/S340 the revision in use", fmt.Sprint(second.EffectTh, " ", len(second.Cases), " ", second.Cases[0].Pairs), fmt.Sprintf("INT-90003new 1 [[%d %d]]", a, d))
	equal(t, "OFF-01/S340 the rule itself", fmt.Sprint(first.Code, " ", first.Severity, " ", first.EffectTh, " ", first.ManagementTh, " ", first.IsChecked), "INT-90001 avoid INT-90001new วิธีสมมติ false")
	equal(t, "OFF-01/S341 OFF-01/S342 what is in no rule, each once", plain(t, its.Gaps), fmt.Sprintf(`[{"ingredientIds":[%d],"saidTh":"ก่อนข้ออื่น"},{"ingredientIds":[%d,%d],"saidTh":"ห้ามใช้กับยากลุ่มสมมติ"}]`, a, a, c))

	last := out.Version
	for _, step := range []struct{ name, sql string }{
		{"the words of a pair", "update drugref.interaction_pair set management_th = 'ใหม่' where severity = 'stop'"},
		{"where it works", "update drugref.interaction_pair set areas_a = '{local}' where severity = 'stop'"},
		{"a rule is withdrawn", "update drugref.content set withdrawn_at = now(), withdrawn_reason = 'x' where code = 'INT-90003'"},
		{"one more that is in no rule", "insert into drugref.interaction_gap (ingredient_id, said_th) select id, 'ก่อนข้ออื่น' from drugref.ingredient where code = 'ING-90005'"},
	} {
		if err := dbtest.Exec(t, s.pool, step.sql); err != nil {
			t.Fatal(step.name, err)
		}
		if out = s.drugSet(t, till, &last); out.Version == last || out.Data == nil {
			t.Errorf("OFF-01/S343 %s: the version stays, with data %t", step.name, out.Data != nil)
		}
		last = out.Version
	}
	if again := s.drugSet(t, till, &last); again.Version != last || again.Data != nil {
		t.Error("OFF-01/S343 nothing changed, and there is another version")
	}
}

func TestDrugSetWaitsForItsTurn(t *testing.T) {
	s := stocked(t)
	end, err := s.sets.take(t.Context(), till.Device)
	if err != nil {
		t.Fatal(err)
	}
	s.sets.wait = 50 * time.Millisecond
	_, err = s.drugs(t.Context(), till, nil)
	if p, ok := errors.AsType[*problem.Problem](err); !ok || p.Code != "sale_set_busy" {
		t.Errorf("OFF-01/S85 while the same device asks for the set to sell with: %v", err)
	}
	s.drugSet(t, second, nil) // another device does not wait
	end()
	s.sets.wait = time.Minute
	s.drugSet(t, till, nil)
}
