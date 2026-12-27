package purchase

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/big"
	"reflect"
	"slices"
	"strings"
	"time"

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
	purchaseapi.CheckChanged:  "ตัวเลขต่างจากที่ตรวจไปแล้ว",
}

var errOtherBasis = problem.New(problem.Conflict, errChanged.Code, "สิ่งที่ใช้ตรวจเปลี่ยนไปหลังจากเปิดหน้านี้ โหลดใหม่ ตรวจอีกครั้ง แล้วค่อยยืนยันบรรทัด")

// basis is what a draft is compared with, apart from itself.
type basis struct {
	before []purchasedb.ReceivedBeforeRow
	units  []catalog.Unit
	prices []catalog.Retail
	next   []catalog.NextRetail
	at     time.Time // when the shop asked prices
	vat    org.VAT
	times  org.UnusualTimes
}

func basisOf(ctx context.Context, r db.Reader, products []int64, units []catalog.Unit, vat org.VAT) (b basis, err error) {
	b.units, b.vat = units, vat
	if b.before, err = purchasedb.New(r).ReceivedBefore(ctx, purchasedb.ReceivedBeforeParams{Shop: r.Actor().Shop, Products: products}); err != nil {
		return b, err
	}
	if b.prices, b.next, b.at, err = catalog.RetailOf(ctx, r, units); err != nil {
		return b, err
	}
	b.times, err = org.UnusualTimesOf(ctx, r)
	return b, err
}

// checked is what the checks say about one line, or about the total of a bill.
type checked struct {
	unusual   []purchaseapi.GoodsReceiptCheck
	unchecked []purchaseapi.GoodsReceiptCheck
	atConfirm []purchaseapi.GoodsReceiptCheck
	seen      string  // all that any of them compared: who accepts something unusual accepts it with that, and nothing else
	unitCost  string  // as satang/base units. Empty: not known
	rows      []int64 // what is not in the draft, for the token
	token     string  // tells one state of what is not in the draft from another. It gives away no number
	compared  purchaseapi.GoodsReceiptCompared
	prices    []purchaseapi.GoodsReceiptUnusualPrice
}

// add takes what a check says. Not known is not the same as fine.
func (c *checked) add(kind purchaseapi.GoodsReceiptCheck, isKnown, isUnusual bool) {
	if !isKnown {
		c.unchecked = append(c.unchecked, kind)
	} else if isUnusual {
		c.unusual = append(c.unusual, kind)
	}
}

// hide takes a check out, whatever it says.
func (c *checked) hide(kinds ...purchaseapi.GoodsReceiptCheck) {
	isHidden := func(kind purchaseapi.GoodsReceiptCheck) bool { return slices.Contains(kinds, kind) }
	c.unusual, c.unchecked = slices.DeleteFunc(slices.Clone(c.unusual), isHidden), slices.DeleteFunc(slices.Clone(c.unchecked), isHidden)
	if isHidden(purchaseapi.CheckPrice) {
		c.prices = nil
	}
}

// oddPrices is the unusual prices as a screen shows them.
func (c checked) oddPrices() string {
	all := []string{}
	for _, p := range c.prices {
		all = append(all, fmt.Sprintf("%d %q %d %q %d %t", p.Unit.UnitId, p.Unit.UnitName, p.Unit.UnitFactor, p.Unit.BaseUnit, p.PriceSatang, p.IsNew))
	}
	return strings.Join(all, " ")
}

// seal makes the token from the numbers of rows, which never change once they are there, the VAT of the shop, and what is
// unusual. Of that only what the person gets to see anyway: hide takes out the rest.
func (c *checked) seal(vat org.VAT) {
	sum := sha256.Sum256([]byte(text(c.rows, vat.Registered, vat.Rate, c.unusual, c.oddPrices())))
	c.token = hex.EncodeToString(sum[:16])
}

// text is all of these in a row, with a ? for what is not known.
func text(all ...any) string {
	out := []string{}
	for _, one := range all {
		if v := reflect.ValueOf(one); v.Kind() != reflect.Pointer {
			out = append(out, fmt.Sprint(one))
		} else if v.IsNil() {
			out = append(out, "?")
		} else {
			out = append(out, fmt.Sprint(v.Elem()))
		}
	}
	return strings.Join(out, " ")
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
// lines, a price is up to 1e8 satang for up to 1e5 of the base unit, and nothing is multiplied by more than 20.
func (b basis) checksOf(d purchaseapi.GoodsReceiptDetails) (bill checked, lines []checked) {
	for i, cost := range costsOf(d, b.vat) {
		lines = append(lines, b.line(d, d.Lines[i], cost))
	}
	bill.unchecked = []purchaseapi.GoodsReceiptCheck{}
	sum, known := totalOf(d, b.vat)
	known = known && d.BillTotal != nil
	bill.add(purchaseapi.CheckTotal, known, known && differ(sum, *d.BillTotal, int64(len(d.Lines))))
	bill.seen = text(sum, d.BillTotal)
	return bill, lines
}

// differ allows for what a supplier rounds.
func differ(a, b, most int64) bool { return max(a-b, b-a) > most }

func (b basis) line(d purchaseapi.GoodsReceiptDetails, l purchaseapi.GoodsReceiptLine, cost *int64) checked {
	c, last, price := checked{unchecked: []purchaseapi.GoodsReceiptCheck{}, rows: make([]int64, 3)}, purchasedb.ReceivedBeforeRow{}, b.priceOf(l)
	if i := slices.IndexFunc(b.before, func(p purchasedb.ReceivedBeforeRow) bool { return p.ProductID == l.ProductId }); i >= 0 {
		last = b.before[i]
		c.rows[0], c.rows[1], c.compared.MostQty = last.LastID, last.MostID, &last.MostQty
	}
	if price != nil {
		c.rows[2], c.compared.PriceSatang, c.compared.PriceFactor = price.ID, &price.Satang, &price.Unit.Factor
	}
	isBefore := last.LastQty > 0 && last.IsCostKnown
	if isBefore {
		c.compared.LastCost, c.compared.LastQty = &last.LastCost, &last.LastQty
	}
	qty, isCounted := inBase(l)
	// What only came free has no cost to compare. More than a lot may hold cannot be confirmed anyway.
	hasCost := isCounted && qty > 0 && qty <= mostInStock && cost != nil && (*l.Qty > 0 || *cost > 0)
	now, then := int64(0), int64(0)
	if hasCost {
		both := new(big.Int).GCD(nil, nil, big.NewInt(*cost), big.NewInt(qty)).Int64()
		c.unitCost = fmt.Sprintf("%d/%d", *cost/both, qty/both)
		now, then = *cost*last.LastQty, last.LastCost*qty
	}
	isPriced, typed := price != nil, ""
	compare := func(u purchaseapi.GoodsReceiptUnit, satang int64, isNew bool) {
		if !hasCost {
			return
		}
		if b.isOdd(satang, u.UnitFactor, *cost, qty) {
			c.prices = append(c.prices, purchaseapi.GoodsReceiptUnusualPrice{Unit: u, PriceSatang: satang, IsNew: isNew})
		}
	}
	if isPriced {
		compare(purchaseapi.GoodsReceiptUnit{UnitId: price.Unit.ID, UnitName: price.Unit.Name, UnitFactor: price.Unit.Factor, BaseUnit: price.Unit.Base}, price.Satang, false)
	}
	for _, p := range pricesOf(d) { // of every unit: one that did not come may be wrong too
		if p.ProductId != l.ProductId {
			continue
		}
		typed += text("", p.UnitId, p.UnitFactor, p.PriceSatang)
		if u := unitNow(b.units, p.UnitId); u != nil && *u == unitOfPrice(p) { // else it is stale, and its factor is only what somebody sent
			isPriced = true
			compare(*u, p.PriceSatang, true)
		}
	}
	c.add(purchaseapi.CheckCost, hasCost && isBefore, now != then && (now >= b.times.Cost*then || then >= b.times.Cost*now))
	c.add(purchaseapi.CheckPrice, hasCost && isPriced, len(c.prices) > 0)

	all := int64(0) // of this product, in all of its lots
	for _, o := range d.Lines {
		if o.ProductId == l.ProductId {
			n, ok := inBase(o)
			all, isCounted = all+n, isCounted && ok
		}
	}
	c.add(purchaseapi.CheckQuantity, isCounted && last.MostID != 0, all >= b.times.Quantity*last.MostQty)
	c.add(purchaseapi.CheckUnit, l.UnitId != nil && last.MostID != 0, !b.cameIn(l.UnitId, last.Units))

	amount, bought := int64(0), int64(0)
	isKnown := l.LineTotal != nil && l.Qty != nil && (l.UnitPrice != nil || *l.Qty == 0)
	if isKnown && *l.Qty > 0 {
		bought = int64(*l.Qty)
		amount = bought * *l.UnitPrice
	}
	c.add(purchaseapi.CheckAmount, isKnown, isKnown && differ(amount, *l.LineTotal, (bought+1)/2))
	c.seen = text(l.ProductId, l.UnitId, l.Qty, l.FreeQty, l.UnitPrice, l.LineTotal, l.LineDiscount, cost, all, c.rows) + typed + c.oddPrices()
	return c
}

// isOdd compares a price for so many of the base unit with what qty of them cost.
func (b basis) isOdd(satang int64, factor int32, cost, qty int64) bool {
	asks, pays := satang*qty, cost*int64(factor)
	return asks >= b.times.Markup*pays || pays >= b.times.Loss*asks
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
	vat      org.VAT // only of a draft, as basis
	basis    basis
	bill     checked
	lines    []checked
	accepted []purchasedb.ListAcceptedRow
	told     map[int64]string // the unit costs of a product of which this person got to know whether they are unusual
}

func reviewOf(ctx context.Context, r db.Reader, one receipt, units []catalog.Unit) (out review, err error) {
	out.receipt = one
	if out.accepted, err = purchasedb.New(r).ListAccepted(ctx, purchasedb.ListAcceptedParams{Shop: r.Actor().Shop, Receipt: one.ID}); err != nil {
		return out, err
	}
	if !one.isDraft() {
		out.bill.unchecked = []purchaseapi.GoodsReceiptCheck{}
		for _, l := range one.lines {
			c := checked{unchecked: []purchaseapi.GoodsReceiptCheck{}}
			c.add(purchaseapi.CheckCost, l.IsCostUnusual != nil, l.IsCostUnusual != nil && *l.IsCostUnusual)
			out.lines = append(out.lines, c)
		}
		for _, a := range out.accepted { // the cost is above, whatever somebody accepted
			c, kind := &out.bill, purchaseapi.GoodsReceiptCheck(a.Kind)
			if a.LineID != nil {
				c = &out.lines[slices.IndexFunc(one.lines, func(l purchasedb.ListReceiptLinesRow) bool { return l.ID == *a.LineID })]
			}
			if kind != purchaseapi.CheckCost {
				c.unusual = append(c.unusual, kind)
			}
		}
		return out, nil
	}
	products := productsOf(one.details)
	told, err := purchasedb.New(r).ListTold(ctx, purchasedb.ListToldParams{Shop: r.Actor().Shop, Staff: r.Actor().Staff, Products: products})
	if err != nil {
		return out, err
	}
	out.told = map[int64]string{}
	for _, t := range told {
		out.told[t.ProductID] = t.UnitCosts
	}
	if out.vat, err = org.VATOf(ctx, r); err != nil {
		return out, err
	}
	if out.basis, err = basisOf(ctx, r, products, units, out.vat); err != nil {
		return out, err
	}
	out.bill, out.lines = out.basis.checksOf(one.details)
	return out, nil
}

// costOf is what the check of the cost says about a product in all of its lines together, and of which unit costs.
func (v review) costOf(product int64) (c checked, unitCosts string) {
	all := []string{}
	for i, one := range v.lines {
		if v.receipt.lines[i].ProductID != product || one.unitCost == "" {
			continue
		}
		all = append(all, one.unitCost)
		c.add(purchaseapi.CheckCost, !slices.Contains(one.unchecked, purchaseapi.CheckCost), slices.Contains(one.unusual, purchaseapi.CheckCost))
	}
	slices.Sort(all)
	c.unusual, c.unchecked = slices.Compact(c.unusual), slices.Compact(c.unchecked)
	return c, strings.Join(slices.Compact(all), " ")
}

// seenBy is the review as somebody may know it. Whether a cost is unusual says something about the last one. Who may not see
// costs gets to know it when they confirm, for the unit costs of that moment. With others they have to accept the line, and
// get no result. Of money that they may not see they get to know nothing.
func (v review) seenBy(who receiver) review {
	live := v
	v.lines = slices.Clone(v.lines)
	for i := range v.lines {
		c, product := &v.lines[i], v.receipt.lines[i].ProductID
		if !v.showsMoney(who) {
			c.hide(purchaseapi.CheckCost, purchaseapi.CheckPrice)
			if v.isDraft() {
				c.atConfirm = []purchaseapi.GoodsReceiptCheck{purchaseapi.CheckCost, purchaseapi.CheckPrice}
			}
		} else if !who.seesCost && c.unitCost != "" {
			c.hide(purchaseapi.CheckCost)
			cost, unitCosts := live.costOf(product)
			if told, ok := v.told[product]; !ok {
				c.atConfirm = []purchaseapi.GoodsReceiptCheck{purchaseapi.CheckCost}
			} else if told != unitCosts {
				c.unusual = append(c.unusual, purchaseapi.CheckChanged)
			} else {
				c.unusual, c.unchecked = append(c.unusual, cost.unusual...), append(c.unchecked, cost.unchecked...)
			}
		}
		if v.isDraft() {
			c.seal(v.vat)
		}
	}
	if v.isDraft() {
		v.bill.seal(v.vat)
	}
	return v
}

// yes is who accepted something unusual in a line, or in the total without one, with all as it is now. Nil: nobody. Who
// accepted the cost accepted that it changed. A confirmed receipt has the cost as it was, also when who accepted the line
// got to know only that it changed.
func (v review) yes(line *int64, kind purchaseapi.GoodsReceiptCheck, c checked) *purchasedb.ListAcceptedRow {
	other := kind
	if v.isDraft() && kind == purchaseapi.CheckChanged {
		other = purchaseapi.CheckCost
	} else if !v.isDraft() && kind == purchaseapi.CheckCost {
		other = purchaseapi.CheckChanged
	}
	i := slices.IndexFunc(v.accepted, func(a purchasedb.ListAcceptedRow) bool {
		return reflect.DeepEqual(a.LineID, line) && (a.Kind == string(kind) || a.Kind == string(other)) && (a.Seen == c.seen || !v.isDraft())
	})
	if i < 0 {
		return nil
	}
	return &v.accepted[i]
}

// open is what nobody accepted of a line.
func (v review) open(line *int64, c checked) (open []purchaseapi.GoodsReceiptCheck) {
	for _, kind := range c.unusual {
		if v.yes(line, kind, c) == nil {
			open = append(open, kind)
		}
	}
	return open
}

// shown is what a screen gets. The numbers are only for who may see costs.
func (v review) shown(ctx context.Context, r db.Reader, who receiver) (out purchaseapi.GoodsReceiptChecks, err error) {
	v = v.seenBy(who)
	of := func(line *int64, c checked) (purchaseapi.GoodsReceiptChecked, error) {
		one := purchaseapi.GoodsReceiptChecked{Seen: c.token, Unusual: []purchaseapi.GoodsReceiptUnusual{}, Unchecked: c.unchecked, AtConfirm: append([]purchaseapi.GoodsReceiptCheck{}, c.atConfirm...)}
		if who.seesCost && line != nil && v.isDraft() {
			one.Compared = &c.compared
		}
		for _, kind := range c.unusual {
			says := purchaseapi.GoodsReceiptUnusual{Check: kind}
			if yes := v.yes(line, kind, c); yes != nil {
				name, err := org.NameOf(ctx, r, yes.CreatedBy)
				if err != nil {
					return one, err
				}
				says.AcceptedBy, says.AcceptedAt = name, &yes.CreatedAt.Time
			}
			if kind == purchaseapi.CheckPrice {
				says.Prices = c.prices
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

// settle refuses a receipt with something unusual that nobody accepted. Else the caller goes on to confirm it, and only what
// was accepted as it is now stays. Who may not see costs gets to know about the costs when nothing else is open. That is
// written down whatever the answer is, so the transaction has to be committed also after a refusal.
func (v review) settle(ctx context.Context, tx *db.Tx, who receiver) (refusal, err error) {
	q, tells := purchasedb.New(tx), []purchasedb.TellParams{}
	if refusal = v.seenBy(who).refusal(); refusal == nil && !who.seesCost {
		for _, product := range productsOf(v.details) {
			c, unitCosts := v.costOf(product)
			if _, ok := v.told[product]; !ok && unitCosts != "" && len(c.unchecked) == 0 {
				v.told[product] = unitCosts
				tells = append(tells, purchasedb.TellParams{Receipt: v.ID, Product: product, UnitCosts: unitCosts, By: who.Staff})
			}
		}
		refusal = v.seenBy(who).refusal()
	}
	action := receiptConfirmed
	if refusal != nil {
		action = receiptTold
	}
	if refusal == nil || len(tells) > 0 {
		if err := audit.Do(ctx, tx, action, ""); err != nil {
			return nil, err
		}
	}
	for _, tell := range tells {
		if err := q.Tell(ctx, tell); err != nil {
			return nil, err
		}
	}
	if refusal != nil {
		return refusal, nil
	}
	holds := []int64{}
	for _, a := range v.accepted {
		c := v.bill
		if a.LineID != nil {
			c = v.lines[slices.IndexFunc(v.receipt.lines, func(l purchasedb.ListReceiptLinesRow) bool { return l.ID == *a.LineID })]
		}
		if a.Seen == c.seen {
			holds = append(holds, a.ID)
		}
	}
	return nil, q.DropAccepted(ctx, purchasedb.DropAcceptedParams{Shop: who.Shop, Receipt: v.ID, But: holds})
}

// refusal names each line with something that nobody accepted, or is nil.
func (v review) refusal() error {
	wrong := []string{}
	name := func(where string, line *int64, c checked) {
		names := []string{}
		for _, kind := range v.open(line, c) {
			names = append(names, checkNames[kind])
		}
		if len(names) > 0 {
			wrong = append(wrong, where+" ("+strings.Join(names, ", ")+")")
		}
	}
	for i, c := range v.lines {
		name(fmt.Sprintf("บรรทัด %d", i+1), &v.receipt.lines[i].ID, c)
	}
	name("ท้ายบิล", nil, v.bill)
	if len(wrong) == 0 {
		return nil
	}
	return problem.New(problem.Conflict, "unusual", "มีข้อผิดปกติที่ยังไม่มีใครยืนยัน: "+strings.Join(wrong, " · ")+" แก้ให้ถูก หรือตรวจกับบิลแล้วยืนยันบรรทัดนั้น")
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
		v = v.seenBy(me)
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
		if open := v.open(line, c); len(open) > 0 { // else it is sent again
			if err := audit.Do(ctx, tx, receiptAccepted, ""); err != nil {
				return err
			}
			for _, kind := range open {
				if err := purchasedb.New(tx).Accept(ctx, purchasedb.AcceptParams{Receipt: id, Line: line, Kind: string(kind), Seen: c.seen, By: who.Staff}); err != nil {
					return err
				}
			}
		}
		out, err = stateOf(ctx, tx, now, me)
		return err
	})
	return out, err
}
