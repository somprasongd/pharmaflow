package catalog

import (
	"fmt"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Beside those of people: dextromethorphan, and something made up that was merged into it.
const cough = `insert into drugref.ingredient (code, name_en) values ('ING-00221', 'Dextromethorphan');
	insert into drugref.ingredient (code, name_en, merged_into_id, merged_release_id) select 'ING-90004', 'Made-up Product D', id, (select min(id) from drugref.release) from drugref.ingredient where code = 'ING-00221'`

func bottle(ml int32) func(*details) { return func(d *details) { d.BottleMl = &ml } }

func TestBottleOfAProduct(t *testing.T) {
	s, d := setup(t)
	in := bare(ptr("food"))
	bottle(5000)(&in)
	id := add(t, s, owner, false, in)
	stale := read(t, s, owner, id)
	if got := stale.details.BottleMl; got == nil || *got != 5000 {
		t.Error("PRD-01/S120 5000 becomes", got)
	}
	if got := read(t, s, owner, add(t, s, owner, false, bare(nil))).details.BottleMl; got != nil {
		t.Error("PRD-01/S120 PRD-01/S121 not said, and it is", *got)
	}
	for _, ml := range []int32{0, 5001, -60} {
		if got := change(t, s, owner, id, false, bottle(ml)); got != "invalid bottleMl" {
			t.Errorf("PRD-01/S120 %d: %s", ml, got)
		}
		if _, err := d.Owner.Exec(t.Context(), "update catalog.product set bottle_ml = $1", ml); err == nil || !strings.Contains(err.Error(), "product_bottle_ml_known") {
			t.Errorf("PRD-01/S120 the database takes %d: %v", ml, err)
		}
	}
	for _, how := range []func(*details){bottle(1), func(d *details) { d.BottleMl = nil }} {
		if got := change(t, s, owner, id, false, how); got != "<nil>" {
			t.Fatal("PRD-01/S120", got)
		}
	}
	bottle(60)(&stale.details)
	if got := said(s.changeProduct(t.Context(), owner, id, stale.version, false, stale.details)); got != "changed" || read(t, s, owner, id).details.BottleMl != nil {
		t.Error("PRD-01/S120 somebody else was first:", got)
	}
	const traces = `select coalesce(before ->> 'bottle_ml', '-') || ' ' || coalesce(after ->> 'bottle_ml', '-') from platform.audit_log where entity = 'catalog.product' and coalesce(before, after) ? 'bottle_ml' order by id`
	if got := rows(t, d.Owner, traces); !strings.Contains(got, "- 5000\n") || !strings.HasSuffix(got, "5000 1\n1 -") {
		t.Errorf("PRD-01/S120 in the audit log: %s", got)
	}
}

func TestNobodyGuessesABottle(t *testing.T) {
	s, d, item := setupItems(t)
	exec(t, d.Owner, "update drugref.item_revision set trade_name = 'Made-up Syrup 60 ml', strength_text = '15 mg/5 ml, 60 มล.' where trade_name = 'Made-up Part'")
	if got, there := copied(t, s, owner, true, nil, item("PART")); got != "added" {
		t.Fatal("PRD-01/S121", got)
	} else if p := read(t, s, owner, there[0]); p.details.TradeName != "Made-up Syrup 60 ml" || p.details.BottleMl != nil {
		t.Errorf("PRD-01/S121 %+v", p.details)
	}
}

// syrup is a made-up drug with these ingredients, of which nobody knows more when it is partial.
func syrup(class string, known catalogapi.IngredientsKnown, codes ...string) details {
	d := details{Kind: ptr("drug"), LegalClass: &class, TradeName: "Made-up Syrup", BaseUnit: "ขวด", DosageForm: ptr("tablet"), IngredientsKnown: known}
	for _, code := range codes {
		one := catalogapi.ProductIngredient{Code: &code}
		if code == "" {
			one = catalogapi.ProductIngredient{Name: ptr("Made-up outside")}
		}
		d.Ingredients = append(d.Ingredients, one)
	}
	return d
}

type counted26 struct {
	in    details
	waits bool // when somebody else than a pharmacist says how it is counted
}

// toCount is what may be limited, and what is not. All of it needs what cough adds.
func toCount() map[string]counted26 {
	const all, some = catalogapi.IngredientsComplete, catalogapi.IngredientsPartial
	food := bare(ptr("food"))
	food.DosageForm, food.IngredientsKnown, food.Ingredients = ptr("tablet"), some, syrup("", some, "ING-00221").Ingredients
	return map[string]counted26{
		"has it": {syrup("dangerous", all, "ING-90001", "ING-00221"), true}, "has what was merged into it": {syrup("dangerous", all, "ING-90004"), true},
		"not all is known": {syrup("dangerous", some, "ING-90001"), true}, "nothing is known": {syrup("dangerous", catalogapi.IngredientsUnknown), true}, "not in the register": {syrup("dangerous", all, "ING-90001", ""), true},
		"dangerous without it": {syrup("dangerous", all, "ING-90001"), false}, "general": {syrup("general", all, "ING-00221"), false}, "special": {syrup("special", all, "ING-00221"), false}, "not a drug": {food, false},
	}
}

func TestWhatACountIsMadeWithIsConfirmed(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, cough)
	for what, c := range toCount() {
		scenario, after := "PRD-01/S123", "[] true"
		if c.waits {
			scenario, after = "PRD-01/S122", "[not_confirmed] true"
		}
		id := inShop(t, s, owner, add(t, s, pharmacist, true, c.in))
		step := func(doing string, who db.Actor, confirm bool, how func(*details), want string) {
			t.Helper()
			if got := change(t, s, who, id, confirm, how); got != "<nil>" {
				t.Fatal(scenario, what, doing, got)
			}
			if got := state(read(t, s, owner, id)); got != want {
				t.Errorf("%s %s, %s: got %s, want %s", scenario, what, doing, got, want)
			}
		}
		step("another bottle", owner, false, bottle(60), after)
		step("back again", owner, false, func(d *details) { d.BottleMl = nil }, after)
		step("a pharmacist changes and confirms", pharmacist, true, bottle(120), "[] false")
		step("another form", owner, false, func(d *details) { d.DosageForm = nil }, after)
		step("a pharmacist confirms", pharmacist, true, func(*details) {}, "[] false")
		step("something else", owner, false, func(d *details) { d.NameTh = ptr("ยาสมมติ") }, "[] true")
	}
	if limited, err := s.mayBeLimited(t.Context(), nil, details{Kind: ptr("drug"), IngredientsKnown: catalogapi.IngredientsUnknown}); err != nil || !limited {
		t.Error("PRD-01/S122 without a class", limited, err)
	}
}

func TestWhoSaysHowManyAUnitHolds(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, cough)
	exec(t, d.Owner, "insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัชอีกคน', 'MADE-UP-5'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist')")
	for what, c := range toCount() {
		scenario, after, free, checked := "PRD-01/S129", "[] true", "[] true", "[] false"
		if c.waits {
			scenario, after = "PRD-01/S127", "[not_confirmed] true"
		} else if !isDrug(c.in) {
			after, free = checked, checked // a pharmacist confirms no units of these
		}
		id := inShop(t, s, owner, add(t, s, pharmacist, true, c.in))
		step := func(doing, got, want string) {
			t.Helper()
			if now := state(read(t, s, owner, id)); got != "<nil>" || now != want {
				t.Errorf("%s %s, %s: %s, and it is %s, want %s", scenario, what, doing, got, now, want)
			}
		}
		unit := func(who db.Actor, unit int64, name string, factor int32) (int64, string) {
			t.Helper()
			return saveUnit(t, s, who, id, unit, name, factor)
		}
		confirm := func() {
			t.Helper()
			step("a pharmacist confirms", change(t, s, pharmacist, id, true, func(*details) {}), checked)
		}
		pack, got := unit(pharmacist, 0, "แพ็ก", 3)
		step("a pharmacist adds one", got, checked)
		pack, got = unit(pharmacist, pack, "แพ็ก", 4)
		step("a pharmacist changes the factor", got, checked)
		_, got = unit(owner, pack, "แพ็ก", 4)
		step("sent again", got, checked)
		_, got = unit(pharmacist, pack, "ซอง", 4)
		step("a pharmacist changes the name", got, checked)
		_, got = unit(owner, pack, "ห่อ", 4)
		step("somebody else changes the name", got, after)
		_, got = unit(owner, pack, "ซอง", 4)
		step("and the name back", got, after)
		confirm()
		scan(t, s, id, pack, fmt.Sprintf("20000000000%d%d", id, (18-3*id%10)%10))
		step("a barcode", "<nil>", checked)
		box, got := unit(owner, 0, "ลัง", 12)
		step("somebody else adds one", got, after)
		step("and retires it", retire(t, s, owner, id, box), after)
		pack, got = unit(pharmacist, pack, "ห่อ", 5)
		step("a pharmacist changes another", got, after)
		confirm()
		pack, got = unit(owner, pack, "ห่อ", 6)
		step("somebody else changes the factor", got, after)
		_, got = unit(owner, pack, "ห่อ", 5)
		step("and back", got, after)
		confirm()
		_, got = unit(db.Actor{Shop: 1, Staff: 5}, 0, "ลัง", 24)
		step("another pharmacist adds one", got, free)
	}
}

func TestWhoTypesTheBaseUnitOfACopy(t *testing.T) {
	s, d, item := setupItems(t)
	exec(t, d.Owner, madeUpClasses)
	exec(t, d.Owner, `update drugref.item_revision set ingredients_complete = false where trade_name in ('Classed B', 'Classed D', 'Classed F', 'Classed G')`)
	exec(t, d.Owner, cough+`; update drugref.drug_registration set legal_class = 'dangerous' where registration_no = 'CLASS E';
		update drugref.item_ingredient set ingredient_id = (select id from drugref.ingredient where code = 'ING-00221') where item_revision_id = (select current_revision_id from drugref.item where code = 'CLASS E')`)
	unit := ptr("ขวด")
	for _, one := range []struct {
		scenario, code string
		who            db.Actor
		want           string
	}{
		{"PRD-01/S128 may be limited", "CLASS D", owner, "[not_confirmed] true"}, {"PRD-01/S128 all is known, and it is limited", "CLASS E", owner, "[not_confirmed] true"},
		{"PRD-01/S128 a pharmacist types it", "CLASS F", pharmacist, "[] true"},
		{"PRD-01/S129 dangerous, and not limited", "CLASS A", owner, "[] true"}, {"PRD-01/S129 special", "CLASS B", owner, "[] true"}, {"PRD-01/S129 general", "CLASS G", owner, "[] true"},
	} {
		if got, ids := copied(t, s, one.who, true, unit, item(one.code)); got != "added" || state(read(t, s, owner, ids[0])) != one.want {
			t.Errorf("%s: %s, want %s, got %s", one.scenario, got, one.want, state(read(t, s, owner, ids[0])))
		}
	}
	exec(t, d.Owner, "insert into drugref.item_unit (item_id, name, factor, is_base) select id, 'เม็ด', 1, true from drugref.item where code = 'CLASS D'")
	if got, ids := copied(t, s, stranger, true, nil, item("CLASS D")); got != "added" || state(read(t, s, stranger, ids[0])) != "[] true" {
		t.Errorf("PRD-01/S128 the central data says it: %s", got)
	}
}

func TestLimitedAsAtTheTerminal(t *testing.T) {
	code, err := os.ReadFile("../../../packages/rules/src/gates/law.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	var there []string
	for _, one := range regexp.MustCompile(`\{ id: (\d+), nameEn: '(\w+)' \}`).FindAllSubmatch(code, -1) {
		if name := string(one[2]); name != "Tramadol" && name != "Warfarin" { // they have gates of their own
			there = append(there, fmt.Sprintf("ING-%05s", one[1]))
		}
	}
	slices.Sort(there)
	if here := slices.Sorted(slices.Values(limited)); len(there) != 10 || !reflect.DeepEqual(here, there) {
		t.Errorf("PRD-01/S123 here %v, at the terminal %v", here, there)
	}
}
