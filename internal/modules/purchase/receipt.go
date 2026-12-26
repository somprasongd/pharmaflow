package purchase

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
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
	errNotYours  = problem.New(problem.Forbidden, "receipt_of_other", "ร่างนี้มีคนอื่นคีย์ราคาไว้ ให้คนนั้นหรือคนที่มีสิทธิ์เห็นทุนทำต่อ")
)

// receiver is who works on receipts. Who may not see costs gets no money but what they typed themselves.
type receiver struct {
	db.Actor
	seesCost bool
}

// receipt is one as it is saved. was: the unit of each line at that time.
type receipt struct {
	purchasedb.ReadReceiptRow
	details purchaseapi.GoodsReceiptDetails
	lines   []purchasedb.ListReceiptLinesRow
	was     []countedIn
}

func (r receipt) isDraft() bool { return r.Status == string(purchaseapi.ReceiptDraft) }

// showsMoney: the amounts of others tell what the goods cost, and those of a confirmed one are the costs of before.
func (r receipt) showsMoney(who receiver) bool {
	return who.seesCost || r.isDraft() && r.UpdatedBy == who.Staff
}

// countedIn is the unit of a line. A draft keeps what it was called, so that 100 tablets never become 100 boxes.
type countedIn struct {
	name   *string
	factor *int32
	base   string
}

func readReceipt(ctx context.Context, r db.Reader, id int64) (out receipt, err error) {
	q, shop := purchasedb.New(r), r.Actor().Shop
	if out.ReadReceiptRow, err = q.ReadReceipt(ctx, purchasedb.ReadReceiptParams{Shop: shop, ID: id}); db.NoRow(err) {
		return out, errNoReceipt
	} else if err != nil {
		return out, err
	}
	if out.lines, err = q.ListReceiptLines(ctx, purchasedb.ListReceiptLinesParams{Shop: shop, Receipt: id}); err != nil {
		return out, err
	}
	out.details = purchaseapi.GoodsReceiptDetails{SupplierId: out.SupplierID, BillNo: out.BillNo, ReceivedOn: known(out.ReceivedOn), DueOn: known(out.DueOn), TaxMode: purchaseapi.TaxMode(out.TaxMode),
		VatRate: out.VatRate, BillDiscount: out.BillDiscount, Lines: []purchaseapi.GoodsReceiptLine{}}
	for _, l := range out.lines {
		out.details.Lines = append(out.details.Lines, purchaseapi.GoodsReceiptLine{ProductId: l.ProductID, UnitId: l.UnitID, Qty: l.Qty, FreeQty: l.FreeQty, LineTotal: l.LineTotal, LineDiscount: l.LineDiscount,
			LotNo: l.LotNo, MadeOn: known(l.MadeOn), ExpiresOn: known(l.ExpiresOn)})
		out.was = append(out.was, countedIn{l.UnitName, l.UnitFactor, l.BaseUnit})
	}
	return out, nil
}

// known is nil for an empty text of the database.
func known(text string) *string {
	if text == "" {
		return nil
	}
	return &text
}

// lockDraft is for who changes a draft. The receipt comes too when it is confirmed, with errConfirmed.
func lockDraft(ctx context.Context, tx *db.Tx, who receiver, id int64) (receipt, error) {
	if err := purchasedb.New(tx).LockReceipt(ctx, purchasedb.LockReceiptParams{Shop: who.Shop, ID: id}); err != nil {
		return receipt{}, err
	}
	now, err := readReceipt(ctx, tx, id)
	if err != nil {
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
			out.Details.BillDiscount = nil
			for i := range out.Details.Lines {
				out.Details.Lines[i].LineTotal, out.Details.Lines[i].LineDiscount = nil, nil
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
		out.Warnings, err = warningsOf(ctx, r, one)
		return err
	})
	return out, err
}

// warningsOf is what somebody should look at. It never stops anything.
func warningsOf(ctx context.Context, r db.Reader, one receipt) (out purchaseapi.GoodsReceiptWarnings, err error) {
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
	same, err := purchasedb.New(r).SameBill(ctx, purchasedb.SameBillParams{Shop: r.Actor().Shop, But: one.ID, Supplier: *one.SupplierID, BillNo: *one.BillNo})
	for _, row := range same {
		out.SameBill = new(inList(purchasedb.ListReceiptsRow{ID: row.ID, Status: row.Status, ReceiptNo: row.ReceiptNo, SupplierName: &row.SupplierName, BillNo: row.BillNo, ReceivedOn: row.ReceivedOn}))
	}
	return out, err
}

func inList(row purchasedb.ListReceiptsRow) purchaseapi.GoodsReceiptInList {
	return purchaseapi.GoodsReceiptInList{Id: row.ID, Status: purchaseapi.GoodsReceiptStatus(row.Status), ReceiptNo: row.ReceiptNo, SupplierName: row.SupplierName, BillNo: row.BillNo, ReceivedOn: known(row.ReceivedOn)}
}

func (s *Service) goodsReceipts(ctx context.Context, who db.Actor, p purchaseapi.ListGoodsReceiptsParams) (out purchaseapi.GoodsReceiptPage, err error) {
	ask := purchasedb.ListReceiptsParams{Shop: who.Shop, Statuses: []string{string(purchaseapi.ReceiptDraft), string(purchaseapi.ReceiptConfirmed)}, Before: p.Before, Most: onPage + 1}
	if p.Status != nil {
		if !p.Status.Valid() {
			return out, problem.Wrong(problem.Field{Name: "status", Message: "ไม่รู้จักตัวกรองนี้"})
		}
		ask.Statuses = []string{string(*p.Status)}
	}
	var rows []purchasedb.ListReceiptsRow
	if err := s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) (err error) {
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

// startReceipt begins a draft, or gives the one that the same request began before.
func (s *Service) startReceipt(ctx context.Context, who receiver, key [16]byte, d purchaseapi.GoodsReceiptDetails) (out purchaseapi.GoodsReceiptStarted, err error) {
	wrong := cleanReceipt(&d)
	err = s.db.Write(ctx, who.Actor, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, receiptStarted, ""); err != nil {
			return err
		}
		q, request := purchasedb.New(tx), pgtype.UUID{Bytes: key, Valid: true}
		id, err := q.StartReceipt(ctx, purchasedb.StartReceiptParams{Key: request, By: who.Staff})
		if db.NoRow(err) {
			id, err = q.FindStarted(ctx, purchasedb.FindStartedParams{Shop: who.Shop, Key: request})
			out = purchaseapi.GoodsReceiptStarted{Id: id}
			return err
		} else if err != nil {
			return err
		}
		out = purchaseapi.GoodsReceiptStarted{Id: id, IsNew: true}
		units, wrong, err := countIn(ctx, tx, d, wrong)
		if err != nil {
			return err
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		return save(ctx, q, who, id, d, units)
	})
	return out, err
}

func (s *Service) changeReceipt(ctx context.Context, who receiver, id int64, version int32, d purchaseapi.GoodsReceiptDetails) error {
	wrong := cleanReceipt(&d)
	return s.db.Write(ctx, who.Actor, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
			return err
		}
		now, err := lockDraft(ctx, tx, who, id)
		if err != nil {
			return err
		}
		units, wrong, err := countIn(ctx, tx, d, wrong)
		if err != nil {
			return err
		} else if len(wrong) == 0 && reflect.DeepEqual(now.details, d) && slices.EqualFunc(now.was, units, sameUnit) { // also sent again, because the first answer was lost
			return nil
		} else if version != now.Version {
			return errChanged
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		if err := audit.Do(ctx, tx, receiptChanged, ""); err != nil {
			return err
		}
		return save(ctx, purchasedb.New(tx), who, id, d, units)
	})
}

func sameUnit(a, b countedIn) bool { return reflect.DeepEqual(a, b) }

func save(ctx context.Context, q *purchasedb.Queries, who receiver, id int64, d purchaseapi.GoodsReceiptDetails, units []countedIn) error {
	if err := q.SaveReceipt(ctx, purchasedb.SaveReceiptParams{Shop: who.Shop, ID: id, Supplier: d.SupplierId, BillNo: d.BillNo, ReceivedOn: d.ReceivedOn, DueOn: d.DueOn, TaxMode: string(d.TaxMode), VatRate: d.VatRate,
		BillDiscount: d.BillDiscount, By: who.Staff}); err != nil {
		return err
	}
	last := int32(0)
	for i, l := range d.Lines {
		last++
		if err := q.SaveReceiptLine(ctx, purchasedb.SaveReceiptLineParams{Receipt: id, Position: last, Product: l.ProductId, Unit: l.UnitId, UnitName: units[i].name, UnitFactor: units[i].factor, BaseUnit: units[i].base,
			Qty: l.Qty, FreeQty: l.FreeQty, LineTotal: l.LineTotal, LineDiscount: l.LineDiscount, LotNo: l.LotNo, MadeOn: l.MadeOn, ExpiresOn: l.ExpiresOn, By: who.Staff}); err != nil {
			return err
		}
	}
	return q.DropReceiptLines(ctx, purchasedb.DropReceiptLinesParams{Shop: who.Shop, Receipt: id, Last: last})
}

func (s *Service) discardReceipt(ctx context.Context, who receiver, id int64, version int32) error {
	return s.db.Write(ctx, who.Actor, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
			return err
		}
		q := purchasedb.New(tx)
		now, err := lockDraft(ctx, tx, who, id)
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

// confirmReceipt takes the goods into stock in one transaction. Locks: the device, the receipt, its products, and then
// the stock.
func (s *Service) confirmReceipt(ctx context.Context, who receiver, id int64, version int32) (out purchaseapi.GoodsReceiptConfirmed, err error) {
	err = s.db.Write(ctx, who.Actor, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ReceiveGoods); err != nil {
			return err
		}
		now, err := lockDraft(ctx, tx, who, id)
		again := errors.Is(err, errConfirmed)
		if err != nil && !again {
			return err
		} else if version != now.Version { // also when somebody confirmed other lots, dates or costs than this person saw
			return errChanged
		}
		if out.Warnings, err = warningsOf(ctx, tx, now); err != nil {
			return err
		}
		if out.IsAgain = again; again {
			out.ReceiptNo = *now.ReceiptNo
			return nil
		}
		units, wrong, err := countIn(ctx, tx, now.details, nil)
		if err != nil {
			return err
		}
		if wrong = append(wrong, missing(now, units)...); len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		vat, err := org.VATOf(ctx, tx)
		if err != nil {
			return err
		}
		device, err := org.DeviceCode(ctx, tx)
		if err != nil {
			return err
		}
		if err := audit.Do(ctx, tx, receiptConfirmed, ""); err != nil {
			return err
		}
		q, goods := purchasedb.New(tx), []stock.Receipt{}
		for i, cost := range costsOf(now.details, vat) {
			l := now.lines[i]
			if err := q.SaveCost(ctx, purchasedb.SaveCostParams{Shop: who.Shop, ID: l.ID, Cost: cost, By: who.Staff}); err != nil {
				return err
			}
			goods = append(goods, stock.Receipt{Ref: fmt.Sprintf("purchase.goods_receipt_line:%d", l.ID), Product: l.ProductID, Qty: (*l.Qty + *l.FreeQty) * *l.UnitFactor,
				LotNo: l.LotNo, Made: known(l.MadeOn), Expires: known(l.ExpiresOn), Cost: cost})
		}
		if out.ReceiptNo, err = q.ConfirmReceipt(ctx, purchasedb.ConfirmReceiptParams{Shop: who.Shop, ID: id, Device: device, VatRegistered: vat.Registered, VatRate: rateOf(now.details, vat), By: who.Staff}); err != nil {
			return err
		}
		lots, err := s.stock.Receive(ctx, tx, goods)
		if slices.ContainsFunc(lots, func(l stock.Received) bool { return l.Again }) {
			return errors.New("purchase: a line of a draft is in stock already")
		}
		return err
	})
	return out, err
}

// countIn gives the unit of each line as it is now, and nobody renames it until the transaction ends. It adds to wrong what
// is not there in this group.
func countIn(ctx context.Context, tx *db.Tx, d purchaseapi.GoodsReceiptDetails, wrong []problem.Field) ([]countedIn, []problem.Field, error) {
	wrong = slices.Clone(wrong) // Write may run again
	if d.SupplierId != nil {
		if _, err := LicenseOf(ctx, tx, *d.SupplierId); errors.Is(err, ErrNoSupplier) {
			wrong = append(wrong, problem.Field{Name: "details.supplierId", Message: ErrNoSupplier.Message})
		} else if err != nil {
			return nil, nil, err
		}
	}
	products := []int64{}
	for _, l := range d.Lines {
		products = append(products, l.ProductId)
	}
	all, err := catalog.KeepUnits(ctx, tx, products)
	if err != nil {
		return nil, nil, err
	}
	var units []countedIn
	for i, l := range d.Lines {
		one, found, there := countedIn{}, l.UnitId == nil, false
		for _, u := range all {
			if u.Product != l.ProductId {
				continue
			}
			if there, one.base = true, u.Base; l.UnitId != nil && u.ID == *l.UnitId && !u.IsRetired {
				found, one.name, one.factor = true, &u.Name, &u.Factor
			}
		}
		if !there {
			wrong = append(wrong, lineField(i, "productId", "ไม่พบสินค้านี้"))
		} else if !found {
			wrong = append(wrong, lineField(i, "unitId", "ไม่พบหน่วยนี้ในสินค้านี้ หรือเลิกใช้แล้ว เลือกใหม่"))
		}
		units = append(units, one)
	}
	return units, wrong, nil
}

func lineField(line int, name, message string) problem.Field {
	return problem.Field{Name: fmt.Sprintf("details.lines.%d.%s", line, name), Message: message}
}

// missing is what has to be known or put right before the goods come in. Not the bill number, lot, dates and amounts.
func missing(r receipt, units []countedIn) (wrong []problem.Field) {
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
	sum, all := int64(0), true
	for i, l := range r.details.Lines {
		switch {
		case l.UnitId == nil:
			wrong = append(wrong, lineField(i, "unitId", "เลือกหน่วย"))
		case units[i].name != nil && !sameUnit(units[i], r.was[i]):
			wrong = append(wrong, lineField(i, "unitId", "มีคนเปลี่ยนชื่อหน่วยของสินค้านี้หลังบันทึกร่าง ตรวจจำนวนแล้วบันทึกร่างอีกครั้ง"))
		}
		switch {
		case l.Qty == nil:
			wrong = append(wrong, lineField(i, "qty", "ใส่จำนวนซื้อ ถ้าเป็นของแถมล้วนให้ใส่ 0"))
		case l.FreeQty == nil:
			wrong = append(wrong, lineField(i, "freeQty", "ใส่จำนวนแถม ถ้าไม่มีให้ใส่ 0"))
		case *l.Qty+*l.FreeQty == 0:
			wrong = append(wrong, lineField(i, "qty", "ใส่จำนวนซื้อหรือจำนวนแถมมากกว่า 0"))
		case units[i].factor != nil && int64(*l.Qty+*l.FreeQty)*int64(*units[i].factor) > mostInStock:
			wrong = append(wrong, lineField(i, "qty", fmt.Sprintf("รับได้บรรทัดละไม่เกิน %d หน่วยฐาน ตรวจจำนวนและหน่วย", mostInStock)))
		}
		if l.MadeOn != nil && l.ExpiresOn != nil && *l.MadeOn > *l.ExpiresOn {
			wrong = append(wrong, lineField(i, "expiresOn", "วันหมดอายุอยู่ก่อนวันผลิต"))
		}
		if l.LineTotal == nil || l.LineDiscount == nil {
			all = false
		} else if sum += *l.LineTotal - *l.LineDiscount; *l.LineDiscount > *l.LineTotal {
			wrong = append(wrong, lineField(i, "lineDiscount", "ส่วนลดมากกว่ายอดของบรรทัด"))
		}
	}
	if all && len(r.lines) > 0 && r.BillDiscount != nil && *r.BillDiscount > sum {
		wrong = append(wrong, problem.Field{Name: "details.billDiscount", Message: "ส่วนลดท้ายบิลมากกว่ายอดรวมของบิล"})
	}
	return wrong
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
	d.Lines = append([]purchaseapi.GoodsReceiptLine{}, d.Lines...)
	for i := range d.Lines {
		l, at := &d.Lines[i], fmt.Sprintf("lines.%d.", i)
		count(at+"qty", l.Qty)
		count(at+"freeQty", l.FreeQty)
		money(at+"lineTotal", l.LineTotal)
		money(at+"lineDiscount", l.LineDiscount)
		text(at+"lotNo", &l.LotNo, 50)
		day(at+"madeOn", l.MadeOn)
		day(at+"expiresOn", l.ExpiresOn)
	}
	return wrong
}
