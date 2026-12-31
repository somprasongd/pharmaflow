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

func (h handlers) ListLabelPhrases(ctx context.Context, _ labelapi.ListLabelPhrasesRequestObject) (labelapi.ListLabelPhrasesResponseObject, error) {
	all, err := h.s.phrases(ctx, org.CallerOf(ctx).Actor)
	return labelapi.ListLabelPhrases200JSONResponse(all), err
}

func (h handlers) AddLabelWarning(ctx context.Context, r labelapi.AddLabelWarningRequestObject) (labelapi.AddLabelWarningResponseObject, error) {
	its, err := h.s.addWarning(ctx, org.CallerOf(ctx).Actor, r.Body.Text)
	return labelapi.AddLabelWarning200JSONResponse(its), err
}

func (h handlers) RetireLabelWarning(ctx context.Context, r labelapi.RetireLabelWarningRequestObject) (labelapi.RetireLabelWarningResponseObject, error) {
	return labelapi.RetireLabelWarning204Response{}, h.s.retireWarning(ctx, org.CallerOf(ctx).Actor, r.Id)
}

func (h handlers) ChooseProductLabel(ctx context.Context, r labelapi.ChooseProductLabelRequestObject) (labelapi.ChooseProductLabelResponseObject, error) {
	return labelapi.ChooseProductLabel204Response{}, h.s.choose(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}

func (h handlers) WriteOwnLabel(ctx context.Context, r labelapi.WriteOwnLabelRequestObject) (labelapi.WriteOwnLabelResponseObject, error) {
	who := org.CallerOf(ctx)
	return labelapi.WriteOwnLabel204Response{}, h.s.write(ctx, who.Actor, who.May(org.Classify), r.Id, *r.Body)
}

func (h handlers) DecideOwnLabel(ctx context.Context, r labelapi.DecideOwnLabelRequestObject) (labelapi.DecideOwnLabelResponseObject, error) {
	return labelapi.DecideOwnLabel204Response{}, h.s.decide(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}
