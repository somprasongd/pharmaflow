package stock

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	backorderEnded, backorderEndUndone = "backorder.ended", "backorder.end_undone"
	notComing, waitsAgain              = "not_coming", "waits_again" // kinds of stock.backorder_drop
	endsOnPage                         = 50
)

var (
	errNoEnd         = problem.New(problem.NotFound, "backorder_end_not_found", "ไม่พบการเลิกค้างนี้ในสาขานี้")
	errNothingToUndo = problem.New(problem.Conflict, "nothing_to_undo", "ส่วนนี้ย้อนไปแล้ว หรือลูกค้าคืนมาครบแล้ว จึงไม่มีอะไรกลับมาค้าง ยังไม่ได้บันทึก")
	errEndReused     = problem.New(problem.Conflict, "request_reused", "คำขอนี้ซ้ำกับงานอื่น ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วลองอีกครั้ง")
	errEndOfOther    = problem.New(problem.Conflict, "asked_before", "คำขอนี้เลิกใช้แล้ว เพราะมีคนอื่นใช้เครื่องต่อ ยังไม่ได้บันทึก โหลดหน้าใหม่แล้วลองอีกครั้ง")
)

// ending is what somebody asks for: that qty of a backorder will never come, or, with undoes, that what they said so of waits again.
type ending struct {
	backorder, undoes int64
	staff             int64 // who asked
	qty               int32
	reason            string
}

// end records it. No lot moves. Locks: the caller, and the product.
func (s *Service) end(ctx context.Context, who db.Actor, event [16]byte, in ending) (out stockapi.BackorderEnded, err error) {
	key, kind, action := pgtype.UUID{Bytes: event, Valid: true}, notComing, backorderEnded
	var undoes *int64
	if in.undoes != 0 {
		kind, action, undoes = waitsAgain, backorderEndUndone, &in.undoes
	}
	wrong := []problem.Field{}
	reason, ok := org.Detail(&in.reason, 200)
	if !ok || reason == nil {
		wrong = append(wrong, problem.Field{Name: "reason", Message: "ใส่เหตุผล ไม่เกิน 200 ตัวอักษร"})
	}
	if undoes == nil && in.qty < 1 {
		wrong = append(wrong, problem.Field{Name: "qty", Message: "ใส่จำนวนตั้งแต่ 1 ขึ้นไป"})
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.AdjustStock); err != nil {
			return err
		}
		q, its := stockdb.New(tx), stockdb.ListEndsParams{Shop: who.Shop, ID: undoes, Most: 1}
		if undoes != nil {
			ended, err := q.ListEnds(ctx, its)
			if err != nil {
				return err
			} else if len(ended) == 0 {
				return errNoEnd
			}
			in.backorder = ended[0].BackorderID
		}
		products, err := productOf(ctx, tx, in.backorder)
		if err != nil {
			return err
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		if err := Lock(ctx, tx, products); err != nil {
			return err
		}
		if was, err := q.FindEnd(ctx, stockdb.FindEndParams{Shop: who.Shop, Event: key}); err == nil {
			if was.Kind != kind || was.BackorderID != in.backorder || was.Undoes != in.undoes || was.Reason != *reason || undoes == nil && was.Qty != in.qty {
				return errEndReused
			}
			if undoes == nil { // to say that it ended would not be true any more
				if waits, err := q.EndTakenBack(ctx, stockdb.EndTakenBackParams{Shop: who.Shop, ID: was.ID}); err != nil {
					return err
				} else if len(waits) > 0 {
					no := refuses("end_undone", fmt.Sprintf("การเลิกค้างนี้บันทึกไปแล้วแต่มีคนย้อนในภายหลัง ตอนนี้ยังค้าง %d ไม่ได้เลิกซ้ำ โหลดหน้าใหม่แล้วดูอีกครั้ง", waits[0]))
					no.Available = &waits[0]
					return no
				}
			}
			out = stockapi.BackorderEnded{EndId: was.ID, At: was.CreatedAt.Time, Qty: was.Qty}
			return nil
		} else if !db.NoRow(err) {
			return err
		} else if in.staff != who.Staff { // who works here now sends again what somebody else asked for
			return errEndOfOther
		}
		if undoes != nil {
			ended, err := q.ListEnds(ctx, its)
			if err != nil {
				return err
			} else if in.qty = ended[0].Left; in.qty == 0 {
				return errNothingToUndo
			}
		} else if now, err := q.ReadBackorder(ctx, stockdb.ReadBackorderParams{Shop: who.Shop, ID: in.backorder}); err != nil {
			return err
		} else if in.qty > now[0].Open {
			no := refuses(ErrFilled.Code, "รายการนี้ค้างน้อยกว่าจำนวนที่จะเลิก อาจมีคนทำไปก่อน ยังไม่ได้บันทึก")
			no.Available = &now[0].Open
			return no
		}
		added, err := q.AddEnd(ctx, stockdb.AddEndParams{Backorder: in.backorder, Qty: in.qty, Kind: kind, Undoes: undoes, Event: key, Reason: *reason, By: by(tx)})
		if db.NoRow(err) { // of another product, at the same moment
			return errEndReused
		} else if err != nil {
			return err
		}
		out = stockapi.BackorderEnded{EndId: added.ID, At: added.CreatedAt.Time, Qty: in.qty}
		return audit.Event(ctx, tx, action, "", audit.Row{Table: "stock.backorder_drop", ID: added.ID}) // without the reason, which may name somebody. The row has it
	})
	return out, err
}

// End is that somebody ended a backorder, or took that back. It has what they typed: only for who may adjust the stock or sees the list of the owner.
type End = stockapi.BackorderEnd

// EndsBetween gives the newest ones of these days and how many there are in all, or only those of one person.
func EndsBetween(ctx context.Context, r db.Reader, since, until time.Time, by *int64) ([]End, int64, error) {
	return listEnds(ctx, r, stockdb.ListEndsParams{By: by, Since: pgtype.Timestamptz{Time: since, Valid: true}, Until: pgtype.Timestamptz{Time: until, Valid: true}, Most: endsOnPage})
}

func listEnds(ctx context.Context, r db.Reader, ask stockdb.ListEndsParams) (all []End, total int64, err error) {
	ask.Shop, all = r.Actor().Shop, []End{}
	rows, err := stockdb.New(r).ListEnds(ctx, ask)
	if err != nil || len(rows) == 0 {
		return all, 0, err
	}
	products, people := []int64{}, []int64{}
	for _, row := range rows {
		products, people = append(products, row.ProductID), append(people, row.CreatedBy)
	}
	shelf, err := catalog.OnShelf(ctx, r, products)
	if err != nil {
		return all, 0, err
	}
	names, err := org.NamesHere(ctx, r, people)
	for _, row := range rows {
		product, ok := shelf[row.ProductID]
		if !ok { // one that is left out would look as if nobody had ended it
			return all, 0, fmt.Errorf("stock: nobody knows product %d of backorder %d", row.ProductID, row.BackorderID)
		}
		all = append(all, End{Id: row.ID, BackorderId: row.BackorderID, Undoes: row.UndoesID, At: row.CreatedAt.Time, StaffId: row.CreatedBy, StaffName: known(names[row.CreatedBy]), ProductId: row.ProductID,
			TradeName: product.TradeName, StrengthText: product.Strength, BaseUnit: product.BaseUnit, SoldAt: row.SoldAt.Time, Qty: row.Qty, Reason: row.Reason, CanUndoQty: row.Left})
	}
	return all, rows[0].Total, err
}

func (s *Service) ends(ctx context.Context, who db.Actor, before *int64) (out stockapi.BackorderEndPage, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		out.Ends, _, err = listEnds(ctx, r, stockdb.ListEndsParams{Before: before, Most: endsOnPage + 1})
		if len(out.Ends) > endsOnPage {
			out.Ends = out.Ends[:endsOnPage]
			out.Next = &out.Ends[endsOnPage-1].Id
		}
		return err
	})
	return out, err
}
