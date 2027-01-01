package sale

import (
	"cmp"
	"context"
	"encoding/json"
	"math/big"
	"slices"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/money"
)

// What customers bring back of a bill (docs/design/02-flows-rules.md section 3, test/scenarios/BIL-03.md).

// Why something cannot come back. The codes of the answer.
const (
	amountUnknown  = "bill_amount_unknown" // these two: nobody can tell what a customer gets back, whatever they bring
	amountWrong    = "bill_amount_wrong"
	lineNotInStock = "line_not_in_stock"
)

const (
	returnedTooMany = "returned_too_many"
	nothingWaits    = "ของส่วนที่ไม่ทราบล็อตมีคนคืนไปแล้ว หรือมีล็อตแล้ว ดูจำนวนใหม่แล้วลองอีกครั้ง"
	lotsChanged     = "ล็อตของรายการที่คืนเพิ่งเปลี่ยน ดูจำนวนใหม่แล้วลองอีกครั้ง"
)

// smallestCoin is what cash comes back in at a shop that does not round, in satang.
const smallestCoin = 25

// returnable is what a bill sold and what came back of it, so what can still come back.
type returnable struct {
	lines          []returnableLine // each line of the bill, from line 1
	paid, refunded int64            // satang
	step           int64            // cash comes back in whole steps of so many satang
	why            string           // amountUnknown or amountWrong. Then no net and no paid is right
	returns        []saledb.BillReturnsRow
	came           []saledb.BillReturnLinesRow
}

type returnableLine struct {
	id        int64
	product   *int64
	net       int64           // satang, after all discounts
	qty, back int32           // sold, and came back
	lots      []returnableLot // the last one is lot 0 when something lacks one
	lacks     int32           // sold and not back yet, and still without a lot
	noLot     int32           // of back, what is in no lot
	each      int64           // of qty, what one of the base unit is that the bill says: more than 1 when its product was merged into another one
}

type returnableLot struct {
	stock.SoldLot
	back int32
}

// ofLot is what the line took of a lot.
func (l returnableLine) ofLot(lot int64) (its stock.SoldLot) {
	if i := slices.IndexFunc(l.lots, func(one returnableLot) bool { return one.Lot == lot }); i >= 0 {
		its = l.lots[i].SoldLot
	}
	return its
}

// part is some of one lot that comes back to a line.
type part struct {
	line      int   // in returnable.lines
	lot       int64 // 0: it never had one
	qty       int32
	condition saleapi.BillReturnedLineCondition
}

// readReturnable is for a bill that the reader may see.
func readReturnable(ctx context.Context, r db.Reader, bill int64) (b returnable, err error) {
	q, shop := saledb.New(r), r.Actor().Shop
	rows, err := q.BillLines(ctx, saledb.BillLinesParams{Shop: shop, Sale: bill})
	if err != nil {
		return b, err
	}
	refs := make([]string, len(rows))
	for i, l := range rows {
		refs[i] = refOf(l.ID)
	}
	sold, err := stock.SoldBy(ctx, r, refs)
	if err != nil {
		return b, err
	}
	if b.returns, err = q.BillReturns(ctx, saledb.BillReturnsParams{Shop: shop, Sale: bill}); err != nil {
		return b, err
	}
	if b.came, err = q.BillReturnLines(ctx, saledb.BillReturnLinesParams{Shop: shop, Sale: bill}); err != nil {
		return b, err
	}
	if b.step, err = org.CashRoundingOf(ctx, r); err != nil {
		return b, err
	}
	b.step = cmp.Or(b.step, smallestCoin)
	var said Bill
	if len(rows) == 0 || json.Unmarshal(rows[0].Content, &said) != nil || len(said.Lines) != len(rows) {
		b.why = amountUnknown
	}
	for i, l := range rows {
		one := returnableLine{id: l.ID, product: l.ProductID, each: 1}
		if l.QtyBase == nil {
			b.why = amountUnknown
		} else {
			one.qty = *l.QtyBase
			if said := inBase(l.Qty, l.Factor); said != nil {
				one.each = int64(one.qty / *said)
			}
		}
		for _, lot := range sold[refs[i]].Lots {
			back := int32(0)
			for _, c := range b.came {
				if c.Position == l.Position && c.LotID == lot.Lot {
					back += c.QtyBase
				}
			}
			one.back += back
			one.lots = append(one.lots, returnableLot{lot, back})
		}
		b.lines = append(b.lines, one)
	}
	for _, one := range b.returns {
		if one.Amount == nil { // then nobody can tell what is left of the money either
			b.why = amountUnknown
		} else {
			b.refunded += *one.Amount
		}
	}
	if b.why == "" {
		b.why = b.price(said)
	}
	without, err := q.ReturnedWithoutLot(ctx, saledb.ReturnedWithoutLotParams{Shop: shop, Sale: bill, Why: ReturnNoLot})
	for _, w := range without {
		b.lines[w.Position-1].noLot = w.Qty
	}
	for _, c := range b.came {
		if c.LotID == 0 {
			b.lines[c.Position-1].noLot += c.QtyBase
		}
	}
	for i := range b.lines { // the customer has the money for all of these
		l, its := &b.lines[i], sold[refs[i]]
		l.back += l.noLot
		// Those for which something still waits, as a return of before 00115 dropped nothing. What got a lot since cannot come back again.
		since := l.noLot - its.Dropped
		l.lacks, since = max(0, its.Lacks.Qty-max(0, since)), since-its.Lacks.Qty
		for i := 0; i < len(l.lots) && since > 0; i++ {
			some := min(since, l.lots[i].Qty-l.lots[i].back)
			l.lots[i].back, since, l.noLot = l.lots[i].back+some, since-some, l.noLot-some
		}
		if l.lacks > 0 {
			its.Lacks.Qty = l.lacks
			l.lots = append(l.lots, returnableLot{SoldLot: its.Lacks})
		}
	}
	return b, err
}

// ReturnsOf is for the module of the stock (stock.Returns), which shows how goods came into the quarantine. Of a bill that the caller may not open it gives nothing.
func ReturnsOf(ctx context.Context, r db.Reader, lines []int64) (map[int64]stock.CustomerReturn, error) {
	me := org.CallerOf(ctx)
	if !me.SeesBills() {
		return nil, nil
	}
	rows, err := saledb.New(r).ReturnsOfLines(ctx, saledb.ReturnsOfLinesParams{Shop: me.Shop, Lines: lines, OnlyOf: viewing(me).asks().OnlyOf, SeesReason: me.May(org.Refund)})
	all := map[int64]stock.CustomerReturn{}
	for _, row := range rows {
		all[row.ID] = stock.CustomerReturn{Bill: row.SaleID, BillNo: orNull(row.BillNo), No: row.ReturnNo, Condition: row.Condition, Reason: orNull(row.Reason), IsReasonUnknown: isUnknown(row.IsReasonUnknown)}
	}
	return all, err
}

// BillsOf is for the module of the stock (stock.Bills), which shows what was sold before it was received. Of a bill that the caller may not open it gives nothing.
func BillsOf(ctx context.Context, r db.Reader, refs []string) (map[string]stock.Bill, error) {
	me, lines := org.CallerOf(ctx), []int64{}
	if !me.SeesBills() {
		return nil, nil
	}
	for _, ref := range refs {
		if number, is := strings.CutPrefix(ref, refOfLine); is {
			line, _ := strconv.ParseInt(number, 10, 64) // the database takes no other
			lines = append(lines, line)
		}
	}
	rows, err := saledb.New(r).BillsOfLines(ctx, saledb.BillsOfLinesParams{Shop: me.Shop, Lines: lines, OnlyOf: viewing(me).asks().OnlyOf})
	all := map[string]stock.Bill{}
	for _, row := range rows {
		all[refOf(row.ID)] = stock.Bill{ID: row.SaleID, No: orNull(row.BillNo)}
	}
	return all, err
}

// CameBack is for the module of the stock (stock.CameBack), which undoes what filled a backorder. It is a number, so it does not matter who asks.
func CameBack(ctx context.Context, r db.Reader, refs []string, lots []int64) (map[stock.TookFrom]int32, error) {
	lines := []int64{}
	for _, ref := range refs {
		line, err := strconv.ParseInt(strings.TrimPrefix(ref, refOfLine), 10, 64)
		if err != nil {
			return nil, err
		}
		lines = append(lines, line)
	}
	rows, err := saledb.New(r).ReturnedToLots(ctx, saledb.ReturnedToLotsParams{Shop: r.Actor().Shop, Lines: lines, Lots: lots})
	all := map[stock.TookFrom]int32{}
	for _, row := range rows {
		all[stock.TookFrom{Ref: refOf(row.LineID), Lot: row.LotID}] = row.Qty
	}
	return all, err
}

// locked is b as it is once nobody else moves what the bill sold: somebody may just have voided the receipt that one of its lots came with (BUY-04/S63).
func (b returnable) locked(ctx context.Context, tx *db.Tx, bill int64) (returnable, error) {
	refs, products := []string{}, []int64{}
	for _, l := range b.lines {
		refs, products = append(refs, refOf(l.id)), append(products, amount(l.product))
	}
	if err := stock.LockSold(ctx, tx, refs, products); err != nil {
		return b, err
	}
	return readReturnable(ctx, tx, bill)
}

// isUnknown is there only when it is so.
func isUnknown(is bool) *bool {
	if !is {
		return nil
	}
	return &is
}

// price fills in what the customer paid, and says why nobody can tell.
func (b *returnable) price(said Bill) (why string) {
	paid, unsaid := said.sum(), false
	if said.Total == nil || paid == nil {
		return amountUnknown
	}
	left := *said.Total
	if left < 0 || left > money.Most {
		why = amountWrong
	}
	for i, l := range said.Lines {
		if l.Total == nil {
			return amountUnknown
		}
		off := amount(l.Discount) // null: the line may have no discount, as of a drug, so it has no part of that of the bill
		unsaid = unsaid || l.Discount == nil
		if off < 0 || *l.Total < off || *l.Total > money.Most {
			why = amountWrong
			continue
		}
		b.lines[i].net = *l.Total - off
		left -= b.lines[i].net
	}
	if given, _ := gifts(said); why == "" && left != 0 && unsaid && slices.Contains(given, 0) { // or an older terminal did not say it
		return amountUnknown
	}
	is := new(big.Int).Add(big.NewInt(*said.Total), big.NewInt(amount(said.Rounding)))
	if why != "" || left != 0 || paid.Cmp(is) != 0 || paid.Sign() < 0 || paid.CmpAbs(big.NewInt(money.Most)) > 0 ||
		slices.ContainsFunc(said.paid(), func(p Payment) bool { return *p.Amount < 0 }) {
		return amountWrong
	}
	b.paid = paid.Int64()
	return ""
}

// isNotInStock says that some of the line never was in the stock, and waits for nothing.
func (l returnableLine) isNotInStock() bool {
	return len(l.lots) == 0 && (l.qty == 0 || l.back < l.qty)
}

// worth is what all that came back of the line comes to, rounded down.
func (l returnableLine) worth() int64 {
	satang, _, _ := money.Part(l.net, int64(l.back), int64(l.qty)) // never more than net
	return satang
}

// rest is all that can still come back.
func (b returnable) rest() (parts []part) {
	for i, l := range b.lines {
		for _, lot := range l.lots {
			if left := lot.Qty - lot.back; left > 0 {
				parts = append(parts, part{line: i, lot: lot.Lot, qty: left})
			}
		}
	}
	return parts
}

// comesTo is what the customer gets when these come back too, in satang, and the part of each in its line. It goes by all that came back so far, so
// it adds up to the same in any order and is never more than they paid. With the last of the bill they get what is left of that. It is nothing, and not
// less, when the cash of before was raised by more than these are worth.
func (b returnable) comesTo(parts []part) (total int64, each []int64) {
	lines, isAll := slices.Clone(b.lines), true
	for _, p := range parts {
		l := &lines[p.line]
		before := l.worth()
		l.back += p.qty
		each = append(each, l.worth()-before)
	}
	for _, l := range lines {
		total += l.worth()
		isAll = isAll && l.back == l.qty
	}
	if isAll || total > b.paid { // more: it was rounded down when they paid
		total = b.paid
	}
	return max(0, total-b.refunded), each
}

// cashUp is what is added to the cash of a return that comes to satang, so that there are coins for it, and never more in all than they paid.
// inCoins of web/src/ui/return-money.ts is the same, by test/cases/return-cash.json.
func (b returnable) cashUp(cash, satang int64) int64 {
	off := cash % b.step
	if off <= 0 {
		return 0
	}
	return min(b.step-off, b.paid-b.refunded-satang)
}

func (h handlers) GetBillReturns(ctx context.Context, r saleapi.GetBillReturnsRequestObject) (saleapi.GetBillReturnsResponseObject, error) {
	if err := maySeeBills(ctx); err != nil {
		return nil, err
	}
	out, err := h.s.returns(ctx, viewerOf(ctx), org.CallerOf(ctx).May(org.Refund), r.Id)
	if err != nil {
		return nil, err
	}
	return saleapi.GetBillReturns200JSONResponse(out), nil
}

// returns reads what came back of a bill, and what still can. Only who mayRefund gets the reasons: they may say something about health.
func (s *Service) returns(ctx context.Context, who viewer, mayRefund bool, bill int64) (out saleapi.BillReturns, err error) {
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		if _, _, err := who.find(ctx, r, bill); err != nil {
			return err
		}
		b, err := readReturnable(ctx, r, bill)
		if err != nil {
			return err
		}
		if out.Lines, err = b.shown(ctx, r); err != nil {
			return err
		}
		out.CashStepSatang = b.step
		if out.Why = orNull(b.why); b.why == "" {
			left, _ := b.comesTo(b.rest())
			out.PaidSatang, out.LeftSatang = &b.paid, &left
			for i, l := range b.lines {
				out.Lines[i].NetSatang = &l.net
			}
		}
		out.Returns, err = b.cameBack(ctx, r, bill, mayRefund)
		return err
	})
	return out, err
}

// shown is the lines without any money.
func (b returnable) shown(ctx context.Context, r db.Reader) ([]saleapi.BillReturnable, error) {
	ids := []int64{}
	for _, l := range b.lines {
		for _, lot := range l.lots {
			ids = append(ids, lot.Lot)
		}
	}
	lots, err := stock.LotsByID(ctx, r, ids)
	all := make([]saleapi.BillReturnable, len(b.lines))
	for i, l := range b.lines {
		all[i] = saleapi.BillReturnable{Line: int32(i + 1), LacksQty: l.lacks, Lots: make([]saleapi.BillReturnableLot, len(l.lots))}
		if l.qty > 0 {
			all[i].QtyBase = &l.qty
		}
		if l.noLot > 0 {
			all[i].ReturnedNoLotQty = &l.noLot
		}
		if l.isNotInStock() {
			all[i].Why = new(lineNotInStock)
		}
		for k, lot := range l.lots {
			is := lots[lot.Lot]
			all[i].Lots[k] = saleapi.BillReturnableLot{LotId: lot.Lot, LotNo: is.LotNo, ExpiresOn: lot.Expires, IsExpired: lot.IsExpired, SoldQty: lot.Qty, ReturnedQty: lot.back, LeftQty: lot.Qty - lot.back, IsHeld: lot.IsHeld}
		}
	}
	return all, err
}

func (b returnable) cameBack(ctx context.Context, r db.Reader, bill int64, mayRefund bool) ([]saleapi.BillReturn, error) {
	paid, err := saledb.New(r).BillReturnPayments(ctx, saledb.BillReturnPaymentsParams{Shop: r.Actor().Shop, Sale: bill})
	if err != nil {
		return nil, err
	}
	devices, err := org.DeviceNames(ctx, r)
	if err != nil {
		return nil, err
	}
	all, names := make([]saleapi.BillReturn, len(b.returns)), map[*int64]**string{}
	for i, one := range b.returns {
		all[i] = saleapi.BillReturn{ReturnId: one.ID, No: one.ReturnNo, At: when(one.At), StaffId: one.StaffID, DeviceId: one.DeviceID, DeviceName: devices[one.DeviceID], IsVoid: one.IsVoid, AmountSatang: one.Amount,
			Lines: []saleapi.BillReturnedLine{}, Payments: []saleapi.BillReturnPaid{}}
		if all[i].At == nil {
			all[i].ReceivedAt = &one.CreatedAt.Time
		}
		if mayRefund {
			all[i].Reason, all[i].IsReasonUnknown = one.Reason, isUnknown(one.Reason == nil)
		}
		names[all[i].StaffId] = &all[i].StaffName
		for _, c := range b.came {
			if c.ReturnID == one.ID {
				all[i].Lines = append(all[i].Lines, saleapi.BillReturnedLine{Line: c.Position, LotId: c.LotID, Qty: c.QtyBase, Condition: saleapi.BillReturnedLineCondition(c.Condition), AmountSatang: c.Amount})
			}
		}
		for _, p := range paid {
			if p.ReturnID == one.ID {
				all[i].Payments = append(all[i].Payments, saleapi.BillReturnPaid{Method: (*saleapi.BillPayMethod)(p.Method), Channel: p.Channel, AmountSatang: p.Amount})
			}
		}
	}
	return all, nameEach(ctx, r, names)
}
