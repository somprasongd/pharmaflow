package customer

import (
	"context"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	customerapi.RegisterHandlers(r, customerapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) AddCustomer(ctx context.Context, r customerapi.AddCustomerRequestObject) (customerapi.AddCustomerResponseObject, error) {
	return customerapi.AddCustomer204Response{}, h.s.add(ctx, org.CallerOf(ctx).Actor, *r.Body)
}

func (h handlers) ChangeCustomer(ctx context.Context, r customerapi.ChangeCustomerRequestObject) (customerapi.ChangeCustomerResponseObject, error) {
	return customerapi.ChangeCustomer204Response{}, h.s.change(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true}, *r.Body)
}

func (h handlers) FindCustomers(ctx context.Context, r customerapi.FindCustomersRequestObject) (customerapi.FindCustomersResponseObject, error) {
	found, err := h.s.find(ctx, org.CallerOf(ctx).Actor, r.Body.Q)
	return customerapi.FindCustomers200JSONResponse(found), err
}

func (h handlers) OpenCustomer(ctx context.Context, r customerapi.OpenCustomerRequestObject) (customerapi.OpenCustomerResponseObject, error) {
	one, err := h.s.open(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true})
	return customerapi.OpenCustomer200JSONResponse(one), err
}
