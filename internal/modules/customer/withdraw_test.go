package customer

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const given = "select concat_ws(' ', customer_id, version, other_id, other_version, nth, is_withdrawn, said_by, said_at_shop_id, device_id) from customer.customer_different order by id"

// answered is adds for somebody who may, and the numbers in their order.
func (s *Service) answered(t *testing.T, who db.Actor, seen ...int32) []int64 {
	t.Helper()
	added, err := s.adds(t.Context(), who, seen...)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(added)
	return added
}

// undoes withdraws these answers, and gives how many that were or the code of a refusal.
func (s *Service) undoes(t *testing.T, who db.Actor, answers ...int64) string {
	t.Helper()
	n, err := s.withdraw(t.Context(), who, slices.Clone(answers))
	if err != nil {
		return said(t, err)
	}
	return fmt.Sprint(n)
}

// from is what the file with this key shows: of each answer its number, the other file, its name and phone, who said it, and whether that was before a merge.
func (s *Service) from(t *testing.T, who db.Actor, n int) string {
	t.Helper()
	out, err := s.differences(t.Context(), who, keyOf(n))
	if err != nil {
		return said(t, err)
	}
	all := []string{}
	for _, one := range out.Answers {
		end := "-"
		if one.PhoneEnd != nil {
			end = *one.PhoneEnd
		}
		all = append(all, fmt.Sprintf("%d: %s %s %s by %s %t", one.Id, strings.TrimLeft(one.Key.String()[24:], "0"), one.Name, end, *one.SaidBy, one.IsBeforeMerge))
	}
	return strings.Join(all, ", ")
}

func TestWithdrawDifferent(t *testing.T) {
	s, owner := merging(t)
	s.has(t, here, asked(4, "ลูกค้าสมมติ ง", phone), asked(5, "ลูกค้าสมมติ จ", phone))
	on := pharmacist
	on.Device = 1
	equal(t, "CUS-03/S70 by somebody before", s.answered(t, second, 1, 1, 4, 1), []int64{1})
	equal(t, "CUS-03/S70 only the pairs that this one added", s.answered(t, on, 1, 1, 4, 1, 5, 1), []int64{2, 3})
	equal(t, "CUS-03/S70 sent again", s.answered(t, on, 1, 1, 4, 1, 5, 1), []int64{})
	equal(t, "CUS-03/S71 all were answered", s.list(t, pharmacist), "")
	before := rows(t, owner, given)

	change(t, owner, "delete from platform.audit_log")
	equal(t, "CUS-03/S71 those two", s.undoes(t, on, 2, 3), "2")
	equal(t, "CUS-03/S71 they are asked again, and the other answer holds", s.list(t, pharmacist), "phone 0001 5.1 1.1≠4 4.1≠1")
	const withdrawn = ", 1 1 5 1 2 t 4 1 1, 4 1 5 1 2 t 4 1 1"
	equal(t, "CUS-03/S72 rows of their own", rows(t, owner, given), before+withdrawn)
	const events = "select concat_ws(' ', action, entity, entity_id, staff_id) from platform.audit_log order by id"
	traces := "customer.different_withdrawn customer.customer 1 4, customer.different_withdrawn customer.customer 4 4, customer.different_withdrawn customer.customer 5 4"
	equal(t, "CUS-03/S72 in the trace", rows(t, owner, events), traces)
	equal(t, "CUS-03/S73 again", s.undoes(t, on, 2, 3), "0")
	equal(t, "CUS-03/S73 nothing more", rows(t, owner, given)+rows(t, owner, events), before+withdrawn+traces)
	if Sentences[differentWithdrawn] == "" {
		t.Error("CUS-03/S72 no sentence")
	}

	anew := s.answered(t, second, 4, 1, 5, 1, 1, 1)
	equal(t, "CUS-03/S71 answered again", fmt.Sprint(len(anew), s.list(t, pharmacist)), "2")
	equal(t, "CUS-03/S73 an old number does not withdraw the new answer", s.undoes(t, on, 2, 3)+s.list(t, pharmacist), "0")
	equal(t, "CUS-03/S71 withdrawn by somebody else", s.undoes(t, on, anew...)+" "+s.list(t, pharmacist), "2 phone 0001 5.1 1.1≠4 4.1≠1")
	anew = s.answered(t, second, 4, 1, 5, 1)
	equal(t, "CUS-03/S73 one of a file that changed", s.changes(t, here, 5, changed(1, "คนใหม่สมมติ", phone)), "")
	equal(t, "CUS-03/S73 only the one that holds", s.undoes(t, on, anew[0], 1), "1")

	change(t, owner, "insert into customer.customer_different (legal_entity_id, customer_id, version, other_id, other_version, said_by, said_at_shop_id) values (1, 1, 1, 5, 2, 4, 1)")
	id := s.differencesOf(t, 1)
	equal(t, "CUS-03/S72 one from before this release", fmt.Sprint(len(id), " ", s.undoes(t, pharmacist, id...), " ", len(s.differencesOf(t, 1))), "1 1 0")
}

func (s *Service) differencesOf(t *testing.T, n int) (ids []int64) {
	t.Helper()
	out, err := s.differences(t.Context(), pharmacist, keyOf(n))
	if err != nil {
		t.Fatal(err)
	}
	for _, one := range out.Answers {
		ids = append(ids, one.Id)
	}
	return ids
}

func TestDifferencesOfAFile(t *testing.T) {
	s, owner := merging(t)
	s.has(t, here, asked(4, "ลูกค้าสมมติ ง", phone), asked(5, "ลูกค้าสมมติ จ"), asked(6, "ลูกค้าสมมติ ฉ"))
	s.tells(t, 4, 1, 5, 1)
	equal(t, "CUS-03/S74 by somebody else", s.answered(t, second, 1, 1, 4, 1), []int64{2})
	const five, one = "1: 5 ลูกค้าสมมติ จ - by สมมติ เภสัชกร 1 ", "2: 1 ลูกค้าสมมติ ก 0001 by สมมติ เภสัชกร 2 "
	equal(t, "CUS-03/S74 the last one first", s.from(t, pharmacist, 4), one+"false, "+five+"false")
	equal(t, "CUS-03/S74 from the other side", s.from(t, pharmacist, 5), "1: 4 ลูกค้าสมมติ ง 0001 by สมมติ เภสัชกร 1 false")
	equal(t, "CUS-03/S74 nobody said anything", s.from(t, pharmacist, 2), "")

	s.merges(t, 3, 5)
	equal(t, "CUS-03/S75 something was merged into the other one since", s.from(t, pharmacist, 4), one+"false, "+five+"true")
	s.merges(t, 6, 4)
	equal(t, "CUS-03/S75 and into this one, CUS-03/S74 by a merged file", s.from(t, pharmacist, 6), one+"true, "+five+"true")
	equal(t, "CUS-03/S75 split", s.splits(t, pharmacist, 3, 1)+s.splits(t, pharmacist, 6, 2)+s.from(t, pharmacist, 4), one+"false, "+five+"false")
	s.merges(t, 5, 2)
	equal(t, "CUS-03/S75 the other one counts as another file", s.from(t, pharmacist, 4), one+"false")
	equal(t, "CUS-03/S75 changed", s.changes(t, here, 1, changed(1, "คนใหม่สมมติ", phone))+s.from(t, pharmacist, 4), "")

	change(t, owner, `insert into customer.customer (legal_entity_id, key, name, created_shop_id, created_by, updated_by) select 1, gen_random_uuid(), 'สมมติ ' || n, 1, 1, 1 from generate_series(1, 51) n;
		insert into customer.customer_different (legal_entity_id, customer_id, version, other_id, other_version, said_by, said_at_shop_id) select 1, 4, 1, id, 1, 4, 1 from customer.customer where name ~ '^สมมติ [0-9]+$'`)
	out, err := s.differences(t.Context(), pharmacist, keyOf(4))
	if err != nil || len(out.Answers) != 50 || !out.IsMore {
		t.Errorf("CUS-03/S74 no more than 50: %d %t %v", len(out.Answers), out.IsMore, err)
	}
}

func TestWhoMayWithdraw(t *testing.T) {
	s, owner := merging(t)
	s.has(t, others, asked(5, "ลูกค้าสมมติ ของอีกบริษัท"), asked(6, "ลูกค้าสมมติ ของอีกบริษัท ข"))
	equal(t, "CUS-03/S76 an answer here", s.answered(t, pharmacist, 1, 1, 2, 1), []int64{1})
	equal(t, "CUS-03/S76 and one of another legal entity", s.answered(t, otherPharmacist, 5, 1, 6, 1), []int64{2})
	refused := func(what string, who db.Actor, want string) {
		t.Helper()
		equal(t, "CUS-03/S76 "+what, []string{s.from(t, who, 1), s.from(t, who, 9), s.undoes(t, who, 1), s.undoes(t, who, 99)}, []string{want, want, want, want})
	}
	refused("an owner", here, "pharmacist_only")
	refused("a pharmacist who may not see customers", noCustomers, "forbidden")
	for right, want := range map[string]string{"classify-drugs": "pharmacist_only", "view-customers": "forbidden"} {
		change(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, '"+right+"', false)")
		refused(right+" taken away after the request was let in", pharmacist, want)
		change(t, owner, "delete from org.staff_permission where staff_id = 4")
	}
	for _, n := range []int{5, 9} {
		equal(t, "CUS-03/S76 a file of another legal entity, and none", s.from(t, pharmacist, n), "customer_not_found")
	}
	for _, answers := range [][]int64{{2}, {1, 2}, {99}, {1, 99}, {}} {
		equal(t, fmt.Sprint("CUS-03/S76 not there ", answers), s.undoes(t, pharmacist, answers...), "answer_not_found")
	}
	equal(t, "CUS-03/S76 nothing was withdrawn", rows(t, owner, "select count(*) from customer.customer_different"), "2")
	equal(t, "CUS-03/S76 the same twice", s.undoes(t, pharmacist, 1, 1), "1")
	equal(t, "CUS-03/S73 a row that withdraws is no answer", s.undoes(t, pharmacist, 3), "answer_not_found")
	const second = "insert into customer.customer_different (legal_entity_id, customer_id, version, other_id, other_version, nth, said_by, said_at_shop_id) values (1, 1, 1, 2, 1, 2, 4, 1)"
	equal(t, "CUS-03/S73 the database takes one", db.Violated(dbtest.Exec(t, owner, second)), "customer_different_once")
}

// Whoever comes first, both succeed, no row is there twice, and the one who came too late hears it.
func TestWithdrawAtOnce(t *testing.T) {
	s, owner := merging(t)
	takes := func(who db.Actor, id int64) func() string {
		return func() string {
			n, err := s.withdraw(t.Context(), who, []int64{id})
			return fmt.Sprint("withdrew ", n, word(err))
		}
	}
	answers := func() string {
		added, err := s.adds(t.Context(), second, 1, 1, 2, 1)
		return fmt.Sprint("added ", len(added), word(err))
	}
	for range 15 {
		id := s.answered(t, pharmacist, 1, 1, 2, 1)[0]
		equal(t, "CUS-03/S73 withdrawn by two", bothWait(t, owner, takes(pharmacist, id), takes(second, id)), []string{"withdrew 0", "withdrew 1"})
		id = s.answered(t, pharmacist, 1, 1, 2, 1)[0]
		got := bothWait(t, owner, takes(pharmacist, id), answers)
		holds := s.differencesOf(t, 1)
		if len(holds) > 1 || !slices.Equal(got, []string{fmt.Sprint("added ", len(holds)), "withdrew 1"}) {
			t.Fatalf("CUS-03/S73 answered while it is withdrawn: %v, and %d hold", got, len(holds))
		}
		if len(holds) == 1 {
			equal(t, "CUS-03/S73 for the next round", s.undoes(t, pharmacist, holds[0]), "1")
		}
	}
}

// The withdrawal wrote its row and is not saved yet. Who answers now must not hear that it was said before, as that answer ends.
func TestAnswerBeforeTheWithdrawalIsSaved(t *testing.T) {
	s, owner := merging(t)
	id := s.answered(t, pharmacist, 1, 1, 2, 1)[0]
	tx, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := tx.Exec(t.Context(), "lock table platform.audit_log in share mode"); err != nil { // what the withdrawal writes last
		t.Fatal(err)
	}
	withdrew, added := make(chan string, 1), make(chan string, 1)
	wait := func(n string, ended chan string) {
		for end := time.Now().Add(20 * time.Second); rows(t, owner, waiting) != n && len(ended) == 0 && time.Now().Before(end); {
			time.Sleep(10 * time.Millisecond)
		}
	}
	go func() {
		n, err := s.withdraw(t.Context(), pharmacist, []int64{id})
		withdrew <- fmt.Sprint(n, word(err))
	}()
	wait("1", withdrew)
	go func() { all, err := s.adds(t.Context(), second, 1, 1, 2, 1); added <- fmt.Sprint(len(all), word(err)) }()
	wait("2", added)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := soon.From(t, "the withdrawal", withdrew) + " " + soon.From(t, "the answer", added)
	equal(t, "CUS-03/S73 the answer waits for the withdrawal, and holds", fmt.Sprint(got, " ", len(s.differencesOf(t, 1))), "1 1 1")
}
