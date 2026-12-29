package catalog

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mostQuick is how many quick buttons the page to sell on has in one shop.
const mostQuick = 24

var errNotInShop = problem.New(problem.NotFound, "not_in_shop", "สาขานี้ไม่ได้เปิดขายสินค้านี้")

// saveInShop begins to sell a product in this shop, or changes where it is kept, when to order it and whether
// it is a quick button.
func (s *Service) saveInShop(ctx context.Context, who db.Actor, id int64, in catalogapi.ProductInShopSave) error {
	place, ok := org.Detail(in.StoragePlace, 50)
	var wrong []problem.Field
	if !ok {
		wrong = append(wrong, problem.Field{Name: "storagePlace", Message: "ใส่ตู้และชั้น เช่น A-2 ไม่เกิน 50 ตัวอักษร หรือเว้นว่างถ้าไม่ได้ตั้ง"})
	}
	if in.ReorderPoint != nil && *in.ReorderPoint < 0 {
		wrong = append(wrong, problem.Field{Name: "reorderPoint", Message: "ใส่จำนวนเต็มตั้งแต่ 0 หรือเว้นว่างถ้าไม่ได้ตั้ง"})
	}
	if len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
			return err
		}
		p, err := s.lockInShop(ctx, tx, who.Shop, id)
		if err != nil {
			return err
		}
		now := p.shop
		wasQuick := now != nil && now.IsQuick
		isQuick := wasQuick
		if in.IsQuick != nil {
			isQuick = *in.IsQuick
		}
		action, version := productPutInShop, int32(0)
		if now != nil {
			if reflect.DeepEqual(now.StoragePlace, place) && reflect.DeepEqual(now.ReorderPoint, in.ReorderPoint) && isQuick == wasQuick { // also sent again, because the first answer was lost
				return nil
			}
			action, version = productShopChanged, now.Version
		}
		if version != in.Version || in.ReorderPoint != nil && in.BaseUnit != p.details.BaseUnit { // typed in a unit that has another name now
			return errChanged
		}
		if isQuick && !wasQuick {
			if err := mayAddQuick(ctx, tx, who.Shop); err != nil {
				return err
			}
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		return catalogdb.New(tx).SaveInShop(ctx, catalogdb.SaveInShopParams{Product: id, StoragePlace: place, ReorderPoint: in.ReorderPoint, IsQuick: isQuick, By: who.Staff})
	})
}

// mayAddQuick refuses one more quick button in a shop that has all of them, and says which it has. Until the end nobody else
// adds one there.
func mayAddQuick(ctx context.Context, tx *db.Tx, shop int64) error {
	q := catalogdb.New(tx)
	if err := q.LockQuick(ctx, shop); err != nil {
		return err
	}
	all, err := q.ListQuick(ctx, shop)
	if err != nil || len(all) < mostQuick {
		return err
	}
	names := make([]string, len(all))
	for i, p := range all {
		names[i] = p.TradeName
		if p.StrengthText != nil {
			names[i] += " " + *p.StrengthText
		}
		if p.Suspended {
			names[i] += " (ระงับขาย)"
		}
	}
	return problem.Wrong(problem.Field{Name: "isQuick", Message: fmt.Sprintf("ปุ่มขายบ่อยของสาขานี้เต็มแล้ว %d ตัว เอาตัวใดตัวหนึ่งออกก่อน ตอนนี้มี %s", len(all), strings.Join(names, " · "))})
}

// suspend stops selling a product in this shop, or sells it again.
func (s *Service) suspend(ctx context.Context, who db.Actor, id int64, in catalogapi.ProductSuspend) error {
	reason, ok := org.Detail(&in.Reason, 200)
	if !ok || reason == nil {
		return problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผล ไม่เกิน 200 ตัวอักษร"})
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
			return err
		}
		p, err := s.lockInShop(ctx, tx, who.Shop, id)
		if err != nil {
			return err
		}
		now := p.shop
		if now == nil {
			return errNotInShop
		}
		action, kept := productResumed, (*string)(nil)
		if in.Suspend {
			action, kept = productSuspended, reason
		}
		if reflect.DeepEqual(now.SuspendedBecause, kept) {
			return nil
		} else if now.Version != in.Version {
			return errChanged
		}
		if err := audit.Do(ctx, tx, action, *reason); err != nil {
			return err
		}
		return catalogdb.New(tx).Suspend(ctx, catalogdb.SuspendParams{Shop: who.Shop, Product: id, Reason: kept, By: who.Staff})
	})
}

// lockInShop locks the product, because there may be no row of this shop to lock, and so that nobody renames its base unit
// meanwhile. The shop part is nil when this shop does not sell it.
func (s *Service) lockInShop(ctx context.Context, tx *db.Tx, shop, id int64) (product, error) {
	if err := catalogdb.New(tx).LockProduct(ctx, id); err != nil {
		return product{}, err
	}
	return s.read(ctx, tx, shop, id)
}
