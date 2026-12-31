package sale

import (
	"cmp"
	"math/big"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/platform/money"
)

const wholeShare = 10_000 // shares are in hundredths of a percent

// atSale is what the server knows of the time of a sale, and does not ask the device. One entry for each unit, so it takes
// as many queries for one line as for a thousand.
type atSale struct {
	units                        map[int64]catalog.ToPrice
	mains                        map[int64]catalog.ToPrice // by the product of a line that was merged: the main one, which says what it is. The prices are its own
	isMember                     bool
	drugBulk, drugItem, drugBill bool   // which discounts for drugs the shop opened: org.DrugBulkPrice, DrugItemDiscount and DrugBillDiscount
	ceiling                      *int32 // the largest share that somebody who is not in people gives without approval, in hundredths of a percent. nil: not known, which counts as 0
	noCeiling                    bool
	people                       map[int64]limit // by the numbers of who gave a discount or set a price
	seller                       limit           // over this, what others gave needs a proof
	isApproved                   bool            // somebody who may go over every ceiling approved all of it, whoever gave it
}

// what is the product of a line, for whether it may have a discount.
func (is atSale) what(l Line) catalog.ToPrice {
	if main, isMerged := is.mains[l.Product]; isMerged {
		return main
	}
	return is.units[l.Unit]
}

// limit is the largest share that somebody gives without approval, and what is said of more. No why: any share will do, or somebody
// else says why not.
type limit struct {
	most int64
	why  string
}

func (l limit) isOver(less, normal *big.Int) bool {
	return l.why != "" && new(big.Int).Mul(less, big.NewInt(wholeShare)).Cmp(new(big.Int).Mul(normal, big.NewInt(l.most))) > 0
}

func (is atSale) limitOf(by int64) limit {
	if its, isThere := is.people[by]; isThere {
		return its
	}
	switch {
	case is.noCeiling:
		return limit{}
	case is.ceiling != nil:
		return limit{int64(*is.ceiling), overCeiling}
	}
	return limit{0, overCeiling}
}

// mayBeOver: by gave something that nobody can compare. Only who sold it and has no ceiling is surely not over one.
func (is atSale) mayBeOver(b Bill, by int64) bool {
	return !is.isApproved && (by == 0 || by != amount(b.Seller) || is.seller.why != "")
}

// pricedBill is what a bill costs, whatever the device said about that.
type pricedBill struct {
	lines []pricedLine
	total *int64 // nil: not known, and why says why
	why   string
	most  int64 // the largest discount that it can have, when why is tooLarge
	asks  []ask
}

type pricedLine struct {
	normal  catalog.LinePrice // without the price that somebody set
	total   *int64            // before the discount of the bill. nil: not known, and why says why
	why     string
	because string // which product gets no discount, when why is noLess
	from    string
	less    *int64  // what the other price takes off. nil: not known, because normal is not
	share   *int64  // its part of the discount of the bill. nil: it has none
	noShare string  // why not, although the bill has a discount
	over    []int64 // whose prices and discounts on it are for the owner to see: they are over a ceiling, or nobody can tell. 0: nobody says who
}

// ask is what somebody with the right to do so has to approve.
type ask struct {
	line int // from 1. 0: the discounts of the whole bill
	why  string
}

// These are the words of packages/rules too.
const (
	fromOverride = "override"

	lineUnknown = "line"               // a line has no total, and says why
	tooLarge    = "discount_too_large" // more than what may cost less
	noLess      = "no_discount"        // the price is lower, and this product gets no discount

	isFormula  = "infant_formula"
	isDrug     = "drug"
	mayFormula = "infant_formula_unknown"

	normalUnknown = "normal_unknown"
	overCeiling   = "over_ceiling"
)

// priceBill prices the lines, shares the discount of the bill among them, and says what somebody has to approve, as
// packages/rules/src/price does on the terminal (docs/design/02-flows-rules.md section 2, steps 1, 2 and 5). Of b it reads
// only what was sold, what the seller gave, and in which order. test/cases/bill-discount.json holds for both.
func priceBill(b Bill, is atSale) (out pricedBill) {
	if !isRight(b.Discount, is.ceiling) {
		return pricedBill{why: catalog.WrongInput}
	}
	bought := make([]catalog.Bought, len(b.Lines))
	for i, l := range b.Lines {
		bought[i] = catalog.Bought{Unit: l.Unit, Quantity: l.Qty}
	}
	for i, normal := range catalog.PriceLines(is.units, bought, is.isMember, is.drugBulk) {
		out.lines = append(out.lines, charge(b.Lines[i], normal, is))
	}
	return withDiscount(b, out.lines, is)
}

// withDiscount takes the discount of the bill off its lines. They may be a part of it, which was priced with all of it.
func withDiscount(b Bill, lines []pricedLine, is atSale) (out pricedBill) {
	out.lines = lines
	if slices.ContainsFunc(lines, func(l pricedLine) bool { return l.total == nil }) {
		out.why = lineUnknown
		return out
	}

	var total, value, most int64
	values, limits, why := make([]int64, len(out.lines)), make([]int64, len(out.lines)), make([]string, len(out.lines))
	for i, l := range out.lines {
		if total += *l.total; total > money.Most {
			out.why = catalog.WrongInput
			return out
		}
		u := is.what(b.Lines[i])
		if why[i] = noDiscount(u, is.drugBill); why[i] != "" {
			continue
		}
		values[i], limits[i] = *l.total, *l.total
		if u.AsDrug() { // for nothing it counts as a gift, which no topic or approval allows (section 12): a satang of it stays
			limits[i]--
		}
		value, most = value+values[i], most+limits[i]
	}
	off, isAsked := int64(0), false
	if d := b.Discount; d != nil && d.Share != nil { // rounded down, so that it is never more than the seller said or may give
		off, _, _ = money.Part(value, int64(*d.Share), wholeShare)
		isAsked = *d.Share > 0
	} else if d != nil {
		off, isAsked = *d.Satang, *d.Satang > 0
	}
	if off > most || most == 0 && isAsked {
		out.why, out.most = tooLarge, most
		return out
	}
	if isAsked {
		for i, share := range shareOut(off, value, values, limits) {
			if out.lines[i].noShare = why[i]; why[i] == "" {
				out.lines[i].share = &share
			}
		}
	}
	out.total, out.asks = new(total-off), toApprove(b, out.lines, off, value, values, is)
	return out
}

// told is what can be said of each line, and what somebody has to approve, of a bill that may have no total: what is wrong
// with one line or with the discount does not hide the others, as toldOf in packages/rules/src/gates/money.ts has it.
func told(b Bill, all pricedBill, is atSale) ([]pricedLine, []ask) {
	if all.total != nil {
		return all.lines, all.asks
	}
	if d := b.Discount; all.why != lineUnknown || d != nil && d.Share == nil { // a share is the same for any of the lines, and an amount is for all of them
		b.Discount = nil
	}
	if all.lines == nil { // the discount is none
		all.lines = priceBill(b, is).lines
	}
	part, lines, which := b, []pricedLine{}, []int{}
	part.Lines = nil
	for i, l := range all.lines {
		if l.total != nil {
			part.Lines, lines, which = append(part.Lines, b.Lines[i]), append(lines, l), append(which, i)
		}
	}
	some := withDiscount(part, lines, is)
	if some.total == nil { // too much for these lines, and perhaps not for all
		part.Discount = nil
		some = withDiscount(part, lines, is)
	}
	out, asks := slices.Clone(all.lines), []ask{}
	for n, i := range which {
		out[i] = some.lines[n]
	}
	for _, a := range some.asks {
		if a.line > 0 { // nobody knows what the whole bill is
			asks = append(asks, ask{which[a.line-1] + 1, a.why})
		}
	}
	return out, asks
}

func isRight(d *Discount, ceiling *int32) bool {
	isShare := func(n int32) bool { return n >= 0 && n <= wholeShare }
	if ceiling != nil && !isShare(*ceiling) {
		return false
	}
	return d == nil || d.Satang == nil && d.Share != nil && isShare(*d.Share) || d.Share == nil && d.Satang != nil && *d.Satang >= 0 && *d.Satang <= money.Most
}

// noDiscount says why a product gets no discount from the seller. isOpen: the shop opened this one for drugs. Formula for
// infants is food, and so may be what has no kind yet.
func noDiscount(u catalog.ToPrice, isOpen bool) string {
	switch {
	case u.InfantFormula != nil && *u.InfantFormula:
		return isFormula
	case u.AsDrug() && !isOpen:
		return isDrug
	case u.InfantFormula == nil && (u.Kind == nil || *u.Kind == "food"):
		return mayFormula
	}
	return ""
}

// charge uses the price that somebody set for a line, if there is one, in place of the normal one.
func charge(l Line, normal catalog.LinePrice, is atSale) pricedLine {
	out := pricedLine{normal: normal, total: normal.Total, why: normal.Why, from: normal.From}
	if normal.Why == catalog.WrongInput || l.Override == nil {
		if normal.Total != nil {
			out.less = new(int64)
		}
		return out
	}
	if *l.Override < 1 { // a shop cannot set a price of 0 either
		return pricedLine{normal: normal, why: catalog.WrongInput}
	}
	total, _, ok := money.Part(*l.Override, int64(l.Qty), 1)
	if !ok {
		return pricedLine{normal: normal, why: catalog.WrongInput}
	}
	out = pricedLine{normal: normal, total: &total, from: fromOverride}
	if normal.Total != nil {
		out.less = new(max(0, *normal.Total-total))
	}
	if out.less == nil || *out.less > 0 { // without a normal price nobody can tell that this is not less
		if because := noDiscount(is.what(l), is.drugItem); because != "" {
			return pricedLine{normal: normal, why: noLess, because: because}
		}
	}
	return out
}

// shareOut shares off by value, exactly. The satang that are left go to the largest rests, of two that are the same to the
// first, and past a line that is at its limit. off is never more than the limits together, and all is the values together.
func shareOut(off, all int64, values, limits []int64) []int64 {
	shares, rests, byRest, left := make([]int64, len(values)), make([]int64, len(values)), make([]int, len(values)), off
	for i, value := range values {
		shares[i], rests[i], _ = money.Part(off, value, max(1, all))
		left, byRest[i] = left-shares[i], i
	}
	slices.SortStableFunc(byRest, func(a, b int) int { return cmp.Compare(rests[b], rests[a]) })
	for left > 0 {
		for _, i := range byRest {
			if left > 0 && shares[i] < limits[i] {
				shares[i]++
				left--
			}
		}
	}
	return shares
}

// toApprove says what is over the ceiling of who gave it. With more than one of them, each is asked only for what they took off
// themselves. When all of it together is over the ceiling of the seller, what others gave needs a proof too. What a line gets of off counts here before it is rounded, or a discount of just the ceiling would be over it
// where the satang that are left go. So everything is times all, which is the values together.
func toApprove(b Bill, lines []pricedLine, off, all int64, values []int64, is atSale) (asks []ask) {
	times := func(a, b int64) *big.Int { return new(big.Int).Mul(big.NewInt(a), big.NewInt(b)) }
	type part struct {
		by           int64 // 0: nobody says who
		less, normal *big.Int
	}
	add := func(parts []part, by int64, less, normal *big.Int) []part {
		if less.Sign() == 0 { // neither a higher price nor a drug at its full price makes room
			return parts
		}
		for _, p := range parts {
			if p.by == by {
				p.less.Add(p.less, less)
				p.normal.Add(p.normal, normal)
				return parts
			}
		}
		return append(parts, part{by, new(big.Int).Set(less), new(big.Int).Set(normal)})
	}
	// tell: it is over a ceiling of who has this number. All of the bill is over one only when a line is.
	check := func(line int, parts []part, normal *big.Int, tell func(by int64)) {
		if is.isApproved {
			return
		}
		together, isOthers := new(big.Int), false
		for _, p := range parts {
			together.Add(together, p.less)
		}
		for _, p := range parts {
			if its := is.limitOf(p.by); its.isOver(p.less, p.normal) {
				asks = append(asks, ask{line, its.why})
				tell(p.by)
			}
			isOthers = isOthers || p.by != 0 && p.by != amount(b.Seller)
		}
		if isOthers && is.seller.isOver(together, normal) {
			asks = append(asks, ask{line, GiverUnproven})
			for _, p := range parts {
				tell(p.by)
			}
		}
	}
	all = max(1, all)
	discountBy, whole, ofWhole := int64(0), []part{}, new(big.Int)
	if b.Discount != nil {
		discountBy = amount(b.Discount.By)
	}
	for i, l := range lines {
		tell := func(by int64) { lines[i].over = append(lines[i].over, by) }
		if l.less == nil {
			if asks = append(asks, ask{i + 1, normalUnknown}); amount(l.share) > 0 && is.mayBeOver(b, discountBy) {
				tell(discountBy) // whoever set the price: see ofCeilings
			}
			continue
		}
		its, normal, none := []part{}, times(*l.normal.Total, all), new(big.Int)
		its = add(its, amount(b.Lines[i].OverrideBy), times(*l.less, all), normal)
		if share := times(off, values[i]); len(its) > 0 && its[0].by == discountBy {
			its = add(its, discountBy, share, none) // of the same line, whose price counts once
		} else {
			its = add(its, discountBy, share, normal)
		}
		check(i+1, its, normal, tell)
		if len(its) > 0 {
			ofWhole.Add(ofWhole, normal)
		}
		for _, p := range its {
			whole = add(whole, p.by, p.less, p.normal)
		}
	}
	check(0, whole, ofWhole, func(int64) {})
	return asks
}
