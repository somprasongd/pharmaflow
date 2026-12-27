package purchase

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

func byUnit(a, b purchaseapi.GoodsReceiptNewPrice) int { return cmp.Compare(a.UnitId, b.UnitId) }

// inOrder gives the new prices the order in which the database gives them back.
func inOrder(d purchaseapi.GoodsReceiptDetails) purchaseapi.GoodsReceiptDetails {
	d.NewPrices = slices.Clone(d.NewPrices)
	slices.SortFunc(d.NewPrices, byUnit)
	return d
}

func readPrices(ctx context.Context, r db.Reader, receipt int64) (all []purchaseapi.GoodsReceiptNewPrice, became []purchaseapi.GoodsReceiptPriceOutcome, err error) {
	rows, err := purchasedb.New(r).ListReceiptPrices(ctx, purchasedb.ListReceiptPricesParams{Shop: r.Actor().Shop, Receipt: receipt})
	for _, p := range rows {
		all = append(all, purchaseapi.GoodsReceiptNewPrice{ProductId: p.ProductID, UnitId: p.UnitID, UnitName: p.UnitName, UnitFactor: p.UnitFactor, BaseUnit: p.BaseUnit, SeenSatang: p.SeenSatang, PriceSatang: p.PriceSatang})
		if p.Outcome != "" {
			became = append(became, purchaseapi.GoodsReceiptPriceOutcome{UnitId: p.UnitID, Outcome: purchaseapi.GoodsReceiptPriceResult(p.Outcome)})
		}
	}
	return all, became, err
}

func priceField(price int, name, message string) problem.Field {
	return problem.Field{Name: fmt.Sprintf("details.newPrices.%d.%s", price, name), Message: message}
}

// cleanPrices is the part of cleanReceipt about the new prices.
func cleanPrices(d *purchaseapi.GoodsReceiptDetails) (wrong []problem.Field) {
	d.NewPrices = append([]purchaseapi.GoodsReceiptNewPrice(nil), d.NewPrices...)
	for i := range d.NewPrices {
		p := &d.NewPrices[i]
		name, okName := org.Detail(&p.UnitName, 50)
		base, okBase := org.Detail(&p.BaseUnit, 50)
		if !okName || !okBase || name == nil || base == nil || p.UnitFactor < 1 {
			wrong = append(wrong, priceField(i, "unitId", "ส่งชื่อหน่วย จำนวนต่อหน่วย และหน่วยฐานที่จอแสดงมาด้วย"))
		} else if p.UnitName, p.BaseUnit = *name, *base; slices.ContainsFunc(d.NewPrices[:i], func(o purchaseapi.GoodsReceiptNewPrice) bool { return o.UnitId == p.UnitId }) {
			wrong = append(wrong, priceField(i, "unitId", "หน่วยนี้มีราคาใหม่แล้ว ใส่ได้หน่วยละราคาเดียว"))
		}
		if p.SeenSatang != nil && *p.SeenSatang < 1 {
			wrong = append(wrong, priceField(i, "seenSatang", "ส่งราคาตอนนี้ที่จอแสดง หรือเว้นว่างถ้ายังไม่มีราคา"))
		}
		if says := catalog.WrongRetail(p.PriceSatang); says != "" {
			wrong = append(wrong, priceField(i, "priceSatang", says))
		}
	}
	return wrong
}

// savePrices writes the new prices of a draft as they were typed. One whose unit or price changed meanwhile is not wrong:
// stale tells.
func savePrices(ctx context.Context, tx *db.Tx, receipt int64, all []purchaseapi.GoodsReceiptNewPrice) error {
	q, who, units := purchasedb.New(tx), tx.Actor(), make([]int64, len(all))
	for i, p := range all {
		units[i] = p.UnitId
		if err := q.SaveReceiptPrice(ctx, purchasedb.SaveReceiptPriceParams{Receipt: receipt, Product: p.ProductId, Unit: p.UnitId, UnitName: p.UnitName, UnitFactor: p.UnitFactor, BaseUnit: p.BaseUnit, Seen: p.SeenSatang, Price: p.PriceSatang, By: who.Staff}); err != nil {
			return err
		}
	}
	return q.DropReceiptPrices(ctx, purchasedb.DropReceiptPricesParams{Shop: who.Shop, Receipt: receipt, But: units})
}

// asked is what the shop asks now for one of a unit. Nil: it has no price.
func (b basis) asked(unit int64) *int64 {
	if i := slices.IndexFunc(b.prices, func(p catalog.Retail) bool { return p.Unit.ID == unit }); i >= 0 {
		return &b.prices[i].Satang
	}
	return nil
}

// unitPrices is every unit in use with what the shop asks for it, also to who may not set prices: customers see it too.
func (b basis) unitPrices() (all []purchaseapi.GoodsReceiptUnitPrice) {
	for _, u := range b.units {
		if !u.IsRetired {
			all = append(all, purchaseapi.GoodsReceiptUnitPrice{ProductId: u.Product, PriceSatang: b.asked(u.ID),
				Unit: purchaseapi.GoodsReceiptUnit{UnitId: u.ID, UnitName: u.Name, UnitFactor: u.Factor, BaseUnit: u.Base}})
		}
	}
	slices.SortFunc(all, func(a, b purchaseapi.GoodsReceiptUnitPrice) int {
		return cmp.Or(cmp.Compare(a.ProductId, b.ProductId), cmp.Compare(a.Unit.UnitFactor, b.Unit.UnitFactor), cmp.Compare(a.Unit.UnitId, b.Unit.UnitId))
	})
	return all
}

// stale is the units of the new prices that somebody typed next to another price or unit than there is now.
func (b basis) stale(typed []purchaseapi.GoodsReceiptNewPrice) (units []int64) {
	for _, p := range typed {
		now := unitNow(b.units, p.UnitId)
		if now == nil || *now != unitOfPrice(p) || !reflect.DeepEqual(b.asked(p.UnitId), p.SeenSatang) {
			units = append(units, p.UnitId)
		}
	}
	return units
}

func unitOfPrice(p purchaseapi.GoodsReceiptNewPrice) purchaseapi.GoodsReceiptUnit {
	return purchaseapi.GoodsReceiptUnit{UnitId: p.UnitId, UnitName: p.UnitName, UnitFactor: p.UnitFactor, BaseUnit: p.BaseUnit}
}

// otherPrices is the refusal for those that are stale.
func otherPrices(d purchaseapi.GoodsReceiptDetails, stale []int64) error {
	names := []string{}
	for _, p := range d.NewPrices {
		if slices.Contains(stale, p.UnitId) {
			names = append(names, fmt.Sprintf("บรรทัด %d หน่วย %s", 1+slices.Index(productsOf(d), p.ProductId), unitText(unitOfPrice(p))))
		}
	}
	return problem.New(problem.Conflict, "price_changed", "ราคาขายหรือหน่วยเปลี่ยนไปหลังจากคีย์ราคาขายใหม่: "+strings.Join(names, " · ")+" ยังไม่มีอะไรเข้าสต็อก ดูราคาตอนนี้แล้วบันทึกราคาใหม่อีกครั้ง")
}

// wanted is what the shop would ask with the new prices, whoever has to say yes to them.
func (b basis) wanted(typed []purchaseapi.GoodsReceiptNewPrice) []catalog.Retail {
	all := slices.DeleteFunc(slices.Clone(b.prices), func(p catalog.Retail) bool {
		return slices.ContainsFunc(typed, func(n purchaseapi.GoodsReceiptNewPrice) bool { return n.UnitId == p.Unit.ID })
	})
	for _, p := range typed {
		all = append(all, retailOf(p))
	}
	slices.SortFunc(all, func(a, b catalog.Retail) int {
		return cmp.Or(cmp.Compare(a.Unit.Factor, b.Unit.Factor), cmp.Compare(a.Unit.ID, b.Unit.ID))
	})
	return all
}

func retailOf(p purchaseapi.GoodsReceiptNewPrice) catalog.Retail {
	return catalog.Retail{Unit: catalog.Unit{ID: p.UnitId, Product: p.ProductId, Name: p.UnitName, Factor: p.UnitFactor, Base: p.BaseUnit}, Satang: p.PriceSatang}
}

// isNew: no row says so yet.
func isNew(p catalog.Retail) bool { return p.ID == 0 }

// settlePrices writes down what becomes of each new price of a receipt that is being confirmed, and gives those that the
// caller has to set. None of them is stale.
func settlePrices(ctx context.Context, tx *db.Tx, receipt int64, typed []purchaseapi.GoodsReceiptNewPrice, setsPrices bool) (became []purchaseapi.GoodsReceiptPriceOutcome, asks []catalog.Retail, err error) {
	for _, p := range typed {
		outcome := purchaseapi.PriceProposed
		if p.SeenSatang != nil && *p.SeenSatang == p.PriceSatang {
			outcome = purchaseapi.PriceSame
		} else if setsPrices {
			outcome = purchaseapi.PriceSet
			asks = append(asks, retailOf(p))
		}
		if err := purchasedb.New(tx).SettleReceiptPrice(ctx, purchasedb.SettleReceiptPriceParams{Shop: tx.Actor().Shop, Receipt: receipt, Unit: p.UnitId, Outcome: string(outcome)}); err != nil {
			return nil, nil, err
		}
		became = append(became, purchaseapi.GoodsReceiptPriceOutcome{UnitId: p.UnitId, Outcome: outcome})
	}
	return became, asks, nil
}
