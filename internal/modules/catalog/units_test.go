package catalog

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const productEntries = "select count(*)::text from platform.audit_log where action like 'product.%'"

// shownUnits is every unit in use with its barcodes. One with ? is not confirmed.
func shownUnits(t *testing.T, s *Service, who db.Actor, product int64) string {
	t.Helper()
	all, err := s.units(t.Context(), who, product)
	if err != nil {
		return said(err)
	}
	var out []string
	for _, u := range all.Units {
		one := fmt.Sprint(u.Name, " ", u.Factor)
		for _, b := range u.Barcodes {
			if one += " " + b.Barcode; b.ConfirmedAt == nil {
				one += "?"
			}
		}
		out = append(out, one)
	}
	return strings.Join(out, ", ")
}

func saveUnit(t *testing.T, s *Service, who db.Actor, product, unit int64, name string, factor int32) (int64, string) {
	t.Helper()
	id, err := s.saveUnit(t.Context(), who, product, unit, catalogapi.ProductUnitSave{Version: read(t, s, owner, product).version, Name: name, Factor: factor})
	return id, said(err)
}

func retire(t *testing.T, s *Service, who db.Actor, product, unit int64) string {
	t.Helper()
	return said(s.retireUnit(t.Context(), who, product, unit, read(t, s, owner, product).version))
}

// strip is a product with a strip of 10, and the numbers of its base unit and of the strip.
func strip(t *testing.T, s *Service, name string) (product, base, unit int64) {
	t.Helper()
	d := named(name)
	d.BaseUnit = "เม็ด"
	product = inShop(t, s, owner, add(t, s, owner, false, d))
	unit, got := saveUnit(t, s, owner, product, 0, "แผง", 10)
	all, err := s.units(t.Context(), owner, product)
	if got != "<nil>" || err != nil {
		t.Fatal(got, err)
	}
	return product, all.Units[0].Id, unit
}

func TestUnitsOfAProduct(t *testing.T) {
	s, d := setup(t)
	id, base, unit := strip(t, s, "Made-up Strip")
	other, _, others := strip(t, s, "Made-up Other")
	box, got := saveUnit(t, s, owner, id, 0, " Box ", 100)
	if all := shownUnits(t, s, owner, id); got != "<nil>" || all != "เม็ด 1, แผง 10, Box 100" {
		t.Errorf("PRD-04/S1 %s, and the units are %s", got, all)
	}
	for _, one := range []struct {
		scenario string
		unit     int64
		name     string
		factor   int32
		want     string
	}{
		{"PRD-04/S2", 0, "-", 1, "invalid name factor"}, {"PRD-04/S2", 0, strings.Repeat("ก", 51), 100_001, "invalid name factor"}, {"PRD-04/S2", 0, "ลัง", -5, "invalid factor"},
		{"PRD-04/S2", 0, "bOX", 50, "invalid name"}, {"PRD-04/S2", 0, "เม็ด", 50, "invalid name"}, {"PRD-04/S2", unit, "box", 10, "invalid name"},
		{"PRD-04/S5", base, "ซอง", 2, "base_unit"}, {"PRD-04/S7", others, "ซอง", 2, "unit_not_found"}, {"PRD-04/S7", 9999, "ซอง", 2, "unit_not_found"},
	} {
		if _, got := saveUnit(t, s, owner, id, one.unit, one.name, one.factor); got != one.want {
			t.Errorf("%s %d %q %d: %s, want %s", one.scenario, one.unit, one.name, one.factor, got, one.want)
		}
	}
	if got := change(t, s, owner, id, false, func(d *details) { d.BaseUnit = "แผง" }); got != "invalid baseUnit" {
		t.Errorf("PRD-04/S2 the base unit gets the name of another: %s", got)
	}
	scan(t, s, id, unit, "2000000000039")
	if same, got := saveUnit(t, s, owner, id, unit, "แผงเล็ก", 10); same != unit || got != "<nil>" || shownUnits(t, s, owner, id) != "เม็ด 1, แผงเล็ก 10 2000000000039, Box 100" {
		t.Errorf("PRD-04/S3 %s, and the units are %s", got, shownUnits(t, s, owner, id))
	}

	version := read(t, s, owner, id).version
	twelve := catalogapi.ProductUnitSave{Version: version, Name: "แผงเล็ก", Factor: 12}
	unit2, err := s.saveUnit(t.Context(), owner, id, unit, twelve)
	if err != nil || unit2 == unit || shownUnits(t, s, owner, id) != "เม็ด 1, แผงเล็ก 12 2000000000039?, Box 100" {
		t.Errorf("PRD-04/S4 %v, and the units are %s", err, shownUnits(t, s, owner, id))
	}
	if got := rows(t, d.Owner, fmt.Sprintf("select factor || ' ' || (retired_by = 1) || ' ' || (select n.id from catalog.product_unit n where n.replaces_id = u.id) from catalog.product_unit u where id = %d", unit)); got != fmt.Sprint("10 true ", unit2) {
		t.Errorf("PRD-04/S4 the old unit is %s", got)
	}
	if got := sold(t, s, owner, "2000000000039"); got != "Made-up Strip แผงเล็ก 12 false [] unconfirmed" {
		t.Errorf("PRD-04/S4 PRD-05/S4 scanned: %s", got)
	}
	before := rows(t, d.Owner, productEntries)
	again, err := s.saveUnit(t.Context(), owner, id, unit, twelve)
	if _, stale := s.saveUnit(t.Context(), owner, id, box, catalogapi.ProductUnitSave{Version: version, Name: "Crate", Factor: 100}); again != unit2 || err != nil || said(stale) != "changed" {
		t.Errorf("PRD-04/S6 sent again: %d %v, and after another change: %v", again, err, stale)
	}
	if got := said(s.retireUnit(t.Context(), owner, id, unit, version)); got != "changed" {
		t.Errorf("PRD-04/S6 retired from an old page, when another unit is in its place: %s", got)
	}
	if same, got := saveUnit(t, s, owner, id, 0, "Box", 100); same != box || got != "<nil>" {
		t.Errorf("PRD-04/S6 the same unit again: %d %s", same, got)
	}
	if after := rows(t, d.Owner, productEntries); after != before {
		t.Errorf("PRD-04/S6 %s entries became %s", before, after)
	}

	version = read(t, s, owner, id).version
	if got, twice, base := retire(t, s, owner, id, unit2), said(s.retireUnit(t.Context(), owner, id, unit2, version)), retire(t, s, owner, id, base); got != "<nil>" || twice != "<nil>" || base != "base_unit" {
		t.Errorf("PRD-04/S5 PRD-04/S6 retired: %s, again: %s, the base unit: %s", got, twice, base)
	}
	if got := sold(t, s, owner, "2000000000039"); got != "barcode_not_found" || shownUnits(t, s, owner, id) != "เม็ด 1, Box 100" {
		t.Errorf("PRD-04/S5 %s, and the units are %s", got, shownUnits(t, s, owner, id))
	}
	scan(t, s, other, others, "2000000000039")
	if _, got := saveUnit(t, s, owner, id, 0, "แผงเล็ก", 12); got != "<nil>" {
		t.Errorf("PRD-04/S5 the name again: %s", got)
	}
	if got := rows(t, d.Owner, fmt.Sprintf("select count(*)::text from catalog.product_unit where product_id = %d", id)); got != "5" {
		t.Errorf("PRD-04/S5 %s rows, want the 3 in use and the 2 retired", got)
	}
}

func TestUnitsOfACheckedDrug(t *testing.T) {
	s, d := setup(t)
	const checked, unchecked = "[] false", "[] true" // it can be sold both ways
	id := inShop(t, s, owner, add(t, s, pharmacist, true, drug()))
	try := func(what, got, want string) {
		t.Helper()
		if now := state(read(t, s, owner, id)); got != "<nil>" || now != want {
			t.Errorf("PRD-04/S12 %s: %s, and it is %s, want %s", what, got, now, want)
		}
	}
	again := func() {
		t.Helper()
		try("confirmed", change(t, s, pharmacist, id, true, func(*details) {}), checked)
	}
	unit, got := saveUnit(t, s, pharmacist, id, 0, "แผง", 10)
	try("a pharmacist adds one", got, checked)
	unit, got = saveUnit(t, s, pharmacist, id, unit, "แผง", 12)
	try("a pharmacist changes the factor", got, checked)
	_, got = saveUnit(t, s, pharmacist, id, unit, "แผงเล็ก", 12)
	try("a pharmacist changes the name", got, checked)
	exec(t, d.Owner, "insert into org.staff (organization_id, name, license_no) values (1, 'สมมติ เภสัชอีกคน', 'MADE-UP-5'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 5, 'pharmacist')")
	other := db.Actor{Shop: 1, Staff: 5}
	_, got = saveUnit(t, s, other, id, unit, "แผงกลาง", 12)
	try("another pharmacist changes the name", got, unchecked) // who confirmed it never saw that
	try("and confirms it", change(t, s, other, id, true, func(*details) {}), checked)
	_, got = saveUnit(t, s, other, id, unit, "แผงเล็ก", 12)
	try("then changes it", got, checked)
	again()
	_, got = saveUnit(t, s, owner, id, unit, "แผงเล็ก", 12)
	try("sent again", got, checked)
	_, got = saveUnit(t, s, owner, id, unit, "กล่องเล็ก", 12)
	try("somebody else changes the name", got, unchecked) // names can be swapped
	_, got = saveUnit(t, s, owner, id, unit, "แผงเล็ก", 12)
	try("and back", got, unchecked)
	again()
	scan(t, s, id, unit, "2000000000039")
	try("a barcode", "<nil>", checked)

	unit, got = saveUnit(t, s, owner, id, unit, "แผงเล็ก", 14)
	try("somebody else changes the factor", got, unchecked)
	if got := rows(t, d.Owner, "select concat(staff_id, ' ', action, ' ', before ->> 'checked_by', ' ', after -> 'checked_by') from platform.audit_log where entity = 'catalog.product' order by id desc limit 1"); got != "1 product.unit_changed 2 null" {
		t.Errorf("PRD-04/S12 the entry is %s", got)
	}
	again()
	_, got = saveUnit(t, s, owner, id, 0, "ลัง", 1000)
	try("somebody else adds one", got, unchecked)
	again()
	try("not used any more", retire(t, s, owner, id, unit), checked)
	exec(t, d.Owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 2, 'classify-drugs', false)")
	_, got = saveUnit(t, s, pharmacist, id, 0, "ห่อ", 5)
	try("the right of the pharmacist is gone", got, unchecked)

	exec(t, d.Owner, "delete from org.staff_permission")
	id = inShop(t, s, owner, add(t, s, pharmacist, true, named("Made-up Bar")))
	_, got = saveUnit(t, s, owner, id, 0, "ห่อ", 5)
	try("no drug", got, checked)
}

func TestBaseUnitHasAnotherName(t *testing.T) {
	s, _ := setup(t)
	id, base, unit := strip(t, s, "Made-up Strip")
	scan(t, s, id, unit, "2000000000039")
	scan(t, s, id, base, "2000000000046")
	if got := change(t, s, owner, id, false, func(d *details) { d.NameTh = ptr("สมมติ") }); got != "<nil>" || shownUnits(t, s, owner, id) != "เม็ด 1 2000000000046, แผง 10 2000000000039" {
		t.Errorf("PRD-04/S10 another field: %s, %s", got, shownUnits(t, s, owner, id))
	}
	if got := change(t, s, owner, id, false, func(d *details) { d.BaseUnit = "ซอง" }); got != "<nil>" || shownUnits(t, s, owner, id) != "ซอง 1 2000000000046?, แผง 10 2000000000039?" {
		t.Errorf("PRD-04/S10 the base unit: %s, %s", got, shownUnits(t, s, owner, id))
	}
}

func TestWhoChangesUnits(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	scan(t, s, id, unit, "2000000000039")
	code := rows(t, d.Owner, "select id::text from catalog.product_barcode")
	try := func(who db.Actor) string {
		_, added := saveUnit(t, s, who, id, 0, "ลัง", 1000)
		_, changed := saveUnit(t, s, who, id, unit, "แผง", 12)
		_, _, put := s.addBarcode(t.Context(), who, id, unit, catalogapi.ProductBarcodeAdd{Version: read(t, s, owner, id).version, Barcode: "2000000000046"})
		var n int64
		_, _ = fmt.Sscan(code, &n)
		return strings.Join([]string{added, changed, retire(t, s, who, id, unit), said(put), said(s.removeBarcode(t.Context(), who, id, n, read(t, s, owner, id).version))}, " ")
	}
	if got := try(stranger) + " " + shownUnits(t, s, stranger, id); got != strings.TrimSpace(strings.Repeat("not_found ", 6)) {
		t.Errorf("PRD-04/S7 PRD-05/S10 another group: %s", got)
	}
	exec(t, d.Owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-products', false)")
	if got := try(owner); got != strings.TrimSpace(strings.Repeat("forbidden ", 5)) || shownUnits(t, s, owner, id) != "เม็ด 1, แผง 10 2000000000039" {
		t.Errorf("PRD-04/S7 PRD-05/S10 the right is gone: %s, %s", got, shownUnits(t, s, owner, id))
	}
	if err := db.New(d.App).Write(t.Context(), stranger, func(ctx context.Context, tx *db.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, "select count(*) from catalog.product_barcode").Scan(&n); err != nil || n != 0 {
			t.Errorf("PRD-05/S10 another group sees %d barcodes: %v", n, err)
		}
		return nil
	}); err != nil {
		t.Error(err)
	}
}

func TestUnitsAndBarcodesLeaveTraces(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	exec(t, d.Owner, "create table catalog.start as select max(id) as id from platform.audit_log")
	scan(t, s, id, unit, "2000000000039")
	unit, _ = saveUnit(t, s, owner, id, unit, "แผง", 12)
	if _, _, err := s.addBarcode(t.Context(), pharmacist, id, unit, catalogapi.ProductBarcodeAdd{Version: read(t, s, owner, id).version, Barcode: "2000000000039"}); err != nil {
		t.Fatal(err)
	}
	if got := retire(t, s, owner, id, unit); got != "<nil>" {
		t.Fatal(got)
	}
	want := `1 product.barcode_added product_barcode: {"barcode", "confirmed_at", "confirmed_by", "in_shop", "item_barcode_id", "product_unit_id", "removed_at", "removed_by"}
1 product.unit_changed product_unit: {"retired_at", "retired_by"}
1 product.unit_changed product_unit: {"factor", "is_base", "name", "product_id", "replaces_id", "retired_at", "retired_by"}
1 product.unit_changed product_barcode: {"confirmed_at", "confirmed_by", "product_unit_id"}
2 product.barcode_confirmed product_barcode: {"confirmed_at", "confirmed_by"}
1 product.unit_retired product_barcode: {"removed_at", "removed_by"}
1 product.unit_retired product_unit: {"retired_at", "retired_by"}`
	if got := rows(t, d.Owner, `select concat(staff_id, ' ', action, ' ', split_part(entity, '.', 2), ': {', (select string_agg(to_json(key)::text, ', ' order by key) from jsonb_object_keys(after) key), '}')
		from platform.audit_log where id > (select id from catalog.start) order by id`); got != want {
		t.Errorf("PRD-04/S8 PRD-05/S12 got\n%s\nwant\n%s", got, want)
	}
}

func TestDatabaseKeepsUnitsAndBarcodes(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	scan(t, s, id, unit, "2000000000039")
	for change, want := range map[string]string{
		"PRD-04/S9 update catalog.product_unit set factor = 12":                                                      "permission denied",
		"PRD-04/S9 delete from catalog.product_unit":                                                                 "permission denied",
		"PRD-04/S9 update catalog.product_unit set retired_at = now(), retired_by = 1 where is_base":                 "product_unit_base_stays",
		"PRD-04/S9 insert into catalog.product_unit (product_id, name, factor, is_base) values (1, 'แผง', 5, false)": "product_unit_name_once",
		"PRD-05/S6 insert into catalog.product_barcode (product_unit_id, barcode) values (1, '02000000000039')":      "product_barcode_once",
		"PRD-05/S6 insert into catalog.product_barcode (product_unit_id, barcode) values (1, '2000000000030')":       `null value in column "gtin"`,
		"PRD-05/S6 update catalog.product_barcode set confirmed_by = null":                                           "product_barcode_confirmed_by_one",
		"PRD-05/S6 update catalog.product_barcode set barcode = '2000000000046'":                                     "permission denied",
		"PRD-05/S6 delete from catalog.product_barcode":                                                              "permission denied",
	} {
		scenario, sql, _ := strings.Cut(change, " ")
		if err := db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		}); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s %s: got %v, want %s", scenario, sql, err, want)
		}
	}
}

func TestCopyUnitsWithOneName(t *testing.T) {
	s, d, item := setupItems(t)
	exec(t, d.Owner, fmt.Sprintf("insert into drugref.item_unit (item_id, name, factor) values (%d, 'กล่อง', 500)", item("MADE-UP-ITEM-2")))
	if got, ids := copied(t, s, owner, false, nil, item("MADE-UP-ITEM-2")); got != "added" || shownUnits(t, s, owner, ids[0]) != "เม็ด 1, แผง 10, กล่อง (100 เม็ด) 100, กล่อง (500 เม็ด) 500" {
		t.Errorf("PRD-04/S11 %s: %s", got, shownUnits(t, s, owner, ids[0]))
	}
}

func TestRetireFromAnOldPage(t *testing.T) {
	s, _ := setup(t)
	id, _, ten := strip(t, s, "Made-up Strip")
	version := read(t, s, owner, id).version
	twelve, _ := saveUnit(t, s, owner, id, ten, "แผง", 12)
	fourteen, _ := saveUnit(t, s, owner, id, twelve, "แผง", 14)
	if got := said(s.retireUnit(t.Context(), owner, id, ten, version)); got != "changed" || shownUnits(t, s, owner, id) != "เม็ด 1, แผง 14" {
		t.Errorf("PRD-04/S21 %s, and the units are %s", got, shownUnits(t, s, owner, id))
	}
	if last, first := retire(t, s, owner, id, fourteen), said(s.retireUnit(t.Context(), owner, id, ten, version)); last != "<nil>" || first != "<nil>" {
		t.Errorf("PRD-04/S21 none is left: %s %s", last, first)
	}
}

// The rule is in two places: in Go for a line, and in the database for the many products of the bills of some days.
func TestWhichProductsNeedQuestions(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, `insert into catalog.product (organization_id, trade_name, kind, kind_by, kind_at, needs_pharmacist, named_like_drug)
			select 1, 'Made-up ' || row_number() over (), k, case when k is not null then 1 end, case when k is not null then now() end, needs, named
			from unnest(array[null, 'drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other']) k, (values (true), (false)) n (needs), (values (true), (false)) l (named)
			where (needs or k is distinct from 'drug') and (not named or k <> 'drug');
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'สมมติ', 1, true from catalog.product order by id`) // so that a unit has the number of its product
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		var units, products, want []int64
		for id := range int64(100) {
			units, products = append(units, id), append(products, id)
		}
		all, err := UnitsToPrice(ctx, r, time.Now(), units)
		if err != nil {
			return err
		}
		for id, u := range all {
			if u.AsDrug() || *u.Kind == "herbal" {
				want = append(want, id)
			}
		}
		got, err := ToAskAbout(ctx, r, products)
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) || len(got) == 0 || len(got) == len(all) {
			t.Errorf("BIL-01/S249 of %d: got %v, want %v", len(all), got, want)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
