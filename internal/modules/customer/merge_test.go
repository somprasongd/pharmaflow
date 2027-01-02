package customer

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// The pharmacists: one of each legal entity, a second one in the other branch, and one who may not see customers.
var (
	pharmacist      = db.Actor{Shop: 1, Staff: 4}
	second          = db.Actor{Shop: 2, Staff: 5}
	otherPharmacist = db.Actor{Shop: 3, Staff: 6}
	noCustomers     = db.Actor{Shop: 1, Staff: 7}
)

func merging(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	s, owner := setup(t)
	change(t, owner, `insert into org.staff (organization_id, name, license_no) select 1, 'สมมติ เภสัชกร ' || n, 'ภ.0000' || n from generate_series(1, 4) n;
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 4, 'pharmacist'), (2, 5, 'pharmacist'), (3, 6, 'pharmacist'), (1, 7, 'pharmacist');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 7, 'view-customers', false)`)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone), asked(2, "ลูกค้าสมมติ ข", "0000000002"), asked(3, "ลูกค้าสมมติ ค"))
	return s.Counting(func(context.Context, db.Actor, pgtype.UUID, time.Time) (*int64, error) { return nil, nil }), owner
}

func keyOf(n int) pgtype.UUID { return pgtype.UUID{Bytes: key(n), Valid: true} }

func (s *Service) asks(t *testing.T, who db.Actor, from, into int, seen ...string) (customerapi.CustomerMergeRefused, string) {
	t.Helper()
	in := customerapi.CustomerMerge{IntoKey: key(into)}
	if len(seen) > 0 {
		in.Seen = &seen[0]
	}
	ask, err := s.merge(t.Context(), who, keyOf(from), in)
	return ask, said(t, err) + ask.Code
}

// seen is what who looked at both has to confirm.
func (s *Service) seen(t *testing.T, from, into int) string {
	t.Helper()
	ask, got := s.asks(t, pharmacist, from, into)
	if got != "confirm_required" || ask.Seen == "" {
		t.Fatalf("nothing to confirm: %s", got)
	}
	return ask.Seen
}

func (s *Service) merges(t *testing.T, from, into int) {
	t.Helper()
	if _, got := s.asks(t, pharmacist, from, into, s.seen(t, from, into)); got != "" {
		t.Fatal(got)
	}
}

func (s *Service) splits(t *testing.T, who db.Actor, n int, merge int64) string {
	t.Helper()
	return said(t, s.split(t.Context(), who, keyOf(n), merge))
}

// file is what a file shows: whether another one was asked for, and what is merged into it.
func (s *Service) file(t *testing.T, n int) string {
	t.Helper()
	one, err := s.open(t.Context(), here, keyOf(n))
	if err != nil {
		t.Fatal(err)
	}
	text := fmt.Sprint(one.Key.String()[35:], " ", one.Name, " ", one.IsMerged)
	for _, m := range one.Merged {
		end := "-"
		if m.Phone != nil {
			end = *m.Phone
		}
		text += fmt.Sprintf(", %s %s %s %t by %s %t", m.Key.String()[35:], m.Name, end, m.MainChanged, *m.MergedBy, time.Since(m.MergedAt) < time.Hour)
	}
	return text
}

const (
	merges = "select concat_ws(' ', customer_id, into_id, created_by, undone_by) from customer.customer_merge order by id"
	whole  = "select c::text from customer.customer c order by id"
	traced = "select concat_ws(' ', action, entity, entity_id, staff_id, change) from platform.audit_log where staff_id >= 4 order by id"
)

func TestLookBeforeTheMerge(t *testing.T) {
	s, owner := merging(t)
	ask, got := s.asks(t, pharmacist, 1, 2)
	equal(t, "CUS-03/S1", fmt.Sprintf("%s %s %s, %s %s", got, ask.File.Name, *ask.File.Phone, ask.Into.Name, *ask.Into.Phone), "confirm_required ลูกค้าสมมติ ก 0000000001, ลูกค้าสมมติ ข 0000000002")
	equal(t, "CUS-03/S1 who saw both", rows(t, owner, traced), "customer.opened customer.customer 1 4 event, customer.opened customer.customer 2 4 event")
	if none, _ := s.asks(t, pharmacist, 3, 2); none.File.Phone != nil {
		t.Error("CUS-03/S1 a phone that is not known")
	}

	swapped, got := s.asks(t, pharmacist, 2, 1, ask.Seen)
	equal(t, "CUS-03/S2 the other one as the main one", got, "confirm_required")
	for _, one := range []struct {
		what string
		then func()
	}{
		{"this one changed", func() { s.changes(t, here, 1, changed(1, "ลูกค้าสมมติ ก", "0000000009")) }},
		{"the main one changed", func() { s.changes(t, here, 2, changed(1, "คนใหม่สมมติ")) }},
		{"something was merged into the main one", func() { s.merges(t, 3, 2) }},
		{"and split from it", func() { equal(t, "CUS-03/S9 split", s.splits(t, pharmacist, 3, 1), "") }},
	} {
		was := ask.Seen
		one.then()
		ask, got = s.asks(t, pharmacist, 1, 2, was)
		if got != "confirm_required" || ask.Seen == was {
			t.Errorf("CUS-03/S2 %s: %s", one.what, got)
		}
	}
	equal(t, "CUS-03/S2 as it is now", *ask.File.Phone+" "+ask.Into.Name, "0000000009 คนใหม่สมมติ")
	equal(t, "CUS-03/S1 CUS-03/S2 none of these merged them", rows(t, owner, merges), "3 2 4 4")
	_, got = s.asks(t, pharmacist, 1, 2, ask.Seen)
	equal(t, "CUS-03/S2 confirmed", got+" "+rows(t, owner, merges), " 3 2 4 4, 1 2 4")
	_, got = s.asks(t, pharmacist, 2, 1, swapped.Seen)
	equal(t, "CUS-03/S5 the other way round", got, "main_merged")

	change(t, owner, "revoke execute on function platform.trace_event(text, text, text, bigint) from pharmaflow_app")
	ask, err := s.merge(t.Context(), pharmacist, keyOf(3), customerapi.CustomerMerge{IntoKey: key(2)})
	if err == nil || ask.File != nil || ask.Into != nil || ask.Seen != "" {
		t.Errorf("CUS-03/S1 without an entry nobody sees them: %v %v", ask, err)
	}
}

func TestWhoMayMerge(t *testing.T) {
	s, owner := merging(t)
	seen := s.seen(t, 1, 2)
	s.merges(t, 3, 2)
	refused := func(what string, who db.Actor, want string) {
		t.Helper()
		for _, from := range []int{1, 3, 8} { // a file, one that was merged, and none
			_, got := s.asks(t, who, from, 2)
			_, sure := s.asks(t, who, from, 2, seen)
			equal(t, "CUS-03/S3 "+what, fmt.Sprint(got, " ", sure, " ", s.splits(t, who, from, 1), " ", s.splits(t, who, from, 99)), strings.Join([]string{want, want, want, want}, " "))
		}
	}
	refused("an owner", here, "pharmacist_only")
	refused("an assistant", branch, "pharmacist_only")
	refused("a pharmacist who may not see customers", noCustomers, "forbidden")
	for right, want := range map[string]string{"classify-drugs": "pharmacist_only", "view-customers": "forbidden"} {
		change(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, '"+right+"', false)")
		refused(right+" taken away after the request was let in", pharmacist, want)
		change(t, owner, "delete from org.staff_permission where staff_id = 4")
	}

	s.has(t, others, asked(5, "ลูกค้าสมมติ ของอีกบริษัท"), asked(6, "ลูกค้าสมมติ ของอีกบริษัท ข"))
	for _, one := range []struct {
		what       string
		who        db.Actor
		from, into int
	}{
		{"the first of another legal entity", pharmacist, 5, 2}, {"the main one of another", pharmacist, 1, 5}, {"both of another", otherPharmacist, 1, 2}, {"the first is not there", pharmacist, 8, 2}, {"the main one is not there", pharmacist, 1, 8},
	} {
		ask, err := s.merge(t.Context(), one.who, keyOf(one.from), customerapi.CustomerMerge{IntoKey: key(one.into), Seen: &seen})
		equal(t, "CUS-03/S4 "+one.what, fmt.Sprint(ask, err), fmt.Sprint(customerapi.CustomerMergeRefused{}, errNoCustomer))
	}
	for what, got := range map[string]string{"of another legal entity": s.splits(t, otherPharmacist, 3, 1), "that is not there": s.splits(t, otherPharmacist, 3, 99), "of another file": s.splits(t, pharmacist, 1, 1)} {
		equal(t, "CUS-03/S4 split one "+what, got, "merge_not_found")
	}
	equal(t, "CUS-03/S3 CUS-03/S4 nothing changed", rows(t, owner, merges), "3 2 4")
}

func TestMergedFile(t *testing.T) {
	s, owner := merging(t)
	before, old := rows(t, owner, whole), s.seen(t, 1, 2)
	s.merges(t, 1, 2)
	traces := rows(t, owner, traced)
	equal(t, "CUS-03/S12 the numbers of both", traces[strings.Index(traces, "customer.merged"):], "customer.merged customer.customer_merge 1 4 insert, customer.merged customer.customer 1 4 event, customer.merged customer.customer 2 4 event")
	_, got := s.asks(t, second, 1, 2, old)
	equal(t, "CUS-03/S10 sent again, or by somebody else", got+rows(t, owner, traced), traces)
	equal(t, "CUS-03/S6 no file changed", rows(t, owner, whole), before)
	const main = "2 ลูกค้าสมมติ ข %t, 1 ลูกค้าสมมติ ก 0000000001 false by สมมติ เภสัชกร 1 true"
	equal(t, "CUS-03/S6 by the old key", s.file(t, 1), fmt.Sprintf(main, true))
	equal(t, "CUS-03/S6 the main one", s.file(t, 2), fmt.Sprintf(main, false))

	for _, one := range []struct {
		from, into int
		want       string
	}{{1, 1, "same_customer"}, {1, 3, "merged"}, {3, 1, "main_merged"}, {2, 3, "is_main"}} {
		_, got := s.asks(t, pharmacist, one.from, one.into)
		equal(t, "CUS-03/S5", got, one.want)
	}

	for q, want := range map[string]string{"สมมติก": "ลูกค้าสมมติ ข 0002 as ลูกค้าสมมติ ก", phone: "ลูกค้าสมมติ ข 0002 as ลูกค้าสมมติ ก", "0001": "ลูกค้าสมมติ ข 0002 as ลูกค้าสมมติ ก", "0002": "ลูกค้าสมมติ ข 0002", "ลูกค้า": "ลูกค้าสมมติ ข 0002, ลูกค้าสมมติ ค -"} {
		found, err := s.find(t.Context(), here, q)
		got := s.finds(t, here, q)
		if err != nil || len(found.Customers) == 0 {
			t.Fatalf("CUS-03/S7 %s: %v", q, err)
		} else if as := found.Customers[0].FoundAs; as != nil {
			got += " as " + *as
		}
		equal(t, "CUS-03/S7 "+q, got, want)
	}

	both, err := s.find(t.Context(), here, "ลูกค้า")
	if err != nil || both.Customers[0].MergedKeys == nil || !slices.Equal(*both.Customers[0].MergedKeys, []uuid.UUID{key(1)}) || both.Customers[1].MergedKeys != nil {
		t.Errorf("POS-04/S51 which files count as each: %v %v", both, err)
	}

	err = s.change(t.Context(), here, keyOf(1), changed(1, "คนใหม่สมมติ"))
	it, _ := errors.AsType[mergedInto](err)
	equal(t, "CUS-03/S8 with the key of the main one", said(t, err)+" "+it.main.String(), "merged "+key(2).String())
	equal(t, "CUS-03/S8 the same that it is", s.changes(t, here, 1, changed(1, "ลูกค้าสมมติ ก", phone)), "merged")
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone))
	equal(t, "CUS-03/S8 added again with another name", said(t, s.add(t.Context(), here, asked(1, "ลูกค้าสมมติ ข", "0000000002"))), "customer_key_taken")
	equal(t, "CUS-03/S8 nothing changed", rows(t, owner, whole), before)
	equal(t, "CUS-03/S8 the main one", s.changes(t, here, 2, changed(1, "คนใหม่สมมติ", "0000000002")), "")
	s.merges(t, 3, 2)
	equal(t, "CUS-03/S5 two in one, CUS-03/S9 changed since the first", s.file(t, 2), "2 คนใหม่สมมติ false, 1 ลูกค้าสมมติ ก 0000000001 true by สมมติ เภสัชกร 1 true, 3 ลูกค้าสมมติ ค - false by สมมติ เภสัชกร 1 true")

	change(t, owner, "delete from platform.audit_log")
	for range 2 {
		equal(t, "CUS-03/S9 CUS-03/S10 split, and again", s.splits(t, second, 1, 1), "")
	}
	equal(t, "CUS-03/S10 CUS-03/S12 once in the trace", rows(t, owner, traced), "customer.split customer.customer_merge 1 5 update, customer.split customer.customer 1 5 event, customer.split customer.customer 2 5 event")
	equal(t, "CUS-03/S9 the files", s.file(t, 1)+" | "+s.file(t, 2), "1 ลูกค้าสมมติ ก false | 2 คนใหม่สมมติ false, 3 ลูกค้าสมมติ ค - false by สมมติ เภสัชกร 1 true")
	equal(t, "CUS-03/S9 found by itself", s.finds(t, here, phone)+" "+s.changes(t, here, 1, changed(1, "ลูกค้าสมมติ ก", phone)), "ลูกค้าสมมติ ก 0001 ")
	_, got = s.asks(t, pharmacist, 1, 2, old)
	equal(t, "CUS-03/S10 an old confirmation after the split", got+" "+rows(t, owner, merges), "confirm_required 1 2 4 5, 3 2 4")
	if text := rows(t, owner, "select a::text from platform.audit_log a"); strings.Contains(text, "สมมติ") || strings.Contains(text, phone) {
		t.Errorf("CUS-03/S12 a name or a phone: %s", text)
	}
	if Sentences[customerMerged] == "" || Sentences[customerSplit] == "" {
		t.Error("CUS-03/S12 no sentence")
	}
}

// What a file shows of the others, and what the module of the sale says of their bills.
func TestMergedFileAndItsBills(t *testing.T) {
	s, owner := merging(t)
	bills := map[string]int64{"1": 4, "2": 7}
	asked := ""
	s = s.Counting(func(_ context.Context, who db.Actor, key pgtype.UUID, since time.Time) (*int64, error) {
		if who.Staff == second.Staff {
			return nil, nil
		}
		n := key.String()[35:]
		asked += fmt.Sprint(n, " ", !since.IsZero(), " ")
		return new(bills[n]), nil
	})
	equal(t, "CUS-03/S6 changed before", s.changes(t, here, 1, changed(1, "คนใหม่สมมติ", phone)), "")
	s.merges(t, 3, 2)
	looks := func(who db.Actor) customerapi.CustomerMergeRefused { ask, _ := s.asks(t, who, 1, 2); return ask }
	ask := looks(pharmacist)
	equal(t, "CUS-03/S14", fmt.Sprint(*ask.File.Bills, " ", ask.File.Files, " ", *ask.Into.Bills, " ", ask.Into.Files), "4 0 7 1")
	if none := looks(second); none.File.Bills != nil || none.Into.Bills != nil {
		t.Error("CUS-03/S14 who may see no bills learns how many there are")
	}
	for _, n := range []string{"1", "2"} {
		bills[n]++
		_, got := s.asks(t, pharmacist, 1, 2, ask.Seen)
		equal(t, "CUS-03/S14 a new bill of "+n, got, "confirm_required")
		ask = looks(pharmacist)
	}
	_, got := s.asks(t, pharmacist, 1, 2, ask.Seen)
	equal(t, "CUS-03/S14 as it is now", got, "")

	change(t, owner, "delete from platform.audit_log")
	asked = ""
	one, err := s.open(t.Context(), here, keyOf(1))
	if err != nil {
		t.Fatal(err)
	}
	equal(t, "CUS-03/S17 how many stay with the main one", fmt.Sprint(*one.Merged[0].MainBills, " ", *one.Merged[1].MainBills, " ", asked), "8 8 2 true 2 true ")
	equal(t, "CUS-03/S6 no changes of the merged one", len(one.Changes), 0)
	equal(t, "CUS-03/S6 every file that was seen", rows(t, owner, "select concat_ws(' ', action, entity_id) from platform.audit_log order by id"), "customer.opened 2, customer.opened 3, customer.opened 1")
	if one, err = s.open(t.Context(), second, keyOf(1)); err != nil || one.Merged[0].MainBills != nil {
		t.Errorf("CUS-03/S17 who may see no bills: %v", err)
	}
	failing := s.Counting(func(context.Context, db.Actor, pgtype.UUID, time.Time) (*int64, error) {
		return nil, errors.New("made up")
	})
	if one, err = failing.open(t.Context(), here, keyOf(1)); err == nil || one.Name != "" {
		t.Errorf("CUS-03/S17 not counted, and nobody is told: %v", err)
	}

	equal(t, "CUS-03/S9 split", s.splits(t, pharmacist, 1, 2), "")
	one, err = s.open(t.Context(), here, keyOf(1))
	equal(t, "CUS-03/S6 its changes after the split", fmt.Sprint(len(one.Changes), err), "1 <nil>")
	s.merges(t, 1, 2)
	equal(t, "CUS-03/S10 by the number of the merge before", s.splits(t, pharmacist, 1, 2)+" "+rows(t, owner, "select count(*) from customer.customer_merge where customer_id = 1 and undone_at is null"), "changed 1")
}

const waiting = "select count(distinct l.pid) from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()"

// bothWait runs the two while another connection holds the files, and lets go when PostgreSQL makes both wait.
func bothWait(t *testing.T, owner *pgxpool.Pool, calls ...func() string) []string {
	t.Helper()
	tx, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := tx.Exec(t.Context(), "select from customer.customer order by id for update"); err != nil {
		t.Fatal(err)
	}
	answers := make(chan string, len(calls))
	for _, call := range calls {
		go func() { answers <- call() }()
	}
	for end := time.Now().Add(20 * time.Second); rows(t, owner, waiting) != fmt.Sprint(len(calls)); time.Sleep(10 * time.Millisecond) {
		if len(answers) > 0 || time.Now().After(end) {
			t.Error("CUS-03/S11 one of them does not wait")
			break
		}
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	all := []string{soon.From(t, "one", answers), soon.From(t, "the other", answers)}
	slices.Sort(all)
	return all
}

// word is said for a goroutine, which may not end the test.
func word(err error) string {
	if err == nil {
		return ""
	}
	return strings.TrimPrefix(err.Error(), "problem: ")
}

func TestMergeAtOnce(t *testing.T) {
	s, owner := merging(t)
	confirms := func(who db.Actor, from, into int, seen string) func() string {
		return func() string {
			ask, err := s.merge(t.Context(), who, keyOf(from), customerapi.CustomerMerge{IntoKey: key(into), Seen: &seen})
			return ask.Code + word(err)
		}
	}
	seen := s.seen(t, 1, 2)
	equal(t, "CUS-03/S11 the same by two", bothWait(t, owner, confirms(pharmacist, 1, 2, seen), confirms(second, 1, 2, seen)), []string{"", ""})
	equal(t, "CUS-03/S11 one merge", rows(t, owner, "select count(*) from customer.customer_merge"), "1")
	split := func(who db.Actor) func() string {
		return func() string { return word(s.split(t.Context(), who, keyOf(1), 1)) }
	}
	equal(t, "CUS-03/S11 split by two", bothWait(t, owner, split(pharmacist), split(second)), []string{"", ""})
	equal(t, "CUS-03/S11 split once", rows(t, owner, "select count(*) from platform.audit_log where action = 'customer.split'"), "3")

	equal(t, "CUS-03/S11 each into the other", bothWait(t, owner, confirms(pharmacist, 1, 2, s.seen(t, 1, 2)), confirms(second, 2, 1, s.seen(t, 2, 1))), []string{"", "main_merged"})
	equal(t, "CUS-03/S11 one of them holds", rows(t, owner, "select count(*) from customer.customer_merge where undone_at is null"), "1")
	change(t, owner, "update customer.customer_merge set undone_at = now(), undone_by = 4 where undone_at is null")

	seen = s.seen(t, 1, 2)
	got := ""
	if err := dbtest.Meanwhile(t, owner, "update customer.customer set name = 'คนใหม่สมมติ', version = version + 1 where id = 2", func() error { got = confirms(pharmacist, 1, 2, seen)(); return nil }); err != nil {
		t.Fatal(err)
	}
	equal(t, "CUS-03/S11 the main one changes meanwhile", got, "confirm_required")
	if err := dbtest.Meanwhile(t, owner, "insert into customer.customer_merge (legal_entity_id, customer_id, into_id, into_version, created_by) values (1, 1, 2, 2, 4)", func() error {
		got = s.changes(t, here, 1, changed(1, "คนหลังสมมติ"))
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "CUS-03/S11 changed while it is merged", got+" "+rows(t, owner, "select name from customer.customer where id = 1"), "merged ลูกค้าสมมติ ก")
}

func TestDatabaseKeepsMerges(t *testing.T) {
	s, owner := merging(t)
	s.has(t, others, asked(5, "ลูกค้าสมมติ ของอีกบริษัท"))
	s.merges(t, 1, 2)
	for _, sql := range []string{"delete from customer.customer_merge", "update customer.customer_merge set into_id = 3", "update customer.customer_merge set customer_id = 3", "update customer.customer_merge set created_by = 1"} {
		err := dbtest.Write(t, s.db, pharmacist, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
		if err == nil || !strings.Contains(err.Error(), "42501") {
			t.Errorf("CUS-03/S13 %s: %v", sql, err)
		}
	}
	insert := func(entity, from, into int) string {
		return fmt.Sprintf("insert into customer.customer_merge (legal_entity_id, customer_id, into_id, into_version, created_by) values (%d, %d, %d, 1, 4)", entity, from, into)
	}
	for sql, want := range map[string]string{insert(1, 3, 3): "customer_merge_one_step", insert(1, 3, 1): "customer_merge_one_step", insert(1, 2, 3): "customer_merge_one_step", insert(1, 1, 3): "customer_merge_once",
		insert(1, 3, 4): "customer_merge_legal_entity_id_into_id_fkey", insert(2, 3, 4): "customer_merge_legal_entity_id_customer_id_fkey"} {
		equal(t, "CUS-03/S13 "+sql, db.Violated(dbtest.Exec(t, owner, sql)), want)
	}
	const undo = "update customer.customer_merge set undone_at = now(), undone_by = 4"
	change(t, owner, undo)
	equal(t, "CUS-03/S13 split twice", db.Violated(dbtest.Exec(t, owner, undo)), "customer_merge_undone_once")
	equal(t, "CUS-03/S13 a chain at one moment", db.Violated(dbtest.Meanwhile(t, owner, insert(1, 1, 2), func() error { return dbtest.Exec(t, owner, insert(1, 2, 3)) })), "customer_merge_one_step")
}
