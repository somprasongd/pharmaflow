package customer

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerdb"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const (
	shared  = "0000000077"
	answers = "select concat_ws(' ', customer_id, version, other_id, other_version, said_by, said_at_shop_id, device_id) from customer.customer_different order by id"
)

// list is what a pharmacist sees of the groups: what they share, and of each file its number, version, whom it was found as and from whom it is different.
func (s *Service) list(t *testing.T, who db.Actor) string {
	t.Helper()
	page, err := s.alike(t.Context(), who, nil)
	if err != nil {
		return said(t, err)
	}
	all := []string{}
	for _, g := range page.Groups {
		text := string(g.By)
		if g.PhoneEnd != nil {
			text += " " + *g.PhoneEnd
		}
		for _, one := range g.Customers {
			text += fmt.Sprintf(" %s.%d", strings.TrimLeft(one.Key.String()[24:], "0"), one.Version)
			if one.FoundAs != nil {
				text += " as " + *one.FoundAs
			}
			for _, other := range one.DifferentFrom {
				text += "≠" + strings.TrimLeft(other.String()[24:], "0")
			}
		}
		all = append(all, text)
	}
	return strings.Join(all, ", ")
}

// differs says that these are different people: of each its number and the version that was seen.
func (s *Service) differs(ctx context.Context, who db.Actor, seen ...int32) error {
	_, err := s.adds(ctx, who, seen...)
	return err
}

// adds is differs with the numbers of the answers that were not there before.
func (s *Service) adds(ctx context.Context, who db.Actor, seen ...int32) ([]int64, error) {
	in := []customerapi.DifferentCustomer{}
	for one := range slices.Chunk(seen, 2) {
		in = append(in, customerapi.DifferentCustomer{Key: key(int(one[0])), Version: one[1]})
	}
	return s.differ(ctx, who, in)
}

func (s *Service) tells(t *testing.T, seen ...int32) {
	t.Helper()
	equal(t, "CUS-03/S53 they are different people", said(t, s.differs(t.Context(), pharmacist, seen...)), "")
}

func TestAlikeFiles(t *testing.T) {
	s, owner := merging(t)
	equal(t, "CUS-03/S50 nobody is alike, and two have no phone", s.list(t, pharmacist), "")
	s.has(t, here, asked(4, "ลูกค้า สมมติก"), asked(5, "ลูกค้าสมมติ กก"), asked(6, "Made Up", shared), asked(7, "แม่สมมติ", shared), asked(8, "MADEUP", shared))
	const all = "name 1.1 4.1, phone 0077 6.1 7.1 8.1"
	equal(t, "CUS-03/S50 the same name or phone, CUS-03/S51 one group, and not again by the name of 6 and 8", s.list(t, second), all)
	page, err := s.alike(t.Context(), pharmacist, nil)
	if err != nil {
		t.Fatal(err)
	}
	first := page.Groups[0].Customers
	equal(t, "CUS-03/S50 what it shows", fmt.Sprint(first[0].Name, " ", *first[0].PhoneEnd, ", ", first[1].Name, " ", first[1].PhoneEnd == nil, page.Next == nil), "ลูกค้าสมมติ ก 0001, ลูกค้า สมมติก true true")
	equal(t, "CUS-03/S50 nobody merged them", rows(t, owner, merges), "")

	s.tells(t, 6, 1, 7, 1)
	equal(t, "CUS-03/S51 some of the group", s.list(t, pharmacist), "name 1.1 4.1, phone 0077 8.1 6.1≠7 7.1≠6")
	s.tells(t, 8, 1, 7, 1, 6, 1)
	s.tells(t, 4, 1, 1, 1)
	equal(t, "CUS-03/S51 CUS-03/S53 all of them", s.list(t, pharmacist), "")
	equal(t, "CUS-03/S53 who, where and the versions", rows(t, owner, answers), "6 1 7 1 4 1, 6 1 8 1 4 1, 7 1 8 1 4 1, 1 1 4 1 4 1")

	s.has(t, here, asked(9, "ลูกสมมติ", shared))
	equal(t, "CUS-03/S53 a new one comes first", s.list(t, pharmacist), "phone 0077 9.1 6.1≠7≠8 7.1≠6≠8 8.1≠6≠7")
	s.tells(t, 9, 1, 6, 1, 7, 1, 8, 1)
	equal(t, "CUS-03/S53 changed", s.changes(t, here, 7, changed(1, "แม่ใหม่สมมติ", shared)), "")
	equal(t, "CUS-03/S53 the one that changed", s.list(t, pharmacist), "phone 0077 7.2 6.1≠8≠9 8.1≠6≠9 9.1≠6≠8")
	equal(t, "CUS-03/S53 changed back", s.changes(t, here, 7, changed(2, "แม่สมมติ", shared)), "")
	equal(t, "CUS-03/S53 as it was, and asked again", s.list(t, pharmacist), "phone 0077 7.3 6.1≠8≠9 8.1≠6≠9 9.1≠6≠8")
	equal(t, "CUS-03/S53 another phone", s.changes(t, here, 7, changed(3, "แม่สมมติ", "0000000078")), "")
	equal(t, "CUS-03/S53 they have nothing in common any more", s.list(t, pharmacist), "")
}

func TestAlikeAndMerged(t *testing.T) {
	s, owner := merging(t) // 1, 2 and 3 have nothing in common
	s.has(t, here, asked(4, "ลูกค้าสมมติ ง", phone), asked(5, "ลูกค้าสมมติ จ", phone))
	s.merges(t, 4, 1)
	s.merges(t, 5, 2)
	equal(t, "CUS-03/S52 by a file that was merged", s.list(t, pharmacist), "phone 0001 1.1 2.1 as ลูกค้าสมมติ จ")
	s.tells(t, 1, 1, 2, 1)
	equal(t, "CUS-03/S55 while they are merged", s.list(t, pharmacist), "")
	s.merges(t, 3, 2)
	equal(t, "CUS-03/S55 something else was merged since", s.list(t, pharmacist), "")
	equal(t, "CUS-03/S55 split", s.splits(t, pharmacist, 5, 2), "")
	equal(t, "CUS-03/S55 nobody compared 5 by itself", s.list(t, pharmacist), "phone 0001 1.1 5.1")
	s.tells(t, 1, 1, 5, 1)
	s.has(t, here, asked(6, "ลูกค้าสมมติ ฉ"))
	s.merges(t, 5, 6)
	equal(t, "CUS-03/S55 it went to another main file", s.list(t, pharmacist), "phone 0001 1.1 6.1 as ลูกค้าสมมติ จ")
	equal(t, "CUS-03/S55 split", s.splits(t, pharmacist, 5, 4), "")
	equal(t, "CUS-03/S55 as it was said before the merge", s.list(t, pharmacist), "")
	s.merges(t, 5, 1)
	equal(t, "CUS-03/S55 merged although they were different", s.list(t, pharmacist)+" "+rows(t, owner, answers), " 1 1 2 1 4 1, 1 1 5 1 4 1")
}

func TestDifferentAgainAndAtOnce(t *testing.T) {
	s, owner := merging(t)
	s.has(t, here, asked(4, "ลูกค้าสมมติ ง", phone), asked(5, "ลูกค้าสมมติ จ", phone))
	by := func(who db.Actor, seen ...int32) func() string {
		return func() string { return word(s.differs(t.Context(), who, seen...)) }
	}
	equal(t, "CUS-03/S54 by two at once", bothWait(t, owner, by(pharmacist, 1, 1, 4, 1), by(second, 4, 1, 1, 1)), []string{"", ""})
	const events = "select string_agg(concat_ws(' ', entity, entity_id), ', ' order by id) from platform.audit_log where action = 'customer.different'"
	equal(t, "CUS-03/S54 and again", by(pharmacist, 1, 1, 4, 1)()+rows(t, owner, "select count(*) from customer.customer_different"), "1")
	equal(t, "CUS-03/S54 CUS-03/S59 once in the trace", rows(t, owner, events), "customer.customer 1, customer.customer 4")

	got := ""
	if err := dbtest.Meanwhile(t, owner, "update customer.customer set name = 'คนใหม่สมมติ', version = version + 1 where id = 5", func() error { got = by(pharmacist, 1, 1, 4, 1, 5, 1)(); return nil }); err != nil {
		t.Fatal(err)
	}
	equal(t, "CUS-03/S54 one changes meanwhile", got, "changed")
	s.merges(t, 5, 2)
	equal(t, "CUS-03/S54 one was merged", by(pharmacist, 1, 1, 5, 2)(), "changed")
	for what, seen := range map[string][]int32{"none": {}, "one": {1, 1}, "the same twice": {1, 1, 1, 1}} {
		equal(t, "CUS-03/S57 "+what, said(t, s.differs(t.Context(), pharmacist, seen...)), "invalid customers")
	}
	s.has(t, others, asked(6, "ลูกค้าสมมติ ก", phone))
	for _, seen := range [][]int32{{1, 1, 6, 1}, {1, 1, 9, 1}, {1, 9, 9, 1}} { // of another legal entity, not there, and the other one changed too
		equal(t, "CUS-03/S57 a file that is not there", said(t, s.differs(t.Context(), pharmacist, seen...)), "customer_not_found")
	}
	if saved := rows(t, owner, answers); saved != "1 1 4 1 4 1" && saved != "1 1 4 1 5 2" { // whichever of the two came first
		t.Errorf("CUS-03/S54 CUS-03/S57 nothing of these was saved: %s", saved)
	}
	equal(t, "CUS-03/S57 another legal entity sees none", s.list(t, otherPharmacist), "")
	equal(t, "CUS-03/S57 and is not in the group", s.list(t, pharmacist), "phone 0001 2.1 as คนใหม่สมมติ 1.1≠4 4.1≠1")
	if text := rows(t, owner, "select a::text from platform.audit_log a"); strings.Contains(text, "สมมติ") || strings.Contains(text, phone) || Sentences[customersDiffer] == "" {
		t.Errorf("CUS-03/S59 a name or a phone, or no sentence: %s", text)
	}
}

func TestWhoMaySayDifferent(t *testing.T) {
	s, owner := merging(t)
	refused := func(what string, who db.Actor, want string) {
		t.Helper()
		got := []string{s.list(t, who)}
		for _, seen := range [][]int32{{1, 1, 4, 1}, {1, 1, 9, 1}, {}} { // files that may be there, one that is not, and nothing
			got = append(got, said(t, s.differs(t.Context(), who, seen...)))
		}
		equal(t, "CUS-03/S56 "+what, got, []string{want, want, want, want})
	}
	for range 2 { // without anybody who is alike, and with
		refused("an owner", here, "pharmacist_only")
		refused("a pharmacist who may not see customers", noCustomers, "forbidden")
		for right, want := range map[string]string{"classify-drugs": "pharmacist_only", "view-customers": "forbidden"} {
			change(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, '"+right+"', false)")
			refused(right+" taken away after the request was let in", pharmacist, want)
			change(t, owner, "delete from org.staff_permission where staff_id = 4")
		}
		s.has(t, here, asked(4, "ลูกค้าสมมติ ง", phone))
	}
	equal(t, "CUS-03/S56 nothing was saved", rows(t, owner, answers), "")

	s.tells(t, 1, 1, 4, 1)
	s.has(t, others, asked(5, "ลูกค้าสมมติ ของอีกบริษัท"))
	for _, sql := range []string{"delete from customer.customer_different", "update customer.customer_different set version = 2", "insert into customer.customer_different (customer_id, version, other_id, other_version, said_by) values (1, 2, 4, 1, 1)"} {
		err := dbtest.Write(t, s.db, pharmacist, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
		if err == nil || !strings.Contains(err.Error(), "42501") {
			t.Errorf("CUS-03/S59 %s: %v", sql, err)
		}
	}
	const insert = "insert into customer.customer_different (legal_entity_id, customer_id, version, other_id, other_version, said_by, said_at_shop_id) values (1, %d, 1, %d, 1, 4, 1)"
	for sql, want := range map[string]string{fmt.Sprintf(insert, 1, 5): "customer_different_legal_entity_id_other_id_fkey", fmt.Sprintf(insert, 4, 1): "customer_different_lower_first", fmt.Sprintf(insert, 1, 4): "customer_different_once"} {
		equal(t, "CUS-03/S59 "+sql, db.Violated(dbtest.Exec(t, owner, sql)), want)
	}
}

func TestPagesOfAlikeFiles(t *testing.T) {
	s, owner := merging(t)
	// 21 pairs, and 25 with one phone.
	change(t, owner, `insert into customer.customer (legal_entity_id, key, name, phone, created_shop_id, created_by, updated_by)
		select 1, gen_random_uuid(), case when n <= 42 then 'สมมติคู่ ' || (n + 1) / 2 else 'สมมติ ' || n end, case when n > 42 then '`+shared+`' end, 1, 1, 1 from generate_series(1, 67) n`)
	one, err := s.alike(t.Context(), pharmacist, nil)
	if err != nil || len(one.Groups) != 20 || one.Next == nil || one.Groups[0].Customers[0].Name != "สมมติคู่ 1" {
		t.Fatalf("CUS-03/S58 the first page: %d %v", len(one.Groups), err)
	}
	s.has(t, here, asked(9, "สมมติคู่ 3")) // it joins a group of the first page, and moves none
	two, err := s.alike(t.Context(), pharmacist, one.Next)
	if err != nil || len(two.Groups) != 2 || two.Next != nil || two.Groups[0].Customers[0].Name != "สมมติคู่ 21" || len(two.Groups[1].Customers) != 20 || !two.Groups[1].IsMore || two.Groups[0].IsMore {
		t.Errorf("CUS-03/S58 the other page: %+v %v", two, err)
	}
	n := int64(0)
	if err := s.db.Read(t.Context(), pharmacist, func(ctx context.Context, r db.Reader) (err error) { n, err = CountAlike(ctx, r); return err }); err != nil || n != 22 {
		t.Errorf("CUS-03/S60 %d groups wait: %v", n, err)
	}
}

// Whoever shares a phone with many: to answer about those on the page gets to the end.
func TestEveryAnswerGetsFurther(t *testing.T) {
	rows, different := []customerdb.ListAlikeRow{}, pairs{}
	for id := range int64(90) {
		rows = append(rows, customerdb.ListAlikeRow{Place: 2, ID: id + 1})
	}
	for said := 0; ; said++ {
		groups := groupsOf(rows, different)
		if len(groups) == 0 {
			break
		}
		before := len(different)
		page := groups[0][:min(len(groups[0]), inAlikeGroup)]
		for _, one := range page {
			for _, other := range page {
				if one.ID != other.ID {
					different[[2]int64{one.ID, other.ID}] = true
				}
			}
		}
		if len(different) == before {
			t.Fatalf("CUS-03/S58 after %d answers the next one is about nobody new", said)
		}
	}
	if len(different) != 90*89 {
		t.Errorf("CUS-03/S58 %d are compared", len(different)/2)
	}
}
