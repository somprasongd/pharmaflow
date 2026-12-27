package sale

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/platform/money"
)

// billCases is test/cases/bill-discount.json, which the rules of the terminal in packages/rules have to give the same
// answers to. The file says what each field is.
type billCases struct {
	About    []string
	Products map[string]struct {
		Kind, IsInfantFormula          json.RawMessage // null is an answer, and nothing is not
		NeedsPharmacist, NamedLikeDrug *bool
		Retail, Member, From3, For3    *int64
	}
	Bills []struct {
		Name  string
		Lines []struct {
			Product  string
			Quantity *int32
			Override *int64
			Unit     string
		}
		Discount *struct {
			Satang *int64
			Share  *int32
		}
		Ceiling  any // a share, or unlimited
		IsMember bool
		Open     []string
		Want     []string
	}
}

type billCase struct {
	name string
	bill Bill
	is   atSale
	want []string
}

// readBillCases refuses what this side does not know, and what is missing: it would be left out of the test in silence.
func readBillCases(file []byte) (all []billCase, err error) {
	var in billCases
	from := json.NewDecoder(bytes.NewReader(file))
	from.DisallowUnknownFields()
	if err := from.Decode(&in); err != nil {
		return nil, err
	}
	products := map[string]catalog.ToPrice{}
	for name, p := range in.Products {
		if len(p.Kind) == 0 || len(p.IsInfantFormula) == 0 || p.NeedsPharmacist == nil || p.NamedLikeDrug == nil || p.From3 != nil && p.For3 != nil {
			return nil, errors.New("a product that does not say what it is, or has two prices for 3")
		}
		one := catalog.ToPrice{NeedsPharmacist: *p.NeedsPharmacist, NamedLikeDrug: *p.NamedLikeDrug}
		if err := errors.Join(json.Unmarshal(p.Kind, &one.Kind), json.Unmarshal(p.IsInfantFormula, &one.InfantFormula)); err != nil {
			return nil, err
		}
		for i, satang := range []*int64{p.Member, p.Retail, p.From3, p.For3} {
			if satang != nil {
				one.Prices = append(one.Prices, catalog.Price{ForMember: i == 0, MinQty: []int32{1, 1, 3, 3}[i], Satang: *satang, IsTotal: i == 3})
			}
		}
		products[name] = one
	}
	for _, b := range in.Bills {
		one := billCase{name: b.Name, want: b.Want, is: atSale{units: map[int64]catalog.ToPrice{}, isMember: b.IsMember}}
		units := []string{}
		for _, l := range b.Lines {
			product, isThere := products[l.Product]
			if !isThere || l.Quantity == nil {
				return nil, errors.New("a line of a product that is not there, or without a quantity")
			}
			unit := l.Product + "/" + l.Unit
			if !slices.Contains(units, unit) {
				units = append(units, unit)
			}
			id := int64(slices.Index(units, unit) + 1)
			one.is.units[id] = product
			one.bill.Lines = append(one.bill.Lines, Line{Unit: id, Qty: *l.Quantity, Override: l.Override})
		}
		if b.Discount != nil {
			one.bill.Discount = &Discount{Satang: b.Discount.Satang, Share: b.Discount.Share}
		}
		switch ceiling := b.Ceiling.(type) {
		case nil:
		case float64:
			if one.is.ceiling = new(int32(ceiling)); float64(*one.is.ceiling) != ceiling {
				return nil, errors.New("a ceiling that is no whole number")
			}
		default:
			if one.is.noCeiling = ceiling == "unlimited"; !one.is.noCeiling {
				return nil, errors.New("a ceiling that nobody knows")
			}
		}
		for _, topic := range b.Open {
			switch topic {
			case "drug_item_discount":
				one.is.drugItem = true
			case "drug_bill_discount":
				one.is.drugBill = true
			case "drug_bulk_price":
				one.is.drugBulk = true
			default:
				return nil, errors.New("a topic that nobody knows")
			}
		}
		if len(b.Lines) == 0 || len(b.Want) == 0 {
			return nil, errors.New("no cases")
		}
		all = append(all, one)
	}
	if len(all) == 0 {
		return nil, errors.New("no cases")
	}
	return all, nil
}

// inWords gives the answer in the words of the file.
func inWords(is pricedBill) (all []string) {
	for _, l := range is.lines {
		normal := "unknown"
		if l.normal.Total != nil {
			normal = fmt.Sprint(*l.normal.Total, " ", l.normal.From)
		}
		switch {
		case l.why == noLess:
			all = append(all, "refused: "+l.because)
			continue
		case l.total == nil:
			all = append(all, "unknown")
			continue
		case l.from == fromOverride:
			normal = fmt.Sprint(*l.total, " override of ", normal)
		}
		if l.noShare != "" {
			normal += ", no share: " + l.noShare
		} else if l.share != nil {
			normal += fmt.Sprint(", less ", *l.share)
		}
		all = append(all, normal)
	}
	asks := []string{}
	for _, a := range is.asks {
		who := fmt.Sprint("line ", a.line)
		if a.line == 0 {
			who = "bill"
		} else if a.why == normalUnknown {
			who += " (normal unknown)"
		}
		asks = append(asks, who)
	}
	switch {
	case is.why == tooLarge:
		return append(all, fmt.Sprint("at most ", is.most))
	case is.total == nil:
		return append(all, "unknown")
	case len(asks) > 0:
		return append(all, fmt.Sprint(*is.total, ", ask ", strings.Join(asks, " and ")))
	}
	return append(all, fmt.Sprint(*is.total))
}

func TestBillCasesThatTheTerminalHasToo(t *testing.T) {
	file, err := os.ReadFile("../../../test/cases/bill-discount.json") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	all, err := readBillCases(file)
	if err != nil {
		t.Fatalf("BIL-01/S22 %v", err)
	}
	for _, one := range all {
		if got := inWords(priceBill(one.bill, one.is)); !slices.Equal(got, one.want) {
			t.Errorf("BIL-01/S22 %s: %q, want %q", one.name, got, one.want)
		}
	}
}

func TestBillCasesThatSayNothing(t *testing.T) {
	const right = `{"products": {"x": {"kind": null, "isInfantFormula": null, "needsPharmacist": false, "namedLikeDrug": false, "retail": 1}},
		"bills": [{"lines": [{"product": "x", "quantity": 1}], "ceiling": 0, "open": ["drug_bulk_price"], "want": ["1 retail", "1"]}]}`
	if _, err := readBillCases([]byte(right)); err != nil {
		t.Fatalf("BIL-01/S22 %v", err)
	}
	for _, change := range [][2]string{{right, ""}, {right, "{}"}, {`"kind": null, `, ""}, {`"isInfantFormula": null, `, ""}, {`"needsPharmacist": false, `, ""}, {`, "namedLikeDrug": false`, ""}, {`"kind": null`, `"kind": 1`},
		{`"retail": 1`, `"retail": 1.5`}, {`"retail"`, `"wholesale"`}, {`"retail": 1`, `"from3": 1, "for3": 1`}, {`"product": "x"`, `"product": "y"`}, {`, "quantity": 1`, ""}, {`"quantity"`, `"qty"`}, {`{"product": "x", "quantity": 1}`, ""},
		{`"ceiling": 0`, `"ceiling": 0.5`}, {`"ceiling": 0`, `"ceiling": "none"`}, {`"ceiling": 0`, `"note": 0`}, {`"ceiling": 0`, `"discount": {"baht": 1}`}, {"drug_bulk_price", "drugs"}, {`"1 retail", "1"`, ""}} {
		if wrong := strings.Replace(right, change[0], change[1], 1); wrong == right {
			t.Fatalf("BIL-01/S22 %q is not there", change[0])
		} else if _, err := readBillCases([]byte(wrong)); err == nil {
			t.Errorf("BIL-01/S22 %s is taken for cases", wrong)
		}
	}
}

// soap costs so much for one, in units of its own.
func soap(satang ...int64) atSale {
	is := atSale{units: map[int64]catalog.ToPrice{}, noCeiling: true}
	for i, one := range satang {
		is.units[int64(i+1)] = catalog.ToPrice{Kind: new("cosmetic"), InfantFormula: new(false), Prices: []catalog.Price{{MinQty: 1, Satang: one}}}
	}
	return is
}

func answer(b Bill, is atSale) string { return strings.Join(inWords(priceBill(b, is)), ", ") }

// The same answers as in packages/rules/src/price/bill-discount.test.ts and line-price.test.ts, POS-02/S15 and POS-02/S6.
func TestLargestAmounts(t *testing.T) {
	const most = money.Most
	brush := soap(1)
	brush.units[1] = catalog.ToPrice{Kind: new("cosmetic"), InfantFormula: new(false), Prices: []catalog.Price{{MinQty: 2, Satang: most, IsTotal: true}}}
	ceiling := soap(most, most)
	ceiling.noCeiling, ceiling.ceiling = false, new(int32(5000))
	many, lines := soap(most), []Line{}
	for range 1100 { // together more than an int64 holds
		lines = append(lines, Line{Unit: int64(len(lines) + 1), Qty: 1})
		many.units[int64(len(lines))] = many.units[1]
	}
	if got := priceBill(Bill{Lines: lines}, many); got.total != nil || got.why != catalog.WrongInput {
		t.Errorf("BIL-01/S23 1100 lines of the most: %v %s", got.total, got.why)
	}
	for _, c := range []struct {
		name string
		bill Bill
		is   atSale
		want string
	}{
		{"an amount off", Bill{Lines: []Line{{Unit: 1, Qty: 1, Override: new(int64(most - 3))}, {Unit: 2, Qty: 1, Override: new(int64(3))}}, Discount: &Discount{Satang: new(int64(most - 1))}}, soap(10_000, 10_000),
			"9007199254740988 override of 10000 retail, less 9007199254740987, 3 override of 10000 retail, less 3, 1"},
		{"a share off", Bill{Lines: []Line{{Unit: 1, Qty: 1, Override: new(int64(8_501_902_976_210_697))}}, Discount: &Discount{Share: new(int32(6166))}}, soap(1), "8501902976210697 override of 1 retail, less 5242273375131515, 3259629601079182"},
		{"the most", Bill{Lines: []Line{{Unit: 1, Qty: 1}}}, soap(most), "9007199254740991 retail, 9007199254740991"},
		{"two of the most", Bill{Lines: []Line{{Unit: 1, Qty: 2}}}, soap(most), "unknown, unknown"},
		{"two lines of the most", Bill{Lines: []Line{{Unit: 1, Qty: 1}, {Unit: 2, Qty: 1}}}, soap(most, most), "9007199254740991 retail, 9007199254740991 retail, unknown"},
		{"a price for two on three lines", Bill{Lines: []Line{{Unit: 1, Qty: 1}, {Unit: 1, Qty: 1}}}, brush, "4503599627370496 quantity, 4503599627370495 quantity, 9007199254740991"},
		{"another price that is too much", Bill{Lines: []Line{{Unit: 1, Qty: 2, Override: new(int64(most))}}}, soap(1), "unknown, unknown"},
		{"half of it at the ceiling, and one more", Bill{Lines: []Line{{Unit: 1, Qty: 1, Override: new(int64(most/2 + 1))}, {Unit: 2, Qty: 1, Override: new(int64(most / 2))}}}, ceiling,
			"4503599627370496 override of 9007199254740991 retail, 4503599627370495 override of 9007199254740991 retail, 9007199254740991, ask line 2"},
	} {
		if got := answer(c.bill, c.is); got != c.want {
			t.Errorf("BIL-01/S23 %s: %s, want %s", c.name, got, c.want)
		}
	}
}

func TestBillsThatAreWrong(t *testing.T) {
	line, other := Line{Unit: 1, Qty: 2}, Line{Unit: 2, Qty: 1}
	for name, wrong := range map[string]Line{"a quantity of 0": {Unit: 1}, "a quantity below 0": {Unit: 1, Qty: -1}} {
		if got := answer(Bill{Lines: []Line{line, wrong, other}}, soap(100, 50)); got != "unknown, unknown, 50 retail, unknown" {
			t.Errorf("BIL-01/S24 %s beside a right one of the same: %s", name, got)
		}
	}
	for name, wrong := range map[string]Line{"no such unit": {Unit: 9, Qty: 1, Override: new(int64(5))}, "another price of 0": {Unit: 3, Qty: 1, Override: new(int64(0))}, "below 0": {Unit: 3, Qty: 1, Override: new(int64(-5))}} {
		got := priceBill(Bill{Lines: []Line{line, wrong}, Discount: &Discount{Satang: new(int64(1))}}, soap(100, 50, 50))
		if words := strings.Join(inWords(got), ", "); words != "200 retail, unknown, unknown" || got.why != lineUnknown || got.lines[1].why != catalog.WrongInput {
			t.Errorf("BIL-01/S24 %s: %s, %s, %s", name, words, got.why, got.lines[1].why)
		}
	}
	for name, d := range map[string]Discount{"nothing": {}, "both": {Satang: new(int64(1)), Share: new(int32(1))}, "below 0": {Satang: new(int64(-1))}, "too much to count": {Satang: new(int64(money.Most + 1))}, "a share below 0": {Share: new(int32(-1))}, "more than all": {Share: new(int32(10_001))}} {
		if got := priceBill(Bill{Lines: []Line{line}, Discount: &d}, soap(100)); got.total != nil || got.why != catalog.WrongInput {
			t.Errorf("BIL-01/S24 a discount of %s: %v %s", name, got.total, got.why)
		}
	}
	for _, ceiling := range []int32{-1, 10_001} {
		is := soap(100)
		is.noCeiling, is.ceiling = false, &ceiling
		if got := priceBill(Bill{Lines: []Line{line}}, is); got.total != nil || got.why != catalog.WrongInput {
			t.Errorf("BIL-01/S24 a ceiling of %d: %v %s", ceiling, got.total, got.why)
		}
	}
	said := line
	said.Total, said.Normal, said.Discount, said.From = new(int64(1)), new(int64(1)), new(int64(1)), fromOverride
	if got := answer(Bill{Lines: []Line{said}, Total: new(int64(1))}, soap(100)); got != "200 retail, 200" {
		t.Errorf("BIL-01/S24 what the device made of it counts: %s", got)
	}
	retired := soap(100)
	retired.units[1] = catalog.ToPrice{Kind: new("cosmetic"), IsRetired: true, Prices: retired.units[1].Prices}
	if got := answer(Bill{Lines: []Line{line, {Unit: 1, Qty: 1, Override: new(int64(5))}}}, retired); got != "unknown, 5 override of unknown, unknown" {
		t.Errorf("BIL-01/S24 a unit that is not used any more: %s", got)
	}
}

func TestPricesThatAreNone(t *testing.T) {
	is := soap(100)
	price := func(change func(*catalog.ToPrice), lines ...Line) string {
		one := catalog.ToPrice{Kind: new("food"), Prices: []catalog.Price{{MinQty: 1, Satang: 100}, {MinQty: 3, Satang: 1, IsTotal: true}}}
		change(&one)
		is.units[1] = one
		return answer(Bill{Lines: lines}, is)
	}
	one := Line{Unit: 1, Qty: 1}
	equal(t, "BIL-01/S24 less than a satang for a line", price(func(*catalog.ToPrice) {}, one, one, one), "1 quantity, unknown, unknown, unknown")
	equal(t, "BIL-01/S24 a kind that nobody knows", price(func(u *catalog.ToPrice) { u.Kind = new("tobacco") }, one), "unknown, unknown")
	equal(t, "BIL-01/S24 food that may be formula for infants has a price by quantity", price(func(*catalog.ToPrice) {}, Line{Unit: 1, Qty: 3}), "1 quantity, 1")
	equal(t, "BIL-01/S24 formula for infants has none", price(func(u *catalog.ToPrice) { u.InfantFormula = new(true) }, Line{Unit: 1, Qty: 3}), "300 retail, 300")
}

func TestOrderOfTheLines(t *testing.T) {
	is := soap(4000)
	is.units[1] = catalog.ToPrice{Kind: new("household"), InfantFormula: new(false), Prices: []catalog.Price{{MinQty: 3, Satang: 10_000, IsTotal: true}}}
	is.noCeiling, is.ceiling = false, new(int32(1000))
	one, lower := Line{Unit: 1, Qty: 1}, Line{Unit: 1, Qty: 1, Override: new(int64(3000))}
	for _, c := range []struct {
		lines []Line
		want  string
	}{
		{[]Line{lower, one, one}, "3000 override of 3334 quantity, 3333 quantity, 3333 quantity, 9666, ask line 1 and bill"},
		{[]Line{one, one, lower}, "3334 quantity, 3333 quantity, 3000 override of 3333 quantity, 9667"},
	} {
		if got := answer(Bill{Lines: c.lines}, is); got != c.want {
			t.Errorf("BIL-01/S25 %s, want %s", got, c.want)
		}
	}
}
