package stock

import (
	"context"
	"errors"
	"fmt"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	stockapi.RegisterHandlers(r, stockapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) ListLots(ctx context.Context, r stockapi.ListLotsRequestObject) (stockapi.ListLotsResponseObject, error) {
	who := org.CallerOf(ctx)
	var rows []stockdb.ListLotsRow
	if err := h.s.db.Read(ctx, who.Actor, func(ctx context.Context, read db.Reader) (err error) {
		rows, err = stockdb.New(read).ListLots(ctx, stockdb.ListLotsParams{Shop: who.Shop, Product: r.Id})
		return err
	}); err != nil {
		return nil, err
	}
	out := stockapi.ProductLots{Lots: []stockapi.ProductLot{}}
	for _, row := range rows {
		if !row.IsExpired {
			out.CanTake += int64(row.Sellable)
		}
		lot := stockapi.ProductLot{Id: row.ID, LotNo: row.LotNo, MadeOn: known(row.Made), ExpiresOn: known(row.Expires), IsExpired: row.IsExpired, ReceivedAt: row.CreatedAt.Time,
			Sellable: row.Sellable, Quarantined: row.Quarantined, ToDestroy: row.ToDestroy}
		if who.May(org.ViewCost) {
			lot.Cost = &stockapi.LotCost{PerUnit: known(row.UnitCost)}
		}
		out.Lots = append(out.Lots, lot)
	}
	return stockapi.ListLots200JSONResponse(out), nil
}

func (h handlers) ListEmptyLots(ctx context.Context, r stockapi.ListEmptyLotsRequestObject) (stockapi.ListEmptyLotsResponseObject, error) {
	out, err := h.s.emptyLots(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.Before)
	return stockapi.ListEmptyLots200JSONResponse(out), err
}

func (h handlers) ListProductBalances(ctx context.Context, r stockapi.ListProductBalancesRequestObject) (stockapi.ListProductBalancesResponseObject, error) {
	out, err := h.s.balances(ctx, org.CallerOf(ctx).Actor, r.Params.Ids)
	return stockapi.ListProductBalances200JSONResponse(out), err
}

func (h handlers) ListLotCosts(ctx context.Context, r stockapi.ListLotCostsRequestObject) (stockapi.ListLotCostsResponseObject, error) {
	out, err := h.s.costs(ctx, org.CallerOf(ctx).Actor, r.Params.Ids)
	return stockapi.ListLotCosts200JSONResponse(out), err
}

func (h handlers) ListExpiringLots(ctx context.Context, r stockapi.ListExpiringLotsRequestObject) (stockapi.ListExpiringLotsResponseObject, error) {
	who := org.CallerOf(ctx)
	if !who.May(org.ReceiveGoods) && !who.May(org.AdjustStock) { // the contract names one right for a request, so this asks here
		return nil, org.ErrForbidden
	}
	out, err := h.s.expiring(ctx, who.Actor, r.Params)
	return stockapi.ListExpiringLots200JSONResponse(out), err
}

func (h handlers) GetLot(ctx context.Context, r stockapi.GetLotRequestObject) (stockapi.GetLotResponseObject, error) {
	out, err := h.s.lot(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.Before)
	return stockapi.GetLot200JSONResponse(out), err
}

func (h handlers) CorrectLot(ctx context.Context, r stockapi.CorrectLotRequestObject) (stockapi.CorrectLotResponseObject, error) {
	out, err := h.s.correct(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
	for _, conflict := range []*problem.Problem{errLotChanged, errLotVoided, errLotExpired, errSellableAgain} { // a problem never says what somebody typed, such as a lot number
		if errors.Is(err, conflict) {
			return stockapi.CorrectLot409JSONResponse{Code: conflict.Code, Message: conflict.Message, Lot: out.Lot}, nil
		}
	}
	return stockapi.CorrectLot200JSONResponse(out), err
}

func (h handlers) ListHeldLots(ctx context.Context, r stockapi.ListHeldLotsRequestObject) (stockapi.ListHeldLotsResponseObject, error) {
	out, err := h.s.held(ctx, org.CallerOf(ctx).Actor, r.Params.Page)
	return stockapi.ListHeldLots200JSONResponse(out), err
}

func (h handlers) ListLotMoves(ctx context.Context, r stockapi.ListLotMovesRequestObject) (stockapi.ListLotMovesResponseObject, error) {
	out, err := h.s.moves(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.Before)
	return stockapi.ListLotMoves200JSONResponse(out), err
}

func (h handlers) MoveLot(ctx context.Context, r stockapi.MoveLotRequestObject) (stockapi.MoveLotResponseObject, error) {
	out, err := h.s.moveLot(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.IdempotencyKey, *r.Body)
	if short, is := errors.AsType[*ShortError](err); is {
		left := r.Body.Qty - short.Lines[0].Missing
		return stockapi.MoveLot409JSONResponse{Code: "not_enough", Message: fmt.Sprintf("ส่วนนี้ของล็อตมีแค่ %d ยังไม่ได้ย้าย", left), Available: &left}, nil
	}
	return stockapi.MoveLot200JSONResponse(out), err
}

func (h handlers) ListBackorders(ctx context.Context, r stockapi.ListBackordersRequestObject) (stockapi.ListBackordersResponseObject, error) {
	out, err := h.s.backorders(ctx, org.CallerOf(ctx).Actor, r.Params)
	return stockapi.ListBackorders200JSONResponse(out), err
}

func (h handlers) ListBackorderLots(ctx context.Context, r stockapi.ListBackorderLotsRequestObject) (stockapi.ListBackorderLotsResponseObject, error) {
	out, err := h.s.backorderLots(ctx, org.CallerOf(ctx).Actor, r.Id)
	return stockapi.ListBackorderLots200JSONResponse(out), err
}

func (h handlers) FillBackorder(ctx context.Context, r stockapi.FillBackorderRequestObject) (stockapi.FillBackorderResponseObject, error) {
	out, err := h.s.fillByHand(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.IdempotencyKey, *r.Body)
	if no, is := errors.AsType[*notFilled](err); is {
		return stockapi.FillBackorder409JSONResponse(no.BackorderConflict), nil
	}
	return stockapi.FillBackorder200JSONResponse(out), err
}

func (h handlers) ListBackorderFills(ctx context.Context, r stockapi.ListBackorderFillsRequestObject) (stockapi.ListBackorderFillsResponseObject, error) {
	who := org.CallerOf(ctx)
	out, err := h.s.fills(ctx, who.Actor, r.Params, who.May(org.AdjustStock))
	return stockapi.ListBackorderFills200JSONResponse(out), err
}

func (h handlers) UndoBackorderFill(ctx context.Context, r stockapi.UndoBackorderFillRequestObject) (stockapi.UndoBackorderFillResponseObject, error) {
	out, err := h.s.undoFill(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.IdempotencyKey, *r.Body)
	if no, is := errors.AsType[*notFilled](err); is {
		return stockapi.UndoBackorderFill409JSONResponse(no.BackorderConflict), nil
	}
	return stockapi.UndoBackorderFill200JSONResponse(out), err
}

func (h handlers) EndBackorder(ctx context.Context, r stockapi.EndBackorderRequestObject) (stockapi.EndBackorderResponseObject, error) {
	out, err := h.s.end(ctx, org.CallerOf(ctx).Actor, r.Params.IdempotencyKey, ending{backorder: r.Id, staff: r.Body.StaffId, qty: r.Body.Qty, reason: r.Body.Reason})
	if no, is := errors.AsType[*notFilled](err); is {
		return stockapi.EndBackorder409JSONResponse(no.BackorderConflict), nil
	}
	return stockapi.EndBackorder200JSONResponse(out), err
}

func (h handlers) UndoBackorderEnd(ctx context.Context, r stockapi.UndoBackorderEndRequestObject) (stockapi.UndoBackorderEndResponseObject, error) {
	out, err := h.s.end(ctx, org.CallerOf(ctx).Actor, r.Params.IdempotencyKey, ending{undoes: r.Id, staff: r.Body.StaffId, reason: r.Body.Reason})
	return stockapi.UndoBackorderEnd200JSONResponse(out), err
}

func (h handlers) ListBackorderEnds(ctx context.Context, r stockapi.ListBackorderEndsRequestObject) (stockapi.ListBackorderEndsResponseObject, error) {
	out, err := h.s.ends(ctx, org.CallerOf(ctx).Actor, r.Params.Before)
	return stockapi.ListBackorderEnds200JSONResponse(out), err
}

// known is nil for an empty text of the database.
func known(text string) *string {
	if text == "" {
		return nil
	}
	return &text
}
