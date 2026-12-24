package ops

import (
	"context"
	"net/http"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/ops/internal/opsapi"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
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
		log.Error(ctx, "health: database does not answer", log.Err(err))
		return opsapi.GetHealthdefaultJSONResponse{
			StatusCode: http.StatusServiceUnavailable,
			Body:       opsapi.Problem{Code: "database_unavailable", Message: "ติดต่อฐานข้อมูลไม่ได้"},
		}, nil
	}
	return opsapi.GetHealth200JSONResponse{Version: v.Version, DatabaseVersion: v.DatabaseVersion}, nil
}
