package sale

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// gateCases is test/cases/sale-gates.json, which the terminal has to give the same answers to. The file says what each field is. What
// the server does not go by is only named here, so that a new field is not left out in silence.
type gateCases struct {
	About  []string
	People map[string]json.RawMessage
	// What is in a product is for what somebody answered, and no bill has that.
	Ingredients json.RawMessage
	Products    map[string]struct {
		Kind, Class                               json.RawMessage // null is an answer, and nothing is not
		Waits, LikeDrug, Ingredient, NoPrice      *bool
		Stock, Expired, Held, Cost, NoDay, BadDay *int64
		Pack                                      *int32
		Known, Topic                              json.RawMessage
		Form, Unit, Ml                            json.RawMessage // of gate 26
		Has                                       []int64
	}
	Bills []gateCase
}

type gateCase struct {
	Name  string
	Lines []struct {
		Product  string
		Quantity *int32
		Price    *int64
		NewLot   *int
	}
	Discount                                             *Discount
	Want, Left                                           []string
	Seller, OnDuty, Shift, PinMinutes, SeesCost, Ceiling json.RawMessage
	Receiver, Buyer, ForAnother, Answers, Approved       json.RawMessage
	Blocks                                               json.RawMessage // of a discount over the ceiling, which the server looks at itself
	AsksPin                                              json.RawMessage // no bill says when somebody gave a PIN
	SellsTramadol                                        json.RawMessage // the server has no such setting yet, so it takes tramadol for wrong in every shop
}

func readGateCases(file []byte) (in gateCases, err error) {
	from := json.NewDecoder(bytes.NewReader(file))
	from.DisallowUnknownFields()
	if err := from.Decode(&in); err != nil {
		return in, err
	}
	for name, p := range in.Products {
		if len(p.Kind) == 0 || len(p.Class) == 0 {
			return in, fmt.Errorf("%s does not say what it is", name)
		}
	}
	for _, b := range in.Bills {
		if len(b.Lines) == 0 || len(b.Want) == 0 {
			return in, errors.New("no cases")
		}
		for _, l := range b.Lines {
			if _, isThere := in.Products[l.Product]; !isThere || l.Quantity == nil {
				return in, errors.New("a line of a product that is not there, or without a quantity")
			}
		}
		if _, _, _, err := wanted(b.Want); err != nil {
			return in, err
		}
	}
	if len(in.Bills) == 0 {
		return in, errors.New("no cases")
	}
	return in, nil
}

var (
	// sameAs are the words of the server for what the terminal finds.
	sameAs = map[string]string{"kind_unknown": "kind_unknown", "named_like_drug": "named_like_drug", "waits_for_pharmacist": "not_confirmed", "class_unknown": "legal_class_unknown", "class_without_rule": "class_without_rule", "no_total": NoTotal}
	// notHere is what the server does not say, and why.
	notHere = map[string][]string{
		"no bill says it, so each would wait for people (S62)":  {"shift_closed", "shift_unknown", "nobody_on_duty", "nobody_in_charge_on_duty", "duty_unknown", "needs_pharmacist", "pin_too_old", "history_incomplete", "no_receiver", "no_buyer"},
		"of what somebody answered: history_unchecked (S61)":    {"allergy", "ingredients_unchecked", "allergy_topic", "allergy_topic_unchecked", "allergy_unmatched", "cross_allergy_unknown", "allergy_no_warnings", "allergy_no_sources", "allergy_area_unknown", "allergy_other_area", "allergy_not_covered", "duplicate_with_medicine"},
		"of the drugs in it: history_unchecked too (S61)":       {"no_drug_data", "not_in_drug_data", "ingredients_unknown", "ingredients_partial", "duplicate_in_bill", "same_group"},
		"of the lots that were taken, in S42":                   {"short", "short_some_expired", "short_some_lot_wrong", "short_some_held", "new_lot_expired", "lot_day_unknown"},
		"what somebody bought before, only told (POS-07/S20)":   {"limit_earlier_unchecked"},
		"of the cost and who gave the discount, in S30 and S31": {"below_cost", "cost_unknown", "over_ceiling", "bill_over_ceiling", "normal_unknown"},
	}
	// ahead is each row of notBuilt that the terminal looks at already (POS-07/S10), and what of it still has no
	// rules there, which is now only about the drugs that it is for. A bill that does not say so still waits here for people, which is
	// stricter. Whoever builds one here takes it out of this list.
	ahead = map[string]string{
		"5":       "",
		"6, 7, 8": "",
		"26":      "",
		"10, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27": "16, 17, 18, 19, 20, 21, 22, 23, 27; 24",
	}
	// aheadSays is what the terminal finds with them, and what the server has to say of the same line until then.
	aheadSays = map[string]string{"tramadol_unknown": DrugRulesUnchecked, "regulated_no_data": DrugRulesUnchecked}
	// alsoWrong is what stops a bill there and what the server finds to be wrong too, of the same lines and of no others (POS-07/S49).
	alsoWrong = map[string]string{"no_prescription": NoPrescription, "tramadol_not_sold": TramadolSold, "tramadol_not_ready": TramadolSold,
		"over_limit": OverLimit, "limit_form_unknown": LimitUncountable, "limit_unit_unknown": LimitUncountable, "limit_form_uncountable": LimitUncountable, "limit_liquid_uncountable": LimitUncountable}
	// silent is where the server says nothing yet although the terminal stops: what has warfarin in it and is no drug, as gates.go
	// goes by the kind of a product. silentSays is all that it says of such a line. Whoever closes this takes the products out.
	silent     = []string{"อาหารเสริมมีวาร์ฟารินสมมติ"}
	silentSays = []string{HistoryUnchecked, TotalUnknown}
	someGates  = regexp.MustCompile(`(\d+)(?:-(\d+))?`)
	finding    = regexp.MustCompile(`^\d+ (?:blocked|unknown|warning) (\w+)(?:, line ([\d ]+))?(.*)$`)
)

func nameOf(gates []int) string {
	return strings.Trim(strings.ReplaceAll(fmt.Sprint(gates), " ", ", "), "[]")
}

func isAhead(gate int) bool {
	return slices.ContainsFunc(notBuilt, func(row gatesWithoutRules) bool {
		_, is := ahead[nameOf(row.gates)]
		return is && slices.Contains(row.gates, gate)
	})
}

// wanted says in the words of the server what the terminal finds, each with its line, and then the gates that are not built, without those
// where the terminal is ahead. Of these, atLeast is what the server has to say, and those without rules are in unbuilt, without a line.
func wanted(all []string) (out, atLeast []string, unbuilt []int, err error) {
	gates := []int{}
	for _, one := range all {
		if one == "nothing found" || strings.HasPrefix(one, "not built ") {
			if one != "nothing found" && !strings.HasSuffix(one, ", only told") {
				for _, run := range someGates.FindAllStringSubmatch(one, -1) {
					first, _ := strconv.Atoi(run[1])
					last, _ := strconv.Atoi(cmp.Or(run[2], run[1]))
					for gate := first; gate <= last; gate++ {
						if !isAhead(gate) {
							gates = append(gates, gate)
						} else {
							unbuilt = append(unbuilt, gate)
						}
					}
				}
			}
			continue
		}
		its := finding.FindStringSubmatch(one)
		if its == nil {
			return nil, nil, nil, fmt.Errorf("%q says nothing that is known", one)
		}
		why, isSame := sameAs[its[1]]
		isLeftOut := false
		for _, words := range notHere {
			isLeftOut = isLeftOut || slices.Contains(words, its[1])
		}
		if _, is := alsoWrong[its[1]]; is { // wrongIn
			continue
		}
		if says, is := aheadSays[its[1]]; is {
			for _, line := range strings.Fields(its[2]) {
				atLeast = append(atLeast, line+":"+says)
			}
			continue
		}
		switch {
		case isLeftOut && !strings.Contains(its[3], "by nobody"):
		case !isSame:
			return nil, nil, nil, fmt.Errorf("%q is by nobody, or is new, and the server does not look for it", one)
		case why == NoTotal: // the server says it of the bill, and of each line why
			out = append(out, "0:"+why)
		default:
			for _, line := range strings.Fields(its[2]) {
				out = append(out, line+":"+why)
			}
		}
	}
	slices.Sort(out)
	return append(out, runsOf(gates)), atLeast, unbuilt, nil
}

// wrongIn says in the words of the server which lines break gates 5, 25 and 26 at the terminal, and ofThese what the server says of that.
func wrongIn(all []string) (out []string) {
	for _, one := range all {
		if its := finding.FindStringSubmatch(one); its != nil && alsoWrong[its[1]] != "" {
			for _, line := range strings.Fields(its[2]) {
				out = append(out, line+":"+alsoWrong[its[1]])
			}
		}
	}
	return out
}

func ofThese(reasons string) (out []string) {
	for _, one := range strings.Fields(reasons) {
		if _, why, _ := strings.Cut(one, ":"); slices.Contains(slices.Collect(maps.Values(alsoWrong)), why) {
			out = append(out, one)
		}
	}
	return out
}

func inOrder(all []string) string {
	return strings.Join(slices.Compact(slices.Sorted(slices.Values(all))), " ")
}

// gatesIn is the same of what the server says, also without the gates where the terminal is ahead.
func gatesIn(reasons string) (out []string) {
	gates := []int{}
	for _, one := range strings.Fields(reasons) {
		_, why, _ := strings.Cut(one, ":")
		for _, row := range notBuilt {
			if _, is := ahead[nameOf(row.gates)]; row.why == why && !is {
				gates = append(gates, row.gates...)
			}
		}
		for _, its := range sameAs {
			if its == why {
				out = append(out, one)
			}
		}
	}
	slices.Sort(out)
	return append(out, runsOf(gates))
}

func runsOf(gates []int) string {
	slices.Sort(gates)
	gates = slices.Compact(gates)
	runs := []string{}
	for i := 0; i < len(gates); {
		last := i
		for last+1 < len(gates) && gates[last+1] == gates[last]+1 {
			last++
		}
		if run := fmt.Sprint(gates[i]); last > i {
			runs = append(runs, fmt.Sprint(run, "-", gates[last]))
		} else {
			runs = append(runs, run)
		}
		i = last + 1
	}
	if len(runs) == 0 {
		return "all built"
	}
	return "not built " + strings.Join(runs, ", ")
}

func TestGateCasesThatTheTerminalHasToo(t *testing.T) {
	file, err := os.ReadFile("../../../test/cases/sale-gates.json") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	all, err := readGateCases(file)
	if err != nil {
		t.Fatalf("BIL-01/S60 %v", err)
	}
	s := setup(t)
	// The database cannot hold two of these as they are here. "Look at the registration" is no class, and what has the name of a drug has a kind.
	s.run(t, "alter table catalog.product drop constraint product_named_like_drug, drop constraint product_needs_class; insert into drugref.legal_class (code, name_th, rank) values ('special', 'สมมติ', 98), ('narcotic2', 'สมมติ', 99) on conflict do nothing")
	if err := dbtest.Exec(t, s.pool, `insert into drugref.dosage_form (code, name_th, route, area) select distinct value->>'form', 'สมมติ', 'oral', 'systemic' from jsonb_each($1::jsonb->'products') where value ? 'form' on conflict do nothing`, string(file)); err != nil {
		t.Fatal(err)
	}
	if err := dbtest.Exec(t, s.pool, `with i as (insert into drugref.ingredient (code, name_en, name_th, warning_sources) select 'ING-' || lpad(key, 5, '0'), value->>'name', 'สมมติ', 1 from jsonb_each($1::jsonb->'ingredients') returning id, code),
		p as (insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, legal_class, needs_pharmacist, named_like_drug, has_ingredient, ingredients_complete, dosage_form, bottle_ml, updated_at)
			select 1, name, is_of->>'kind', case when is_of->>'kind' is not null then 1 end, case when is_of->>'kind' is not null then timestamptz '2026-01-01Z' end, nullif(is_of->>'class', 'unknown'), coalesce((is_of->>'waits')::boolean, false),
				coalesce((is_of->>'likeDrug')::boolean, false), case when is_of ? 'has' then true else (is_of->>'ingredient')::boolean end, is_of ? 'has' and not is_of ? 'known', is_of->>'form', (is_of->>'ml')::integer, '2026-01-01Z' from jsonb_each($1::jsonb->'products') _ (name, is_of) returning id, trade_name),
		u as (insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, coalesce($1::jsonb->'products'->trade_name->>'unit', 'ชิ้น'), 1, true from p
			union all select 1, id, 'แพ็กสมมติ', ($1::jsonb->'products'->trade_name->>'pack')::integer, false from p where $1::jsonb->'products'->trade_name ? 'pack' returning id, product_id),
		has as (insert into catalog.product_ingredient (organization_id, product_id, position, substance_name, ingredient_id) select 1, p.id, n, 'สมมติ', i.id
			from p, jsonb_array_elements_text($1::jsonb->'products'->p.trade_name->'has') with ordinality its (one, n) join i on i.code = 'ING-' || lpad(its.one, 5, '0')),
		here as (insert into catalog.shop_product (shop_id, product_id, created_at, updated_at) select 1, id, '2026-01-01Z', '2026-01-01Z' from p)
		insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) select 1, u.id, 'retail', 1, 10000, '2026-01-01Z', '2026-01-01Z', 1
			from u join p on p.id = u.product_id where $1::jsonb->'products'->p.trade_name->'noPrice' is null`, string(file)); err != nil {
		t.Fatal(err)
	}
	ids := map[string][2]int64{} // of the product and of the unit that is sold
	if err := json.Unmarshal([]byte(s.rows(t, "select json_object_agg(trade_name, its)::text from (select distinct on (p.id) p.trade_name, array[p.id, u.id] as its from catalog.product p join catalog.product_unit u on u.product_id = p.id where p.id > 2 order by p.id, u.factor desc) _")), &ids); err != nil || len(ids) != len(all.Products) {
		t.Fatal(err, ids)
	}
	wereSilent := map[string]bool{}
	for i, one := range all.Bills {
		b := sold()
		for _, l := range one.Lines {
			factor := int32(1)
			if pack := all.Products[l.Product].Pack; pack != nil {
				factor = *pack
			}
			line := Line{Product: ids[l.Product][0], Name: l.Product, Unit: ids[l.Product][1], UnitName: "ชิ้น", Factor: factor, Qty: *l.Quantity, Override: l.Price}
			if l.Price != nil {
				line.OverrideBy = b.Seller
			}
			b.Lines = append(b.Lines, line)
		}
		if b.Discount = one.Discount; b.Discount != nil {
			b.Discount.By = b.Seller
		}
		wrong := wrongIn(one.Want)
		for n, l := range one.Lines {
			if string(one.SellsTramadol) == "true" && slices.Contains(all.Products[l.Product].Has, 752) {
				wrong = append(wrong, fmt.Sprint(n+1, ":", TramadolSold))
			}
		}
		want, atLeast, unbuilt, _ := wanted(one.Want) // which readGateCases asked too
		says := s.everything(t, byte(i+1), b)
		equal(t, "BIL-01/S60 BIL-01/S63 "+one.Name, strings.Join(gatesIn(says), " "), strings.Join(want, " "))
		equal(t, "POS-07/S49 "+one.Name, inOrder(ofThese(says)), inOrder(wrong))
		for _, gate := range unbuilt {
			about := int64(752)
			if gate == 24 {
				about = 788
			}
			before := len(atLeast)
			for n, l := range one.Lines {
				its, why := all.Products[l.Product], DrugRulesUnchecked
				if about == 752 && string(its.Kind) != `"drug"` {
					why = TramadolSold // gate 25 stops it first, and gates.go goes by the kind of a product
				}
				if slices.Contains(its.Has, about) {
					atLeast = append(atLeast, fmt.Sprint(n+1, ":", why))
				}
			}
			if len(atLeast) == before {
				t.Errorf("POS-07/S10 %s: gate %d is about no line", one.Name, gate)
			}
		}
		for _, its := range atLeast {
			line, _, _ := strings.Cut(its, ":")
			n, _ := strconv.Atoi(line)
			if product := one.Lines[n-1].Product; !slices.Contains(silent, product) {
				if !slices.Contains(strings.Fields(says), its) {
					t.Errorf("POS-07/S10 %s: the terminal is ahead, and the server says %q without %q", one.Name, says, its)
				}
				continue
			} else {
				wereSilent[product] = true
			}
			for _, one := range strings.Fields(says) {
				if at, why, _ := strings.Cut(one, ":"); at == line && !slices.Contains(silentSays, why) {
					t.Errorf("POS-07/S10 the server says %q, so it is not silent any more: change the list and POS-07.md", one)
				}
			}
		}
	}
	equal(t, "POS-07/S10 every product of silent is in a case", fmt.Sprint(len(wereSilent)), fmt.Sprint(len(silent)))
	equal(t, "BIL-01/S60 each is there", s.rows(t, "select count(*)::text from sale.sale"), fmt.Sprint(len(all.Bills)))
}

func TestGateCasesThatSayNothing(t *testing.T) {
	const right = `{"products": {"x": {"kind": null, "class": null}}, "bills": [{"name": "x", "lines": [{"product": "x", "quantity": 1}], "want": ["2 unknown class_without_rule, line 1, by nobody", "11 warning short, line 1, by seller"]}]}`
	if _, err := readGateCases([]byte(right)); err != nil {
		t.Fatalf("BIL-01/S60 %v", err)
	}
	for _, change := range [][2]string{{right, ""}, {right, "{}"}, {`"kind": null, `, ""}, {`, "class": null`, ""}, {`"class"`, `"legalClass"`}, {`"product": "x"`, `"product": "y"`}, {`, "quantity": 1`, ""}, {`{"product": "x", "quantity": 1}`, ""}, {`"name"`, `"note"`},
		{"class_without_rule", "made_up"}, {"warning short, line 1, by seller", "unknown short, line 1, by nobody"}, {"11 warning short, line 1, by seller", "short"}} {
		if wrong := strings.Replace(right, change[0], change[1], 1); wrong == right {
			t.Fatalf("BIL-01/S60 %q is not there", change[0])
		} else if _, err := readGateCases([]byte(wrong)); err == nil {
			t.Errorf("BIL-01/S60 %s is taken for cases", wrong)
		}
	}
}

func TestGatesThatNobodyBuilt(t *testing.T) {
	code, err := os.ReadFile("../../../packages/rules/src/gates/not-built.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	there := []string{}
	for _, row := range regexp.MustCompile(`(?m)^  \[\[([\d, ]+)\], \w+\],$|\bone\((\d+), \[\]\)`).FindAllSubmatch(code, -1) {
		there = append(there, string(row[1])+string(row[2]))
	}
	here := []string{}
	found := 0
	for _, row := range notBuilt {
		name := nameOf(row.gates)
		left, is := ahead[name]
		if !is {
			left = name
		} else {
			found++
		}
		if left != "" {
			here = append(here, left)
		}
	}
	equal(t, "POS-07/S10 every row of ahead is one that the server has no rules for", fmt.Sprint(found), fmt.Sprint(len(ahead)))
	equal(t, "BIL-01/S63 POS-07/S10 the terminal has other gates without rules than gates.go", strings.Join(there, "; "), strings.Join(append(here, fmt.Sprint(onCredit)), "; "))
}

// The terminal knows these drugs by their numbers, and a device gets the number of the row.
func TestNumbersOfTheRegulatedDrugs(t *testing.T) {
	code, err := os.ReadFile("../../../packages/rules/src/gates/law.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	d := dbtest.NewWithCentralData(t)
	its := regexp.MustCompile(`\{ id: (\d+), nameEn: '(\w+)' \}`).FindAllSubmatch(code, -1)
	equal(t, "POS-07/S8 POS-07/S17 tramadol, warfarin, dextromethorphan and nine antihistamines", fmt.Sprint(len(its)), "12")
	for _, one := range its {
		id, name := string(one[1]), string(one[2])
		// Also by the names of its salts, and of what was merged into it: all of them lead to this one.
		equal(t, "POS-07/S8 "+name+" in the central data", dbtest.Rows(t, d.Owner, `select distinct concat_ws(' ', m.id, m.code, m.name_en) from drugref.ingredient i join drugref.ingredient m on m.id = coalesce(i.merged_into_id, i.id)
			left join drugref.ingredient_alias a on a.ingredient_id = i.id where i.name_en ~* $1 or a.alias ~* $1`, name), fmt.Sprintf("%s ING-%05s %s", id, id, name))
		if name != "Tramadol" && name != "Warfarin" {
			continue // the limits are for dangerous drugs only, so a general drug may have one of these
		}
		// Why the terminal says nothing of a general drug of which nobody knows all that is in it.
		equal(t, "POS-07/S6 "+name+" is in no general drug", dbtest.Rows(t, d.Owner, `select distinct (count(*) > 0 and bool_and(coalesce(g.legal_class in ('dangerous', 'special'), false)))::text from drugref.ingredient_main m
			join drugref.item_ingredient x on x.ingredient_id = m.id join drugref.item i on i.current_revision_id = x.item_revision_id left join drugref.drug_registration g on g.id = i.registration_id where m.main_id = $1::bigint`, id), "true")
	}
	missing := regexp.MustCompile(`Not in the central data: (\w+), (\w+)\.`).FindSubmatch(code)
	if missing == nil {
		t.Fatal("POS-07/S17 law.ts does not say which of the eleven are missing")
	}
	for _, name := range missing[1:] {
		equal(t, "POS-07/S17 now in the central data, so law.ts needs its number: "+string(name), dbtest.Rows(t, d.Owner, `select distinct i.code from drugref.ingredient i left join drugref.ingredient_alias a on a.ingredient_id = i.id where i.name_en ~* $1 or a.alias ~* $1`, string(name)), "")
	}
	forms, err := os.ReadFile("../../../packages/rules/src/gates/limit.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	known := []string{"oral_powder"} // which nobody can count yet
	for _, some := range regexp.MustCompile(`= codes\('([\w ]+)'\)`).FindAllSubmatch(forms, -1) {
		known = append(known, strings.Fields(string(some[1]))...)
	}
	slices.Sort(known)
	equal(t, "POS-07/S17 every form of the central data", strings.Join(known, " "), dbtest.Rows(t, d.Owner, `select string_agg(code, ' ' order by code collate "C") from drugref.dosage_form`))
}

// everything is what reasons gives, and the gates too.
func (s shop) everything(t *testing.T, event byte, b Bill) (all string) {
	t.Helper()
	var is Recorded
	if text := s.record(t, till, event, b); json.Unmarshal([]byte(text), &is) != nil {
		return text
	}
	for _, c := range is.Checks {
		if c.Why != "short" && c.Why != NumberUsed {
			all += fmt.Sprintf("%d:%s ", c.Line, c.Why)
		}
	}
	return all
}

func TestGatesOfABill(t *testing.T) {
	s := setup(t)
	s.run(t, more+"; insert into drugref.legal_class (code, name_th, rank) values ('special', 'สมมติ', 98) on conflict do nothing")
	stranger := soaps(1, 1000) // in the unit of a drug
	stranger.Unit = 2
	stray := pieces(1, 1) // a drug in the unit of something else
	stray.Unit = 3
	unknown := with(sold(box()), func(b *Bill) { b.SoldAt, b.Seller = "x", new(int64(99)) })
	const drug, controlled = "1:history_unchecked 1:drug_rules_unchecked ", "1:history_unchecked 1:limit_unchecked 1:drug_rules_unchecked "
	for i, one := range []struct {
		what, sql string
		bill      Bill
		want      string
	}{
		{"BIL-01/S61 a dangerous drug", "", sold(box()), controlled},
		{"BIL-01/S61 only its line", "", sold(box(), soaps(1, 1000)), controlled},
		{"BIL-01/S62 nothing that may be a drug", "", sold(soaps(1, 1000)), ""},
		{"BIL-01/S64 nobody knows when", "", unknown, "0:sold_at_wrong "},
		{"BIL-01/S64 nobody knows the product", "", sold(pieces(9, 1)), "1:product_unknown 0:no_total "},
		{"BIL-01/S62 a supplement", "update catalog.product set kind = 'supplement' where id = 2", sold(soaps(1, 1000)), ""},
		{"BIL-01/S61 a supplement beside a drug", "", sold(box(), soaps(1, 1000)), "1:history_unchecked 2:history_unchecked 1:limit_unchecked 1:drug_rules_unchecked "},
		{"BIL-01/S63 beside a drug, a supplement that has no ingredient", "update catalog.product set has_ingredient = false where id = 2", sold(box(), soaps(1, 1000)), controlled},
		{"BIL-01/S63 beside a drug, something else that has one", "update catalog.product set kind = 'cosmetic', has_ingredient = true where id = 2", sold(box(), soaps(1, 1000)), "1:history_unchecked 2:history_unchecked 1:limit_unchecked 1:drug_rules_unchecked "},
		{"BIL-01/S62 and that alone", "", sold(soaps(1, 1000)), ""},
		{"BIL-01/S61 BIL-01/S64 beside what nobody knows, which may be a drug", "", sold(pieces(9, 1), soaps(1, 1000)), "1:product_unknown 0:no_total 2:history_unchecked "},
		{"BIL-01/S61 BIL-01/S64 beside a drug that somebody saved since", "update catalog.product set updated_at = '2026-06-02Z' where id = 1", sold(box(), soaps(1, 1000)), "1:product_changed 0:no_total 2:history_unchecked "},
		{"BIL-01/S64 that drug in the unit of something else", "", sold(stray), "1:unit_other 1:product_changed 0:no_total "},
		{"BIL-01/S64 a drug that waits for a pharmacist, in such a unit", "update catalog.product set updated_at = '2026-01-01Z', needs_pharmacist = true where id = 1", sold(stray), "1:unit_other 1:not_confirmed 0:no_total 1:prescription_unchecked " + controlled},
		{"BIL-01/S61 a herbal", "update catalog.product set kind = 'herbal' where id = 2; update catalog.product set needs_pharmacist = false where id = 1", sold(soaps(1, 1000)), "1:history_unchecked "},
		{"BIL-01/S64 a herbal in the unit of a drug", "", sold(stranger), "1:unit_other 0:no_total 1:history_unchecked "},
		{"BIL-01/S61 a specially controlled drug", "update catalog.product set legal_class = 'special' where id = 1", sold(box()), "1:no_prescription " + controlled},
		{"BIL-01/S61 a general drug", "update catalog.product set legal_class = 'general' where id = 1", sold(box()), drug},
		{"BIL-01/S64 the shop keeps it in another place since", "update catalog.shop_product set updated_at = '2026-06-02Z' where product_id = 1", sold(box()), "1:product_changed " + drug},
		{"BIL-01/S64 so with what waits for a pharmacist", "update catalog.product set needs_pharmacist = true where id = 1", sold(box()), "1:product_changed 1:not_confirmed 1:prescription_unchecked " + controlled},
		{"BIL-01/S64 the shop suspended it since, or before", "update catalog.shop_product set suspended = true, suspended_reason = 'เหตุสมมติ' where product_id = 1", sold(box()), "1:product_changed 1:not_confirmed 1:prescription_unchecked " + controlled},
		{"BIL-01/S64 somebody saved the product since", "update catalog.product set updated_at = '2026-06-02Z' where id = 1", sold(box()), "1:product_changed 0:no_total "},
		{"BIL-01/S64 the comparison fails", "revoke select on catalog.product_price from pharmaflow_app", sold(box()), "0:check_failed "},
	} {
		if one.sql != "" {
			s.run(t, one.sql)
		}
		equal(t, one.what, s.everything(t, byte(i+1), one.bill), one.want)
	}
	equal(t, "BIL-01/S61 every bill is there, and asked for its goods", s.rows(t, "select concat_ws(' ', count(distinct l.sale_id), count(*) filter (where c.why is null)) from sale.sale_line l left join sale.sale_check c on c.line_id = l.id and c.why = 'short'"), "23 2")
}

// looked is what a bill says that the terminal looked at in every line, of which it knew as much as anybody.
func looked(gates ...int) func(*Bill) { return knew(99, gates...) }

func knew(ingredients int, gates ...int) func(*Bill) {
	return func(b *Bill) {
		b.Checked = &Checked{Asked: someAsked}
		for range b.Lines {
			b.Checked.Lines = append(b.Checked.Lines, &CheckedLine{gates, ingredients})
		}
	}
}

// has says what is in product 1, by code. Empty: a substance that is not in the register.
func has(codes ...string) string {
	return fmt.Sprintf(`delete from catalog.product_ingredient where product_id = 1; update catalog.product set has_ingredient = true, ingredients_complete = true, updated_at = '2026-01-01Z' where id = 1;
		insert into catalog.product_ingredient (organization_id, product_id, position, substance_name, ingredient_id) select 1, 1, n, 'สมมติ', (select id from drugref.ingredient where drugref.ingredient.code = its.code) from unnest('{"%s"}'::text[]) with ordinality its (code, n)`, strings.Join(codes, `","`))
}

// regulated are the drugs with gates of their own and those with a limit, in the small register of a test.
const regulated = `insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-00752', 'Tramadol', 'สมมติ', 1), ('ING-00788', 'Warfarin', 'สมมติ', 1), ('ING-00221', 'Dextromethorphan', 'สมมติ', 1),
	('ING-00095', 'Brompheniramine', 'สมมติ', 1), ('ING-00155', 'Chlorpheniramine', 'สมมติ', 1), ('ING-00203', 'Cyproheptadine', 'สมมติ', 1), ('ING-00238', 'Dimenhydrinate', 'สมมติ', 1), ('ING-00242', 'Diphenhydramine', 'สมมติ', 1),
	('ING-00252', 'Doxylamine', 'สมมติ', 1), ('ING-00355', 'Hydroxyzine', 'สมมติ', 1), ('ING-00605', 'Promethazine', 'สมมติ', 1), ('ING-00764', 'Triprolidine', 'สมมติ', 1)`

func TestGatesThatTheTerminalLookedAt(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+regulated+`; insert into drugref.legal_class (code, name_th, rank) values ('special', 'สมมติ', 98) on conflict do nothing;
		insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-90004', 'Madeup D', 'สมมติ', 1), ('ING-90007', 'Madeup G', 'สมมติ', 1);
		insert into drugref.ingredient (code, name_en, name_th, warning_sources, merged_into_id, merged_release_id) select 'ING-90005', 'Madeup E', 'สมมติ', 1, id, 1 from drugref.ingredient where code = 'ING-00752'`)
	const all = "1:history_unchecked 1:limit_unchecked 1:drug_rules_unchecked "
	const rules = "1:drug_rules_unchecked "
	class := func(is string) string {
		return fmt.Sprintf("update catalog.product set legal_class = '%s', needs_pharmacist = false, updated_at = '2026-01-01Z' where id = 1", is)
	}
	every := looked(5, 6, 7, 8, 25, 26)
	for i, one := range []struct {
		what, sql string
		is        func(*Bill)
		want      string
	}{
		{"BIL-01/S197 a dangerous drug", has("ING-90004"), every, ""},
		{"BIL-01/S203 nobody was asked", "", func(b *Bill) { every(b); b.Checked.Asked = noneAsked }, ""},
		{"BIL-01/S197 all but the limit", "", looked(5, 6, 7, 8, 25), "1:limit_unchecked "},
		{"BIL-01/S197 a part of a row", "", looked(5, 6, 7, 25, 26), "1:history_unchecked "},
		{"BIL-01/S197 a device without data of drugs", "", knew(0, 5), all},
		{"BIL-01/S201 it says nothing", "", func(*Bill) {}, all},
		{"BIL-01/S201 older rules", "", func(b *Bill) { every(b); b.RulesVersion-- }, "0:rules_other " + all},
		{"BIL-01/S201 newer rules, with a gate that is new", "", func(b *Bill) { looked(5, 6, 7, 8, 10, 25, 26)(b); b.RulesVersion++ }, "0:rules_other " + all},
		{"BIL-01/S202 a gate that no terminal looks at", "", looked(5, 6, 7, 8, 10, 25, 26), "0:gates_unreadable " + all},
		{"BIL-01/S202 one that the server looks at itself", "", looked(4, 5, 6, 7, 8, 25, 26), "0:gates_unreadable " + all},
		{"BIL-01/S202 one that nobody knows", "", looked(5, 6, 7, 8, 25, 26, 28), "0:gates_unreadable " + all},
		{"BIL-01/S202 it could not be read", "", func(b *Bill) { b.Checked = &Checked{} }, "0:gates_unreadable " + all},
		{"BIL-01/S198 POS-07/S44 tramadol", has("ING-90004", "ING-00752"), every, "1:tramadol_sold " + rules},
		{"BIL-01/S198 what was merged into it", has("ING-90005"), every, rules},
		{"BIL-01/S198 warfarin", has("ING-00788"), every, rules},
		{"BIL-01/S198 something that is not in the register", has("ING-90004", ""), every, rules},
		{"BIL-01/S198 not all of it was typed", has("ING-90004") + "; update catalog.product set ingredients_complete = false where id = 1", every, rules},
		{"BIL-01/S198 nobody knows what is in it", "delete from catalog.product_ingredient where product_id = 1; update catalog.product set has_ingredient = null, ingredients_complete = false where id = 1", every, rules},
		{"BIL-01/S198 so of a general drug, in which neither ever is", class("general"), looked(6, 7, 8, 25), ""},
		{"BIL-01/S198 unless a pharmacist has to look at it", "update catalog.product set needs_pharmacist = true where id = 1", every, "1:not_confirmed " + rules},
		{"BIL-01/S198 a specially controlled drug", class("special") + ";" + has("ING-90004"), every, "1:no_prescription " + rules},
		{"BIL-01/S205 a dangerous drug that the terminal knew nothing of", class("dangerous"), knew(0, 5), all},
		{"BIL-01/S205 that the shop does not know either", "delete from catalog.product_ingredient where product_id = 1; update catalog.product set has_ingredient = null, ingredients_complete = false where id = 1", knew(0, 5), all},
		{"BIL-01/S205 a general drug that nobody knows", class("general"), knew(0), ""},
		{"BIL-01/S205 a herbal", "update catalog.product set kind = 'herbal', legal_class = null where id = 1", knew(0), ""},
		{"BIL-01/S205 a general drug that the shop knows", "update catalog.product set kind = 'drug', legal_class = 'general' where id = 1;" + has("ING-90004"), knew(0), "1:history_unchecked " + rules},
		{"BIL-01/S205 of which it knows more than the terminal", has("ING-90004", ""), knew(0), "1:history_unchecked " + rules},
		{"BIL-01/S205 and as much", "", knew(1), ""},
		{"BIL-01/S206 a general drug for the terminal", class("dangerous") + ";" + has("ING-90004"), knew(1, 6, 7, 8, 25), "1:limit_unchecked "},
		{"BIL-01/S206 nothing with an ingredient for the terminal", "", func(b *Bill) { every(b); b.Checked.Lines[0] = nil }, all},
		{"BIL-01/S208 a dangerous drug with one more in it since", has("ING-90004", "ING-90007"), knew(1, 5, 6, 7, 8, 25, 26), all},
		{"BIL-01/S208 and a general one", class("general"), knew(1, 6, 7, 8, 25), "1:history_unchecked " + rules},
		{"BIL-01/S208 the terminal has it too", "", knew(2, 6, 7, 8, 25), ""},
		{"BIL-01/S208 with one less in it since", has("ING-90004"), knew(2, 6, 7, 8, 25), ""},
		{"BIL-01/S208 saved after the sale", "update catalog.product set updated_at = '2100-01-01Z' where id = 1", knew(0, 6, 7, 8, 25), "1:product_changed 0:no_total "},
		{"BIL-01/S202 more lines than the bill has", class("dangerous"), func(b *Bill) { every(b); b.Checked.Lines = append(b.Checked.Lines, nil) }, "0:gates_unreadable " + all},
	} {
		if one.sql != "" {
			s.run(t, one.sql)
		}
		equal(t, one.what, s.everything(t, byte(i+1), with(sold(box()), one.is)), one.want)
	}
	s.run(t, class("dangerous")+"; update drugref.ingredient set code = 'ING-90006' where code = 'ING-00788'")
	equal(t, "BIL-01/S198 a register without one of the two", s.everything(t, 100, with(sold(box()), every)), rules)
	s.run(t, "update catalog.product set kind = 'herbal' where id = 2")
	equal(t, "BIL-01/S197 BIL-01/S198 only the line that it is about", s.everything(t, 101, with(sold(soaps(1, 1000), box()), every)), "2:drug_rules_unchecked ")
	equal(t, "BIL-01/S197 BIL-01/S206 one line that it did not look at, beside one that it did", s.everything(t, 102, with(sold(box(), box()), func(b *Bill) { every(b); b.Checked.Lines[1] = &CheckedLine{[]int{6, 7, 8, 25}, 1} })), "2:limit_unchecked 1:drug_rules_unchecked 2:drug_rules_unchecked ")
	equal(t, "BIL-01/S208 one line with more in it, beside one that is right", s.everything(t, 103, with(sold(soaps(1, 1000), box()), func(b *Bill) { every(b); b.Checked.Lines[1].Known = 0 })), "2:history_unchecked 2:limit_unchecked 2:drug_rules_unchecked ")
	s.run(t, class("general"))
	for i, of := range [][]string{{"ING-90004"}, {"ING-90004", "ING-90007"}, {"ING-90004", ""}, {""}, {"ING-00752", "ING-90005"}, {"ING-90005"}} { // the last ones are one ingredient
		s.run(t, has(of...))
		drugs := s.drugSet(t, till, nil).Data.Products
		its := drugs[slices.IndexFunc(drugs, func(p saleapi.ProductDrugs) bool { return p.Id == 1 })]
		got := s.everything(t, byte(110+i), with(sold(box()), knew(len(its.IngredientIds), 6, 7, 8, 25)))
		equal(t, "BIL-01/S208 a terminal with the data of the server counts as it does: "+strings.Join(of, " "), strings.ReplaceAll(strings.ReplaceAll(got, rules, ""), "1:tramadol_sold ", ""), "")
	}
}

// What cannot be read may be what somebody answered. SECRET stands for that.
func TestWhatABillSaysOfTheGatesThatCannotBeRead(t *testing.T) {
	s := setup(t)
	s.run(t, more+"; insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-90004', 'Madeup D', 'สมมติ', 1); update catalog.product set legal_class = 'general' where id = 1;"+has("ING-90004"))
	text := func(n int, checked string) string {
		b := bill(n, box())
		return strings.Replace(body(b), "{", "{"+checked, 1)
	}
	of := func(n int) string {
		return s.rows(t, "select coalesce(string_agg(why, ' ' order by c.id), '') from sale.sale_check c join sale.sale s on s.id = c.sale_id where s.event_id = '"+event(n)+"' and (why like 'gates%' or why like '%unchecked')")
	}
	const old = "history_unchecked drug_rules_unchecked"
	const right = `"checked":{"lines":[{"gates":[6,7,8,25],"known":1}],"asked":"none"},`
	for i, c := range []struct{ what, checked, want string }{
		{"BIL-01/S197 right", right, ""},
		{"BIL-01/S197 in capitals", strings.Replace(right, "checked", "CHECKED", 1), ""},
		{"BIL-01/S199 no data of drugs", `"checked":{"lines":[{"gates":[],"known":0}],"asked":"all"},`, old},
		{"BIL-01/S201 an older device", "", old},
		{"nothing", `"checked":null,`, "+"},
		{"no object", `"checked":"SECRET",`, "+"},
		{"a list", `"checked":[6,7,8,25],`, "+"},
		{"another field", `"checked":{"lines":[{"gates":[6,7,8,25],"known":1}],"asked":"none","answers":"SECRET"},`, "+"},
		{"a field twice", `"checked":{"lines":[{"gates":["SECRET"],"gates":[6,7,8,25],"known":1}],"asked":"none"},`, "+"},
		{"it is there twice", `"checked":"SECRET",` + right, "+"},
		{"twice, once in capitals", right + `"Checked":"SECRET",`, "+"},
		{"no lines", `"checked":{"asked":"none"},`, "+"},
		{"lines that are nothing", `"checked":{"lines":null,"asked":"none"},`, "+"},
		{"no gates", `"checked":{"lines":[{"known":1}],"asked":"none"},`, "+"},
		{"another field of a line", `"checked":{"lines":[{"gates":[6,7,8,25],"known":1,"found":"SECRET"}],"asked":"none"},`, "+"},
		{"not how many are known", `"checked":{"lines":[{"gates":[6,7,8,25]}],"asked":"none"},`, "+"},
		{"more than any product has", `"checked":{"lines":[{"gates":[6,7,8,25],"known":1112223334}],"asked":"none"},`, "+"},
		{"gates that are nothing", `"checked":{"lines":[{"gates":null,"known":1}],"asked":"none"},`, "+"},
		{"nothing of the history", `"checked":{"lines":[{"gates":[6,7,8,25],"known":1}]},`, "+"},
		{"another word", `"checked":{"lines":[{"gates":[6,7,8,25],"known":1}],"asked":"SECRET"},`, "+"},
		{"which topics", `"checked":{"lines":[{"gates":[6,7,8,25],"known":1}],"asked":["SECRET"]},`, "+"},
		{"a gate twice", `"checked":{"lines":[{"gates":[6,7,8,25,25],"known":1}],"asked":"none"},`, "+"},
		{"a gate as a text", `"checked":{"lines":[{"gates":["SECRET"],"known":1}],"asked":"none"},`, "+"},
		{"half a gate", `"checked":{"lines":[{"gates":[6.5],"known":1}],"asked":"none"},`, "+"},
		{"below any gate", `"checked":{"lines":[{"gates":[0],"known":1}],"asked":"none"},`, "+"},
		{"a number that may be another one", `"checked":{"lines":[{"gates":[1112223334],"known":1}],"asked":"none"},`, "+"},
	} {
		n := i + 1
		if c.want == "+" {
			c.what, c.want = "BIL-01/S202 "+c.what, GatesUnreadable+" "+old
		}
		sends := text(n, c.checked) // once, as it has the time
		for _, want := range []string{"recorded", "same"} {
			if got := s.send(t, 1, event(n), fmt.Sprint(n), sends); !strings.HasPrefix(got, `{"result":"`+want) {
				t.Errorf("%s: %s", c.what, got)
			}
		}
		equal(t, c.what, of(n), c.want)
	}
	if got := s.rows(t, "select content::text from sale.sale union all select content::text from sale.sale_other union all select convert_from(body, 'UTF8') from sale.sale_sent where body is not null"); strings.Contains(got, "SECRET") || strings.Contains(got, "1112223334") || !strings.Contains(got, `"checked"`) {
		t.Errorf("BIL-01/S202 it is kept: %s", got)
	}
	s.send(t, 1, event(4), "4", text(4, right))
	equal(t, "BIL-01/S201 a bill that is there keeps its reasons, whatever comes after it", of(4), old)
	asked := func(id int64) string {
		d := s.details(t, manager, id)
		return body(d.Asked) + ":" + body(d.Lines[0].IsNotCompared)
	}
	s.send(t, 1, event(99), "99", strings.Replace(text(99, `"checked":{"lines":[{"gates":[],"known":0}],"asked":"all"},`), fmt.Sprintf(`"rulesVersion":%d`, rulesVersion), `"rulesVersion":1`, 1))
	first := s.rows(t, "select string_agg(id::text, ' ' order by id) from sale.sale where event_id in ('"+event(1)+"', '"+event(3)+"', '"+event(4)+"', '"+event(6)+"', '"+event(99)+"')")
	var said []string
	for _, id := range strings.Fields(first) {
		n, _ := strconv.ParseInt(id, 10, 64)
		said = append(said, asked(n))
	}
	equal(t, "BIL-01/S203 BIL-01/S207 what the page gets: not asked, not compared, the bill does not say, it cannot be read, and other rules", strings.Join(said, " "), `"none":null "all":true null:null "unknown":null "unknown":null`)
}

func TestTheGatesThatATerminalMaySay(t *testing.T) {
	code, err := os.ReadFile("../../../packages/rules/src/gates/looked.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	line := regexp.MustCompile(`(?m)^ +const looked: .* = \[(.+)\]$`).FindSubmatch(code)
	if line == nil {
		t.Fatal("BIL-01/S199 looked.ts does not list its gates as this test reads them")
	}
	gates := []int{}
	for _, one := range regexp.MustCompile(`\[(\d+), `).FindAllSubmatch(line[1], -1) {
		gate, _ := strconv.Atoi(string(one[1]))
		gates = append(gates, gate)
	}
	equal(t, "BIL-01/S199 BIL-01/S202 the server believes other gates than looked.ts can say", fmt.Sprint(claimable), fmt.Sprint(gates))
	for _, gate := range claimable {
		if !slices.ContainsFunc(notBuilt, func(row gatesWithoutRules) bool { return slices.Contains(row.gates, gate) }) {
			t.Errorf("BIL-01/S204 the server looks at gate %d itself, so no bill may speak for it", gate)
		}
	}
	law, err := os.ReadFile("../../../packages/rules/src/gates/law.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	for name, its := range map[string]string{"Tramadol": tramadol, "Warfarin": warfarin} {
		if id := strings.TrimLeft(strings.TrimPrefix(its, "ING-"), "0"); !strings.Contains(string(law), fmt.Sprintf("{ id: %s, nameEn: '%s' }", id, name)) {
			t.Errorf("BIL-01/S198 law.ts has another number for %s than %s", name, its)
		}
	}
}

func TestGatesSayNothingOfCosts(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	before := s.everything(t, 1, sold(pieces(1, 1)))
	s.receive(t, 1, 1, 5, new("2099-12-31"), new(int64(50_000)))
	s.run(t, "update stock.lot set created_at = '2026-01-01Z'")
	equal(t, "BIL-01/S61 the same for a drug that cost more than it brought in", s.everything(t, 2, sold(pieces(1, 1))), before)
	equal(t, "BIL-01/S61 which is only for who may see costs", s.rows(t, "select string_agg(sale_id::text, ' ') from sale.sale_review where topic = 'below_cost'"), "2")
}
