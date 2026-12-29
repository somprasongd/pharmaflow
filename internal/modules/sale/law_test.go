package sale

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
)

// lawful is after more: product 1 is a made-up drug whose base unit is a tablet, and a box has 10. What was merged into another ingredient in January was
// known when these bills were sold, in June, and what was merged in July was not.
const lawful = more + ";" + regulated + `; insert into drugref.legal_class (code, name_th, rank) values ('special', 'สมมติ', 98) on conflict do nothing;
	insert into drugref.dosage_form (code, name_th, route, area) select unnest('{tablet,capsule,oral_liquid,oral_drops,oral_powder,lozenge}'::text[]), 'สมมติ', 'oral', 'systemic' on conflict do nothing;
	insert into drugref.release (version, applied_at) values (9001, '2026-01-01Z'), (9007, '2026-07-01Z');
	insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-90004', 'Madeup D', 'สมมติ', 1);
	insert into drugref.ingredient (code, name_en, name_th, warning_sources, merged_into_id, merged_release_id) select its.code, its.code, 'สมมติ', 1, i.id, r.id
		from (values ('ING-90011', 'ING-00752', 9001), ('ING-90017', 'ING-00752', 9007), ('ING-90021', 'ING-00221', 9001), ('ING-90027', 'ING-00221', 9007), ('ING-90037', 'ING-00764', 9007)) its (code, main, version)
			join drugref.ingredient i on i.code = its.main join drugref.release r on r.version = its.version`

// as says what product 1 is counted with.
func as(form, base string, ml int) string {
	return fmt.Sprintf("; update catalog.product set dosage_form = nullif('%s', ''), bottle_ml = nullif(%d, 0) where id = 1; update catalog.product_unit set name = '%s' where id = 1", form, ml, base)
}

// into merges tramadol into something that product 1 has.
func into(release int) string {
	return fmt.Sprintf("; update drugref.ingredient set merged_into_id = null, merged_release_id = null where code = 'ING-00752'; update drugref.ingredient set merged_into_id = (select id from drugref.ingredient where code = 'ING-90004'), merged_release_id = (select id from drugref.release where version = %d) where code = 'ING-00752'", release)
}

func class(is string) string {
	return fmt.Sprintf("; update catalog.product set kind = 'drug', legal_class = '%s', needs_pharmacist = false where id = 1", is)
}

func kind(is string) string {
	return fmt.Sprintf("; update catalog.product set legal_class = null, kind = '%s' where id = 1", is)
}

func TestTheServerLooksAtTheLawItself(t *testing.T) {
	s := setup(t)
	s.run(t, lawful)
	every := looked(claimable...)
	unsaid := func(*Bill) {}
	tablet, drops := as("tablet", "เม็ด", 0), func(ml int) string { return as("oral_drops", "ขวด", ml) }
	cough, allergy := has("ING-90004", "ING-00221"), has("ING-00155")
	const over, rules = "1:over_limit ", "1:drug_rules_unchecked "
	for i, one := range []struct {
		what, sql string
		lines     []Line
		is        func(*Bill)
		want      string
	}{
		{"POS-07/S41 POS-07/S45 20 tablets", cough + tablet, []Line{pieces(1, 20)}, every, ""},
		{"POS-07/S41 21, and the bill says that gate 26 was looked at", "", []Line{pieces(1, 21)}, every, over},
		{"POS-07/S41 20 in two lines", "", []Line{box(), pieces(1, 10)}, every, ""},
		{"POS-07/S41 21 in three, one by the box", "", []Line{pieces(1, 1), box(), soaps(1, 1000), pieces(1, 10)}, every, "1:over_limit 2:over_limit 4:over_limit "},
		{"POS-07/S41 the bill says nothing", "", []Line{pieces(1, 21)}, unsaid, over + "1:history_unchecked " + rules},
		{"POS-07/S41 it cannot be read", "", []Line{pieces(1, 21)}, func(b *Bill) { b.Checked = &Checked{} }, "0:gates_unreadable " + over + "1:history_unchecked " + rules},
		{"POS-07/S41 other rules", "", []Line{pieces(1, 21)}, func(b *Bill) { every(b); b.RulesVersion-- }, "0:rules_other " + over + "1:history_unchecked " + rules},
		{"POS-07/S42 three bottles", allergy + drops(60), []Line{pieces(1, 3)}, every, ""},
		{"POS-07/S42 four small ones", drops(30), []Line{pieces(1, 4)}, every, over},
		{"POS-07/S42 one that is too large", drops(181), []Line{pieces(1, 1)}, every, over},
		{"POS-07/S42 both groups, and the reason once", has("ING-00221", "ING-00155") + drops(60), []Line{pieces(1, 4)}, every, over},
		{"POS-07/S42 nobody knows the millilitres", drops(0), []Line{pieces(1, 1)}, every, "1:limit_uncountable "},
		{"POS-07/S42 a liquid that is not in bottles", as("oral_liquid", "ถุง", 60), []Line{pieces(1, 1)}, every, "1:limit_uncountable "},
		{"POS-07/S42 tablets by the strip", as("capsule", "แผง", 0), []Line{pieces(1, 1)}, every, "1:limit_uncountable "},
		{"POS-07/S42 a form that nobody counts", as("oral_powder", "ซอง", 0), []Line{pieces(1, 1)}, every, "1:limit_uncountable "},
		{"POS-07/S42 nobody knows the form, and the bill says nothing", as("", "เม็ด", 0), []Line{pieces(1, 1)}, unsaid, "1:limit_uncountable 1:history_unchecked " + rules},
		{"POS-07/S45 a form that the notice does not name", as("lozenge", "เม็ด", 0), []Line{pieces(1, 500)}, every, ""},
		{"POS-07/S45 tablets for allergies", allergy + tablet, []Line{pieces(1, 500)}, every, ""},
		{"POS-07/S45 a dangerous drug with something else, also when nobody knows its form", has("ING-90004") + as("", "เม็ด", 0), []Line{pieces(1, 500)}, every, ""},
		{"POS-07/S45 a general drug", cough + tablet + class("general"), []Line{pieces(1, 500)}, looked(6, 7, 8, 25), ""},
		{"POS-07/S45 no drug", kind("supplement"), []Line{box(), box(), box()}, looked(6, 7, 8, 25), ""},
		{"POS-07/S43 a specially controlled drug", class("special"), []Line{soaps(1, 1000), pieces(1, 500)}, every, "2:no_prescription 2:drug_rules_unchecked "},
		{"POS-07/S43 a pharmacist still has to look", has("ING-90004") + "; update catalog.product set needs_pharmacist = true where id = 1", []Line{box()}, every, "1:not_confirmed " + rules},
		{"POS-07/S44 a dangerous drug with tramadol", class("dangerous") + ";" + has("ING-90004", "ING-00752"), []Line{box()}, every, "1:tramadol_sold " + rules},
		{"POS-07/S44 what was merged into it before", has("ING-90011"), []Line{box()}, every, "1:tramadol_sold " + rules},
		{"POS-07/S44 a general drug", class("general"), []Line{box()}, looked(6, 7, 8, 25), "1:tramadol_sold " + rules},
		{"POS-07/S44 a herbal", kind("herbal"), []Line{box()}, looked(6, 7, 8, 25), "1:tramadol_sold "},
		{"POS-07/S44 a supplement alone", kind("supplement"), []Line{box()}, looked(6, 7, 8, 25), "1:tramadol_sold "},
		{"POS-07/S44 something to use, and the bill says nothing", kind("household"), []Line{soaps(1, 1000), box()}, unsaid, "2:tramadol_sold "},
		{"POS-07/S47 merged into tramadol since", class("dangerous") + ";" + has("ING-90017"), []Line{box()}, every, rules},
		{"POS-07/S47 a supplement with that", kind("supplement"), []Line{box()}, every, rules},
		{"POS-07/S41 merged into a limited one before", class("dangerous") + ";" + has("ING-90021") + tablet, []Line{pieces(1, 21)}, every, over},
		{"POS-07/S47 since", has("ING-90027"), []Line{pieces(1, 21)}, every, "1:limit_unchecked "},
		{"POS-07/S47 and into one for allergies", has("ING-90037") + drops(60), []Line{pieces(1, 4)}, every, "1:limit_unchecked "},
		{"POS-07/S47 a unit that holds another number", cough + tablet, []Line{with(sold(pieces(1, 30)), func(b *Bill) { b.Lines[0].Factor = 2 }).Lines[0]}, every, "1:unit_other 0:no_total 1:limit_unchecked "},
		{"POS-07/S47 none, and the other line is right", "", []Line{pieces(1, 0), pieces(1, 10)}, every, "1:qty_wrong 2:wrong_input 0:no_total 1:limit_unchecked "},
		{"POS-07/S47 more than there can be, and the other line is right", "", []Line{with(sold(box()), func(b *Bill) { b.Lines[0].Qty = math.MaxInt32 }).Lines[0], pieces(1, 10)}, every, "1:qty_wrong 1:line_total_other 0:total_other 1:limit_unchecked "},
		{"POS-07/S47 tramadol merged into what it has, since", has("ING-90004") + into(9007), []Line{box()}, every, rules},
		{"POS-07/S44 and before", into(9001), []Line{box()}, every, "1:tramadol_sold " + rules},
	} {
		if one.sql != "" {
			s.run(t, strings.TrimPrefix(one.sql, ";"))
		}
		equal(t, one.what, s.everything(t, byte(i+1), with(sold(one.lines...), one.is)), one.want)
	}
	equal(t, "POS-07/S41 every bill is there with its goods", s.rows(t, "select concat_ws(' ', count(*), (select count(*) from sale.sale_line where qty_base is null)) from sale.sale"), "39 2")
}

func TestABillOfBeforeARestoreBreaksNoLaw(t *testing.T) {
	s := setup(t)
	s.run(t, lawful)
	before := SoldWith{Epoch: "made up", SetAt: time.Now().Add(time.Minute).Format(time.RFC3339)} // so every number still means the same
	const those = "'no_prescription', 'tramadol_sold', 'over_limit', 'limit_uncountable', 'prescription_unchecked', 'limit_unchecked', 'drug_rules_unchecked', 'goods_other'"
	for i, one := range []struct{ what, sql, now, before string }{
		{"too many", has("ING-90004", "ING-00221") + as("tablet", "เม็ด", 0), OverLimit, LimitUnchecked},
		{"nobody can count it", as("", "เม็ด", 0), LimitUncountable, LimitUnchecked},
		{"nothing wrong", as("lozenge", "เม็ด", 0), "", ""},
		{"tramadol", has("ING-90004", "ING-00752"), "drug_rules_unchecked tramadol_sold", DrugRulesUnchecked},
		{"specially controlled", class("special") + ";" + has("ING-90004"), "drug_rules_unchecked no_prescription", "drug_rules_unchecked prescription_unchecked"},
	} {
		s.run(t, strings.TrimPrefix(one.sql, ";"))
		for n, with := range []SoldWith{{}, before} {
			no := 2*i + n + 1
			b := bill(no, pieces(1, 21))
			looked(claimable...)(&b)
			s.sendWith(t, with, 1, event(no), "A", fmt.Sprint(no), body(b))
			got := s.rows(t, fmt.Sprintf("select coalesce(string_agg(c.why, ' ' order by c.why), '') from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '%s' and c.why in (%s)", event(no), those))
			equal(t, "POS-07/S46 before a restore: "+one.what, got, []string{one.now, one.before}[n])
		}
	}
}

func TestWhatWasSavedAfterTheSaleBreaksNoLaw(t *testing.T) {
	s := setup(t)
	s.run(t, lawful+";"+has("ING-00221")+as("tablet", "เม็ด", 0)+`; update catalog.product set kind = 'drug', legal_class = 'dangerous', has_ingredient = true, ingredients_complete = true, dosage_form = 'tablet' where id = 2; update catalog.product_unit set name = 'เม็ด' where id = 3;
		insert into catalog.product_ingredient (organization_id, product_id, position, substance_name, ingredient_id) select 1, 2, 1, 'สมมติ', id from drugref.ingredient where code = 'ING-00221'`)
	every := looked(claimable...)
	saved := func(at string) string { return "; update catalog.product set updated_at = '" + at + "' where id = 1" }
	const since = "2026-06-01T03:00:01Z" // a second after the sale
	for i, one := range []struct {
		what, sql string
		lines     []Line
		is        func(*Bill)
		want      string
	}{
		{"POS-07/S46 before anybody saved it", "", []Line{pieces(1, 15), soaps(15, 1000)}, every, "1:over_limit 2:over_limit "},
		{"POS-07/S46 since, and the other line does not count with it", saved(since), []Line{pieces(1, 15), soaps(15, 1000)}, every, "1:product_changed 0:no_total "},
		{"POS-07/S46 the other line is too much alone", "", []Line{pieces(1, 15), soaps(21, 1000)}, every, "1:product_changed 0:no_total 2:over_limit "},
		{"POS-07/S46 a specially controlled drug with tramadol since", class("special") + ";" + has("ING-00752") + saved(since), []Line{box()}, every, "1:product_changed 0:no_total "},
		{"POS-07/S46 the moment before the sale", saved("2026-06-01T02:59:59Z"), []Line{box()}, every, "1:no_prescription 1:tramadol_sold 1:drug_rules_unchecked "},
		{"POS-07/S46 nobody knows when it was sold", "", []Line{box()}, func(b *Bill) { every(b); b.SoldAt = "x" }, "0:sold_at_wrong "},
	} {
		if one.sql != "" {
			s.run(t, strings.TrimPrefix(one.sql, ";"))
		}
		got := s.everything(t, byte(i+1), with(sold(one.lines...), one.is))
		// What a line of product 2 costs is another matter, as it is a drug here and has a price by quantity that no drug may use.
		equal(t, one.what, regexp.MustCompile(`\d:(line_total_other|total_other) `).ReplaceAllString(got, ""), one.want)
	}
}

func TestTheReasonsOfTheLawStay(t *testing.T) {
	s := setup(t)
	s.run(t, lawful+";"+has("ING-00221", "ING-00752")+as("tablet", "เม็ด", 0))
	s.receive(t, 1, 1, 50, new("2099-12-31"), nil)
	b := with(bill(1, pieces(1, 21, 1, 21)), looked(claimable...))
	s.record(t, till, 1, b)
	reasons := func() string {
		return s.rows(t, "select string_agg(concat(c.line_id, c.why), ' ' order by c.id) from sale.sale_check c")
	}
	before := reasons()
	for _, why := range []string{OverLimit, TramadolSold} {
		if !strings.Contains(before, why) {
			t.Fatal("POS-07/S48 this proves nothing:", before)
		}
	}
	s.run(t, has("ING-90004")+"; update catalog.product set updated_at = now() where id = 1")
	var again Recorded
	if said := s.record(t, till, 1, b); json.Unmarshal([]byte(said), &again) != nil || again.ID != 1 {
		t.Fatal("POS-07/S48", said)
	}
	equal(t, "POS-07/S48 sent again, after the product was saved", reasons(), before)
	equal(t, "POS-07/S48 some of it comes back", s.gives(t, till, 1, 1, asks(5000, back(1, 1, 5, unsellable))), "RF-RX-2569-12-A-000001-1 5000")
	equal(t, "POS-07/S48 which is no more than 20 now", reasons(), before)
}

func TestTheLimitsAsAtTheTerminal(t *testing.T) {
	limit, err := os.ReadFile("../../../packages/rules/src/gates/limit.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	law, err := os.ReadFile("../../../packages/rules/src/gates/law.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	if most := fmt.Sprintf("[mostTablets, mostBottles, mostMl] = [%d, %d, %d]", mostTablets, mostBottles, mostMl); !strings.Contains(string(limit), most) {
		t.Errorf("POS-07/S49 limit.ts has other limits than %s", most)
	}
	for name, here := range map[string][]string{"tablets": tablets, "liquids": liquids, "unlimited": unlimited} {
		there := regexp.MustCompile(`const ` + name + ` = codes\('([\w ]+)'\)`).FindSubmatch(limit)
		if there == nil {
			t.Fatal("POS-07/S49 limit.ts does not list as this test reads it:", name)
		}
		equal(t, "POS-07/S49 the forms of "+name, inOrder(here), inOrder(strings.Fields(string(there[1]))))
	}
	// Which of them is the one that is limited in tablets too. The whole list is compared in internal/modules/catalog.
	cough := regexp.MustCompile(`\{ id: (\d+), nameEn: 'Dextromethorphan' \}`).FindSubmatch(law)
	if cough == nil || fmt.Sprintf("ING-%05s", cough[1]) != catalog.Dextromethorphan || slices.Contains(catalog.Antihistamines, catalog.Dextromethorphan) {
		t.Errorf("POS-07/S49 law.ts has another number than %s: %s", catalog.Dextromethorphan, cough)
	}
}
