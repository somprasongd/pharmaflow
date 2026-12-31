package cash

import (
	"context"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/cash/internal/cashapi"
	"github.com/somprasongd/pharmaflow/internal/modules/cash/internal/cashdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	cashapi.RegisterHandlers(r, cashapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) GetCutoffPlan(ctx context.Context, _ cashapi.GetCutoffPlanRequestObject) (cashapi.GetCutoffPlanResponseObject, error) {
	out := cashapi.GetCutoffPlan200JSONResponse{Times: []cashapi.CutoffTime{}}
	return &out, h.s.db.Read(ctx, org.CallerOf(ctx).Actor, func(ctx context.Context, r db.Reader) error {
		if err := org.StillMay(ctx, r, org.ManageShop); err != nil {
			return err
		}
		p, err := planOf(ctx, cashdb.New(r), r.Actor().Shop)
		out.Mode, out.CountMinutes, out.Version = cashapi.CutoffMode(p.mode), int32(p.countMinutes), p.version
		for _, t := range p.times {
			out.Times = append(out.Times, cashapi.CutoffTime{Minute: int32(t.Minute), Weekdays: t.Weekdays(), IsOn: t.isOn})
		}
		return err
	})
}

func (h handlers) SaveCutoffPlan(ctx context.Context, r cashapi.SaveCutoffPlanRequestObject) (cashapi.SaveCutoffPlanResponseObject, error) {
	return cashapi.SaveCutoffPlan204Response{}, h.s.save(ctx, org.CallerOf(ctx).Actor, *r.Body)
}
