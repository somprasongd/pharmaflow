package customer

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// Made-up people and customers. Shops 1 and 2 are of one legal entity, and shop 3 of another.
var (
	here   = db.Actor{Shop: 1, Staff: 1, Device: 1}
	branch = db.Actor{Shop: 2, Staff: 2}
	others = db.Actor{Shop: 3, Staff: 3}
)

const phone = "0000000001"

func setup(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	d := dbtest.New(t)
	change(t, d.Owner, `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
		insert into org.shop (legal_entity_id, name) values (1, 'one'), (1, 'two'), (2, 'three');
		insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'), (1, 'สมมติ ผู้ช่วย'), (1, 'สมมติ บริษัทอื่น');
		insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (2, 2, 'assistant'), (3, 3, 'owner');
		insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1);
		insert into org.device_session (shop_id, device_id, staff_id, token_hash) values (1, 1, 1, sha256('made up'))`)
	return New(db.New(d.App)), d.Owner
}

func change(t *testing.T, owner *pgxpool.Pool, sql string) {
	t.Helper()
	if err := dbtest.Exec(t, owner, sql); err != nil {
		t.Fatal(err)
	}
}

func rows(t *testing.T, owner *pgxpool.Pool, sql string) string {
	t.Helper()
	return strings.ReplaceAll(dbtest.Rows(t, owner, sql), "\n", ", ")
}

func equal(t *testing.T, what string, got, want any) {
	t.Helper()
	if g, w := fmt.Sprint(got), fmt.Sprint(want); g != w {
		t.Errorf("%s: %s, want %s", what, g, w)
	}
}

// key is the one that a screen would make: the same for the same n.
func key(n int) uuid.UUID { return uuid.MustParse(fmt.Sprintf("00000000-0000-4000-8000-%012d", n)) }

func asked(n int, name string, phone ...string) customerapi.CustomerAdd {
	in := customerapi.CustomerAdd{Key: key(n), Name: name}
	if len(phone) > 0 {
		in.Phone = &phone[0]
	}
	return in
}

// said is the code of a refusal with the fields that are wrong, or "" for none.
func said(t *testing.T, err error) string {
	t.Helper()
	if err == nil {
		return ""
	}
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok {
		t.Fatal(err)
	}
	text := p.Code
	for _, f := range p.Fields {
		text += " " + f.Name
	}
	return text
}

func (s *Service) has(t *testing.T, who db.Actor, all ...customerapi.CustomerAdd) {
	t.Helper()
	for _, in := range all {
		if err := s.add(t.Context(), who, in); err != nil {
			t.Fatal(err)
		}
	}
}

func changed(version int32, name string, phone ...string) customerapi.CustomerChange {
	in := customerapi.CustomerChange{Version: version, Name: name}
	if len(phone) > 0 {
		in.Phone = &phone[0]
	}
	return in
}

func (s *Service) changes(t *testing.T, who db.Actor, n int, in customerapi.CustomerChange) string {
	t.Helper()
	return said(t, s.change(t.Context(), who, pgtype.UUID{Bytes: key(n), Valid: true}, in))
}

func (s *Service) finds(t *testing.T, who db.Actor, q string) string {
	t.Helper()
	found, err := s.find(t.Context(), who, q)
	if err != nil {
		return said(t, err)
	}
	all := []string{}
	for _, one := range found.Customers {
		end := "-"
		if one.PhoneEnd != nil {
			end = *one.PhoneEnd
		}
		all = append(all, one.Name+" "+end)
	}
	return strings.Join(all, ", ")
}

const files = `select concat_ws(' ', right(c.key::text, 1), c.name, coalesce(c.phone, '-'), c.created_shop_id, coalesce(c.device_id::text, '-'), c.created_by, a.legal_entity_id, a.owner_entity_id)
	from customer.customer c left join customer.customer_access a on a.customer_id = c.id order by c.id`

func TestAddCustomer(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, " ลูกค้าสมมติ  ก ", "000-000 0001"), asked(2, "ลูกค้าสมมติ ข"), asked(3, "ลูกค้าสมมติ ค", "(๐๐๐) ๐๐๐-๐๐๐๒"), asked(4, "ลูกค้าสมมติ ง", "+66 (0)10-000-0003"), asked(5, "ลูกค้าสมมติ จ", " - "))
	s.has(t, branch, asked(6, "ลูกค้าสมมติ ฉ", phone))
	const all = "1 ลูกค้าสมมติ ก 0000000001 1 1 1 1 1, 2 ลูกค้าสมมติ ข - 1 1 1 1 1, 3 ลูกค้าสมมติ ค 0000000002 1 1 1 1 1, 4 ลูกค้าสมมติ ง 0100000003 1 1 1 1 1, 5 ลูกค้าสมมติ จ - 1 1 1 1 1, 6 ลูกค้าสมมติ ฉ 0000000001 2 - 2 1 1"
	equal(t, "CUS-01/S1 CUS-01/S4", rows(t, owner, files), all)

	s.has(t, branch, asked(1, "ลูกค้าสมมติ ก", phone), asked(2, "ลูกค้าสมมติ ข"))
	for _, other := range []customerapi.CustomerAdd{asked(1, "ลูกค้าสมมติ ฮ", phone), asked(1, "ลูกค้าสมมติ ก", "0000000009"), asked(1, "ลูกค้าสมมติ ก"), asked(2, "ลูกค้าสมมติ ข", phone)} {
		equal(t, "CUS-01/S2 another content", said(t, s.add(t.Context(), here, other)), "customer_key_taken")
	}
	for want, in := range map[string]customerapi.CustomerAdd{
		"invalid name":       asked(7, " - ", phone),
		"invalid name phone": asked(7, strings.Repeat("ก", 201), "00000000"),
		"invalid phone":      asked(7, "ลูกค้าสมมติ ช", "0000000001 ต่อ 2"),
	} {
		equal(t, "CUS-01/S3", said(t, s.add(t.Context(), here, in)), want)
	}
	equal(t, "CUS-01/S3 too long", said(t, s.add(t.Context(), here, asked(7, "ลูกค้าสมมติ ช", strings.Repeat("0", 16)))), "invalid phone")
	equal(t, "CUS-01/S3 a phone as the name", said(t, s.add(t.Context(), here, asked(7, "000-000-0001"))), "invalid name")
	equal(t, "CUS-01/S2 CUS-01/S3 nothing changed", rows(t, owner, files), all)
}

func TestSameKeyAtOnce(t *testing.T) {
	s, owner := setup(t)
	err := dbtest.Meanwhile(t, owner, `with c as (insert into customer.customer (legal_entity_id, key, name, created_shop_id, created_by, updated_by) values (1, '`+key(1).String()+`', 'ลูกค้าสมมติ ก', 1, 1, 1) returning id)
		insert into customer.customer_access (legal_entity_id, customer_id, owner_entity_id) select 1, id, 1 from c`, func() error { return s.add(t.Context(), branch, asked(1, "ลูกค้าสมมติ ก")) })
	equal(t, "CUS-01/S2 the other request", err, nil)
	equal(t, "CUS-01/S2", rows(t, owner, files), "1 ลูกค้าสมมติ ก - 1 - 1 1 1")
}

func TestFindCustomers(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ข Madeup", phone), asked(2, "ลูกค้าสมมติ ก"), asked(3, "ลูกค้าสมมติ ค", "0100012345"))
	for q, want := range map[string]string{
		"สมมติ":           "ลูกค้าสมมติ ก -, ลูกค้าสมมติ ข Madeup 0001, ลูกค้าสมมติ ค 2345",
		"สม มติข":         "ลูกค้าสมมติ ข Madeup 0001",
		"MADE ลูกค้า":     "ลูกค้าสมมติ ข Madeup 0001",
		"000-000-0001":    "ลูกค้าสมมติ ข Madeup 0001",
		"00-01":           "ลูกค้าสมมติ ข Madeup 0001",
		"๒๓๔๕":            "ลูกค้าสมมติ ค 2345",
		"1234":            "", // not at its end
		"00012345":        "invalid q",
		"00-0001":         "invalid q",
		"000000001":       "", // all but one of its digits
		"ก า":             "invalid q",
		"ก า ข":           "invalid q",
		"ก สมมติ":         "ลูกค้าสมมติ ก -, ลูกค้าสมมติ ข Madeup 0001, ลูกค้าสมมติ ค 2345",
		"ไม่มีคนนี้":      "",
		"%%":              "invalid q",
		"สม%ติ":           "",
		"ก":               "invalid q",
		"ก ":              "invalid q",
		"123":             "invalid q",
		"1-2-3":           "invalid q",
		"":                "invalid q",
		"--":              "invalid q",
		"+66 10 001 2345": "ลูกค้าสมมติ ค 2345",
	} {
		equal(t, "CUS-01/S5 "+q, s.finds(t, here, q), want)
	}
	equal(t, "CUS-01/S5 too long", s.finds(t, here, strings.Repeat("ก", 101)), "invalid q")
	change(t, owner, `insert into customer.customer (legal_entity_id, key, name, created_shop_id, created_by, updated_by) select 1, gen_random_uuid(), 'คนที่ ' || n, 1, 1, 1 from generate_series(1, 20) n`)
	for _, more := range []bool{false, true} {
		if more {
			s.has(t, here, asked(4, "คนที่ 21"))
		}
		found, err := s.find(t.Context(), here, "คนที่")
		equal(t, "CUS-01/S5 no more than 20", fmt.Sprint(len(found.Customers), found.IsMore, err), fmt.Sprint(20, more, nil))
	}
}

// The same as in web/src/local/phone.test.ts.
func TestOnePhone(t *testing.T) {
	for typed, want := range map[string]string{
		"080-000-0000": "0800000000", "+66 80 000 0000": "0800000000", "+66 (0)80 000 0000": "0800000000", "66800000000": "0800000000", "660800000000": "0800000000",
		"0066 80 000 0000": "0800000000", "๘๐๐๐๐๐๐๐๐": "0800000000", "6620000000": "020000000", "006620000000": "020000000", "660000000": "0660000000",
		"66100000000": "66100000000", "6680000000": "6680000000", "200000000": "200000000", "080000000": "080000000", "+1 200 000 0000": "12000000000", "+685 000000": "685000000",
	} {
		digits, isAbroad, ok := digitsOf(typed)
		equal(t, "CUS-01/S23 "+typed, fmt.Sprintf("%s %t", phoneOf(digits, isAbroad), ok), want+" true")
	}
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", "66800000000"), asked(2, "ลูกค้าสมมติ ข", "+685 000000"))
	for q, want := range map[string]string{
		"0800000000": "ลูกค้าสมมติ ก 0000", "800000000": "ลูกค้าสมมติ ก 0000", "0066800000000": "ลูกค้าสมมติ ก 0000", "+66800000000": "ลูกค้าสมมติ ก 0000",
		"+685000000": "ลูกค้าสมมติ ข 0000", "685000000": "ลูกค้าสมมติ ข 0000", "0685000000": "",
	} {
		equal(t, "CUS-01/S23 found by "+q, s.finds(t, here, q), want)
	}
	equal(t, "CUS-01/S23 as the file shows it", s.changes(t, here, 2, changed(1, "คนใหม่สมมติ", "685000000")), "")
	nbsp := "\u00a0"
	equal(t, "CUS-01/S29 pasted with what nobody sees", s.changes(t, here, 2, changed(2, "คนใหม่สมมติ", "685"+nbsp+"000"+nbsp+"000\u200b")), "")
	equal(t, "CUS-01/S29 it is as it was", rows(t, owner, "select phone from customer.customer where key = '"+key(2).String()+"'"), "685000000")
	equal(t, "CUS-01/S29 one of Thailand, pasted", s.finds(t, here, "66"+nbsp+"80\u200b"+nbsp+"000"+nbsp+"0000"), "ลูกค้าสมมติ ก 0000")
	equal(t, "CUS-01/S23 one of Thailand after all", s.changes(t, here, 2, changed(2, "คนใหม่สมมติ", "0685000000")), "")
	equal(t, "CUS-01/S23 what it was", rows(t, owner, before+" desc"), "2 คนใหม่สมมติ 685000000 1, 2 ลูกค้าสมมติ ข 685000000 1")
}

func TestOfTheLegalEntity(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone))
	equal(t, "CUS-01/S6 another branch finds it", s.finds(t, branch, phone), "ลูกค้าสมมติ ก 0001")
	one, err := s.open(t.Context(), branch, pgtype.UUID{Bytes: key(1), Valid: true})
	equal(t, "CUS-01/S6 and opens it", fmt.Sprint(one.Name, *one.Phone, err), fmt.Sprint("ลูกค้าสมมติ ก", phone, nil))

	equal(t, "CUS-01/S6 by phone", s.finds(t, others, phone), "")
	equal(t, "CUS-01/S6 by name", s.finds(t, others, "สมมติ"), "")
	_, real := s.open(t.Context(), others, pgtype.UUID{Bytes: key(1), Valid: true})
	_, none := s.open(t.Context(), others, pgtype.UUID{Bytes: key(2), Valid: true})
	equal(t, "CUS-01/S6 no file", said(t, real), "customer_not_found")
	equal(t, "CUS-01/S6 the same answer as for no file", real, none)
	s.has(t, others, asked(1, "ลูกค้าสมมติ ของอีกบริษัท", phone))
	equal(t, "CUS-01/S6 its own", s.finds(t, others, phone), "ลูกค้าสมมติ ของอีกบริษัท 0001")
	equal(t, "CUS-01/S6 not that of the others", s.finds(t, here, phone), "ลูกค้าสมมติ ก 0001")

	change(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (2, 2, 'view-customers', false)")
	for n, name := range map[int]string{1: "ลูกค้าสมมติ ก", 2: "ลูกค้าสมมติ ข"} {
		equal(t, "CUS-01/S7 taken away after the request was let in, with a file and without", s.add(t.Context(), branch, asked(n, name)), org.ErrForbidden)
		_, err := s.open(t.Context(), branch, pgtype.UUID{Bytes: key(n), Valid: true})
		equal(t, "CUS-01/S7 nor opened", err, org.ErrForbidden)
		equal(t, "CUS-01/S7 nor found", s.finds(t, branch, name), "forbidden")
	}
}

func TestOpenCustomer(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone), asked(2, "ลูกค้าสมมติ ข"))
	one, err := s.open(t.Context(), here, pgtype.UUID{Bytes: key(1), Valid: true})
	if err != nil {
		t.Fatal(err)
	}
	equal(t, "CUS-01/S8", fmt.Sprint(one.Name, *one.Phone, *one.AddedBy, time.Since(one.AddedAt) < time.Hour), fmt.Sprint("ลูกค้าสมมติ ก", phone, "สมมติ เจ้าของ", true))
	two, err := s.open(t.Context(), branch, pgtype.UUID{Bytes: key(2), Valid: true})
	equal(t, "CUS-01/S8 no phone is not known", fmt.Sprint(two.Phone == nil, err), "true <nil>")
	_, _ = s.open(t.Context(), others, pgtype.UUID{Bytes: key(1), Valid: true})
	const trace = `select concat_ws(' ', action, entity, entity_id, staff_id, coalesce(before, after)::text, array_to_string(other_columns, '+')) from platform.audit_log where staff_id is not null order by id`
	equal(t, "CUS-01/S8 who did what, and no values", rows(t, owner, trace), "customer.added customer.customer 1 1, customer.added customer.customer_access 1 1, customer.added customer.customer 2 1, customer.added customer.customer_access 2 1, customer.opened customer.customer 1 1, customer.opened customer.customer 2 2")
	for _, action := range []string{customerAdded, customerOpened} {
		if Sentences[action] == "" {
			t.Errorf("CUS-01/S8 no sentence for %s", action)
		}
	}
	change(t, owner, "revoke execute on function platform.trace_event(text, text, text, bigint) from pharmaflow_app")
	one, err = s.open(t.Context(), here, pgtype.UUID{Bytes: key(1), Valid: true})
	if err == nil || one.Name != "" || one.Phone != nil {
		t.Errorf("CUS-01/S8 without an entry nobody sees it: %v %v", one, err)
	}
}

const before = `select concat_ws(' ', customer_id, name, coalesce(phone, '-'), created_by) from customer.customer_change order by id`

func TestChangeCustomer(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone), asked(2, "ลูกค้าสมมติ ข", "0000000002"))
	equal(t, "CUS-01/S16 by another branch, to a phone that another file has", s.changes(t, branch, 1, changed(1, " คนใหม่สมมติ ", "000-000-0002")), "")
	equal(t, "CUS-01/S16 a phone that is not known any more", s.changes(t, here, 1, changed(2, "คนใหม่สมมติ")), "")
	equal(t, "CUS-01/S16 found by what it is now", s.finds(t, here, "คนใหม่"), "คนใหม่สมมติ -")
	equal(t, "CUS-01/S16 not by what it was", s.finds(t, here, "สมมติก"), "")
	equal(t, "CUS-01/S16 nor by the phone", s.finds(t, here, phone), "")
	one, err := s.open(t.Context(), here, pgtype.UUID{Bytes: key(1), Valid: true})
	if err != nil {
		t.Fatal(err)
	}
	was := []string{}
	for _, each := range one.Changes {
		was = append(was, each.Name, *each.Phone, *each.ChangedBy)
	}
	equal(t, "CUS-01/S16 what it was, the last one first", was, []string{"คนใหม่สมมติ", "0000000002", "สมมติ เจ้าของ", "ลูกค้าสมมติ ก", phone, "สมมติ ผู้ช่วย"})
	equal(t, "CUS-01/S16 the file", fmt.Sprint(one.Name, one.Phone == nil, one.Version, one.HasOlderChanges, time.Since(one.Changes[0].ChangedAt) < time.Hour), fmt.Sprint("คนใหม่สมมติ", true, 3, false, true))
	equal(t, "CUS-01/S16 the rules of adding", s.changes(t, here, 1, changed(3, "000-000-0001", "12")), "invalid name phone")

	equal(t, "CUS-01/S17 from what was there before", s.changes(t, here, 1, changed(2, "คนใหม่สมมติ", phone)), "changed")
	for _, in := range []customerapi.CustomerChange{changed(3, "คนใหม่สมมติ"), changed(2, "คนใหม่สมมติ", " - ")} { // nothing differs, and sent again
		equal(t, "CUS-01/S17 as it is already", s.changes(t, here, 1, in), "")
	}
	equal(t, "CUS-01/S17 no more than two changes", rows(t, owner, before), "1 ลูกค้าสมมติ ก 0000000001 2, 1 คนใหม่สมมติ 0000000002 1")
	equal(t, "CUS-01/S18 which fields, and no values", rows(t, owner, `select concat_ws(' ', entity, staff_id, coalesce(before, after)::text, array_to_string(other_columns, '+')) from platform.audit_log where action = 'customer.changed' order by id`),
		"customer.customer 2 name+name_key+phone, customer.customer 1 phone")
	if Sentences[customerChanged] == "" {
		t.Error("CUS-01/S18 no sentence")
	}

	change(t, owner, `insert into customer.customer_change (legal_entity_id, customer_id, name) select 1, 2, 'สมมติ ' || n from generate_series(1, 51) n`)
	two, err := s.open(t.Context(), here, pgtype.UUID{Bytes: key(2), Valid: true})
	equal(t, "CUS-01/S16 the last 50, by nobody that is known", fmt.Sprint(len(two.Changes), two.HasOlderChanges, two.Changes[0].Name, two.Changes[0].ChangedBy == nil, err), fmt.Sprint(50, true, "สมมติ 51", true, nil))
}

func TestChangeAtOnce(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone))
	err := dbtest.Meanwhile(t, owner, "update customer.customer set name = 'คนแรกสมมติ', version = version + 1", func() error {
		return s.change(t.Context(), here, pgtype.UUID{Bytes: key(1), Valid: true}, changed(1, "คนหลังสมมติ", phone))
	})
	equal(t, "CUS-01/S17 the one who came after", said(t, err), "changed")
	equal(t, "CUS-01/S17 the first one stays", s.finds(t, here, phone), "คนแรกสมมติ 0001")
	equal(t, "CUS-01/S17", rows(t, owner, "select name from customer.customer_change"), "ลูกค้าสมมติ ก")
}

func TestWhoMayChange(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone))
	for n := range 2 { // 1 has a file, and 2 has none
		for _, in := range []customerapi.CustomerChange{changed(1, "คนใหม่สมมติ"), changed(9, "คนใหม่สมมติ"), changed(1, "ลูกค้าสมมติ ก", phone)} {
			equal(t, "CUS-01/S19 another legal entity, with a file and without", s.changes(t, others, n+1, in), "customer_not_found")
		}
	}
	change(t, owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (2, 2, 'view-customers', false)")
	for n := range 2 {
		equal(t, "CUS-01/S19 taken away after the request was let in, with a file and without", s.changes(t, branch, n+1, changed(9, "คนใหม่สมมติ")), "forbidden")
	}
	equal(t, "CUS-01/S19 nothing changed", rows(t, owner, files)+rows(t, owner, before), "1 ลูกค้าสมมติ ก 0000000001 1 1 1 1 1")
}

func TestServerOnlyAdds(t *testing.T) {
	s, owner := setup(t)
	s.has(t, here, asked(1, "ลูกค้าสมมติ ก", phone))
	for _, sql := range []string{
		"update customer.customer set key = gen_random_uuid()", "update customer.customer set created_by = 2", "delete from customer.customer", "update customer.customer_access set revoked_at = now()", "delete from customer.customer_access",
		"insert into customer.customer_change (legal_entity_id, customer_id, name) values (1, 1, 'x')", "update customer.customer_change set name = 'x'", "delete from customer.customer_change",
		"insert into customer.customer_access (legal_entity_id, customer_id, owner_entity_id) values (2, 1, 1)",
	} {
		err := dbtest.Write(t, s.db, here, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
		if err == nil || !strings.Contains(err.Error(), "42501") {
			t.Errorf("CUS-01/S9 CUS-01/S18 %s: %v", sql, err)
		}
	}
	if err := dbtest.Exec(t, owner, "insert into customer.customer_access (legal_entity_id, customer_id, owner_entity_id) values (2, 1, 1)"); db.Violated(err) != "customer_access_of_owner" {
		t.Errorf("CUS-01/S9 access without a consent: %v", err)
	}
}
