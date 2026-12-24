package ops

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/ops/internal/opsapi"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	opsapi.RegisterHandlers(r, opsapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) GetHealth(ctx context.Context, _ opsapi.GetHealthRequestObject) (opsapi.GetHealthResponseObject, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	v, err := h.s.Health(ctx)
	if err != nil {
		slog.ErrorContext(ctx, "health: database does not answer", "error", err)
		return opsapi.GetHealthdefaultJSONResponse{
			StatusCode: http.StatusServiceUnavailable,
			Body:       opsapi.Problem{Code: "database_unavailable", Message: "ติดต่อฐานข้อมูลไม่ได้"},
		}, nil
	}
	return opsapi.GetHealth200JSONResponse{Version: v.Version, DatabaseVersion: v.DatabaseVersion}, nil
}
