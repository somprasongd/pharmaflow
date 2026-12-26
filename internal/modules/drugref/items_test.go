package drugref_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// The items here are made up. ING-00001 and the others are only used as numbers.
const madeUpItems = `
	insert into drugref.item (code, kind, level, generic_key) values ('ITM-T1', 'drug', 'generic', 'tablet|oral|ING-00005:10mg');
	insert into drugref.item (code, kind, level, generic_item_id) select 'ITM-T2', 'drug', 'product', id from drugref.item where code = 'ITM-T1';
	insert into drugref.item (code, kind, level) values ('ITM-T3', 'other', 'product');
	insert into drugref.item_revision (item_id, level, no, release_id, trade_name, generic_name, strength_text, dosage_form, route, has_ingredient, ingredients_complete)
		select i.id, i.level, 1, (select max(id) from drugref.release), case i.level when 'product' then 'สมมติ' end, 'สมมติ', '10 mg', 'tablet', 'oral', true, true from drugref.item i where code in ('ITM-T1', 'ITM-T2');
	insert into drugref.item_ingredient (item_revision_id, position, ingredient_id, strength, strength_unit)
		select r.id, 1, g.id, 10, 'mg' from drugref.item_revision r join drugref.item i on i.id = r.item_id, drugref.ingredient g where i.code = 'ITM-T2' and g.code = 'ING-00005';
	insert into drugref.item_unit (item_id, name, factor, is_base) select id, 'เม็ด', 1, true from drugref.item where code in ('ITM-T2', 'ITM-T3');
	insert into drugref.item_barcode (barcode, item_id, is_confirmed, source) select '2000000000039', id, false, 'สมมติ' from drugref.item where code = 'ITM-T2';`

func TestItemsRefuseMistakes(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	exec := func(sql string) error { _, err := d.Owner.Exec(t.Context(), sql); return err }
	if err := exec(madeUpItems); err != nil {
		t.Fatal(err)
	}
	item := func(code string) string { return "(select id from drugref.item where code = '" + code + "')" }
	for _, c := range []struct{ name, sql, says string }{
		{"OPS-06/S30 a product of a product", "insert into drugref.item (code, kind, level, generic_item_id) values ('ITM-T5', 'drug', 'product', " + item("ITM-T2") + ")", "foreign key"},
		{"OPS-06/S30 the same generic twice", "insert into drugref.item (code, kind, level, generic_key) values ('ITM-T4', 'drug', 'generic', 'tablet|oral|ING-00005:10mg')", "item_one_generic"},
		{"OPS-06/S30 a generic with a trade name", "update drugref.item_revision set trade_name = 'สมมติ' where item_id = " + item("ITM-T1"), "check constraint"},
		{"OPS-06/S30 a generic with a registration", "update drugref.item_revision set registration_no = 'สมมติ 1' where item_id = " + item("ITM-T1"), "check constraint"},
		{"OPS-06/S30 a generic with a maker", "update drugref.item_revision set manufacturer = 'สมมติ' where item_id = " + item("ITM-T1"), "check constraint"},
		{"OPS-06/S30 a generic of something that is not a drug", "update drugref.item set generic_item_id = " + item("ITM-T1") + " where code = 'ITM-T3'", "check constraint"},
		{"OPS-06/S30 a product without a name", "update drugref.item_revision set trade_name = null where item_id = " + item("ITM-T2"), "check constraint"},
		{"OPS-06/S32 the name of another ingredient", "insert into drugref.ingredient_alias (alias, ingredient_id, kind) select lower(a.name_en), b.id, 'name' from drugref.ingredient a, drugref.ingredient b where a.code = 'ING-00001' and b.code = 'ING-00005'", "already means another ingredient"},
		{"OPS-06/S32 a new ingredient with the other name of one", "insert into drugref.ingredient (code, name_en) select 'ING-99999', upper(alias) from drugref.ingredient_alias limit 1", "already means another ingredient"},
		{"OPS-06/S32 one name of two ingredients", "insert into drugref.ingredient_alias (alias, ingredient_id, kind) select 'สมมติ', id, 'name' from drugref.ingredient where code in ('ING-00001', 'ING-00005')", "duplicate key"},
		{"OPS-06/S33 a wrong check digit", "insert into drugref.item_barcode (barcode, item_id, is_confirmed, source) values ('2000000000030', " + item("ITM-T3") + ", false, 'สมมติ')", "check constraint"},
		{"OPS-06/S33 the same barcode on two items", "insert into drugref.item_barcode (barcode, item_id, is_confirmed, source) values ('2000000000039', " + item("ITM-T3") + ", false, 'สมมติ')", "duplicate key"},
		{"OPS-06/S33 the same barcode with a zero in front", "insert into drugref.item_barcode (barcode, item_id, is_confirmed, source) values ('02000000000039', " + item("ITM-T3") + ", false, 'สมมติ')", "duplicate key"},
		{"OPS-06/S33 the unit of another item", "update drugref.item_barcode set item_unit_id = (select id from drugref.item_unit where item_id = " + item("ITM-T3") + ")", "foreign key"},
	} {
		if err := exec(c.sql); err == nil || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%s: got %v, want %q", c.name, err, c.says)
		}
	}
	if err := exec("update drugref.item_barcode set item_unit_id = (select id from drugref.item_unit where item_id = " + item("ITM-T2") + ")"); err != nil {
		t.Errorf("OPS-06/S33 the unit of the same item: %v", err)
	}
	if err := exec("update drugref.item_barcode set withdrawn_reason = 'สมมติ'; insert into drugref.item_barcode (barcode, item_id, is_confirmed, source) values ('2000000000039', " + item("ITM-T3") + ", false, 'สมมติ')"); err != nil {
		t.Errorf("OPS-06/S33 a withdrawn barcode on the right item: %v", err)
	}
}

func TestItemFormula(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	exec := func(sql string) {
		t.Helper()
		if _, err := d.Owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(madeUpItems)
	formula := func() []string {
		return all[string](t, d.Owner, "select coalesce(f.formula, '') from drugref.item_formula f join drugref.item i on i.id = f.item_id where i.code = 'ITM-T2'")
	}
	full := []string{"tablet|oral|ING-00005:10mg"}
	if got := formula(); !slices.Equal(got, full) {
		t.Errorf("OPS-06/S31 the formula is %q", got)
	}
	if got := all[string](t, d.App, "select coalesce(f.formula, '') from drugref.item_formula f join drugref.item i on i.id = f.item_id where i.code = 'ITM-T2'"); !slices.Equal(got, full) {
		t.Errorf("OPS-06/S31 the server reads the formula %q", got)
	}
	of := " where item_id = (select id from drugref.item where code = 'ITM-T2')"
	part := " where item_revision_id in (select id from drugref.item_revision" + of + ")"
	for name, change := range map[string][2]string{
		"not every ingredient": {"update drugref.item_revision set ingredients_complete = false" + of, "update drugref.item_revision set ingredients_complete = true" + of},
		"no form":              {"update drugref.item_revision set dosage_form = null" + of, "update drugref.item_revision set dosage_form = 'tablet'" + of},
		"no route":             {"update drugref.item_revision set route = null" + of, "update drugref.item_revision set route = 'oral'" + of},
		"a kit":                {"update drugref.item_revision set is_kit = true" + of, "update drugref.item_revision set is_kit = false" + of},
		"no strength":          {"update drugref.item_ingredient set strength = null, strength_unit = null" + part, "update drugref.item_ingredient set strength = 10, strength_unit = 'mg'" + part},
	} {
		exec(change[0])
		if got := formula(); !slices.Equal(got, []string{""}) {
			t.Errorf("OPS-06/S31 %s, and the formula is %q", name, got)
		}
		exec(change[1])
		if got := formula(); !slices.Equal(got, full) {
			t.Errorf("OPS-06/S31 after %s the formula is %q", name, got)
		}
	}
	exec("update drugref.ingredient set merged_into_id = (select id from drugref.ingredient where code = 'ING-00001'), merged_release_id = (select max(id) from drugref.release) where code = 'ING-00005'")
	if got := formula(); !slices.Equal(got, []string{"tablet|oral|ING-00001:10mg"}) {
		t.Errorf("OPS-06/S31 the formula of a merged ingredient is %q", got)
	}
}

// itemTables hold the drug registrations and what was made from them.
var itemTables = []string{"drug_registration", "registration_ingredient", "registration_atc", "item", "item_revision", "item_ingredient", "item_unit", "item_barcode", "item_change", "ingredient_alias", "dosage_form_alias"}

// newGroups tells for every ingredient that came with the items which groups of the interactions it is in. The last line has those in none.
const newGroups = `with m (said, names) as (values ('อินซูลิน', array['Isophane insulin', 'Soluble insulin', 'Insulin glargine', 'Insulin aspart']),
	('กลุ่มเบตาอะโกนิสต์', array['Salmeterol', 'Formoterol', 'Olodaterol']), ('^แคลเซียม$|แร่ธาตุ', array['Calcium gluconate']), ('แร่ธาตุ|ยาลดกรดชนิดน้ำ', array['Magnesium oxide', 'Magnesium carbonate']),
	('ยาจับฟอสเฟต', array['Magnesium carbonate']), ('ยาต้านเกล็ดเลือด', array['Ticlopidine']), ('ยาที่ทำให้ง่วง', array['Melatonin', 'Azelastine', 'Olopatadine', 'Brimonidine']), ('ยาที่ทำให้ QT ยาว', array['Lumefantrine']),
	('ฤทธิ์แอนติโคลิเนอร์จิก', array['Tropicamide']), ('ยาที่ต้านโดพามีน', array['Reserpine']),
	('^$', array['Lincomycin', 'Sodium hyaluronate', 'Kaolin', 'Ergocalciferol', 'Fluticasone', 'Thiamphenicol', 'Ethanol', 'Dopamine', 'Adrenaline', 'Beclomethasone', 'Calcitonin', 'Nitrofurazone', 'Potassium guaiacolsulfonate',
		'Calcitriol', 'Hydrogen peroxide', 'Lactic acid', 'Sodium cromoglycate', 'Dolutegravir', 'Latanoprost', 'Econazole', 'Dorzolamide', 'Fluorometholone', 'Oseltamivir', 'Ammonia', 'Dulaglutide',
		'Lactobacillus acidophilus', 'Fish oil', 'Brinzolamide', 'Travoprost', 'Tafluprost', 'Sulodexide', 'Artemether', 'Pemirolast', 'Pirenoxine', 'Liraglutide', 'Petrolatum', 'Nepafenac', 'Diquafosol', 'Coenzyme q10', 'Omega-3-acid ethyl esters'])) `

func TestFirstItems(t *testing.T) {
	d := dbtest.NewWithCentralData(t)
	for table, want := range map[string]int64{
		"drug_registration": 11098, "registration_ingredient": 16650, "registration_atc": 9338, "ingredient where code > 'ING-00798'": 58, "ingredient_alias": 989, "dosage_form_alias": 153,
		"item where level = 'product'": 11101, "item where level = 'generic'": 1197, "item_revision": 12298, "item_change": 12298, "item_unit": 0, "item_barcode": 0,
	} {
		if got := all[int64](t, d.Owner, "select count(*) from drugref."+table)[0]; got != want {
			t.Errorf("OPS-06/S34 %s has %d rows, want %d", table, got, want)
		}
	}
	for _, table := range itemTables {
		if found := all[string](t, d.Owner, `select x::text from drugref.`+table+` x where x::text ~* '(^|[^a-z])(tmt|fda|https?:|www\.)|(^|[^ก-๙])(อย\.|อ\.ย\.|สมสท)|สำนักงานคณะกรรมการ|คำขอ|เลขรับ|อนุมัติ|ขอรับรอง|รายการเดิม|ขอตัด|เพิ่ม(กล่อง|ภาชนะ|ขวด| ขวด|แผง|รูปแบบ|ขนาด|บรรจุ)|ขนาดบรรจุ[^,]{0,25}เดิม|ปลอดภัย|รายการขาย|รายการของร้าน|คีย์|ชีต|(^|[^0-9])885[0-9]{10}([^0-9]|$)|(เภสัชกร|ผู้เชี่ยวชาญ|คน)[^ ]{0,12}(ตรวจ|รับรอง|ยืนยัน)แล้ว' limit 1`); len(found) != 0 {
			t.Errorf("OPS-06/S34 %s holds %s", table, found[0])
		}
	}
	const product = `with p as materialized (select i.*, r.dosage_form, r.route, r.has_ingredient, r.ingredients_complete, r.is_kit, r.id as rev, f.formula from drugref.item i join drugref.item_revision r on r.id = i.current_revision_id join drugref.item_formula f on f.item_id = i.id)
		, g as materialized (select p.code, p.rev, x.* from p join drugref.registration_ingredient x on x.registration_id = p.registration_id and (x.variant = p.variant or p.is_kit))
		, l as materialized (select code, count(*) as lines, count(ingredient_id) as known from g group by 1) `
	for _, c := range []struct{ name, wrong string }{
		{"OPS-06/S34 for animals, for export or no longer active", "select registration_no from drugref.drug_registration where registration_no !~ '^[12][ABC] ' or registration_no ~ '\\(E\\)' or status <> 'active' or not has_detail"},
		{"OPS-06/S34 only for other countries", "select registration_no from drugref.drug_registration where condition_text ~ 'ส่งออก|ต่างประเทศ'"},
		{"OPS-06/S34 a zero, a dash or a made-up date for what is not known", `select registration_no from drugref.drug_registration where approved_on = '1980-01-01' or exists (select from unnest(array[trade_name, name_th, form_text, legal_text, holder, manufacturer, country, appearance_th, pack_text, essential_list, condition_text]) v where v !~ '[A-Za-z0-9ก-ฮ]')
			union all select amount_text from drugref.registration_ingredient where amount_text !~ '[1-9]|q\.s' or name_text !~ '[A-Za-z0-9ก-ฮ]' or per_text !~ '[A-Za-z0-9ก-ฮ]' or per_text ~ '^0+(\.0+)?(\s|$)'
			union all select p from drugref.registration_ingredient, regexp_split_to_table(base_text, '; ') p where regexp_replace(p, '^eq\.to [0-9.]+', '') !~ '[1-9]' or p ~ '-$'`},
		{"OPS-06/S34 no word on where it may be sold", "select 'not 9' where (select count(*) from drugref.drug_registration where condition_text ~ 'เฉพาะ') <> 9"},
		{"OPS-06/S34 the name of an ingredient as its amount", "select r.amount_text from drugref.registration_ingredient r join drugref.ingredient i on lower(r.amount_text) = lower(i.name_en)"},
		{"OPS-06/S34 a registration without an item", "select registration_no from drugref.drug_registration d where not exists (select from drugref.item i where i.registration_id = d.id)"},
		{"OPS-06/S34 an item without a revision of release 2", "select code from drugref.item i where not exists (select from drugref.item_revision r join drugref.release v on v.id = r.release_id where r.id = i.current_revision_id and v.version = 2)"},
		{"OPS-06/S35 complete, and an ingredient is not known", product + "select p.code from p left join l using (code) where p.level = 'product' and p.ingredients_complete and (l.lines is null or l.lines <> l.known)"},
		{"OPS-06/S35 not complete, and it has a formula or a generic", product + "select code from p where level = 'product' and not ingredients_complete and (formula is not null or generic_item_id is not null)"},
		{"OPS-06/S35 an ingredient of the registration that the item does not have", product + `select g.code from g join drugref.ingredient_main m on m.id = g.ingredient_id
			where not exists (select from drugref.item_ingredient x join drugref.ingredient_main n on n.id = x.ingredient_id where x.item_revision_id = g.rev and n.main_id = m.main_id)`},
		{"OPS-06/S35 a formula, and not the generic of that formula", product + "select p.code from p left join drugref.item g on g.id = p.generic_item_id where p.level = 'product' and p.formula is distinct from g.generic_key"},
		{"OPS-06/S35 a generic whose key is not its formula, or without a product", product + "select code from p where level = 'generic' and (formula is distinct from generic_key or not exists (select from drugref.item o where o.generic_item_id = p.id))"},
		{"OPS-06/S36 the weight of a salt as the strength", product + `select g.code from g join drugref.ingredient_alias a on a.alias = lower(g.name_text) and a.kind = 'salt'
			join drugref.item_ingredient x on x.item_revision_id = g.rev and x.ingredient_id = g.ingredient_id where g.base_text is null and x.strength is not null and x.strength_unit = 'mg' and x.per_amount is null
			and x.strength = substring(replace(g.amount_text, ',', '') from '^[0-9]+\.?[0-9]*')::numeric`},
		{"OPS-06/S36 amoxicillin of 574 mg", "select coalesce(r.trade_name, r.generic_name) from drugref.item_ingredient x join drugref.item_revision r on r.id = x.item_revision_id join drugref.ingredient g on g.id = x.ingredient_id where g.name_en = 'Amoxicillin' and r.dosage_form = 'capsule' and x.strength not in (250, 500)"},
		// The name says one number and the strength is another. What is listed here was read: the name tells the weight of the salt or of all ingredients together, or the other one is not known.
		{"OPS-06/S38 a strength that is not the one in the trade name", `select d.registration_no || ' ' || r.trade_name || ': ' || x.strength || ' ' || x.strength_unit from drugref.item_ingredient x join drugref.item_revision r on r.id = x.item_revision_id
				join drugref.item i on i.id = r.item_id join drugref.drug_registration d on d.id = i.registration_id
			where r.dosage_form ~ '^(tablet|capsule|sublingual)' and x.strength_unit in ('g', 'mg', 'mcg') and (select count(*) from drugref.item_ingredient y where y.item_revision_id = r.id) = 1
				and r.trade_name ~* '[0-9]\s*(mg|mcg|microgram|gm|g|gram)\M' and not exists (select from regexp_matches(replace(r.trade_name, ',', ''), '([0-9]*\.?[0-9]+)\s*(mg|mcg|microgram|gm|g|gram)\M', 'gi') m
					where abs(m[1]::numeric * case when lower(m[2]) = 'mg' then 1 when lower(m[2]) in ('mcg', 'microgram') then 0.001 else 1000 end / (x.strength * case x.strength_unit when 'g' then 1000 when 'mcg' then 0.001 else 1 end) - 1) < 0.02)
				and d.registration_no not in ('2C 3/63', '1C 56/52 (N)', '1C 57/52 (N)', '1C 133/53 (N)', '1A 129/35', '1C 107/44 (N)')`},
		{"OPS-06/S38 a strength far from that of every other product", `with v as materialized (select r.trade_name, x.item_revision_id as rev, x.ingredient_id as drug, case when r.dosage_form ~ '^(tablet|capsule|sublingual)' then 'solid' else r.dosage_form end as form,
				case when x.strength_unit in ('g', 'mg', 'mcg') then 'mg' else x.strength_unit end as unit, x.strength * case x.strength_unit when 'g' then 1000 when 'mcg' then 0.001 else 1 end / coalesce(x.per_amount, 1) as n
				from drugref.item_ingredient x join drugref.item_revision r on r.id = x.item_revision_id where r.level = 'product' and x.strength is not null)
			, o as (select *, count(*) over w as others, max(n) over w as high, min(n) over w as low from v window w as (partition by drug, form, unit rows between unbounded preceding and unbounded following exclude current row))
			select trade_name from o where others >= 3 and (n > 3 * high or n < low / 3)`},
		{"OPS-06/S39 parts with different drugs, and not one kit", `with s as (select i.registration_id, i.code, array_agg(x.ingredient_id order by x.ingredient_id) as drugs from drugref.item i join drugref.item_ingredient x on x.item_revision_id = i.current_revision_id where i.level = 'product' group by 1, 2)
			select a.code from s a join s b using (registration_id) where a.drugs <> b.drugs`},
		{"OPS-06/S39 a kit with a formula, a generic or a brother", product + "select p.code from p where p.is_kit and (p.formula is not null or p.generic_item_id is not null or exists (select from p o where o.registration_id = p.registration_id and o.id <> p.id))"},
		{"OPS-06/S40 a combination by its number, one line, and complete", product + "select p.code from p join l using (code) join drugref.drug_registration d on d.id = p.registration_id where d.registration_no ~ '^2' and l.lines = 1 and p.ingredients_complete"},
		{"OPS-06/S41 an interaction names the group, and the ingredient does not show it", newGroups + `select n.name_en || ' ' || x.revision_id from m join drugref.ingredient n on n.name_en = any (m.names) and n.code <> 'ING-00367' join drugref.interaction x on x.drugs_a_th ~ m.said or x.drugs_b_th ~ m.said
			where not exists (select from drugref.interaction_gap s where s.ingredient_id = n.id and s.said_th = x.drugs_a_th || ' กับ ' || x.drugs_b_th || ': ' || x.effect_th)`},
		{"OPS-06/S41 a new ingredient whose groups nobody has looked at", newGroups + "select name_en from drugref.ingredient where code > 'ING-00798' and not exists (select from m where name_en = any (m.names))"},
		{"OPS-06/S41 a group that no interaction names", newGroups + "select said from m where said <> '^$' and not exists (select from drugref.interaction x where x.drugs_a_th ~ m.said or x.drugs_b_th ~ m.said)"},
		{"OPS-06/S41 zinc oxide by mouth that is not counted as zinc", product + "select r.trade_name from drugref.item_ingredient x join drugref.item_revision r on r.id = x.item_revision_id join drugref.ingredient g on g.id = x.ingredient_id where g.name_en = 'Zinc oxide' and r.route = 'oral'"},
		{"OPS-06/S42 the weight of a powder as that of vitamin A or D", `select r.trade_name from drugref.item_ingredient x join drugref.item_revision r on r.id = x.item_revision_id join drugref.ingredient g on g.id = x.ingredient_id
			where g.name_en in ('Colecalciferol', 'Retinol') and x.strength * case x.strength_unit when 'g' then 1000 when 'mg' then 1 when 'mcg' then 0.001 else 0 end > case g.name_en when 'Retinol' then 3 else 0.05 end`},
		{"OPS-06/S37 a route that is not that of the form", "select coalesce(r.trade_name, r.generic_name) from drugref.item_revision r left join drugref.dosage_form f on f.code = r.dosage_form where r.route is distinct from f.route"},
		{"OPS-06/S37 a unit that does not fit the form", `select coalesce(r.trade_name, r.generic_name) || ' ' || r.dosage_form || ' ' || x.strength_unit from drugref.item_ingredient x join drugref.item_revision r on r.id = x.item_revision_id join drugref.dosage_form f on f.code = r.dosage_form
			where x.strength is not null and ((x.strength_unit = '%') <> (f.route not in ('oral', 'injection', 'rectal', 'inhaled', 'vaginal', 'oromucosal') and r.dosage_form <> 'patch' or r.dosage_form in ('gargle', 'mouth_paste', 'mouth_spray')) or (x.per_unit is not null) <> (r.dosage_form in ('oral_liquid', 'oral_drops', 'nebuliser', 'injection', 'enema') and x.strength_unit <> '%'))`},
	} {
		if found := all[string](t, d.Owner, c.wrong); len(found) != 0 {
			t.Errorf("%s: %d, such as %q", c.name, len(found), found[0])
		}
	}
	// Nothing above says anything when there is none of it.
	for name, count := range map[string]string{
		"OPS-06/S39 kits":   "select count(*) from drugref.item_revision where is_kit and (select count(*) from drugref.item_ingredient x where x.item_revision_id = item_revision.id) > 1",
		"OPS-06/S41 groups": "select count(distinct s.ingredient_id) from drugref.interaction_gap s join drugref.ingredient n on n.id = s.ingredient_id where n.code > 'ING-00798'",
	} {
		if got := all[int64](t, d.Owner, count)[0]; got < 4 {
			t.Errorf("%s: %d", name, got)
		}
	}
	if got := all[int64](t, d.Owner, product+"select count(distinct p.id) from p join g using (code) join drugref.item_ingredient x on x.item_revision_id = p.rev and x.ingredient_id = g.ingredient_id where g.name_text ilike 'amoxicillin trihydrate' and g.base_text is null and p.dosage_form = 'capsule' and x.strength in (250, 500)")[0]; got == 0 {
		t.Error("OPS-06/S36 no amoxicillin has a strength that other registrations tell")
	}
}
