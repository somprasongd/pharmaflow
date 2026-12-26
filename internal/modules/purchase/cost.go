package purchase

import (
	"cmp"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
)

// whole is 100% in hundredths of a percent.
const whole = 10_000

// costsOf gives what all the goods of each line cost the shop, with what came free, in satang (docs/design/02 section 4
// and BUY-01). Nil: nobody can tell, which is not 0. No amount is above mostSatang, so nothing here is too big for int64.
func costsOf(d purchaseapi.GoodsReceiptDetails, vat org.VAT) []*int64 {
	costs, values, sum, all := make([]*int64, len(d.Lines)), make([]int64, len(d.Lines)), int64(0), true
	for i, l := range d.Lines {
		if l.LineTotal == nil || l.LineDiscount == nil || *l.LineDiscount > *l.LineTotal { // the last only in a draft
			all, values[i] = false, -1
			continue
		}
		values[i] = *l.LineTotal - *l.LineDiscount
		sum += values[i]
		if values[i] == 0 { // no discount and no tax changes that
			costs[i] = new(int64(0))
		}
	}
	multiply, divide, known := taxOf(d, vat)
	if !known || d.BillDiscount == nil || *d.BillDiscount > 0 && (!all || *d.BillDiscount > sum) {
		return costs
	}
	off := share(*d.BillDiscount, values)
	for i, v := range values {
		if v >= 0 {
			costs[i] = new((2*(v-off[i])*multiply + divide) / (2 * divide)) // half a satang goes up
		}
	}
	return costs
}

// taxOf is what an amount on the bill is multiplied with and divided by to be what the shop pays for good: without VAT
// when it is registered, because it gets that back, and otherwise with it. Not known: only when that would change it.
func taxOf(d purchaseapi.GoodsReceiptDetails, vat org.VAT) (multiply, divide int64, known bool) {
	rate := rateOf(d, vat)
	switch {
	case d.TaxMode == purchaseapi.TaxNone:
		return 1, 1, true
	case d.TaxMode == purchaseapi.TaxUnknown || vat.Registered == nil:
		return 0, 0, false
	case *vat.Registered == (d.TaxMode == purchaseapi.TaxAdded): // it says already what is asked for
		return 1, 1, true
	case rate == nil:
		return 0, 0, false
	case *vat.Registered:
		return whole, whole + int64(*rate), true
	}
	return whole + int64(*rate), whole, true
}

// rateOf is the rate of the bill, or else the one that the shop has.
func rateOf(d purchaseapi.GoodsReceiptDetails, vat org.VAT) *int32 {
	if d.VatRate != nil || d.TaxMode == purchaseapi.TaxNone || d.TaxMode == purchaseapi.TaxUnknown {
		return d.VatRate
	}
	return vat.Rate
}

// share splits a discount by value, so that the parts are together exactly the discount. What is left after every part is
// rounded down goes, one satang each, to the lines that lost most by that, and of equal ones to the first.
func share(discount int64, values []int64) []int64 {
	parts, lost, order, sum, left := make([]int64, len(values)), make([]int64, len(values)), make([]int, len(values)), int64(0), discount
	for _, v := range values {
		sum += v
	}
	if discount == 0 || sum <= 0 {
		return parts
	}
	for i, v := range values {
		parts[i], lost[i], order[i] = discount*v/sum, discount*v%sum, i
		left -= parts[i]
	}
	slices.SortStableFunc(order, func(a, b int) int { return cmp.Compare(lost[b], lost[a]) })
	for _, i := range order[:left] {
		parts[i]++
	}
	return parts
}
