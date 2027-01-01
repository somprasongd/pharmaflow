package purchase

import (
	"context"
	"errors"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	purchaseapi.RegisterHandlers(r, purchaseapi.NewStrictHandler(handlers{s}, nil))
}

// maySee refuses who has neither right. The contract names one right for a request, so these ask here.
func maySee(ctx context.Context) (org.Caller, error) {
	who := org.CallerOf(ctx)
	if !who.May(org.ReceiveGoods) && !who.May(org.PaySuppliers) {
		return who, org.ErrForbidden
	}
	return who, nil
}

func (h handlers) ListSuppliers(ctx context.Context, r purchaseapi.ListSuppliersRequestObject) (purchaseapi.ListSuppliersResponseObject, error) {
	who, err := maySee(ctx)
	if err != nil {
		return nil, err
	}
	page, err := h.s.suppliers(ctx, who.Actor, r.Params)
	return purchaseapi.ListSuppliers200JSONResponse(page), err
}

func (h handlers) GetSupplier(ctx context.Context, r purchaseapi.GetSupplierRequestObject) (purchaseapi.GetSupplierResponseObject, error) {
	who, err := maySee(ctx)
	if err != nil {
		return nil, err
	}
	one, err := h.s.supplier(ctx, who.Actor, r.Id)
	return purchaseapi.GetSupplier200JSONResponse(one), err
}

func (h handlers) AddSupplier(ctx context.Context, r purchaseapi.AddSupplierRequestObject) (purchaseapi.AddSupplierResponseObject, error) {
	added, err := h.s.addSupplier(ctx, org.CallerOf(ctx).Actor, purchaseapi.SupplierDetails(*r.Body))
	return purchaseapi.AddSupplier200JSONResponse(added), err
}

func (h handlers) ChangeSupplier(ctx context.Context, r purchaseapi.ChangeSupplierRequestObject) (purchaseapi.ChangeSupplierResponseObject, error) {
	return purchaseapi.ChangeSupplier204Response{}, h.s.changeSupplier(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.Version, r.Body.Details)
}

func (h handlers) ChangeCreditDays(ctx context.Context, r purchaseapi.ChangeCreditDaysRequestObject) (purchaseapi.ChangeCreditDaysResponseObject, error) {
	return purchaseapi.ChangeCreditDays204Response{}, h.s.changeCreditDays(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.Version, r.Body.CreditDays)
}

func (h handlers) RetireSupplier(ctx context.Context, r purchaseapi.RetireSupplierRequestObject) (purchaseapi.RetireSupplierResponseObject, error) {
	return purchaseapi.RetireSupplier204Response{}, h.s.retire(ctx, org.CallerOf(ctx).Actor, r.Id, true)
}

func (h handlers) ResumeSupplier(ctx context.Context, r purchaseapi.ResumeSupplierRequestObject) (purchaseapi.ResumeSupplierResponseObject, error) {
	return purchaseapi.ResumeSupplier204Response{}, h.s.retire(ctx, org.CallerOf(ctx).Actor, r.Id, false)
}

func (h handlers) AddSupplierLicense(ctx context.Context, r purchaseapi.AddSupplierLicenseRequestObject) (purchaseapi.AddSupplierLicenseResponseObject, error) {
	id, err := h.s.addLicense(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
	return purchaseapi.AddSupplierLicense200JSONResponse{Id: id}, err
}

func (h handlers) RetireSupplierLicense(ctx context.Context, r purchaseapi.RetireSupplierLicenseRequestObject) (purchaseapi.RetireSupplierLicenseResponseObject, error) {
	return purchaseapi.RetireSupplierLicense204Response{}, h.s.retireLicense(ctx, org.CallerOf(ctx).Actor, r.Id, r.License)
}

func (h handlers) ListGoodsReceipts(ctx context.Context, r purchaseapi.ListGoodsReceiptsRequestObject) (purchaseapi.ListGoodsReceiptsResponseObject, error) {
	page, err := h.s.goodsReceipts(ctx, org.CallerOf(ctx).Actor, r.Params)
	return purchaseapi.ListGoodsReceipts200JSONResponse(page), err
}

func (h handlers) GetGoodsReceipt(ctx context.Context, r purchaseapi.GetGoodsReceiptRequestObject) (purchaseapi.GetGoodsReceiptResponseObject, error) {
	who := org.CallerOf(ctx)
	one, err := h.s.goodsReceipt(ctx, receiver{who.Actor, who.May(org.ViewCost), who.May(org.PriceOnReceipt)}, r.Id)
	return purchaseapi.GetGoodsReceipt200JSONResponse(one), err
}

func (h handlers) StartGoodsReceipt(ctx context.Context, r purchaseapi.StartGoodsReceiptRequestObject) (purchaseapi.StartGoodsReceiptResponseObject, error) {
	started, err := h.s.startReceipt(ctx, org.CallerOf(ctx).Actor, r.Params.IdempotencyKey, r.Body.Details)
	return purchaseapi.StartGoodsReceipt200JSONResponse(started), err
}

func (h handlers) ChangeGoodsReceipt(ctx context.Context, r purchaseapi.ChangeGoodsReceiptRequestObject) (purchaseapi.ChangeGoodsReceiptResponseObject, error) {
	state, err := h.s.changeReceipt(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.Version, r.Body.Details)
	return purchaseapi.ChangeGoodsReceipt200JSONResponse(state), err
}

func (h handlers) DiscardGoodsReceipt(ctx context.Context, r purchaseapi.DiscardGoodsReceiptRequestObject) (purchaseapi.DiscardGoodsReceiptResponseObject, error) {
	return purchaseapi.DiscardGoodsReceipt204Response{}, h.s.discardReceipt(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.Version)
}

func (h handlers) ConfirmGoodsReceipt(ctx context.Context, r purchaseapi.ConfirmGoodsReceiptRequestObject) (purchaseapi.ConfirmGoodsReceiptResponseObject, error) {
	done, err := h.s.confirmReceipt(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
	return purchaseapi.ConfirmGoodsReceipt200JSONResponse(done), err
}

func (h handlers) PreviewGoodsReceiptVoid(ctx context.Context, r purchaseapi.PreviewGoodsReceiptVoidRequestObject) (purchaseapi.PreviewGoodsReceiptVoidResponseObject, error) {
	out, err := h.s.voidPreview(ctx, org.CallerOf(ctx).Actor, r.Id)
	return purchaseapi.PreviewGoodsReceiptVoid200JSONResponse(out), err
}

func (h handlers) VoidGoodsReceipt(ctx context.Context, r purchaseapi.VoidGoodsReceiptRequestObject) (purchaseapi.VoidGoodsReceiptResponseObject, error) {
	out, short, err := h.s.voidReceipt(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.Reason)
	if errors.Is(err, errGoodsGone) { // a problem never says what somebody typed, such as a lot number
		return purchaseapi.VoidGoodsReceipt409JSONResponse{Code: errGoodsGone.Code, Message: errGoodsGone.Message, Short: short}, nil
	}
	return purchaseapi.VoidGoodsReceipt200JSONResponse(out), err
}

func (h handlers) AcceptGoodsReceiptLine(ctx context.Context, r purchaseapi.AcceptGoodsReceiptLineRequestObject) (purchaseapi.AcceptGoodsReceiptLineResponseObject, error) {
	state, err := h.s.acceptLine(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
	return purchaseapi.AcceptGoodsReceiptLine200JSONResponse(state), err
}

func (h handlers) ListPriceProposals(ctx context.Context, r purchaseapi.ListPriceProposalsRequestObject) (purchaseapi.ListPriceProposalsResponseObject, error) {
	page, err := h.s.proposals(ctx, org.CallerOf(ctx).Actor, r.Params.Before)
	return purchaseapi.ListPriceProposals200JSONResponse(page), err
}

func (h handlers) DecidePriceProposal(ctx context.Context, r purchaseapi.DecidePriceProposalRequestObject) (purchaseapi.DecidePriceProposalResponseObject, error) {
	return purchaseapi.DecidePriceProposal204Response{}, h.s.decide(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}

func (h handlers) FillSoldFromGoodsReceipt(ctx context.Context, r purchaseapi.FillSoldFromGoodsReceiptRequestObject) (purchaseapi.FillSoldFromGoodsReceiptResponseObject, error) {
	out, err := h.s.fillSold(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.IdempotencyKey, r.Body.StaffId)
	return purchaseapi.FillSoldFromGoodsReceipt200JSONResponse(out), err
}

func (h handlers) CorrectGoodsReceipt(ctx context.Context, r purchaseapi.CorrectGoodsReceiptRequestObject) (purchaseapi.CorrectGoodsReceiptResponseObject, error) {
	out, short, err := h.s.correctReceipt(ctx, org.CallerOf(ctx).Actor, r.Id, r.Params.IdempotencyKey, r.Body.Reason)
	if errors.Is(err, errGoodsGone) {
		return purchaseapi.CorrectGoodsReceipt409JSONResponse{Code: errGoodsGone.Code, Message: errGoodsGone.Message, Short: short}, nil
	}
	return purchaseapi.CorrectGoodsReceipt200JSONResponse(out), err
}
