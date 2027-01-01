package purchase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// The database has the same limits.
const (
	mostSatang  = 1_000_000_000
	mostOfUnit  = 1_000_000
	mostInStock = 1_000_000 // of the base unit in one lot: up to there the cost of one gives back the cost of all
)

var (
	errNoReceipt = problem.New(problem.NotFound, "receipt_not_found", "ไม่พบใบรับนี้")
	errConfirmed = problem.New(problem.Conflict, "receipt_confirmed", "ใบรับนี้ยืนยันแล้ว แก้หรือทิ้งไม่ได้")
	errDiscarded = problem.New(problem.Conflict, "receipt_discarded", "ร่างนี้ถูกทิ้งไปแล้ว เริ่มใบใหม่")
	errGoodsGone = problem.New(problem.Conflict, "goods_gone", "ยกเลิกใบนี้ไม่ได้ ของบางส่วนออกจากร้านไปแล้ว ยังไม่มีอะไรเปลี่ยน ดูบรรทัดที่ขาด")
	errIsDraft   = problem.New(problem.Conflict, "receipt_draft", "ใบนี้ยังเป็นร่าง ยังไม่มีอะไรเข้าสต็อก ถ้าไม่ใช้แล้วให้ทิ้งร่าง")
	errNotYours  = problem.New(problem.Forbidden, "receipt_of_other", "ร่างนี้มีคนอื่นบันทึกล่าสุด ให้คนนั้นหรือคนที่มีสิทธิ์เห็นทุนทำต่อ")
)

// receiver is who works on receipts. Who may not see costs gets no money but what they typed themselves.
type receiver struct {
	db.Actor
	seesCost   bool
	setsPrices bool // when a receipt is confirmed
}

// lockReceiver is org.LockRights for who works on receipts. It asks again whether they see costs: that may have ended after
// the guard let them in.
func lockReceiver(ctx context.Context, tx *db.Tx) (receiver, error) {
	if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
		return receiver{}, err
	}
	seesCost, err := has(ctx, tx, org.ViewCost)
	if err != nil {
		return receiver{}, err
	}
	setsPrices, err := has(ctx, tx, org.PriceOnReceipt)
	return receiver{tx.Actor(), seesCost, setsPrices}, err
}

// has is org.LockRights for who goes on also without the right.
func has(ctx context.Context, tx *db.Tx, right org.Right) (bool, error) {
	err := org.LockRights(ctx, tx, right)
	if errors.Is(err, org.ErrForbidden) {
		return false, nil
	}
	return err == nil, err
}

// receipt is one as it is saved.
type receipt struct {
	purchasedb.ReadReceiptRow
	details purchaseapi.GoodsReceiptDetails
	lines   []purchasedb.ListReceiptLinesRow
	became  []purchaseapi.GoodsReceiptPriceOutcome // of the new prices. Empty: a draft
}

func (r receipt) isDraft() bool { return r.Status == string(purchaseapi.ReceiptDraft) }

// showsMoney: the amounts of others tell what the goods cost, and those of a confirmed one are the costs of before.
// So are those of a draft that came in place of a receipt that somebody else typed.
func (r receipt) showsMoney(who receiver) bool {
	isCopied := r.ReplacesID != nil && r.IsOfOthers != nil && *r.IsOfOthers
	return who.seesCost || r.isDraft() && r.UpdatedBy == who.Staff && !isCopied
}

func readReceipt(ctx context.Context, r db.Reader, id int64) (out receipt, err error) {
	q, shop := purchasedb.New(r), r.Actor().Shop
	if out.ReadReceiptRow, err = q.ReadReceipt(ctx, purchasedb.ReadReceiptParams{Shop: shop, ID: id}); db.NoRow(err) {
		return out, errNoReceipt
	} else if err != nil {
		return out, err
	}
	if out.lines, err = q.ListReceiptLines(ctx, purchasedb.ListReceiptLinesParams{Shop: shop, Receipts: []int64{id}}); err != nil {
		return out, err
	}
	out.details = purchaseapi.GoodsReceiptDetails{SupplierId: out.SupplierID, BillNo: out.BillNo, ReceivedOn: known(out.ReceivedOn), DueOn: known(out.DueOn), TaxMode: purchaseapi.TaxMode(out.TaxMode),
		VatRate: out.VatRate, BillDiscount: out.BillDiscount, BillTotal: out.BillTotal, Lines: []purchaseapi.GoodsReceiptLine{}}
	for _, l := range out.lines {
		out.details.Lines = append(out.details.Lines, purchaseapi.GoodsReceiptLine{ProductId: l.ProductID, UnitId: l.UnitID, UnitName: l.UnitName, UnitFactor: l.UnitFactor, BaseUnit: l.BaseUnit, Qty: l.Qty, FreeQty: l.FreeQty, UnitPrice: l.UnitPrice, LineTotal: l.LineTotal, LineDiscount: l.LineDiscount,
			LotNo: l.LotNo, MadeOn: known(l.MadeOn), ExpiresOn: known(l.ExpiresOn)})
	}
	out.details.NewPrices, out.became, err = readPrices(ctx, r, id)
	return out, err
}

// known is nil for an empty text of the database.
func known(text string) *string {
	if text == "" {
		return nil
	}
	return &text
}

// lockDraft is for who changes a draft. The receipt comes too when it is confirmed, with errConfirmed, and not voided.
func lockDraft(ctx context.Context, tx *db.Tx, who receiver, id int64) (receipt, error) {
	if err := purchasedb.New(tx).LockReceipt(ctx, purchasedb.LockReceiptParams{Shop: who.Shop, ID: id}); err != nil {
		return receipt{}, err
	}
	now, err := readReceipt(ctx, tx, id)
	if err != nil {
		return now, err
	} else if err := refuseVoided(ctx, tx, now); err != nil {
		return now, err
	} else if !now.isDraft() {
		return now, errConfirmed
	} else if !now.showsMoney(who) {
		return now, errNotYours
	}
	return now, nil
}

func (s *Service) goodsReceipt(ctx context.Context, who receiver, id int64) (out purchaseapi.GoodsReceipt, err error) {
	err = s.db.Read(ctx, who.Actor, func(ctx context.Context, r db.Reader) error {
		one, err := readReceipt(ctx, r, id)
		if err != nil {
			return err
		}
		out = purchaseapi.GoodsReceipt{Id: id, Version: one.Version, Status: purchaseapi.GoodsReceiptStatus(one.Status), ReceiptNo: one.ReceiptNo, Details: one.details, IsMoneyHidden: !one.showsMoney(who)}
		if out.IsMoneyHidden {
			out.Details.BillDiscount, out.Details.BillTotal = nil, nil
			out.Details.Lines = slices.Clone(one.details.Lines) // the checks below still need the amounts
			for i := range out.Details.Lines {
				l := &out.Details.Lines[i]
				l.UnitPrice, l.LineTotal, l.LineDiscount = nil, nil, nil
			}
		}
		if out.Voided, err = one.voiding(ctx, r); err != nil {
			return err
		}
		if out.Replaces, out.ReplacedBy, err = linksOf(ctx, r, id); err != nil {
			return err
		}
		if !one.isDraft() {
			if err := showLots(ctx, r, one, &out); err != nil {
				return err
			}
			if out.Unkept, err = showUnkept(ctx, r, id); err != nil {
				return err
			}
			if out.SoldBefore, err = one.soldBefore(ctx, r); err != nil {
				return err
			}
			if !one.isVoided() {
				if out.ToFill, err = one.toFill(ctx, r); err != nil {
					return err
				}
			}
		}
		if who.seesCost {
			costs := []*int64{}
			for _, l := range one.lines {
				costs = append(costs, l.CostNet)
			}
			if one.isDraft() { // as they would be now
				vat, err := org.VATOf(ctx, r)
				if err != nil {
					return err
				}
				costs = costsOf(one.details, vat)
			}
			out.Costs = &costs
		}
		state, err := stateOf(ctx, r, one, who)
		out.Warnings, out.UnitChanges, out.Checks, out.UnitPrices, out.StalePrices, out.PriceOutcomes = state.Warnings, state.UnitChanges, state.Checks, state.UnitPrices, state.StalePrices, one.became
		return err
	})
	return out, err
}

// receiptLine is what the stock calls the lines of a receipt.
const receiptLine = "purchase.goods_receipt_line"

func refOf(line int64) string { return fmt.Sprintf("%s:%d", receiptLine, line) }

// showLots puts the lots of a confirmed receipt as they are now in place of what its lines say, which stays what was typed.
func showLots(ctx context.Context, r db.Reader, one receipt, out *purchaseapi.GoodsReceipt) error {
	refs := one.refs()
	lots, err := stock.LotsOf(ctx, r, refs)
	if err != nil {
		return err
	}
	out.Details.Lines = slices.Clone(out.Details.Lines)
	for i, ref := range refs {
		lot, ok := lots[ref]
		if !ok {
			return errors.New("purchase: a line of a confirmed receipt has no lot")
		}
		l := &out.Details.Lines[i]
		l.LotNo, l.MadeOn, l.ExpiresOn = lot.LotNo, lot.Made, lot.Expires
		out.Lots = append(out.Lots, purchaseapi.GoodsReceiptLot{Id: lot.ID, IsCorrected: lot.IsCorrected})
	}
	return nil
}

// stateOf is what a screen shows about a receipt beside what was typed.
func stateOf(ctx context.Context, r db.Reader, one receipt, who receiver) (out purchaseapi.GoodsReceiptState, err error) {
	out.Version, out.UnitChanges = one.Version, []purchaseapi.GoodsReceiptUnitChange{}
	if out.Warnings, err = warningsOf(ctx, r, one); err != nil {
		return out, err
	}
	var all []catalog.Unit
	if one.isDraft() {
		if all, err = catalog.UnitsOf(ctx, r, productsOf(one.details)); err != nil {
			return out, err
		}
		out.UnitChanges = append(out.UnitChanges, changedUnits(one.details, all)...)
	}
	v, err := reviewOf(ctx, r, one, all)
	if err != nil {
		return out, err
	}
	if one.isDraft() {
		out.UnitPrices, out.StalePrices = v.basis.unitPrices(who.setsPrices), v.basis.stale(pricesOf(one.details))
	}
	out.Checks, err = v.shown(ctx, r, who)
	return out, err
}

// changedUnits is each line whose unit is not any more what the person saw who typed the quantity, so that 100 tablets never
// become 100 boxes.
func changedUnits(d purchaseapi.GoodsReceiptDetails, all []catalog.Unit) (changed []purchaseapi.GoodsReceiptUnitChange) {
	line := int32(-1)
	for _, l := range d.Lines {
		if line++; l.UnitId == nil {
			continue
		}
		was := purchaseapi.GoodsReceiptUnit{UnitId: *l.UnitId, UnitName: *l.UnitName, UnitFactor: *l.UnitFactor, BaseUnit: *l.BaseUnit}
		if now := unitNow(all, *l.UnitId); now == nil || *now != was {
			changed = append(changed, purchaseapi.GoodsReceiptUnitChange{Line: line, Was: was, Now: now})
		}
	}
	return changed
}

// unitNow is a unit as it is now, or the one that came in its place. Nil: it is not used any more.
func unitNow(all []catalog.Unit, id int64) *purchaseapi.GoodsReceiptUnit {
	at := slices.IndexFunc(all, func(u catalog.Unit) bool { return u.ID == id })
	for at >= 0 && all[at].IsRetired {
		old := all[at].ID
		at = slices.IndexFunc(all, func(u catalog.Unit) bool { return u.Replaces != nil && *u.Replaces == old })
	}
	if at < 0 {
		return nil
	}
	return &purchaseapi.GoodsReceiptUnit{UnitId: all[at].ID, UnitName: all[at].Name, UnitFactor: all[at].Factor, BaseUnit: all[at].Base}
}

func productsOf(d purchaseapi.GoodsReceiptDetails) []int64 {
	products := []int64{}
	for _, l := range d.Lines {
		products = append(products, l.ProductId)
	}
	return products
}

// warningsOf is what somebody should look at. It never stops anything.
func warningsOf(ctx context.Context, r db.Reader, one receipt) (out purchaseapi.GoodsReceiptWarnings, err error) {
	out.SameBills = []purchaseapi.GoodsReceiptInList{}
	if one.SupplierID == nil {
		return out, nil
	}
	now, err := LicenseOf(ctx, r, *one.SupplierID)
	if err != nil {
		return out, err
	}
	out.License, out.IsSupplierRetired = new(purchaseapi.LicenseStatus(now.License)), now.IsRetired
	if one.BillNo == nil {
		return out, nil
	}
	same, err := purchasedb.New(r).SameBills(ctx, purchasedb.SameBillsParams{Shop: r.Actor().Shop, But: one.ID, Supplier: *one.SupplierID, BillNo: *one.BillNo})
	for _, row := range same {
		out.SameBills = append(out.SameBills, inList(purchasedb.ListReceiptsRow{ID: row.ID, Status: row.Status, ReceiptNo: row.ReceiptNo, SupplierName: &row.SupplierName, BillNo: row.BillNo, ReceivedOn: row.ReceivedOn}))
	}
	return out, err
}

func inList(row purchasedb.ListReceiptsRow) purchaseapi.GoodsReceiptInList {
	return purchaseapi.GoodsReceiptInList{Id: row.ID, Status: purchaseapi.GoodsReceiptStatus(row.Status), ReceiptNo: row.ReceiptNo, SupplierName: row.SupplierName, BillNo: row.BillNo, ReceivedOn: known(row.ReceivedOn)}
}

func (s *Service) goodsReceipts(ctx context.Context, who db.Actor, p purchaseapi.ListGoodsReceiptsParams) (out purchaseapi.GoodsReceiptPage, err error) {
	ask := purchasedb.ListReceiptsParams{Shop: who.Shop, Statuses: []string{string(purchaseapi.ReceiptDraft), string(purchaseapi.ReceiptConfirmed), string(purchaseapi.ReceiptVoided)}, Before: p.Before, LotIncomplete: p.LotIncomplete != nil && *p.LotIncomplete, Most: onPage + 1}
	if p.Status != nil {
		if !p.Status.Valid() {
			return out, problem.Wrong(problem.Field{Name: "status", Message: "ไม่รู้จักตัวกรองนี้"})
		}
		ask.Statuses = []string{string(*p.Status)}
	}
	var rows []purchasedb.ListReceiptsRow
	if err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
		if ask.LotIncomplete {
			if ask.IncompleteLines, err = stock.Incomplete(ctx, r, receiptLine); err != nil {
				return err
			}
		}
		rows, err = purchasedb.New(r).ListReceipts(ctx, ask)
		return err
	}); err != nil {
		return out, err
	}
	if len(rows) > onPage {
		rows = rows[:onPage]
		out.Next = &rows[onPage-1].ID
	}
	out.Receipts = []purchaseapi.GoodsReceiptInList{}
	for _, row := range rows {
		out.Receipts = append(out.Receipts, inList(row))
	}
	return out, nil
}

// startReceipt begins a draft, or gives the receipt that the same request began before.
func (s *Service) startReceipt(ctx context.Context, who db.Actor, key [16]byte, d purchaseapi.GoodsReceiptDetails) (out purchaseapi.GoodsReceiptStarted, err error) {
	wrong := cleanReceipt(&d)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		me, err := lockReceiver(ctx, tx)
		if err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, receiptStarted, ""); err != nil {
			return err
		}
		q, request := purchasedb.New(tx), pgtype.UUID{Bytes: key, Valid: true}
		id, err := q.StartReceipt(ctx, purchasedb.StartReceiptParams{Key: request, By: who.Staff})
		if out.IsNew = err == nil; db.NoRow(err) {
			was, err := q.FindStarted(ctx, purchasedb.FindStartedParams{Shop: who.Shop, Key: request})
			if err != nil {
				return err
			} else if was.ReplacesID != nil { // correctReceipt began it, with other details
				return errOtherRequest
			} else if was.Status == "discarded" {
				return errDiscarded
			}
			id = was.ID
		} else if err != nil {
			return err
		} else if err := save(ctx, tx, id, d, wrong); err != nil {
			return err
		}
		one, err := readReceipt(ctx, tx, id)
		if err != nil {
			return err
		}
		out.Id, out.Status = id, purchaseapi.GoodsReceiptStatus(one.Status)
		out.State, err = stateOf(ctx, tx, one, me)
		return err
	})
	return out, err
}

func (s *Service) changeReceipt(ctx context.Context, who db.Actor, id int64, version int32, d purchaseapi.GoodsReceiptDetails) (out purchaseapi.GoodsReceiptState, err error) {
	wrong := cleanReceipt(&d)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		me, err := lockReceiver(ctx, tx)
		if err != nil {
			return err
		}
		now, err := lockDraft(ctx, tx, me, id)
		if err != nil {
			return err
		}
		if d.NewPrices == nil {
			d.NewPrices = keptPrices(d, now.details)
		}
		if len(wrong) > 0 || !reflect.DeepEqual(now.details, inOrder(d)) { // else it is sent again, because the first answer was lost
			if version != now.Version {
				return errChanged
			}
			if err := audit.Do(ctx, tx, receiptChanged, ""); err != nil {
				return err
			}
			if err := save(ctx, tx, id, d, wrong); err != nil {
				return err
			}
			if now, err = readReceipt(ctx, tx, id); err != nil {
				return err
			}
		}
		out, err = stateOf(ctx, tx, now, me)
		return err
	})
	return out, err
}

// save writes a draft as it was typed, or says all that is wrong with it. A unit that changed meanwhile is not wrong: what
// was typed is kept, and stateOf tells.
func save(ctx context.Context, tx *db.Tx, id int64, d purchaseapi.GoodsReceiptDetails, wrong []problem.Field) error {
	if _, unknown, err := namesIn(ctx, tx, d); err != nil {
		return err
	} else if wrong = slices.Concat(wrong, unknown); len(wrong) > 0 {
		return problem.Wrong(wrong...)
	}
	q, who := purchasedb.New(tx), tx.Actor()
	if err := q.SaveReceipt(ctx, purchasedb.SaveReceiptParams{Shop: who.Shop, ID: id, Supplier: d.SupplierId, BillNo: d.BillNo, ReceivedOn: d.ReceivedOn, DueOn: d.DueOn, TaxMode: string(d.TaxMode), VatRate: d.VatRate,
		BillDiscount: d.BillDiscount, BillTotal: d.BillTotal, By: who.Staff}); err != nil {
		return err
	}
	last := int32(0)
	for _, l := range d.Lines {
		last++
		if err := q.SaveReceiptLine(ctx, purchasedb.SaveReceiptLineParams{Receipt: id, Position: last, Product: l.ProductId, Unit: l.UnitId, UnitName: l.UnitName, UnitFactor: l.UnitFactor, BaseUnit: l.BaseUnit,
			Qty: l.Qty, FreeQty: l.FreeQty, UnitPrice: l.UnitPrice, LineTotal: l.LineTotal, LineDiscount: l.LineDiscount, LotNo: l.LotNo, MadeOn: l.MadeOn, ExpiresOn: l.ExpiresOn, By: who.Staff}); err != nil {
			return err
		}
	}
	if err := q.DropReceiptLines(ctx, purchasedb.DropReceiptLinesParams{Shop: who.Shop, Receipt: id, Last: last}); err != nil {
		return err
	}
	return savePrices(ctx, tx, id, pricesOf(d))
}

func (s *Service) discardReceipt(ctx context.Context, who db.Actor, id int64, version int32) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		me, err := lockReceiver(ctx, tx)
		if err != nil {
			return err
		}
		q := purchasedb.New(tx)
		now, err := lockDraft(ctx, tx, me, id)
		if errors.Is(err, errNoReceipt) {
			if gone, failed := q.IsDiscarded(ctx, purchasedb.IsDiscardedParams{Shop: who.Shop, ID: id}); failed != nil || gone {
				return failed
			}
		}
		if err != nil {
			return err
		} else if version != now.Version {
			return errChanged
		}
		if err := audit.Do(ctx, tx, receiptDiscarded, ""); err != nil {
			return err
		}
		return q.DiscardReceipt(ctx, purchasedb.DiscardReceiptParams{Shop: who.Shop, ID: id, By: who.Staff})
	})
}

// confirmReceipt takes the goods into stock in one transaction. Locks: the device, the receipt, its supplier, its products,
// and then the stock. The supplier, so that of two receipts of one bill the second sees the first. The stock before the
// checks, so that of two receipts of one product the second is compared with the first, and sees the prices that it set.
func (s *Service) confirmReceipt(ctx context.Context, who db.Actor, id int64, in purchaseapi.GoodsReceiptConfirm) (out purchaseapi.GoodsReceiptConfirmed, err error) {
	var refusal error // with something written that has to stay
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		me, err := lockReceiver(ctx, tx)
		if err != nil {
			return err
		}
		now, err := lockDraft(ctx, tx, me, id)
		again := errors.Is(err, errConfirmed)
		if err != nil && !again {
			return err
		} else if !again && in.SeenPrices != nil && !sawPrices(*in.SeenPrices, now.details) { // before the version, to say what they are now
			return otherSeen(now.details)
		} else if in.Version != now.Version { // also when somebody confirmed other lots, dates or costs than this person saw
			return errChanged
		}
		q := purchasedb.New(tx)
		if now.SupplierID != nil {
			if err := q.LockSupplier(ctx, *now.SupplierID); err != nil {
				return err
			}
		}
		if out.Warnings, err = warningsOf(ctx, tx, now); err != nil {
			return err
		}
		if out.IsAgain = again; again {
			out.ReceiptNo, out.PriceOutcomes = *now.ReceiptNo, now.became
			if out.Unkept, err = showUnkept(ctx, tx, id); err != nil {
				return err
			}
			out.SoldBefore, err = now.soldBefore(ctx, tx)
			return err
		}
		units, wrong, err := namesIn(ctx, tx, now.details)
		if err != nil {
			return err
		}
		if wrong = append(wrong, missing(now, units)...); len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		unseen := []string{}
		for _, same := range out.Warnings.SameBills {
			if !slices.Contains(in.SameBills, same.Id) {
				unseen = append(unseen, *same.ReceiptNo)
			}
		}
		if len(unseen) > 0 {
			return problem.New(problem.Conflict, "same_bill", "เลขบิลนี้ของผู้ขายรายนี้รับเข้าแล้วในใบ "+strings.Join(unseen, ", ")+" ตรวจก่อน ถ้าเป็นคนละบิลให้ยืนยันอีกครั้ง")
		}
		device, err := org.DeviceCode(ctx, tx)
		if err != nil {
			return err
		}
		merged, err := stock.LockToFill(ctx, tx, productsOf(now.details))
		if err != nil {
			return err
		}
		checks, err := reviewOf(ctx, tx, now, units)
		if err != nil {
			return err
		}
		if stale := checks.basis.stale(pricesOf(now.details)); len(stale) > 0 {
			return otherPrices(now.details, stale)
		}
		// Nothing that a person can cause may refuse after this: put it before.
		if refusal, err = checks.settle(ctx, tx, me); err != nil || refusal != nil {
			return err
		}
		goods := []stock.Receipt{}
		for i, cost := range costsOf(now.details, checks.vat) {
			l := now.lines[i]
			var isUnusual *bool
			if c := checks.lines[i]; !slices.Contains(c.unchecked, purchaseapi.CheckCost) {
				isUnusual = new(slices.Contains(c.unusual, purchaseapi.CheckCost))
			}
			if err := q.SaveCost(ctx, purchasedb.SaveCostParams{Shop: who.Shop, ID: l.ID, Cost: cost, IsCostUnusual: isUnusual, By: who.Staff}); err != nil {
				return err
			}
			one := goodsOf(l, cost)
			one.On = now.details.ReceivedOn
			goods = append(goods, one)
		}
		apart, reason, err := now.staysApart(ctx, tx, goods)
		if err != nil {
			return err
		}
		if out.Unkept, err = showUnkept(ctx, tx, id); err != nil {
			return err
		}
		var asks []catalog.Retail
		if out.PriceOutcomes, asks, err = settlePrices(ctx, tx, id, pricesOf(now.details), me.setsPrices && in.SeenPrices != nil); err != nil {
			return err
		}
		if out.ReceiptNo, err = q.ConfirmReceipt(ctx, purchasedb.ConfirmReceiptParams{Shop: who.Shop, ID: id, Device: device, VatRegistered: checks.vat.Registered, VatRate: rateOf(now.details, checks.vat), By: who.Staff}); err != nil {
			return err
		}
		lots, err := s.stock.Receive(ctx, tx, goods)
		if slices.ContainsFunc(lots, func(l stock.Received) bool { return l.Again }) {
			return errors.New("purchase: a line of a draft is in stock already")
		}
		if err == nil && len(apart) > 0 {
			err = s.stock.KeepApart(ctx, tx, goods, lots, apart, reason)
		}
		if err != nil {
			return err
		}
		if err := s.stock.FillReceived(ctx, tx, productsOf(now.details), lots, merged...); err != nil {
			return err
		}
		if out.SoldBefore, err = now.soldBefore(ctx, tx); err != nil || len(asks) == 0 {
			return err
		}
		return catalog.SetRetail(ctx, tx, checks.basis.at, asks)
	})
	if err == nil && refusal != nil {
		return purchaseapi.GoodsReceiptConfirmed{}, refusal
	}
	return out, err
}

// soldBefore is what bills sold of the products of a confirmed receipt before it, also as a product that counts as one of them now. Nil: nothing.
func (r receipt) soldBefore(ctx context.Context, from db.Reader) (*purchaseapi.GoodsReceiptSoldBefore, error) {
	merged, err := catalog.MergedInto(ctx, from, productsOf(r.details))
	if err != nil {
		return nil, err
	}
	others := []int64{}
	for _, m := range merged {
		others = append(others, m.Product)
	}
	n, err := stock.FilledAtReceipt(ctx, from, r.refs(), others)
	if err != nil {
		return nil, err
	}
	apart, err := stock.ToKeepApart(ctx, from, productsOf(r.details), r.refs(), KeptFrom)
	if err != nil || n == (stock.Filled{}) && len(apart) == 0 {
		return nil, err
	}
	return &purchaseapi.GoodsReceiptSoldBefore{Closed: n.Closed, StillOpen: n.StillOpen, Partly: n.Partly, ToKeepApart: byProduct(apart)}, nil
}

// byProduct is nil when there is nothing.
func byProduct(all map[int64]int64) (out []purchaseapi.GoodsReceiptToKeepApart) {
	for _, product := range slices.Sorted(maps.Keys(all)) {
		out = append(out, purchaseapi.GoodsReceiptToKeepApart{ProductId: product, Qty: all[product]})
	}
	return out
}

// goodsOf is what a line brings in. Everything about it has to be known, as missing says.
func goodsOf(l purchasedb.ListReceiptLinesRow, cost *int64) stock.Receipt {
	return stock.Receipt{Ref: refOf(l.ID), Product: l.ProductID, Qty: (*l.Qty + *l.FreeQty) * *l.UnitFactor, LotNo: l.LotNo, Made: known(l.MadeOn), Expires: known(l.ExpiresOn), Cost: cost, Said: saidOf(l)}
}

// saidOf is all that somebody typed in a line and that its lot does not tell.
func saidOf(l purchasedb.ListReceiptLinesRow) string {
	l.ID, l.ReceiptID, l.CostNet, l.IsCostUnusual, l.LotNo, l.MadeOn, l.ExpiresOn = 0, 0, nil, nil, nil, "", ""
	text, _ := json.Marshal(l) // numbers and texts, which always become JSON
	return string(text)
}

// namesIn looks up the supplier, products and units that a receipt names, and says which are not there in this group. It
// gives the units as they are now, and nobody changes one until the transaction ends.
func namesIn(ctx context.Context, tx *db.Tx, d purchaseapi.GoodsReceiptDetails) (all []catalog.Unit, unknown []problem.Field, err error) {
	if d.SupplierId != nil {
		if _, err := LicenseOf(ctx, tx, *d.SupplierId); errors.Is(err, ErrNoSupplier) {
			unknown = append(unknown, problem.Field{Name: "details.supplierId", Message: ErrNoSupplier.Message})
		} else if err != nil {
			return nil, nil, err
		}
	}
	if all, err = catalog.KeepUnits(ctx, tx, productsOf(d)); err != nil {
		return nil, nil, err
	}
	for i, l := range d.Lines {
		if !slices.ContainsFunc(all, func(u catalog.Unit) bool { return u.Product == l.ProductId }) {
			unknown = append(unknown, lineField(i, "productId", "ไม่พบสินค้านี้"))
		} else if l.UnitId != nil && !slices.ContainsFunc(all, func(u catalog.Unit) bool { return u.Product == l.ProductId && u.ID == *l.UnitId }) {
			unknown = append(unknown, lineField(i, "unitId", "ไม่พบหน่วยนี้ในสินค้านี้"))
		}
	}
	for i, p := range pricesOf(d) {
		if !slices.ContainsFunc(all, func(u catalog.Unit) bool { return u.Product == p.ProductId && u.ID == p.UnitId }) {
			unknown = append(unknown, priceField(i, "unitId", "ไม่พบหน่วยนี้ในสินค้าของใบนี้"))
		}
	}
	return all, unknown, nil
}

func lineField(line int, name, message string) problem.Field {
	return problem.Field{Name: fmt.Sprintf("details.lines.%d.%s", line, name), Message: message}
}

// missing is what has to be known or put right before the goods come in. Not the bill number, lot, dates and amounts.
func missing(r receipt, units []catalog.Unit) (wrong []problem.Field) {
	if r.SupplierID == nil {
		wrong = append(wrong, problem.Field{Name: "details.supplierId", Message: "เลือกผู้ขาย"})
	}
	if r.details.ReceivedOn == nil {
		wrong = append(wrong, problem.Field{Name: "details.receivedOn", Message: "ใส่วันที่รับ"})
	} else if r.IsFuture {
		wrong = append(wrong, problem.Field{Name: "details.receivedOn", Message: "วันที่รับยังมาไม่ถึง"})
	}
	if len(r.lines) == 0 {
		wrong = append(wrong, problem.Field{Name: "details.lines", Message: "ใส่สินค้าอย่างน้อย 1 รายการ"})
	}
	for _, c := range changedUnits(r.details, units) {
		now := "เลิกใช้แล้ว เลือกหน่วยใหม่"
		if c.Now != nil {
			now = "เปลี่ยนเป็น " + unitText(*c.Now)
		}
		wrong = append(wrong, lineField(int(c.Line), "unitId", "ตอนคีย์หน่วยเป็น "+unitText(c.Was)+" ตอนนี้"+now+" ตรวจจำนวนและหน่วยแล้วบันทึกร่างอีกครั้ง"))
	}
	sum, all := int64(0), true
	for i, l := range r.details.Lines {
		if slices.ContainsFunc(units, func(u catalog.Unit) bool { return u.Product == l.ProductId && u.Main != nil }) {
			wrong = append(wrong, lineField(i, "productId", "สินค้านี้รวมเข้ากับสินค้าอื่นแล้ว เลือกตัวหลักแทน"))
		}
		if l.UnitId == nil {
			wrong = append(wrong, lineField(i, "unitId", "เลือกหน่วย"))
		}
		switch {
		case l.Qty == nil:
			wrong = append(wrong, lineField(i, "qty", "ใส่จำนวนซื้อ ถ้าเป็นของแถมล้วนให้ใส่ 0"))
		case l.FreeQty == nil:
			wrong = append(wrong, lineField(i, "freeQty", "ใส่จำนวนแถม ถ้าไม่มีให้ใส่ 0"))
		case *l.Qty+*l.FreeQty == 0:
			wrong = append(wrong, lineField(i, "qty", "ใส่จำนวนซื้อหรือจำนวนแถมมากกว่า 0"))
		case l.UnitId != nil && int64(*l.Qty+*l.FreeQty)*int64(*l.UnitFactor) > mostInStock:
			wrong = append(wrong, lineField(i, "qty", fmt.Sprintf("รับได้บรรทัดละไม่เกิน %d หน่วยฐาน ตรวจจำนวนและหน่วย", mostInStock)))
		}
		if l.MadeOn != nil && l.ExpiresOn != nil && *l.MadeOn > *l.ExpiresOn {
			wrong = append(wrong, lineField(i, "expiresOn", "วันหมดอายุอยู่ก่อนวันผลิต"))
		}
		if l.LineTotal == nil || l.LineDiscount == nil {
			all = false
		} else if *l.LineDiscount > *l.LineTotal {
			all = false
			wrong = append(wrong, lineField(i, "lineDiscount", "ส่วนลดมากกว่ายอดของบรรทัด"))
		} else {
			sum += *l.LineTotal - *l.LineDiscount
		}
	}
	if all && len(r.lines) > 0 && r.BillDiscount != nil && *r.BillDiscount > sum {
		wrong = append(wrong, problem.Field{Name: "details.billDiscount", Message: "ส่วนลดท้ายบิลมากกว่ายอดรวมของบิล"})
	}
	return wrong
}

// unitText is such as กล่อง (10 เม็ด).
func unitText(u purchaseapi.GoodsReceiptUnit) string {
	return fmt.Sprintf("%s (%d %s)", u.UnitName, u.UnitFactor, u.BaseUnit)
}

// cleanReceipt makes what was typed what is saved, and says everything that is wrong at once. A draft may lack anything.
func cleanReceipt(d *purchaseapi.GoodsReceiptDetails) (wrong []problem.Field) {
	add := func(ok bool, field, message string) {
		if !ok {
			wrong = append(wrong, problem.Field{Name: "details." + field, Message: message})
		}
	}
	text := func(field string, s **string, most int) {
		var ok bool
		*s, ok = org.Detail(*s, most)
		add(ok, field, fmt.Sprintf("ใส่ข้อความที่มีตัวอักษรหรือตัวเลข ไม่เกิน %d ตัวอักษร หรือเว้นว่างถ้าไม่ทราบ", most))
	}
	day := func(field string, s *string) {
		if s == nil {
			return
		}
		at, err := time.Parse(time.DateOnly, *s)
		add(err == nil && at.Year() >= 2000, field, "ใส่วันที่ เช่น 2026-12-31 หรือเว้นว่างถ้าไม่ทราบ")
		add(err != nil || at.Year() < 2400, field, "ดูเหมือนปี พ.ศ. ต้องเป็นปี ค.ศ.")
	}
	money := func(field string, n *int64) {
		add(n == nil || *n >= 0 && *n <= mostSatang, field, fmt.Sprintf("ใส่จำนวนเงิน 0 ถึง %d บาท หรือเว้นว่างถ้าไม่ทราบ", mostSatang/100))
	}
	count := func(field string, n *int32) {
		add(n == nil || *n >= 0 && *n <= mostOfUnit, field, fmt.Sprintf("ใส่จำนวนเต็ม 0 ถึง %d หรือเว้นว่างถ้าไม่ทราบ", mostOfUnit))
	}
	text("billNo", &d.BillNo, 100)
	day("receivedOn", d.ReceivedOn)
	day("dueOn", d.DueOn)
	add(d.TaxMode.Valid(), "taxMode", "เลือกแบบภาษีของบิล หรือเลือกไม่ทราบ")
	add(d.VatRate == nil || d.TaxMode != purchaseapi.TaxNone && *d.VatRate >= 1 && *d.VatRate <= whole, "vatRate", "ใส่อัตรามากกว่า 0 ไม่เกิน 100% เฉพาะบิลที่มี VAT หรือเว้นว่างถ้าไม่ทราบ")
	money("billDiscount", d.BillDiscount)
	money("billTotal", d.BillTotal)
	d.Lines = append([]purchaseapi.GoodsReceiptLine{}, d.Lines...)
	for i := range d.Lines {
		l, at := &d.Lines[i], fmt.Sprintf("lines.%d.", i)
		if l.UnitId == nil {
			l.UnitName, l.UnitFactor, l.BaseUnit = nil, nil, nil
		} else {
			text(at+"unitName", &l.UnitName, 50)
			text(at+"baseUnit", &l.BaseUnit, 50)
			add(l.UnitName != nil && l.UnitFactor != nil && *l.UnitFactor > 0 && l.BaseUnit != nil, at+"unitId", "ส่งชื่อหน่วย จำนวนต่อหน่วย และหน่วยฐานที่จอแสดงมาด้วย")
		}
		count(at+"qty", l.Qty)
		count(at+"freeQty", l.FreeQty)
		money(at+"unitPrice", l.UnitPrice)
		money(at+"lineTotal", l.LineTotal)
		money(at+"lineDiscount", l.LineDiscount)
		text(at+"lotNo", &l.LotNo, 50)
		day(at+"madeOn", l.MadeOn)
		day(at+"expiresOn", l.ExpiresOn)
	}
	return append(wrong, cleanPrices(d)...)
}
