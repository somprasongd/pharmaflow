package catalog

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type details = catalogapi.ProductDetails

// Made-up people: 1 is the owner and 2 the pharmacist of shop 1, 3 is in shop 2 of another legal entity, and 4 in shop 3
// of another group. The ingredients are made up too: C was merged into A.
// A database has one group for now, so the index goes to try what two would see.
const people = `drop index org.organization_only_one; insert into org.organization (name) values ('group'), ('other group');
	insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b'), (2, 'c');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two'), (3, 'three');
	insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เจ้าของ', null), (1, 'สมมติ เภสัช', 'MADE-UP-2'), (1, 'สมมติ บริษัทอื่น', null), (2, 'สมมติ เครืออื่น', null);
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (1, 2, 'pharmacist'), (2, 3, 'owner'), (3, 4, 'owner');
	insert into drugref.legal_class (code, name_th, rank) values ('special', 'ประเภทสมมติ 3', 4), ('unknown', 'ต้องดูทะเบียนยา', 2) on conflict do nothing;
	insert into drugref.ingredient (code, name_en) values ('ING-90001', 'Made-up Product A'), ('ING-90002', 'Made-up Product B');
	insert into drugref.ingredient (code, name_en, merged_into_id, merged_release_id)
		select 'ING-90003', 'Made-up Product C', i.id, (select min(id) from drugref.release) from drugref.ingredient i where i.code = 'ING-90001'`

var (
	owner      = db.Actor{Shop: 1, Staff: 1}
	pharmacist = db.Actor{Shop: 1, Staff: 2}
	branch     = db.Actor{Shop: 2, Staff: 3}
	stranger   = db.Actor{Shop: 3, Staff: 4}
)

func setup(t *testing.T) (*Service, dbtest.DB) {
	t.Helper()
	d := dbtest.New(t)
	exec(t, d.Owner, people)
	return New(db.New(d.App), drugref.New(), nothingMoved), d
}

// nothingMoved is in place of the module of the stock, which this one may not call: internal/server tests them together.
func nothingMoved(context.Context, db.Reader, int64) (bool, error) { return false, nil }

func exec(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), sql); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func rows(t *testing.T, pool *pgxpool.Pool, sql string) string {
	t.Helper()
	found, err := pool.Query(t.Context(), sql)
	if err != nil {
		t.Fatal(err)
	}
	all, err := pgx.CollectRows(found, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(all, "\n")
}

// said is the code of a refusal with its fields, "<nil>" when there was none.
func said(err error) string {
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok {
		return fmt.Sprint(err)
	}
	text := p.Code
	for _, f := range p.Fields {
		text += " " + strings.TrimPrefix(f.Name, "details.")
	}
	return text
}

func ptr(s string) *string { return &s }

// drug is a made-up drug that a pharmacist can confirm.
func drug() details {
	return details{Kind: ptr("drug"), LegalClass: ptr("dangerous"), TradeName: "Made-up Tab", BaseUnit: "เม็ด", IngredientsKnown: catalogapi.IngredientsComplete,
		Ingredients: []catalogapi.ProductIngredient{{Code: ptr("ING-90001"), Strength: ptr("1"), StrengthUnit: ptr("mg")}}}
}

func bare(kind *string) details {
	return details{Kind: kind, TradeName: "Made-up Thing", BaseUnit: "ชิ้น", IngredientsKnown: catalogapi.IngredientsUnknown}
}

func add(t *testing.T, s *Service, who db.Actor, confirm bool, d details) int64 {
	t.Helper()
	id, err := s.addProduct(t.Context(), who, confirm, d)
	if err != nil {
		t.Fatal(said(err))
	}
	return id
}

func read(t *testing.T, s *Service, who db.Actor, id int64) product {
	t.Helper()
	p, err := s.product(t.Context(), who, id)
	if err != nil {
		t.Fatal(said(err))
	}
	return p
}

// change opens the form, changes it and saves it.
func change(t *testing.T, s *Service, who db.Actor, id int64, confirm bool, how func(*details)) string {
	t.Helper()
	p := read(t, s, who, id)
	how(&p.details)
	return said(s.changeProduct(t.Context(), who, id, p.version, confirm, p.details))
}

// state says whether it can be sold and why not, and whether a pharmacist has to look.
// state is why it cannot be sold, and whether it is unchecked.
func state(p product) string {
	return fmt.Sprint(p.cannotSell, p.checkedAt == nil)
}

func TestAddAndReadProduct(t *testing.T) {
	s, d := setup(t)
	in := drug()
	in.TradeName, in.NameTh, in.GenericName, in.Manufacturer = " Made-up   Tab ", ptr("ยาสมมติ"), ptr(" - "), ptr("")
	in.Ingredients = []catalogapi.ProductIngredient{
		{Code: ptr("ING-90001"), Name: ptr("something else"), Strength: ptr("0.50"), StrengthUnit: ptr("mg"), PerAmount: ptr("05"), PerUnit: ptr("mL")},
		{Name: ptr("Made-up outside")},
	}
	want := in
	want.TradeName, want.GenericName, want.Manufacturer = "Made-up Tab", nil, nil
	want.Ingredients = []catalogapi.ProductIngredient{
		{Code: ptr("ING-90001"), Name: ptr("Made-up Product A"), Strength: ptr("0.5"), StrengthUnit: ptr("mg"), PerAmount: ptr("5"), PerUnit: ptr("mL")},
		{Name: ptr("Made-up outside")},
	}
	id := add(t, s, owner, false, in)
	if got := read(t, s, owner, id); !reflect.DeepEqual(got.details, want) || got.version != 1 {
		t.Errorf("PRD-03/S1 PRD-03/S10 got %+v, want %+v", got.details, want)
	}
	const blank = `select num_nonnulls(p.item_id, p.item_revision_id, p.seen_release_id, p.generic_name, p.route) || ' ' || u.name || ' ' || u.factor
		from catalog.product p join catalog.product_unit u on u.product_id = p.id`
	if got := rows(t, d.Owner, blank); got != "0 เม็ด 1" {
		t.Errorf("PRD-03/S1 got %s", got)
	}

	for known, items := range map[catalogapi.IngredientsKnown][]catalogapi.ProductIngredient{
		catalogapi.IngredientsUnknown: {}, catalogapi.IngredientsNone: {}, catalogapi.IngredientsPartial: want.Ingredients, catalogapi.IngredientsComplete: want.Ingredients,
	} {
		in := bare(ptr("medical_supply"))
		in.IngredientsKnown, in.Ingredients = known, items
		if got := read(t, s, owner, add(t, s, owner, false, in)).details; got.IngredientsKnown != known || !reflect.DeepEqual(got.Ingredients, items) {
			t.Errorf("PRD-03/S9 %s becomes %s %v", known, got.IngredientsKnown, got.Ingredients)
		}
	}
}

func TestWrongProducts(t *testing.T) {
	s, d := setup(t)
	one := func(i catalogapi.ProductIngredient) func(*details) {
		return func(d *details) { d.Ingredients = []catalogapi.ProductIngredient{i} }
	}
	for _, c := range []struct {
		scenario string
		confirm  bool
		how      func(*details)
		want     string
	}{
		{"PRD-03/S2", false, func(d *details) {
			d.TradeName, d.BaseUnit, d.DosageForm, d.Route, d.LegalClass, d.Manufacturer = "ยาสมมติ", " ", ptr("no-form"), ptr("no-route"), ptr("no-class"), ptr("...")
			d.Ingredients[0].Code, d.Ingredients[0].StrengthUnit = ptr("ING-99999"), ptr("no-unit")
		}, "invalid tradeName manufacturer baseUnit dosageForm route legalClass ingredients.0.code ingredients.0.strengthUnit"},
		{"PRD-03/S4", false, func(d *details) { d.LegalClass = ptr("unknown") }, "invalid legalClass"},
		{"PRD-03/S6", true, func(d *details) { d.LegalClass = nil }, "invalid legalClass"},
		{"PRD-03/S6", true, func(d *details) { d.Kind, d.LegalClass = nil, nil }, "invalid kind"},
		{"PRD-03/S9", false, func(d *details) { d.IngredientsKnown = catalogapi.IngredientsUnknown }, "invalid ingredients"},
		{"PRD-03/S9", false, func(d *details) {
			d.Kind, d.LegalClass, d.IngredientsKnown = ptr("food"), nil, catalogapi.IngredientsNone
		}, "invalid ingredients"},
		{"PRD-03/S9", false, func(d *details) { d.Ingredients = nil }, "invalid ingredients"},
		{"PRD-03/S9", false, func(d *details) { d.IngredientsKnown = "all" }, "invalid ingredientsKnown"},
		{"PRD-03/S9", false, func(d *details) { d.IngredientsKnown, d.Ingredients = catalogapi.IngredientsNone, nil }, "invalid ingredientsKnown"},
		{"PRD-03/S10", false, func(d *details) {
			d.Ingredients = append(d.Ingredients, catalogapi.ProductIngredient{Code: ptr("ING-90003")})
		}, "invalid ingredients.1.code"},
		{"PRD-03/S10", false, one(catalogapi.ProductIngredient{}), "invalid ingredients.0.name"},
		{"PRD-03/S10", false, one(catalogapi.ProductIngredient{Code: ptr("ING-90001"), Strength: ptr("0"), StrengthUnit: ptr("mg")}), "invalid ingredients.0.strength"},
		{"PRD-03/S10", false, one(catalogapi.ProductIngredient{Code: ptr("ING-90001"), Strength: ptr("1e3"), StrengthUnit: ptr("mg")}), "invalid ingredients.0.strength"},
		{"PRD-03/S10", false, one(catalogapi.ProductIngredient{Code: ptr("ING-90001"), Strength: ptr("1")}), "invalid ingredients.0.strengthUnit"},
		{"PRD-03/S10", false, one(catalogapi.ProductIngredient{Code: ptr("ING-90001"), PerAmount: ptr("5"), PerUnit: ptr("mL")}), "invalid ingredients.0.strength"},
		{"PRD-03/S10", false, one(catalogapi.ProductIngredient{Code: ptr("ING-90001\x00")}), "invalid ingredients.0.code"},
		{"PRD-03/S11", false, func(d *details) { d.Kind, d.LegalClass = ptr("tobacco"), nil }, "invalid kind"},
		{"PRD-03/S11", false, func(d *details) { d.Kind, d.LegalClass = ptr("alcohol"), nil }, "invalid kind"},
		{"PRD-03/S16", false, func(d *details) { d.Kind = ptr("food") }, "invalid legalClass"},
	} {
		in := drug()
		c.how(&in)
		if _, err := s.addProduct(t.Context(), pharmacist, c.confirm, in); said(err) != c.want {
			t.Errorf("%s got %s, want %s", c.scenario, said(err), c.want)
		}
	}
	if got := rows(t, d.Owner, "select count(*)::text from catalog.product"); got != "0" {
		t.Errorf("PRD-03/S2 %s were saved", got)
	}
}

func TestWhatCanBeSold(t *testing.T) {
	s, d := setup(t)
	add := func(t *testing.T, s *Service, who db.Actor, confirm bool, d details) int64 { // and sell it in this shop (PRD-01)
		return inShop(t, s, owner, add(t, s, who, confirm, d))
	}
	check := func(scenario string, id int64, want string) {
		t.Helper()
		if got := state(read(t, s, owner, id)); got != want {
			t.Errorf("%s got %s, want %s", scenario, got, want)
		}
	}
	must := func(got string) {
		t.Helper()
		if got != "<nil>" {
			t.Fatal(got)
		}
	}
	kind := func(k string) func(*details) {
		return func(d *details) { d.Kind, d.LegalClass = ptr(k), nil }
	}
	same := func(*details) {}

	check("PRD-03/S3", add(t, s, owner, false, bare(nil)), "[kind_unknown] true")
	check("PRD-03/S8", add(t, s, owner, false, bare(ptr("food"))), "[] true")
	check("PRD-03/S5", add(t, s, owner, false, drug()), "[not_confirmed] true")
	id := add(t, s, owner, false, bare(ptr("drug")))
	check("PRD-03/S4", id, "[legal_class_unknown not_confirmed] true")
	must(change(t, s, owner, id, false, func(d *details) { d.LegalClass = ptr("general") }))
	check("PRD-03/S5", id, "[not_confirmed] true")
	must(change(t, s, pharmacist, id, false, func(d *details) { d.NameTh = ptr("ยาสมมติ") }))
	check("PRD-03/S6", id, "[not_confirmed] true")
	must(change(t, s, pharmacist, id, true, same))
	check("PRD-03/S6", id, "[] false")
	if got := rows(t, d.Owner, fmt.Sprintf("select checked_by || ' ' || (checked_at is not null) || ' ' || kind_by from catalog.product where id = %d", id)); got != "2 true 1" {
		t.Errorf("PRD-03/S6 got %s", got)
	}
	must(change(t, s, owner, id, false, func(d *details) { d.Manufacturer = ptr("Made-up Maker") }))
	check("PRD-03/S7", id, "[] false")

	id = add(t, s, pharmacist, true, drug())
	changeAll(t, s, id, "[] false")
	must(change(t, s, owner, id, false, func(d *details) { d.Kind, d.LegalClass = nil, nil }))
	check("PRD-03/S8", id, "[kind_unknown not_confirmed] true")
	must(change(t, s, owner, id, false, kind("food")))
	check("PRD-03/S8", id, "[not_confirmed] true")
	must(change(t, s, owner, id, false, kind("cosmetic")))
	check("PRD-03/S8", id, "[not_confirmed] true")
	must(change(t, s, pharmacist, id, true, same))
	check("PRD-03/S8", id, "[] false")
	must(change(t, s, owner, id, false, kind("food")))
	check("PRD-03/S8", id, "[] true")
	must(change(t, s, owner, id, false, func(d *details) { d.Kind, d.LegalClass = ptr("drug"), ptr("general") }))
	check("PRD-03/S8", id, "[not_confirmed] true")
	if p := read(t, s, owner, id); !p.needsPharmacist() || read(t, s, owner, add(t, s, owner, false, bare(ptr("food")))).needsPharmacist() {
		t.Error("PRD-03/S8 only the drug needs a pharmacist before it is sold")
	}
}

// changeAll changes a drug that can be sold in each way, without a yes, and has a pharmacist confirm it after each. now is
// how it is before the first.
func changeAll(t *testing.T, s *Service, id int64, now string) {
	t.Helper()
	step := func(what string, who db.Actor, confirm bool, how func(*details), want string) {
		t.Helper()
		if got := change(t, s, who, id, confirm, how); got != "<nil>" {
			t.Fatal(what, got)
		}
		if got := state(read(t, s, owner, id)); got != want {
			t.Errorf("PRD-03/S7 %s: got %s, want %s", what, got, want)
		}
	}
	const waits, unchecked = "[not_confirmed] true", "[] true"
	same := func(*details) {}
	step("maker", owner, false, func(d *details) { d.Manufacturer = ptr("Made-up Other Maker") }, now)
	step("yes", pharmacist, true, func(d *details) { d.DosageForm = ptr("tablet") }, "[] false")
	for what, how := range map[string]func(*details){
		"name": func(d *details) { d.TradeName = "Made-up Renamed" }, "Thai name": func(d *details) { d.NameTh = ptr("ยาสมมติใหม่") }, "generic": func(d *details) { d.GenericName = ptr("Made-up A " + d.TradeName) },
		"registration": func(d *details) { d.RegistrationNo = ptr("MADE-UP 1") }, "form": func(d *details) { d.DosageForm = nil }, "route": func(d *details) { d.Route = ptr("rectal") }, "kit": func(d *details) { d.IsKit = !d.IsKit },
	} {
		step(what, owner, false, how, unchecked)
		step("a pharmacist who does not confirm", pharmacist, false, func(d *details) { d.NameTh = ptr("ยาสมมติ " + what) }, unchecked)
		step("yes", pharmacist, true, same, "[] false")
	}
	for what, how := range map[string]func(*details){
		"class": func(d *details) { d.LegalClass = ptr("special") }, "strength": func(d *details) { d.StrengthText = ptr("7 mg") }, "unit": func(d *details) { d.BaseUnit = "ซอง" },
		"partial": func(d *details) { d.IngredientsKnown = catalogapi.IngredientsPartial }, "amount": func(d *details) { d.Ingredients[0].Strength = ptr("2") },
		"another": func(d *details) {
			d.Ingredients = append(d.Ingredients, catalogapi.ProductIngredient{Code: ptr("ING-90002")})
		},
	} {
		before := read(t, s, owner, id).details
		step(what, owner, false, how, waits)
		step(what+" and the maker", owner, false, func(d *details) { d.Manufacturer = ptr("Made-up " + what) }, waits)
		step(what+" back again", owner, false, func(d *details) { *d = before }, waits)
		step("yes", pharmacist, true, same, "[] false")
	}
}

func TestNamedLikeADrug(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, `insert into drugref.ingredient_alias (alias, ingredient_id, kind) select 'made-up salt', id, 'salt' from drugref.ingredient where code = 'ING-90001';
		insert into drugref.ingredient (code, name_en, name_th) values ('ING-90004', 'Made-up Vitamin', 'วิตามินสมมติ');
		insert into drugref.drug_registration (registration_no, trade_name, name_th, status, has_detail, release_id)
			select 'MADE-UP 9', 'Made-up  Brand', 'ยี่ห้อสมมติ', 'active', false, min(id) from drugref.release;
		insert into drugref.item (code, kind, level) values ('MADE-UP-9', 'drug', 'product'), ('MADE-UP-10', 'food', 'product');
		insert into drugref.item_revision (item_id, level, no, release_id, trade_name, name_th, generic_name)
			select i.id, 'product', 1, (select min(id) from drugref.release), 'Made-up Item ' || i.kind, 'รายการสมมติ ' || i.kind, 'Made-up Generic ' || i.kind
			from drugref.item i where i.code in ('MADE-UP-9', 'MADE-UP-10')`)
	add := func(t *testing.T, s *Service, who db.Actor, confirm bool, d details) int64 { // and sell it in this shop (PRD-01)
		return inShop(t, s, owner, add(t, s, who, confirm, d))
	}
	const blocked, free = "[named_like_drug] true", "[] true"
	food := func(name string, th *string) details {
		in := bare(ptr("food"))
		in.TradeName, in.NameTh = name, th
		return in
	}
	for _, c := range []struct {
		name string
		th   *string
		want string
	}{
		{"MADE-UP brand", nil, blocked},
		{"Made-up Thing", ptr("ยี่ห้อสมมติ"), blocked},
		{"made-up item drug", nil, blocked},
		{"Made-up Thing", ptr("รายการสมมติ drug"), blocked},
		{"Made-up Generic drug", nil, blocked},
		{"Made-up product a", nil, blocked},
		{"Made-up Salt", nil, blocked},
		{"made-up  vitamin", nil, blocked},
		{"Made-up Thing", ptr("วิตามินสมมติ"), blocked},
		{"Made-up Thing", ptr("ของสมมติ"), free},
		{"Made-up Item food", nil, free},
		{"Made-up Vitamin Drink", nil, free},
	} {
		if got := state(read(t, s, owner, add(t, s, owner, false, food(c.name, c.th)))); got != c.want {
			t.Errorf("PRD-03/S17 %s: got %s, want %s", c.name, got, c.want)
		}
	}

	id := add(t, s, owner, false, food("Made-up Thing", nil))
	for _, step := range []struct {
		who     db.Actor
		confirm bool
		how     func(*details)
		want    string
	}{
		{owner, false, func(d *details) { d.TradeName = "Made-up Brand" }, blocked},
		{owner, false, func(d *details) { d.Kind = ptr("supplement") }, blocked},
		{owner, false, func(d *details) { d.Kind = nil }, "[kind_unknown] true"},
		{owner, false, func(d *details) { d.Kind = ptr("food") }, blocked},
		{pharmacist, true, func(*details) {}, "[] false"},
		{owner, false, func(d *details) { d.Manufacturer = ptr("Made-up Maker") }, "[] false"},
		{owner, false, func(d *details) { d.BaseUnit = "กล่อง" }, blocked},
		{owner, false, func(d *details) { d.TradeName = "Made-up Thing" }, free},
	} {
		if got := change(t, s, step.who, id, step.confirm, step.how); got != "<nil>" {
			t.Fatal(got)
		}
		if got := state(read(t, s, owner, id)); got != step.want {
			t.Errorf("PRD-03/S17 got %s, want %s", got, step.want)
		}
	}
}

func TestConfirmOnlyWhatWasSeen(t *testing.T) {
	s, _ := setup(t)
	yes := func(id int64, how func(*details), want string) {
		t.Helper()
		if got := change(t, s, pharmacist, id, true, how); got != "<nil>" {
			t.Fatal(got)
		}
		if got := state(read(t, s, owner, id)); got != want {
			t.Errorf("PRD-03/S31 got %s, want %s", got, want)
		}
	}
	const waits, done = "[named_like_drug] true", "[] false"
	same := func(*details) {}
	id := inShop(t, s, owner, add(t, s, pharmacist, true, named("Made-up Product A")))
	if got := state(read(t, s, owner, id)); got != waits {
		t.Errorf("PRD-03/S31 added and confirmed at once: %s", got)
	}
	yes(id, func(d *details) { d.Kind = ptr("supplement") }, waits)
	yes(id, func(d *details) { d.TradeName = "Made-up Product B" }, waits)
	yes(id, func(d *details) { d.BaseUnit = "ซอง" }, done) // the warning was there, and the name is the same
	yes(id, func(d *details) { d.BaseUnit = "กล่อง" }, done)
	yes(id, func(d *details) { d.RegistrationNo = ptr("MADE-UP 9") }, waits)
	yes(id, same, done)

	id = inShop(t, s, owner, add(t, s, pharmacist, true, named("Made-up Thing")))
	if got := state(read(t, s, owner, id)); got != done {
		t.Errorf("PRD-03/S31 nothing like a drug: %s", got)
	}
	yes(id, func(d *details) { d.GenericName = ptr("Made-up Product A") }, waits)
	yes(id, same, done)

	noKind := named("Made-up Product A")
	noKind.Kind = nil
	id = inShop(t, s, owner, add(t, s, owner, false, noKind))
	yes(id, func(d *details) { d.Kind = ptr("food") }, waits) // its first kind
	yes(id, same, done)

	id = inShop(t, s, owner, add(t, s, pharmacist, true, drug()))
	yes(id, func(d *details) { d.Kind, d.LegalClass, d.TradeName = ptr("food"), nil, "Made-up Product A" }, "[not_confirmed named_like_drug] true")
	yes(id, same, done)
}

func TestThaiTradeNameOfACopyStays(t *testing.T) {
	s, d := setup(t)
	id := add(t, s, owner, false, drug())
	exec(t, d.Owner, "update catalog.product set trade_name = 'ยาสมมติ'") // as a copy of an item may have it
	if got := change(t, s, pharmacist, id, true, func(*details) {}); got != "<nil>" {
		t.Errorf("PRD-03/S2 not changed: %s", got)
	}
	if got := change(t, s, pharmacist, id, true, func(d *details) { d.TradeName = "ยาสมมติ สอง" }); got != "invalid tradeName" {
		t.Errorf("PRD-03/S2 another one: %s", got)
	}
}

// The guard let the request in, and the right goes before it saves.
func TestRightGoneBeforeSaving(t *testing.T) {
	s, d := setup(t)
	id := add(t, s, owner, false, drug())
	exec(t, d.Owner, `insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 2, 'classify-drugs', false), (1, 1, 'edit-products', false)`)
	kit := func(d *details) { d.IsKit = true }
	_, added := s.addProduct(t.Context(), owner, false, drug())
	_, confirmed := s.addProduct(t.Context(), pharmacist, true, drug())
	for what, got := range map[string]string{"add": said(added), "add and confirm": said(confirmed), "change": change(t, s, owner, id, false, kit), "confirm": change(t, s, pharmacist, id, true, kit)} {
		if got != "forbidden" {
			t.Errorf("PRD-03/S18 %s: %s", what, got)
		}
	}
	if got := change(t, s, pharmacist, id, false, kit); got != "<nil>" {
		t.Errorf("PRD-03/S18 with the right that is left: %s", got)
	}
}

func TestTwoSaveOneProduct(t *testing.T) {
	s, d := setup(t)
	id := add(t, s, owner, false, drug())
	first := read(t, s, owner, id)
	second := first
	first.details.NameTh, second.details.NameTh = ptr("สมมติ หนึ่ง"), ptr("สมมติ สอง")
	save := func(p product) string {
		return said(s.changeProduct(context.WithoutCancel(t.Context()), owner, id, p.version, false, p.details))
	}
	if a, b, again := save(first), save(second), save(first); a != "<nil>" || b != "changed" || again != "<nil>" {
		t.Errorf("PRD-03/S12 got %s, %s and %s", a, b, again)
	}
	const entries = "select count(*)::text from platform.audit_log where action like 'product.%'"
	before := rows(t, d.Owner, entries)
	if got := change(t, s, owner, id, false, func(*details) {}); got != "<nil>" || rows(t, d.Owner, entries) != before || read(t, s, owner, id).version != 2 {
		t.Errorf("PRD-03/S12 nothing changed: %s, version %d", got, read(t, s, owner, id).version)
	}

	var both sync.WaitGroup
	got, now := make([]string, 2), read(t, s, owner, id)
	for i := range got {
		p := now
		p.details.NameTh = ptr(fmt.Sprint("สมมติ พร้อมกัน ", i))
		both.Go(func() { got[i] = save(p) })
	}
	both.Wait()
	if got := strings.Join(got, " "); got != "<nil> changed" && got != "changed <nil>" {
		t.Errorf("PRD-03/S12 at the same time: %s", got)
	}
}

func TestWhoSharesProducts(t *testing.T) {
	s, d := setup(t)
	id := add(t, s, owner, false, drug())
	if got := change(t, s, branch, id, false, func(d *details) { d.NameTh = ptr("ยาสมมติ") }); got != "<nil>" {
		t.Errorf("PRD-03/S14 another legal entity: %s", got)
	}
	_, err := s.product(t.Context(), stranger, id)
	if saved := s.changeProduct(t.Context(), stranger, id, 2, false, drug()); said(err) != "not_found" || said(saved) != "not_found" {
		t.Errorf("PRD-03/S14 another group: %s and %s", said(err), said(saved))
	}
	for _, table := range []string{"product", "product_ingredient", "product_unit"} {
		err := db.New(d.App).Write(t.Context(), stranger, func(ctx context.Context, tx *db.Tx) error {
			var n int
			if err := tx.QueryRow(ctx, "select count(*) from catalog."+table).Scan(&n); err != nil || n != 0 {
				t.Errorf("PRD-03/S14 another group sees %d of %s: %v", n, table, err)
			}
			return nil
		})
		if err != nil {
			t.Error(err)
		}
	}
}

func TestProductLeavesTraces(t *testing.T) {
	s, d := setup(t)
	id := add(t, s, owner, false, drug())
	for _, confirm := range []bool{false, true} {
		if got := change(t, s, pharmacist, id, confirm, func(d *details) {
			if !confirm {
				d.LegalClass = ptr("special")
			}
		}); got != "<nil>" {
			t.Fatal(got)
		}
	}
	const entries = `select staff_id || ' ' || action || ' ' || entity || ' ' || coalesce(before ->> 'legal_class', '-') || ' ' || coalesce(after ->> 'legal_class', '-') || ' ' || coalesce(after ->> 'checked_by', '-')
		from platform.audit_log where entity like 'catalog.%' order by id`
	want := `1 product.added catalog.product - dangerous -
1 product.added catalog.product_ingredient - - -
1 product.added catalog.product_unit - - -
2 product.changed catalog.product dangerous special -
2 product.checked catalog.product - - 2`
	if got := rows(t, d.Owner, entries); got != want {
		t.Errorf("PRD-03/S15 got\n%s\nwant\n%s", got, want)
	}
}

func TestDatabaseKeepsProductsWhole(t *testing.T) {
	s, d := setup(t)
	id := inShop(t, s, owner, add(t, s, pharmacist, true, drug()))
	for change, want := range map[string]string{
		"update catalog.product set kind = 'tobacco', legal_class = null":                               "product_kind_known",
		"update catalog.product set kind = 'food'":                                                      "product_class_of_drug",
		"update catalog.product set kind = null":                                                        "product_",
		"update catalog.product set legal_class = 'unknown'":                                            "product_class_is_one",
		"update catalog.product set legal_class = null":                                                 "product_checked_what",
		"update catalog.product set checked_by = null":                                                  "product_checked_by_one",
		"update catalog.product set has_ingredient = false, ingredients_complete = false":               "product_drug_has_ingredient",
		"update catalog.product set has_ingredient = null":                                              "product_complete",
		"update catalog.product set was_drug = true":                                                    "product_was_drug",
		"update catalog.product set named_like_drug = true":                                             "product_named_like_drug",
		"update catalog.product set needs_pharmacist = true":                                            "product_needs_pharmacist",
		"update catalog.product set legal_class = null, checked_by = null, checked_at = null":           "product_needs_class",
		"update catalog.product set seen_release_id = (select min(id) from drugref.release)":            "product_copied_whole",
		"insert into catalog.product_unit (product_id, name, factor, is_base) values (1, 'x', 1, true)": "product_one_base_unit",
		"insert into catalog.product_unit (product_id, name, factor, is_base) values (1, 'x', 2, true)": "product_unit_base_is_one",
		"insert into catalog.product (organization_id, trade_name) values (2, 'Made-up')":               "row-level security",
		"delete from catalog.product":                                                                   "permission denied",
		"update catalog.product_unit set factor = 2":                                                    "permission denied",
		"update catalog.product_ingredient set strength = 5":                                            "permission denied",
	} {
		err := db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, change)
			return err
		})
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("PRD-03/S16 PRD-03/S11 %s: got %v, want %s", change, err, want)
		}
	}
	if got := state(read(t, s, owner, id)); got != "[] false" {
		t.Errorf("PRD-03/S16 it became %s", got)
	}
}

func TestChoicesOfTheForm(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, "insert into drugref.dosage_form (code, name_th, route, area) values ('made_up', 'รูปแบบสมมติ', 'oral', 'systemic')")
	c, err := s.choices(t.Context(), owner)
	if err != nil {
		t.Fatal(err)
	}
	named := func(all []catalogapi.ProductChoice, code string) string {
		for _, one := range all {
			if one.Code == code && one.NameTh != nil {
				return *one.NameTh
			} else if one.Code == code {
				return "null"
			}
		}
		return "none"
	}
	got := []string{named(c.DosageForms, "made_up"), named(c.LegalClasses, "special"), named(c.LegalClasses, "unknown"), named(c.StrengthUnits, "mg"), named(c.Routes, "oral")}
	if want := []string{"รูปแบบสมมติ", "ประเภทสมมติ 3", "none", "null", "null"}; !reflect.DeepEqual(got, want) {
		t.Errorf("PRD-03/S19 got %q, want %q", got, want)
	}
	if len(c.Routes) != len(routes) {
		t.Errorf("PRD-03/S19 %d routes, want %d", len(c.Routes), len(routes))
	}
}

func TestFindIngredients(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, `update drugref.ingredient set name_th = 'ตัวยาสมมติ เอ' where code = 'ING-90001';
		insert into drugref.ingredient (code, name_en) values ('ING-90004', 'Zz Made-up Product 5%');
		insert into drugref.ingredient_alias (alias, ingredient_id, kind) select 'made-up salt of b', i.id, 'salt' from drugref.ingredient i where i.code = 'ING-90002';
		insert into drugref.ingredient (code, name_en) select 'ING-91' || lpad(n::text, 3, '0'), 'Many of these ' || lpad(n::text, 2, '0') from generate_series(1, 21) n`)
	for typed, want := range map[string]string{
		"product a":           "ING-90001 <nil>",
		" MADE-UP  product b": "ING-90002 <nil>",
		"สมมติ เอ":            "ING-90001 <nil>",
		"salt of":             "ING-90002 made-up salt of b",
		"product c":           "ING-90001 Made-up Product C",
		"made-up product":     "ING-90001 <nil>, ING-90002 <nil>, ING-90004 <nil>",
		"5%":                  "ING-90004 <nil>",
		"product%":            "",
		"-":                   "invalid q",
	} {
		found, err := s.findIngredients(t.Context(), owner, typed)
		var all []string
		for _, i := range found.Ingredients {
			as := "<nil>"
			if i.FoundAs != nil {
				as = *i.FoundAs
			}
			all = append(all, i.Code+" "+as)
		}
		got := strings.Join(all, ", ")
		if err != nil {
			got = said(err)
		}
		if got != want || found.HasMore {
			t.Errorf("PRD-03/S20 %q finds %q %v, want %q", typed, got, found.HasMore, want)
		}
	}
	if found, err := s.findIngredients(t.Context(), owner, "many of"); err != nil || len(found.Ingredients) != 20 || !found.HasMore || found.Ingredients[0].Code != "ING-91001" {
		t.Errorf("PRD-03/S20 many: %d %v %v", len(found.Ingredients), found.HasMore, err)
	}
}

func TestWhoConfirmed(t *testing.T) {
	s, _ := setup(t)
	id := add(t, s, pharmacist, true, drug())
	if by := read(t, s, branch, id).checkedBy; by == nil || *by != "สมมติ เภสัช" {
		t.Errorf("PRD-03/S21 confirmed by %v", by)
	}
	if got := change(t, s, owner, id, false, func(d *details) { d.TradeName = "Made-up Other" }); got != "<nil>" {
		t.Fatal(got)
	}
	if by := read(t, s, owner, id).checkedBy; by != nil {
		t.Errorf("PRD-03/S21 still confirmed by %s", *by)
	}
}
