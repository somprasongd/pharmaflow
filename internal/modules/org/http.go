package org

import (
	"context"
	"errors"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type handlers struct{ s *Service }

// Register adds this module's API to the server.
func (s *Service) Register(r fiber.Router) {
	orgapi.RegisterHandlers(r, orgapi.NewStrictHandler(handlers{s}, []orgapi.StrictMiddlewareFunc{withToken}))
}

// The cookie of a device. With this name a browser takes it only over HTTPS, or from its own machine, and keeps it to
// this one address: no other site can set or read it. Chromium takes it at http://127.0.0.1 too (tried 25 Dec 2026), so
// development has the same one.
const cookie = "__Host-pharmaflow"

type tokenKey struct{}

// withToken gives the cookie to the operations that need more of it than who is signed in.
func withToken(next orgapi.StrictHandlerFunc, _ string) orgapi.StrictHandlerFunc {
	return func(c fiber.Ctx, request any) (any, error) {
		c.SetContext(context.WithValue(c.Context(), tokenKey{}, c.Cookies(cookie)))
		return next(c, request)
	}
}

func tokenOf(ctx context.Context) string {
	token, _ := ctx.Value(tokenKey{}).(string)
	return token
}

// SignedIn reads which device sent a request, and who unlocked it. False: the device has to sign in.
func (s *Service) SignedIn(c fiber.Ctx) (Session, bool, error) {
	return s.find(c.Context(), c.Cookies(cookie))
}

type signedIn struct{ token string }

// VisitSignInDeviceResponse sets the cookie. It stays longer than the session can: the browser is known by it when it
// signs in again (proveOwner). 400 days is the most that browsers allow.
func (s signedIn) VisitSignInDeviceResponse(c fiber.Ctx) error {
	c.Cookie(&fiber.Cookie{Name: cookie, Value: s.token, Path: "/", Secure: true, HTTPOnly: true, SameSite: fiber.CookieSameSiteStrictMode, MaxAge: 400 * 24 * 60 * 60})
	return c.SendStatus(fiber.StatusNoContent)
}

// VisitUnlockDeviceResponse sets the same cookie again. A session ends after 30 days without this, so the cookie of one
// that lives never gets old.
func (s signedIn) VisitUnlockDeviceResponse(c fiber.Ctx) error { return s.VisitSignInDeviceResponse(c) }

type signedOut struct{}

// VisitSignOutDeviceResponse removes the cookie. A browser does that only for one with the same name, path and Secure.
func (signedOut) VisitSignOutDeviceResponse(c fiber.Ctx) error {
	c.Cookie(&fiber.Cookie{Name: cookie, Path: "/", Secure: true, HTTPOnly: true, SameSite: fiber.CookieSameSiteStrictMode, Expires: time.Unix(1, 0)})
	return c.SendStatus(fiber.StatusNoContent)
}

func (h handlers) SignInDevice(ctx context.Context, r orgapi.SignInDeviceRequestObject) (orgapi.SignInDeviceResponseObject, error) {
	b := r.Body
	token, choices, err := h.s.signIn(ctx, tokenOf(ctx), deviceForm{b.Login, b.Password, b.ShopId, b.DeviceId, b.NewDevice, b.TakeOver})
	if err != nil {
		return nil, err
	}
	if token != "" {
		return signedIn{token}, nil
	}
	out := orgapi.SignInDevice200JSONResponse{}
	for _, one := range choices {
		shop := orgapi.ShopToSignIn{Id: one.id, Name: one.name, Devices: []orgapi.DeviceToSignIn{}}
		for _, d := range one.devices {
			shop.Devices = append(shop.Devices, orgapi.DeviceToSignIn{Id: d.ID, Code: d.Code, Name: d.Name, InUse: d.InUse})
		}
		out = append(out, shop)
	}
	return out, nil
}

func (h handlers) GetLockScreen(ctx context.Context, _ orgapi.GetLockScreenRequestObject) (orgapi.GetLockScreenResponseObject, error) {
	l, err := h.s.lockScreen(ctx, CallerOf(ctx).Session)
	if err != nil {
		return nil, err
	}
	out := orgapi.GetLockScreen200JSONResponse{Shop: l.shop, Device: l.device, People: []orgapi.PersonToUnlock{}}
	for _, p := range l.people {
		out.People = append(out.People, orgapi.PersonToUnlock{Id: p.ID, Name: p.Name})
	}
	return out, nil
}

func (h handlers) UnlockDevice(ctx context.Context, r orgapi.UnlockDeviceRequestObject) (orgapi.UnlockDeviceResponseObject, error) {
	return signedIn{tokenOf(ctx)}, h.s.unlock(ctx, CallerOf(ctx).Session, r.Body.StaffId, r.Body.Pin)
}

func (h handlers) SignOutDevice(ctx context.Context, r orgapi.SignOutDeviceRequestObject) (orgapi.SignOutDeviceResponseObject, error) {
	return signedOut{}, h.s.signOut(ctx, CallerOf(ctx).Session, tokenOf(ctx), r.Body.Login, r.Body.Password)
}

func (h handlers) LockDevice(ctx context.Context, _ orgapi.LockDeviceRequestObject) (orgapi.LockDeviceResponseObject, error) {
	return orgapi.LockDevice204Response{}, h.s.lock(ctx, CallerOf(ctx).Session)
}

func (h handlers) StayActive(ctx context.Context, _ orgapi.StayActiveRequestObject) (orgapi.StayActiveResponseObject, error) {
	return orgapi.StayActive204Response{}, h.s.stayActive(ctx, CallerOf(ctx).Session)
}

func (h handlers) GetMe(ctx context.Context, _ orgapi.GetMeRequestObject) (orgapi.GetMeResponseObject, error) {
	who := CallerOf(ctx)
	m, err := h.s.me(ctx, who)
	if err != nil {
		return nil, err
	}
	out := orgapi.GetMe200JSONResponse{Id: who.Staff, Name: m.name, Roles: []orgapi.Role{}, Rights: []string{}, Shop: m.shop, Device: m.device.Name, DeviceCode: m.device.Code, IdleSeconds: m.idleSeconds}
	for _, r := range m.roles {
		out.Roles = append(out.Roles, orgapi.Role(r))
	}
	for _, r := range m.rights {
		out.Rights = append(out.Rights, string(r))
	}
	return out, nil
}

func (h handlers) ChangeMyPin(ctx context.Context, r orgapi.ChangeMyPinRequestObject) (orgapi.ChangeMyPinResponseObject, error) {
	return orgapi.ChangeMyPin204Response{}, h.s.changePIN(ctx, CallerOf(ctx).Actor, r.Body.Pin, r.Body.NewPin)
}

func (h handlers) SetPin(ctx context.Context, r orgapi.SetPinRequestObject) (orgapi.SetPinResponseObject, error) {
	return orgapi.SetPin204Response{}, h.s.setPINWithCode(ctx, CallerOf(ctx).Session, r.Id, r.Body.Code, r.Body.NewPin)
}

func (h handlers) IssuePinCode(ctx context.Context, r orgapi.IssuePinCodeRequestObject) (orgapi.IssuePinCodeResponseObject, error) {
	code, err := h.s.issueCode(ctx, CallerOf(ctx).Session, tokenOf(ctx), r.Id, r.Body.Login, r.Body.Password)
	if err != nil {
		return nil, err
	}
	return orgapi.IssuePinCode200JSONResponse{Code: code, Minutes: codeMinutes}, nil
}

func (h handlers) LiftPinPause(ctx context.Context, r orgapi.LiftPinPauseRequestObject) (orgapi.LiftPinPauseResponseObject, error) {
	return orgapi.LiftPinPause204Response{}, h.s.liftPause(ctx, CallerOf(ctx).Session, tokenOf(ctx), r.Id, r.Body.Login, r.Body.Password)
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
