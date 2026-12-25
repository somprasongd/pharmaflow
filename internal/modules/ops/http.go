package ops

import (
	"context"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/ops/internal/opsapi"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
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
		return nil, problem.New(problem.Unavailable, "database_unavailable", "ติดต่อฐานข้อมูลไม่ได้")
	}
	return opsapi.GetHealth200JSONResponse{Version: v.Version, DatabaseVersion: v.DatabaseVersion}, nil
}
