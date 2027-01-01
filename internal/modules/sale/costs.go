package sale

import (
	"context"
	"math/big"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// LineCost is what a line of a bill cost, by all that is known now.
type LineCost struct {
	Satang *string // for all of it, with up to 6 decimals, as a lot keeps the cost of one. Nil: not known, also when only a part is
	// In the base unit, and both 0 when Satang is nil, so that nobody takes a part for the whole.
	Later    int32 // got a lot, and with it this cost, from a receipt after the sale
	Returned int32 // came back before it had a lot, so it is not in Satang
}

// CostsNow is the only place that says what the lines of bills cost: the lots that were recorded with the sale, and those that filled what they lacked since. The bill
// itself never changes, so a cost that becomes known later is one of the day of the sale. It gives the lines of each of these bills of the shop in their order, and reads as
// often for a thousand bills as for one. Only for who may see costs.
func CostsNow(ctx context.Context, r db.Reader, bills []int64) (map[int64][]LineCost, error) {
	rows, err := saledb.New(r).LineCosts(ctx, saledb.LineCostsParams{Shop: r.Actor().Shop, Sales: bills})
	if err != nil {
		return nil, err
	}
	refs := []string{}
	for _, l := range rows {
		if l.QtyBase != nil && l.Taken < *l.QtyBase {
			refs = append(refs, refOf(l.ID))
		}
	}
	since := map[string]stock.Since{}
	if len(refs) > 0 {
		if since, err = stock.FilledSince(ctx, r, refs); err != nil {
			return nil, err
		}
	}
	all := make(map[int64][]LineCost, len(bills))
	for _, l := range rows {
		one, later := LineCost{}, since[refOf(l.ID)]
		if l.QtyBase != nil && l.Known+later.Known+later.Dropped == *l.QtyBase {
			one = LineCost{Satang: new(plus(l.Cost, later.Cost)), Later: later.Qty, Returned: later.Dropped}
		}
		all[l.SaleID] = append(all[l.SaleID], one)
	}
	return all, nil
}

// plus adds two costs without rounding: neither has more than 6 decimals. later is empty when nothing was lacking.
func plus(sold, later string) string {
	if later == "" {
		return sold
	}
	a, _ := new(big.Rat).SetString(sold) // both are numerics of the database
	b, _ := new(big.Rat).SetString(later)
	return strings.TrimSuffix(strings.TrimRight(a.Add(a, b).FloatString(6), "0"), ".")
}
