package purchase

import (
	"fmt"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
)

// typed is an amount as a test writes it, in satang. Below 0: not known.
func typed(n int64) *int64 {
	if n < 0 {
		return nil
	}
	return &n
}

// said writes amounts so that one that is not known never looks like 0.
func said(all []*int64) string {
	texts := []string{}
	for _, n := range all {
		if n == nil {
			texts = append(texts, "?")
		} else {
			texts = append(texts, fmt.Sprint(*n))
		}
	}
	return strings.Join(texts, " ")
}

func TestCostOfEachLine(t *testing.T) {
	registered, not, unknown := org.VAT{Registered: new(true), Rate: new(int32(700))}, org.VAT{Registered: new(false)}, org.VAT{}
	const none, included, added = purchaseapi.TaxNone, purchaseapi.TaxIncluded, purchaseapi.TaxAdded
	type lines [][2]int64 // the total and the discount of each
	for _, one := range []struct {
		scenario string
		vat      org.VAT
		mode     purchaseapi.TaxMode
		rate     int32 // of the bill
		discount int64
		lines    lines
		want     string
	}{
		{"BUY-01/S10 registered, with VAT", registered, included, -1, 0, lines{{10700, 0}, {10000, 0}}, "10000 9346"}, // 9345.79
		{"BUY-01/S10 registered, VAT at the end", registered, added, -1, 0, lines{{10000, 0}}, "10000"},
		{"BUY-01/S10 registered, no VAT", registered, none, -1, 0, lines{{10700, 0}}, "10700"},
		{"BUY-01/S10 not registered, with VAT", not, included, -1, 0, lines{{10700, 0}}, "10700"},
		{"BUY-01/S10 not registered, VAT at the end", not, added, 700, 0, lines{{10000, 0}, {50, 0}}, "10700 54"}, // 53.5 goes up
		{"BUY-01/S10 not registered, no VAT", not, none, -1, 0, lines{{10700, 0}}, "10700"},
		{"BUY-01/S10 the rate of the bill goes first", registered, included, 1000, 0, lines{{11000, 0}}, "10000"},

		{"BUY-01/S11 what is left goes to the first of equal ones", not, none, -1, 1000, lines{{10000, 0}, {10000, 0}, {10000, 0}}, "9666 9667 9667"},
		{"BUY-01/S11 what is left goes to who lost most", not, none, -1, 1001, lines{{2000, 0}, {3000, 0}, {5500, 500}}, "1800 2700 4499"}, // 200.2, 300.3 and 500.5
		{"BUY-01/S11 all of it", not, none, -1, 300, lines{{100, 0}, {200, 0}}, "0 0"},
		{"BUY-01/S11 the biggest amounts", not, none, -1, 1e9, lines{{1e9, 0}, {1e9, 0}}, "500000000 500000000"},
		{"BUY-01/S11 before the VAT", registered, included, -1, 1070, lines{{10700, 0}, {10700, 0}}, "9500 9500"},

		{"BUY-01/S12 one total", not, none, -1, 0, lines{{-1, 0}, {10000, 0}}, "? 10000"},
		{"BUY-01/S12 one discount", not, none, -1, 0, lines{{10000, -1}, {10000, 0}}, "? 10000"},
		{"BUY-01/S12 nobody can share the discount", not, none, -1, 100, lines{{-1, 0}, {10000, 0}, {0, 0}}, "? ? 0"},
		{"BUY-01/S12 the discount of the bill", not, none, -1, -1, lines{{10000, 0}, {0, 0}}, "? 0"},
		{"BUY-01/S12 the kind of tax", registered, purchaseapi.TaxUnknown, -1, 0, lines{{10000, 0}, {0, 0}}, "? 0"},
		{"BUY-01/S12 whether the shop is registered", unknown, included, 700, 0, lines{{10000, 0}}, "?"},
		{"BUY-01/S12 it does not matter without VAT", unknown, none, -1, 0, lines{{10000, 0}}, "10000"},
		{"BUY-01/S12 the rate, registered", org.VAT{Registered: new(true)}, included, -1, 0, lines{{10000, 0}}, "?"},
		{"BUY-01/S12 the rate, not registered", not, added, -1, 0, lines{{10000, 0}}, "?"},
		{"BUY-01/S12 a draft with too much discount", not, none, -1, 3, lines{{0, 2}, {0, 2}, {0, 2}, {10, 0}}, "? ? ? ?"},
		{"BUY-01/S13 free", registered, included, -1, 0, lines{{0, 0}}, "0"},
	} {
		d := purchaseapi.GoodsReceiptDetails{TaxMode: one.mode, BillDiscount: typed(one.discount)}
		if one.rate >= 0 {
			d.VatRate = new(one.rate)
		}
		for _, l := range one.lines {
			d.Lines = append(d.Lines, purchaseapi.GoodsReceiptLine{LineTotal: typed(l[0]), LineDiscount: typed(l[1])})
		}
		equal(t, one.scenario, said(costsOf(d, one.vat)), one.want)
	}
	equal(t, "BUY-01/S11 as the scenario says", fmt.Sprint(share(1000, []int64{10000, 10000, 10000}), share(1001, []int64{2000, 3000, 5000})), "[334 333 333] [200 300 501]")
}
