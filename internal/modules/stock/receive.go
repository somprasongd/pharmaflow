package stock

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Receipt is one line of a document that brings goods into the shop.
type Receipt struct {
	Ref     string // the line of the document, such as purchase.goods_receipt_line:17. It must be the same when it is sent again
	Product int64
	Qty     int32   // with what came free
	LotNo   *string // cleaned with org.Detail
	Made    *string // 2026-12-31
	Expires *string // the last day on which it may be used
	Cost    *int64  // satang for all of Qty, after every discount. Nil: not known
}

// Receive makes one lot of each line, also when its number is there already, and returns the lots in the same order.
func (s *Service) Receive(ctx context.Context, tx *db.Tx, receipts []Receipt) ([]int64, error) {
	refs, products, least := []string{}, []int64{}, int32(1)
	for _, r := range receipts {
		refs, products, least = append(refs, r.Ref), append(products, r.Product), min(least, r.Qty)
	}
	if err := each(slices.Clone(refs), least); err != nil {
		return nil, err
	}
	before, err := begin(ctx, tx, products, refs)
	if err != nil {
		return nil, err
	}
	lots := []int64{}
	for _, r := range receipts {
		l := line{r.Ref, received}
		if was := before[l]; was != nil { // the rest of the lot may have been corrected since
			if was[0].ProductID != r.Product || was[0].QtyDelta != r.Qty {
				return nil, ErrOtherContent
			}
			lots = append(lots, was[0].LotID)
			continue
		}
		lot, err := stockdb.New(tx).AddLot(ctx, stockdb.AddLotParams{Product: r.Product, LotNo: r.LotNo, Made: r.Made, Expires: r.Expires, LineCost: r.Cost, Qty: r.Qty, By: by(tx)})
		if err != nil {
			return nil, err
		}
		if err := write(ctx, tx, l, nil, []moved{{lot, Sellable, r.Qty}}); err != nil {
			return nil, err
		}
		lots = append(lots, lot)
	}
	return lots, nil
}
