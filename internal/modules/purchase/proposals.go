package purchase

import (
	"context"
	"fmt"
	"reflect"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errNoProposal = problem.New(problem.NotFound, "price_proposal_not_found", "ไม่พบข้อเสนอราคานี้")
var errVoidedProposal = problem.New(problem.Conflict, "receipt_voided", "ใบรับที่เสนอราคานี้ถูกยกเลิกแล้ว จึงไม่ต้องตัดสิน ราคาไม่เปลี่ยน")

// CountProposals is how many new prices from receipts of this shop wait for a decision.
func CountProposals(ctx context.Context, r db.Reader) (int64, error) {
	return purchasedb.New(r).CountProposals(ctx, r.Actor().Shop)
}

func (s *Service) proposals(ctx context.Context, who db.Actor, before *int64) (out purchaseapi.PriceProposalPage, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		rows, err := purchasedb.New(r).ListProposals(ctx, purchasedb.ListProposalsParams{Shop: who.Shop, Before: before, Most: onPage + 1})
		if err != nil {
			return err
		}
		if len(rows) > onPage {
			rows = rows[:onPage]
			out.Next = &rows[onPage-1].ID
		}
		out.Proposals, _, err = proposalsNow(ctx, r, rows)
		return err
	})
	return out, err
}

// proposalsNow puts next to each new price what there is now, and says when that was.
func proposalsNow(ctx context.Context, r db.Reader, rows []purchasedb.ListProposalsRow) (all []purchaseapi.PriceProposal, at time.Time, err error) {
	all = []purchaseapi.PriceProposal{}
	products, receipts, names := []int64{}, []int64{}, map[int64]*string{}
	for _, p := range rows {
		products, receipts = append(products, p.ProductID), append(receipts, p.ReceiptID)
		for _, staff := range []int64{p.CreatedBy, p.UpdatedBy} {
			if _, known := names[staff]; !known {
				if names[staff], err = org.NameOf(ctx, r, staff); err != nil {
					return nil, at, err
				}
			}
		}
	}
	b := basis{}
	if b.units, err = catalog.UnitsOf(ctx, r, products); err != nil {
		return nil, at, err
	}
	if b.prices, b.next, at, err = catalog.RetailOf(ctx, r, b.units); err != nil {
		return nil, at, err
	}
	if b.times, err = org.UnusualTimesOf(ctx, r); err != nil {
		return nil, at, err
	}
	goods, err := catalog.OnShelf(ctx, r, products)
	if err != nil {
		return nil, at, err
	}
	paid, err := purchasedb.New(r).ListPaid(ctx, purchasedb.ListPaidParams{Shop: r.Actor().Shop, Receipts: receipts})
	if err != nil {
		return nil, at, err
	}
	for _, p := range rows {
		one := purchaseapi.PriceProposal{Id: p.ID, ReceiptId: p.ReceiptID, ReceiptNo: p.ReceiptNo, ProposedAt: p.ConfirmedAt.Time, ProductId: p.ProductID, TradeName: goods[p.ProductID].TradeName, StrengthText: goods[p.ProductID].Strength,
			Unit:    purchaseapi.GoodsReceiptUnit{UnitId: p.UnitID, UnitName: p.UnitName, UnitFactor: p.UnitFactor, BaseUnit: p.BaseUnit},
			UnitNow: unitNow(b.units, p.UnitID), ThenSatang: p.SeenSatang, NowSatang: b.asked(p.UnitID), PriceSatang: p.PriceSatang, IsUnusual: b.isFarFrom(paid, p), KeyedBy: names[p.CreatedBy], SavedBy: names[p.UpdatedBy]}
		if one.UnitNow != nil && one.UnitNow.UnitId == p.UnitID {
			one.Next = b.nextOf(p.UnitID)
		}
		all = append(all, one)
	}
	return all, at, nil
}

// isFarFrom compares a new price with what its own receipt cost, and never with a later one: who may not see costs could
// find that out by keying one price after the other. Nil: the cost of a line is not known, and no other is far from it.
func (b basis) isFarFrom(paid []purchasedb.ListPaidRow, p purchasedb.ListProposalsRow) *bool {
	isKnown, isFar := true, (*bool)(nil)
	for _, l := range paid {
		switch {
		case l.ReceiptID != p.ReceiptID || l.ProductID != p.ProductID:
		case l.CostNet == nil:
			isKnown = false
		case b.isOdd(p.PriceSatang, p.UnitFactor, *l.CostNet, l.Qty):
			return new(true)
		default:
			isFar = new(false)
		}
	}
	if !isKnown {
		return nil
	}
	return isFar
}

// decide takes or declines a new price. Locks as confirmReceipt: the products, so that who sets a price or changes a unit
// waits, and then the stock, so that of two who decide, or one who confirms a receipt with a price, the second sees the first.
func (s *Service) decide(ctx context.Context, who db.Actor, id int64, in purchaseapi.PriceDecision) error {
	reason, ok := org.Detail(in.Reason, 200)
	if !ok || in.IsTaken && reason != nil {
		return problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผลได้เฉพาะตอนไม่รับ ไม่เกิน 200 ตัวอักษร หรือเว้นว่าง"})
	} else if in.IsTaken && in.Seen == nil {
		return problem.Wrong(problem.Field{Name: "seen", Message: "ส่งราคาตอนนี้และราคาที่เสนอที่จอแสดงมาด้วย"})
	}
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.PriceOnReceipt); err != nil {
			return err
		}
		q := purchasedb.New(tx)
		product, err := q.ProductOfProposal(ctx, purchasedb.ProductOfProposalParams{Shop: who.Shop, ID: id})
		if db.NoRow(err) {
			return errNoProposal
		} else if err != nil {
			return err
		}
		if _, err := catalog.KeepUnits(ctx, tx, []int64{product}); err != nil {
			return err
		}
		if err := stock.Lock(ctx, tx, []int64{product}); err != nil {
			return err
		}
		was, err := q.ReadDecision(ctx, purchasedb.ReadDecisionParams{Shop: who.Shop, Price: id})
		if err == nil {
			if was.CreatedBy == who.Staff && was.IsTaken == in.IsTaken && reflect.DeepEqual(was.Reason, reason) {
				return nil // it is sent again
			}
			return otherDecision(ctx, tx, was)
		} else if !db.NoRow(err) {
			return err
		}
		rows, err := q.ListProposals(ctx, purchasedb.ListProposalsParams{Shop: who.Shop, One: &id, Most: 1})
		if err != nil {
			return err
		}
		if len(rows) == 0 { // nobody decided it, so its receipt was voided
			return errVoidedProposal
		}
		now, at, err := proposalsNow(ctx, tx, rows)
		if err != nil {
			return err
		}
		action, one := priceDeclined, now[0]
		if in.IsTaken {
			if action, err = priceTaken, cannotTake(one, *in.Seen); err != nil {
				return err
			}
		}
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return err
		}
		if err := q.Decide(ctx, purchasedb.DecideParams{Price: id, IsTaken: in.IsTaken, Reason: reason, By: who.Staff}); err != nil {
			return err
		}
		if !in.IsTaken || one.NowSatang != nil && *one.NowSatang == one.PriceSatang {
			return nil
		}
		return catalog.SetRetail(ctx, tx, at, []catalog.Retail{{Unit: catalog.Unit{ID: one.Unit.UnitId}, Satang: one.PriceSatang}})
	})
}

func otherDecision(ctx context.Context, r db.Reader, was purchasedb.ReadDecisionRow) error {
	name, err := org.NameOf(ctx, r, was.CreatedBy)
	if err != nil {
		return err
	}
	result := "ไม่รับ"
	if was.IsTaken {
		result = "รับ"
	}
	return problem.New(problem.Conflict, "price_decided", "ข้อเสนอนี้ตัดสินไปแล้ว: "+text(name)+" "+result+" แก้คำตัดสินไม่ได้ ถ้าจะเปลี่ยนราคาให้ทำที่หน้าสินค้า")
}

// cannotTake is the refusal when the unit or a number is not what the person saw. It says what is now.
func cannotTake(one purchaseapi.PriceProposal, seen purchaseapi.PriceProposalSeen) error {
	if one.UnitNow == nil || *one.UnitNow != one.Unit {
		now := "เลิกใช้แล้ว"
		if one.UnitNow != nil {
			now = "ตอนนี้เป็น " + unitText(*one.UnitNow)
		}
		return problem.New(problem.Conflict, "unit_changed", "ราคานี้เสนอไว้กับหน่วย "+unitText(one.Unit)+" ซึ่ง"+now+" จึงรับไม่ได้ ราคาไม่เปลี่ยน ให้กดไม่รับ แล้วตั้งราคาที่หน้าสินค้าถ้ายังต้องการ")
	}
	if reflect.DeepEqual(one.NowSatang, seen.NowSatang) && one.PriceSatang == seen.PriceSatang && reflect.DeepEqual(one.IsUnusual, seen.IsUnusual) {
		return nil
	}
	now := "ตอนนี้ยังไม่มีราคา"
	if one.NowSatang != nil {
		now = "ราคาตอนนี้ " + baht(*one.NowSatang)
	}
	return problem.New(problem.Conflict, "price_changed", "ราคาหรือคำเตือนไม่ตรงกับที่เปิดดูอยู่: "+now+" · ราคาที่เสนอ "+baht(one.PriceSatang)+" · ราคาไม่เปลี่ยน โหลดใหม่ ตรวจ แล้วค่อยรับ")
}

func baht(satang int64) string { return fmt.Sprintf("%d.%02d บาท", satang/100, satang%100) }
