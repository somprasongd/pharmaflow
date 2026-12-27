package sale

import (
	"context"
	"math/big"
	"reflect"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

const (
	rulesVersion      = 6    // of packages/rules, whose prices priceBill gives. A test fails when it is another one there
	pharmacistCeiling = 1000 // hundredths of a percent, until a shop can set it (docs/design/02-flows-rules.md section 2). An owner has none, and others may give nothing
)

// said is what the bill says itself, whatever its time and prices were. costs: of each line, empty when not known.
func said(b Bill, costs []string) (all []ask) {
	add := func(is bool, line int, why string) { all = addTo(all, is, line, why) }
	add(b.RulesVersion != rulesVersion, 0, RulesOther)
	if c := b.Cash; c != nil && c.Amount != nil {
		add(b.Total != nil && *c.Amount != *b.Total, 0, PaidOther)
		isUnknown := c.Tendered == nil || c.Change == nil
		add(isUnknown, 0, ChangeUnknown)
		add(!isUnknown && (*c.Tendered < 0 || *c.Change < 0 || *c.Tendered-*c.Change != *c.Amount), 0, ChangeOther)
	}
	for i, l := range b.Lines {
		add(l.Override != nil, i+1, PriceSet)
		add(l.From == catalog.FromMember, i+1, MemberPrice)
		add(isBelow(l.Total, l.Discount, costs[i]), i+1, BelowCost)
	}
	return all
}

func addTo(all []ask, is bool, line int, why string) []ask {
	if is {
		return append(all, ask{line, why})
	}
	return all
}

// lookAgain says what the server finds when it prices the bill again as of at, when it was sold. It only reads and takes no
// lock, and asks the database as often for one line as for a thousand. When it fails the bill stays, with CheckFailed: an
// error is only that the transaction is lost.
func lookAgain(ctx context.Context, tx *db.Tx, at time.Time, b Bill, units []catalog.Unit, costs []string) (all []ask, err error) {
	failed, err := tx.Try(ctx, func() (err error) {
		all, err = look(ctx, tx, at, b, units, costs)
		return err
	})
	if failed != nil && err == nil {
		log.Error(ctx, "a bill could not be compared", log.Err(failed))
		return []ask{{0, CheckFailed}}, nil
	}
	return all, err
}

func look(ctx context.Context, r db.Reader, at time.Time, b Bill, units []catalog.Unit, costs []string) (all []ask, err error) {
	defer func() {
		if broke := recover(); broke != nil {
			err = log.Caught(broke)
		}
	}()
	then, err := org.AtTime(ctx, r, at, b.Seller, org.DrugBulkPrice, org.DrugItemDiscount, org.DrugBillDiscount)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(b.Lines))
	for i, l := range b.Lines {
		ids[i] = l.Unit
	}
	prices, err := catalog.UnitsToPrice(ctx, r, at, ids)
	if err != nil {
		return nil, err
	}
	return append(ofShop(b.Shop, then), ofPrices(b, then, units, prices, costs)...), nil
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

func ofPrices(b Bill, then org.Then, units []catalog.Unit, prices map[int64]catalog.ToPrice, costs []string) (all []ask) {
	add := func(is bool, line int, why string) { all = addTo(all, is, line, why) }
	opened := func(t org.Topic) bool { return slices.Contains(then.Open, string(t)) }
	is := atSale{units: prices, drugBulk: opened(org.DrugBulkPrice), drugItem: opened(org.DrugItemDiscount), drugBill: opened(org.DrugBillDiscount), noCeiling: slices.Contains(then.Roles, string(org.Owner))}
	if slices.Contains(then.Roles, string(org.Pharmacist)) {
		is.ceiling = new(int32(pharmacistCeiling))
	}

	priced, hasWhy := b, make([]bool, len(b.Lines)) // it says already why it has no total
	priced.Lines = slices.Clone(b.Lines)
	for i, l := range b.Lines {
		u, isRight := prices[l.Unit], isUnitOf(units, l)
		add(isRight && u.IsChanged, i+1, ProductChanged)
		add(isRight && then.IsTopicChanged && u.AsDrug(), i+1, TopicChanged)
		if hasWhy[i] = !isRight || u.IsChanged || then.IsTopicChanged && u.AsDrug(); hasWhy[i] {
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
		differs(of.Total != nil && (*of.Total != *l.total || of.From != l.from || !reflect.DeepEqual(of.Normal, l.normal.Total)), i+1, LineOther)
		differs(out.total != nil && amount(of.Discount) != amount(l.share), i+1, DiscountOther)
		add(isBelow(l.total, l.share, costs[i]), i+1, BelowCost)
	}
	for _, a := range asks {
		add(true, a.line, a.why)
	}
	switch {
	case out.why == lineUnknown:
		add(true, 0, NoTotal)
	case out.total == nil:
		add(true, 0, out.why)
	default:
		differs(b.Total != nil && len(b.Lines) > 0 && *b.Total != *out.total, 0, TotalOther)
	}
	return all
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

// isBelow compares as gate 14 of packages/rules does: what was paid, with VAT, and all that the line cost.
func isBelow(total, off *int64, cost string) bool {
	all, isKnown := new(big.Rat).SetString(cost)
	if total == nil || !isKnown {
		return false
	}
	paid := new(big.Rat).SetInt64(*total) // a device may say what is too much for an int64 when it is subtracted
	return paid.Sub(paid, new(big.Rat).SetInt64(amount(off))).Cmp(all) < 0
}
