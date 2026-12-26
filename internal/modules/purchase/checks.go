package purchase

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"maps"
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
	purchaseapi.CheckChanged:  "แก้ตัวเลขหลังตรวจแล้ว",
}

// fromBefore are the checks against what came before. Who may not see costs gets no result of them until they confirm, and
// then one for each product of a draft.
var fromBefore = []purchaseapi.GoodsReceiptCheck{purchaseapi.CheckCost, purchaseapi.CheckPrice, purchaseapi.CheckQuantity}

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
	kind   purchaseapi.GoodsReceiptCheck
	seen   string
	isHeld bool // it was told before, and may not be so any more
}

// checked is what the checks say about one line, or about the total of a bill.
type checked struct {
	unusual   []unusual
	unchecked []purchaseapi.GoodsReceiptCheck
	atConfirm []purchaseapi.GoodsReceiptCheck
	seen      map[purchaseapi.GoodsReceiptCheck]string // what each check compared, whatever it found
	rows      []int64                                  // what is not in the draft, for the token
	token     string                                   // tells one state of what is not in the draft from another. It gives away no number
	compared  purchaseapi.GoodsReceiptCompared
}

// add takes what a check says. Not known is not the same as fine.
func (c *checked) add(kind purchaseapi.GoodsReceiptCheck, isKnown, isUnusual bool, seen ...any) {
	if c.seen == nil {
		c.seen = map[purchaseapi.GoodsReceiptCheck]string{}
	}
	c.seen[kind] = fmt.Sprint(seen...)
	if !isKnown {
		c.unchecked = append(c.unchecked, kind)
	} else if isUnusual {
		c.unusual = append(c.unusual, unusual{kind, c.seen[kind], false})
	}
}

// seal makes the token from the numbers of rows, which never change once they are there, and the VAT of the shop. The person
// may have no right to see costs, and could find a short number behind a hash by trying, so no amount goes in, and nothing
// is in unusual that they may not know.
func (c *checked) seal(vat org.VAT) {
	text := fmt.Sprint(c.rows)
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
	bill.add(purchaseapi.CheckTotal, known, known && differ(sum, *d.BillTotal, int64(len(d.Lines))), sum, " ", orUnknown(d.BillTotal))
	return bill, lines
}

// differ allows for what a supplier rounds.
func differ(a, b, most int64) bool { return max(a-b, b-a) > most }

// orUnknown is for the text of what was compared.
func orUnknown(n *int64) any {
	if n == nil {
		return "?"
	}
	return *n
}

func (b basis) line(d purchaseapi.GoodsReceiptDetails, l purchaseapi.GoodsReceiptLine, cost *int64) checked {
	c, last := checked{unchecked: []purchaseapi.GoodsReceiptCheck{}, rows: make([]int64, 3)}, purchasedb.ReceivedBeforeRow{}
	if i := slices.IndexFunc(b.before, func(p purchasedb.ReceivedBeforeRow) bool { return p.ProductID == l.ProductId }); i >= 0 {
		last = b.before[i]
		c.rows[0], c.rows[1], c.compared.MostQty = last.LastID, last.MostID, &last.MostQty
	}
	qty, isCounted := inBase(l)
	// What only came free has no cost to compare. More than a lot may hold cannot be confirmed anyway.
	hasCost := isCounted && qty > 0 && qty <= mostInStock && cost != nil && (*l.Qty > 0 || *cost > 0)

	isKnown := hasCost && last.LastQty > 0 && last.IsCostKnown
	if last.LastQty > 0 && last.IsCostKnown {
		c.compared.LastCost, c.compared.LastQty = &last.LastCost, &last.LastQty
	}
	now, then := int64(0), int64(0)
	if isKnown {
		now, then = *cost*last.LastQty, last.LastCost*qty
	}
	c.add(purchaseapi.CheckCost, isKnown, now != then && (now >= b.times.Cost*then || then >= b.times.Cost*now), l.ProductId, " ", orUnknown(cost), " ", qty, " ", last.LastID)

	price := b.priceOf(l)
	if price != nil {
		c.rows[2], c.compared.PriceSatang, c.compared.PriceFactor = price.ID, &price.Satang, &price.Unit.Factor
	}
	isKnown = hasCost && price != nil
	asks, pays := int64(0), int64(0)
	if isKnown {
		asks, pays = price.Satang*qty, *cost*int64(price.Unit.Factor)
	}
	c.add(purchaseapi.CheckPrice, isKnown, asks >= b.times.Markup*pays || pays >= b.times.Loss*asks, l.ProductId, " ", orUnknown(cost), " ", qty, " ", c.rows[2])

	all := int64(0) // of this product, in all of its lots
	for _, o := range d.Lines {
		if o.ProductId == l.ProductId {
			n, ok := inBase(o)
			all, isCounted = all+n, isCounted && ok
		}
	}
	c.add(purchaseapi.CheckQuantity, isCounted && last.MostID != 0, all >= b.times.Quantity*last.MostQty, l.ProductId, " ", all, " ", last.MostID)
	c.add(purchaseapi.CheckUnit, l.UnitId != nil && last.MostID != 0, !b.cameIn(l.UnitId, last.Units), l.ProductId, " ", orUnknown(l.UnitId))

	amount, bought := int64(0), int64(0)
	if isKnown = l.LineTotal != nil && l.Qty != nil && (l.UnitPrice != nil || *l.Qty == 0); isKnown && *l.Qty > 0 {
		bought = int64(*l.Qty)
		amount = bought * *l.UnitPrice
	}
	c.add(purchaseapi.CheckAmount, isKnown, isKnown && differ(amount, *l.LineTotal, (bought+1)/2), amount, " ", orUnknown(l.LineTotal))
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

// review is what the checks of a receipt say, who accepted what, and what was told to who may not see costs.
type review struct {
	receipt
	vat      org.VAT // only of a draft
	bill     checked
	lines    []checked
	accepted []purchasedb.ListAcceptedRow
	told     []purchasedb.ListToldRow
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
					c.unusual = append(c.unusual, unusual{purchaseapi.GoodsReceiptCheck(a.Kind), a.Seen, false})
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
	if out.told, err = purchasedb.New(r).ListTold(ctx, purchasedb.ListToldParams{Shop: r.Actor().Shop, Receipt: one.ID}); err != nil {
		return out, err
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

// productState is all that the checks of a product from before compared, in every line of it.
func (v review) productState(product int64) string {
	all := []string{}
	for i, l := range v.receipt.lines {
		if l.ProductID == product {
			all = append(all, compared(v.lines[i]))
		}
	}
	return strings.Join(all, "; ")
}

func compared(c checked) string {
	all := []string{}
	for _, kind := range fromBefore {
		all = append(all, c.seen[kind])
	}
	return strings.Join(all, ", ")
}

// held is what has to be accepted in each line of a product because of what was told about it, whatever its numbers are now.
func (v review) held(product int64) (kinds []purchaseapi.GoodsReceiptCheck) {
	i := slices.IndexFunc(v.told, func(t purchasedb.ListToldRow) bool { return t.ProductID == product })
	if i < 0 {
		return nil
	}
	for _, kind := range strings.Fields(v.told[i].Kinds) {
		kinds = append(kinds, purchaseapi.GoodsReceiptCheck(kind))
	}
	if len(kinds) == 0 && v.told[i].Seen != v.productState(product) {
		kinds = append(kinds, purchaseapi.CheckChanged)
	}
	return kinds
}

// seenBy is the review of a draft as somebody may know it. Who may not see costs gets of fromBefore only what was told.
func (v review) seenBy(who receiver) review {
	if !v.isDraft() {
		return v
	}
	isHidden := func(kind purchaseapi.GoodsReceiptCheck) bool {
		return !who.seesCost && slices.Contains(fromBefore, kind)
	}
	live := v.lines
	v.lines = slices.Clone(live)
	for i := range v.lines {
		c := &v.lines[i]
		c.unusual = slices.DeleteFunc(slices.Clone(c.unusual), func(u unusual) bool { return isHidden(u.kind) })
		c.unchecked = slices.DeleteFunc(slices.Clone(c.unchecked), isHidden)
		held := review{receipt: v.receipt, lines: live, told: v.told}.held(v.receipt.lines[i].ProductID)
		for _, kind := range held {
			seen := c.seen[kind]
			if kind == purchaseapi.CheckChanged {
				seen = compared(*c)
			}
			if !slices.ContainsFunc(c.unusual, func(u unusual) bool { return u.kind == kind }) {
				c.unusual = append(c.unusual, unusual{kind, seen, true})
			}
		}
		for _, kind := range fromBefore {
			if isHidden(kind) && !slices.Contains(held, kind) {
				c.atConfirm = append(c.atConfirm, kind)
			}
		}
		c.seal(v.vat)
	}
	v.bill.seal(v.vat)
	return v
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
	v = v.seenBy(who)
	of := func(line *int64, c checked) (purchaseapi.GoodsReceiptChecked, error) {
		one := purchaseapi.GoodsReceiptChecked{Seen: c.token, Unusual: []purchaseapi.GoodsReceiptUnusual{}, Unchecked: c.unchecked, AtConfirm: append([]purchaseapi.GoodsReceiptCheck{}, c.atConfirm...)}
		if who.seesCost && line != nil && v.isDraft() {
			one.Compared = &c.compared
		}
		for _, u := range c.unusual {
			says := purchaseapi.GoodsReceiptUnusual{Check: u.kind, IsHeld: u.isHeld}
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

// tell writes down what the checks from before say about each product that nobody was told about, when they found something
// that nobody accepted. A product has one answer, whatever its lines are. What was fine is written down too: its numbers are not checked again after that.
func (v review) tell(ctx context.Context, tx *db.Tx) (told []purchasedb.ListToldRow, err error) {
	found := map[int64][]string{}
	isFound := false
	for i, c := range v.lines {
		l := &v.receipt.lines[i]
		if slices.ContainsFunc(v.told, func(t purchasedb.ListToldRow) bool { return t.ProductID == l.ProductID }) {
			continue
		}
		kinds := append([]string{}, found[l.ProductID]...)
		open, _ := v.open(&l.ID, c)
		for _, u := range open {
			if slices.Contains(fromBefore, u.kind) && !slices.Contains(kinds, string(u.kind)) {
				kinds, isFound = append(kinds, string(u.kind)), true
			}
		}
		found[l.ProductID] = kinds
	}
	if !isFound {
		return v.told, nil
	}
	if err := audit.Do(ctx, tx, receiptTold, ""); err != nil {
		return nil, err
	}
	q := purchasedb.New(tx)
	for _, product := range slices.Sorted(maps.Keys(found)) {
		if err := q.Tell(ctx, purchasedb.TellParams{Receipt: v.ID, Product: product, Kinds: strings.Join(found[product], " "), Seen: v.productState(product), By: tx.Actor().Staff}); err != nil {
			return nil, err
		}
	}
	return q.ListTold(ctx, purchasedb.ListToldParams{Shop: tx.Actor().Shop, Receipt: v.ID})
}

// settle refuses a receipt with something unusual that nobody accepted, or gives the rows that say who accepted the rest.
// What it tells must stay when it refuses, so the transaction has to be committed then. Who may not see costs gets what they
// know already first, and the checks from before when nothing else is open.
func (v review) settle(ctx context.Context, tx *db.Tx, who receiver) (held []int64, refusal, err error) {
	held, refusal = v.seenBy(who).refusal()
	if refusal == nil && !who.seesCost {
		if v.told, err = v.tell(ctx, tx); err != nil {
			return nil, nil, err
		}
		held, refusal = v.seenBy(who).refusal()
	}
	live, _ := v.refusal() // also what somebody who may see costs accepted, and nobody else knows of
	return append(append([]int64{}, held...), live...), refusal, nil
}

// refusal names each line with something that nobody accepted, or is nil. held are the rows about what somebody did.
func (v review) refusal() (held []int64, refusal error) {
	wrong := []string{}
	name := func(where string, line *int64, c checked) {
		open, yes := v.open(line, c)
		held = append(held, yes...)
		names := []string{}
		for _, u := range open {
			names = append(names, checkNames[u.kind])
		}
		if len(names) > 0 {
			wrong = append(wrong, where+" ("+strings.Join(names, ", ")+")")
		}
	}
	for i, c := range v.lines {
		name(fmt.Sprintf("บรรทัด %d", i+1), &v.receipt.lines[i].ID, c)
	}
	name("ท้ายบิล", nil, v.bill)
	if len(wrong) > 0 {
		refusal = problem.New(problem.Conflict, "unusual", "มีข้อผิดปกติที่ยังไม่มีใครยืนยัน: "+strings.Join(wrong, " · ")+" แก้ให้ถูก หรือตรวจกับบิลแล้วยืนยันบรรทัดนั้น")
	}
	return held, refusal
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
