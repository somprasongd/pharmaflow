package purchase

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// checkNames never say which way something is unusual, or by how much: everybody who receives goods reads them.
var checkNames = map[purchaseapi.GoodsReceiptCheck]string{
	purchaseapi.CheckCost:     "ทุนเทียบครั้งก่อน",
	purchaseapi.CheckPrice:    "ราคาขายเทียบทุน",
	purchaseapi.CheckQuantity: "จำนวนเทียบที่เคยรับ",
	purchaseapi.CheckUnit:     "หน่วยไม่เคยรับ",
	purchaseapi.CheckAmount:   "จำนวนคูณราคาไม่ตรงยอดบรรทัด",
	purchaseapi.CheckTotal:    "ผลรวมไม่ตรงยอดท้ายบิล",
}

var errOtherBasis = problem.New(problem.Conflict, errChanged.Code, "สิ่งที่ใช้ตรวจเปลี่ยนไปหลังจากเปิดหน้านี้ โหลดใหม่ ตรวจอีกครั้ง แล้วค่อยยืนยันบรรทัด")

// basis is what a draft is compared with, apart from itself.
type basis struct {
	before []purchasedb.ReceivedBeforeRow
	units  []catalog.Unit
	prices []catalog.Retail
	vat    org.VAT
	times  org.UnusualTimes
}

func basisOf(ctx context.Context, r db.Reader, products []int64, units []catalog.Unit, vat org.VAT) (b basis, err error) {
	b.units, b.vat = units, vat
	if b.before, err = purchasedb.New(r).ReceivedBefore(ctx, purchasedb.ReceivedBeforeParams{Shop: r.Actor().Shop, Products: products}); err != nil {
		return b, err
	}
	if b.prices, err = catalog.RetailOf(ctx, r, units); err != nil {
		return b, err
	}
	b.times, err = org.UnusualTimesOf(ctx, r)
	return b, err
}

// unusual is a check that found something. seen is all that it compared: who accepts it accepts that, and nothing else.
type unusual struct {
	kind purchaseapi.GoodsReceiptCheck
	seen string
}

// checked is what the checks say about one line, or about the total of a bill.
type checked struct {
	unusual   []unusual
	unchecked []purchaseapi.GoodsReceiptCheck
	token     string // tells one state of what is not in the draft from another. It gives away no number
	compared  purchaseapi.GoodsReceiptCompared
}

// add takes what a check says. Not known is not the same as fine.
func (c *checked) add(kind purchaseapi.GoodsReceiptCheck, isKnown, isUnusual bool, seen ...any) {
	if !isKnown {
		c.unchecked = append(c.unchecked, kind)
	} else if isUnusual {
		c.unusual = append(c.unusual, unusual{kind, fmt.Sprint(seen...)})
	}
}

// seal makes the token from the numbers of rows, which never change once they are there, and the VAT of the shop. The person
// may have no right to see costs, and could find a short number behind a hash by trying, so no amount goes in.
func (c *checked) seal(vat org.VAT, rows ...int64) {
	text := fmt.Sprint(rows)
	if vat.Registered != nil {
		text += fmt.Sprint(*vat.Registered)
	}
	if vat.Rate != nil {
		text += fmt.Sprint(" ", *vat.Rate)
	}
	for _, u := range c.unusual {
		text += " " + string(u.kind)
	}
	sum := sha256.Sum256([]byte(text))
	c.token = hex.EncodeToString(sum[:16])
}

// inBase is how many of the base unit came with a line, with what was free.
func inBase(l purchaseapi.GoodsReceiptLine) (qty int64, known bool) {
	if l.UnitId == nil || l.Qty == nil || l.FreeQty == nil {
		return 0, false
	}
	return (int64(*l.Qty) + int64(*l.FreeQty)) * int64(*l.UnitFactor), true
}

// checksOf compares every line of a draft. Two costs for each are compared by multiplying across, so nothing is rounded or
// divided. That fits in int64: a cost is up to 2e9 satang and a line up to 1e6 of the base unit, one receipt has up to 200
// lines, and nothing is multiplied by more than 20.
func (b basis) checksOf(d purchaseapi.GoodsReceiptDetails) (bill checked, lines []checked) {
	for i, cost := range costsOf(d, b.vat) {
		lines = append(lines, b.line(d, d.Lines[i], cost))
	}
	bill.unchecked = []purchaseapi.GoodsReceiptCheck{}
	sum, known := totalOf(d, b.vat)
	known = known && d.BillTotal != nil
	bill.add(purchaseapi.CheckTotal, known, known && sum != *d.BillTotal, sum, " ", orUnknown(d.BillTotal))
	bill.seal(b.vat)
	return bill, lines
}

// orUnknown is for the text of what was compared.
func orUnknown(n *int64) any {
	if n == nil {
		return "?"
	}
	return *n
}

func (b basis) line(d purchaseapi.GoodsReceiptDetails, l purchaseapi.GoodsReceiptLine, cost *int64) checked {
	c, last, rows := checked{unchecked: []purchaseapi.GoodsReceiptCheck{}}, purchasedb.ReceivedBeforeRow{}, make([]int64, 3)
	if i := slices.IndexFunc(b.before, func(p purchasedb.ReceivedBeforeRow) bool { return p.ProductID == l.ProductId }); i >= 0 {
		last = b.before[i]
		rows[0], rows[1], c.compared.MostQty = last.LastID, last.MostID, &last.MostQty
	}
	qty, isCounted := inBase(l)
	// What only came free has no cost to compare. More than a lot may hold cannot be confirmed anyway.
	hasCost := isCounted && qty > 0 && qty <= mostInStock && cost != nil && (*l.Qty > 0 || *cost > 0)

	isKnown := hasCost && last.LastQty > 0 && last.IsCostKnown
	if last.LastQty > 0 && last.IsCostKnown {
		c.compared.LastCost, c.compared.LastQty = &last.LastCost, &last.LastQty
	}
	if isKnown {
		now, then := *cost*last.LastQty, last.LastCost*qty
		c.add(purchaseapi.CheckCost, true, now != then && (now >= b.times.Cost*then || then >= b.times.Cost*now), l.ProductId, " ", *cost, " ", qty, " ", last.LastID)
	} else {
		c.add(purchaseapi.CheckCost, false, false)
	}

	price := b.priceOf(l)
	if price != nil {
		rows[2], c.compared.PriceSatang, c.compared.PriceFactor = price.ID, &price.Satang, &price.Unit.Factor
	}
	if hasCost && price != nil {
		asks, pays := price.Satang*qty, *cost*int64(price.Unit.Factor)
		c.add(purchaseapi.CheckPrice, true, asks >= b.times.Markup*pays || pays >= b.times.Loss*asks, l.ProductId, " ", *cost, " ", qty, " ", price.ID)
	} else {
		c.add(purchaseapi.CheckPrice, false, false)
	}

	all := int64(0) // of this product, in all of its lots
	for _, o := range d.Lines {
		if o.ProductId == l.ProductId {
			n, ok := inBase(o)
			all, isCounted = all+n, isCounted && ok
		}
	}
	c.add(purchaseapi.CheckQuantity, isCounted && last.MostID != 0, all >= b.times.Quantity*last.MostQty, l.ProductId, " ", all, " ", last.MostID)
	c.add(purchaseapi.CheckUnit, l.UnitId != nil && last.MostID != 0, !b.cameIn(l.UnitId, last.Units), l.ProductId, " ", orUnknown(l.UnitId))

	amount, isKnown := int64(0), l.LineTotal != nil && l.Qty != nil && (l.UnitPrice != nil || *l.Qty == 0)
	if isKnown && *l.Qty > 0 {
		amount = int64(*l.Qty) * *l.UnitPrice
	}
	c.add(purchaseapi.CheckAmount, isKnown, isKnown && amount != *l.LineTotal, amount, " ", orUnknown(l.LineTotal))
	c.seal(b.vat, rows...)
	return c
}

// priceOf is the price of the unit that came, or else of the smallest one that has a price.
func (b basis) priceOf(l purchaseapi.GoodsReceiptLine) (price *catalog.Retail) {
	for i, p := range b.prices {
		if l.UnitId != nil && p.Unit.ID == *l.UnitId {
			return &b.prices[i]
		} else if p.Unit.Product == l.ProductId && price == nil {
			price = &b.prices[i]
		}
	}
	return price
}

// cameIn also counts a unit that is there in place of one that came: somebody changed how many it holds.
func (b basis) cameIn(unit *int64, came []int64) bool {
	for unit != nil && !slices.Contains(came, *unit) {
		i := slices.IndexFunc(b.units, func(u catalog.Unit) bool { return u.ID == *unit })
		if i < 0 {
			return false
		}
		unit = b.units[i].Replaces
	}
	return unit != nil
}

// totalOf is what the bill should say at its end, with VAT. Half a satang goes up.
func totalOf(d purchaseapi.GoodsReceiptDetails, vat org.VAT) (sum int64, known bool) {
	rate := rateOf(d, vat)
	if len(d.Lines) == 0 || d.BillDiscount == nil || d.TaxMode == purchaseapi.TaxUnknown || d.TaxMode == purchaseapi.TaxAdded && rate == nil {
		return 0, false
	}
	for _, l := range d.Lines {
		if l.LineTotal == nil || l.LineDiscount == nil {
			return 0, false
		}
		sum += *l.LineTotal - *l.LineDiscount
	}
	sum -= *d.BillDiscount
	if d.TaxMode == purchaseapi.TaxAdded {
		sum += (2*sum*int64(*rate) + whole) / (2 * whole)
	}
	return sum, true
}

// review is what the checks of a receipt say, and who accepted what.
type review struct {
	receipt
	vat      org.VAT // only of a draft
	bill     checked
	lines    []checked
	accepted []purchasedb.ListAcceptedRow
}

func reviewOf(ctx context.Context, r db.Reader, one receipt, units []catalog.Unit) (out review, err error) {
	out.receipt = one
	if out.accepted, err = purchasedb.New(r).ListAccepted(ctx, purchasedb.ListAcceptedParams{Shop: r.Actor().Shop, Receipt: one.ID}); err != nil {
		return out, err
	}
	if !one.isDraft() { // all that is left was accepted, and held when somebody confirmed it
		of := func(line *int64) (c checked) {
			c.unchecked = []purchaseapi.GoodsReceiptCheck{}
			for _, a := range out.accepted {
				if same(a.LineID, line) {
					c.unusual = append(c.unusual, unusual{purchaseapi.GoodsReceiptCheck(a.Kind), a.Seen})
				}
			}
			return c
		}
		out.bill = of(nil)
		for _, l := range one.lines {
			out.lines = append(out.lines, of(&l.ID))
		}
		return out, nil
	}
	if out.vat, err = org.VATOf(ctx, r); err != nil {
		return out, err
	}
	b, err := basisOf(ctx, r, productsOf(one.details), units, out.vat)
	if err != nil {
		return out, err
	}
	out.bill, out.lines = b.checksOf(one.details)
	return out, nil
}

func same(a, b *int64) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

// yes is who accepted something unusual as it is now. Nil: nobody.
func (v review) yes(line *int64, u unusual) *purchasedb.ListAcceptedRow {
	i := slices.IndexFunc(v.accepted, func(a purchasedb.ListAcceptedRow) bool {
		return same(a.LineID, line) && a.Kind == string(u.kind) && a.Seen == u.seen
	})
	if i < 0 {
		return nil
	}
	return &v.accepted[i]
}

// open is what nobody accepted of a line, and held are the rows about the rest.
func (v review) open(line *int64, c checked) (open []unusual, held []int64) {
	for _, u := range c.unusual {
		if yes := v.yes(line, u); yes != nil {
			held = append(held, yes.ID)
		} else {
			open = append(open, u)
		}
	}
	return open, held
}

// shown is what a screen gets. The numbers are only for who may see costs.
func (v review) shown(ctx context.Context, r db.Reader, who receiver) (out purchaseapi.GoodsReceiptChecks, err error) {
	of := func(line *int64, c checked) (purchaseapi.GoodsReceiptChecked, error) {
		one := purchaseapi.GoodsReceiptChecked{Seen: c.token, Unusual: []purchaseapi.GoodsReceiptUnusual{}, Unchecked: c.unchecked}
		if who.seesCost && line != nil && v.isDraft() {
			one.Compared = &c.compared
		}
		for _, u := range c.unusual {
			says := purchaseapi.GoodsReceiptUnusual{Check: u.kind}
			if yes := v.yes(line, u); yes != nil {
				name, err := org.NameOf(ctx, r, yes.CreatedBy)
				if err != nil {
					return one, err
				}
				says.AcceptedBy, says.AcceptedAt = name, &yes.CreatedAt.Time
			}
			one.Unusual = append(one.Unusual, says)
		}
		return one, nil
	}
	if out.Bill, err = of(nil, v.bill); err != nil {
		return out, err
	}
	out.Lines = make([]purchaseapi.GoodsReceiptChecked, len(v.lines))
	for i, c := range v.lines {
		if out.Lines[i], err = of(&v.receipt.lines[i].ID, c); err != nil {
			return out, err
		}
	}
	return out, nil
}

// settle refuses a receipt with something unusual that nobody accepted, and forgets what was accepted and is not so any
// more. Everybody gets the same words.
func (v review) settle(ctx context.Context, tx *db.Tx) error {
	open, held := v.open(nil, v.bill)
	wrong := []string{}
	name := func(where string, open []unusual) {
		if len(open) == 0 {
			return
		}
		names := []string{}
		for _, u := range open {
			names = append(names, checkNames[u.kind])
		}
		wrong = append(wrong, where+" ("+strings.Join(names, ", ")+")")
	}
	for i, c := range v.lines {
		open, more := v.open(&v.receipt.lines[i].ID, c)
		held = append(held, more...)
		name(fmt.Sprintf("บรรทัด %d", i+1), open)
	}
	name("ท้ายบิล", open)
	if len(wrong) > 0 {
		return problem.New(problem.Conflict, "unusual", "มีข้อผิดปกติที่ยังไม่มีใครยืนยัน: "+strings.Join(wrong, " · ")+" แก้ให้ถูก หรือตรวจกับบิลแล้วยืนยันบรรทัดนั้น")
	}
	return purchasedb.New(tx).DropAccepted(ctx, purchasedb.DropAcceptedParams{Shop: tx.Actor().Shop, Receipt: v.ID, But: append([]int64{}, held...)})
}

// acceptLine says that all that is unusual in a line, or in the total without one, is right as the person saw it.
func (s *Service) acceptLine(ctx context.Context, who db.Actor, id int64, in purchaseapi.GoodsReceiptAccept) (out purchaseapi.GoodsReceiptState, err error) {
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		me, err := lockReceiver(ctx, tx)
		if err != nil {
			return err
		}
		now, err := lockDraft(ctx, tx, me, id)
		if err != nil {
			return err
		} else if in.Version != now.Version {
			return errChanged
		}
		units, err := catalog.UnitsOf(ctx, tx, productsOf(now.details))
		if err != nil {
			return err
		}
		v, err := reviewOf(ctx, tx, now, units)
		if err != nil {
			return err
		}
		c, line := v.bill, (*int64)(nil)
		if in.Line != nil {
			if *in.Line < 0 || int(*in.Line) >= len(v.lines) {
				return problem.Wrong(problem.Field{Name: "line", Message: "ร่างนี้ไม่มีบรรทัดนี้"})
			}
			c, line = v.lines[*in.Line], &now.lines[*in.Line].ID
		}
		if in.Seen != c.token {
			return errOtherBasis
		}
		if open, _ := v.open(line, c); len(open) > 0 { // else it is sent again
			if err := audit.Do(ctx, tx, receiptAccepted, ""); err != nil {
				return err
			}
			for _, u := range open {
				if err := purchasedb.New(tx).Accept(ctx, purchasedb.AcceptParams{Receipt: id, Line: line, Kind: string(u.kind), Seen: u.seen, By: who.Staff}); err != nil {
					return err
				}
			}
		}
		out, err = stateOf(ctx, tx, now, me)
		return err
	})
	return out, err
}
