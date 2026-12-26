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
	why := p.cannotSell()
	return catalogapi.GetProduct200JSONResponse{Id: r.Id, Version: p.version, Details: p.details, CanSell: len(why) == 0, CannotSellBecause: why,
		NeedsPharmacist: p.needsPharmacist(), CheckedAt: p.checkedAt}, nil
}

func (h handlers) ChangeProduct(ctx context.Context, r catalogapi.ChangeProductRequestObject) (catalogapi.ChangeProductResponseObject, error) {
	who := org.CallerOf(ctx)
	if r.Body.Confirm && !who.May(org.Classify) {
		return nil, errPharmacistOnly
	}
	return catalogapi.ChangeProduct204Response{}, h.s.changeProduct(ctx, who.Actor, r.Id, r.Body.Version, r.Body.Confirm, r.Body.Details)
}
