package org

import (
	"context"
	"errors"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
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
		roles, changes := []orgapi.StaffRole{}, []orgapi.RightChange{}
		for _, r := range one.roles {
			roles = append(roles, orgapi.StaffRole{Role: orgapi.Role(r.role), ValidUntil: r.validUntil})
		}
		for _, c := range one.changes {
			changes = append(changes, orgapi.RightChange{Right: string(c.right), Allowed: c.allowed})
		}
		staff := orgapi.Staff{Id: one.id, Version: one.version, IsYou: one.id == who.Staff}
		if one.left {
			staff.Left = &orgapi.StaffLeft{Name: one.name, Roles: roles, Changes: changes}
		} else {
			staff.Now = &orgapi.StaffNow{Active: one.active, IsElsewhere: !one.mine, Person: orgapi.StaffInput{Name: one.name,
				LicenseNo: one.licenseNo, SalesScope: orgapi.SalesScope(one.salesScope), Roles: roles, Changes: changes}}
		}
		out = append(out, staff)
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
	err := h.s.changeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, formOf(r.Body.Person))
	if p, ok := errors.AsType[*problem.Problem](err); ok && len(p.Fields) > 0 {
		inside := *p
		inside.Fields = nil
		for _, f := range p.Fields { // the form is one part of this request
			inside.Fields = append(inside.Fields, problem.Field{Name: "person." + f.Name, Message: f.Message})
		}
		err = &inside
	}
	return orgapi.ChangeStaff204Response{}, err
}

func (h handlers) DeactivateStaff(ctx context.Context, r orgapi.DeactivateStaffRequestObject) (orgapi.DeactivateStaffResponseObject, error) {
	return orgapi.DeactivateStaff204Response{}, h.s.closeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, false)
}

func (h handlers) ReactivateStaff(ctx context.Context, r orgapi.ReactivateStaffRequestObject) (orgapi.ReactivateStaffResponseObject, error) {
	return orgapi.ReactivateStaff204Response{}, h.s.closeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, true)
}
