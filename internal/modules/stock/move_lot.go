package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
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

const lotMoved = "lot.moved"

var (
	errNeedsPharmacist = problem.New(problem.Forbidden, "needs_pharmacist", "ยา หรือสินค้าที่อาจเป็นยา ต้องให้เภสัชกรของสาขาที่มีเลขใบอนุญาตเป็นผู้ปล่อยกลับไปขาย")
	errStaysHeld       = problem.New(problem.Conflict, "lot_expired", "ล็อตนี้หมดอายุแล้ว ปล่อยกลับไปขายไม่ได้ ยังไม่ได้ย้าย")
	errGone            = problem.New(problem.Conflict, "lot_voided", "ล็อตนี้มาจากใบรับที่ยกเลิกไปแล้ว ย้ายไม่ได้")
	errReused          = problem.New(problem.Conflict, "request_reused", "คำขอนี้ซ้ำกับการย้ายอื่น ยังไม่ได้ย้าย โหลดหน้าใหม่แล้วลองอีกครั้ง")
	errAskedBefore     = problem.New(problem.Conflict, "asked_before", "คำขอนี้เลิกใช้แล้ว เพราะมีคนอื่นใช้เครื่องต่อ ยังไม่ได้ย้าย โหลดหน้าใหม่แล้วเริ่มย้ายอีกครั้ง")
)

// LockSellAgain refuses with org.ErrForbidden who may not say that these products, which were out of the shop or kept apart, can be
// sold again: of a drug, or what may be one, only a pharmacist of the shop with a licence number may (GPP 11,
// docs/design/04-legal.md). 0 is a product that nobody knows. Whether a lot has expired is for the caller to check.
func LockSellAgain(ctx context.Context, tx *db.Tx, products []int64) error {
	isDrug, err := MayBeDrug(ctx, tx, products)
	if err != nil || !isDrug {
		return err
	}
	return org.LockRights(ctx, tx, org.Dispense)
}

// MayBeDrug says whether one of these products is a drug, or may be one, as LockSellAgain takes them. One that was merged into a drug is one, whatever it was sold as.
func MayBeDrug(ctx context.Context, r db.Reader, products []int64) (bool, error) {
	units, err := catalog.UnitsOf(ctx, r, products)
	if err != nil {
		return false, err
	}
	of, ids := map[int64]int64{}, []int64{} // a unit of each
	for _, u := range units {
		if of[u.Product], ids = u.ID, append(ids, u.ID); u.Main != nil {
			of[u.Main.Product], ids, products = u.Main.Unit, append(ids, u.Main.Unit), append(slices.Clone(products), u.Main.Product)
		}
	}
	is, err := catalog.UnitsToPrice(ctx, r, time.Now(), ids)
	return slices.ContainsFunc(products, func(p int64) bool { return is[of[p]].AsDrug() }), err // one that is not there has no kind either
}

// moveLot moves some of a lot because somebody says so. Locks: the caller, the product, and then the lot. With a *ShortError it has less.
func (s *Service) moveLot(ctx context.Context, who db.Actor, lot int64, event [16]byte, in stockapi.LotMoveRequest) (out stockapi.LotMoved, err error) {
	from, to, id := Status(in.From), Status(in.To), pgtype.UUID{Bytes: event, Valid: true}
	reason, ok := org.Detail(&in.Reason, 200)
	wrong := []problem.Field{}
	if !ok || reason == nil {
		wrong = append(wrong, problem.Field{Name: "reason", Message: "ใส่เหตุผลที่ย้าย ไม่เกิน 200 ตัวอักษร"})
	}
	if in.Qty < 1 {
		wrong = append(wrong, problem.Field{Name: "qty", Message: "ใส่จำนวนตั้งแต่ 1 ขึ้นไป"})
	}
	if !in.From.Valid() {
		wrong = append(wrong, problem.Field{Name: "from", Message: "เลือกว่าย้ายจากส่วนใด"})
	} else if from == ToDestroy && to == Sellable {
		wrong = append(wrong, problem.Field{Name: "to", Message: "ของที่รอทำลายต้องย้ายกลับไปที่กักก่อน"})
	} else if wayOf(from, to) == "" {
		wrong = append(wrong, problem.Field{Name: "to", Message: "เลือกว่าย้ายไปส่วนใด ต้องไม่ใช่ส่วนเดิม"})
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.AdjustStock); err != nil {
			return err
		}
		q, lots := stockdb.New(tx), []int64{lot}
		found, err := q.ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: who.Shop, Lots: lots})
		if err != nil {
			return err
		} else if len(found) == 0 {
			return ErrNoLot
		} else if len(wrong) > 0 {
			return problem.Wrong(wrong...)
		}
		product := []int64{found[0].ProductID}
		if err := Lock(ctx, tx, product); err != nil {
			return err
		}
		if was, err := q.FindLotMove(ctx, stockdb.FindLotMoveParams{Shop: who.Shop, Event: id}); err == nil {
			if was.LotID != lot || was.FromStatus != string(from) || was.ToStatus != string(to) || was.Qty != in.Qty || was.Reason != *reason {
				return errReused
			}
			out = stockapi.LotMoved{MoveId: was.ID, At: was.CreatedAt.Time}
			return nil
		} else if !db.NoRow(err) {
			return err
		} else if in.StaffId != who.Staff { // who works here now sends again what somebody else asked for
			return errAskedBefore
		}
		if err := q.LockLots(ctx, stockdb.LockLotsParams{Shop: who.Shop, Lots: lots}); err != nil { // nobody changes its last day now
			return err
		}
		if isVoided, err := q.IsLotVoided(ctx, stockdb.IsLotVoidedParams{Shop: who.Shop, Lot: lot}); err != nil {
			return err
		} else if isVoided {
			return errGone
		}
		if to == Sellable {
			if now, err := q.ReadLot(ctx, stockdb.ReadLotParams{Shop: who.Shop, ID: lot}); err != nil {
				return err
			} else if now.IsExpired {
				return errStaysHeld
			}
			if err := LockSellAgain(ctx, tx, product); errors.Is(err, org.ErrForbidden) {
				return errNeedsPharmacist
			} else if err != nil {
				return err
			}
		}
		out, err = s.keepMove(ctx, tx, stockdb.AddLotMoveParams{Lot: lot, Event: id, FromStatus: string(from), ToStatus: string(to), Qty: in.Qty, Reason: *reason})
		return err
	})
	return out, err
}

// keepMove moves it, and keeps who did and why. Lock the product and the lot first.
func (s *Service) keepMove(ctx context.Context, tx *db.Tx, m stockdb.AddLotMoveParams) (out stockapi.LotMoved, err error) {
	if err := audit.Do(ctx, tx, lotMoved, ""); err != nil { // the row has the reason
		return out, err
	}
	added, err := stockdb.New(tx).AddLotMove(ctx, m)
	if db.NoRow(err) { // of a lot of another product, at the same moment
		return out, errReused
	} else if err != nil {
		return out, err
	}
	from, to := Status(m.FromStatus), Status(m.ToStatus)
	return stockapi.LotMoved{MoveId: added.ID, At: added.CreatedAt.Time}, s.Move(ctx, tx, []Movement{{Ref: fmt.Sprintf("stock.lot_move:%d", added.ID), Type: wayOf(from, to), Lot: m.Lot, From: from, To: to, Qty: m.Qty, Reason: "มีคนย้ายส่วนของล็อต"}})
}
