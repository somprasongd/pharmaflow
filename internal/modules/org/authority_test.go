package org

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func newcomer(how func(*staffForm)) staffForm {
	f := staffForm{name: "สมมติ คนใหม่", salesScope: allBills, roles: []staffRole{{role: Assistant}}}
	how(&f)
	return f
}

func TestNobodyGivesWhatTheyDoNotHave(t *testing.T) {
	s, owner := setup(t)
	exec(t, owner, "update org.staff set license_no = 'MADE-UP-3' where id = 3") // so that the licence is no reason to refuse
	c, err := s.Caller(t.Context(), at(1, manager))
	if err != nil {
		t.Fatal(err)
	}
	try := func(who, id int64, want, name string, how func(*staffForm)) {
		t.Helper()
		if got := said(change(t, s, at(1, who), id, how)); got != want {
			t.Errorf("SYS-02/S19 %s: got %s, want %s", name, got, want)
		}
	}
	for id := range known {
		want := "gives_more"
		if c.May(id) {
			want = "<nil>"
		}
		try(manager, helper, want, "gives "+string(id), rights(true, id))
		try(boss, helper, "<nil>", "back as it was", rights(true))
		try(manager, helper, want, "keeps "+string(id)+" away before there is a role with it", rights(false, id))
		try(boss, helper, "<nil>", "back as it was", rights(true))
	}
	for role, want := range map[Role]string{Assistant: "<nil>", Accountant: "gives_more", Pharmacist: "gives_more", Owner: "owner_only"} {
		try(manager, helper, want, "role "+string(role), roles(role))
		f := newcomer(roles(role))
		f.name, f.licenseNo = "สมมติ "+string(role), ptr("MADE-UP-"+string(role))
		if _, err := s.addStaff(t.Context(), at(1, manager), f); said(err) != want {
			t.Errorf("SYS-02/S19 a new %s: got %v, want %s", role, err, want)
		}
	}
	if _, err := s.addStaff(t.Context(), at(1, manager), newcomer(rights(true, ViewCost))); said(err) != "gives_more" {
		t.Errorf("SYS-02/S19 a new person with one more right: %v", err)
	}
	// The role without what the manager lacks leaves those rights waiting for whoever clears the list.
	var lacks []Right
	for id, r := range known {
		if slices.Contains(r.roles, Accountant) && !c.May(id) {
			lacks = append(lacks, id)
		}
	}
	try(manager, helper, "gives_more", "a role with less", func(f *staffForm) { roles(Accountant)(f); rights(false, lacks...)(f) })

	// Somebody who holds more: not one change, nor less, nor closed, nor open again.
	for name, how := range map[string]func(*staffForm){"name": func(f *staffForm) { f.name = "x" }, "less": roles(Assistant), "one right less": rights(false, ViewCost)} {
		try(manager, books, "holds_more", "somebody who holds more, "+name, how)
	}
	for _, active := range []bool{false, true} {
		if err := s.closeStaff(t.Context(), at(1, manager), books, form(t, s, at(1, boss), books).version, active); said(err) != "holds_more" {
			t.Errorf("SYS-02/S19 active %v of somebody who holds more: %v", active, err)
		}
		if err := s.closeStaff(t.Context(), at(1, boss), books, form(t, s, at(1, boss), books).version, active); err != nil {
			t.Fatal(err)
		}
		if err := s.closeStaff(t.Context(), at(1, manager), helper, form(t, s, at(1, boss), helper).version, active); err != nil {
			t.Errorf("SYS-02/S19 active %v of somebody with the same rights: %v", active, err)
		}
	}
	exec(t, owner, "update org.staff_shop set valid_until = '2020-01-01' where staff_id = 4") // the role can be given a new last day
	try(manager, books, "holds_more", "a role that ended", until("2099-12-31"))
	try(manager, helper, "<nil>", "takes away", rights(false, "sell"))
	try(manager, helper, "<nil>", "gives it back", rights(true))

	// Through a second person.
	try(manager, helper, "<nil>", "makes a second manager", rights(true, ManageShop))
	try(helper, manager, "gives_more", "the second gives it to the first", rights(true, ManageShop, ViewCost))
	if _, err := s.addStaff(t.Context(), at(1, helper), newcomer(rights(true, ViewCost))); said(err) != "gives_more" {
		t.Errorf("SYS-02/S19 the second adds a third: %v", err)
	}

	// What is given to the manager can be given on, and what is only seen of their own bills cannot.
	try(boss, manager, "<nil>", "more for the manager", rights(true, ManageShop, ViewCost))
	try(manager, helper, "<nil>", "gives on", rights(true, ManageShop, ViewCost))
	try(boss, manager, "<nil>", "less for the manager", rights(true, ManageShop))
	try(manager, helper, "holds_more", "the second holds more now", rights(true))
	try(boss, helper, "<nil>", "back as it was", rights(true))
	try(boss, manager, "<nil>", "only their own bills", func(f *staffForm) { f.salesScope = ownBills })
	try(manager, helper, "holds_more", "sees the bills of all", func(f *staffForm) { f.salesScope = ownBills })
	if _, err := s.addStaff(t.Context(), at(1, manager), newcomer(func(*staffForm) {})); said(err) != "gives_more" {
		t.Errorf("SYS-02/S19 the bills of all: %v", err)
	}

	// The licence rule stands for everyone.
	exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 2, 'manage-shop', true);")
	unlicensed, err := s.addStaff(t.Context(), at(1, boss), staffForm{name: "สมมติ ไม่มีเลข", salesScope: allBills, roles: []staffRole{{role: Assistant}}})
	if err != nil {
		t.Fatal(err)
	}
	try(pharm, helper, "<nil>", "a pharmacist to somebody with a number", rights(true, Dispense))
	try(pharm, unlicensed, "invalid changes.0", "a pharmacist to somebody without", rights(true, Dispense))
	try(boss, unlicensed, "invalid changes.0", "an owner to somebody without", rights(true, Dispense))
}

// meanwhile runs do while another connection holds sql open, waits until PostgreSQL makes it wait, and then saves sql.
func meanwhile(t testing.TB, owner *pgxpool.Pool, sql string, do func() error) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), answersWithin)
	defer cancel()
	tx, err := owner.Begin(ctx)
	if err != nil {
		t.Fatalf("a connection for %s: %v", sql, err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, sql); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	ended := make(chan error, 1)
	go func() { ended <- do() }()
	for end := time.Now().Add(20 * time.Second); rows(t, owner, "select count(*)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == "0"; time.Sleep(10 * time.Millisecond) {
		if len(ended) > 0 || time.Now().After(end) {
			break // it did not wait, and what it answers says whether that is wrong
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("saving %s: %v", sql, err)
	}
	return soon.From(t, "the end of what waited for the other connection", ended)
}

func TestRightsTakenAMomentAgo(t *testing.T) {
	for name, c := range map[string]struct{ sql, want string }{
		"the right":        {"delete from org.staff_permission where staff_id = 8 and permission = 'view-cost'", "gives_more"},
		"managing at all":  {"delete from org.staff_permission where staff_id = 8 and permission = 'manage-shop'", "forbidden"},
		"the whole person": {"update org.staff set active = false where id = 8", "signed_out"},
	} {
		s, owner := setup(t)
		exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 8, 'view-cost', true)")
		// changeStaff locks and changes the row in org.staff each time, also when only a right changes.
		sql := "update org.staff set version = version + 1 where id = 8; " + c.sql
		l := form(t, s, at(1, boss), helper)
		rights(true, ViewCost)(&l.staffForm)
		if err := meanwhile(t, owner, sql, func() error { return s.changeStaff(t.Context(), at(1, manager), helper, l.version, l.staffForm) }); said(err) != c.want {
			t.Errorf("SYS-02/S19 %s was taken: got %v, want %s", name, err, c.want)
		}
		if got := may(t, s, at(1, helper), ViewCost); got != "false" {
			t.Errorf("SYS-02/S19 %s was taken, and the helper has it: %s", name, got)
		}
		s, owner = setup(t)
		exec(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 8, 'view-cost', true)")
		if err := meanwhile(t, owner, sql, func() error {
			_, err := s.addStaff(t.Context(), at(1, manager), newcomer(rights(true, ViewCost)))
			return err
		}); said(err) != c.want {
			t.Errorf("SYS-02/S19 %s was taken, a new person: got %v, want %s", name, err, c.want)
		}
	}
}

func TestSameNameAtTheSameMoment(t *testing.T) {
	const add = "with s as (insert into org.staff (organization_id, name) values (1, 'สมมติ คนใหม่') returning id) insert into org.staff_shop (shop_id, staff_id, role) select 1, id, 'assistant' from s"
	named := func(owner *pgxpool.Pool) string {
		return rows(t, owner, "select count(*)::text from org.staff where name = 'สมมติ คนใหม่' and active")
	}
	for name, do := range map[string]func(*Service) error{
		"add": func(s *Service) error {
			_, err := s.addStaff(t.Context(), at(1, boss), newcomer(func(*staffForm) {}))
			return err
		},
		"rename": func(s *Service) error {
			f := newcomer(func(*staffForm) {})
			return s.changeStaff(t.Context(), at(1, boss), helper, 1, f)
		},
		"open again": func(s *Service) error { return s.closeStaff(t.Context(), at(1, boss), 9, 1, true) },
	} {
		s, owner := setup(t)
		exec(t, owner, "insert into org.staff (organization_id, name, active) values (1, 'สมมติ คนใหม่', false); insert into org.staff_shop (shop_id, staff_id, role) values (1, 9, 'assistant')")
		if err := meanwhile(t, owner, add, func() error { return do(s) }); said(err) != "invalid name" || named(owner) != "1" {
			t.Errorf("SYS-02/S20 %s: %v, %s people", name, err, named(owner))
		}
	}
	// Two callers through the server, and another shop where the name is free.
	s, owner := setup(t)
	for range 10 {
		answers := make(chan string, 2)
		for _, who := range []int64{boss, both} {
			go func() {
				_, err := s.addStaff(t.Context(), at(1, who), newcomer(func(*staffForm) {}))
				answers <- said(err)
			}()
		}
		if got := []string{soon.From(t, "the answer to one caller", answers), soon.From(t, "the answer to the other caller", answers)}; !slices.Contains(got, "<nil>") || !slices.Contains(got, "invalid name") || named(owner) != "1" {
			t.Fatalf("SYS-02/S20 two callers: %v, %s people", got, named(owner))
		}
		exec(t, owner, "update org.staff set active = false where name = 'สมมติ คนใหม่'")
	}
	if _, err := s.addStaff(t.Context(), at(1, boss), newcomer(func(*staffForm) {})); err != nil {
		t.Fatal(err)
	}
	if _, err := s.addStaff(t.Context(), at(2, both), newcomer(func(*staffForm) {})); err != nil {
		t.Errorf("SYS-02/S20 the same name in another shop: %v", err)
	}
}

func TestSameNameInAnotherShop(t *testing.T) {
	s, owner := setup(t)
	exec(t, owner, `insert into org.staff (organization_id, name) values (1, 'สมมติ สาขาสอง'), (1, 'สมมติ สาขาสาม');
		insert into org.staff_shop (shop_id, staff_id, role) values (2, 9, 'assistant'), (3, 10, 'assistant');
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (3, 6, 'assistant', '2020-01-01')`)
	named := func(name string) func(*staffForm) { return func(f *staffForm) { f.name = name } }
	if err := change(t, s, at(1, both), floats, named("สมมติ สาขาสอง")); said(err) != "invalid name" {
		t.Errorf("SYS-02/S20 a name in the other shop of this person: %v", err)
	}
	if err := change(t, s, at(1, both), floats, named("สมมติ สาขาสาม")); err != nil {
		t.Errorf("SYS-02/S20 says what is in a shop where the work has ended: %v", err)
	}
	if err := change(t, s, at(3, other), floats, func(f *staffForm) { f.roles[0].validUntil = nil }); said(err) != "invalid name" {
		t.Errorf("SYS-02/S20 works there again: %v", err)
	}
}

func TestNobodyGivesForLonger(t *testing.T) {
	s, owner := setup(t)
	const last, before, after = "2098-06-30", "2098-06-29", "2098-07-01"
	const guest int64 = 9
	// The manager and the guest, who is an owner, go on the same day.
	exec(t, owner, `update org.staff_shop set valid_until = '2098-06-30' where staff_id = 8;
		insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของชั่วคราว');
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 9, 'owner', '2098-06-30')`)
	ends := func(role Role, day *string) func(*staffForm) {
		return func(f *staffForm) { f.roles = []staffRole{{role, day}} }
	}
	names := ""
	add := func(who int64, want, name string, how func(*staffForm)) int64 {
		t.Helper()
		names += "ก"
		f := newcomer(how)
		f.name += names
		id, err := s.addStaff(t.Context(), at(1, who), f)
		if said(err) != want {
			t.Errorf("SYS-02/S21 a new person, %s: got %v, want %s", name, err, want)
		}
		return id
	}
	try := func(who, id int64, want, name string, how func(*staffForm)) {
		t.Helper()
		if got := said(change(t, s, at(1, who), id, how)); got != want {
			t.Errorf("SYS-02/S21 %s: got %s, want %s", name, got, want)
		}
	}
	every := []Right{}
	for r := range known {
		every = append(every, r)
	}
	for who, second := range map[int64]string{manager: "gives_longer", guest: "owner_only"} {
		add(who, "gives_longer", "no last day", ends(Assistant, nil))
		add(who, "gives_longer", "no last day, and no right", rights(false, every...))
		add(who, "gives_longer", "a day later", ends(Assistant, ptr(after)))
		add(who, "<nil>", "the same day", ends(Assistant, ptr(last)))
		sub := add(who, "<nil>", "a day before, who may manage", func(f *staffForm) { ends(Assistant, ptr(before))(f); rights(true, ManageShop)(f) })
		try(who, sub, "gives_longer", "longer for somebody who is there", ends(Assistant, nil))
		try(who, sub, "<nil>", "until the same day", until(last))
		try(sub, who, second, "through a second person", func(f *staffForm) { f.roles[0].validUntil = nil })
		try(who, who, "own_last_day", "their own, without a last day", func(f *staffForm) { f.roles[0].validUntil = nil })
		try(who, who, "own_last_day", "their own, one day", until(after))
	}
	// A manager does not touch somebody who stays longer.
	version := func(id int64) int32 { return form(t, s, at(1, boss), id).version }
	try(manager, helper, "stays_longer", "a name of somebody who stays", func(f *staffForm) { f.name = "สมมติ x" })
	try(manager, helper, "stays_longer", "less for somebody who stays", rights(false, "sell"))
	try(boss, books, "<nil>", "without any right", rights(false, every...))
	try(manager, books, "stays_longer", "somebody who stays, without any right", func(f *staffForm) { f.name = "สมมติ x" })
	try(boss, books, "<nil>", "with the rights of the role", rights(false))
	if err := s.closeStaff(t.Context(), at(1, manager), helper, version(helper), false); said(err) != "stays_longer" {
		t.Errorf("SYS-02/S21 a manager closes somebody who stays: %v", err)
	}

	// An owner with a last day looks after everyone, but for the work of an owner who stays longer.
	add(guest, "gives_longer", "an owner without a last day", ends(Owner, nil))
	add(guest, "<nil>", "an owner until the same day", ends(Owner, ptr(last)))
	try(guest, helper, "gives_longer", "makes somebody who stays an owner", roles(Assistant, Owner))
	try(guest, helper, "gives_longer", "one more right for somebody who stays", rights(true, ViewCost))
	try(guest, helper, "<nil>", "a new name and one right less", func(f *staffForm) { f.name = "สมมติ x"; rights(false, "sell")(f) })
	try(guest, helper, "gives_longer", "gives it back", rights(true))
	try(guest, both, "works_elsewhere", "the name of an owner of another shop too", func(f *staffForm) { f.name = "สมมติ y" })
	try(guest, boss, "<nil>", "the name of an owner who stays", func(f *staffForm) { f.name = "สมมติ เจ้าของหนึ่ง" })
	for name, how := range map[string]func(*staffForm){"role": roles(Assistant), "last day": until(last), "right": rights(false, "sell"), "bills": func(f *staffForm) { f.salesScope = ownBills }} {
		try(guest, boss, "stays_longer", "less for an owner who stays, "+name, how)
	}
	if err := s.closeStaff(t.Context(), at(1, guest), boss, version(boss), false); said(err) != "stays_longer" {
		t.Errorf("SYS-02/S21 closes an owner who stays: %v", err)
	}
	if err := s.closeStaff(t.Context(), at(1, guest), books, version(books), false); err != nil {
		t.Errorf("SYS-02/S21 closes somebody else: %v", err)
	}
	if err := s.closeStaff(t.Context(), at(1, guest), books, version(books), true); said(err) != "gives_longer" {
		t.Errorf("SYS-02/S21 opens somebody who stays longer: %v", err)
	}
	// One more role for themselves, not for longer than they are the owner.
	more := func(day *string) func(*staffForm) {
		return func(f *staffForm) { f.roles = append(f.roles, staffRole{Accountant, day}) }
	}
	try(guest, guest, "own_last_day", "another role without a last day", more(nil))
	try(guest, guest, "<nil>", "another role until the same day", more(ptr(last)))

	// Whoever stays may do all of it, but for a last day of their own.
	try(boss, guest, "<nil>", "an owner who stays", func(f *staffForm) { f.roles = []staffRole{{Owner, nil}, {Accountant, ptr(last)}} })
	try(guest, guest, "own_last_day", "the last day of a second role", func(f *staffForm) { f.roles = []staffRole{{Owner, nil}, {Accountant, ptr(after)}} })
	try(boss, guest, "<nil>", "a right less for an owner", rights(false, "refund"))
	try(guest, guest, "<nil>", "an owner gives it back to themselves", rights(true))
}

func TestTimeCountsInTheOtherShopToo(t *testing.T) {
	s, owner := setup(t)
	// both stays for ever in shop 1 and until a day in shop 2. 9, 10 and 11 work in both shops: two owners of shop 2, one
	// who stays longer there and one who does not, and an assistant who stays longer.
	exec(t, owner, `insert into org.staff (organization_id, name) values (1, 'สมมติ เก้า'), (1, 'สมมติ สิบ'), (1, 'สมมติ สิบเอ็ด');
		insert into org.staff_shop (shop_id, staff_id, role, valid_until) values (1, 9, 'assistant', null), (1, 10, 'assistant', null), (1, 11, 'assistant', null),
			(2, 9, 'owner', null), (2, 10, 'owner', '2098-06-30'), (2, 11, 'assistant', '2098-07-01');
		update org.staff_shop set valid_until = '2098-06-30' where staff_id = 5 and shop_id = 2`)
	for id, want := range map[int64]string{9: "works_elsewhere", 10: "<nil>", 11: "works_elsewhere"} {
		if l := form(t, s, at(1, both), id); l.mine != (want == "<nil>") {
			t.Errorf("SYS-02/S21 the list says %v about %d", l.mine, id)
		}
		for name, try := range map[string]func() error{
			"name": func() error {
				return change(t, s, at(1, both), id, func(f *staffForm) { f.name = fmt.Sprint("สมมติ x", id) })
			},
			"number": func() error { return change(t, s, at(1, both), id, licence(ptr(fmt.Sprint("MADE-UP-", id)))) },
			"bills":  func() error { return change(t, s, at(1, both), id, func(f *staffForm) { f.salesScope = ownBills }) },
			"close": func() error {
				return s.closeStaff(t.Context(), at(1, both), id, form(t, s, at(1, both), id).version, false)
			},
		} {
			if got := said(try()); got != want {
				t.Errorf("SYS-02/S21 %s of %d from the other shop: got %s, want %s", name, id, got, want)
			}
		}
	}
	// Opening somebody gives them the other shop back.
	exec(t, owner, "update org.staff set active = false where id = 11")
	if err := s.closeStaff(t.Context(), at(1, both), 11, form(t, s, at(1, both), 11).version, true); said(err) != "works_elsewhere" {
		t.Errorf("SYS-02/S21 opens somebody who stays longer in the other shop: %v", err)
	}
	// Roles here are of this shop alone, and one's own name is one's own.
	if err := change(t, s, at(1, both), 9, roles(Accountant)); err != nil {
		t.Errorf("SYS-02/S21 a role in this shop: %v", err)
	}
	if err := change(t, s, at(1, both), both, func(f *staffForm) { f.name = "สมมติ ห้า" }); err != nil {
		t.Errorf("SYS-02/S21 their own name: %v", err)
	}
}
