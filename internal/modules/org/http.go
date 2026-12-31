package org

import (
	"context"
	"errors"

	"github.com/gofiber/fiber/v3"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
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

var errOfRevoked = problem.New(problem.SignedOut, "device_revoked", "เครื่องนี้ถูกเพิกถอนแล้ว บิลที่ยังไม่ได้ส่งอยู่ในเครื่องนี้เท่านั้น อย่าล้างข้อมูลของเครื่อง และแจ้งเจ้าของร้าน")

// Revoked is an error when a request that is not SignedIn comes from a device that was revoked.
func (s *Service) Revoked(c fiber.Ctx) error {
	return s.db.Unscoped(c.Context(), "sign-in", func(ctx context.Context, tx *db.Tx) error {
		if is, err := orgdb.New(tx).IsRevoked(ctx, digest(c.Cookies(cookie))); err != nil || !is {
			return err
		}
		return errOfRevoked
	})
}

// MustNotBeRevoked is the same error for the device of a transaction, for a module that let a request wait.
func MustNotBeRevoked(ctx context.Context, r db.Reader) error {
	_, err := orgdb.New(r).ReadDevice(ctx, r.Actor().Device)
	if db.NoRow(err) {
		return errOfRevoked
	}
	return err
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

func (h handlers) GetFirstShop(ctx context.Context, _ orgapi.GetFirstShopRequestObject) (orgapi.GetFirstShopResponseObject, error) {
	is, err := h.s.isShopNeeded(ctx)
	if err != nil {
		return nil, err
	}
	return orgapi.GetFirstShop200JSONResponse{IsNeeded: is}, nil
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
	out := orgapi.GetLockScreen200JSONResponse{Shop: l.shop, Device: l.device, Theme: l.theme, ColorMode: orgapi.ColorMode(l.mode), People: []orgapi.PersonToUnlock{}}
	for _, p := range l.people {
		out.People = append(out.People, orgapi.PersonToUnlock{Id: p.ID, Name: p.Name})
	}
	return out, nil
}

// ListDevices says nothing about how a browser is known, or from where it asks.
func (h handlers) ListDevices(ctx context.Context, _ orgapi.ListDevicesRequestObject) (orgapi.ListDevicesResponseObject, error) {
	who := CallerOf(ctx).Actor
	all, err := h.s.devices(ctx, who)
	if err != nil {
		return nil, err
	}
	out := orgapi.ListDevices200JSONResponse{}
	for _, d := range all {
		one := orgapi.Device{Id: d.ID, Code: d.Code, Name: d.Name, Version: d.Version, IsThis: d.ID == who.Device, SignedIn: d.SignedIn}
		if d.SeenAt.Valid {
			one.LastSeenAt = &d.SeenAt.Time
		}
		if d.RevokedAt.Valid {
			one.Revoked = &orgapi.DeviceRevoked{At: d.RevokedAt.Time, By: d.RevokedBy, Reason: d.RevokedReason}
		}
		out = append(out, one)
	}
	return out, nil
}

// GetSettings gives everybody what the page needs to look right, and the settings of the shop to whoever may change them.
func (h handlers) GetSettings(ctx context.Context, _ orgapi.GetSettingsRequestObject) (orgapi.GetSettingsResponseObject, error) {
	who := CallerOf(ctx)
	all, mode, err := h.s.settings(ctx, who.Actor)
	if err != nil {
		return nil, err
	}
	out := orgapi.GetSettings200JSONResponse{ColorMode: orgapi.ColorModeSetting{Value: orgapi.ColorMode(mode.Value), IsSet: mode.IsSet, Version: mode.Version}}
	shop := []orgapi.ShopSetting{}
	for _, one := range all {
		if one.Key == themeKey {
			out.Theme = one.Value
		}
		shop = append(shop, orgapi.ShopSetting{Key: one.Key, Value: one.Value, IsSet: one.IsSet, Version: one.Version})
	}
	if who.May(ManageShop) {
		out.Shop = &shop
	}
	return out, nil
}

func (h handlers) ListUnconfirmed(ctx context.Context, _ orgapi.ListUnconfirmedRequestObject) (orgapi.ListUnconfirmedResponseObject, error) {
	var all []topicState
	if err := h.s.db.Read(ctx, CallerOf(ctx).Actor, func(ctx context.Context, r db.Reader) (err error) {
		all, err = readTopics(ctx, r)
		return err
	}); err != nil {
		return nil, err
	}
	out := orgapi.ListUnconfirmed200JSONResponse{}
	for i, about := range topics {
		now := all[i]
		one := orgapi.UnconfirmedTopic{Key: now.Key, Title: about.title, WhileClosed: about.closed, Careful: about.careful, Unknown: about.unknown, Ask: about.ask,
			Sources: about.sources, NeedsPharmacist: about.clinical, IsOpen: now.Enabled, Answers: now.answers, Version: now.Version}
		if now.SwitchedAt.Valid {
			one.LastChange = &orgapi.UnconfirmedSwitch{By: now.SwitchedBy, At: now.SwitchedAt.Time, Reason: orNil(now.Reason)}
		}
		if now.Answer != "" {
			last := orgapi.UnconfirmedAnswerKind(now.Answer)
			one.LastAnswer = &last
		}
		one.IsConfirmed, one.Missing = confirms(one.Answers)
		out = append(out, one)
	}
	return out, nil
}

// orNil makes nil of a text that the database does not have.
func orNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func approverOf(in *orgapi.Unlock) *approver {
	if in == nil {
		return nil
	}
	return &approver{in.StaffId, in.Pin}
}

func (h handlers) OpenUnconfirmed(ctx context.Context, r orgapi.OpenUnconfirmedRequestObject) (orgapi.OpenUnconfirmedResponseObject, error) {
	b := r.Body
	return orgapi.OpenUnconfirmed204Response{}, h.s.openTopic(ctx, CallerOf(ctx).Session, Topic(b.Key), b.Reason, b.Version, approverOf(b.Pharmacist))
}

func (h handlers) CloseUnconfirmed(ctx context.Context, r orgapi.CloseUnconfirmedRequestObject) (orgapi.CloseUnconfirmedResponseObject, error) {
	return orgapi.CloseUnconfirmed204Response{}, h.s.closeTopic(ctx, CallerOf(ctx).Session, Topic(r.Body.Key))
}

func (h handlers) AnswerUnconfirmed(ctx context.Context, r orgapi.AnswerUnconfirmedRequestObject) (orgapi.AnswerUnconfirmedResponseObject, error) {
	b := r.Body
	return orgapi.AnswerUnconfirmed204Response{}, h.s.answerTopic(ctx, CallerOf(ctx).Session, Topic(b.Key), topicAnswer{answer: string(b.Answer), by: b.AnsweredBy, on: b.AnsweredOn, message: b.Message}, b.Condition, b.LetterNo, b.Version, approverOf(b.Pharmacist))
}

func (h handlers) ListTrace(ctx context.Context, r orgapi.ListTraceRequestObject) (orgapi.ListTraceResponseObject, error) {
	page, err := h.s.trace(ctx, CallerOf(ctx).Actor, r.Params)
	return orgapi.ListTrace200JSONResponse(page), err
}

func (h handlers) RenameDevice(ctx context.Context, r orgapi.RenameDeviceRequestObject) (orgapi.RenameDeviceResponseObject, error) {
	return orgapi.RenameDevice204Response{}, h.s.renameDevice(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, r.Body.Name)
}

func (h handlers) RevokeDevice(ctx context.Context, r orgapi.RevokeDeviceRequestObject) (orgapi.RevokeDeviceResponseObject, error) {
	people, err := h.s.revokeDevice(ctx, CallerOf(ctx).Session, tokenOf(ctx), r.Id, r.Body.Reason, r.Body.Login, r.Body.Password)
	if err != nil {
		return nil, err
	}
	out := orgapi.RevokeDevice200JSONResponse{ChangePin: []orgapi.PersonToUnlock{}}
	for _, p := range people {
		out.ChangePin = append(out.ChangePin, orgapi.PersonToUnlock{Id: p.ID, Name: p.Name})
	}
	return out, nil
}

func (h handlers) ChangeSetting(ctx context.Context, r orgapi.ChangeSettingRequestObject) (orgapi.ChangeSettingResponseObject, error) {
	return orgapi.ChangeSetting204Response{}, h.s.changeSetting(ctx, CallerOf(ctx).Actor, r.Body.Key, r.Body.Value, r.Body.Version)
}

func (h handlers) ChangeColorMode(ctx context.Context, r orgapi.ChangeColorModeRequestObject) (orgapi.ChangeColorModeResponseObject, error) {
	return orgapi.ChangeColorMode204Response{}, h.s.changeColorMode(ctx, CallerOf(ctx).Actor, string(r.Body.Value), r.Body.Version)
}

func (h handlers) UnlockDevice(ctx context.Context, r orgapi.UnlockDeviceRequestObject) (orgapi.UnlockDeviceResponseObject, error) {
	return signedIn{tokenOf(ctx)}, h.s.unlock(ctx, CallerOf(ctx).Session, r.Body.StaffId, r.Body.Pin)
}

// SignOutDevice leaves the cookie: its session has ended, so it opens nothing, and the browser is still known by it when
// the owner signs in again (proveOwner).
func (h handlers) SignOutDevice(ctx context.Context, r orgapi.SignOutDeviceRequestObject) (orgapi.SignOutDeviceResponseObject, error) {
	return orgapi.SignOutDevice204Response{}, h.s.signOut(ctx, CallerOf(ctx).Session, tokenOf(ctx), r.Body.Login, r.Body.Password)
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
	bills := orgapi.All
	if who.OwnBillsOnly {
		bills = orgapi.Own
	}
	out := orgapi.GetMe200JSONResponse{Id: who.Staff, Name: m.name, Roles: []orgapi.Role{}, Rights: []string{}, ShopId: who.Shop, Shop: m.shop, Device: m.device.Name, DeviceCode: m.device.Code, IdleSeconds: m.idleSeconds, Theme: m.theme, ColorMode: orgapi.ColorMode(m.mode), SalesScope: &bills}
	for _, r := range m.roles {
		out.Roles = append(out.Roles, orgapi.Role(r))
	}
	for _, r := range m.rights {
		out.Rights = append(out.Rights, string(r))
	}
	return out, nil
}

func (h handlers) GetOfflineUnlock(ctx context.Context, _ orgapi.GetOfflineUnlockRequestObject) (orgapi.GetOfflineUnlockResponseObject, error) {
	who := CallerOf(ctx).Actor
	o, err := h.s.offline(ctx, who)
	if err != nil {
		return nil, err
	}
	return orgapi.GetOfflineUnlock200JSONResponse(o.answer(who.Device)), nil
}

func (h handlers) SendDeviceEvents(ctx context.Context, r orgapi.SendDeviceEventsRequestObject) (orgapi.SendDeviceEventsResponseObject, error) {
	all, err := h.s.takeEvents(ctx, CallerOf(ctx).Session, r.Body.Events)
	return orgapi.SendDeviceEvents200JSONResponse{Results: all}, err
}

func (h handlers) ChangeMyPin(ctx context.Context, r orgapi.ChangeMyPinRequestObject) (orgapi.ChangeMyPinResponseObject, error) {
	return orgapi.ChangeMyPin204Response{}, h.s.changePIN(ctx, CallerOf(ctx).Session, r.Body.Pin, r.Body.NewPin)
}

func (h handlers) ChangeOwnerPassword(ctx context.Context, r orgapi.ChangeOwnerPasswordRequestObject) (orgapi.ChangeOwnerPasswordResponseObject, error) {
	return orgapi.ChangeOwnerPassword204Response{}, h.s.changePassword(ctx, CallerOf(ctx).Session, tokenOf(ctx), r.Body.Login, r.Body.Password, r.Body.NewPassword)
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
	return orgapi.ChangeStaff204Response{}, inside("person", h.s.changeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, formOf(r.Body.Person)))
}

// inside names the fields that are wrong for a form that is one part of the request.
func inside(part string, err error) error {
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok || len(p.Fields) == 0 {
		return err
	}
	named := *p
	named.Fields = nil
	for _, f := range p.Fields {
		named.Fields = append(named.Fields, problem.Field{Name: part + "." + f.Name, Message: f.Message})
	}
	return &named
}

func (h handlers) DeactivateStaff(ctx context.Context, r orgapi.DeactivateStaffRequestObject) (orgapi.DeactivateStaffResponseObject, error) {
	return orgapi.DeactivateStaff204Response{}, h.s.closeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, false)
}

func (h handlers) ReactivateStaff(ctx context.Context, r orgapi.ReactivateStaffRequestObject) (orgapi.ReactivateStaffResponseObject, error) {
	return orgapi.ReactivateStaff204Response{}, h.s.closeStaff(ctx, CallerOf(ctx).Actor, r.Id, r.Body.Version, true)
}

// GetShop gives everybody what the shop prints, and the forms to whoever may manage it. The tax number of a person is
// the number of the ID card, so only who may change the legal entity gets it before the documents of the shop carry it.
func (h handlers) GetShop(ctx context.Context, _ orgapi.GetShopRequestObject) (orgapi.GetShopResponseObject, error) {
	who := CallerOf(ctx)
	d, err := h.s.shopDetails(ctx, who.Actor)
	if err != nil {
		return nil, err
	}
	a, e := d.shop, d.entity
	out := orgapi.GetShop200JSONResponse{Printed: orgapi.ShopPrinted{Name: a.Name, AddressShort: a.AddressShort, TaxAddress: a.TaxAddress, Phone: a.Phone,
		LicenseNo: a.LicenseNo, TaxBranch: a.TaxBranch, LegalName: e.Name, VatRegistered: e.VatRegistered, VatRate: e.VatRate, TaxId: printed(a, e).TaxID}}
	logo, err := h.s.logo(ctx, who.Actor)
	if err != nil {
		return nil, err
	}
	if logo != 0 {
		out.Printed.LogoId = &logo
	}
	if who.May(ManageShop) {
		out.Forms = &orgapi.ShopForms{OtherShops: d.otherShops,
			Shop: orgapi.ShopChange{Version: a.Version, Details: orgapi.ShopDetails{Name: a.Name, AddressShort: a.AddressShort, TaxAddress: a.TaxAddress,
				Province: a.Province, Phone: a.Phone, LicenseNo: a.LicenseNo, LicenseHours: a.LicenseHours, TaxBranch: a.TaxBranch}}}
		if d.mayEntity {
			out.Forms.LegalEntity = &orgapi.LegalEntityChange{Version: e.Version, Details: orgapi.LegalEntityDetails{Kind: e.Kind, Name: e.Name, TaxId: e.TaxID,
				VatRegistered: e.VatRegistered, VatRate: e.VatRate}}
		}
	}
	return out, nil
}

func (h handlers) ChangeShop(ctx context.Context, r orgapi.ChangeShopRequestObject) (orgapi.ChangeShopResponseObject, error) {
	in := r.Body.Details
	return orgapi.ChangeShop204Response{}, inside("details", h.s.changeShop(ctx, CallerOf(ctx).Actor, shopForm{Name: in.Name, AddressShort: in.AddressShort,
		TaxAddress: in.TaxAddress, Province: in.Province, Phone: in.Phone, LicenseNo: in.LicenseNo, LicenseHours: in.LicenseHours, TaxBranch: in.TaxBranch, Version: r.Body.Version}))
}

// RemoveShopLogo is here, and changing it is in internal/server, because a picture is no JSON.
func (h handlers) RemoveShopLogo(ctx context.Context, r orgapi.RemoveShopLogoRequestObject) (orgapi.RemoveShopLogoResponseObject, error) {
	return orgapi.RemoveShopLogo204Response{}, h.s.removeLogo(ctx, CallerOf(ctx).Actor, r.Body.LogoId)
}

func (h handlers) ChangeLegalEntity(ctx context.Context, r orgapi.ChangeLegalEntityRequestObject) (orgapi.ChangeLegalEntityResponseObject, error) {
	in := r.Body.Details
	return orgapi.ChangeLegalEntity204Response{}, inside("details", h.s.changeEntity(ctx, CallerOf(ctx).Actor, entityForm{Kind: in.Kind, Name: in.Name,
		TaxID: in.TaxId, VatRegistered: in.VatRegistered, VatRate: in.VatRate, Version: r.Body.Version}))
}
