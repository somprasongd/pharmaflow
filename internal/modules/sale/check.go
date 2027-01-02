package sale

import (
	"context"
	"encoding/json"
	"maps"
	"math/big"
	"reflect"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	rulesVersion      = 27   // of packages/rules, whose prices priceBill gives. A test fails when it is another one there
	pharmacistCeiling = 1000 // hundredths of a percent, until a shop can set it (docs/design/02-flows-rules.md section 2). An owner has none, and others may give nothing
)

// said is what the bill says itself, whatever its time and prices were.
func said(b Bill) (all []ask) {
	add := func(is bool, line int, why string) { all = addTo(all, is, line, why) }
	add(b.RulesVersion != rulesVersion, 0, RulesOther)
	add(slices.ContainsFunc(b.Approvals, func(a Approval) bool { _, isRight := a.read(); return !isRight }), 0, ApprovalUnreadable)
	add(b.Checked != nil && (b.Checked.Asked == "" || b.RulesVersion == rulesVersion && !b.isBelieved()), 0, GatesUnreadable)
	add(b.InDate != nil && !b.InDate.isRight(len(b.Lines)), 0, InDateUnreadable)
	add(slices.ContainsFunc([]*string{b.Customer, b.BuyerCustomer}, func(key *string) bool { return key != nil && !isKey(*key) }), 0, CustomerUnreadable)
	all = append(all, ofPayments(b)...)
	for i, l := range b.Lines {
		add(l.From == catalog.FromMember, i+1, MemberPrice)
	}
	return all
}

func addTo(all []ask, is bool, line int, why string) []ask {
	if is {
		return append(all, ask{line, why})
	}
	return all
}

// found is what the server makes of a bill.
type found struct {
	asks      []ask
	sums      sums
	given     []given
	needsDuty bool    // something in it is, or may be, a drug that only a pharmacist on duty hands over
	who       []int64 // see pharmacistsOf
}

// sums are what it comes to. Each line that has a price is there by its number, and the whole bill as line 0.
type sums struct {
	lines          []int
	totals, shares []int64 // of a line: before the discount of the bill, and its part of that
	isWhole        bool    // else the parts are of a bill without what has no price, so they are not known
}

func (s *sums) add(line int, total, share int64) {
	s.lines, s.totals, s.shares = append(s.lines, line), append(s.totals, total), append(s.shares, share)
}

// lookAgain says what the server finds when it prices the bill again as of at, when it was sold. It only reads and takes no
// lock, and asks the database as often for one line as for a thousand, but for each new product once more. When it fails the bill stays, with CheckFailed: an
// error is only that the transaction is lost. event: of the bill. others: see strangers.
func lookAgain(ctx context.Context, tx *db.Tx, event pgtype.UUID, at time.Time, b added, others []int64) (all found, err error) {
	failed, err := tx.Try(ctx, func() (err error) {
		all, err = look(ctx, tx, event, at, b, others)
		return err
	})
	if failed != nil && err == nil {
		log.Error(ctx, "a bill could not be compared", log.Err(failed))
		return found{asks: []ask{{0, CheckFailed}}, given: ofSetPrices(b.Bill)}, nil
	}
	return all, err
}

func look(ctx context.Context, r db.Reader, event pgtype.UUID, at time.Time, news added, others []int64) (all found, err error) {
	b, units := news.Bill, news.units
	defer func() {
		if broke := recover(); broke != nil {
			err = log.Caught(broke)
		}
	}()
	then, err := org.AtTime(ctx, r, at, org.DrugBulkPrice, org.DrugItemDiscount, org.DrugBillDiscount)
	if err != nil {
		return all, err
	}
	people, err := org.PeopleAt(ctx, r, at, named(b))
	if err != nil {
		return all, err
	}
	for _, one := range others {
		delete(people, one) // so whom the bill means is NotHere
	}
	ids := make([]int64, len(b.Lines))
	of := make([]int64, len(b.Lines))   // a unit of the product of each line, also when the line has one of another product. 0: nobody knows the product
	main := make([]int64, len(b.Lines)) // the same of news.main
	for i, l := range b.Lines {
		ids[i] = l.Unit
		for _, u := range units {
			if u.Product == l.Product {
				of[i] = u.ID
			}
			if u.Product == news.main.Lines[i].Product {
				main[i] = u.ID
			}
		}
	}
	prices, err := catalog.UnitsToPrice(ctx, r, at, slices.Concat(ids, of, main))
	if err != nil {
		return all, err
	}
	for unit, since := range news.since {
		if since.After(at) { // sold before the server had the product, which was then what the device said
			first, err := catalog.UnitsToPrice(ctx, r, since, []int64{unit})
			if err != nil {
				return all, err
			}
			maps.Copy(prices, first)
		}
	}
	products := make([]*catalog.ToPrice, len(b.Lines))
	inShop := make([]*catalog.ToPrice, len(b.Lines)) // as the shop has them, whatever the bill says of their class
	mains := map[int64]catalog.ToPrice{}
	for i, unit := range main {
		u, isThere := prices[unit]
		isMerged := unit != of[i]
		if its, isIts := prices[of[i]]; isMerged && isThere && isIts {
			its.CannotSell = ofMain(its, u)
			prices[of[i]], mains[b.Lines[i].Product] = its, u
		}
		if isThere && (!u.IsChanged || isMerged) { // ProductChanged. Of the main one counts what it is now: who merged them said that it was that then too
			products[i], inShop[i] = &u, new(u)
			if slices.Contains(news.other, i) { // so nobody can tell which class is right
				u.Kind, u.NeedsPharmacist = new("drug"), true
			}
		}
	}
	approvals, isApproved, err := ofApprovals(ctx, r, event, at, news.sent, products, others)
	if err != nil {
		return all, err
	}
	asks, sums, given := ofPrices(b, then, people, isApproved, units, of, prices, mains)
	news.paper.isSeen = news.paper.seenBy(news.sent, event, people[amount(b.Seller)], products)
	gates, err := ofGates(ctx, r, at, news.main, units, products, news.paper)
	if err != nil {
		return all, err
	}
	needsDuty := slices.ContainsFunc(products, func(u *catalog.ToPrice) bool { return u != nil && mayBeControlled(*u) })
	return found{slices.Concat(ofShop(b.Shop, then), ofRounding(b, then), ofPeople(b, people, isApproved, given), approvals, asks, gates, ofNobody(b, people[amount(b.Seller)], inShop)), sums, given, needsDuty, pharmacistsOf(b, people[amount(b.Seller)], others)}, nil
}

// given is what somebody gave over a ceiling and nobody approved, for the owner to see later (docs/adr/0040-block-warn-or-review-later.md).
type given struct {
	line   int    // whose price somebody set. 0: the discount of the bill
	by     *int64 // as the bill says. Nil: it does not
	satang *int64 // less than normal. Nil: not known
}

// ofSetPrices are all prices that somebody set in a bill that nobody could compare.
func ofSetPrices(b Bill) (all []given) {
	for i, l := range b.Lines {
		if l.Override != nil {
			all = append(all, given{i + 1, l.OverrideBy, nil})
		}
	}
	return all
}

// readInDate reads what a bill of so many lines says of goods that had not expired, each time that it says it. Of what is not all right nothing is left, as in readChecked.
func readInDate(said []json.RawMessage, lines int) (d InDate) {
	if len(said) != 1 || !says(said[0], &d) || !d.isRight(min(lines, mostParts)) {
		return InDate{}
	}
	return d
}

// isRight: it says who, and each line once, of a bill with so many lines.
func (d InDate) isRight(lines int) bool {
	for i, line := range d.Lines {
		if line < 1 || line > lines || slices.Contains(d.Lines[:i], line) { // so there are never more than lines
			return false
		}
	}
	return amount(d.By) > 0 && len(d.Lines) > 0
}

// ofInDate are the lines of which somebody said that. No amount goes with it.
func ofInDate(b Bill) (all []given) {
	if b.InDate == nil || !b.InDate.isRight(len(b.Lines)) { // InDateUnreadable
		return nil
	}
	for _, line := range b.InDate.Lines {
		all = append(all, given{line, b.InDate.By, nil})
	}
	return all
}

func ofCeilings(b Bill, lines []pricedLine, isWhole bool, is atSale) (all []given) {
	off, isOver := new(int64), false
	for i, l := range lines {
		if by := b.Lines[i].OverrideBy; b.Lines[i].Override != nil && (l.normal.Total == nil && is.mayBeOver(b, amount(by)) || amount(l.less) > 0 && slices.Contains(l.over, amount(by))) {
			all = append(all, given{i + 1, by, l.less})
		}
		*off += amount(l.share)
		isOver = isOver || l.share != nil && slices.Contains(l.over, amount(b.Discount.By))
	}
	if !isWhole {
		off = nil
	}
	if isOver {
		all = append(all, given{0, b.Discount.By, off})
	}
	return all
}

// gifts are what somebody gave: the discount of the bill, on line 0, and each price that was set for a line. By nil: it does
// not say who.
func gifts(b Bill) (lines []int, by []*int64) {
	if d := b.Discount; d != nil && (amount(d.Satang) != 0 || d.Share != nil && *d.Share != 0) {
		lines, by = append(lines, 0), append(by, d.By)
	}
	for i, l := range b.Lines {
		if l.Override != nil {
			lines, by = append(lines, i+1), append(by, l.OverrideBy)
		}
	}
	return lines, by
}

// named are the people whom the bill names, one of them perhaps more than once.
func named(b Bill) (all []int64) {
	_, by := gifts(b)
	for _, p := range b.paid() {
		by = append(by, p.confirmer())
	}
	for _, one := range append(by, b.Seller) {
		if one != nil {
			all = append(all, *one)
		}
	}
	return all
}

// ofPeople says who might not do what the bill says that they did. Nothing of them is told but that. isApproved: somebody who may set a price
// approved all that were set. listed: a lower price among them needs no right, as the owner sees it.
func ofPeople(b Bill, people map[int64]org.Was, isApproved bool, listed []given) (all []ask) {
	add := func(is bool, line int, why string) { all = addTo(all, is, line, why) }
	if b.Seller != nil { // SellerUnknown
		who := people[*b.Seller]
		add(who.Standing == org.NotHere, 0, SellerNotHere)
		add(who.Standing == org.Closed, 0, SellerClosed)
		add(who.Standing == org.NobodyKnows, 0, SellerChanged)
		add(who.Standing == org.Worked && !who.May(org.Sell), 0, SellerNoRight)
	}
	for _, p := range b.paid() {
		if one := p.confirmer(); one != nil && !b.isSeller(*one) {
			who := people[*one]
			add(who.Standing == org.NotHere, 0, ConfirmerNotHere)
			add(who.Standing == org.Closed, 0, ConfirmerClosed)
			add(who.Standing == org.NobodyKnows, 0, ConfirmerChanged)
		}
	}
	lines, by := gifts(b)
	for i, line := range lines {
		if by[i] == nil {
			add(true, line, GiverUnknown)
			continue
		}
		who, isSeller := people[*by[i]], b.isSeller(*by[i])
		add(who.Standing == org.NotHere && !isSeller, line, GiverNotHere)
		add(who.Standing == org.Closed && !isSeller, line, GiverClosed)
		add(who.Standing == org.NobodyKnows && !isSeller, line, GiverChanged)
		isLower := slices.ContainsFunc(listed, func(g given) bool { return g.line == line && g.satang != nil })
		add(who.Standing == org.Worked && line > 0 && !who.May(org.ExceedDiscount) && !isApproved && !isLower, line, GiverNoRight)
	}
	return all
}

// limits are the ceilings of who gave something.
func limits(b Bill, people map[int64]org.Was) map[int64]limit {
	all := map[int64]limit{}
	for _, one := range named(b) {
		all[one] = limitOf(people[one])
	}
	return all
}

// limitOf says nothing of somebody whom nobody knows about: ofPeople did. Who may not go over a ceiling has that of a
// pharmacist, or none to give at all.
func limitOf(who org.Was) limit {
	switch {
	case who.Standing == org.NobodyKnows, who.Is(org.Owner) && who.May(org.ExceedDiscount):
		return limit{}
	case who.Is(org.Pharmacist):
		return limit{pharmacistCeiling, overCeiling}
	}
	return limit{0, overCeiling}
}

func ofShop(s Shop, then org.Then) (all []ask) {
	if then.IsShopChanged {
		return []ask{{0, ShopChanged}}
	}
	is := Shop{&then.Name, &then.LegalName, then.AddressShort, then.TaxAddress, then.Phone, then.LicenseNo, then.TaxID, then.TaxBranch, then.VatRegistered, then.VatRate}
	all = addTo(all, !reflect.DeepEqual([]any{s.VATRegistered, s.VATRate}, []any{is.VATRegistered, is.VATRate}), 0, VATOther)
	is.VATRegistered, is.VATRate = s.VATRegistered, s.VATRate
	return addTo(all, !reflect.DeepEqual(s, is), 0, ShopOther)
}

// ofRounding compares what was rounded off with what the shop had set. A bill that is not rounded is right in every shop.
func ofRounding(b Bill, then org.Then) []ask {
	switch {
	case amount(b.Rounding) == 0, !b.canBeRounded(): // ofPayments said the last
		return nil
	case then.IsRoundingChanged:
		return []ask{{0, StepChanged}}
	}
	return addTo(nil, !b.isRoundedTo(then.CashRounding), 0, RoundingWrong)
}

// ofPrices compares what the lines cost and whether they could be sold. of: a unit of the product of each line, as in look.
// isApproved: see ofApprovals.
func ofPrices(b Bill, then org.Then, people map[int64]org.Was, isApproved bool, units []catalog.Unit, of []int64, prices, mains map[int64]catalog.ToPrice) (all []ask, made sums, over []given) {
	add := func(is bool, line int, why string) { all = addTo(all, is, line, why) }
	opened := func(t org.Topic) bool { return slices.Contains(then.Open, string(t)) }
	is := atSale{units: prices, mains: mains, drugBulk: opened(org.DrugBulkPrice), drugItem: opened(org.DrugItemDiscount), drugBill: opened(org.DrugBillDiscount), people: limits(b, people), isApproved: isApproved}
	if is.seller = limitOf(people[amount(b.Seller)]); people[amount(b.Seller)].Standing == org.NobodyKnows {
		is.seller = limit{0, overCeiling} // so nobody can tell that it needs no proof
	}

	priced, hasWhy := b, make([]bool, len(b.Lines)) // it says already why it has no total
	priced.Lines = slices.Clone(b.Lines)
	for i, l := range b.Lines {
		u, isRight := prices[l.Unit], isUnitOf(units, l)
		product := prices[of[i]] // also when the line has a unit of another one. Nobody knows it: it says nothing, and ProductUnknown does
		add(product.IsChanged || product.IsShopChanged, i+1, ProductChanged)
		if !product.IsChanged {
			for _, why := range product.CannotSell { // what the product is, is still known when only the shop changed something
				add(!product.IsShopChanged || !ofShopOnly(why), i+1, why)
			}
		}
		isTopic := then.IsTopicChanged && (u.AsDrug() || is.what(l).AsDrug())
		add(isRight && isTopic, i+1, TopicChanged)
		if hasWhy[i] = !isRight || u.IsChanged || isTopic; hasWhy[i] {
			priced.Lines[i].Unit = -1 - int64(i) // no unit, and another one for each, so no other line counts it for a price by quantity
		}
		hasWhy[i] = hasWhy[i] || l.Qty < 1 // QtyWrong
	}
	out := priceBill(priced, is)

	differs := func(is bool, line int, why string) {
		if b.RulesVersion != rulesVersion {
			why = AmountByRules
		}
		add(is, line, why)
	}
	lines, asks := told(priced, out, is)
	for i, l := range lines {
		of := b.Lines[i]
		if l.total == nil {
			add(!hasWhy[i], i+1, l.why)
			continue
		}
		made.add(i+1, *l.total, amount(l.share))
		differs(of.Total != nil && (*of.Total != *l.total || of.From != l.from || !reflect.DeepEqual(of.Normal, l.normal.Total)), i+1, LineOther)
		differs(out.total != nil && amount(of.Discount) != amount(l.share), i+1, DiscountOther)
	}
	for _, a := range asks {
		add(a.why == normalUnknown, a.line, a.why) // the others are in over, for the owner and not for the queue
	}
	switch {
	case out.why == lineUnknown:
		add(true, 0, NoTotal)
	case out.total == nil:
		add(true, 0, out.why)
	default:
		differs(b.Total != nil && len(b.Lines) > 0 && *b.Total != *out.total, 0, TotalOther)
		if made.isWhole = len(b.Lines) > 0; made.isWhole {
			made.add(0, *out.total, 0)
		}
	}
	return all, made, ofCeilings(b, lines, out.total != nil, is)
}

// ofShopOnly: it is not about the product, but about whether this shop sells it.
func ofShopOnly(why string) bool {
	return why == string(saleapi.NotInShop) || why == string(saleapi.Suspended)
}

// isUnitOf: the product of the line has such a unit, with so many in it.
func isUnitOf(units []catalog.Unit, l Line) bool {
	return slices.ContainsFunc(units, func(u catalog.Unit) bool { return u.Product == l.Product && u.ID == l.Unit && u.Factor == l.Factor })
}

func amount(satang *int64) int64 {
	if satang == nil {
		return 0
	}
	return *satang
}

// below is how many whole satang less than its cost a line brought in: what was paid, with VAT, and all that the line cost, as gate 14 of packages/rules
// compares. 0: not less, or nobody can tell. cost: empty when a part of it is not known.
func below(l Line, total, off *int64, cost string) *big.Int {
	all, isKnown := new(big.Rat).SetString(cost)
	if total == nil || !isKnown {
		return new(big.Int)
	}
	paid := new(big.Rat).SetInt64(*total) // a device may say what is too much for an int64 when it is subtracted
	all.Sub(all, paid.Sub(paid, new(big.Rat).SetInt64(amount(off))))
	// stock.lot rounds the cost of one to 6 decimals. So 3 for 20 baht seem to cost a little more than that, and 3 for 10 baht a little less.
	all.Add(all, big.NewRat(int64(l.Qty)*int64(l.Factor), 2_000_000))
	if all.Sign() < 0 {
		return new(big.Int)
	}
	return new(big.Int).Quo(all.Num(), all.Denom())
}

// mostBelow is far more than any line costs. Of more nobody knows how much, so that what a broken device says cannot make a sum that is too large to read.
const mostBelow = 1_000_000_000_000

// ofCosts are the lines below their cost, by what the device says that they came to or by made, whichever is less. by: who sold it.
func ofCosts(b Bill, costs []string, made sums) (all []given) {
	for i, cost := range costs {
		l := b.Lines[i]
		low := below(l, l.Total, l.Discount, cost)
		if n := slices.Index(made.lines, i+1); n >= 0 {
			if ours := below(l, &made.totals[n], &made.shares[n], cost); ours.Cmp(low) > 0 {
				low = ours
			}
		}
		if low.Sign() == 0 {
			continue
		}
		one := given{i + 1, b.Seller, nil}
		if low.IsInt64() && low.Int64() < mostBelow {
			one.satang = new(low.Int64())
		}
		all = append(all, one)
	}
	return all
}
