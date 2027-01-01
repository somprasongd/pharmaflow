package stock

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const fillsOnPage = 50

var errNoFill = problem.New(problem.NotFound, "backorder_fill_not_found", "ไม่พบรายการที่ปิดนี้ในสาขานี้")

// Receipts gives the receipts of these lines of receipts, by the numbers of the lines.
type Receipts func(ctx context.Context, r db.Reader, lines []int64) (map[int64]CameWith, error)

// CameWith is a receipt that brought goods in.
type CameWith struct {
	ID int64
	No *string
}

// Numbering is the service that also tells which receipt filled a backorder. Receipts belong to a module that this one does not know.
func (s *Service) Numbering(receipts Receipts) *Service {
	return &Service{s.db, s.returns, s.sources, s.bills, s.back, receipts}
}

// fills reads one page of what filled backorders, the newest first. seesWhy: also why somebody undid one.
func (s *Service) fills(ctx context.Context, who db.Actor, p stockapi.ListBackorderFillsParams, seesWhy bool) (out stockapi.BackorderFillPage, err error) {
	out.Fills = []stockapi.BackorderFill{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q, in := stockdb.New(r), stockdb.ReadFillsParams{Shop: who.Shop, Before: p.Before, Most: fillsOnPage + 1}
		if p.Q != nil {
			products, err := q.FilledProducts(ctx, who.Shop)
			if err != nil {
				return err
			} else if in.Products, err = called(ctx, r, products, *p.Q); err != nil {
				return err
			}
		}
		rows, err := s.readFills(ctx, r, in)
		if err != nil {
			return err
		}
		if len(rows) > fillsOnPage {
			rows = rows[:fillsOnPage]
			out.Next = &rows[fillsOnPage-1].ID
		}
		products, lots, lines, people, refs := []int64{}, []int64{}, []int64{}, []int64{}, []string{}
		for _, f := range rows {
			products, lots, refs = append(products, f.ProductID), append(lots, f.LotID), append(refs, f.Ref)
			if line := receiptLine(f.FilledBy); line > 0 {
				lines = append(lines, line)
			}
			for _, one := range []*int64{f.CreatedBy, f.UndoneBy} {
				if one != nil {
					people = append(people, *one)
				}
			}
		}
		shelf, err := catalog.OnShelf(ctx, r, products)
		if err != nil {
			return err
		}
		names, err := org.NamesHere(ctx, r, people)
		if err != nil {
			return err
		}
		bills, err := s.bills(ctx, r, refs)
		if err != nil {
			return err
		}
		receipts, err := s.receipts(ctx, r, lines)
		if err != nil {
			return err
		}
		can, err := s.canUnfill(ctx, r, lots)
		if err != nil {
			return err
		}
		units, err := catalog.UnitsOf(ctx, r, products)
		if err != nil {
			return err
		}
		isMerged := map[int64]bool{}
		for _, u := range units {
			isMerged[u.Product] = u.Main != nil
		}
		name := func(id *int64) *string {
			if id == nil {
				return nil
			}
			return known(names[*id])
		}
		for _, f := range rows {
			product, ok := shelf[f.ProductID]
			if !ok { // one that is left out would look as if nothing had filled it
				return fmt.Errorf("stock: nobody knows product %d of backorder %d", f.ProductID, f.BackorderID)
			}
			to, because := undoesTo(f)
			one := stockapi.BackorderFill{Id: f.ID, ProductId: f.ProductID, TradeName: product.TradeName, StrengthText: product.Strength, BaseUnit: product.BaseUnit, Qty: f.Qty, LotNo: known(f.LotNo), ExpiresOn: known(f.Expires), IsExpired: f.IsExpired,
				SoldAt: f.SoldAt.Time, FilledAt: f.CreatedAt.Time, UndoesTo: to, HeldBecause: because, IsMerged: isMerged[f.ProductID]}
			if u := undoable(can, f); len(u) > 0 {
				one.CanUndo = u[0].qty
			}
			if bill, is := bills[f.Ref]; is {
				one.Bill = &stockapi.BackorderBill{BillId: bill.ID, BillNo: bill.No}
			}
			if receipt, is := receipts[receiptLine(f.FilledBy)]; is {
				one.Receipt = &stockapi.BackorderFillReceipt{ReceiptId: receipt.ID, ReceiptNo: receipt.No}
			} else {
				one.ByName = name(f.CreatedBy)
			}
			if f.Undone > 0 {
				one.Undone = &stockapi.BackorderFillWasUndone{Qty: f.Undone, At: f.UndoneAt.Time, ByName: name(f.UndoneBy), IsByHand: f.IsByHand}
				if seesWhy {
					one.Undone.Reason = known(f.Reason)
				}
			}
			out.Fills = append(out.Fills, one)
		}
		return nil
	})
	return out, err
}

// readFills leaves out of were_held what somebody has released since.
func (s *Service) readFills(ctx context.Context, r db.Reader, in stockdb.ReadFillsParams) ([]stockdb.ReadFillsRow, error) {
	rows, err := stockdb.New(r).ReadFills(ctx, in)
	if err != nil {
		return nil, err
	}
	lots := []int64{}
	for _, f := range rows {
		lots = append(lots, f.WereHeld...)
	}
	released, err := s.releasedLater(ctx, r, lots)
	for i := range rows {
		rows[i].WereHeld = slices.DeleteFunc(rows[i].WereHeld, func(lot int64) bool { return released[lot] })
	}
	return rows, err
}

// undoable is what of can is of this one: one, or none.
func undoable(can []unfill, f stockdb.ReadFillsRow) []unfill {
	return slices.DeleteFunc(slices.Clone(can), func(u unfill) bool { return u.backorder != f.BackorderID || u.lot != f.LotID || u.by != f.FilledBy })
}

// undoesTo is where the goods go when somebody undoes it: to what can be sold, unless that is over, or all that is left of the lot or of one that says the same is kept apart, or was when its receipt was voided. Nobody would look at them again.
func undoesTo(f stockdb.ReadFillsRow) (stockapi.LotPart, *stockapi.UndoHeldWhy) {
	switch {
	case f.IsExpired:
		return stockapi.LotPart(Quarantined), new(stockapi.LotExpired)
	case f.IsHeld:
		return stockapi.LotPart(Quarantined), new(stockapi.LotHeld)
	case f.IsSameHeld:
		return stockapi.LotPart(Quarantined), new(stockapi.SameLotHeld)
	case len(f.WereHeld) > 0:
		return stockapi.LotPart(Quarantined), new(stockapi.SameLotWasHeld)
	}
	return stockapi.LotPart(Sellable), nil
}

// called are those of these products with each word of q in the name.
func called(ctx context.Context, r db.Reader, products []int64, q string) ([]int64, error) {
	shelf, err := catalog.OnShelf(ctx, r, products)
	return slices.DeleteFunc(products, func(id int64) bool {
		return slices.ContainsFunc(strings.Fields(q), func(word string) bool { return !strings.Contains(plain(shelf[id].TradeName), plain(word)) })
	}), err
}

// undoFill puts back into its lot what somebody says was not of it, so the backorder waits again. Locks as VoidReceived: the caller, the product, and then the lot.
func (s *Service) undoFill(ctx context.Context, who db.Actor, id int64, event [16]byte, in stockapi.BackorderUndoRequest) (out stockapi.BackorderFillUndone, err error) {
	key := pgtype.UUID{Bytes: event, Valid: true}
	reason, ok := org.Detail(&in.Reason, 200)
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.AdjustStock); err != nil {
			return err
		}
		q, this := stockdb.New(tx), stockdb.ReadFillsParams{Shop: who.Shop, ID: &id, Most: 1}
		found, err := s.readFills(ctx, tx, this)
		if err != nil {
			return err
		} else if len(found) == 0 {
			return errNoFill
		} else if !ok || reason == nil {
			return problem.Wrong(problem.Field{Name: "reason", Message: "ใส่เหตุผลที่ถอน ไม่เกิน 200 ตัวอักษร"})
		}
		lots := []int64{found[0].LotID}
		if err := Lock(ctx, tx, []int64{found[0].ProductID}); err != nil {
			return err
		}
		reused := refuses("request_reused", "คำขอนี้ซ้ำกับการถอนอื่น ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วลองอีกครั้ง")
		if was, err := q.FindBackorderUndo(ctx, stockdb.FindBackorderUndoParams{Shop: who.Shop, Event: key}); err == nil {
			if was.FillID != id || was.Qty != in.Qty || was.ToStatus != string(in.To) || was.Reason != *reason {
				return reused
			}
			out = stockapi.BackorderFillUndone{At: was.CreatedAt.Time, To: stockapi.LotPart(was.ToStatus)}
			return nil
		} else if !db.NoRow(err) {
			return err
		} else if in.StaffId != who.Staff { // who works here now sends again what somebody else asked for
			return refuses("asked_before", "คำขอนี้เลิกใช้แล้ว เพราะมีคนอื่นใช้เครื่องต่อ ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วถอนอีกครั้ง")
		}
		if err := q.LockLots(ctx, stockdb.LockLotsParams{Shop: who.Shop, Lots: lots}); err != nil { // nobody changes its last day now
			return err
		}
		can, err := s.canUnfill(ctx, tx, lots)
		if err != nil {
			return err
		}
		if can = undoable(can, found[0]); len(can) == 0 {
			no := refuses("undo_other", "ไม่มีอะไรให้ถอนแล้ว อาจมีคนถอน ยกเลิกใบ หรือลูกค้าคืนครบไปก่อน ยังไม่ได้บันทึก")
			no.Available = new(int32(0))
			return no
		}
		if found, err = s.readFills(ctx, tx, this); err != nil { // as the lot is now
			return err
		}
		to, because := undoesTo(found[0])
		if can[0].qty != in.Qty || to != in.To { // not what they saw
			where := "กลับไปขายได้"
			if because != nil {
				where = "เข้าที่กัก"
			}
			no := refuses("undo_other", fmt.Sprintf("ตอนนี้ถอนได้ %d และของจะ%s ไม่ตรงกับที่เห็น ยังไม่ได้บันทึก", can[0].qty, where))
			no.Available, no.UndoesTo, no.HeldBecause = &can[0].qty, &to, because
			return no
		}
		at, err := q.AddBackorderUndo(ctx, stockdb.AddBackorderUndoParams{Event: key, Fill: id, Qty: in.Qty, ToStatus: string(to), Reason: *reason})
		if db.NoRow(err) { // of another product, at the same moment
			return reused
		} else if err != nil {
			return err
		}
		out = stockapi.BackorderFillUndone{At: at.Time, To: to}
		if err := s.unfill(ctx, tx, can, "มีคนถอนการปิดค้าง"); err != nil || because == nil {
			return err
		}
		_, err = s.keepMove(ctx, tx, stockdb.AddLotMoveParams{Lot: lots[0], Event: key, FromStatus: string(Sellable), ToStatus: string(to), Qty: in.Qty, Reason: *reason})
		return err
	})
	return out, err
}
