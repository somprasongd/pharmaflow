package catalog

import (
	"cmp"
	"math/big"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/platform/money"
)

// ToPrice is what the price of a unit goes by, in one shop at one time.
type ToPrice struct {
	Kind            *string // nil: nobody said
	LegalClass      *string // only of a drug. nil: nobody said, or it is none. No price goes by it
	HasIngredient   *bool   // nil: not known. No price goes by it either
	NeedsPharmacist bool    // before it can be sold, as when it was a drug before
	NamedLikeDrug   bool
	InfantFormula   *bool // nil: nobody said, which is not no. No product says it yet
	IsRetired       bool
	IsChanged       bool     // somebody saved the product after that time, so the three first may have been others. No price here goes by it
	IsShopChanged   bool     // the same of whether this shop sells it. Prices do not go by that
	CannotSell      []string // why nobody may sell it, whatever it costs: the reasons of catalog.cannot_sell, and class_without_rule
	Prices          []Price  // those that hold then, of each kind the smallest MinQty first
}

// Price is one that the shop set. A retail price for more than one is the price by quantity.
type Price struct {
	ForMember bool
	MinQty    int32
	Satang    int64
	IsTotal   bool // Satang is for MinQty of them together, such as 3 for 100 baht. Otherwise for one
}

// AsDrug says whether the rules for a drug hold for it: also while it may be one.
func (u ToPrice) AsDrug() bool {
	return u.Kind == nil || *u.Kind == drugKind || u.NeedsPharmacist || u.NamedLikeDrug
}

// uses says which prices besides the retail one it is sold for. drugBulk: the shop opened org.DrugBulkPrice. No topic lets
// members pay less for a drug, and nobody pays less for formula for infants.
func (u ToPrice) uses(drugBulk bool) (member, quantity bool) {
	mayBeLess := u.InfantFormula == nil || !*u.InfantFormula
	return mayBeLess && !u.AsDrug(), mayBeLess && (!u.AsDrug() || drugBulk)
}

// Bought is so many of one unit on one line.
type Bought struct {
	Unit     int64
	Quantity int32
}

// LinePrice is what a line costs before any discount. Satang for each Per of the unit is what the shop set, and From says
// which price that is.
type LinePrice struct {
	Total  *int64 // nil: not known, which is not 0. Why says why
	Why    string
	Satang int64
	Per    int64
	From   string
}

// These are the words of packages/rules too.
const (
	FromRetail   = "retail"
	FromQuantity = "quantity"
	FromMember   = "member"

	NoPrice    = "no_price"    // the unit has none that this buyer may have
	WrongInput = "wrong_input" // something is not what it can be, so nothing is priced
)

// PriceLines says what the lines of a bill cost: the least of what the buyer may have, where the price by quantity goes by
// all of the same unit in the bill (docs/design/02-flows-rules.md section 2, step 1, which says how the satang go). It is
// the only place on the server with this rule. The terminal has it in packages/rules/src/price, and test/cases/line-price.json
// and bill-discount.json hold for both. A line of a unit that is not in units is wrong.
func PriceLines(units map[int64]ToPrice, lines []Bought, isMember, drugBulk bool) []LinePrice {
	out, same := make([]LinePrice, len(lines)), map[int64][]int{}
	for i, l := range lines {
		same[l.Unit] = append(same[l.Unit], i)
	}
	for unit, its := range same {
		u, isRight := units[unit]
		var quantity int64 // of all its lines. No bill has so many that this is too much
		for _, i := range its {
			isRight = isRight && lines[i].Quantity > 0
			quantity += int64(lines[i].Quantity)
		}
		all := LinePrice{Why: WrongInput} // when one of them may be wrong, so may the price of each
		if isRight {
			all = u.price(quantity, isMember, drugBulk)
		}
		if all.Total == nil {
			for _, i := range its {
				out[i] = all
			}
			continue
		}

		// Each gets its part rounded down. The satang that are left go to the largest rests, of two that are the same to the
		// larger quantity, and then to the first. They are never more than the lines that have a rest.
		type part struct {
			line        int
			total, rest int64
		}
		parts, left := make([]part, len(its)), *all.Total
		for n, i := range its {
			total, rest, _ := money.Part(all.Satang, int64(lines[i].Quantity), all.Per) // of all of them it is not too much either
			parts[n] = part{i, total, rest}
			left -= total
		}
		slices.SortStableFunc(parts, func(a, b part) int {
			return cmp.Or(cmp.Compare(b.rest, a.rest), cmp.Compare(lines[b.line].Quantity, lines[a.line].Quantity))
		})
		for n, p := range parts {
			if int64(n) < left {
				p.total++
			}
			one := all
			if one.Total = &p.total; p.total < 1 { // less than a satang is no price
				one = LinePrice{Why: WrongInput}
			}
			out[p.line] = one
		}
	}
	return out
}

// price is what so many cost on one line.
func (u ToPrice) price(quantity int64, isMember, drugBulk bool) LinePrice {
	if u.Kind != nil && !slices.Contains(kinds, *u.Kind) || slices.ContainsFunc(u.Prices, func(p Price) bool { return p.Satang < 1 || p.MinQty < 1 }) {
		return LinePrice{Why: WrongInput}
	}
	out := LinePrice{Why: NoPrice}
	if u.IsRetired {
		return out
	}
	var best *big.Rat // of one unit, exactly
	member, byQuantity := u.uses(drugBulk)
	for _, from := range []string{FromRetail, FromMember, FromQuantity} { // of two that are the same the first
		for _, p := range u.Prices {
			if p.from() != from || int64(p.MinQty) > quantity || from == FromMember && (!member || !isMember) || from == FromQuantity && !byQuantity {
				continue
			}
			per := int64(1)
			if p.IsTotal {
				per = int64(p.MinQty)
			}
			if one := big.NewRat(p.Satang, per); best == nil || one.Cmp(best) < 0 {
				best, out = one, LinePrice{Satang: p.Satang, Per: per, From: from}
			}
		}
	}
	if best == nil {
		return out
	}
	// Rounded once, for the whole line, and half a satang up. So 3 for 100 baht are 100 baht, and 4 are 133.33.
	total, rest, ok := money.Part(out.Satang, quantity, out.Per)
	if 2*rest >= out.Per {
		total++
	}
	if !ok || total < 1 || total > money.Most {
		return LinePrice{Why: WrongInput}
	}
	out.Total = &total
	return out
}

func (p Price) from() string {
	switch {
	case p.ForMember:
		return FromMember
	case p.MinQty > 1:
		return FromQuantity
	}
	return FromRetail
}
