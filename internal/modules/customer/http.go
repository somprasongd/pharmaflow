package customer

import (
	"context"
	"errors"

	"github.com/gofiber/fiber/v3"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
)

type handlers struct {
	s      *Service
	health healthReader
}

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	customerapi.RegisterHandlers(r, customerapi.NewStrictHandler(handlers{s, HealthOf}, nil))
}

func (h handlers) AddCustomer(ctx context.Context, r customerapi.AddCustomerRequestObject) (customerapi.AddCustomerResponseObject, error) {
	return customerapi.AddCustomer204Response{}, h.s.add(ctx, org.CallerOf(ctx).Actor, *r.Body)
}

func (h handlers) AddCustomersFromTill(ctx context.Context, r customerapi.AddCustomersFromTillRequestObject) (customerapi.AddCustomersFromTillResponseObject, error) {
	all, err := h.s.addFromTill(ctx, org.CallerOf(ctx).Actor, r.Body.Customers)
	return customerapi.AddCustomersFromTill200JSONResponse{Results: all}, err
}

func (h handlers) ChangeCustomer(ctx context.Context, r customerapi.ChangeCustomerRequestObject) (customerapi.ChangeCustomerResponseObject, error) {
	err := h.s.change(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true}, *r.Body)
	if it, isMerged := errors.AsType[mergedInto](err); isMerged {
		return customerapi.ChangeCustomer409JSONResponse{Code: errMerged.Code, Message: errMerged.Message, MainKey: &it.main}, nil
	}
	return customerapi.ChangeCustomer204Response{}, err
}

func (h handlers) FindCustomers(ctx context.Context, r customerapi.FindCustomersRequestObject) (customerapi.FindCustomersResponseObject, error) {
	found, err := h.s.find(ctx, org.CallerOf(ctx).Actor, r.Body.Q)
	return customerapi.FindCustomers200JSONResponse(found), err
}

func (h handlers) OpenCustomer(ctx context.Context, r customerapi.OpenCustomerRequestObject) (customerapi.OpenCustomerResponseObject, error) {
	one, err := h.s.open(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true})
	return customerapi.OpenCustomer200JSONResponse(one), err
}

func (h handlers) OpenCustomerHealth(ctx context.Context, r customerapi.OpenCustomerHealthRequestObject) (customerapi.OpenCustomerHealthResponseObject, error) {
	out, err := h.s.openHealth(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true}, r.Params.About, h.health)
	return customerapi.OpenCustomerHealth200JSONResponse(out), err
}

func (h handlers) MergeCustomer(ctx context.Context, r customerapi.MergeCustomerRequestObject) (customerapi.MergeCustomerResponseObject, error) {
	ask, err := h.s.merge(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true}, *r.Body)
	if ask.Code != "" {
		return customerapi.MergeCustomer409JSONResponse(ask), nil
	}
	return customerapi.MergeCustomer204Response{}, err
}

func (h handlers) SplitCustomer(ctx context.Context, r customerapi.SplitCustomerRequestObject) (customerapi.SplitCustomerResponseObject, error) {
	return customerapi.SplitCustomer204Response{}, h.s.split(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true}, r.Body.MergeId)
}

func (h handlers) ListAlikeCustomers(ctx context.Context, r customerapi.ListAlikeCustomersRequestObject) (customerapi.ListAlikeCustomersResponseObject, error) {
	out, err := h.s.alike(ctx, org.CallerOf(ctx).Actor, r.Params.After)
	return customerapi.ListAlikeCustomers200JSONResponse(out), err
}

func (h handlers) SayCustomersDiffer(ctx context.Context, r customerapi.SayCustomersDifferRequestObject) (customerapi.SayCustomersDifferResponseObject, error) {
	added, err := h.s.differ(ctx, org.CallerOf(ctx).Actor, r.Body.Customers)
	return customerapi.SayCustomersDiffer200JSONResponse{Answers: append([]int64{}, added...)}, err
}

func (h handlers) WithdrawDifferentCustomers(ctx context.Context, r customerapi.WithdrawDifferentCustomersRequestObject) (customerapi.WithdrawDifferentCustomersResponseObject, error) {
	n, err := h.s.withdraw(ctx, org.CallerOf(ctx).Actor, r.Body.Answers)
	return customerapi.WithdrawDifferentCustomers200JSONResponse{Withdrawn: n}, err
}

func (h handlers) ListCustomerDifferences(ctx context.Context, r customerapi.ListCustomerDifferencesRequestObject) (customerapi.ListCustomerDifferencesResponseObject, error) {
	out, err := h.s.differences(ctx, org.CallerOf(ctx).Actor, pgtype.UUID{Bytes: r.Key, Valid: true})
	return customerapi.ListCustomerDifferences200JSONResponse(out), err
}
