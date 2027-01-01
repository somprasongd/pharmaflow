package purchase

import (
	"context"
	"fmt"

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

var (
	errOthersReceipt = problem.New(problem.Forbidden, errNotYours.Code, "แก้ใบนี้ไม่ได้ เพราะมีคนอื่นคีย์หรือยืนยันด้วย หรือไม่ทราบว่าใครคีย์ ร่างใหม่จะแสดงยอดเงินของใบ ยังไม่มีอะไรเปลี่ยน ให้คนที่มีสิทธิ์เห็นทุนแก้ หรือยกเลิกใบแล้วเริ่มใบใหม่")
	errOtherRequest  = problem.New(problem.Conflict, "request_reused", "คำขอนี้ซ้ำกับงานอื่น ยังไม่มีอะไรเปลี่ยน โหลดใหม่แล้วกดแก้ใบอีกครั้ง")
)

// correctReceipt voids a receipt, unless somebody did already, and begins a draft with the same details in its place. What
// somebody accepted or decided about it stays behind. Locks as confirmReceipt, so two of these for one receipt come one
// after the other, and the second gets the draft of the first.
func (s *Service) correctReceipt(ctx context.Context, who db.Actor, id int64, key [16]byte, typed *string) (out purchaseapi.GoodsReceiptCorrected, short []purchaseapi.GoodsReceiptShortLine, err error) {
	reason, ok := org.Detail(typed, 200)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.AdjustStock); err != nil {
			return err
		}
		me, err := lockReceiver(ctx, tx)
		if err != nil {
			return err
		}
		q, request := purchasedb.New(tx), pgtype.UUID{Bytes: key, Valid: true}
		if err := q.LockReceipt(ctx, purchasedb.LockReceiptParams{Shop: who.Shop, ID: id}); err != nil {
			return err
		}
		was, err := readReceipt(ctx, tx, id)
		if err != nil {
			return err
		} else if was.isDraft() {
			return errIsDraft
		}
		isOfOthers := was.CreatedBy != who.Staff || was.IsOfOthers == nil || *was.IsOfOthers
		if !me.seesCost && (isOfOthers || was.UpdatedBy != who.Staff) { // the draft will be theirs, and show them its amounts
			return errOthersReceipt
		} else if !ok || reason == nil && !was.isVoided() {
			return wrongReason()
		}
		draft, err := begunFor(ctx, tx, id, request)
		if err != nil {
			return err
		} else if was.isVoided() && reason != nil && (*was.VoidedBy != who.Staff || *was.VoidReason != *reason) {
			return refuseVoided(ctx, tx, was)
		}
		if out.Draft.IsNew = draft == 0; out.Draft.IsNew {
			if short, err = s.replace(ctx, tx, was, reason); err != nil {
				return err
			}
			// The lots after the stock is locked: nobody corrects one any more.
			now := purchaseapi.GoodsReceipt{Details: was.details}
			if err := showLots(ctx, tx, was, &now); err != nil {
				return err
			}
			if was.IsRateFilled != nil && *was.IsRateFilled { // by confirmReceipt. The draft gets the rate that the shop has then
				now.Details.VatRate = nil
			}
			if draft, err = q.StartReceipt(ctx, purchasedb.StartReceiptParams{Key: request, Replaces: &id, IsOfOthers: isOfOthers, By: who.Staff}); db.NoRow(err) {
				return errOtherRequest // at the same moment, for another receipt
			} else if err != nil {
				return err
			}
			if err := save(ctx, tx, draft, now.Details, nil); err != nil {
				return err
			}
			if was, err = readReceipt(ctx, tx, id); err != nil {
				return err
			}
		}
		voided, err := was.voiding(ctx, tx)
		if err != nil {
			return err
		}
		one, err := readReceipt(ctx, tx, draft)
		if err != nil {
			return err
		}
		out.Voided, out.Draft.Id, out.Draft.Status = *voided, draft, purchaseapi.GoodsReceiptStatus(one.Status)
		if out.Draft.State, err = stateOf(ctx, tx, one, me); err != nil {
			return err
		}
		out.Prices, err = pricesSetBy(ctx, tx, id)
		return err
	})
	return out, short, err
}

// begunFor is the receipt that is in the place of another one already, or 0. The other one is locked.
func begunFor(ctx context.Context, tx *db.Tx, id int64, request pgtype.UUID) (int64, error) {
	same, err := purchasedb.New(tx).FindStarted(ctx, purchasedb.FindStartedParams{Shop: tx.Actor().Shop, Key: request})
	if err == nil {
		if same.ReplacesID == nil || *same.ReplacesID != id {
			return 0, errOtherRequest
		} else if same.Status == "discarded" {
			return 0, errDiscarded
		}
		return same.ID, nil
	} else if !db.NoRow(err) {
		return 0, err
	}
	_, after, err := linksOf(ctx, tx, id)
	if err != nil || after == nil {
		return 0, err
	}
	return after.Id, nil
}

// replace says what this is, and voids the receipt if nobody did. The products before the stock, as confirmReceipt.
func (s *Service) replace(ctx context.Context, tx *db.Tx, was receipt, reason *string) ([]purchaseapi.GoodsReceiptShortLine, error) {
	if was.isVoided() {
		return nil, audit.Do(ctx, tx, receiptStarted, "")
	} else if err := audit.Do(ctx, tx, receiptCorrected, ""); err != nil {
		return nil, err
	} else if _, err := catalog.KeepUnits(ctx, tx, productsOf(was.details)); err != nil {
		return nil, err
	}
	return s.voidNow(ctx, tx, was, *reason)
}

// linksOf is the receipt that this one came in place of, and the one that came in place of this one.
func linksOf(ctx context.Context, r db.Reader, id int64) (before, after *purchaseapi.GoodsReceiptLink, err error) {
	rows, err := purchasedb.New(r).ReadLinked(ctx, purchasedb.ReadLinkedParams{Shop: r.Actor().Shop, ID: id})
	for _, row := range rows {
		one := &purchaseapi.GoodsReceiptLink{Id: row.ID, Status: purchaseapi.GoodsReceiptStatus(row.Status), ReceiptNo: row.ReceiptNo}
		if row.IsBefore {
			before = one
		} else {
			after = one
		}
	}
	return before, after, err
}

// staysApart says what of goods, of a draft that somebody confirms, has to be kept apart, because it was in the receipt that the draft replaces. It
// writes down what has no place among them. why is for the history of the lots.
func (r receipt) staysApart(ctx context.Context, tx *db.Tx, goods []stock.Receipt) (apart []stock.Apart, why string, err error) {
	if r.ReplacesID == nil {
		return nil, "", nil
	}
	was, err := readReceipt(ctx, tx, *r.ReplacesID)
	if err != nil {
		return nil, "", err
	}
	still, err := unkept(ctx, tx, was.ID)
	if err != nil {
		return nil, "", err
	}
	apart, rest, err := stock.StaysApart(ctx, tx, came(was.lines), still, goods)
	if err == nil && len(rest) > 0 {
		add := purchasedb.AddUnkeptParams{Receipt: r.ID}
		for _, k := range rest {
			add.Lots, add.Statuses, add.Quantities = append(add.Lots, k.Lot), append(add.Statuses, string(k.Status)), append(add.Quantities, k.Qty)
		}
		err = purchasedb.New(tx).AddUnkept(ctx, add)
	}
	return apart, fmt.Sprintf("มาจากการแก้ใบรับ %s ซึ่งกักหรือรอทำลายไว้", *was.ReceiptNo), err
}

// came is what these lines of a confirmed receipt brought in, without its cost.
func came(lines []purchasedb.ListReceiptLinesRow) (goods []stock.Receipt) {
	for _, l := range lines {
		goods = append(goods, goodsOf(l, nil))
	}
	return goods
}

func unkept(ctx context.Context, r db.Reader, id int64) (all []stock.Kept, err error) {
	rows, err := purchasedb.New(r).ListUnkept(ctx, purchasedb.ListUnkeptParams{Shop: r.Actor().Shop, Receipts: []int64{id}})
	for _, u := range rows {
		all = append(all, stock.Kept{Lot: u.LotID, Status: stock.Status(u.Status), Qty: u.Qty})
	}
	return all, err
}

// showUnkept is what staysApart wrote down. Nil: nothing.
func showUnkept(ctx context.Context, r db.Reader, id int64) (out []purchaseapi.GoodsReceiptUnkept, err error) {
	all, err := unkept(ctx, r, id)
	if err != nil || len(all) == 0 {
		return nil, err
	}
	all, err = stock.NameKept(ctx, r, all)
	for _, k := range all {
		out = append(out, purchaseapi.GoodsReceiptUnkept{ProductId: k.Product, LotNo: k.LotNo, ExpiresOn: k.Expires, Part: purchaseapi.LotPart(k.Status), Qty: k.Qty})
	}
	return out, err
}

// ReceiptsOf is for the module of the stock (stock.Receipts), which shows what the program filled when a receipt was confirmed.
func ReceiptsOf(ctx context.Context, r db.Reader, lines []int64) (map[int64]stock.CameWith, error) {
	rows, err := purchasedb.New(r).ReceiptsOfLines(ctx, purchasedb.ReceiptsOfLinesParams{Shop: r.Actor().Shop, Lines: lines})
	all := map[int64]stock.CameWith{}
	for _, row := range rows {
		all[row.ID] = stock.CameWith{ID: row.ReceiptID, No: row.ReceiptNo}
	}
	return all, err
}

// KeptFrom is for the module of the stock (stock.Sources), which shows why goods were kept apart before their receipt was corrected. It places them
// once more as confirmReceipt did: nothing that this looks at changes after that. It asks the same few times however many receipts there are.
func KeptFrom(ctx context.Context, r db.Reader, lines []int64) (map[stock.Place]stock.Source, error) {
	q, shop := purchasedb.New(r), r.Actor().Shop
	rows, err := q.CorrectionsOfLines(ctx, purchasedb.CorrectionsOfLinesParams{Shop: shop, Lines: lines})
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	receipts, linesOf, still := []int64{}, map[int64][]purchasedb.ListReceiptLinesRow{}, map[int64][]stock.Kept{}
	for _, c := range rows {
		receipts = append(receipts, c.ID, c.ReplacesID)
	}
	all, err := q.ListReceiptLines(ctx, purchasedb.ListReceiptLinesParams{Shop: shop, Receipts: receipts})
	if err != nil {
		return nil, err
	}
	for _, l := range all {
		linesOf[l.ReceiptID] = append(linesOf[l.ReceiptID], l)
	}
	left, err := q.ListUnkept(ctx, purchasedb.ListUnkeptParams{Shop: shop, Receipts: receipts})
	if err != nil {
		return nil, err
	}
	for _, u := range left {
		still[u.ReceiptID] = append(still[u.ReceiptID], stock.Kept{Lot: u.LotID, Status: stock.Status(u.Status), Qty: u.Qty})
	}
	corrections := []stock.Correction{}
	for _, c := range rows {
		corrections = append(corrections, stock.Correction{Was: came(linesOf[c.ReplacesID]), Still: still[c.ReplacesID], Goods: came(linesOf[c.ID])})
	}
	return stock.SourcesOf(ctx, r, corrections)
}
