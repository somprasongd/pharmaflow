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

func TestWhatACountIsMadeWithIsConfirmed(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, cough)
	const all, some = catalogapi.IngredientsComplete, catalogapi.IngredientsPartial
	food := bare(ptr("food"))
	food.DosageForm, food.IngredientsKnown, food.Ingredients = ptr("tablet"), some, syrup("", some, "ING-00221").Ingredients
	for what, c := range map[string]struct {
		in    details
		waits bool
	}{
		"has it": {syrup("dangerous", all, "ING-90001", "ING-00221"), true}, "has what was merged into it": {syrup("dangerous", all, "ING-90004"), true},
		"not all is known": {syrup("dangerous", some, "ING-90001"), true}, "nothing is known": {syrup("dangerous", catalogapi.IngredientsUnknown), true}, "not in the register": {syrup("dangerous", all, "ING-90001", ""), true},
		"dangerous without it": {syrup("dangerous", all, "ING-90001"), false}, "general": {syrup("general", all, "ING-00221"), false}, "special": {syrup("special", all, "ING-00221"), false}, "not a drug": {food, false},
	} {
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
