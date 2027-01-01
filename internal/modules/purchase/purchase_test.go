package purchase

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Made-up people: 1 works in shop 1, and 2 in shop 2 of another legal entity of the group.
const people = `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two');
	insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'), (1, 'สมมติ บริษัทอื่น');
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (2, 2, 'owner')`

const madeUpTaxID = "0999999999999" // no number of an ID card begins with 0

var (
	owner  = db.Actor{Shop: 1, Staff: 1}
	branch = db.Actor{Shop: 2, Staff: 2}
)

func setup(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	d := dbtest.New(t)
	run(t, d.Owner, people)
	return New(db.New(d.App), stock.New(db.New(d.App)).Undoing(cameBack)), d.Owner
}

// cameBack goes by movements that name the line of the bill itself: there are no bills here.
func cameBack(ctx context.Context, r db.Reader, _ []string, lots []int64) (map[stock.TookFrom]int32, error) {
	all := map[stock.TookFrom]int32{}
	found, err := r.Query(ctx, "select ref, lot_id, qty_delta from stock.stock_movement where type = 'return' and lot_id = any ($1)", lots)
	if err != nil {
		return nil, err
	}
	var of stock.TookFrom
	var n int32
	_, err = pgx.ForEachRow(found, []any{&of.Ref, &of.Lot, &n}, func() error { all[of] += n; return nil })
	return all, err
}

func run(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), sql); err != nil {
		t.Fatal(err)
	}
}

func rows(t *testing.T, pool *pgxpool.Pool, sql string) string {
	t.Helper()
	found, err := pool.Query(t.Context(), sql)
	if err != nil {
		t.Fatal(err)
	}
	all, err := pgx.CollectRows(found, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(all, ", ")
}

func equal(t *testing.T, what string, got, want any) {
	t.Helper()
	if g, w := fmt.Sprint(got), fmt.Sprint(want); g != w {
		t.Errorf("%s: %s, want %s", what, g, w)
	}
}

// refused is the code of a refusal with the fields that are wrong, or "" for none.
func refused(t *testing.T, err error) string {
	t.Helper()
	if err == nil {
		return ""
	}
	p, ok := errors.AsType[*problem.Problem](err)
	if !ok {
		t.Fatal(err)
	}
	said := p.Code
	for _, f := range p.Fields {
		said += " " + f.Name
	}
	return said
}

func (s *Service) add(t *testing.T, who db.Actor, name string) purchaseapi.SupplierAdded {
	t.Helper()
	added, err := s.addSupplier(t.Context(), who, purchaseapi.SupplierDetails{Name: name})
	if err != nil {
		t.Fatal(err)
	}
	return added
}

func (s *Service) get(t *testing.T, id int64) purchaseapi.Supplier {
	t.Helper()
	one, err := s.supplier(t.Context(), owner, id)
	if err != nil {
		t.Fatal(err)
	}
	return one
}

// licensed adds a licence whose last day is this many days from the Thai day of today, or is not known.
func (s *Service) licensed(t *testing.T, pool *pgxpool.Pool, supplier int64, no string, days *int) int64 {
	t.Helper()
	var day *string
	if days != nil {
		day = new(rows(t, pool, fmt.Sprintf("select (org.today() + %d)::text", *days)))
	}
	id, err := s.addLicense(t.Context(), owner, supplier, purchaseapi.SupplierLicenseAdd{LicenseNo: no, ExpiresOn: day})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func (s *Service) list(t *testing.T, p purchaseapi.ListSuppliersParams) string {
	t.Helper()
	page, err := s.suppliers(t.Context(), owner, p)
	if err != nil {
		return refused(t, err)
	}
	names := []string{}
	for _, one := range page.Suppliers {
		names = append(names, one.Name)
	}
	return strings.Join(names, ", ")
}

func TestAddSupplier(t *testing.T) {
	s, pool := setup(t)
	equal(t, "BUY-03/S1", s.add(t, owner, "  บริษัท สมมติ ยา Made-Up  "), "{1 true false}")
	one := s.get(t, 1)
	equal(t, "BUY-03/S1 nothing else is known", one.Details == purchaseapi.SupplierDetails{Name: "บริษัท สมมติ ยา Made-Up"} && one.CreditDays == nil && len(one.Licenses) == 0 && one.LicenseStatus == purchaseapi.LicenseMissing, true)
	for _, name := range []string{"บริษัท สมมติ ยา Made-Up", "บริษัทสมมติยา made-up", "บริษัท  สมมติ\u00a0ยา MADE-UP"} {
		equal(t, "BUY-03/S2 "+name, s.add(t, branch, name), "{1 false false}")
	}
	full := purchaseapi.SupplierDetails{Name: "สมมติ ค้าส่ง", TaxId: new("0-9999-99999-99-๙"), Phone: new("000-000-0000"), Contact: new("สมมติ ผู้แทน"), Address: new("สมมติ 1"), FdaPartnerType: new("สมมติ ประเภท"), FdaPartnerCode: new("MADE-UP-1")}
	second, err := s.addSupplier(t.Context(), owner, full)
	if err != nil {
		t.Fatal(err)
	}
	kept := s.get(t, second.Id).Details
	equal(t, "BUY-03/S1 BUY-03/S4 all of it", strings.Join([]string{kept.Name, *kept.TaxId, *kept.Phone, *kept.Contact, *kept.Address, *kept.FdaPartnerType, *kept.FdaPartnerCode}, "|"),
		"สมมติ ค้าส่ง|"+madeUpTaxID+"|000-000-0000|สมมติ ผู้แทน|สมมติ 1|สมมติ ประเภท|MADE-UP-1")
	s.add(t, owner, "สมมติค้าส่ง")
	equal(t, "BUY-03/S2 what it has stays", *s.get(t, second.Id).Details.Phone, "000-000-0000")
	if err := s.retire(t.Context(), owner, 1, true); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-03/S2 retired", s.add(t, owner, "บริษัท สมมติ ยา Made-Up"), "{1 false true}")
	equal(t, "BUY-03/S2 it stays retired", s.get(t, 1).IsRetired, true)

	long := new(strings.Repeat("ก", 501))
	_, err = s.addSupplier(t.Context(), owner, purchaseapi.SupplierDetails{Name: " - ", TaxId: new("123"), Phone: long, Contact: long, Address: long, FdaPartnerType: long, FdaPartnerCode: long})
	equal(t, "BUY-03/S4", refused(t, err), "invalid name taxId phone contact address fdaPartnerType fdaPartnerCode")
	equal(t, "BUY-03/S4 nothing was saved", rows(t, pool, "select count(*)::text from purchase.supplier"), 2)
}

// othersWait returns when another connection to this database waits for a lock, or has answered without that.
func othersWait(t *testing.T, pool *pgxpool.Pool, answer <-chan string) error {
	t.Helper()
	const waits = "select count(*)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()"
	for end := time.Now().Add(20 * time.Second); rows(t, pool, waits) == "0" && len(answer) == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			return errors.New("the other device does not wait")
		}
	}
	return nil
}

func TestTwoChangeOneSupplier(t *testing.T) {
	s, pool := setup(t)
	s.add(t, owner, "สมมติ หนึ่ง")
	answer := make(chan string, 1)
	if err := s.change(t.Context(), owner, org.ReceiveGoods, 1, supplierChanged, func(ctx context.Context, q *purchasedb.Queries, _ purchasedb.ReadSupplierRow) (func() error, error) {
		return func() error {
			if err := q.SaveSupplier(ctx, purchasedb.SaveSupplierParams{ID: 1, Name: "สมมติ หนึ่ง", Phone: new("000-1"), By: owner.Staff}); err != nil {
				return err
			}
			go func() {
				err := s.changeSupplier(t.Context(), branch, 1, 1, purchaseapi.SupplierDetails{Name: "สมมติ หนึ่ง", Phone: new("000-2")})
				answer <- fmt.Sprint(errors.Is(err, errChanged), err)
			}()
			return othersWait(t, pool, answer)
		}, nil
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-03/S19", soon.From(t, "the other device", answer), fmt.Sprint(true, errChanged))
	equal(t, "BUY-03/S19 the first one stays", *s.get(t, 1).Details.Phone, "000-1")
}

func TestSameNameAtOnce(t *testing.T) {
	s, pool := setup(t)
	answer := make(chan string, 1)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, supplierAdded, ""); err != nil {
			return err
		}
		if _, err := purchasedb.New(tx).AddSupplier(ctx, purchasedb.AddSupplierParams{Name: "สมมติ พร้อมกัน", By: owner.Staff}); err != nil {
			return err
		}
		go func() {
			added, err := s.addSupplier(t.Context(), branch, purchaseapi.SupplierDetails{Name: "สมมติพร้อมกัน"})
			answer <- fmt.Sprint(added, err)
		}()
		return othersWait(t, pool, answer)
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-03/S3", soon.From(t, "the other device", answer), "{1 false false} <nil>")
	equal(t, "BUY-03/S3", rows(t, pool, "select name from purchase.supplier"), "สมมติ พร้อมกัน")
}

func TestChangeSupplier(t *testing.T) {
	s, pool := setup(t)
	s.add(t, owner, "สมมติ หนึ่ง")
	s.add(t, owner, "สมมติ สอง")
	change := func(version int32, d purchaseapi.SupplierDetails) string {
		return refused(t, s.changeSupplier(t.Context(), branch, 1, version, d))
	}
	next := purchaseapi.SupplierDetails{Name: "สมมติ หนึ่ง", Phone: new("000-1"), Contact: new("สมมติ ลับ")}
	equal(t, "BUY-03/S5", change(1, next), "")
	equal(t, "BUY-03/S5 sent again", change(1, next), "")
	equal(t, "BUY-03/S5 somebody was first", change(1, purchaseapi.SupplierDetails{Name: "สมมติ สาม"}), "changed")
	equal(t, "BUY-03/S5 a name that is taken", change(2, purchaseapi.SupplierDetails{Name: "สมมติสอง"}), "invalid details.name")
	equal(t, "BUY-03/S4", change(2, purchaseapi.SupplierDetails{TaxId: new("1")}), "invalid details.name details.taxId")
	equal(t, "BUY-03/S5", s.get(t, 1).Version == 2 && *s.get(t, 1).Details.Phone == "000-1", true)
	equal(t, "BUY-03/S5 there is none", refused(t, s.changeSupplier(t.Context(), owner, 9, 1, next)), "supplier_not_found")

	days := func(version int32, n *int32) string {
		return refused(t, s.changeCreditDays(t.Context(), owner, 1, version, n))
	}
	for _, wrong := range []int32{-1, 366} {
		equal(t, "BUY-03/S17", days(2, &wrong), "invalid creditDays")
	}
	equal(t, "BUY-03/S17", days(2, new(int32(0))), "")
	equal(t, "BUY-03/S17 0 is known", *s.get(t, 1).CreditDays, 0)
	equal(t, "BUY-03/S17 somebody was first", days(2, new(int32(30))), "changed")
	equal(t, "BUY-03/S17 not known", days(3, nil), "")
	equal(t, "BUY-03/S17 not known", s.get(t, 1).CreditDays == nil, true)

	s.licensed(t, pool, 1, "MADE-UP", nil)
	before := s.get(t, 1)
	for _, retire := range []bool{true, true, false, false} {
		if err := s.retire(t.Context(), owner, 1, retire); err != nil {
			t.Fatal(err)
		}
		inUse, retired := "สมมติ สอง, สมมติ หนึ่ง", ""
		if retire {
			inUse, retired = "สมมติ สอง", "สมมติ หนึ่ง"
		}
		if before.IsRetired = retire; !reflect.DeepEqual(s.get(t, 1), before) {
			t.Errorf("BUY-03/S6 what is known about it stays: %+v, want %+v", s.get(t, 1), before)
		}
		equal(t, "BUY-03/S6", s.list(t, purchaseapi.ListSuppliersParams{})+"|"+s.list(t, purchaseapi.ListSuppliersParams{Retired: new(true)}), inUse+"|"+retired)
	}
	equal(t, "BUY-03/S6 the server removes nothing", rows(t, pool, `select concat_ws(' ', t, has_table_privilege('pharmaflow_app', t, 'delete'), has_table_privilege('pharmaflow_app', t, 'truncate'))
		from unnest(array['purchase.supplier', 'purchase.supplier_license']) t`), "purchase.supplier f f, purchase.supplier_license f f")

	equal(t, "BUY-03/S16 who did what to which row", rows(t, pool, `select concat_ws(' ', staff_id, action, change, entity_id, other_columns) from platform.audit_log where entity = 'purchase.supplier' and entity_id = 1 order by id`),
		"1 supplier.added insert 1, 2 supplier.changed update 1 {contact,phone}, 1 supplier.days_changed update 1, 1 supplier.days_changed update 1, 1 supplier.retired update 1, 1 supplier.resumed update 1")
	equal(t, "BUY-03/S16 nothing about a person", rows(t, pool, `select count(*)::text from platform.audit_log l where l::text ~ 'สมมติ|000-1'`), 0)
	equal(t, "BUY-03/S16 the old values", rows(t, pool, "select concat_ws(' ', supplier_id, created_by, name, coalesce(phone, 'null')) from purchase.supplier_change"), "1 2 สมมติ หนึ่ง null")
}

func TestLicenses(t *testing.T) {
	s, pool := setup(t)
	s.add(t, owner, "สมมติ หนึ่ง")
	s.add(t, owner, "สมมติ สอง")
	status := func(what string, want LicenseStatus) {
		t.Helper()
		if err := s.db.Read(t.Context(), branch, func(ctx context.Context, r db.Reader) error {
			got, err := LicenseOf(ctx, r, 1)
			equal(t, what, got, Standing{License: want})
			return err
		}); err != nil {
			t.Error(what, err)
		}
		equal(t, what+" on the page", s.get(t, 1).LicenseStatus, want)
	}
	retire := func(license int64) string { return refused(t, s.retireLicense(t.Context(), owner, 1, license)) }
	status("BUY-03/S9 none", LicenseMissing)
	expired := s.licensed(t, pool, 1, "MADE-UP ก/1", new(-1))
	status("BUY-03/S9 yesterday", LicenseExpired)
	undated := s.licensed(t, pool, 1, "MADE-UP 2", nil)
	status("BUY-03/S10 one has no day", LicenseExpiryUnknown)
	equal(t, "BUY-03/S7 sent again", s.licensed(t, pool, 1, "made-up 2", nil), undated)
	today := s.licensed(t, pool, 1, "MADE-UP 2", new(0))
	status("BUY-03/S9 the last day", LicenseValid)
	equal(t, "BUY-03/S7 sent again", s.licensed(t, pool, 1, "MADE-UP 2", new(0)), today)
	shown := ""
	for _, l := range s.get(t, 1).Licenses {
		shown += fmt.Sprintln(l.Id, l.LicenseNo, l.ExpiresOn != nil, l.IsExpired, l.IsRetired)
	}
	equal(t, "BUY-03/S7 BUY-03/S8 all are there", shown, fmt.Sprintf("%d MADE-UP 2 true false false\n%d MADE-UP ก/1 true true false\n%d MADE-UP 2 false false true\n", today, expired, undated))
	equal(t, "BUY-03/S8", retire(today)+retire(today), "")
	status("BUY-03/S8 it does not count", LicenseExpired)
	equal(t, "BUY-03/S8", retire(expired), "")
	status("BUY-03/S9 none in use", LicenseMissing)
	equal(t, "BUY-03/S16 the licences", rows(t, pool, `select concat_ws(' ', staff_id, action, change, entity_id - (select min(id) from purchase.supplier_license), before ->> 'license_no', after ->> 'license_no', after ->> 'retired_by') from platform.audit_log where entity = 'purchase.supplier_license' order by id`),
		"1 supplier.license_added insert 0 MADE-UP ก/1, 1 supplier.license_added insert 1 MADE-UP 2, 1 supplier.license_added update 1 1, 1 supplier.license_added insert 2 MADE-UP 2, 1 supplier.license_retired update 2 1, 1 supplier.license_retired update 0 1")
	equal(t, "BUY-03/S8 of another supplier", retire(s.licensed(t, pool, 2, "MADE-UP 3", nil)), "license_not_found")

	for _, one := range []struct{ no, day, want string }{
		{" ", "2026-02-30", "invalid licenseNo expiresOn"}, {"MADE-UP", "2569-12-31", "invalid expiresOn"}, {"MADE-UP", "31/12/2026", "invalid expiresOn"}, {"MADE-UP", "1999-12-31", "invalid expiresOn"},
	} {
		_, err := s.addLicense(t.Context(), owner, 1, purchaseapi.SupplierLicenseAdd{LicenseNo: one.no, ExpiresOn: &one.day})
		equal(t, "BUY-03/S7 "+one.day, refused(t, err), one.want)
	}
	limit := farthest(time.Now())
	for _, one := range []struct {
		day  time.Time
		want string
	}{{limit, ""}, {limit.AddDate(0, 0, 1), "invalid expiresOn"}, {limit.AddDate(170, 0, 0), "invalid expiresOn"}} {
		_, err := s.addLicense(t.Context(), owner, 2, purchaseapi.SupplierLicenseAdd{LicenseNo: "MADE-UP 4", ExpiresOn: new(one.day.Format(time.DateOnly))})
		equal(t, "BUY-03/S18 "+one.day.Format(time.DateOnly), refused(t, err), one.want)
	}
	// 20:00 on the last day of the year in London is the next year in Thailand.
	equal(t, "BUY-03/S18 the Thai day", farthest(time.Date(2026, 12, 31, 20, 0, 0, 0, time.UTC)).Format(time.DateOnly), "2037-01-01")
	if err := s.retire(t.Context(), owner, 2, true); err != nil {
		t.Fatal(err)
	}
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		got, err := LicenseOf(ctx, r, 2)
		equal(t, "BUY-03/S11 retired", got, Standing{LicenseValid, true})
		return err
	}); err != nil {
		t.Error(err)
	}
	err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		_, err := LicenseOf(ctx, r, 9)
		return err
	})
	equal(t, "BUY-03/S11 there is none", refused(t, err), "supplier_not_found")
}

func TestListSuppliers(t *testing.T) {
	s, pool := setup(t)
	run(t, pool, `insert into purchase.supplier (organization_id, name, tax_id) select 1, 'Made-up ' || lpad(n::text, 2, '0'), case when n = 7 then '`+madeUpTaxID+`' end from generate_series(1, 51) n`)
	s.licensed(t, pool, 1, "MADE-UP", new(-1))
	s.licensed(t, pool, 2, "MADE-UP", new(30))
	s.licensed(t, pool, 3, "MADE-UP", nil)
	first, err := s.suppliers(t.Context(), branch, purchaseapi.ListSuppliersParams{}) // the other shop has the same ones
	if err != nil || len(first.Suppliers) != 50 || first.Next == nil {
		t.Fatalf("BUY-03/S12 BUY-03/S15 the first page: %d, %v", len(first.Suppliers), err)
	}
	equal(t, "BUY-03/S12 the last page", s.list(t, purchaseapi.ListSuppliersParams{Page: first.Next}), "Made-up 51")
	for q, want := range map[string]string{"MADE-UP 5": "Made-up 05, Made-up 15, Made-up 25, Made-up 35, Made-up 45, Made-up 50, Made-up 51", "made-up07": "Made-up 07", madeUpTaxID: "", "up 88": "", "0_7": "", "%": "invalid q", "a b c d e f g h i j k": "invalid q", "-": "invalid q"} {
		equal(t, "BUY-03/S12 "+q, s.list(t, purchaseapi.ListSuppliersParams{Q: &q}), want)
	}
	equal(t, "BUY-03/S12", s.list(t, purchaseapi.ListSuppliersParams{License: new(purchaseapi.FilterExpired)}), "Made-up 01")
	incomplete, _ := s.suppliers(t.Context(), owner, purchaseapi.ListSuppliersParams{License: new(purchaseapi.FilterIncomplete)})
	equal(t, "BUY-03/S12 not the one that holds nor the one that has expired", len(incomplete.Suppliers) == 49 && !slices.ContainsFunc(incomplete.Suppliers, func(one purchaseapi.SupplierInList) bool { return one.Id < 3 }), true)
	equal(t, "BUY-03/S12", s.list(t, purchaseapi.ListSuppliersParams{License: new(purchaseapi.LicenseFilter("valid")), Page: new("x")}), "invalid license page")
	equal(t, "BUY-03/S12", s.list(t, purchaseapi.ListSuppliersParams{Page: new("999")}), "invalid page")
}

func TestOtherGroup(t *testing.T) {
	s, pool := setup(t)
	run(t, pool, `drop index org.organization_only_one; insert into org.organization (name) values ('another');
		insert into purchase.supplier (organization_id, name) values (2, 'สมมติ เครืออื่น'); insert into purchase.supplier_license (organization_id, supplier_id, license_no) values (2, 1, 'MADE-UP')`)
	equal(t, "BUY-03/S15 the list", s.list(t, purchaseapi.ListSuppliersParams{}), "")
	_, err := s.supplier(t.Context(), owner, 1)
	equal(t, "BUY-03/S15 one", refused(t, err), "supplier_not_found")
	equal(t, "BUY-03/S15 a change", refused(t, s.retire(t.Context(), owner, 1, true)), "supplier_not_found")
	equal(t, "BUY-03/S15 the same name there", s.add(t, owner, "สมมติ เครืออื่น").IsNew, true)
	_, err = pool.Exec(t.Context(), "insert into purchase.supplier_license (organization_id, supplier_id, license_no) values (1, 1, 'MADE-UP 2')")
	if db.Violated(err) != "supplier_license_organization_id_supplier_id_fkey" {
		t.Errorf("BUY-03/S15 a licence of another group: %v", err)
	}
}
