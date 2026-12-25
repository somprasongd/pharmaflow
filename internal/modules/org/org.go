// Package org looks after the shop itself: its staff, their roles and rights now; devices, settings, time
// clock and closing of periods later. It does not know who is signed in or how (SYS-03), and nothing about
// wages: that is payroll.
package org

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type Service struct{ db *db.DB }

func New(d *db.DB) *Service { return &Service{d} }

// Sentences say in Thai what each action in the audit log means, for the page that shows it.
var Sentences = map[string]string{
	staffAdded:       "เพิ่มพนักงาน",
	staffChanged:     "แก้ข้อมูล บทบาท หรือสิทธิ์ของพนักงาน",
	staffDeactivated: "ปิดการใช้งานพนักงาน",
	staffReactivated: "เปิดการใช้งานพนักงานอีกครั้ง",
}

const (
	staffAdded       = "staff.added"
	staffChanged     = "staff.changed"
	staffDeactivated = "staff.deactivated"
	staffReactivated = "staff.reactivated"
)

// Caller is who sent a request, in which shop, and what they may do there.
type Caller struct {
	db.Actor
	// OwnBillsOnly: this person sees only the bills that they sold.
	OwnBillsOnly bool
	rights       map[Right]lastDay
}

// May reports whether the caller has a right. Leave out of an answer what a caller may not see: hiding it on
// the screen is not enough. A right with a Limit needs more than this.
func (c Caller) May(r Right) bool { return c.rights[r] != "" }

var (
	errSignedOut = problem.New(problem.SignedOut, "signed_out", "ยังไม่ได้เข้าใช้")
	errNoShop    = problem.New(problem.NotFound, "not_found", "ไม่พบรายการที่เรียก")
)

// Caller reads the rights of who for this one request, so a change holds from the next one. Who comes from
// signing in, never from the request. A person who may enter no shop, or is closed, is as good as signed
// out. One who may enter only other shops gets the same answer as for a shop that does not exist.
func (s *Service) Caller(ctx context.Context, who db.Actor) (Caller, error) {
	shops, err := s.db.ShopsOf(ctx, who.Staff)
	switch {
	case err != nil:
		return Caller{}, err
	case len(shops) == 0:
		return Caller{}, errSignedOut
	case !slices.Contains(shops, who.Shop):
		return Caller{}, errNoShop
	}
	c := Caller{Actor: who}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		now, err := orgdb.New(r).Working(ctx, who.Staff)
		if db.NoRow(err) { // closed after the line above
			return errSignedOut
		} else if err != nil {
			return err
		}
		c.OwnBillsOnly = now.SalesScope == ownBills
		c.rights = personOf(now).rights()
		return nil
	})
	return c, err
}

func personOf(now orgdb.WorkingRow) person {
	p := person{licensed: now.Licensed, given: texts[Right](now.Given), taken: texts[Right](now.Taken)}
	for i, role := range now.Roles {
		p.roles = append(p.roles, staffRole{Role(role), day(now.LastDays[i])})
	}
	return p
}

func texts[T ~string](all []string) []T {
	out := make([]T, len(all))
	for i, one := range all {
		out[i] = T(one)
	}
	return out
}

type callerKey struct{}

// WithCaller gives the caller to the HTTP handler of a module. Only internal/server calls it.
func WithCaller(ctx context.Context, c Caller) context.Context {
	return context.WithValue(ctx, callerKey{}, c)
}

// CallerOf is for http.go of a module, which passes it on as a parameter. Without a caller it has no rights,
// and platform/db opens nothing for it.
func CallerOf(ctx context.Context) Caller {
	c, _ := ctx.Value(callerKey{}).(Caller)
	return c
}
