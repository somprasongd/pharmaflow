package label

import (
	"context"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	labelapi.RegisterHandlers(r, labelapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) ListProductLabels(ctx context.Context, r labelapi.ListProductLabelsRequestObject) (labelapi.ListProductLabelsResponseObject, error) {
	all, err := h.s.ofProduct(ctx, org.CallerOf(ctx).Actor, r.Id)
	return labelapi.ListProductLabels200JSONResponse(all), err
}

func (h handlers) ChooseProductLabel(ctx context.Context, r labelapi.ChooseProductLabelRequestObject) (labelapi.ChooseProductLabelResponseObject, error) {
	return labelapi.ChooseProductLabel204Response{}, h.s.choose(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}
