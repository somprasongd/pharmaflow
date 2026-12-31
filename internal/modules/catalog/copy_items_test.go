package catalog

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Made-up items next to those of dbtest: MADE-UP-ITEM-2 is a drug in Thai with three units, and 3 a supply. NAM has some
// ingredients that nobody knows, PART only one that is matched, under a number that was merged. Its first revision had
// another name.
const madeUpItems = `
	insert into drugref.drug_registration (registration_no, trade_name, legal_class, status, condition_text, has_detail, release_id)
		select n, 'Made-up', c, 'active', w, false, 1 from (values ('MU 12/34 (N)', 'unknown', 'เฉพาะโรงพยาบาลสมมติ'), ('MU 5/6', 'dangerous', null)) v (n, c, w);
	insert into drugref.item (code, kind, level, registration_id, variant) select 'NAM', 'drug', 'product', id, 1 from drugref.drug_registration where registration_no = 'MU 12/34 (N)';
	insert into drugref.item (code, kind, level, registration_id, variant) select 'PART', 'drug', 'product', id, 1 from drugref.drug_registration where registration_no = 'MU 5/6';
	insert into drugref.item (code, kind, level, status) values ('GONE', 'drug', 'product', 'discontinued'), ('LONG', 'drug', 'product', 'active');
	insert into drugref.item (code, kind, level) select 'MANY-' || i, 'drug', 'product' from generate_series(1, 60) i;
	insert into drugref.item_revision (item_id, level, no, release_id, trade_name, name_th, generic_name, has_ingredient, registration_no)
		select i.id, 'product', v.no, 1, v.trade, v.th, v.generic, v.has, v.reg from drugref.item i join (values ('NAM', 1, 'Made-up 50% Nam', E'น\u0E49\u0E4D\u0E32ยาสมมติ', 'Pretend Base', true, 'MU 12/34 (N)'),
			('PART', 1, 'Made-up Oldname', null, null, true, 'MU 5/6'), ('PART', 2, 'Made-up Part', null, null, true, 'MU 5/6'), ('GONE', 1, 'Made-up Gone', null, null, null, null),
			('LONG', 1, repeat('Made-up ', 40), null, null, null, null)) v (code, no, trade, th, generic, has, reg) using (code) order by v.no;
	insert into drugref.item_revision (item_id, level, no, release_id, trade_name) select id, 'product', 1, 1, 'Many made-up' from drugref.item where code like 'MANY-%';
	update drugref.item i set current_revision_id = (select max(r.id) from drugref.item_revision r where r.item_id = i.id) where i.current_revision_id is null;
	insert into drugref.item_ingredient (item_revision_id, position, ingredient_id) select i.current_revision_id, 1, g.id from drugref.item i, drugref.ingredient g where i.code = 'PART' and g.code = 'ING-90003';
	insert into drugref.item_unit (item_id, name, factor, is_base) select id, 'เม็ด', 1, true from drugref.item where code in ('PART', 'LONG', 'MANY-60');
	insert into drugref.unit_name (name, sort) values (repeat('ก', 51), 99);
	insert into drugref.item_unit (item_id, name, factor, is_base) select id, repeat('ก', 51), 10, false from drugref.item where code = 'MANY-60'`

func setupItems(t *testing.T) (*Service, dbtest.DB, func(code string) int64) {
	t.Helper()
	s, d := setup(t)
	exec(t, d.Owner, madeUpItems)
	return s, d, func(code string) (id int64) {
		if err := d.Owner.QueryRow(t.Context(), "select id from drugref.item where code = $1", code).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
}

func central(t *testing.T, s *Service, who db.Actor, typed string) string {
	t.Helper()
	page, err := s.centralItems(t.Context(), who, catalogapi.FindCentralItemsParams{Q: typed})
	if err != nil {
		return said(err)
	}
	names := []string{}
	for _, i := range page.Items {
		names = append(names, i.TradeName)
	}
	return strings.Join(names, ", ")
}

// copied says what happened to each: the result, and whether there is a product.
func copied(t *testing.T, s *Service, who db.Actor, sellHere bool, unit *string, ids ...int64) (string, []int64) {
	t.Helper()
	return copiedAs(t, s, who, false, sellHere, unit, ids...)
}

func copiedAs(t *testing.T, s *Service, who db.Actor, confirm, sellHere bool, unit *string, ids ...int64) (string, []int64) {
	t.Helper()
	asked, all, products := []catalogapi.CentralItemToCopy{}, []string{}, []int64{}
	for _, id := range ids {
		asked = append(asked, catalogapi.CentralItemToCopy{Id: id, BaseUnit: unit})
	}
	done, err := s.copyItems(t.Context(), who, catalogapi.CentralItemsCopy{Items: asked, SellHere: sellHere, Confirm: confirm})
	if err != nil {
		return said(err), nil
	}
	if len(done) != len(ids) {
		t.Fatalf("PRD-02/S11 %d answers for %d items", len(done), len(ids))
	}
	for n, id := range ids {
		one := done[n]
		if one.Id != id || (one.ProductId != nil) != (one.Result == catalogapi.CopyAdded || one.Result == catalogapi.CopyAlreadyThere) {
			t.Errorf("PRD-02/S11 %+v for item %d", one, id)
		}
		if all = append(all, string(one.Result)); one.ProductId != nil {
			products = append(products, *one.ProductId)
		}
	}
	return strings.Join(all, " "), products
}

func TestFindCentralItems(t *testing.T) {
	s, _, item := setupItems(t)
	for typed, want := range map[string]string{
		"P NAM": "Made-up 50% Nam", "tend b": "Made-up 50% Nam", "น้ำ": "Made-up 50% Nam", "น้ํา": "Made-up 50% Nam", "50%": "Made-up 50% Nam", "5_%": "", "base nam": "Made-up 50% Nam", "base part": "",
		"made-up a SALT": "ยาสมมติ ก", "product a": "Made-up Part", "product c": "Made-up Part", "ของใช้": "ของใช้สมมติ",
		"mu12/34(n)": "Made-up 50% Nam", "MU-๑๒/34 (n).": "Made-up 50% Nam", "MU  5/6": "Made-up Part", "MU 12/34": "", "MU 5": "",
		"gone": "", "oldname": "",
		"": "invalid q", " - ": "invalid q", strings.Repeat("a", 101): "invalid q", strings.Repeat("a ", 11): "invalid q",
	} {
		if got := central(t, s, owner, typed); got != want {
			t.Errorf("PRD-02/S1 PRD-02/S2 PRD-02/S3 PRD-02/S4 %q finds %q, want %q", typed, got, want)
		}
	}

	seen, ask := map[int64]bool{}, catalogapi.FindCentralItemsParams{Q: "many"}
	for pages := 1; ; pages++ {
		page, err := s.centralItems(t.Context(), owner, ask)
		if err != nil {
			t.Fatal(said(err))
		}
		for _, i := range page.Items {
			seen[i.Id] = true
		}
		if ask.Page = page.Next; page.Next == nil {
			if len(seen) != 60 || pages != 2 {
				t.Errorf("PRD-02/S4 %d items on %d pages, want 60 on 2", len(seen), pages)
			}
			break
		}
	}
	for _, page := range []string{"x", "-1", "99999999999"} {
		if _, err := s.centralItems(t.Context(), owner, catalogapi.FindCentralItemsParams{Q: "many", Page: &page}); said(err) != "invalid page" {
			t.Errorf("PRD-02/S4 page %s: %v", page, said(err))
		}
	}

	second := "50"
	for typed, want := range map[catalogapi.FindCentralItemsParams]string{
		{Q: "made-up PART"}: "true", {Q: "Made-up Par"}: "false", {Q: "ของใช้สมมติ"}: "false", {Q: "nothing of this name"}: "false", {Q: "many", Page: &second}: "unsaid",
	} {
		page, err := s.centralItems(t.Context(), owner, typed)
		got := "unsaid"
		if page.NamesDrug != nil {
			got = fmt.Sprint(*page.NamesDrug)
		}
		if err != nil || got != want {
			t.Errorf("POS-03/S52 %q is the whole name of a drug: %s, want %s (%v)", typed.Q, got, want, err)
		}
	}

	_, ids := copied(t, s, branch, false, nil, item("PART"))
	for code, want := range map[string]string{
		"NAM":            "unknown เฉพาะโรงพยาบาลสมมติ - - - -",
		"PART":           fmt.Sprintf("partial - dangerous เม็ด - %d", ids[0]),
		"MADE-UP-ITEM-2": "complete - dangerous เม็ด tablet -",
		"MADE-UP-ITEM-3": "none - - ชิ้น - -",
	} {
		typed := map[string]string{"NAM": "nam", "PART": "part", "MADE-UP-ITEM-2": "ยาสมมติ ก", "MADE-UP-ITEM-3": "ของใช้"}[code]
		page, err := s.centralItems(t.Context(), owner, catalogapi.FindCentralItemsParams{Q: typed})
		if err != nil || len(page.Items) != 1 {
			t.Fatal(typed, len(page.Items), said(err))
		}
		i, or := page.Items[0], func(s *string) string {
			if s == nil {
				return "-"
			}
			return *s
		}
		product := "-"
		if i.ProductId != nil {
			product = fmt.Sprint(*i.ProductId)
		}
		if got := strings.Join([]string{string(i.IngredientsKnown), or(i.ConditionText), or(i.LegalClass), or(i.BaseUnit), or(i.DosageForm), product}, " "); got != want {
			t.Errorf("PRD-02/S5 PRD-02/S9 %s is %q, want %q", code, got, want)
		}
	}
	if page, err := s.centralItems(t.Context(), stranger, catalogapi.FindCentralItemsParams{Q: "part"}); err != nil || page.Items[0].ProductId != nil {
		t.Errorf("PRD-02/S15 another group sees the product of this one: %+v %v", page.Items, err)
	}
}

func TestCopyCentralItems(t *testing.T) {
	s, d, item := setupItems(t)
	drugItem, nam, part, supply := item("MADE-UP-ITEM-2"), item("NAM"), item("PART"), item("MADE-UP-ITEM-3")
	got, ids := copied(t, s, owner, true, nil, supply, drugItem, 999999, item("GONE"), nam, item("MADE-UP-ITEM-1"), item("LONG"), item("MANY-60"), part, drugItem)
	if want := "added added not_found discontinued base_unit_unknown not_found cannot_copy cannot_copy added added"; got != want || len(ids) != 4 || ids[1] != ids[3] {
		t.Fatalf("PRD-02/S10 PRD-02/S11 got %s %v", got, ids)
	}

	p := read(t, s, owner, ids[1])
	in := p.details
	if state(p) != "[] true" || p.needsPharmacist() || p.condition != nil || *in.LegalClass != "dangerous" || in.TradeName != "ยาสมมติ ก" || *in.NameTh != "ยาสมมติ ก" || *in.GenericName != "Made-up A" || *in.StrengthText != "1 mg" || *in.DosageForm != "tablet" ||
		*in.Route != "oral" || *in.Manufacturer != "ผู้ผลิตสมมติ" || *in.RegistrationNo != "สมมติ 1" || in.BaseUnit != "เม็ด" || in.IngredientsKnown != catalogapi.IngredientsComplete ||
		len(in.Ingredients) != 1 || *in.Ingredients[0].Code != "MADE-UP-1" || *in.Ingredients[0].Strength != "1" || *in.Ingredients[0].StrengthUnit != "mg" || in.Ingredients[0].PerAmount != nil {
		t.Errorf("PRD-02/S7 PRD-02/S8 PRD-02/S13 got %s %+v", state(p), in)
	}
	if got := rows(t, d.Owner, `select concat_ws(' ', i.code, p.item_revision_id = i.current_revision_id, p.seen_release_id = (select max(id) from drugref.release),
		(select string_agg(u.name || u.factor, ' ' order by u.factor) from catalog.product_unit u where u.product_id = p.id)) from catalog.product p join drugref.item i on i.id = p.item_id order by i.code`); got !=
		"MADE-UP-ITEM-2 t t เม็ด1 แผง10 กล่อง100\nMADE-UP-ITEM-3 t t ชิ้น1\nPART t t เม็ด1" {
		t.Errorf("PRD-02/S7 the copies are\n%s", got)
	}
	if p := read(t, s, owner, ids[0]); state(p) != "[] true" || p.details.IngredientsKnown != catalogapi.IngredientsNone {
		t.Errorf("PRD-02/S7 the supply: %s %+v", state(p), p.details)
	}
	if p := read(t, s, owner, ids[2]).details; p.IngredientsKnown != catalogapi.IngredientsPartial || p.Ingredients[0].Strength != nil || p.Manufacturer != nil {
		t.Errorf("PRD-02/S7 PRD-02/S9 what is not known: %+v", p)
	}
	if got := rows(t, d.Owner, "select count(*)::text from catalog.product where checked_by is not null or checked_at is not null"); got != "0" {
		t.Errorf("PRD-02/S8 %s copies say that somebody confirmed them", got)
	}

	// The unit that a person says, only for the one without.
	if got, _ := copied(t, s, owner, false, ptr(strings.Repeat("ก", 51)), nam, drugItem); got != "invalid items.0.baseUnit items.1.baseUnit" {
		t.Errorf("PRD-02/S12 got %s", got)
	}
	if got, _ := copied(t, s, owner, false, ptr(" - "), nam); got != "base_unit_unknown" {
		t.Errorf("PRD-02/S12 got %s", got)
	}
	got, more := copied(t, s, owner, false, ptr(" ขวด "), nam, drugItem)
	if got != "added already_there" || read(t, s, owner, ids[1]).details.BaseUnit != "เม็ด" {
		t.Fatalf("PRD-02/S12 got %s", got)
	}
	if p := read(t, s, owner, more[0]); state(p) != "[legal_class_unknown not_confirmed not_in_shop] true" || p.details.BaseUnit != "ขวด" || p.details.IngredientsKnown != catalogapi.IngredientsUnknown || *p.details.NameTh != "น้ำยาสมมติ" ||
		p.condition == nil || *p.condition != "เฉพาะโรงพยาบาลสมมติ" {
		t.Errorf("PRD-02/S8 PRD-02/S9 PRD-02/S13 PRD-02/S21 got %s %+v", state(p), p.details)
	}

	if got, theirs := copied(t, s, stranger, false, ptr("ขวด"), drugItem); got != "added" || read(t, s, stranger, theirs[0]).details.BaseUnit != "เม็ด" {
		t.Errorf("PRD-02/S12 another unit than that of the central data: %s", got)
	}

	for _, n := range []int{0, 51} {
		if got, _ := copied(t, s, owner, false, nil, make([]int64, n)...); got != "invalid items" {
			t.Errorf("PRD-02/S11 %d items: %s", n, got)
		}
	}
	exec(t, d.Owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-products', false)")
	if got, _ := copied(t, s, owner, false, nil, item("MANY-1")); got != "forbidden" {
		t.Errorf("PRD-02/S14 the right is gone: %s", got)
	}
}

func TestCopyAndConfirm(t *testing.T) {
	s, d, item := setupItems(t)
	exec(t, d.Owner, `insert into drugref.drug_registration (registration_no, trade_name, legal_class, status, condition_text, has_detail, release_id) values ('MU 8', 'Made-up', 'special', 'active', 'เฉพาะสถานพยาบาลสมมติ', false, 1);
		update drugref.item set registration_id = (select id from drugref.drug_registration where registration_no = 'MU 8'), variant = right(code, 1)::int where code in ('MANY-1', 'MANY-2')`)
	unit := ptr("เม็ด")
	_, there := copied(t, s, pharmacist, true, unit, item("MADE-UP-ITEM-2"), item("MANY-1"))
	if p := read(t, s, owner, there[1]); state(p) != "[not_confirmed] true" || p.condition == nil || *p.condition != "เฉพาะสถานพยาบาลสมมติ" || *p.details.LegalClass != "special" {
		t.Errorf("PRD-02/S21 sold only in some places: %s %+v", state(p), p)
	}
	got, ids := copiedAs(t, s, pharmacist, true, true, unit, item("PART"), item("NAM"), item("MANY-2"), item("MADE-UP-ITEM-3"), item("MADE-UP-ITEM-2"))
	if got != "added added added added already_there" {
		t.Fatal("PRD-02/S20", got)
	}
	for n, want := range []string{"[] false", "[legal_class_unknown not_confirmed] true", "[] false", "[] false", "[] true"} {
		if got := state(read(t, s, owner, ids[n])); got != want {
			t.Errorf("PRD-02/S20 PRD-02/S8 number %d is %s, want %s", n, got, want)
		}
	}
	if got := rows(t, d.Owner, "select distinct checked_by || ' ' || (checked_at is not null) from catalog.product where checked_by is not null"); got != "2 true" {
		t.Errorf("PRD-02/S20 confirmed by %s", got)
	}
	if got, _ := copiedAs(t, s, owner, true, true, unit, item("MANY-3")); got != "forbidden" {
		t.Errorf("PRD-02/S20 somebody else confirms: %s", got)
	}
	if got := rows(t, d.Owner, "select count(*)::text from catalog.product"); got != "6" {
		t.Errorf("PRD-02/S20 %s products, want 6", got)
	}
	changeAll(t, s, there[0], "[] true")
}

// Each has its own strength, so its own label. A has two of them, and that of G was withdrawn.
const madeUpClasses = `
	insert into drugref.drug_registration (registration_no, trade_name, legal_class, status, has_detail, release_id)
		select 'CLASS ' || v.code, 'Made-up', v.class, 'active', false, 1 from (values ('A', 'general'), ('B', 'special'), ('C', 'unknown'), ('D', 'dangerous'), ('E', 'unknown'), ('F', 'dangerous'), ('G', 'general')) v (code, class);
	insert into drugref.item (code, kind, level, registration_id, variant) select registration_no, 'drug', 'product', id, 1 from drugref.drug_registration where registration_no like 'CLASS _';
	insert into drugref.item_revision (item_id, level, no, release_id, trade_name, dosage_form, route, has_ingredient, ingredients_complete)
		select id, 'product', 1, 1, 'Classed ' || right(code, 1), 'tablet', 'oral', true, true from drugref.item where code like 'CLASS _';
	update drugref.item i set current_revision_id = r.id from drugref.item_revision r where r.item_id = i.id and i.code like 'CLASS _';
	insert into drugref.item_ingredient (item_revision_id, position, ingredient_id, strength, strength_unit)
		select i.current_revision_id, 1, g.id, ascii(right(i.code, 1)), 'mg' from drugref.item i, drugref.ingredient g where i.code like 'CLASS _' and g.code = 'MADE-UP-1';
	create temp table draft (code text, item text, class text);
	insert into draft values ('L1', 'A', 'general'), ('L2', 'A', 'dangerous'), ('L3', 'B', 'dangerous'), ('L4', 'C', 'dangerous'), ('L5', 'D', 'unknown'), ('L6', 'F', 'dangerous'), ('L7', 'G', 'special');
	insert into drugref.content (code, kind, withdrawn_at, withdrawn_reason) select code, 'label', case when item = 'G' then now() end, case when item = 'G' then 'x' end from draft;
	insert into drugref.content_revision (content_id, kind, release_id, source) select id, 'label', 1, 'x' from drugref.content where code in (select code from draft);
	update drugref.content c set current_revision_id = r.id from drugref.content_revision r where r.content_id = c.id and c.code in (select code from draft);
	insert into drugref.label (revision_id, name_th, form_th, strength_th, audience, has_unsourced, dose_source, legal_class) select c.current_revision_id, 'x', 'x', 'x', 'any', false, 'prescriber', d.class from draft d join drugref.content c using (code);
	insert into drugref.label_target (revision_id, formula) select c.current_revision_id, 'tablet|oral|MADE-UP-1:' || ascii(d.item) || 'mg' from draft d join drugref.content c using (code);
	drop table draft`

// The label of a drug has the ingredient that was merged into that of the drug, and a supplement has the formula of a label.
func TestClassOfAnotherFormula(t *testing.T) {
	s, d, item := setupItems(t)
	exec(t, d.Owner, madeUpClasses)
	exec(t, d.Owner, `insert into drugref.ingredient (code, name_en) values ('MADE-UP-OLD', 'Made-up Former');
		update drugref.label_target set formula = replace(formula, 'MADE-UP-1:65', 'MADE-UP-OLD:65') where formula like '%MADE-UP-1:65mg';
		update drugref.ingredient set merged_into_id = (select id from drugref.ingredient where code = 'MADE-UP-1'), merged_release_id = 1 where code = 'MADE-UP-OLD';
		update drugref.item set registration_id = null, variant = null, kind = 'supplement' where code = 'CLASS B'`)
	got, ids := copied(t, s, owner, true, ptr("เม็ด"), item("CLASS A"), item("CLASS B"))
	if got != "added added" {
		t.Fatal("PRD-02/S22 PRD-02/S23", got)
	}
	if p := read(t, s, owner, ids[0]); *p.details.LegalClass != "dangerous" || p.conflict == nil {
		t.Errorf("PRD-02/S22 the label of a merged ingredient: %s %+v", *p.details.LegalClass, p.conflict)
	}
	if p := read(t, s, owner, ids[1]); p.details.LegalClass != nil || p.conflict != nil {
		t.Errorf("PRD-02/S22 no drug has the class %v", p.details.LegalClass)
	}
}

func TestTwoSourcesOfTheClass(t *testing.T) {
	s, d, item := setupItems(t)
	exec(t, d.Owner, madeUpClasses)
	or := func(s *string) string {
		if s == nil {
			return "-"
		}
		return *s
	}
	page, err := s.centralItems(t.Context(), owner, catalogapi.FindCentralItemsParams{Q: "classed"})
	if err != nil {
		t.Fatal(said(err))
	}
	seen := []string{}
	for _, i := range page.Items {
		seen = append(seen, strings.Join([]string{strings.TrimPrefix(i.TradeName, "Classed "), or(i.RegisteredClass), or(i.LabelClass), string(i.ClassSources), or(i.LegalClass)}, " "))
	}
	if got, want := strings.Join(seen, "\n"), `A general dangerous differs dangerous
B special dangerous differs special
C - dangerous only_label dangerous
D dangerous - only_registration dangerous
E - - unknown -
F dangerous dangerous agrees dangerous
G general - only_registration general`; got != want {
		t.Errorf("PRD-02/S22 got\n%s\nwant\n%s", got, want)
	}

	conflict := func(who db.Actor, id int64) string {
		if c := read(t, s, who, id).conflict; c != nil {
			return c.Registration + "/" + c.Label
		}
		return "-"
	}
	unit := ptr("เม็ด")
	_, ids := copied(t, s, owner, true, unit, item("CLASS A"), item("CLASS B"), item("CLASS C"), item("CLASS D"), item("CLASS E"), item("CLASS F"))
	for n, want := range []string{"[] true dangerous general/dangerous", "[] true special special/dangerous", "[not_confirmed] true dangerous -", "[] true dangerous -",
		"[legal_class_unknown not_confirmed] true - -", "[] true dangerous -"} {
		p := read(t, s, owner, ids[n])
		if got := state(p) + " " + or(p.details.LegalClass) + " " + conflict(owner, ids[n]); got != want {
			t.Errorf("PRD-02/S23 PRD-02/S24 number %d is %s, want %s", n, got, want)
		}
	}
	unchecked := true
	if got := found(t, s, owner, catalogapi.ListProductsParams{Unchecked: &unchecked}); got != "Classed B, Classed A, Classed C, Classed D, Classed F, Classed E" {
		t.Errorf("PRD-01/S33 got %s", got)
	}

	for _, step := range []struct {
		who     db.Actor
		confirm bool
		how     func(*details)
		want    string
	}{
		{owner, false, func(d *details) { d.LegalClass = ptr("general") }, "general/dangerous"},
		{pharmacist, false, func(d *details) { d.NameTh = ptr("ยาสมมติใหม่") }, "general/dangerous"},
		{pharmacist, true, func(*details) {}, "-"},
		{owner, false, func(d *details) { d.NameTh = ptr("ยาสมมติ") }, "-"},
	} {
		if got := change(t, s, step.who, ids[0], step.confirm, step.how); got != "<nil>" || conflict(owner, ids[0]) != step.want {
			t.Errorf("PRD-02/S24 got %s %s, want %s", got, conflict(owner, ids[0]), step.want)
		}
	}

	exec(t, d.Owner, "update drugref.content set withdrawn_at = null, withdrawn_reason = null where code = 'L7'") // now G differs too
	got, theirs := copied(t, s, stranger, false, unit, item("CLASS G"))
	if p := read(t, s, stranger, theirs[0]); got != "added" || *p.details.LegalClass != "special" || conflict(stranger, theirs[0]) != "general/special" {
		t.Errorf("PRD-02/S23 PRD-02/S24 %s %s %s", got, *p.details.LegalClass, conflict(stranger, theirs[0]))
	}
	got, mine := copiedAs(t, s, pharmacist, true, false, unit, item("CLASS G"))
	if p := read(t, s, owner, mine[0]); got != "added" || *p.details.LegalClass != "special" || p.checkedAt == nil || conflict(owner, mine[0]) != "-" {
		t.Errorf("PRD-02/S24 confirmed with the copy: %s %s %s", got, *p.details.LegalClass, conflict(owner, mine[0]))
	}
}

func TestCopyWithTheNameOfADrug(t *testing.T) {
	for _, confirm := range []bool{false, true} {
		s, d, item := setupItems(t)
		id := item("MADE-UP-ITEM-3")
		exec(t, d.Owner, "update drugref.item_revision set registration_no = 'mu 5/6' where id = (select current_revision_id from drugref.item where code = 'MADE-UP-ITEM-3')")
		got, there := copiedAs(t, s, pharmacist, confirm, true, ptr("ชิ้น"), id)
		if got != "added" || state(read(t, s, owner, there[0])) != "[named_like_drug] true" {
			t.Fatalf("PRD-03/S31 copied, confirmed %v: %s %v", confirm, got, there)
		}
		if got := change(t, s, pharmacist, there[0], true, func(*details) {}); got != "<nil>" || state(read(t, s, owner, there[0])) != "[] false" {
			t.Errorf("PRD-03/S31 confirmed after it was seen: %s %s", got, state(read(t, s, owner, there[0])))
		}
	}
}

func TestCopyAgain(t *testing.T) {
	s, d, item := setupItems(t)
	id := item("PART")
	_, first := copied(t, s, owner, false, nil, id)
	if got := change(t, s, owner, first[0], false, func(d *details) { d.TradeName = "Made-up Own Name" }); got != "<nil>" {
		t.Fatal(got)
	}
	const entries = "select staff_id || ' ' || action || ' ' || entity || ' ' || coalesce(after ->> 'legal_class', '-') from platform.audit_log where entity like 'catalog.%' order by id"
	before := rows(t, d.Owner, entries)
	if !strings.HasPrefix(before, "1 product.copied catalog.product dangerous\n1 product.copied catalog.product_ingredient -\n1 product.copied catalog.product_unit -\n") {
		t.Errorf("PRD-02/S16 got\n%s", before)
	}
	if got, again := copied(t, s, pharmacist, false, nil, id); got != "already_there" || again[0] != first[0] || read(t, s, owner, first[0]).details.TradeName != "Made-up Own Name" || rows(t, d.Owner, entries) != before {
		t.Errorf("PRD-02/S10 again: %s %v, want %v", got, again, first)
	}
	exec(t, d.Owner, "update drugref.item set status = 'discontinued' where code = 'PART'")
	if got, _ := copied(t, s, branch, true, nil, id); got != "already_there" {
		t.Errorf("PRD-02/S10 PRD-02/S13 in another shop: %s", got)
	}
	if got := rows(t, d.Owner, "select staff_id || ' ' || action || ' ' || entity from platform.audit_log order by id desc limit 1"); got != "3 product.put_in_shop catalog.shop_product" {
		t.Errorf("PRD-02/S16 one that the group had: %s", got)
	}
	place := "A-2"
	if got := keep(s, t, branch, first[0], 1, &place, nil); got != "<nil>" {
		t.Fatal(got)
	}
	if got := suspend(s, t, branch, first[0], 2, true, "สมมติ"); got != "<nil>" {
		t.Fatal(got)
	}
	copied(t, s, branch, true, nil, id)
	if shop := read(t, s, branch, first[0]).shop; shop == nil || *shop.StoragePlace != place || shop.SuspendedBecause == nil || shop.Version != 3 || read(t, s, owner, first[0]).shop != nil {
		t.Errorf("PRD-02/S13 what the shops say about it: %+v", shop)
	}
	exec(t, d.Owner, "update drugref.item set status = 'active' where code = 'PART'")
	if got, theirs := copied(t, s, stranger, false, nil, id); got != "added" || theirs[0] == first[0] {
		t.Errorf("PRD-02/S15 another group: %s %v", got, theirs)
	}
	err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		_, err := tx.Exec(ctx, "insert into catalog.product (trade_name, item_id, item_revision_id, seen_release_id) select 'x', item_id, item_revision_id, seen_release_id from catalog.product where item_id is not null")
		return err
	})
	if err == nil || !strings.Contains(err.Error(), "product_item_once") {
		t.Errorf("PRD-02/S18 a second product of one item: %v", err)
	}
}

func TestTwoCopyAtOnce(t *testing.T) {
	s, d, item := setupItems(t)
	ids := []int64{item("PART"), item("MADE-UP-ITEM-2"), item("MADE-UP-ITEM-3")}
	// Whoever is first waits here until the other one waits for it.
	exec(t, d.Owner, `create function catalog.wait() returns trigger language plpgsql as $$ begin
			for i in 1..500 loop
				exit when exists (select from pg_locks l join pg_stat_activity a using (pid) where not l.granted and l.locktype = 'transactionid' and a.datname = current_database());
				perform pg_sleep(0.01);
			end loop;
			return new;
		end $$;
		create trigger wait after insert on catalog.product for each row execute function catalog.wait()`)
	var products [2][]int64
	var both sync.WaitGroup
	for n, who := range []db.Actor{owner, pharmacist} {
		both.Go(func() {
			mine := slices.Clone(ids)
			if n == 1 {
				slices.Reverse(mine)
			}
			var got string
			if got, products[n] = copied(t, s, who, false, nil, mine...); got != "added added added" && got != "already_there already_there already_there" {
				t.Errorf("PRD-02/S10 %s", got)
			}
		})
	}
	both.Wait()
	slices.Reverse(products[1])
	if count := rows(t, d.Owner, "select count(*)::text from catalog.product"); count != "3" || !slices.Equal(products[0], products[1]) {
		t.Errorf("PRD-02/S10 %s products: %v", count, products)
	}
}

func TestDrugAsSomethingElse(t *testing.T) {
	s, _, _ := setupItems(t)
	for _, c := range []struct {
		how  func(*details)
		want string
	}{
		{func(d *details) { d.RegistrationNo = ptr("mu12/34 (n)") }, "[named_like_drug] true"},
		{func(d *details) { d.RegistrationNo = ptr("MU-๑๒/๓๔ (N).") }, "[named_like_drug] true"},
		{func(d *details) { d.GenericName = ptr("PRETEND base") }, "[named_like_drug] true"},
		{func(d *details) { d.GenericName = ptr("Made-up Product A") }, "[named_like_drug] true"},
		{func(d *details) { d.NameTh = ptr("น้ำยาสมมติ") }, "[named_like_drug] true"}, // the central data writes it in another way
		{func(d *details) { d.RegistrationNo, d.GenericName = ptr("MU 12/3"), ptr("Pretend") }, "[] true"},
	} {
		in := bare(ptr("supplement"))
		c.how(&in)
		if got := state(read(t, s, owner, inShop(t, s, owner, add(t, s, owner, false, in)))); got != c.want {
			t.Errorf("PRD-02/S17 %+v: got %s, want %s", in, got, c.want)
		}
		id := inShop(t, s, owner, add(t, s, owner, false, bare(ptr("supplement"))))
		if got := change(t, s, owner, id, false, c.how); got != "<nil>" || state(read(t, s, owner, id)) != c.want {
			t.Errorf("PRD-02/S17 changed to %+v: got %s %s, want %s", in, got, state(read(t, s, owner, id)), c.want)
		}
	}
}

func TestDrugWithStrengthAsSomethingElse(t *testing.T) {
	s, d, _ := setupItems(t)
	exec(t, d.Owner, "insert into drugref.drug_registration (registration_no, trade_name, status, has_detail, release_id) values ('MU 7', 'MADE-UP STRONG 500 MG.', 'active', false, 1)")
	for name, want := range map[string]bool{
		"Made-up Product A 500 mg": true, "made-up product a 500MG": true, "Made-up Product A 1,000 mg": true, "Made-up Product A 5 mg/5 ml": true, "Made-up Product A 5 mg / mL": true,
		"Made-up Product A 0.1 %": true, "Made-up Product A 0.1% 15 g": true, "Made-up Product A 25 mg/dose": true, "น้ำยาสมมติ 500 มก.": true, "น้ำยาสมมติ 5 มก./5 มล.": true,
		"Made-up Product A 500 mg.": true, "Made-up Product A 500 มก": true, "Made-up Product A 125 มิลลิกรัม/5 มิลลิลิตร": true, "Made-up Product A 5 gm": true, "Made-up Product A ๑,๕๐๐.๕ mg": true,
		"Made-up Product A 500 \u00B5g": true, "Made-up Product A 500 \u03BCg": true, "Made-up Product A 5 g./5 ml.": true,
		"Made-up Strong": true, "Made-up Strong 500 mg": true, "Made-up Strong 250 mg": true, "Made-up Strong Drink": false,
		"Made-up Product A 30 piece": false, "Made-up Product A 30 unit": false, "Made-up Product A 30 เม็ด": false, "Made-up Product A 500": false, "Made-up Product A 500 mgx": false,
		"Made-up Product A 500 mg Drink": false, "Made-up Other 500 mg": false, "500 mg": false,
	} {
		in := bare(ptr("supplement"))
		in.TradeName, in.NameTh = "Made-up Thing", &name // the same check as for the other names, and it takes Thai
		if got := state(read(t, s, owner, inShop(t, s, owner, add(t, s, owner, false, in)))); (got == "[named_like_drug] true") != want {
			t.Errorf("PRD-02/S19 %q: got %s, want it stopped: %v", name, got, want)
		}
	}
}

// The only test here with the real data, because the amount matters.
// A shop's machine has 0.2 seconds for a search. Another machine is slower or faster, so this does not hold it to that: it
// counts how often a search reads a big table from end to end, and compares its time with other work on the same machine.
func TestCentralSearchIsFast(t *testing.T) {
	dbtest.Alone(t, "it compares times")
	d := dbtest.NewWithCentralData(t)
	exec(t, d.Owner, people)
	exec(t, d.Owner, "analyze") // as in a shop after a while: how PostgreSQL searches depends on what it knows of the tables
	s := New(db.New(d.App), drugref.New(), nothingMoved)
	const typed, most = "tab 500", 3
	for try := 1; ; try++ { // the machine may be busy with something else, so one of three is enough
		begin := time.Now()
		page, err := s.centralItems(t.Context(), owner, catalogapi.FindCentralItemsParams{Q: typed})
		took := time.Since(begin)
		if err != nil || len(page.Items) != itemsOnPage {
			t.Fatalf("PRD-02/S6 %d items: %v", len(page.Items), err)
		}
		begin = time.Now()
		exec(t, d.Owner, "select count(drugref.name_key(trade_name)), count(drugref.name_key(generic_name)) from drugref.item_revision")
		other := time.Since(begin)
		if t.Logf("a search %v, making two names of every item %v", took, other); took <= most*other {
			break
		} else if try == 3 {
			t.Fatalf("PRD-02/S6 it took %v, more than %d times %v", took, most, other)
		}
	}
	// Without parallel workers, because what those read is not counted here.
	const big = `select sum(pg_stat_get_xact_numscans(c))::bigint, set_config('max_parallel_workers_per_gather', '0', true) from unnest('{drugref.item_revision,drugref.item_ingredient,drugref.drug_registration}'::regclass[]) c`
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		var before, after int64
		var alone string
		if err := r.QueryRow(ctx, big).Scan(&before, &alone); err != nil {
			return err
		}
		ids, err := s.drugs.FindItems(ctx, r, typed, words(typed), 0, itemsOnPage+1)
		if err != nil {
			return err
		} else if _, err := s.drugs.ListItems(ctx, r, ids); err != nil {
			return err
		}
		if err := r.QueryRow(ctx, big).Scan(&after, &alone); err != nil {
			return err
		}
		if n := int64(len(words(typed))); after-before > n { // the names are read once for each word
			t.Errorf("PRD-02/S6 it read big tables from end to end %d times, and may %d times", after-before, n)
		}
		return nil
	}); err != nil {
		t.Error(err)
	}
	if got := rows(t, d.Owner, `select code from drugref.strength_unit where drugref.short_name('x 5 mg/' || lower(code)) <> 'x'
		or (drugref.short_name('x 5 ' || lower(code)) = 'x') = (code in ('piece', 'dose', 'hour', 'unit'))`); got != "" {
		t.Errorf("PRD-02/S19 units that drugref.short_name does not know:\n%s", got)
	}
	const whole = `select pg_stat_get_xact_numscans('drugref.drug_registration'::regclass) + pg_stat_get_xact_numscans('drugref.item_revision'::regclass)`
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		var before, after int64
		if err := r.QueryRow(ctx, whole).Scan(&before); err != nil {
			return err
		}
		if is, err := s.drugs.IsDrug(ctx, r, ptr("MADE-UP 1"), "Made-up nothing"); err != nil || is {
			t.Errorf("PRD-02/S17 %v %v", is, err)
		}
		if err := r.QueryRow(ctx, whole).Scan(&after); err != nil {
			return err
		}
		if after != before {
			t.Errorf("PRD-02/S17 it read a whole table %d times", after-before)
		}
		return nil
	}); err != nil {
		t.Error(err)
	}
}
