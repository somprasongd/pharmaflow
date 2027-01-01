package sale

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const goodsReturned = "bill.returned"

var errNeedsPharmacist = problem.New(problem.Forbidden, "needs_pharmacist", "ยา หรือสินค้าที่อาจเป็นยา ต้องให้เภสัชกรของสาขาที่มีเลขใบอนุญาตเป็นผู้บันทึกว่าขายต่อได้ เลือก \"ยังไม่ตรวจ\" เพื่อส่งเข้าที่กักก่อนได้")

var errReused = conflict(0, "request_reused", "คำขอนี้ซ้ำกับการคืนอื่น ยังไม่มีอะไรถูกบันทึก เปิดบิลใหม่แล้วลองอีกครั้ง")

// notReturned is a conflict that says more than a problem does.
type notReturned struct{ saleapi.BillReturnConflict }

func (e *notReturned) Error() string { return "sale: not returned: " + e.Code }

// conflict is about a line of the bill, or about all of it: line 0.
func conflict(line int32, code, message string) *notReturned {
	e := &notReturned{saleapi.BillReturnConflict{Code: code, Message: message}}
	if line > 0 {
		e.Line, e.Message = &line, fmt.Sprintf("บรรทัดที่ %d %s", line, message)
	}
	return e
}

// isOfNow refuses what somebody else asked for, or somebody before the server was restored, when that is not recorded: a device sends what got no answer again,
// whoever is there by then.
func isOfNow(ctx context.Context, tx *db.Tx, in saleapi.BillReturnRequest) error {
	point, err := db.PointOf(ctx, tx)
	if err == nil && (in.StaffId != nil && *in.StaffId != tx.Actor().Staff || in.Epoch != nil && *in.Epoch != point.Epoch) {
		return askedBefore()
	}
	return err
}

func askedBefore() error {
	return conflict(0, "asked_before", "คำขอนี้เลิกใช้แล้ว เพราะมีคนอื่นใช้เครื่องต่อ เซิร์ฟเวอร์เพิ่งกู้ข้อมูลคืน หรือเครื่องบอกแล้วว่าไม่ได้คืน ยังไม่มีอะไรถูกบันทึก เปิดบิลใหม่แล้วเริ่มคืนอีกครั้ง")
}

// partsOf finds the lot of each line that somebody asked for, and refuses what is more than can come back.
func (b returnable) partsOf(asked []saleapi.BillReturnLine) (parts []part, err error) {
	wrong := []problem.Field{}
	if len(asked) == 0 {
		return nil, problem.Wrong(problem.Field{Name: "lines", Message: "เลือกของที่คืนอย่างน้อย 1 รายการ"})
	}
	for i, a := range asked {
		refuse := func(name, message string) {
			wrong = append(wrong, problem.Field{Name: fmt.Sprintf("lines.%d.%s", i, name), Message: message})
		}
		if a.Qty < 1 {
			refuse("qty", "ใส่จำนวนตั้งแต่ 1 ขึ้นไป")
		}
		if !a.Condition.Valid() {
			refuse("condition", "เลือกสภาพของ")
		}
		if a.Line < 1 || int(a.Line) > len(b.lines) {
			refuse("line", "บิลนี้ไม่มีบรรทัดนี้")
			continue
		}
		l, at := b.lines[a.Line-1], -1
		switch {
		case l.isNotInStock():
			return nil, conflict(a.Line, lineNotInStock, "ไม่เคยตัดสต็อก จึงคืนเข้าล็อตใดไม่ได้")
		case a.LotId != nil:
			at = slices.IndexFunc(l.lots, func(lot returnableLot) bool { return lot.Lot == *a.LotId })
			if at < 0 && *a.LotId == 0 { // it had one when somebody asked
				return nil, conflict(a.Line, returnedTooMany, nothingWaits)
			} else if at < 0 && l.lacks > 0 { // that receipt was voided since
				return nil, conflict(a.Line, returnedTooMany, lotsChanged)
			}
		case len(l.lots) == 1 && l.lacks == 0:
			at = 0
		}
		if at < 0 {
			refuse("lotId", "เลือกล็อตที่ลูกค้านำมาคืนจริง จากล็อตที่บรรทัดนี้ขายไป")
			continue
		}
		lot := l.lots[at]
		left, from, expired := lot.Qty-lot.back, "จากล็อตนี้", "ล็อตนี้หมดอายุแล้ว ขายต่อไม่ได้ เลือก \"ขายต่อไม่ได้\" เพื่อส่งเข้าที่กัก"
		if lot.Lot == 0 {
			from, expired = "ส่วนที่ไม่ทราบล็อต", "ของที่ไม่ทราบล็อตนี้หมดอายุแล้วตามที่คนขายบอก ขายต่อไม่ได้ เลือก \"ขายต่อไม่ได้\" แล้วแยกไว้"
		}
		for _, p := range parts {
			if p.line == int(a.Line)-1 && p.lot == lot.Lot {
				left -= p.qty
				if p.condition == a.Condition { // the database takes each once
					refuse("line", "ล็อตและสภาพนี้ซ้ำกับรายการก่อน รวมเป็นรายการเดียว")
				}
			}
		}
		if a.Qty > left {
			return nil, conflict(a.Line, returnedTooMany, fmt.Sprintf("คืน%sได้อีกไม่เกิน %d", from, left))
		}
		if lot.IsExpired && a.Condition == saleapi.ReturnedSellable {
			return nil, conflict(a.Line, "lot_expired", expired)
		}
		parts = append(parts, part{int(a.Line) - 1, lot.Lot, max(0, a.Qty), a.Condition})
	}
	if len(wrong) > 0 {
		return nil, problem.Wrong(wrong...)
	}
	return parts, nil
}

// isAll refuses to cancel a bill when these leave something of it.
func (b returnable) isAll(parts []part) error {
	for i, l := range b.lines {
		for _, p := range parts {
			if p.line == i {
				l.back += p.qty
			}
		}
		code, message := "bill_not_whole", "ยังเหลือของที่ไม่ได้อยู่ในรายการ"
		if l.isNotInStock() {
			code, message = lineNotInStock, "ไม่เคยตัดสต็อก"
		}
		if l.back != l.qty {
			return conflict(int32(i+1), code, message+" จึงยกเลิกทั้งบิลไม่ได้")
		}
	}
	return nil
}

// paysBack checks how the money goes back, which has to make up satang.
func paysBack(all []saleapi.BillReturnedPayment, satang int64) (rows []saledb.AddReturnPaymentParams, err error) {
	for i, p := range all {
		channel, wrong := shortText(p.Channel), ""
		switch {
		case !p.Method.Valid():
			wrong = "method"
		case p.Channel != nil && (channel == nil || strings.TrimSpace(*channel) == ""):
			wrong = "channel"
		case p.AmountSatang < 1 || p.AmountSatang > satang:
			wrong = "amountSatang"
		}
		if wrong != "" {
			return nil, problem.Wrong(problem.Field{Name: fmt.Sprintf("payments.%d.%s", i, wrong), Message: "ใช้ค่านี้คืนเงินไม่ได้ จำนวนเงินต้องมากกว่า 0 และรวมกันไม่เกินยอดคืน"})
		}
		satang -= p.AmountSatang
		rows = append(rows, saledb.AddReturnPaymentParams{Method: new(string(p.Method)), Channel: channel, Amount: &p.AmountSatang})
	}
	if satang != 0 {
		return nil, problem.Wrong(problem.Field{Name: "payments", Message: "ใส่จำนวนเงินทุกวิธีรวมกันให้เท่ายอดคืน"})
	}
	return rows, nil
}

// lockSellable refuses who may not say that these can be sold again. Who may records the return themselves, so it says who it was.
func (b returnable) lockSellable(ctx context.Context, tx *db.Tx, parts []part) error {
	products := []int64{}
	for _, p := range parts {
		if p.condition == saleapi.ReturnedSellable {
			products = append(products, amount(b.lines[p.line].product)) // 0 is no product, so it may be a drug
			if its := b.lines[p.line].ofLot(p.lot); its.Product != 0 {   // that line may have counted as this one
				products = append(products, its.Product)
			}
		}
	}
	err := stock.LockSellAgain(ctx, tx, products)
	if errors.Is(err, org.ErrForbidden) {
		return errNeedsPharmacist
	}
	return err
}

func (h handlers) ReturnGoods(ctx context.Context, r saleapi.ReturnGoodsRequestObject) (saleapi.ReturnGoodsResponseObject, error) {
	out, err := h.s.returnGoods(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.IdempotencyKey, *r.Body)
	if e, is := errors.AsType[*notReturned](err); is {
		return saleapi.ReturnGoods409JSONResponse(e.BillReturnConflict), nil
	}
	return saleapi.ReturnGoods200JSONResponse(out), err
}

// returnGoods records what came back of a bill, all or nothing. Locks: the caller, the returns of the bill, the numbers of the device, and then the stock.
func (s *Service) returnGoods(ctx context.Context, who db.Actor, bill int64, event [16]byte, in saleapi.BillReturnRequest) (out saleapi.BillReturned, err error) {
	asked, _ := json.Marshal([]any{bill, in}) // of numbers and texts, which cannot fail
	hash, id := sha256.Sum256(asked), pgtype.UUID{Bytes: event, Valid: true}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.Refund); err != nil {
			return err
		}
		everyone, err := org.Everyone(ctx, tx) // now that nobody can change what the caller may see
		if err != nil {
			return err
		}
		me := everyone[who.Staff]
		if !me.SeesBills() {
			return org.ErrForbidden
		}
		q := saledb.New(tx)
		if err := q.LockReturns(ctx, saledb.LockReturnsParams{Shop: who.Shop, Sale: bill}); err != nil {
			return err
		}
		was, err := q.FindReturn(ctx, saledb.FindReturnParams{Shop: who.Shop, Event: id})
		isThere := err == nil
		if err != nil && !db.NoRow(err) {
			return err
		} else if !isThere { // before the bill, whose number may be of another one after a restore
			if err := isOfNow(ctx, tx, in); err != nil {
				return err
			}
		}
		if _, _, err := viewing(me).find(ctx, tx, bill); err != nil {
			return err
		}
		if isThere {
			if was.Amount == nil || was.SaleID != bill || !bytes.Equal(was.ContentHash, hash[:]) {
				return errReused
			}
			out = saleapi.BillReturned{ReturnId: was.ID, No: was.ReturnNo, AmountSatang: *was.Amount, At: was.CreatedAt.Time}
			return nil
		}
		reason, ok := org.Detail(&in.Reason, 200)
		if !ok || reason == nil {
			return problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผลที่คืน ไม่เกิน 200 ตัวอักษร"})
		}
		if (in.Series == nil) != (in.Seq == nil) || in.Seq != nil && (*in.Seq < 1 || *in.Seq > mostSeq || !seriesForm.MatchString(*in.Series)) {
			return problem.Wrong(problem.Field{Name: "seq", Message: "ลำดับของเครื่องไม่ครบหรือใช้ไม่ได้ โหลดหน้าใหม่แล้วลองอีกครั้ง"})
		}
		if in.Seq != nil { // so that a bill with this number, at the same moment, sees it
			if err := q.LockDevice(ctx, saledb.LockDeviceParams{Shop: who.Shop, Device: who.Device}); err != nil {
				return err
			}
		}
		// One that was on its way when somebody asked again and was refused: nobody gives the money any more.
		if isUnused, err := q.IsUnused(ctx, saledb.IsUnusedParams{Shop: who.Shop, Device: who.Device, Event: id, Series: in.Series, Seq: in.Seq}); err != nil {
			return err
		} else if isUnused {
			return askedBefore()
		}
		b, err := readReturnable(ctx, tx, bill)
		if err != nil {
			return err
		}
		if b.why != "" {
			return conflict(0, b.why, "จำนวนหรือยอดเงินในบิลนี้ไม่ครบหรือขัดกันเอง จึงคิดเงินคืนไม่ได้")
		}
		parts, err := b.partsOf(in.Lines)
		if err != nil {
			return err
		}
		if in.IsVoid {
			if err := b.isAll(parts); err != nil {
				return err
			}
		}
		if err := b.lockSellable(ctx, tx, parts); err != nil {
			return err
		}
		if b, err = b.locked(ctx, tx, bill); err != nil {
			return err
		} else if parts, err = b.partsOf(in.Lines); err != nil { // it was right a moment ago
			return conflict(0, returnedTooMany, lotsChanged)
		}
		total, each := b.comesTo(parts)
		up, cash := in.AmountSatang-total, int64(0)
		for _, p := range in.Payments { // paysBack refuses those that are too much to add
			if p.Method == inCash {
				cash += p.AmountSatang
			}
		}
		if up != 0 && up != b.cashUp(cash-up, total) {
			e := conflict(0, "amount_changed", "ยอดคืนไม่ตรงกับที่เซิร์ฟเวอร์คิด ยังไม่มีอะไรถูกบันทึก ดูยอดใหม่แล้วยืนยันอีกครั้ง")
			e.AmountSatang = &total
			return e
		}
		total += up
		payments, err := paysBack(in.Payments, total)
		if err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, goodsReturned, ""); err != nil { // the return has the reason
			return err
		}
		added, missing, err := s.addReturn(ctx, tx, b, saledb.AddReturnParams{Sale: bill, Event: id, ContentHash: hash[:], Reason: reason, Amount: &total, IsVoid: in.IsVoid, Series: in.Series, Seq: in.Seq}, payments, parts, nil, each)
		if missing > 0 {
			return conflict(0, returnedTooMany, nothingWaits)
		}
		out = saleapi.BillReturned{ReturnId: added.ID, No: added.ReturnNo, AmountSatang: total, At: added.CreatedAt.Time}
		return err
	})
	return out, err
}

// addReturn writes a return of b and moves its goods. without: what is in no line of the return, as it has no lot. named: those of parts without a lot that came back as of one. each is what each of the parts comes to, or nil when nobody knows. missing: as stock.TakeBack. errReused: this shop has a return with this event.
func (s *Service) addReturn(ctx context.Context, tx *db.Tx, b returnable, row saledb.AddReturnParams, payments []saledb.AddReturnPaymentParams, parts, without []part, each []int64, named ...stock.UnfilledOf) (added saledb.AddReturnRow, missing int64, err error) {
	q := saledb.New(tx)
	row.Shop, row.N = tx.Actor().Shop, int64(len(b.returns)+1)
	added, err = q.AddReturn(ctx, row)
	if db.NoRow(err) { // of another bill, at the same moment
		return added, 0, errReused
	} else if err != nil {
		return added, 0, err
	}
	for _, p := range payments {
		p.Return = added.ID
		if err := q.AddReturnPayment(ctx, p); err != nil {
			return added, 0, err
		}
	}
	moves, unfilled := []stock.Movement{}, []stock.Unfilled{}
	for i, p := range parts {
		one := saledb.AddReturnLineParams{Return: added.ID, Line: b.lines[p.line].id, Lot: p.lot, Qty: p.qty, Condition: string(p.condition)}
		if each != nil {
			one.Amount = &each[i]
		}
		line, err := q.AddReturnLine(ctx, one)
		if err != nil {
			return added, 0, err
		} else if p.lot == 0 {
			without = append(without, p)
			continue
		}
		m := stock.Movement{Ref: fmt.Sprintf("sale.sale_return_line:%d", line), Type: stock.Return, Lot: p.lot, To: stock.Quarantined, Qty: p.qty * b.lines[p.line].ofLot(p.lot).Factor, Reason: "ลูกค้าคืนสินค้า"}
		if p.condition == saleapi.ReturnedSellable {
			m.To = stock.Sellable
		}
		moves = append(moves, m)
	}
	for i, l := range b.lines {
		one := stock.Unfilled{Ref: refOf(l.id)}
		for _, p := range without {
			if p.line == i {
				if one.Qty += p.qty; p.condition != saleapi.ReturnedSellable {
					one.Apart += p.qty
				}
			}
		}
		for _, n := range named {
			if n.Ref == one.Ref {
				one.Qty, one.Apart = one.Qty-n.Qty, one.Apart-n.Apart
			}
		}
		if one.Qty > 0 {
			unfilled = append(unfilled, one)
		}
	}
	missing, err = s.stock.TakeBack(ctx, tx, fmt.Sprintf("sale.sale_return:%d", added.ID), moves, unfilled, named...)
	return added, missing, err
}
