package stock

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Receipt is one line of a document that brings goods into the shop.
type Receipt struct {
	Ref     string // the line of the document, such as purchase.goods_receipt_line:17. It must be the same when it is sent again
	Product int64
	Qty     int32   // with what came free
	LotNo   *string // cleaned with org.Detail
	Made    *string // 2026-12-31
	Expires *string // the last day on which it may be used
	On      *string // the Thai day on which it came into the shop. Nil: today
	Cost    *int64  // satang for all of Qty, after every discount. Nil: not known
	Said    string  // whatever else the document says of it, only to see whether somebody changed that
}

// Received is the lot of a line. Again: the line came before, and its lot is as it was. A number, a date or a cost that
// differs this time is not saved, so the caller must say so.
type Received struct {
	Lot   int64
	Again bool
}

// Receive makes one lot of each line, also when its number is there already, and returns the lots in the same order.
func (s *Service) Receive(ctx context.Context, tx *db.Tx, receipts []Receipt) ([]Received, error) {
	refs, products, least := []string{}, []int64{}, int32(1)
	for _, r := range receipts {
		refs, products, least = append(refs, r.Ref), append(products, r.Product), min(least, r.Qty)
	}
	if err := each(slices.Clone(refs), least); err != nil {
		return nil, err
	}
	if err := christian(receipts); err != nil {
		return nil, err
	}
	before, err := begin(ctx, tx, products, refs)
	if err != nil {
		return nil, err
	}
	lots := []Received{}
	for _, r := range receipts {
		l := line{r.Ref, received}
		if was := before[l]; was != nil { // the rest of the lot may have been corrected since
			if was[0].ProductID != r.Product || was[0].QtyDelta != r.Qty {
				return nil, ErrOtherContent
			}
			lots = append(lots, Received{Lot: was[0].LotID, Again: true})
			continue
		}
		lot, err := stockdb.New(tx).AddLot(ctx, stockdb.AddLotParams{Product: r.Product, LotNo: r.LotNo, Made: r.Made, Expires: r.Expires, ReceivedOn: r.On, LineCost: r.Cost, Qty: r.Qty, By: by(tx)})
		if err != nil {
			return nil, err
		}
		if err := write(ctx, tx, l, nil, []moved{{lot, Sellable, r.Qty}}); err != nil {
			return nil, err
		}
		lots = append(lots, Received{Lot: lot})
	}
	return lots, nil
}

// christian refuses days of a Buddhist year, such as 2569-12-31: as a Christian year such a lot would never expire. It
// names the line of the request, counted from 0, and the day: 1.expires.
func christian(receipts []Receipt) error {
	wrong := []problem.Field{}
	for i, r := range receipts {
		for _, one := range []struct {
			name string
			text *string
		}{{"made", r.Made}, {"expires", r.Expires}} {
			if one.text == nil {
				continue
			}
			day, err := time.Parse(time.DateOnly, *one.text)
			if err != nil {
				return fmt.Errorf("stock: %d.%s is not a day such as 2026-12-31", i, one.name)
			} else if day.Year() >= 2400 {
				wrong = append(wrong, problem.Field{Name: fmt.Sprintf("%d.%s", i, one.name), Message: "ดูเหมือนปี พ.ศ. ต้องเป็นปี ค.ศ."})
			}
		}
	}
	if len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	return nil
}
