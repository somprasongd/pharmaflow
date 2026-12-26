package org

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Made-up people. Shops 1 and 2 belong to one legal entity, shop 3 to another. The number is the id.
const (
	boss    int64 = iota + 1 // owner of shop 1
	pharm                    // pharmacist of shop 1, with a licence number
	helper                   // assistant of shop 1
	books                    // accountant of shop 1
	both                     // owner of shops 1 and 2
	floats                   // assistant of shops 1 and 2
	other                    // owner of shop 3
	manager                  // assistant of shop 1 who was given manage-shop
)

const people = `insert into org.organization (name) values ('group');
	insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'), (2, 'three');
	insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เจ้าของ', null), (1, 'สมมติ เภสัช', 'MADE-UP-2'), (1, 'สมมติ ผู้ช่วย', null),
		(1, 'สมมติ บัญชี', null), (1, 'สมมติ สองสาขา', null), (1, 'สมมติ หมุนเวียน', null), (1, 'สมมติ บริษัทอื่น', null), (1, 'สมมติ ผู้จัดการ', null);
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (1, 2, 'pharmacist'), (1, 3, 'assistant'), (1, 4, 'accountant'),
		(1, 5, 'owner'), (2, 5, 'owner'), (1, 6, 'assistant'), (2, 6, 'assistant'), (3, 7, 'owner'), (1, 8, 'assistant');
	insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 8, 'manage-shop', true)`

func setup(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	d := dbtest.New(t)
	exec(t, d.Owner, people)
	return New(db.New(d.App)), d.Owner
}

// answersWithin is how long one question to the database may take before the test fails: nothing here takes a second.
var answersWithin = time.Minute

func exec(t testing.TB, pool *pgxpool.Pool, sql string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), answersWithin)
	defer cancel()
	if _, err := pool.Exec(ctx, sql); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func rows(t testing.TB, pool *pgxpool.Pool, sql string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), answersWithin)
	defer cancel()
	found, err := pool.Query(ctx, sql)
	if err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	all, err := pgx.CollectRows(found, pgx.RowTo[string])
	if err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	return strings.Join(all, "\n")
}

// failing is a test that only writes down what it fails with.
type failing struct {
	testing.TB
	said string
}

func (f *failing) Fatalf(format string, about ...any) {
	f.said = fmt.Sprintf(format, about...)
	runtime.Goexit()
}

func TestDatabaseThatDoesNotAnswer(t *testing.T) {
	_, owner := setup(t)
	old := answersWithin
	defer func() { answersWithin = old }()
	answersWithin = 200 * time.Millisecond
	const slow = "select pg_sleep(20)::text"
	for name, ask := range map[string]func(testing.TB){
		"exec":      func(t testing.TB) { exec(t, owner, slow) },
		"rows":      func(t testing.TB) { rows(t, owner, slow) },
		"meanwhile": func(t testing.TB) { _ = meanwhile(t, owner, slow, func() error { return nil }) },
	} {
		t.Run("gate/S42 "+name, func(t *testing.T) {
			f := &failing{TB: t}
			start := time.Now()
			ended := make(chan struct{})
			go func() { defer close(ended); ask(f) }()
			soon.From(t, name, ended)
			if !strings.Contains(f.said, slow) || time.Since(start) > 10*time.Second {
				t.Errorf("said %q after %s", f.said, time.Since(start))
			}
		})
	}
}

func at(shop, staff int64) db.Actor { return db.Actor{Shop: shop, Staff: staff} }

func ptr(s string) *string { return &s }

// said is the code of a refusal with its fields, "" when there was none.
func said(err error) string {
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok {
		return fmt.Sprint(err)
	}
	for _, f := range p.Fields {
		p = &problem.Problem{Code: p.Code + " " + f.Name}
	}
	return p.Code
}

func may(t *testing.T, s *Service, who db.Actor, r Right) string {
	t.Helper()
	c, err := s.Caller(t.Context(), who)
	if err != nil {
		return said(err)
	}
	return fmt.Sprint(c.May(r))
}

// form reads a person as the screen of a shop shows them, to change something and send it back.
func form(t *testing.T, s *Service, who db.Actor, id int64) staffLine {
	t.Helper()
	all, err := s.listStaff(t.Context(), who)
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(all, func(l staffLine) bool { return l.id == id })
	if i < 0 {
		t.Fatalf("%d is not in shop %d", id, who.Shop)
	}
	if all[i].left { // the list does not say, and the form needs one
		all[i].salesScope = allBills
	}
	return all[i]
}

// change opens the form, changes it and saves it.
func change(t *testing.T, s *Service, who db.Actor, id int64, how func(*staffForm)) error {
	t.Helper()
	l := form(t, s, who, id)
	how(&l.staffForm)
	return s.changeStaff(t.Context(), who, id, l.version, l.staffForm)
}

func roles(all ...Role) func(*staffForm) {
	return func(f *staffForm) {
		f.roles = nil
		for _, r := range all {
			f.roles = append(f.roles, staffRole{role: r})
		}
	}
}

func rights(allowed bool, all ...Right) func(*staffForm) {
	return func(f *staffForm) {
		f.changes = nil
		for _, r := range all {
			f.changes = append(f.changes, rightChange{r, allowed})
		}
	}
}

func licence(no *string) func(*staffForm) { return func(f *staffForm) { f.licenseNo = no } }

func until(day string) func(*staffForm) { return func(f *staffForm) { f.roles[0].validUntil = &day } }

func TestRightsInAShop(t *testing.T) {
	s, owner := setup(t)
	for id, role := range map[int64]Role{boss: Owner, pharm: Pharmacist, helper: Assistant, books: Accountant} {
		c, err := s.Caller(t.Context(), at(1, id))
		if err != nil {
			t.Fatal(err)
		}
		for right, r := range known {
			if want := slices.Contains(r.roles, role); c.May(right) != want {
				t.Errorf("SYS-02/S2 %s, %s: got %v", role, right, !want)
			}
		}
	}
	if c, _ := s.Caller(t.Context(), at(1, helper)); c.OwnBillsOnly {
		t.Error("SYS-02/S2 sees the bills of others until somebody changes that")
	}

	if err := change(t, s, at(1, boss), helper, rights(true, ViewCost)); err != nil || may(t, s, at(1, helper), ViewCost) != "true" {
		t.Errorf("SYS-02/S3 given: %v", err)
	}
	if err := change(t, s, at(1, boss), helper, rights(false, "sell")); err != nil || may(t, s, at(1, helper), "sell") != "false" || may(t, s, at(1, helper), ViewCost) != "false" {
		t.Errorf("SYS-02/S3 taken: %v", err)
	}
	if err := change(t, s, at(1, boss), helper, func(f *staffForm) { f.salesScope = ownBills }); err != nil {
		t.Error("SYS-02/S3", err)
	} else if c, _ := s.Caller(t.Context(), at(1, helper)); !c.OwnBillsOnly {
		t.Error("SYS-02/S3 still sees the bills of others")
	}
	for days, want := range map[string]string{"0": "true", "1": "true", "-1": "signed_out"} {
		exec(t, owner, "update org.staff_shop set valid_until = (now() at time zone 'Asia/Bangkok')::date + "+days+" where staff_id = 4")
		if got := may(t, s, at(1, books), ViewCost); got != want {
			t.Errorf("SYS-02/S3 last day %s days from now: got %s, want %s", days, got, want)
		}
	}
	if err := s.closeStaff(t.Context(), at(1, boss), pharm, form(t, s, at(1, boss), pharm).version, false); err != nil || may(t, s, at(1, pharm), "sell") != "signed_out" {
		t.Errorf("SYS-02/S3 closed: %v", err)
	}

	if err := change(t, s, at(2, both), floats, func(f *staffForm) {
		roles(Accountant)(f)
		rights(true, "approve-orders")(f)
	}); err != nil {
		t.Fatal(err)
	}
	for right, want := range map[Right][2]string{"sell": {"true", "false"}, "pay-suppliers": {"false", "true"}, "approve-orders": {"false", "true"}} {
		if got := [2]string{may(t, s, at(1, floats), right), may(t, s, at(2, floats), right)}; got != want {
			t.Errorf("SYS-02/S4 %s in shops 1 and 2: got %v, want %v", right, got, want)
		}
	}
}

func TestShopsToEnter(t *testing.T) {
	s, owner := setup(t)
	for who, want := range map[db.Actor]string{
		at(1, boss): "true", at(2, boss): "not_found", at(3, boss): "not_found", at(9, boss): "not_found",
		at(2, both): "true", at(3, other): "true", at(1, other): "not_found", at(1, 99): "signed_out", at(1, 0): "signed_out",
	} {
		if got := may(t, s, who, "own-attendance"); got != want {
			t.Errorf("SYS-02/S10 %+v: got %s, want %s", who, got, want)
		}
	}
	for _, id := range []int64{other, 99} { // the same answer for another shop and for nobody
		if err := s.changeStaff(t.Context(), at(1, boss), id, 1, staffForm{name: "x", salesScope: allBills, roles: []staffRole{{role: Assistant}}}); said(err) != "not_found" {
			t.Errorf("SYS-02/S10 change %d: %v", id, err)
		}
		if err := s.closeStaff(t.Context(), at(1, boss), id, 1, false); said(err) != "not_found" {
			t.Errorf("SYS-02/S10 close %d: %v", id, err)
		}
	}
	all, err := s.listStaff(t.Context(), at(2, both))
	if err != nil || len(all) != 2 {
		t.Errorf("SYS-02/S10 shop 2 has two people, got %v %v", all, err)
	}
	exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (2, 6, 'refund', true)")
	var shops []int64
	if err := s.db.Read(t.Context(), at(1, boss), func(ctx context.Context, r db.Reader) error {
		return r.QueryRow(ctx, "select array_agg(shop_id) from (select distinct shop_id from org.staff_shop union all select distinct shop_id from org.staff_permission) x").Scan(&shops)
	}); err != nil || !slices.Equal(shops, []int64{1, 1}) {
		t.Errorf("SYS-02/S10 row security shows %v, %v", shops, err)
	}
	// The two functions that see past row security: only ids and yes or no, and nothing without a scope.
	var mine *bool
	if err := s.db.Read(t.Context(), at(1, both), func(ctx context.Context, r db.Reader) error {
		return r.QueryRow(ctx, "select org.owns_other_shops_of(6)").Scan(&mine)
	}); err != nil || !*mine {
		t.Errorf("SYS-02/S16 the owner of both shops: %v %v", mine, err)
	}
}

func TestOnlyPharmacists(t *testing.T) {
	s, owner := setup(t)
	if got := said(change(t, s, at(1, boss), helper, roles(Assistant, Pharmacist))); got != "invalid roles.1" {
		t.Errorf("SYS-02/S5 role: %s", got)
	}
	exec(t, owner, "insert into org.staff_shop (shop_id, staff_id, role) values (2, 2, 'assistant')")
	for id, r := range known {
		want, inDatabase := "<nil>", false
		if r.limits&Licensed != 0 {
			want, inDatabase = "invalid changes.0", true
		}
		if got := said(change(t, s, at(1, boss), helper, rights(true, id))); got != want {
			t.Errorf("SYS-02/S5 %s: got %s, want %s", id, got, want)
		}
		// Without the check in Go. The list of rights in the migration must be the one in rights.go.
		_, err := owner.Exec(t.Context(), "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, '"+string(id)+"', true)")
		if refused := db.Violated(err) == "staff_permission_needs_licence"; refused != inDatabase || !refused && err != nil {
			t.Errorf("SYS-02/S5 the database on %s: %v", id, err)
		}
		if err := change(t, s, at(1, boss), helper, rights(false, id)); err != nil {
			t.Errorf("SYS-02/S5 taking %s away needs no licence: %v", id, err)
		}
	}
	if _, err := owner.Exec(t.Context(), "insert into org.staff_shop (shop_id, staff_id, role) values (1, 4, 'pharmacist')"); db.Violated(err) != "staff_shop_needs_licence" {
		t.Errorf("SYS-02/S5 the database on the role: %v", err)
	}
	if err := change(t, s, at(1, boss), helper, func(f *staffForm) {
		licence(ptr(" MADE-UP-3 "))(f)
		rights(true, Dispense)(f)
	}); err != nil || may(t, s, at(1, helper), Dispense) != "true" {
		t.Errorf("SYS-02/S5 with a licence number: %v", err)
	}

	if got := said(change(t, s, at(1, boss), helper, licence(nil))); got != "invalid changes.0" {
		t.Errorf("SYS-02/S6 still has the right: %s", got)
	}
	exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (2, 2, 'track-and-trace', true)")
	if got := said(change(t, s, at(1, both), pharm, func(f *staffForm) { licence(nil)(f); roles(Assistant)(f) })); got != "invalid licenseNo" {
		t.Errorf("SYS-02/S6 still has the right in another shop: %s", got)
	}
	exec(t, owner, "delete from org.staff_permission where shop_id = 2")
	if err := change(t, s, at(1, both), pharm, licence(ptr("MADE-UP-22"))); err != nil {
		t.Errorf("SYS-02/S6 another number: %v", err)
	}
	if err := change(t, s, at(1, both), pharm, func(f *staffForm) { licence(nil)(f); roles(Assistant)(f) }); err != nil || may(t, s, at(1, pharm), Dispense) != "false" {
		t.Errorf("SYS-02/S6 number and role together: %v", err)
	}
	for _, blank := range []string{"", "  "} {
		if got := said(change(t, s, at(1, boss), helper, licence(&blank))); got != "invalid licenseNo" {
			t.Errorf("SYS-02/S6 %q is no number: %s", blank, got)
		}
		if _, err := owner.Exec(t.Context(), "update org.staff set license_no = '"+blank+"' where id = 3"); err == nil {
			t.Errorf("SYS-02/S6 the database takes %q", blank)
		}
	}

	err := change(t, s, at(1, boss), books, licence(ptr("MADE-UP-3")))
	if got := said(err); got != "invalid licenseNo" {
		t.Errorf("SYS-02/S7 %s", got)
	} else if p, _ := errors.AsType[*problem.Problem](err); strings.Contains(p.Fields[0].Message, "สมมติ") {
		t.Errorf("SYS-02/S7 says whose it is: %s", p.Fields[0].Message)
	}
}

func TestDrugRegisterNeedsALicence(t *testing.T) {
	const see, edit Right = "view-drug-register", "edit-drug-register"
	s, owner := setup(t)
	try := func(id int64, want, name string, how func(*staffForm), sees, edits string) {
		t.Helper()
		if got := said(change(t, s, at(1, boss), id, how)); got != want {
			t.Errorf("%s: got %s, want %s", name, got, want)
		}
		if got := [2]string{may(t, s, at(1, id), see), may(t, s, at(1, id), edit)}; got != [2]string{sees, edits} {
			t.Errorf("%s: sees and edits %v, want %s and %s", name, got, sees, edits)
		}
	}
	try(boss, "invalid changes.0", "SYS-02/S5 an owner to themselves", rights(true, edit), "true", "false")
	try(books, "invalid changes.0", "SYS-02/S5 a single right", rights(true, edit), "true", "false")
	try(books, "invalid roles.1", "SYS-02/S5 the role", roles(Accountant, Pharmacist), "true", "false")
	if _, err := owner.Exec(t.Context(), "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-drug-register', true)"); db.Violated(err) != "staff_permission_needs_licence" {
		t.Errorf("SYS-02/S5 the database: %v", err)
	}
	number := func(how func(*staffForm)) func(*staffForm) {
		return func(f *staffForm) { how(f); licence(ptr("MADE-UP-1"))(f) }
	}
	try(boss, "<nil>", "SYS-02/S5 an owner with a number", number(rights(true, edit)), "true", "true")
	// The number goes: not while the right is there, by role or alone.
	if got := said(change(t, s, at(1, both), boss, licence(nil))); got != "invalid changes.0" || may(t, s, at(1, boss), edit) != "true" {
		t.Errorf("SYS-02/S6 the right alone: %s", got)
	}
	try(pharm, "invalid roles.0", "SYS-02/S6 the role", licence(nil), "true", "true")
	for name, sql := range map[string]string{"the right alone": "update org.staff set license_no = null where id = 1", "the role": "update org.staff set license_no = null where id = 2"} {
		if _, err := owner.Exec(t.Context(), sql); !strings.HasSuffix(db.Violated(err), "_needs_licence") {
			t.Errorf("SYS-02/S6 the database, %s: %v", name, err)
		}
	}
	try(pharm, "<nil>", "SYS-02/S6 role and number together", func(f *staffForm) { roles(Accountant)(f); licence(nil)(f) }, "true", "false")
}

func TestAddStaff(t *testing.T) {
	s, owner := setup(t)
	id, err := s.addStaff(t.Context(), at(1, boss), staffForm{name: "  สมมติ คนใหม่ ", salesScope: allBills, roles: []staffRole{{Assistant, ptr("2099-12-31")}}, changes: []rightChange{{"refund", true}}})
	if err != nil {
		t.Fatal(err)
	}
	l := form(t, s, at(1, boss), id)
	if l.name != "สมมติ คนใหม่" || l.licenseNo != nil || !l.active || l.version != 1 || *l.roles[0].validUntil != "2099-12-31" || !slices.Equal(l.changes, []rightChange{{"refund", true}}) {
		t.Errorf("SYS-02/S12 got %+v", l)
	}
	if id, err := s.addStaff(t.Context(), at(1, boss), staffForm{name: "สมมติ เภสัชใหม่", licenseNo: ptr("MADE-UP-9"), salesScope: ownBills, roles: []staffRole{{role: Pharmacist}, {role: Owner}}}); err != nil || may(t, s, at(1, id), Dispense) != "true" {
		t.Errorf("SYS-02/S12 an owner who is a pharmacist: %v", err)
	}
	good := func() staffForm {
		return staffForm{name: "สมมติ อีกคน", salesScope: allBills, roles: []staffRole{{role: Assistant}}}
	}
	before := rows(t, owner, "select concat_ws(' ', (select count(*) from org.staff), (select count(*) from org.staff_shop), (select count(*) from platform.audit_log))")
	for _, c := range []struct {
		name, want string
		how        func(*staffForm)
	}{
		{"no name", "invalid name", func(f *staffForm) { f.name = " \t" }},
		{"a long name", "invalid name", func(f *staffForm) { f.name = strings.Repeat("ก", 101) }},
		{"NUL in the name", "invalid name", func(f *staffForm) { f.name = "a\x00b" }},
		{"the name of somebody here, or sent twice", "invalid name", func(f *staffForm) { f.name = "สมมติ คนใหม่" }},
		{"the name together with something else", "invalid roles.0 name", func(f *staffForm) { f.name = "สมมติ คนใหม่"; roles(Pharmacist)(f) }},
		{"no role", "invalid roles", func(f *staffForm) { f.roles = nil }},
		{"an unknown role", "invalid roles.0", roles("admin")},
		{"a role twice", "invalid roles.1", roles(Assistant, Assistant)},
		{"no such day", "invalid roles.0", until("2026-02-30")},
		{"a year of the Buddhist era", "invalid roles.0", until("2569-12-31")},
		{"an unknown right", "invalid changes.0", rights(true, "everything")},
		{"a right twice", "invalid changes.1", rights(true, "refund", "refund")},
		{"an unknown scope", "invalid salesScope", func(f *staffForm) { f.salesScope = "" }},
		{"all at once", "invalid name roles.0 changes.0", func(f *staffForm) {
			f.name = ""
			roles(Pharmacist)(f)
			rights(true, Dispense)(f)
		}},
		{"the number of somebody else, which only the database knows", "invalid licenseNo", licence(ptr("MADE-UP-2"))},
	} {
		f := good()
		c.how(&f)
		if _, err := s.addStaff(t.Context(), at(1, boss), f); said(err) != c.want {
			t.Errorf("SYS-02/S12 %s: got %s, want %s", c.name, said(err), c.want)
		}
	}
	if got := said(change(t, s, at(1, boss), helper, func(f *staffForm) { f.name = "สมมติ คนใหม่"; roles(Pharmacist)(f) })); got != "invalid roles.0 name" {
		t.Errorf("SYS-02/S12 the name together with something else, of somebody who is there: %s", got)
	}
	if after := rows(t, owner, "select concat_ws(' ', (select count(*) from org.staff), (select count(*) from org.staff_shop), (select count(*) from platform.audit_log))"); after != before {
		t.Errorf("SYS-02/S12 something stayed: %s, before %s", after, before)
	}
}

func TestTwoSaveTheSamePerson(t *testing.T) {
	s, _ := setup(t)
	seen := form(t, s, at(1, boss), helper)
	first, second := seen.staffForm, seen.staffForm
	first.name, second.salesScope = "สมมติ แก้ก่อน", ownBills
	if err := s.changeStaff(t.Context(), at(1, boss), helper, seen.version, first); err != nil {
		t.Fatal(err)
	}
	if err := s.changeStaff(t.Context(), at(1, both), helper, seen.version, second); said(err) != "changed" {
		t.Errorf("SYS-02/S13 change: %v", err)
	}
	if err := s.closeStaff(t.Context(), at(1, both), helper, seen.version, false); said(err) != "changed" {
		t.Errorf("SYS-02/S13 close: %v", err)
	}
	if now := form(t, s, at(1, boss), helper); now.name != "สมมติ แก้ก่อน" || now.salesScope != allBills || !now.active {
		t.Errorf("SYS-02/S13 got %+v", now)
	}
	// At the same moment: exactly one wins, also when only the roles change.
	seen = form(t, s, at(1, boss), helper)
	var wg sync.WaitGroup
	answers := make([]string, 4)
	for i := range answers {
		wg.Go(func() {
			f := seen.staffForm
			rights(true, []Right{"refund", ViewCost, "open-drawer", "manage-cash"}[i])(&f)
			answers[i] = said(s.changeStaff(t.Context(), at(1, boss), helper, seen.version, f))
		})
	}
	soon.Ended(t, "four changes at the same moment", wg.Wait)
	if slices.Sort(answers); !slices.Equal(answers, []string{"<nil>", "changed", "changed", "changed"}) || len(form(t, s, at(1, boss), helper).changes) != 1 {
		t.Errorf("SYS-02/S13 at the same moment: %v", answers)
	}
}

func TestShopKeepsAnOwner(t *testing.T) {
	s, owner := setup(t)
	version := func(who db.Actor, id int64) int32 { return form(t, s, who, id).version }
	// Somebody else who owns both shops, and is the last one in neither.
	exec(t, owner, `insert into org.staff (organization_id, name) values (1, 'สมมติ สำรอง'); insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (2, 9, 'owner', '2099-12-31')`)
	// both is now the last owner without a last day in shop 2, and one of two in shop 1. The other owner of shop 2 goes
	// before them, which is reason enough. What the database says without that check is below.
	second := at(2, 9)
	for name, how := range map[string]func(*staffForm){"role": roles(Assistant), "last day": until("2099-12-31"), "right": rights(false, ManageShop)} {
		if got := said(change(t, s, second, both, how)); got != "stays_longer" {
			t.Errorf("SYS-02/S14 %s of the last owner: %s", name, got)
		}
	}
	exec(t, owner, "insert into org.staff_shop (shop_id, staff_id, role) values (1, 9, 'owner')")
	if err := s.closeStaff(t.Context(), at(1, 9), both, version(at(1, 9), both), false); said(err) != "works_elsewhere" {
		t.Errorf("SYS-02/S14 closed in shop 1, last owner of shop 2: %v", err)
	}
	// Without that check, from a shop that does not see shop 2.
	if err := s.db.Write(t.Context(), at(1, 9), func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, "staff.tried", ""); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "update org.staff set active = false where id = 5")
		return err
	}); db.Violated(err) != "shop_keeps_owner" {
		t.Errorf("SYS-02/S14 the database, closed in shop 1, last owner of shop 2: %v", err)
	}
	for name, sql := range map[string]string{"closed": "update org.staff set active = false where id = 7", "removed": "delete from org.staff_shop where staff_id = 7", "another role": "update org.staff_shop set role = 'assistant' where staff_id = 7",
		"last day": "update org.staff_shop set valid_until = '2099-12-31' where staff_id = 7", "right": "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (3, 7, 'manage-shop', false)"} {
		if _, err := owner.Exec(t.Context(), sql); db.Violated(err) != "shop_keeps_owner" {
			t.Errorf("SYS-02/S14 the database, %s: %v", name, err)
		}
	}
	// Two owners of shop 1 close each other at the same moment, again and again.
	exec(t, owner, "delete from org.staff_shop where staff_id in (5, 9) and shop_id = 1; insert into org.staff (organization_id, name) values (1, 'สมมติ หุ้นส่วน'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 10, 'owner')")
	for range 10 {
		exec(t, owner, "update org.staff set active = true where id in (1, 10)")
		mine, theirs := version(at(1, boss), boss), version(at(1, boss), 10)
		var wg sync.WaitGroup
		answers := make([]string, 2)
		wg.Go(func() { answers[0] = said(s.closeStaff(t.Context(), at(1, boss), 10, theirs, false)) })
		wg.Go(func() { answers[1] = said(s.closeStaff(t.Context(), at(1, 10), boss, mine, false)) })
		soon.Ended(t, "two owners who close each other", wg.Wait)
		if n := rows(t, owner, "select count(*)::text from org.staff where id in (1, 10) and active"); n != "1" || !slices.Contains(answers, "<nil>") {
			t.Fatalf("SYS-02/S14 %s owners left: %v", n, answers)
		}
	}
	// The database holds it alone too: each of these sees the other owner still there, unless one waits.
	exec(t, owner, "update org.staff set active = true where id in (1, 10)")
	if err := meanwhile(t, owner, "update org.staff set active = false where id = 10", func() error {
		_, err := owner.Exec(t.Context(), "update org.staff set active = false where id = 1")
		return err
	}); db.Violated(err) != "shop_keeps_owner" {
		t.Errorf("SYS-02/S14 the database, at the same moment: %v", err)
	}
}

func TestOwnRights(t *testing.T) {
	s, owner := setup(t)
	try := func(who, id int64, want, name string, how func(*staffForm)) {
		t.Helper()
		if got := said(change(t, s, at(1, who), id, how)); got != want {
			t.Errorf("SYS-02/S15 %s: got %s, want %s", name, got, want)
		}
	}
	try(boss, boss, "own_rights", "another role", roles(Pharmacist))
	try(boss, boss, "own_rights", "a last day", until("2099-12-31"))
	try(boss, boss, "own_rights", "a right away", rights(false, "sell"))
	try(boss, boss, "own_rights", "the bills of others", func(f *staffForm) { f.salesScope = ownBills })
	if err := s.closeStaff(t.Context(), at(1, boss), boss, 1, false); said(err) != "own_rights" {
		t.Errorf("SYS-02/S15 close oneself: %v", err)
	}
	try(boss, boss, "invalid roles.1", "pharmacist without a number", roles(Owner, Pharmacist))
	try(boss, boss, "<nil>", "pharmacist with a number", func(f *staffForm) { roles(Owner, Pharmacist)(f); licence(ptr("MADE-UP-1"))(f) })
	if may(t, s, at(1, boss), Dispense) != "true" {
		t.Error("SYS-02/S15 the owner is not a pharmacist now")
	}
	try(manager, manager, "own_rights", "a manager raises themselves", rights(true, ManageShop, ViewCost))
	try(manager, manager, "own_rights", "a manager becomes owner", roles(Assistant, Owner))
	try(manager, manager, "own_rights", "a manager keeps a right for when the role is gone", rights(true, ManageShop, "sell"))
	try(manager, manager, "<nil>", "a manager changes their own name", func(f *staffForm) { f.name = "สมมติ ชื่อใหม่" })
	try(manager, helper, "owner_only", "a manager makes an owner", roles(Owner))
	try(manager, boss, "owner_only", "a manager changes an owner", func(f *staffForm) { f.name = "x" })
	try(manager, helper, "<nil>", "a manager changes somebody else", rights(true, "sell"))
	if err := s.closeStaff(t.Context(), at(1, manager), boss, form(t, s, at(1, boss), boss).version, false); said(err) != "owner_only" {
		t.Errorf("SYS-02/S15 a manager closes an owner: %v", err)
	}
	if _, err := s.addStaff(t.Context(), at(1, manager), staffForm{name: "สมมติ เจ้าของใหม่", salesScope: allBills, roles: []staffRole{{role: Owner}}}); said(err) != "owner_only" {
		t.Errorf("SYS-02/S15 a manager adds an owner: %v", err)
	}
	exec(t, owner, "update org.staff set active = false where id = 8")
	if err := change(t, s, at(1, manager), helper, rights(true, "refund")); said(err) != "signed_out" {
		t.Errorf("SYS-02/S15 closed while the request was on its way: %v", err)
	}
}

func TestPersonOfTwoShops(t *testing.T) {
	s, owner := setup(t)
	for name, how := range map[string]func(*staffForm){
		"name": func(f *staffForm) { f.name = "สมมติ x" }, "licence": licence(ptr("MADE-UP-6")), "bills": func(f *staffForm) { f.salesScope = ownBills },
	} {
		if got := said(change(t, s, at(1, boss), floats, how)); got != "works_elsewhere" {
			t.Errorf("SYS-02/S16 %s: %s", name, got)
		}
	}
	if err := s.closeStaff(t.Context(), at(1, boss), floats, 1, false); said(err) != "works_elsewhere" {
		t.Errorf("SYS-02/S16 close: %v", err)
	}
	if l := form(t, s, at(1, boss), floats); l.mine {
		t.Error("SYS-02/S16 the list does not say so")
	}
	if err := change(t, s, at(1, boss), floats, roles(Accountant)); err != nil || may(t, s, at(2, floats), "sell") != "true" {
		t.Errorf("SYS-02/S16 a role in one shop: %v", err)
	}
	if err := change(t, s, at(1, both), floats, func(f *staffForm) { f.name = "สมมติ x" }); err != nil {
		t.Errorf("SYS-02/S16 the owner of both shops: %v", err)
	}
	exec(t, owner, "insert into org.staff (organization_id, name) values (1, 'สมมติ สำรอง'); insert into org.staff_shop (shop_id, staff_id, role) values (2, 9, 'owner'); insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (2, 5, 'manage-shop', false)")
	if err := s.closeStaff(t.Context(), at(1, both), floats, form(t, s, at(1, both), floats).version, false); said(err) != "works_elsewhere" {
		t.Errorf("SYS-02/S16 an owner of the other shop who may not manage it: %v", err)
	}
}

func TestTraceOfStaff(t *testing.T) {
	s, owner := setup(t)
	id, err := s.addStaff(t.Context(), at(1, boss), staffForm{name: "สมมติ ร่องรอย", licenseNo: ptr("MADE-UP-7"), salesScope: allBills, roles: []staffRole{{role: Pharmacist}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := change(t, s, at(1, boss), id, func(f *staffForm) {
		f.name, f.licenseNo = "สมมติ ใหม่", nil
		roles(Assistant)(f)
		rights(true, "refund")(f)
	}); err != nil {
		t.Fatal(err)
	}
	for _, active := range []bool{false, false, true} { // the second one is pressed twice and changes nothing
		if err := s.closeStaff(t.Context(), at(1, boss), id, form(t, s, at(1, boss), id).version, active); err != nil {
			t.Fatal(err)
		}
	}
	got := rows(t, owner, `select concat_ws(' ', staff_id, action, change, entity, coalesce(before::text, '-') || '>' || coalesce(after::text, '-'), other_columns::text) from platform.audit_log order by id`)
	want := strings.ReplaceAll(`1 staff.added insert org.staff ->{"active": true, "licensed": true, "sales_scope": "all"}
1 staff.added insert org.staff_shop ->{"role": "pharmacist", "staff_id": N, "valid_until": null}
1 staff.changed update org.staff {"licensed": true}>{"licensed": false} {license_no,name}
1 staff.changed insert org.staff_shop ->{"role": "assistant", "staff_id": N, "valid_until": null}
1 staff.changed delete org.staff_shop {"role": "pharmacist", "staff_id": N, "valid_until": null}>-
1 staff.changed insert org.staff_permission ->{"allowed": true, "staff_id": N, "permission": "refund"}
1 staff.deactivated update org.staff {"active": true}>{"active": false}
1 staff.reactivated update org.staff {"active": false}>{"active": true}`, "N", fmt.Sprint(id))
	if got != want {
		t.Errorf("SYS-02/S17 got\n%s\nwant\n%s", got, want)
	}
	if all := rows(t, owner, "select a::text from platform.audit_log a"); strings.Contains(all, "สมมติ") || strings.Contains(all, "MADE-UP") {
		t.Error("SYS-02/S17 a name or number is in the audit log")
	}
	if old := rows(t, owner, "select concat_ws(' ', staff_id, name, license_no, created_by) from org.staff_name_change"); old != fmt.Sprintf("%d สมมติ ร่องรอย MADE-UP-7 1", id) {
		t.Errorf("SYS-02/S25 the old values: %s", old)
	}
	done := strings.Split(rows(t, owner, "select distinct action from platform.audit_log order by 1"), "\n")
	known := slices.DeleteFunc(slices.Sorted(maps.Keys(Sentences)), func(action string) bool { return !strings.HasPrefix(action, "staff.") }) // the others: TestFirstShop
	if !slices.Equal(done, known) || slices.Contains(slices.Collect(maps.Values(Sentences)), "") {
		t.Errorf("SYS-02/S17 actions %v, sentences %v", done, Sentences)
	}
	for scenario, sql := range map[string]string{"SYS-02/S17 update": "update org.staff_name_change set name = 'x'", "SYS-02/S17 delete": "delete from org.staff_name_change", "SYS-02/S17 read": "select from org.staff_name_change", "SYS-02/S25 an old name that nobody had": "insert into org.staff_name_change (organization_id, staff_id, name) values (1, 3, 'x')", "SYS-02/S18": "delete from org.staff where id = 3"} {
		err := s.db.Write(t.Context(), at(1, boss), func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "staff.tried", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
		if err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("%s: %v", scenario, err)
		}
	}
	if l := form(t, s, at(1, boss), id); !l.active || !slices.Equal(l.roles, []staffRole{{role: Assistant}}) || !slices.Equal(l.changes, []rightChange{{"refund", true}}) {
		t.Errorf("SYS-02/S18 open again: %+v", l)
	}
}

func TestNameAndRolesTogether(t *testing.T) {
	s, owner := setup(t)
	// 9 is called the same as the helper and has left shop 1.
	exec(t, owner, `insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ ผู้ช่วย', 'MADE-UP-9');
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 9, 'assistant', '2020-01-01')`)
	for name, how := range map[string]func(*staffForm){"last day": until("2099-12-31"), "another role": roles(Accountant), "no last day": roles(Assistant)} {
		if err := change(t, s, at(1, boss), helper, how); err != nil {
			t.Errorf("SYS-02/S22 somebody of the same name has left, %s: %v", name, err)
		}
	}
	if err := change(t, s, at(1, boss), 9, roles(Assistant)); said(err) != "invalid name" {
		t.Errorf("SYS-02/S22 both would work here: %v", err)
	}
	if _, err := s.addStaff(t.Context(), at(1, boss), newcomer(func(f *staffForm) { f.name = "สมมติ ผู้ช่วย"; until("2020-01-01")(f) })); err != nil {
		t.Errorf("SYS-02/S22 a new person who left before: %v", err)
	}
	// Another name in the same request: with a number that the form does not show, and 10 without one.
	for id, name := range map[int64]string{9: "สมมติ เก้า", 10: "สมมติ สิบ"} {
		if err := change(t, s, at(1, boss), id, func(f *staffForm) { f.name = name; roles(Assistant)(f) }); err != nil {
			t.Errorf("SYS-02/S22 %d with a new name works here again: %v", id, err)
		} else if l := form(t, s, at(1, boss), id); l.name != name || (l.licenseNo != nil) != (id == 9) {
			t.Errorf("SYS-02/S22 got %+v", l)
		}
	}
	if err := change(t, s, at(1, boss), pharm, func(f *staffForm) { f.name = "สมมติ สอง"; licence(nil)(f); roles(Accountant)(f) }); err != nil {
		t.Errorf("SYS-02/S22 a new name, no number and another role: %v", err)
	}
	if l := form(t, s, at(1, boss), pharm); l.name != "สมมติ สอง" || l.licenseNo != nil || l.roles[0].role != Accountant {
		t.Errorf("SYS-02/S22 got %+v", l)
	}
	// The name of somebody here, for one whose work ends in the same request.
	if err := change(t, s, at(1, boss), pharm, func(f *staffForm) { f.name = "สมมติ บัญชี"; until("2020-01-01")(f) }); err != nil {
		t.Errorf("SYS-02/S22 a name that is free because the work ends: %v", err)
	}
}

func TestWhoHasLeft(t *testing.T) {
	s, owner := setup(t)
	// Two people who left shop 1: 9 works in shop 3 now and got a licence there, 10 works nowhere.
	exec(t, owner, `insert into org.staff (organization_id, name, license_no, sales_scope, active) values (1, 'สมมติ ย้าย', 'MADE-UP-9', 'own', true), (1, 'สมมติ พัก', null, 'all', false);
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 9, 'assistant', '2020-01-01'), (1, 10, 'assistant', '2021-01-01'), (3, 9, 'pharmacist', null);
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 9, 'sell', false)`)
	all, err := s.listStaff(t.Context(), at(1, boss))
	if err != nil {
		t.Fatal(err)
	}
	for id, want := range map[int64]string{9: "สมมติ ย้าย 2020-01-01 [{sell false}]", 10: "สมมติ พัก 2021-01-01 []"} {
		l := all[slices.IndexFunc(all, func(l staffLine) bool { return l.id == id })]
		if got := fmt.Sprint(l.name, " ", *l.roles[0].validUntil, " ", l.changes); got != want || !l.left || l.licenseNo != nil || l.salesScope != "" || l.active || l.mine {
			t.Errorf("SYS-02/S24 the list: %s, %+v", got, l)
		}
		// The same answer for both, or it would say who works elsewhere.
		for name, how := range map[string]func(*staffForm){"name": func(f *staffForm) { f.name = "สมมติ x" }, "number": licence(ptr("MADE-UP-10"))} {
			if got := said(change(t, s, at(1, boss), id, how)); got != "has_left" {
				t.Errorf("SYS-02/S24 %s of %d: %s", name, id, got)
			}
		}
		for _, active := range []bool{false, true} {
			if got := said(s.closeStaff(t.Context(), at(1, boss), id, l.version, active)); got != "has_left" {
				t.Errorf("SYS-02/S24 active %v of %d: %s", active, id, got)
			}
		}
		if err := change(t, s, at(1, boss), id, func(f *staffForm) { f.roles[0].validUntil = nil }); err != nil {
			t.Errorf("SYS-02/S24 works here again: %v", err)
		}
	}
	l := form(t, s, at(1, boss), 9)
	if l.left || l.licenseNo == nil || *l.licenseNo != "MADE-UP-9" || l.salesScope != ownBills || !l.active || l.mine || may(t, s, at(1, 9), "sell") != "false" {
		t.Errorf("SYS-02/S24 what was there before: %+v", l)
	}
}

func TestOldNameStays(t *testing.T) {
	s, owner := setup(t)
	old := func() string {
		return rows(t, owner, "select concat_ws(' ', staff_id, name, coalesce(license_no, '-'), coalesce(created_by::text, '-')) from org.staff_name_change order by id")
	}
	exec(t, owner, "update org.staff set name = 'สมมติ สอง' where id = 2; update org.staff set license_no = null where id = 3; update org.staff set sales_scope = 'own' where id = 3")
	if got, want := old(), "2 สมมติ เภสัช MADE-UP-2 -"; got != want {
		t.Errorf("SYS-02/S25 without the program: got %s, want %s", got, want)
	}
	// SQL of a module, without the code that changes staff.
	if err := s.db.Write(t.Context(), at(1, boss), func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, "staff.tried", ""); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "update org.staff set license_no = 'MADE-UP-22' where id = 2")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got, want := old(), "2 สมมติ เภสัช MADE-UP-2 -\n2 สมมติ สอง MADE-UP-2 1"; got != want {
		t.Errorf("SYS-02/S25 got\n%s\nwant\n%s", got, want)
	}
}

func TestClosedWhileTheRequestIsChecked(t *testing.T) {
	s, owner := setup(t)
	exec(t, owner, "update org.staff set active = false where id = 4")
	if shops, err := s.db.ShopsOf(t.Context(), 4); err != nil || len(shops) != 0 {
		t.Errorf("SYS-02/S3 somebody who is closed may enter %v: %v", shops, err)
	}
	exec(t, owner, "update org.staff set active = false where id = 3; create or replace function org.shops_of(staff bigint) returns setof bigint language sql stable as 'select 1::bigint'") // what it said a moment ago
	if _, err := s.Caller(t.Context(), at(1, helper)); said(err) != "signed_out" {
		t.Errorf("SYS-02/S30 closed after the first question: %v", err)
	}
}

func TestWhoComesBackWithTheOldNumber(t *testing.T) {
	s, owner := setup(t)
	// All left shop 1, with a number that shop 1 does not see: 9 and 10 as pharmacists, 11 as an assistant with one right
	// of a pharmacist. 9 works in shop 3 too.
	exec(t, owner, `insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เก้า', 'MADE-UP-9'), (1, 'สมมติ สิบ', 'MADE-UP-10'), (1, 'สมมติ สิบเอ็ด', 'MADE-UP-11');
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 9, 'pharmacist', '2020-01-01'), (1, 10, 'pharmacist', '2020-01-01'), (1, 11, 'assistant', '2020-01-01'), (3, 9, 'pharmacist', null);
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 11, 'edit-drug-register', true)`)
	for id, right := range map[int64]Right{9: "dispense-controlled", 10: "dispense-controlled", 11: "edit-drug-register"} {
		if err := change(t, s, at(1, boss), id, until("2020-02-02")); err != nil {
			t.Errorf("SYS-02/S24 another last day of %d: %v", id, err)
		}
		if l := form(t, s, at(1, boss), id); !l.left || l.licenseNo != nil || *l.roles[0].validUntil != "2020-02-02" {
			t.Errorf("SYS-02/S24 with another last day: %+v", l)
		}
		if err := change(t, s, at(1, boss), id, func(f *staffForm) { f.roles[0].validUntil = nil }); err != nil {
			t.Errorf("SYS-02/S24 %d works here again: %v", id, err)
		}
		if l := form(t, s, at(1, boss), id); l.left || l.licenseNo == nil || *l.licenseNo != fmt.Sprint("MADE-UP-", id) || may(t, s, at(1, id), right) != "true" {
			t.Errorf("SYS-02/S24 the number of %d: %+v", id, l)
		}
	}
	// Somebody without a number still needs one.
	exec(t, owner, "update org.staff_shop set valid_until = '2020-01-01' where staff_id = 3")
	if got := said(change(t, s, at(1, boss), helper, roles(Pharmacist))); got != "invalid roles.0" {
		t.Errorf("SYS-02/S24 a pharmacist without a number: %s", got)
	}
}

func TestNothingTellsAboutWhoHasLeft(t *testing.T) {
	s, owner := setup(t)
	// Four people who left shop 1. They differ only in what shop 1 may not see: closed or not, and the bills they see.
	// helper is closed and has not left. The manager sees only their own bills.
	exec(t, owner, `insert into org.staff (organization_id, name, active, sales_scope) values (1, 'สมมติ ซ1', false, 'all'), (1, 'สมมติ ซ2', true, 'all'), (1, 'สมมติ ซ3', false, 'own'), (1, 'สมมติ ซ4', true, 'own');
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) select 1, n, 'assistant', '2020-01-01' from generate_series(9, 12) n;
		update org.staff set active = false where id = 3; update org.staff set sales_scope = 'own' where id = 8`)
	all, err := s.listStaff(t.Context(), at(1, boss))
	if err != nil {
		t.Fatal(err)
	}
	ids := []int64{}
	for _, l := range all {
		ids = append(ids, l.id)
	}
	if n := len(ids); n < 5 || !slices.Equal(ids[n-5:], []int64{helper, 9, 10, 11, 12}) {
		t.Errorf("SYS-02/S24 the order of the list: %v", ids)
	}
	for _, who := range []int64{boss, manager} {
		for name, try := range map[string]func(int64) error{
			"close": func(id int64) error { return s.closeStaff(t.Context(), at(1, who), id, 1, false) },
			"open":  func(id int64) error { return s.closeStaff(t.Context(), at(1, who), id, 1, true) },
			"name": func(id int64) error {
				return change(t, s, at(1, who), id, func(f *staffForm) { f.name = "สมมติ x" })
			},
			"works here": func(id int64) error { return change(t, s, at(1, who), id, roles(Assistant)) },
		} {
			if name == "works here" && who == boss {
				continue // that is allowed, and then the shop sees all of it
			}
			answers := map[string]bool{}
			for id := int64(9); id <= 12; id++ {
				answers[said(try(id))] = true
			}
			if len(answers) != 1 || answers["<nil>"] {
				t.Errorf("SYS-02/S24 %s by %d: %v", name, who, answers)
			}
		}
	}
}
