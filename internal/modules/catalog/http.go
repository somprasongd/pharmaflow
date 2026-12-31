package catalog

import (
	"context"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errPharmacistOnly = problem.New(problem.Forbidden, "pharmacist_only", "ยืนยันชนิด ประเภทยา และตัวยาได้เฉพาะเภสัชกรที่มีเลขใบประกอบ")

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	catalogapi.RegisterHandlers(r, catalogapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) AddProduct(ctx context.Context, r catalogapi.AddProductRequestObject) (catalogapi.AddProductResponseObject, error) {
	who := org.CallerOf(ctx)
	if r.Body.Confirm && !who.May(org.Classify) {
		return nil, errPharmacistOnly
	}
	id, err := h.s.addProduct(ctx, who.Actor, r.Body.Confirm, r.Body.Details)
	if err != nil {
		return nil, err
	}
	return catalogapi.AddProduct201JSONResponse{Id: id}, nil
}

func (h handlers) GetProduct(ctx context.Context, r catalogapi.GetProductRequestObject) (catalogapi.GetProductResponseObject, error) {
	p, err := h.s.product(ctx, org.CallerOf(ctx).Actor, r.Id)
	if err != nil {
		return nil, err
	}
	return catalogapi.GetProduct200JSONResponse{Id: r.Id, Version: p.version, Details: p.details, CanSell: len(p.cannotSell) == 0, CannotSellBecause: p.cannotSell,
		NeedsPharmacist: p.needsPharmacist(), CheckedAt: p.checkedAt, CheckedBy: p.checkedBy, ConditionText: p.condition, ClassConflict: p.conflict, PictureId: p.picture, PictureToCheck: p.pictureToCheck, FromTill: p.fromTill, MergedInto: p.mergedInto, Shop: p.shop}, nil
}

func (h handlers) ChangeProduct(ctx context.Context, r catalogapi.ChangeProductRequestObject) (catalogapi.ChangeProductResponseObject, error) {
	who := org.CallerOf(ctx)
	if r.Body.Confirm && !who.May(org.Classify) {
		return nil, errPharmacistOnly
	}
	return catalogapi.ChangeProduct204Response{}, h.s.changeProduct(ctx, who.Actor, r.Id, r.Body.Version, r.Body.Confirm, r.Body.Details)
}

func (h handlers) RemoveProductPicture(ctx context.Context, r catalogapi.RemoveProductPictureRequestObject) (catalogapi.RemoveProductPictureResponseObject, error) {
	return catalogapi.RemoveProductPicture204Response{}, h.s.removePicture(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.PictureId)
}

func (h handlers) KeepProductPicture(ctx context.Context, r catalogapi.KeepProductPictureRequestObject) (catalogapi.KeepProductPictureResponseObject, error) {
	return catalogapi.KeepProductPicture204Response{}, h.s.keepPicture(ctx, org.CallerOf(ctx).Actor, r.Id, r.Body.PictureId, r.Body.Version)
}

func (h handlers) ListWaitingPictures(ctx context.Context, r catalogapi.ListWaitingPicturesRequestObject) (catalogapi.ListWaitingPicturesResponseObject, error) {
	page, err := h.s.waitingPictures(ctx, org.CallerOf(ctx).Actor, r.Params.After)
	return catalogapi.ListWaitingPictures200JSONResponse(page), err
}

func (h handlers) ListSentPictures(ctx context.Context, r catalogapi.ListSentPicturesRequestObject) (catalogapi.ListSentPicturesResponseObject, error) {
	page, err := h.s.sentPictures(ctx, org.CallerOf(ctx).Actor, r.Params)
	return catalogapi.ListSentPictures200JSONResponse(page), err
}

func (h handlers) DecideProductPicture(ctx context.Context, r catalogapi.DecideProductPictureRequestObject) (catalogapi.DecideProductPictureResponseObject, error) {
	return catalogapi.DecideProductPicture204Response{}, h.s.decidePicture(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}

func (h handlers) ListProducts(ctx context.Context, r catalogapi.ListProductsRequestObject) (catalogapi.ListProductsResponseObject, error) {
	page, err := h.s.products(ctx, org.CallerOf(ctx).Actor, r.Params)
	return catalogapi.ListProducts200JSONResponse(page), err
}

func (h handlers) ListProductsToReceive(ctx context.Context, r catalogapi.ListProductsToReceiveRequestObject) (catalogapi.ListProductsToReceiveResponseObject, error) {
	products, err := h.s.toReceive(ctx, org.CallerOf(ctx).Actor, r.Params.Ids)
	return catalogapi.ListProductsToReceive200JSONResponse{Products: products}, err
}

func (h handlers) SaveProductInShop(ctx context.Context, r catalogapi.SaveProductInShopRequestObject) (catalogapi.SaveProductInShopResponseObject, error) {
	return catalogapi.SaveProductInShop204Response{}, h.s.saveInShop(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}

func (h handlers) SuspendProduct(ctx context.Context, r catalogapi.SuspendProductRequestObject) (catalogapi.SuspendProductResponseObject, error) {
	return catalogapi.SuspendProduct204Response{}, h.s.suspend(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}

func (h handlers) ListProductChoices(ctx context.Context, _ catalogapi.ListProductChoicesRequestObject) (catalogapi.ListProductChoicesResponseObject, error) {
	all, err := h.s.choices(ctx, org.CallerOf(ctx).Actor)
	return catalogapi.ListProductChoices200JSONResponse(all), err
}

func (h handlers) FindIngredients(ctx context.Context, r catalogapi.FindIngredientsRequestObject) (catalogapi.FindIngredientsResponseObject, error) {
	found, err := h.s.findIngredients(ctx, org.CallerOf(ctx).Actor, r.Params.Q)
	return catalogapi.FindIngredients200JSONResponse(found), err
}
