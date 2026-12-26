package report

import (
	"context"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/report/internal/reportapi"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	reportapi.RegisterHandlers(r, reportapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) ListPending(ctx context.Context, _ reportapi.ListPendingRequestObject) (reportapi.ListPendingResponseObject, error) {
	return reportapi.ListPending200JSONResponse(h.s.pending(ctx, org.CallerOf(ctx))), nil
}
