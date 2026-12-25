package org

import (
	"context"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	orgapi.RegisterHandlers(r, orgapi.NewStrictHandler(handlers{s}, nil))
}

func (h handlers) ListRights(context.Context, orgapi.ListRightsRequestObject) (orgapi.ListRightsResponseObject, error) {
	out := orgapi.ListRights200JSONResponse{}
	for _, l := range table {
		for _, r := range l.rights {
			info := orgapi.RightInfo{Id: string(r.id), Name: known[r.id].name, Licensed: r.limits&Licensed != 0}
			for _, role := range r.roles {
				info.Roles = append(info.Roles, orgapi.Role(role))
			}
			out = append(out, info)
		}
	}
	return out, nil
}

func (h handlers) ListStaff(ctx context.Context, _ orgapi.ListStaffRequestObject) (orgapi.ListStaffResponseObject, error) {
	who := CallerOf(ctx).Actor
	all, err := h.s.listStaff(ctx, who)
	if err != nil {
		return nil, err
	}
	out := orgapi.ListStaff200JSONResponse{}
	for _, one := range all {
		person := orgapi.StaffInput{Name: one.name, LicenseNo: one.licenseNo, SalesScope: orgapi.SalesScope(one.salesScope),
			Roles: []orgapi.StaffRole{}, Changes: []orgapi.RightChange{}}
		for _, r := range one.roles {
			person.Roles = append(person.Roles, orgapi.StaffRole{Role: orgapi.Role(r.role), ValidUntil: r.validUntil})
		}
		for _, c := range one.changes {
			person.Changes = append(person.Changes, orgapi.RightChange{Right: string(c.right), Allowed: c.allowed})
		}
		out = append(out, orgapi.Staff{Id: one.id, Version: one.version, Active: one.active, IsYou: one.id == who.Staff, IsElsewhere: !one.mine, Person: person})
	}
	return out, nil
}

func formOf(in orgapi.StaffInput) staffForm {
	f := staffForm{name: in.Name, licenseNo: in.LicenseNo, salesScope: string(in.SalesScope)}
	for _, r := range in.Roles {
		f.roles = append(f.roles, staffRole{Role(r.Role), r.ValidUntil})
	}
	for _, c := range in.Changes {
		f.changes = append(f.changes, rightChange{Right(c.Right), c.Allowed})
	}
	return f
}

func (h handlers) AddStaff(ctx context.Context, r orgapi.AddStaffRequestObject) (orgapi.AddStaffResponseObject, error) {
	id, err := h.s.addStaff(ctx, CallerOf(ctx).Actor, formOf(*r.Body))
	if err != nil {
		return nil, err
	}
	return orgapi.AddStaff201JSONResponse{Id: id}, nil
}

func (h handlers) ChangeStaff(ctx context.Context, r orgapi.ChangeStaffRequestObject) (orgapi.ChangeStaffResponseObject, error) {
	return orgapi.ChangeStaff204Response{}, h.s.changeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, formOf(r.Body.Person))
}

func (h handlers) DeactivateStaff(ctx context.Context, r orgapi.DeactivateStaffRequestObject) (orgapi.DeactivateStaffResponseObject, error) {
	return orgapi.DeactivateStaff204Response{}, h.s.closeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, false)
}

func (h handlers) ReactivateStaff(ctx context.Context, r orgapi.ReactivateStaffRequestObject) (orgapi.ReactivateStaffResponseObject, error) {
	return orgapi.ReactivateStaff204Response{}, h.s.closeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, true)
}
