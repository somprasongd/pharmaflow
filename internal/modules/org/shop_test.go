package org

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/org/internal/orgapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const madeUpTaxID = "0000000000001"

func num(n int32) *int32 { return &n }

func yes(b bool) *bool { return &b }

// details reads the forms as the screen of a shop shows them.
func details(t *testing.T, s *Service, who db.Actor) shopDetails {
	t.Helper()
	d, err := s.shopDetails(t.Context(), who)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func editShop(t *testing.T, s *Service, who db.Actor, how func(*shopForm)) error {
	t.Helper()
	f := details(t, s, who).shop
	how(&f)
	return s.changeShop(t.Context(), who, f)
}

func editEntity(t *testing.T, s *Service, who db.Actor, how func(*entityForm)) error {
	t.Helper()
	f := details(t, s, who).entity
	how(&f)
	return s.changeEntity(t.Context(), who, f)
}

func fullShop(f *shopForm) {
	*f = shopForm{Name: "ร้านสมมติ", AddressShort: ptr("1 ถนนสมมติ"), TaxAddress: ptr("1 ถนนสมมติ แขวงสมมติ"), Province: ptr("จังหวัดสมมติ"),
		Phone: ptr("000-MADE-UP"), LicenseNo: ptr("สมมติ 1/2569"), LicenseHours: ptr("ทุกวัน 09.00-20.00 น."), TaxBranch: ptr("สำนักงานใหญ่"), Version: f.Version}
}

func fullEntity(f *entityForm) {
	*f = entityForm{Kind: ptr("company"), Name: "บริษัทสมมติ", TaxID: ptr(madeUpTaxID), VatRegistered: yes(true), VatRate: num(700), Version: f.Version}
}

// everything is all that the three shops and two legal entities hold, to see that a refusal changed nothing.
func everything(t *testing.T, owner *pgxpool.Pool) string {
	t.Helper()
	return rows(t, owner, "select h::text from org.shop h union all select e::text from org.legal_entity e union all select a::text from platform.audit_log a order by 1")
}

func TestShopDetails(t *testing.T) {
	s, owner := setup(t)
	fresh := details(t, s, at(1, both))
	if want := (shopDetails{shopForm{Name: "one", Version: 1}, entityForm{Name: "a", Version: 1}, 1, true}); !reflect.DeepEqual(fresh, want) {
		t.Errorf("SYS-01/S1 a new shop: %+v", fresh)
	}
	if err := editShop(t, s, at(1, both), fullShop); err != nil {
		t.Fatalf("SYS-01/S1 %v", err)
	}
	if err := editEntity(t, s, at(1, both), fullEntity); err != nil {
		t.Fatalf("SYS-01/S1 %v", err)
	}
	want := shopDetails{shop: shopForm{Version: 2}, entity: entityForm{Version: 2}, otherShops: 1, mayEntity: true}
	fullShop(&want.shop)
	fullEntity(&want.entity)
	if got := details(t, s, at(1, both)); !reflect.DeepEqual(got, want) {
		t.Errorf("SYS-01/S1 got %+v", got)
	}
	if got := details(t, s, at(2, both)); !reflect.DeepEqual(got.shop, shopForm{Name: "two", Version: 1}) || !reflect.DeepEqual(got.entity, want.entity) {
		t.Errorf("SYS-01/S7 the other shop of the legal entity: %+v", got)
	}
	if got := details(t, s, at(3, other)); !reflect.DeepEqual(got, shopDetails{shopForm{Name: "three", Version: 1}, entityForm{Name: "b", Version: 1}, 0, true}) {
		t.Errorf("SYS-01/S6 the other legal entity: %+v", got)
	}
	if got := rows(t, owner, "select concat_ws(' ', updated_by, updated_at is not null) from org.shop where id = 1 union all select concat_ws(' ', updated_by, updated_at is not null) from org.legal_entity where id = 1"); got != "5 t\n5 t" {
		t.Errorf("SYS-01/S9 who and when: %q", got)
	}

	// Taken out again, in each way that shows nothing.
	if err := editShop(t, s, at(1, both), func(f *shopForm) {
		*f = shopForm{Name: " ร้าน\u200b  สมมติ ", AddressShort: ptr(""), TaxAddress: ptr("  "), Province: ptr("\u200b"), Phone: ptr(" - "), LicenseNo: nil, LicenseHours: ptr(""), TaxBranch: ptr("\u00a0"), Version: f.Version}
	}); err != nil {
		t.Errorf("SYS-01/S2 %v", err)
	}
	if err := editEntity(t, s, at(1, both), func(f *entityForm) {
		*f = entityForm{Kind: ptr(""), Name: f.Name, TaxID: ptr(" - "), Version: f.Version}
	}); err != nil {
		t.Errorf("SYS-01/S2 %v", err)
	}
	if got := details(t, s, at(1, both)); !reflect.DeepEqual(got, shopDetails{shopForm{Name: "ร้าน สมมติ", Version: 3}, entityForm{Name: "บริษัทสมมติ", Version: 3}, 1, true}) {
		t.Errorf("SYS-01/S2 got %+v", got)
	}
}

func TestWrongShopDetails(t *testing.T) {
	s, owner := setup(t)
	before := everything(t, owner)
	filled := func(more int) func(*shopForm) {
		long := func(most int) *string { return ptr(strings.Repeat("ก", most+more)) }
		return func(f *shopForm) {
			*f = shopForm{Name: *long(100), AddressShort: long(200), TaxAddress: long(300), Province: long(50), Phone: long(50), LicenseNo: long(50), LicenseHours: long(200), TaxBranch: long(50), Version: f.Version}
		}
	}
	if err := editShop(t, s, at(1, boss), filled(1)); said(err) != "invalid name addressShort taxAddress province phone licenseNo licenseHours taxBranch" {
		t.Errorf("SYS-01/S3 the shop: %v", said(err))
	}
	if err := editShop(t, s, at(1, boss), func(f *shopForm) { f.Name, f.Phone = " ", ptr("...") }); said(err) != "invalid name phone" {
		t.Errorf("SYS-01/S3 nothing to read: %v", said(err))
	}
	for _, one := range []struct {
		want string
		how  func(*entityForm)
	}{
		{"invalid kind name taxId vatRate", func(f *entityForm) {
			f.Kind, f.Name, f.TaxID, f.VatRegistered, f.VatRate = ptr("shop"), "", ptr("123"), yes(true), num(0)
		}},
		{"invalid taxId", func(f *entityForm) { f.TaxID = ptr("00000000000012") }},
		{"invalid taxId", func(f *entityForm) { f.TaxID = ptr("000000000000A") }},
		{"invalid vatRate", func(f *entityForm) { f.VatRate = num(700) }},
		{"invalid vatRate", func(f *entityForm) { f.VatRegistered, f.VatRate = yes(false), num(700) }},
		{"invalid vatRate", func(f *entityForm) { f.VatRegistered, f.VatRate = yes(true), num(10001) }},
	} {
		if err := editEntity(t, s, at(1, both), one.how); said(err) != one.want {
			t.Errorf("SYS-01/S3 want %s: %v", one.want, said(err))
		}
	}
	if after := everything(t, owner); after != before {
		t.Errorf("SYS-01/S3 something changed\n%s", after)
	}
	if err := editShop(t, s, at(1, boss), filled(0)); err != nil {
		t.Errorf("SYS-01/S3 as long as it may be: %v", err)
	}
	if err := editEntity(t, s, at(1, both), func(f *entityForm) {
		f.TaxID, f.VatRegistered = ptr("๐ 0000-00000-00 1"), yes(true)
	}); err != nil {
		t.Errorf("SYS-01/S3 a number with spaces and a rate that is not known yet: %v", err)
	}
	if got := details(t, s, at(1, both)).entity; got.TaxID == nil || *got.TaxID != madeUpTaxID || got.VatRate != nil {
		t.Errorf("SYS-01/S3 got %+v", got)
	}
	err := editEntity(t, s, at(3, other), func(f *entityForm) { f.TaxID = ptr(madeUpTaxID) })
	if p, ok := errors.AsType[*problem.Problem](err); !ok || !slices.Equal(p.Fields, []problem.Field{{Name: "taxId", Message: "เลขนี้มีในระบบแล้ว ใช้ซ้ำไม่ได้"}}) {
		t.Errorf("SYS-01/S6 the number of another legal entity: %+v", err)
	}
	if err := dbtest.Write(t, s.db, at(1, both), func(ctx context.Context, tx *db.Tx) error {
		if err := audit.Do(ctx, tx, "shop.tried", ""); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "with e as (update org.legal_entity set kind = 'company') update org.shop set phone = '1'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := rows(t, owner, "select 'shop ' || id from org.shop where phone = '1' union all select 'legal entity ' || id from org.legal_entity where kind = 'company'"); got != "shop 1\nlegal entity 1" {
		t.Errorf("SYS-01/S6 a query that forgets the shop changed %q", got)
	}
	for name, sql := range map[string]string{
		"SYS-01/S2 an empty text": "update org.shop set phone = ''", "SYS-01/S2 only what nobody sees": "update org.shop set address_short = U&'\\200B'",
		"SYS-01/S2 a rate of 0": "update org.legal_entity set vat_registered = true, vat_rate = 0", "SYS-01/S2 a rate without VAT": "update org.legal_entity set vat_registered = false, vat_rate = 700",
		"SYS-01/S2 a rate when nobody knows": "update org.legal_entity set vat_registered = null, vat_rate = 700",
		"SYS-01/S11 another legal entity":    "update org.shop set legal_entity_id = 2", "SYS-01/S11 another shop": "insert into org.shop (legal_entity_id, name) values (1, 'x')",
		"SYS-01/S11 no shop": "delete from org.shop", "SYS-01/S11 no legal entity": "delete from org.legal_entity", "SYS-01/S10 the old values": "select from org.legal_entity_change",
		"SYS-01/S10 an old value nobody had": "insert into org.legal_entity_change (legal_entity_id, name) values (1, 'x')",
	} {
		err := dbtest.Write(t, s.db, at(1, boss), func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "shop.tried", ""); err != nil {
				t.Fatal(err)
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
		if err == nil {
			t.Errorf("%s: allowed", name)
		}
	}
}

func TestWhoChangesShopDetails(t *testing.T) {
	s, owner := setup(t)
	before := everything(t, owner)
	for _, who := range []int64{pharm, helper, books, floats} {
		if err := editShop(t, s, at(1, who), fullShop); said(err) != "forbidden" {
			t.Errorf("SYS-01/S5 %d changes the shop: %v", who, err)
		}
		if err := editEntity(t, s, at(1, who), fullEntity); said(err) != "forbidden" {
			t.Errorf("SYS-01/S5 %d changes the legal entity: %v", who, err)
		}
	}
	for _, who := range []int64{boss, manager} { // shop 2 has the same legal entity, and they do not own it
		if d := details(t, s, at(1, who)); d.mayEntity || d.otherShops != 1 {
			t.Errorf("SYS-01/S7 %d: %+v", who, d)
		}
		if err := editEntity(t, s, at(1, who), fullEntity); said(err) != "other_shops" {
			t.Errorf("SYS-01/S7 %d changes the legal entity: %v", who, err)
		}
	}
	if after := everything(t, owner); after != before {
		t.Errorf("SYS-01/S5 something changed\n%s", after)
	}
	if err := editShop(t, s, at(1, manager), fullShop); err != nil {
		t.Errorf("SYS-01/S7 a manager changes the own shop: %v", err)
	}
	if err := editEntity(t, s, at(3, other), func(f *entityForm) { f.Name = "ข" }); err != nil {
		t.Errorf("SYS-01/S7 the only shop of a legal entity: %v", err)
	}

	// An owner there who may not manage it, whose time is over, or who loses the right at this moment.
	for name, sql := range map[string][2]string{
		"may not manage":  {"insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (2, 5, 'manage-shop', false)", "delete from org.staff_permission where shop_id = 2"},
		"is not any more": {"update org.staff_shop set valid_until = '2020-01-01' where shop_id = 2 and staff_id = 5", "update org.staff_shop set valid_until = null"},
		"not of all":      {"insert into org.shop (legal_entity_id, name) values (1, 'four')", "delete from org.shop where name = 'four'"},
	} {
		exec(t, owner, "insert into org.staff_shop (shop_id, staff_id, role) values (2, 1, 'owner') on conflict do nothing; "+sql[0])
		if err := editEntity(t, s, at(1, both), fullEntity); said(err) != "other_shops" {
			t.Errorf("SYS-01/S7 %s: %v", name, err)
		}
		exec(t, owner, sql[1])
	}
	e := details(t, s, at(1, both)).entity
	fullEntity(&e)
	if err := meanwhile(t, owner, "select from org.staff where id = 5 for update; delete from org.staff_shop where shop_id = 2 and staff_id = 5", func() error { return s.changeEntity(t.Context(), at(1, both), e) }); said(err) != "other_shops" {
		t.Errorf("SYS-01/S7 the other shop was taken at the same moment: %v", err)
	}
	f := details(t, s, at(1, manager)).shop
	f.Name = "ชื่ออื่น"
	if err := meanwhile(t, owner, "select from org.staff where id = 8 for update; delete from org.staff_permission where staff_id = 8", func() error { return s.changeShop(t.Context(), at(1, manager), f) }); said(err) != "forbidden" {
		t.Errorf("SYS-01/S5 the right was taken at the same moment: %v", err)
	}
}

func TestTwoSaveShopDetails(t *testing.T) {
	s, owner := setup(t)
	one, two := details(t, s, at(1, both)), details(t, s, at(1, both))
	one.shop.Phone, two.shop.Province = ptr("1"), ptr("2")
	one.entity.Name, two.entity.Kind = "แรก", ptr("person")
	for name, save := range map[string]func(shopDetails) error{
		"shop":         func(d shopDetails) error { return s.changeShop(t.Context(), at(1, both), d.shop) },
		"legal entity": func(d shopDetails) error { return s.changeEntity(t.Context(), at(1, both), d.entity) },
	} {
		if first, second := save(one), save(two); first != nil || said(second) != "changed" {
			t.Errorf("SYS-01/S8 the %s: %v, then %v", name, first, second)
		}
	}
	d := details(t, s, at(1, both))
	if d.shop.Phone == nil || d.shop.Province != nil || d.entity.Name != "แรก" || d.entity.Kind != nil {
		t.Errorf("SYS-01/S8 the first one is gone: %+v", d)
	}
	for table, save := range map[string]func() error{
		"org.shop":         func() error { d.shop.Phone = ptr("3"); return s.changeShop(t.Context(), at(1, both), d.shop) },
		"org.legal_entity": func() error { d.entity.Name = "สาม"; return s.changeEntity(t.Context(), at(1, both), d.entity) },
	} {
		if err := meanwhile(t, owner, "update "+table+" set version = version + 1 where id = 1", save); said(err) != "changed" {
			t.Errorf("SYS-01/S8 %s at the same moment: %v", table, err)
		}
	}
}

func TestSaveShopDetailsAgain(t *testing.T) {
	s, owner := setup(t)
	d := details(t, s, at(1, both))
	fullShop(&d.shop)
	fullEntity(&d.entity)
	save := func() [2]string {
		return [2]string{said(s.changeShop(t.Context(), at(1, both), d.shop)), said(s.changeEntity(t.Context(), at(1, both), d.entity))}
	}
	first := save()
	before := everything(t, owner)
	if again := save(); first != [2]string{"<nil>", "<nil>"} || again != first || everything(t, owner) != before {
		t.Errorf("SYS-01/S12 first %v, again %v", first, again)
	}
	exec(t, owner, "update org.shop set phone = '1', version = 3 where id = 1; update org.legal_entity set vat_rate = 1, version = 3 where id = 1")
	if after := save(); after != [2]string{"changed", "changed"} {
		t.Errorf("SYS-01/S12 somebody else saved in between: %v", after)
	}
}

func TestTraceOfShopDetails(t *testing.T) {
	s, owner := setup(t)
	who := at(1, both)
	step := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	step(editShop(t, s, who, func(*shopForm) {}))
	step(editEntity(t, s, who, func(*entityForm) {}))
	if d := details(t, s, who); d.shop.Version != 1 || d.entity.Version != 1 || rows(t, owner, "select action from platform.audit_log") != "" {
		t.Errorf("SYS-01/S9 nothing changed: %+v", d)
	}
	step(editShop(t, s, who, func(f *shopForm) { f.Phone = ptr("0") }))
	step(editShop(t, s, who, func(f *shopForm) { f.LicenseNo = ptr("สมมติ 1") }))
	step(editShop(t, s, who, func(f *shopForm) { f.LicenseHours = ptr("ทุกวัน") }))
	step(editEntity(t, s, who, func(f *entityForm) { f.Name, f.TaxID = "สมมติ ใจดี", ptr(madeUpTaxID) }))
	step(editEntity(t, s, who, func(f *entityForm) { f.VatRegistered, f.VatRate = yes(true), num(700) }))
	step(editEntity(t, s, who, func(f *entityForm) { f.VatRate = num(1000) }))
	want := `5 details.shop_changed org.shop {"phone": null} {"phone": "0"}
5 details.licence_changed org.shop {"license_no": null} {"license_no": "สมมติ 1"}
5 details.licence_changed org.shop {"license_hours": null} {"license_hours": "ทุกวัน"}
5 details.entity_changed org.legal_entity {name,tax_id}
5 details.vat_changed org.legal_entity {"vat_rate": null, "vat_registered": null} {"vat_rate": 700, "vat_registered": true}
5 details.vat_changed org.legal_entity {"vat_rate": 700} {"vat_rate": 1000}`
	if got := rows(t, owner, "select concat_ws(' ', staff_id, action, entity, before, after, other_columns) from platform.audit_log order by id"); got != want {
		t.Errorf("SYS-01/S9 got\n%s\nwant\n%s", got, want)
	}
	if all := rows(t, owner, "select a::text from platform.audit_log a"); strings.Contains(all, madeUpTaxID) || strings.Contains(all, "ใจดี") {
		t.Error("SYS-01/S10 the name or tax number is in the audit log")
	}
	step(editEntity(t, s, who, func(f *entityForm) { f.TaxID = nil }))
	if got := rows(t, owner, "select concat_ws(' ', legal_entity_id, name, coalesce(tax_id, '-'), created_by) from org.legal_entity_change order by id"); got != "1 a - 5\n1 สมมติ ใจดี "+madeUpTaxID+" 5" {
		t.Errorf("SYS-01/S10 the old values: %q", got)
	}
	done := strings.Split(rows(t, owner, "select distinct action from platform.audit_log order by 1"), "\n")
	known := slices.DeleteFunc(slices.Sorted(maps.Keys(Sentences)), func(action string) bool { return !strings.HasPrefix(action, "details.") })
	if !slices.Equal(done, known) {
		t.Errorf("SYS-01/S9 actions %v, sentences for %v", done, known)
	}
}

// What the answer holds is what leaves the server, whatever the screen shows.
func TestWhoReadsShopDetails(t *testing.T) {
	s, _ := setup(t)
	if err := editShop(t, s, at(1, both), fullShop); err != nil {
		t.Fatal(err)
	}
	read := func(who db.Actor) string {
		c, err := s.Caller(t.Context(), who)
		if err != nil {
			t.Fatal(err)
		}
		out, err := handlers{s}.GetShop(WithCaller(t.Context(), c), orgapi.GetShopRequestObject{})
		if err != nil {
			t.Fatal(err)
		}
		text, err := json.Marshal(out)
		if err != nil {
			t.Fatal(err)
		}
		return string(text)
	}
	printed := `{"printed":{"addressShort":"1 ถนนสมมติ","legalName":"บริษัทสมมติ","licenseNo":"สมมติ 1/2569","name":"ร้านสมมติ","phone":"000-MADE-UP","taxAddress":"1 ถนนสมมติ แขวงสมมติ","taxBranch":"สำนักงานใหญ่",`
	for rest, registered := range map[string]*bool{`"vatRate":null,"vatRegistered":null}}`: nil, `"vatRate":null,"vatRegistered":false}}`: yes(false), `"taxId":"` + madeUpTaxID + `","vatRate":700,"vatRegistered":true}}`: yes(true)} {
		if err := editEntity(t, s, at(1, both), func(f *entityForm) {
			fullEntity(f)
			if f.VatRegistered = registered; registered == nil || !*registered {
				f.VatRate = nil
			}
		}); err != nil {
			t.Fatal(err)
		}
		for _, who := range []int64{pharm, helper, books, floats} {
			if got := read(at(1, who)); got != printed+rest {
				t.Errorf("SYS-01/S4 %d reads %s, want %s", who, got, printed+rest)
			}
		}
		var got struct{ Forms, Printed map[string]any }
		if err := json.Unmarshal([]byte(read(at(1, manager))), &got); err != nil {
			t.Fatal(err)
		}
		if _, there := got.Printed["taxId"]; got.Forms["shop"] == nil || got.Forms["legalEntity"] != nil || got.Forms["otherShops"] != 1.0 || there != strings.Contains(rest, "taxId") {
			t.Errorf("SYS-01/S4 who manages the shop and may not change the legal entity reads %v", got)
		}
		if got := read(at(1, both)); !strings.Contains(got, `"taxId":"`+madeUpTaxID) || !strings.Contains(got, `"kind":"company"`) || !strings.Contains(got, `"province":"จังหวัดสมมติ"`) {
			t.Errorf("SYS-01/S4 who may change the legal entity reads %s", got)
		}
	}
	if got := read(at(3, other)); !strings.Contains(got, `"otherShops":0`) || !strings.Contains(got, `"legalEntity":{`) {
		t.Errorf("SYS-01/S7 the only shop of a legal entity: %s", got)
	}
}
