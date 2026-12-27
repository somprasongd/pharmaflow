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

func pricesOf(d purchaseapi.GoodsReceiptDetails) []purchaseapi.GoodsReceiptNewPrice {
	if d.NewPrices == nil {
		return nil
	}
	return *d.NewPrices
}

// inOrder gives the new prices the order in which the database gives them back.
func inOrder(d purchaseapi.GoodsReceiptDetails) purchaseapi.GoodsReceiptDetails {
	all := slices.Clone(pricesOf(d))
	slices.SortFunc(all, func(a, b purchaseapi.GoodsReceiptNewPrice) int { return cmp.Compare(a.UnitId, b.UnitId) })
	d.NewPrices = orNone(all)
	return d
}

// keptPrices is the new prices of was for the products that d still has. Who sends d may have a page that knows no new prices.
func keptPrices(d, was purchaseapi.GoodsReceiptDetails) *[]purchaseapi.GoodsReceiptNewPrice {
	products := productsOf(d)
	return orNone(slices.DeleteFunc(slices.Clone(pricesOf(was)), func(p purchaseapi.GoodsReceiptNewPrice) bool { return !slices.Contains(products, p.ProductId) }))
}

func orNone(all []purchaseapi.GoodsReceiptNewPrice) *[]purchaseapi.GoodsReceiptNewPrice {
	if len(all) == 0 {
		return nil
	}
	return &all
}

func readPrices(ctx context.Context, r db.Reader, receipt int64) (_ *[]purchaseapi.GoodsReceiptNewPrice, became []purchaseapi.GoodsReceiptPriceOutcome, err error) {
	all := []purchaseapi.GoodsReceiptNewPrice{}
	rows, err := purchasedb.New(r).ListReceiptPrices(ctx, purchasedb.ListReceiptPricesParams{Shop: r.Actor().Shop, Receipt: receipt})
	for _, p := range rows {
		all = append(all, purchaseapi.GoodsReceiptNewPrice{ProductId: p.ProductID, UnitId: p.UnitID, UnitName: p.UnitName, UnitFactor: p.UnitFactor, BaseUnit: p.BaseUnit, SeenSatang: p.SeenSatang, PriceSatang: p.PriceSatang})
		if p.Outcome != "" {
			became = append(became, purchaseapi.GoodsReceiptPriceOutcome{UnitId: p.UnitID, Outcome: purchaseapi.GoodsReceiptPriceResult(p.Outcome)})
		}
	}
	return orNone(all), became, err
}

func priceField(price int, name, message string) problem.Field {
	return problem.Field{Name: fmt.Sprintf("details.newPrices.%d.%s", price, name), Message: message}
}

// cleanPrices is the part of cleanReceipt about the new prices.
func cleanPrices(d *purchaseapi.GoodsReceiptDetails) (wrong []problem.Field) {
	all := slices.Clone(pricesOf(*d))
	if d.NewPrices != nil {
		d.NewPrices = &all
	}
	for i := range all {
		p := &all[i]
		name, okName := org.Detail(&p.UnitName, 50)
		base, okBase := org.Detail(&p.BaseUnit, 50)
		if !okName || !okBase || name == nil || base == nil || p.UnitFactor < 1 {
			wrong = append(wrong, priceField(i, "unitId", "ส่งชื่อหน่วย จำนวนต่อหน่วย และหน่วยฐานที่จอแสดงมาด้วย"))
		} else if p.UnitName, p.BaseUnit = *name, *base; slices.ContainsFunc(all[:i], func(o purchaseapi.GoodsReceiptNewPrice) bool { return o.UnitId == p.UnitId }) {
			wrong = append(wrong, priceField(i, "unitId", "หน่วยนี้มีราคาใหม่แล้ว ใส่ได้หน่วยละราคาเดียว"))
		}
		if p.SeenSatang != nil && *p.SeenSatang < 1 {
			wrong = append(wrong, priceField(i, "seenSatang", "ส่งราคาตอนนี้ที่จอแสดง หรือเว้นว่างถ้ายังไม่มีราคา"))
		}
		if p.PriceSatang < 1 || p.PriceSatang > catalog.MostSatang {
			wrong = append(wrong, priceField(i, "priceSatang", fmt.Sprintf("ใส่ราคาใหม่มากกว่า 0 ไม่เกิน %d บาท ถ้าไม่เสนอราคาใหม่ของหน่วยนี้ให้เอาออกจากใบ", catalog.MostSatang/100)))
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

// nextOf is what somebody set for later. Nil: nothing.
func (b basis) nextOf(unit int64) *purchaseapi.GoodsReceiptNextPrice {
	if i := slices.IndexFunc(b.next, func(n catalog.NextRetail) bool { return n.Unit == unit }); i >= 0 {
		return &purchaseapi.GoodsReceiptNextPrice{StartsAt: b.next[i].StartsAt, PriceSatang: b.next[i].Satang}
	}
	return nil
}

// unitPrices is every unit in use with what the shop asks for it, also to who may not set prices: customers see it too.
// They do not see what comes next.
func (b basis) unitPrices(withNext bool) (all []purchaseapi.GoodsReceiptUnitPrice) {
	for _, u := range b.units {
		if !u.IsRetired {
			one := purchaseapi.GoodsReceiptUnitPrice{ProductId: u.Product, PriceSatang: b.asked(u.ID), Unit: purchaseapi.GoodsReceiptUnit{UnitId: u.ID, UnitName: u.Name, UnitFactor: u.Factor, BaseUnit: u.Base}}
			if withNext {
				one.Next = b.nextOf(u.ID)
			}
			all = append(all, one)
		}
	}
	slices.SortFunc(all, func(a, b purchaseapi.GoodsReceiptUnitPrice) int {
		return cmp.Or(cmp.Compare(a.ProductId, b.ProductId), cmp.Compare(a.Unit.UnitFactor, b.Unit.UnitFactor), cmp.Compare(a.Unit.UnitId, b.Unit.UnitId))
	})
	return all
}

// stale is the new prices that somebody typed next to another price or unit than there is now.
func (b basis) stale(typed []purchaseapi.GoodsReceiptNewPrice) (all []purchaseapi.GoodsReceiptStalePrice) {
	for _, p := range typed {
		now := unitNow(b.units, p.UnitId)
		if now == nil || *now != unitOfPrice(p) || !reflect.DeepEqual(b.asked(p.UnitId), p.SeenSatang) {
			all = append(all, purchaseapi.GoodsReceiptStalePrice{UnitId: p.UnitId, UnitNow: now})
		}
	}
	return all
}

func unitOfPrice(p purchaseapi.GoodsReceiptNewPrice) purchaseapi.GoodsReceiptUnit {
	return purchaseapi.GoodsReceiptUnit{UnitId: p.UnitId, UnitName: p.UnitName, UnitFactor: p.UnitFactor, BaseUnit: p.BaseUnit}
}

// otherPrices is the refusal for those that are stale. It says what to do about each: the same again would be refused again.
func otherPrices(d purchaseapi.GoodsReceiptDetails, stale []purchaseapi.GoodsReceiptStalePrice) error {
	says := []string{}
	for _, p := range pricesOf(d) {
		i := slices.IndexFunc(stale, func(s purchaseapi.GoodsReceiptStalePrice) bool { return s.UnitId == p.UnitId })
		if i < 0 {
			continue
		}
		was, now, what := unitOfPrice(p), stale[i].UnitNow, "ราคาตอนนี้เปลี่ยนไปแล้ว"
		switch {
		case now == nil:
			what = "เลิกใช้แล้ว ให้เอาราคาใหม่ของหน่วยนี้ออก"
		case now.UnitId != was.UnitId:
			what = "มี " + unitText(*now) + " มาแทน ให้เอาราคาใหม่ของหน่วยเดิมออก แล้วใส่ที่หน่วยใหม่ถ้ายังต้องการ"
		case *now != was:
			what = "ตอนนี้เป็น " + unitText(*now)
		}
		says = append(says, placeOf(d, p)+" "+what)
	}
	return problem.New(problem.Conflict, "price_changed", "ราคาขายหรือหน่วยเปลี่ยนไปหลังจากคีย์ราคาขายใหม่: "+strings.Join(says, " · ")+" · ยังไม่มีอะไรเข้าสต็อก ดูราคาและหน่วยตอนนี้ แก้ราคาใหม่ แล้วบันทึกร่างอีกครั้ง")
}

// sawPrices tells whether who confirms saw the new prices as they are in the receipt.
func sawPrices(seen []purchaseapi.GoodsReceiptNewPrice, d purchaseapi.GoodsReceiptDetails) bool {
	return reflect.DeepEqual(inOrder(purchaseapi.GoodsReceiptDetails{NewPrices: &seen}).NewPrices, d.NewPrices)
}

// otherSeen is the refusal for who saw other ones. It says what they are now.
func otherSeen(d purchaseapi.GoodsReceiptDetails) error {
	says := []string{}
	for _, p := range pricesOf(d) {
		says = append(says, placeOf(d, p)+" "+baht(p.PriceSatang))
	}
	if len(says) == 0 {
		says = append(says, "ไม่มีราคาขายใหม่")
	}
	return problem.New(problem.Conflict, "price_changed", "ราคาขายใหม่ในใบนี้ไม่ตรงกับที่เปิดดูอยู่ ตอนนี้ในใบเป็น: "+strings.Join(says, " · ")+" · ยังไม่มีอะไรเข้าสต็อก โหลดใหม่ ตรวจราคา แล้วค่อยยืนยัน")
}

func placeOf(d purchaseapi.GoodsReceiptDetails, p purchaseapi.GoodsReceiptNewPrice) string {
	return fmt.Sprintf("บรรทัด %d หน่วย %s", 1+slices.Index(productsOf(d), p.ProductId), unitText(unitOfPrice(p)))
}

// settlePrices writes down what becomes of each new price of a receipt that is being confirmed, and gives those that the
// caller has to set. None of them is stale, so what the person saw is what the shop asks.
func settlePrices(ctx context.Context, tx *db.Tx, receipt int64, typed []purchaseapi.GoodsReceiptNewPrice, sets bool) (became []purchaseapi.GoodsReceiptPriceOutcome, asks []catalog.Retail, err error) {
	for _, p := range typed {
		outcome := purchaseapi.PriceProposed
		if p.SeenSatang != nil && *p.SeenSatang == p.PriceSatang {
			outcome = purchaseapi.PriceSame
		} else if sets {
			outcome = purchaseapi.PriceSet
			asks = append(asks, catalog.Retail{Unit: catalog.Unit{ID: p.UnitId}, Satang: p.PriceSatang})
		}
		if err := purchasedb.New(tx).SettleReceiptPrice(ctx, purchasedb.SettleReceiptPriceParams{Shop: tx.Actor().Shop, Receipt: receipt, Unit: p.UnitId, Outcome: string(outcome)}); err != nil {
			return nil, nil, err
		}
		became = append(became, purchaseapi.GoodsReceiptPriceOutcome{UnitId: p.UnitId, Outcome: outcome})
	}
	return became, asks, nil
}
