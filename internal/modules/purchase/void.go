package purchase

import (
	"context"
	"errors"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

func (r receipt) isVoided() bool { return r.Status == string(purchaseapi.ReceiptVoided) }

// voiding is who voided a receipt, when and why. Nil: nobody did.
func (r receipt) voiding(ctx context.Context, from db.Reader) (*purchaseapi.GoodsReceiptVoiding, error) {
	if !r.isVoided() {
		return nil, nil
	}
	name, err := org.NameOf(ctx, from, *r.VoidedBy)
	if err != nil {
		return nil, err
	}
	n, err := stock.WaitAgain(ctx, from, r.refs())
	return &purchaseapi.GoodsReceiptVoiding{At: r.VoidedAt.Time, By: name, Reason: *r.VoidReason, WaitAgain: n}, err
}

// refuseVoided is nil for a receipt that nobody voided.
func refuseVoided(ctx context.Context, from db.Reader, one receipt) error {
	was, err := one.voiding(ctx, from)
	if err != nil || was == nil {
		return err
	}
	return problem.New(problem.Conflict, "receipt_voided", "ใบรับนี้ถูกยกเลิกไปแล้วโดย "+text(was.By)+" เปิดใบดูเวลาและเหตุผลได้")
}

func (s *Service) voidPreview(ctx context.Context, who db.Actor, id int64) (out purchaseapi.GoodsReceiptVoidPreview, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		one, err := readReceipt(ctx, r, id)
		if err != nil {
			return err
		} else if one.isDraft() {
			return errIsDraft
		} else if err := refuseVoided(ctx, r, one); err != nil {
			return err
		}
		short, again, err := s.stock.Voiding(ctx, r, one.refs())
		if err != nil {
			return err
		}
		if out.Short, err = shortLines(ctx, r, one, short); err != nil {
			return err
		}
		out.CanVoid, out.WaitAgain = len(short) == 0, int64(again)
		held, err := stock.HeldOf(ctx, r, one.refs())
		if err != nil {
			return err
		}
		out.KeptApart = byProduct(held)
		out.Prices, err = pricesSetBy(ctx, r, id)
		return err
	})
	return out, err
}

// voidReceipt takes the goods of a confirmed receipt out of stock again, all or nothing. Locks as confirmReceipt: the device,
// the receipt, and then the stock. short comes with errGoodsGone. The prices are read after the stock is locked: who takes a
// proposed price locks that too, so either it is among them or it comes too late.
func (s *Service) voidReceipt(ctx context.Context, who db.Actor, id int64, typed string) (out purchaseapi.GoodsReceiptVoided, short []purchaseapi.GoodsReceiptShortLine, err error) {
	reason, ok := org.Detail(&typed, 200)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.AdjustStock); err != nil {
			return err
		}
		q := purchasedb.New(tx)
		if err := q.LockReceipt(ctx, purchasedb.LockReceiptParams{Shop: who.Shop, ID: id}); err != nil {
			return err
		}
		one, err := readReceipt(ctx, tx, id)
		if err != nil {
			return err
		} else if one.isDraft() {
			return errIsDraft
		} else if !ok || reason == nil {
			return wrongReason()
		}
		if out.IsAgain = one.isVoided(); out.IsAgain && (*one.VoidedBy != who.Staff || *one.VoidReason != *reason) {
			return refuseVoided(ctx, tx, one)
		} else if !out.IsAgain {
			if err := audit.Do(ctx, tx, receiptVoided, ""); err != nil { // the voiding has the reason
				return err
			}
			if short, err = s.voidNow(ctx, tx, one, *reason); err != nil {
				return err
			}
			if one, err = readReceipt(ctx, tx, id); err != nil {
				return err
			}
		}
		was, err := one.voiding(ctx, tx)
		if err != nil {
			return err
		}
		out.Voided = *was
		out.Prices, err = pricesSetBy(ctx, tx, id)
		return err
	})
	return out, short, err
}

func wrongReason() error {
	return problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผลที่ยกเลิก ไม่เกิน 200 ตัวอักษร"})
}

// voidNow voids a receipt that is locked and not voided, for who said with audit.Do what this is. short comes with errGoodsGone.
func (s *Service) voidNow(ctx context.Context, tx *db.Tx, one receipt, reason string) (short []purchaseapi.GoodsReceiptShortLine, err error) {
	if err := purchasedb.New(tx).VoidReceipt(ctx, purchasedb.VoidReceiptParams{Receipt: one.ID, Reason: reason}); err != nil {
		return nil, err
	}
	err = s.stock.VoidReceived(ctx, tx, one.refs(), "ยกเลิกใบรับ "+*one.ReceiptNo)
	if lacks, is := errors.AsType[*stock.ShortError](err); is {
		if short, err = shortLines(ctx, tx, one, lacks.Lines); err == nil {
			err = errGoodsGone
		}
	}
	return short, err
}

// refs is what the stock calls the lines of a receipt.
func (r receipt) refs() (refs []string) {
	for _, l := range r.lines {
		refs = append(refs, refOf(l.ID))
	}
	return refs
}

func shortLines(ctx context.Context, r db.Reader, one receipt, short []stock.Short) ([]purchaseapi.GoodsReceiptShortLine, error) {
	all, refs := []purchaseapi.GoodsReceiptShortLine{}, one.refs()
	lots, err := stock.LotsOf(ctx, r, refs)
	if err != nil || len(short) == 0 {
		return all, err
	}
	for _, lacks := range short {
		i := slices.Index(refs, lacks.Ref)
		l := one.lines[i]
		all = append(all, purchaseapi.GoodsReceiptShortLine{Line: i, ProductId: l.ProductID, LotNo: lots[lacks.Ref].LotNo, Missing: lacks.Missing,
			Unit: purchaseapi.GoodsReceiptUnit{UnitId: *l.UnitID, UnitName: *l.UnitName, UnitFactor: *l.UnitFactor, BaseUnit: *l.BaseUnit}})
	}
	return all, nil
}

// pricesSetBy is each price that a receipt changed. Voiding leaves it: some may be sold for it already.
func pricesSetBy(ctx context.Context, r db.Reader, id int64) ([]purchaseapi.GoodsReceiptSetPrice, error) {
	rows, err := purchasedb.New(r).ListSetPrices(ctx, purchasedb.ListSetPricesParams{Shop: r.Actor().Shop, Receipt: id})
	all := []purchaseapi.GoodsReceiptSetPrice{}
	if err != nil || len(rows) == 0 {
		return all, err
	}
	products := []int64{}
	for _, p := range rows {
		products = append(products, p.ProductID)
	}
	units, err := catalog.UnitsOf(ctx, r, products)
	if err != nil {
		return nil, err
	}
	now := basis{}
	if now.prices, _, _, err = catalog.RetailOf(ctx, r, units); err != nil {
		return nil, err
	}
	for _, p := range rows {
		before := p.SeenSatang // confirmReceipt sets a price only while the shop asks what the person saw
		if p.DecidedAt.Valid { // but who takes a proposal may see another one than who typed it, or the same as the new one, and who declines it sets none
			var isSet bool
			if before, isSet, err = catalog.RetailBefore(ctx, r, p.UnitID, p.DecidedAt); err != nil {
				return nil, err
			} else if !isSet {
				continue
			}
		}
		all = append(all, purchaseapi.GoodsReceiptSetPrice{ProductId: p.ProductID, BeforeSatang: before, PriceSatang: p.PriceSatang, NowSatang: now.asked(p.UnitID),
			Unit: purchaseapi.GoodsReceiptUnit{UnitId: p.UnitID, UnitName: p.UnitName, UnitFactor: p.UnitFactor, BaseUnit: p.BaseUnit}})
	}
	return all, err
}
