package catalog

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func keep(s *Service, t *testing.T, who db.Actor, id int64, version int32, place *string, reorder *int32) string {
	t.Helper()
	p, _ := s.product(t.Context(), who, id) // the form that they see
	return said(s.saveInShop(t.Context(), who, id, catalogapi.ProductInShopSave{Version: version, BaseUnit: p.details.BaseUnit, StoragePlace: place, ReorderPoint: reorder}))
}

// inShop begins to sell a product in the shop of who.
func inShop(t *testing.T, s *Service, who db.Actor, id int64) int64 {
	t.Helper()
	if got := keep(s, t, who, id, 0, nil, nil); got != "<nil>" {
		t.Fatal(got)
	}
	return id
}

func suspend(s *Service, t *testing.T, who db.Actor, id int64, version int32, yes bool, reason string) string {
	t.Helper()
	return said(s.suspend(t.Context(), who, id, catalogapi.ProductSuspend{Version: version, Suspend: yes, Reason: reason}))
}

func named(name string) details {
	d := bare(ptr("food"))
	d.TradeName = name
	return d
}

// found is the English names on the first page, or the refusal.
func found(t *testing.T, s *Service, who db.Actor, p catalogapi.ListProductsParams) string {
	t.Helper()
	page, err := s.products(t.Context(), who, p)
	if err != nil {
		return said(err)
	}
	names := []string{}
	for _, one := range page.Products {
		names = append(names, one.TradeName)
	}
	return strings.Join(names, ", ")
}

func q(typed string) catalogapi.ListProductsParams { return catalogapi.ListProductsParams{Q: &typed} }

func status(one catalogapi.ProductStatus) catalogapi.ListProductsParams {
	return catalogapi.ListProductsParams{Status: &one}
}

func TestSearchProducts(t *testing.T) {
	s, _ := setup(t)
	a := drug()
	a.TradeName, a.NameTh, a.GenericName = "Zed Made-up 50% Tab", ptr("ยาน้ำสมมติเม็ดฟ้า"), ptr("Pretend Base")
	a.Ingredients = append(a.Ingredients, catalogapi.ProductIngredient{Name: ptr("Madeup-Extract")})
	inShop(t, s, owner, add(t, s, owner, false, a))
	inShop(t, s, owner, add(t, s, owner, false, named("Another Zed 500")))
	for typed, want := range map[string]string{
		"EXTRACT": "Zed Made-up 50% Tab", "product a": "Zed Made-up 50% Tab", "tend b": "Zed Made-up 50% Tab", "สมมติ": "Zed Made-up 50% Tab", "ฟ้า zed extr": "Zed Made-up 50% Tab",
		"น้ํา": "Zed Made-up 50% Tab", // typed in another way, and looks the same
		"zed":  "Zed Made-up 50% Tab, Another Zed 500", " ": "Another Zed 500, Zed Made-up 50% Tab", "zed nothing": "",
		"0% t": "Zed Made-up 50% Tab", "50%": "Zed Made-up 50% Tab", "5_0": "", `5\0`: "",
		"%": "invalid q", "-": "invalid q", " – ": "invalid q", strings.Repeat("a", 101): "invalid q", strings.Repeat("a ", 11): "invalid q",
	} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S1 PRD-01/S2 PRD-01/S6 %q finds %q, want %q", typed, got, want)
		}
	}
}

// strong is a made-up product. No strength: nobody knows it.
func strong(name, strength string) details {
	d := named(name)
	if strength != "" {
		d.StrengthText = &strength
	}
	return d
}

func TestSearchByStrength(t *testing.T) {
	s, d, item := setupItems(t)
	exec(t, d.Owner, `insert into drugref.item (code, kind, level) values ('SYRUP', 'drug', 'product');
		insert into drugref.item_revision (item_id, level, no, release_id, trade_name, strength_text) select id, 'product', 1, 1, 'Copied Zed', '250 mg/5 mL' from drugref.item where code = 'SYRUP';
		update drugref.item i set current_revision_id = r.id from drugref.item_revision r where r.item_id = i.id and i.code = 'SYRUP'`)
	if got, _ := copied(t, s, owner, true, ptr("ขวด"), item("SYRUP")); got != "added" {
		t.Fatal(got)
	}
	for name, strength := range map[string]string{"Zed": "500 mg", "Big Zed": "1,000 mg", "Qed Cream": "0.5 %", "Zed Mini": "1.5 mg", "Pair Zed": "500 mg + 125 mg", "Zed Drops": "10 mcg/mL", "Slash Zed": "875/125 mg"} {
		inShop(t, s, owner, add(t, s, owner, false, strong(name, strength)))
	}
	add(t, s, owner, false, strong("Waiting Zed", "500 mg"))
	for want, all := range map[string][]string{
		"Zed, Pair Zed": {"zed 500mg", "zed 500 mg", "ZED 500 MG", "zed 500", "zed 500 m", "zed 500 mg.", "500 mg zed", "500mg  zed"},
		"Pair Zed, Zed": {"500 mg", "500mg"},
		"Pair Zed":      {"zed 500 mg + 125 mg", "zed 500/125 mg", "zed 500 mg/125 mg", "pair 125 mg", "pair 500 mg 125 mg"},
		"Slash Zed":     {"zed 875 mg", "zed 125 mg 875 mg", "zed 875/125 mg", "zed 875 mg + 125 mg", "zed 875 mg/125 mg", "zed 875+125mg"},
		"Copied Zed":    {"zed 250 mg/5 ml", "zed 250mg/5ml", "zed 250 mg / 5 ML", "zed 250 mg/", "copied 5 ml", "copied 250"},
		"Qed Cream":     {"qed 0.5 %", "qed 0.5%", "qed .5%", "qed 0.50 %", "qed 0.5% w/w", "qed 0.5 % w/"},
		"Zed Mini":      {"zed 1.5 mg", "zed 1.5mg"},
		"Big Zed":       {"zed 1000 mg", "zed 1,000mg"},
		"Zed Drops":     {"zed 10 mcg/ml", "zed 10mcg/1 ml"},
		"":              {"zed 5 mg", "zed 50 mg", "zed 00 mg", "zed 500 mcg", "zed 0.5 mg", "qed 1 %", "zed 250 mg/15 ml", "other 500 mg"},
	} {
		for _, typed := range all {
			if got := found(t, s, owner, q(typed)); got != want {
				t.Errorf("PRD-01/S36 %q finds %q, want %q", typed, got, want)
			}
		}
	}
	waiting := status(catalogapi.StatusNotInShop)
	waiting.Q = ptr("zed 500mg")
	if got := found(t, s, owner, waiting); got != "Waiting Zed" {
		t.Errorf("PRD-01/S36 not in this shop: %q", got)
	}
	inShop(t, s, owner, add(t, s, owner, false, strong("Zed Unknown", "")))
	for typed, want := range map[string]string{"zed unk": "Zed Unknown", "zed": "Zed, Zed Drops, Zed Mini, Zed Unknown, Big Zed, Copied Zed, Pair Zed, Slash Zed"} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S38 %q finds %q, want %q", typed, got, want)
		}
	}
}

func TestWhatTheScreenShowsIsFound(t *testing.T) {
	s, _ := setup(t)
	all := strings.Split("500 mg|100 units/mL|10 mcg./mL|25 µg|300 มคก.|500 มิลลิกรัม|650 mg/tab|1 g/vial|50 mcg/h|50-100 mg|1,5 mg|2,500 IU|(75 mg)|1 % w/v|0.1% (w/w)|250 mg/5 mL + 62.5 mg/5 mL|(200 mg + 28.5 mg)/5 mL|"+
		"๔๐๐ มก.|เม็ดละ 325 มก. (สมมติ)|ขนาด 80mg|mg 160|แรงพิเศษ|Extra-Forte (R)|10^6 CFU|30 mg, 60 mg|7.5 mg / 325 mg|100 i.u.|.25 mg|1:1000|0 %|5 กล่อง|9 mg/5 mL + 8 mg/5 mL + 7 mg/5 mL + 6 mg/5 mL", "|")
	for i, strength := range all {
		inShop(t, s, owner, add(t, s, owner, false, strong(fmt.Sprintf("Zed %c%c", 'a'+i/26, 'a'+i%26), strength)))
	}
	for i, strength := range all {
		name := fmt.Sprintf("Zed %c%c", 'a'+i/26, 'a'+i%26)
		if got := found(t, s, owner, q(name+" "+strength)); got != name {
			t.Errorf("PRD-01/S43 %q finds %q", name+" "+strength, got)
		}
	}
}

func TestStrengthThatNobodyKnows(t *testing.T) {
	s, _ := setup(t)
	for _, one := range [][2]string{{"Zed B 12", ""}, {"Zed B 6", ""}, {"A Zed B", "500 mg"}, {"Zed B 12 Other", "250 mg"}, {"Thing", ""}, {"Qed", "strong"}, {"Qed Half", "0.5 g"}, {"Qed Other", "60 mg"}, {"Qed Range", "50-100 mg"}, {"Qed Bare", "500"}, {"Qed Bottle", "60 ml"}, {"Qed Cream", "0.5 %"}, {"Long", "5 mg " + strings.Repeat("x", 200)}} {
		inShop(t, s, owner, add(t, s, owner, false, strong(one[0], one[1])))
	}
	pill := drug()
	pill.TradeName = "Pill Zed"
	inShop(t, s, owner, add(t, s, owner, false, pill))
	pill.TradeName, pill.Kind, pill.LegalClass = "Extra Qed", ptr("supplement"), nil
	inShop(t, s, owner, add(t, s, owner, false, pill))
	for typed, want := range map[string]string{
		"zed 500 mg": "A Zed B, Zed B 12, Zed B 6, Pill Zed", "zed 500mg/5 ml": "Zed B 12, Zed B 6, A Zed B, Pill Zed", "zed b 12 500 mg": "Zed B 12", "500 mg": "A Zed B",
		"zed 500": "A Zed B, Pill Zed", "zed 7": "Pill Zed", "other 500 mg": "", "qed 500 mg": "Qed, Qed Bare, Qed Bottle, Qed Cream, Qed Half, Qed Range, Extra Qed", "qed 500 mcg": "Qed, Qed Bare, Qed Bottle, Qed Cream, Qed Range, Extra Qed",
		"qed 7": "Qed, Qed Bottle, Qed Range, Extra Qed", "long 7 mg": "Long",
	} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S40 %q finds %q, want %q", typed, got, want)
		}
	}
	s, d := setup(t)
	exec(t, d.Owner, many)
	exec(t, d.Owner, "update catalog.product set strength_text = case id % 400 when 7 then '5 mg' when 107 then '25 mg' end where trade_name like '%group%'")
	seen, order := map[int64]bool{}, []string{}
	for ask := q("many group 5 mg"); ; {
		page, err := s.products(t.Context(), owner, ask)
		if err != nil {
			t.Fatal(said(err))
		}
		for _, one := range page.Products {
			seen[one.Id] = true
			if order = append(order, "unknown"); one.StrengthText != nil {
				order[len(order)-1] = *one.StrengthText
			}
		}
		if ask.Page = page.Next; page.Next == nil || len(order) > 200 { // or the same page again
			break
		}
	}
	unknown := len(order) - 28
	if len(seen) != len(order) || unknown < 50 || !slices.Equal(order, append(slices.Repeat([]string{"5 mg"}, 28), slices.Repeat([]string{"unknown"}, max(unknown, 0))...)) {
		t.Errorf("PRD-01/S40 %d different products in the order %v, want all of 5 mg and then all that nobody knows", len(seen), order)
	}
}

func TestThaiUnits(t *testing.T) {
	s, _ := setup(t)
	for name, strength := range map[string]string{"Zed Thai": "250 มก./5 มล.", "Zed Latin": "250 mg/5 mL", "Zed Tube": "15 ก.", "Zed Gram": "15 g", "Zed Boxes": "15 กล่อง"} {
		inShop(t, s, owner, add(t, s, owner, false, strong(name, strength)))
	}
	for want, all := range map[string][]string{
		"Zed Latin, Zed Thai, Zed Boxes":                     {"zed 250 มก.", "zed 250มก", "zed 250 มก./5 มล.", "zed 250มก/5มล", "zed 250 mg/5 ml"},
		"Zed Latin, Zed Thai, Zed Boxes, Zed Gram, Zed Tube": {"zed 5 มล"}, "Zed Tube": {"zed tube 0.1%"}, // nor whether 15 g is what is in the tube
		"Zed Gram, Zed Tube, Zed Boxes": {"zed 15 ก.", "zed 15ก", "zed 15 g", "zed 15 gm"},
		"Zed Boxes":                     {"zed 15 กล่อง", "zed 250 มคก."}, // nobody can tell how much is in 15 boxes
	} {
		for _, typed := range all {
			if got := found(t, s, owner, q(typed)); got != want {
				t.Errorf("PRD-01/S41 %q finds %q, want %q", typed, got, want)
			}
		}
	}
}

func TestStrengthIsNoOtherNumber(t *testing.T) {
	s, _ := setup(t)
	for _, one := range [][2]string{{"Zed 25 mg", ""}, {"Zed 500", "500 mg"}, {"Zed 1.5 mg", "1.5 mg"}, {"Zed Two", "5 mg"}, {"Zed 5 mg", ""}, {"A Zed", "5 mg"}, {"Zed", "25 mg"}, {"Zed Half", "1.5 mg"}, {"Zed Whole", "5.0 mg"}, {"Zed Point", ".5 mg"}, {"Zed Fifteen", "15 mg"}, {"Zed Comma", "1,5 mg"}} {
		inShop(t, s, owner, add(t, s, owner, false, strong(one[0], one[1])))
	}
	for typed, want := range map[string]string{
		"zed 5 mg": "Zed 5 mg, Zed Two, Zed Whole, A Zed, Zed 1.5 mg, Zed 25 mg, Zed Comma", "zed 0.5 mg": "Zed Point, Zed 25 mg, Zed 5 mg, Zed Comma", "zed 1,5 mg": "Zed Comma, Zed, Zed 1.5 mg, Zed 25 mg, Zed 500, Zed 5 mg, Zed Fifteen, Zed Half, Zed Point, Zed Two, Zed Whole, A Zed",
		"zed 5": "Zed 5 mg, Zed Two, Zed Whole, A Zed, Zed 500, Zed 1.5 mg, Zed 25 mg, Zed Comma",
		"5 mg":  "A Zed, Zed 5 mg, Zed Two, Zed Whole, Zed 1.5 mg, Zed 25 mg",
	} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S37 PRD-01/S38 %q finds %q, want %q", typed, got, want)
		}
	}
}

func TestFractionIsNeitherNumber(t *testing.T) {
	s, _ := setup(t)
	for name, strength := range map[string]string{"Zed Half": "1/2 mg", "Zed Sign": "½ mg", "Zed One": "1 mg", "Zed Pair": "5/160 mg"} {
		inShop(t, s, owner, add(t, s, owner, false, strong(name, strength)))
	}
	for typed, want := range map[string]string{
		"zed 1 mg": "Zed One, Zed Half, Zed Sign", "zed 2 mg": "Zed Half, Zed Sign", "zed 1/2 mg": "Zed Half, Zed One, Zed Pair, Zed Sign",
		"zed 5 mg": "Zed Pair, Zed Half, Zed Sign", "zed 160 mg": "Zed Pair, Zed Half, Zed Sign",
	} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S37 %q finds %q, want %q", typed, got, want)
		}
	}
}

func TestSeveralNumbersWithSlashes(t *testing.T) {
	s, _ := setup(t)
	for name, strength := range map[string]string{"Zed Three": "1/2/3 mg", "Zed Four": "1 / 2 / 5 / 10 mg", "Zed Mixed": "1-1/2 mg", "Zed Mixed Pair": "1-1/2/5 mg", "Zed Two": "2 mg", "Zed 2/3/4 mg": "", "Zed Of": "500 mg/1/2 ml"} {
		inShop(t, s, owner, add(t, s, owner, false, strong(name, strength)))
	}
	for typed, want := range map[string]string{
		"1 mg": "Zed Four, Zed Three", "2 mg": "Zed 2/3/4 mg, Zed Four, Zed Three, Zed Two", "3 mg": "Zed 2/3/4 mg, Zed Three", "1/2/3 mg": "Zed Three", "10 mg": "Zed Four", "4 mg": "Zed 2/3/4 mg",
		"three 3 mg": "Zed Three", "three 4 mg": "", "three 1/2/3 mg": "Zed Three", "four 5 mg": "Zed Four",
	} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S45 %q finds %q, want %q", typed, got, want)
		}
	}
	for typed, want := range map[string]string{
		"zed 2 mg": "Zed 2/3/4 mg, Zed Four, Zed Three, Zed Two, Zed Mixed, Zed Mixed Pair", "mixed 1 mg": "Zed Mixed, Zed Mixed Pair", "mixed 1-1/2 mg": "Zed Mixed, Zed Mixed Pair", "1-1/2 mg": "Zed Mixed, Zed Mixed Pair", "pair 2": "Zed Mixed Pair", "of 2 ml": "Zed Of", "pair 5 mg": "Zed Mixed Pair",
		"2 ml": "",
	} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S46 %q finds %q, want %q", typed, got, want)
		}
	}
}

func TestWholeAndFraction(t *testing.T) {
	s, _ := setup(t)
	for i, between := range []string{" ", "-", "–", "—", "\u2010", "\u2011", "\u2212", " — ", "\u00a0", "\u202f"} {
		inShop(t, s, owner, add(t, s, owner, false, strong(fmt.Sprintf("Zed %c", 'a'+i), "1"+between+"1/2 mg")))
	}
	const all = "Zed a, Zed b, Zed c, Zed d, Zed e, Zed f, Zed g, Zed h, Zed i, Zed j"
	for name, strength := range map[string]string{"Qed Half": "1/2 mg", "Qed Sign": "1⁄2 mg", "Qed Pair": "1 1/2/5 mg", "Qed Range": "1-1 1/2 mg", "Qed Odd": "1-1/2/2/3 mg", "Qed B12": "1/2 mg", "Wed List": "1-1/2, 2 mg", "Qed 5": "1/2 mg"} {
		inShop(t, s, owner, add(t, s, owner, false, strong(name, strength)))
	}
	for typed, want := range map[string]string{
		"1/2 mg": "Qed 5, Qed B12, Qed Half, Qed Sign", "1 mg": "", "2 mg": "Wed List", "3 mg": "", "5 mg": "Qed Pair", "zed 1/2 mg": all, "zed 2 mg": all, "zed 1 mg": all, "zed 7 mg": all,
		"1 1/2 mg": "Qed Odd, Qed Pair, " + all, "1—1/2 mg": "Qed Odd, Qed Pair, " + all, "zed 1 1/2 mg": all, "wed 5 mg": "Wed List",
		"qed b12 1/2 mg": "Qed B12", "qed 5 1/2 mg": "Qed 5, Qed B12, Qed Half, Qed Odd, Qed Pair, Qed Range, Qed Sign",
	} {
		if got := found(t, s, owner, q(typed)); got != want {
			t.Errorf("PRD-01/S46 %q finds %q, want %q", typed, got, want)
		}
	}
}

// What a person types and what the shop keeps has no other spaces by then, and a wrong order does not show in one product.
func TestReadsWholeAndFraction(t *testing.T) {
	for text, want := range map[string]string{
		"1\u00a01/2 mg": "1-1/2", "1 \u202f1/2 mg": "1-1/2", "b12 1/2 mg": "1/2", "b 12 1/2 mg": "12-1/2", "1 1/2-2 1/2 mg": "1-1/2-2-1/2", "1 1/2-2-1/2 mg": "1-1/2-2-1/2", "1-1/2-2 1/2 mg": "1-1/2-2-1/2",
		"1/2-1 1/2 mg": "1/2-1-1/2", "1\uff0d1/2 mg": "1-1/2", "1 1/2/3 mg": "1-1/2, 3", "1/2/3 mg": "1, 2, 3", "5/160 mg": "5, 160", "1 mg 1/2 mg": "1, 1/2",
	} {
		found, _, _ := strengthsIn(plainly(text))
		numbers := []string{}
		for _, one := range found {
			if numbers = append(numbers, one.number); one.unit != "mg" || one.isBroken != strings.Contains(one.number, "/") {
				t.Errorf("PRD-01/S46 %q has %+v", text, one)
			}
		}
		if got := strings.Join(numbers, ", "); got != want {
			t.Errorf("PRD-01/S45 PRD-01/S46 %q has the strengths %s, want %s", text, got, want)
		}
	}
}

func TestListOfAShop(t *testing.T) {
	s, _ := setup(t)
	all := map[string]int64{"A drug": 0, "B food": add(t, s, owner, false, named("B food")), "C bare": 0, "D stopped": add(t, s, owner, false, named("D stopped")), "E elsewhere": 0,
		"Made-up product a": add(t, s, owner, false, named("Made-up product a"))} // the name of a drug in the central data
	a, c := drug(), bare(nil)
	a.TradeName, c.TradeName = "A drug", "C bare"
	all["A drug"], all["C bare"], all["E elsewhere"] = add(t, s, owner, false, a), add(t, s, owner, false, c), add(t, s, owner, false, named("E elsewhere"))
	for name, id := range all {
		if name != "E elsewhere" {
			inShop(t, s, owner, id)
		}
	}
	if got := suspend(s, t, owner, all["D stopped"], 1, true, "สมมติ"); got != "<nil>" {
		t.Fatal(got)
	}
	no := catalogapi.ListProductsParams{Kind: ptr("tobacco"), Page: ptr("x")}
	for want, ask := range map[string]catalogapi.ListProductsParams{
		"A drug, B food, C bare, D stopped, Made-up product a": {}, "B food": status(catalogapi.StatusCanSell), "A drug, C bare, Made-up product a": status(catalogapi.StatusCannotSell),
		"D stopped": status(catalogapi.StatusSuspended), "E elsewhere": status(catalogapi.StatusNotInShop), "A drug": {Kind: ptr("drug")}, "invalid kind page": no,
	} {
		if got := found(t, s, owner, ask); got != want {
			t.Errorf("PRD-01/S3 PRD-01/S4 PRD-01/S6 got %q, want %q", got, want)
		}
	}
	why := map[string]string{"A drug": "[not_confirmed]", "B food": "[]", "C bare": "[kind_unknown]", "D stopped": "[suspended]", "E elsewhere": "[not_in_shop]", "Made-up product a": "[named_like_drug]"}
	for _, ask := range []catalogapi.ListProductsParams{{}, status(catalogapi.StatusNotInShop)} {
		page, err := s.products(t.Context(), owner, ask)
		if err != nil {
			t.Fatal(err)
		}
		for _, one := range page.Products {
			if form := read(t, s, owner, one.Id).cannotSell; fmt.Sprint(one.CannotSellBecause) != why[one.TradeName] || !slices.Equal(form, one.CannotSellBecause) || one.CanSell != (len(form) == 0) {
				t.Errorf("PRD-01/S5 %s: the list says %v %v, the product %v, want %s", one.TradeName, one.CanSell, one.CannotSellBecause, form, why[one.TradeName])
			}
		}
	}
}

func TestWordsOnce(t *testing.T) {
	if got := words("Zed  ฟ้า zed ZED ฟ้า"); !slices.Equal(got, []string{"zed", "ฟ้า"}) {
		t.Errorf("PRD-01/S2 got %q", got)
	}
}

func TestNoSuchPage(t *testing.T) {
	s, _ := setup(t)
	id := inShop(t, s, owner, add(t, s, owner, false, named("Made-up Bar")))
	for page, want := range map[string]string{fmt.Sprint(id): "", "999999": "invalid page", "-5": "invalid page", "x": "invalid page"} {
		if got := found(t, s, owner, catalogapi.ListProductsParams{Page: &page}); got != want {
			t.Errorf("PRD-01/S6 page %s: got %q, want %q", page, got, want)
		}
	}
	page := fmt.Sprint(id)
	if got := found(t, s, stranger, catalogapi.ListProductsParams{Page: &page}); got != "invalid page" {
		t.Errorf("PRD-01/S6 PRD-01/S13 the page of another group: %q", got)
	}
}

func TestRenameUnitOfReorderPoint(t *testing.T) {
	s, d := setup(t)
	id := inShop(t, s, owner, add(t, s, owner, false, named("Made-up Bar")))
	inShop(t, s, branch, id)
	rename := func(who db.Actor, to string) string {
		return change(t, s, who, id, false, func(d *details) { d.BaseUnit = to })
	}
	try := func(what, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("PRD-01/S16 %s: got %s, want %s", what, got, want)
		}
	}
	zero, five := int32(0), int32(5)
	try("nobody has a point", rename(owner, "ซอง"), "<nil>")
	try("set in the other shop", keep(s, t, branch, id, 1, nil, &zero), "<nil>")
	for who, want := range map[db.Actor]bool{owner: true, stranger: false} {
		if err := db.New(d.App).Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
			var has bool
			if err := r.QueryRow(ctx, "select catalog.has_reorder_point($1)", id).Scan(&has); err != nil || has != want {
				t.Errorf("PRD-01/S16 shop %d is told %v: %v", who.Shop, has, err)
			}
			return nil
		}); err != nil {
			t.Error(err)
		}
	}
	before := read(t, s, owner, id)
	try("the other shop has one", change(t, s, owner, id, false, func(d *details) { d.BaseUnit, d.TradeName = "กล่อง", "Made-up Box" }), "unit_in_use")
	if after := read(t, s, owner, id); after.version != before.version || after.details.BaseUnit != "ซอง" || after.details.TradeName != "Made-up Bar" {
		t.Errorf("PRD-01/S16 refused, but it is %+v", after)
	}
	try("something else", change(t, s, owner, id, false, func(d *details) { d.Manufacturer = ptr("Made-up Maker") }), "<nil>")
	try("taken out", keep(s, t, branch, id, 2, nil, nil), "<nil>")
	try("nobody has one any more", rename(owner, "กล่อง"), "<nil>")

	now := read(t, s, owner, id)
	now.details.BaseUnit = "แผง"
	got := meanwhile(t, d.Owner, fmt.Sprintf("select 1 from catalog.product where id = %d for no key update; update catalog.shop_product set reorder_point = 5 where shop_id = 2 and product_id = %[1]d", id),
		func() error { return s.changeProduct(t.Context(), owner, id, now.version, false, now.details) })
	try("another device sets a point at the same time", said(got), "unit_in_use")
	exec(t, d.Owner, "update catalog.shop_product set reorder_point = null")
	got = meanwhile(t, d.Owner, fmt.Sprintf("select 1 from catalog.product where id = %d for no key update; update catalog.product_unit set name = 'แผง' where product_id = %[1]d", id),
		func() error {
			return s.saveInShop(t.Context(), owner, id, catalogapi.ProductInShopSave{Version: 1, BaseUnit: "กล่อง", ReorderPoint: &five})
		})
	try("another device renames the unit at the same time", said(got), "changed")
	try("in the unit of now", keep(s, t, owner, id, 1, nil, &five), "<nil>")
}

// meanwhile runs do while another connection holds sql open, waits until PostgreSQL makes it wait, and then saves sql.
func meanwhile(t *testing.T, pool *pgxpool.Pool, sql string, do func() error) error {
	t.Helper()
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := tx.Exec(t.Context(), sql); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	ended := make(chan error, 1)
	go func() { ended <- do() }()
	for end := time.Now().Add(20 * time.Second); rows(t, pool, "select count(*)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == "0"; time.Sleep(10 * time.Millisecond) {
		if len(ended) > 0 || time.Now().After(end) {
			break // it did not wait, and what it answers says whether that is wrong
		}
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatalf("saving %s: %v", sql, err)
	}
	return soon.From(t, "the end of what waited for the other connection", ended)
}

func TestProductInAShop(t *testing.T) {
	s, d := setup(t)
	id := add(t, s, owner, false, named("Made-up Bar"))
	five, less := int32(5), int32(-1)
	try := func(scenario, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s got %s, want %s", scenario, got, want)
		}
	}
	state := func(who db.Actor) string {
		p := read(t, s, who, id)
		if p.shop == nil {
			return fmt.Sprint(p.cannotSell, " nil")
		}
		return fmt.Sprint(p.cannotSell, " ", p.shop.StoragePlace != nil, p.shop.ReorderPoint != nil, p.shop.SuspendedBecause != nil, p.shop.Version)
	}
	try("PRD-01/S8", keep(s, t, owner, id, 0, ptr("%"), &less), "invalid storagePlace reorderPoint")
	try("PRD-01/S8", keep(s, t, owner, 99, 0, nil, nil), "not_found")
	try("PRD-01/S9", suspend(s, t, owner, id, 0, true, "สมมติ"), "not_in_shop")
	try("PRD-01/S8", state(owner), "[not_in_shop] nil")
	try("PRD-01/S8", keep(s, t, owner, id, 0, nil, nil), "<nil>")
	try("PRD-01/S8", state(owner), "[] false false false 1")
	try("PRD-01/S8", state(branch), "[not_in_shop] nil")
	inShop(t, s, branch, id)
	try("PRD-01/S8", keep(s, t, owner, id, 1, ptr(" A-2 "), &five), "<nil>")
	try("PRD-01/S10", keep(s, t, owner, id, 1, ptr("A-2"), &five), "<nil>")
	try("PRD-01/S10", keep(s, t, owner, id, 1, ptr("B-1"), &five), "changed")
	try("PRD-01/S9", suspend(s, t, owner, id, 2, true, " "), "invalid reason")
	try("PRD-01/S9", suspend(s, t, owner, id, 2, true, "สมมติ รอตรวจ"), "<nil>")
	try("PRD-01/S10", suspend(s, t, owner, id, 2, true, "สมมติ รอตรวจ"), "<nil>")
	try("PRD-01/S9", state(owner), "[suspended] true true true 3")
	try("PRD-01/S9 PRD-01/S13", state(branch), "[] false false false 1")
	try("PRD-01/S10", suspend(s, t, owner, id, 2, false, "สมมติ ตรวจแล้ว"), "changed")
	try("PRD-01/S9", suspend(s, t, owner, id, 3, false, "สมมติ ตรวจแล้ว"), "<nil>")
	try("PRD-01/S9", state(owner), "[] true true false 4")

	const entries = `select shop_id || ' ' || staff_id || ' ' || action || ' ' || coalesce(reason, '-') || ' ' || coalesce(before ->> 'storage_place', '-') || ' ' || coalesce(after ->> 'storage_place', '-')
		|| ' ' || coalesce(before ->> 'suspended', '-') || ' ' || coalesce(after ->> 'suspended', '-') from platform.audit_log where entity = 'catalog.shop_product' order by id`
	try("PRD-01/S11", rows(t, d.Owner, entries), `1 1 product.put_in_shop - - - - false
2 3 product.put_in_shop - - - - false
1 1 product.shop_changed - - A-2 - -
1 1 product.suspended สมมติ รอตรวจ - - false true
1 1 product.resumed สมมติ ตรวจแล้ว - - true false`)

	try("PRD-01/S13", keep(s, t, stranger, id, 0, nil, nil), "not_found")
	try("PRD-01/S13", found(t, s, stranger, q("made"))+found(t, s, stranger, status(catalogapi.StatusNotInShop)), "")
	for who, change := range map[db.Actor]string{
		stranger: "select count(*) from catalog.find_products('{made}')",
		branch:   "with u as (update catalog.shop_product set storage_place = 'X-1' where shop_id = 1 returning 1) select count(*) from u",
		owner:    "select count(*) from catalog.shop_product where shop_id <> 1",
	} {
		if err := db.New(d.App).Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error {
			n := -1
			if err := tx.QueryRow(ctx, change).Scan(&n); err != nil || n != 0 {
				t.Errorf("PRD-01/S13 shop %d %s: %d rows, %v", who.Shop, change, n, err)
			}
			return nil
		}); err != nil {
			t.Error(err)
		}
	}
	err := db.New(d.App).Write(t.Context(), branch, func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "insert into catalog.shop_product (shop_id, product_id) values (1, 1)")
		return err
	})
	if err == nil || !strings.Contains(err.Error(), "row-level security") {
		t.Errorf("PRD-01/S13 another shop writes for this one: %v", err)
	}
}

// Enough products that PostgreSQL does not read them all, some with the same name.
// The guard let the request in, and the right goes before it saves.
func TestRightGoneBeforeSavingInShop(t *testing.T) {
	s, d := setup(t)
	sold, not := inShop(t, s, owner, add(t, s, owner, false, named("Made-up Bar"))), add(t, s, owner, false, named("Made-up Soap"))
	exec(t, d.Owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-products', false)")
	for what, got := range map[string]string{"put in the shop": keep(s, t, owner, not, 0, nil, nil), "change": keep(s, t, owner, sold, 1, ptr("A-2"), nil), "suspend": suspend(s, t, owner, sold, 1, true, "สมมติ")} {
		if got != "forbidden" {
			t.Errorf("PRD-01/S15 %s: %s", what, got)
		}
	}
}

func TestManyProducts(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, many)
	seen, pages := map[int64]bool{}, 0
	for ask := q("group 7 "); ; pages++ {
		page, err := s.products(t.Context(), owner, ask)
		if err != nil {
			t.Fatal(said(err))
		}
		for _, one := range page.Products {
			if seen[one.Id] {
				t.Errorf("PRD-01/S6 %d comes twice", one.Id)
			}
			seen[one.Id] = true
		}
		if ask.Page = page.Next; page.Next == nil {
			break
		}
	}
	if len(seen) != 110 || pages != 2 {
		t.Errorf("PRD-01/S6 %d products on %d more pages, want 110 on 2", len(seen), pages)
	}
	// How often it looked into each index, and how often it read a whole table. Not how long that takes.
	const count = `select array[pg_stat_get_xact_numscans('catalog.product_names'::regclass), pg_stat_get_xact_numscans('catalog.product_ingredient_names'::regclass),
		pg_stat_get_xact_numscans('catalog.product'::regclass) + pg_stat_get_xact_numscans('catalog.product_ingredient'::regclass)]`
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		var before, after []int64
		if err := r.QueryRow(ctx, count).Scan(&before); err != nil {
			return err
		}
		for word, n := range map[string]int{"up 1234 ": 1, "สมมติ ๑ 77 ": 11, "extract 4321": 1} {
			var got int
			if err := r.QueryRow(ctx, "select count(*) from catalog.find_products(array[$1])", word).Scan(&got); err != nil || got != n {
				t.Errorf("PRD-01/S14 %q finds %d, want %d: %v", word, got, n, err)
			}
		}
		if err := r.QueryRow(ctx, count).Scan(&after); err != nil {
			return err
		}
		if names, ingredients, whole := after[0]-before[0], after[1]-before[1], after[2]-before[2]; names != 3 || ingredients != 3 || whole != 0 {
			t.Errorf("PRD-01/S14 used the indexes %d and %d times, and read a whole table %d times", names, ingredients, whole)
		}
		return nil
	}); err != nil {
		t.Error(err)
	}
}

func TestStrengthBeforeWhatIsUnchecked(t *testing.T) {
	s, _ := setup(t)
	for _, one := range [][3]string{{"Zed General", "5 mg", "general"}, {"Zed Special 25 mg", "25 mg", "special"}, {"Zed Unknown", "", "special"}, {"Zed Special", "5 mg", "special"}} {
		in := drug()
		in.TradeName, in.StrengthText, in.LegalClass = one[0], strong("", one[1]).StrengthText, &one[2]
		inShop(t, s, owner, add(t, s, owner, false, in))
	}
	ask := q("zed 5 mg")
	ask.Unchecked = new(true)
	if got, want := found(t, s, owner, ask), "Zed Special, Zed General, Zed Special 25 mg, Zed Unknown"; got != want {
		t.Errorf("PRD-01/S37 what nobody checked: %q, want %q", got, want)
	}
}

func TestStrengthAmongManyProducts(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, many)
	exec(t, d.Owner, `update catalog.product set strength_text = case when id % 200 = 7 then '5 mg' else '25 mg' end, generic_name = 'Pretend 25 mg' where trade_name like '%group%'`)
	seen, order := map[int64]bool{}, []string{}
	for ask := q("many group 5 mg"); ; {
		page, err := s.products(t.Context(), owner, ask)
		if err != nil {
			t.Fatal(said(err))
		}
		for _, one := range page.Products {
			seen[one.Id] = true
			order = append(order, *one.StrengthText)
		}
		if ask.Page = page.Next; page.Next == nil || len(order) > 200 { // or the same page again
			break
		}
	}
	if want := append(slices.Repeat([]string{"5 mg"}, 55), slices.Repeat([]string{"25 mg"}, 55)...); len(seen) != 110 || !slices.Equal(order, want) {
		t.Errorf("PRD-01/S39 PRD-01/S37 %d different products in the order %v, want 55 of 5 mg and then 55 of 25 mg", len(seen), order)
	}
	// The names without the strength are looked up in the index, each word once.
	const count = "select pg_stat_get_xact_numscans('catalog.product_names'::regclass)"
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		var before, after int64
		if err := r.QueryRow(ctx, count).Scan(&before); err != nil {
			return err
		}
		if may, err := catalogdb.New(r).FindByStrength(ctx, catalogdb.FindByStrengthParams{Words: []string{"many", "group"}, HasStrength: true}); err != nil || len(may) != 110 {
			t.Errorf("PRD-01/S39 %d products to compare, want 110: %v", len(may), err)
		}
		if err := r.QueryRow(ctx, count).Scan(&after); err != nil || after-before != 2 {
			t.Errorf("PRD-01/S39 used the index of names %d times, want once for each of 2 words: %v", after-before, err)
		}
		return nil
	}); err != nil {
		t.Error(err)
	}
}

// many is 11,000 made-up products of shop 1, each with one ingredient.
const many = `alter table catalog.product disable trigger trace; alter table catalog.product_ingredient disable trigger trace;
	alter table catalog.product_unit disable trigger trace; alter table catalog.shop_product disable trigger trace;
	insert into catalog.product (organization_id, kind, kind_by, kind_at, trade_name, name_th, generic_name, has_ingredient, created_by)
		select 1, 'food', 1, now(), case when i % 100 = 7 then 'Made-up group 7 of many' else 'Made-up ' || i || ' thing' end, 'ของสมมติ ๑ ' || i % 1000 || ' ชิ้น', 'Pretend base ' || i % 300, true, 1 from generate_series(1, 11000) i;
	insert into catalog.product_ingredient (organization_id, product_id, position, substance_name) select 1, id, 1, 'Made-up extract ' || id from catalog.product;
	insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product;
	insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product;
	analyze catalog.product; analyze catalog.product_ingredient; analyze catalog.product_unit; analyze catalog.shop_product`

func TestUncheckedProducts(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, "insert into drugref.legal_class (code, name_th, rank) values ('narcotic', 'ประเภทสมมติ 4', 7)")
	yes := true
	of := func(name, class string, confirm bool) {
		in := drug()
		if in.TradeName, in.LegalClass = name, &class; class == "" {
			in.LegalClass = nil
		}
		inShop(t, s, owner, add(t, s, pharmacist, confirm, in))
	}
	of("A dangerous", "dangerous", false)
	of("B none", "", false)
	of("C narcotic", "narcotic", false)
	of("D special", "special", false)
	of("E special, checked", "special", true)
	of("F general", "general", false)
	inShop(t, s, owner, add(t, s, owner, false, named("A food")))
	const all = "C narcotic, D special, A dangerous, F general, A food, B none"
	if got := found(t, s, owner, catalogapi.ListProductsParams{Unchecked: &yes}); got != all {
		t.Errorf("PRD-01/S33 got %s, want %s", got, all)
	}
	only := status(catalogapi.StatusCanSell)
	only.Unchecked = &yes
	if got := found(t, s, owner, only); got != "A food" {
		t.Errorf("PRD-01/S33 those that can be sold: %s", got)
	}
	page, err := s.products(t.Context(), owner, catalogapi.ListProductsParams{})
	if err != nil {
		t.Fatal(said(err))
	}
	for _, one := range page.Products {
		if one.IsChecked != (one.TradeName == "E special, checked") {
			t.Errorf("PRD-01/S33 %s is checked: %v", one.TradeName, one.IsChecked)
		}
	}

	for n := range 60 {
		of(fmt.Sprint("Many ", n%7), []string{"dangerous", "special", "general"}[n%3], false)
	}
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { // as if they were copies whose sources differ
		if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "update catalog.product set class_by_registration = 'general', class_by_label = 'special' where trade_name like 'Many%' and trade_name <> 'Many 6'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	seen, ask := []int64{}, catalogapi.ListProductsParams{Unchecked: &yes}
	for {
		page, err := s.products(t.Context(), owner, ask)
		if err != nil {
			t.Fatal(said(err))
		}
		for _, one := range page.Products {
			seen = append(seen, one.Id)
		}
		if ask.Page = page.Next; page.Next == nil {
			break
		}
		if got := change(t, s, pharmacist, seen[len(seen)-1], true, func(*details) {}); got != "<nil>" {
			t.Fatal(got)
		}
	}
	slices.Sort(seen)
	if n := len(seen); n != 66 || len(slices.Compact(seen)) != 66 {
		t.Errorf("PRD-01/S33 %d products on all pages, want 66 different ones", n)
	}
}
