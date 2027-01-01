package purchase

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// came is what a confirmed receipt brought into stock.
func (r receipt) came(ctx context.Context, from db.Reader) (stock.Came, error) {
	lots, err := stock.LotsOf(ctx, from, r.refs())
	out := stock.Came{Products: productsOf(r.details)}
	for _, l := range lots {
		out.Lots = append(out.Lots, l.ID)
	}
	return out, err
}

// toFill is for a receipt that is confirmed and not voided. Nil: nothing.
func (r receipt) toFill(ctx context.Context, from db.Reader) (*purchaseapi.GoodsReceiptToFill, error) {
	came, err := r.came(ctx, from)
	if err != nil {
		return nil, err
	}
	late, err := stock.LateFor(ctx, from, came)
	if err != nil || late.Lines == 0 {
		return nil, err
	}
	return &purchaseapi.GoodsReceiptToFill{Lines: late.Lines, Partly: late.Partly, Later: late.Later}, nil
}

// fillSold says that what was sold before the day of a receipt came from it. Locks as voidReceipt: the device, the receipt, and then the stock.
func (s *Service) fillSold(ctx context.Context, who db.Actor, id int64, key [16]byte, asked int64) (out purchaseapi.GoodsReceiptSoldFilled, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if _, err := lockReceiver(ctx, tx); err != nil {
			return err
		}
		if err := purchasedb.New(tx).LockReceipt(ctx, purchasedb.LockReceiptParams{Shop: who.Shop, ID: id}); err != nil {
			return err
		}
		one, err := readReceipt(ctx, tx, id)
		if err != nil {
			return err
		} else if one.isDraft() {
			return errIsDraft
		} else if err := refuseVoided(ctx, tx, one); err != nil { // also for what filled before that, as it was undone
			return err
		}
		came, err := one.came(ctx, tx)
		if err != nil {
			return err
		}
		n, isAgain, err := stock.LateFilled(ctx, tx, key, came)
		if err == nil && !isAgain {
			n, err = s.stock.FillLate(ctx, tx, key, asked, came)
		}
		if err != nil {
			return err
		}
		apart, err := stock.LateToKeepApart(ctx, tx, key, came, KeptFrom)
		out = purchaseapi.GoodsReceiptSoldFilled{Closed: n.Closed, Partly: n.Partly, StillOpen: n.StillOpen, ToKeepApart: byProduct(apart)}
		return err
	})
	return out, err
}
