package catalog

import (
	"fmt"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// put puts a barcode on a unit. It gives the number, or the refusal with where the number is.
func put(t *testing.T, s *Service, who db.Actor, product, unit int64, code string) string {
	t.Helper()
	added, at, err := s.addBarcode(t.Context(), who, product, unit, catalogapi.ProductBarcodeAdd{Version: read(t, s, who, product).version, Barcode: code})
	if at != nil {
		return fmt.Sprint(said(err), " ", at.ProductId, " ", at.TradeName, " ", at.Unit)
	} else if err != nil {
		return said(err)
	}
	return added.Barcode
}

func scan(t *testing.T, s *Service, product, unit int64, code string) {
	t.Helper()
	if got := put(t, s, owner, product, unit, code); got != code {
		t.Fatalf("%s: %s", code, got)
	}
}

// sold is what the page that sells gets for a barcode.
func sold(t *testing.T, s *Service, who db.Actor, code string) string {
	t.Helper()
	f, err := s.findBarcode(t.Context(), who, code)
	if err != nil {
		return said(err)
	}
	got := fmt.Sprint(f.Product.TradeName, " ", f.Unit, " ", f.Factor, " ", f.CanSell, " ", f.Product.CannotSellBecause)
	if !f.IsConfirmed {
		got += " unconfirmed"
	}
	return got
}

func TestBarcodesOfAProduct(t *testing.T) {
	s, d := setup(t)
	id, base, unit := strip(t, s, "Made-up Strip")
	other, _, others := strip(t, s, "Made-up Other")
	scan(t, s, id, unit, "2000000000039")
	scan(t, s, id, unit, "200000000004")
	scan(t, s, id, base, "20000004")
	all, err := s.units(t.Context(), owner, id)
	if err != nil || len(all.Units[1].Barcodes) != 2 {
		t.Fatalf("PRD-05/S1 %+v %v", all, err)
	}
	if b := all.Units[1].Barcodes[0]; b.ConfirmedAt == nil || b.ConfirmedBy == nil || *b.ConfirmedBy != "สมมติ เจ้าของ" {
		t.Errorf("PRD-05/S1 %+v", b)
	}
	for typed, want := range map[string]string{
		"2000000000030": "invalid barcode", "200000000003": "invalid barcode", "2": "invalid barcode", "20000000000390": "invalid barcode", "MADE-UP": "invalid barcode", "๒000000000039": "invalid barcode", " ": "invalid barcode", "\x00": "invalid barcode", "\xff": "invalid barcode",
		"2 000000 000053": "2000000000053",
	} {
		if got := put(t, s, owner, id, unit, typed); got != want {
			t.Errorf("PRD-05/S2 %q: %s, want %s", typed, got, want)
		}
	}
	where := fmt.Sprint("barcode_taken ", id, " Made-up Strip แผง")
	for _, code := range []string{"2000000000039", "02000000000039", "0200000000004", "00200000000004"} {
		if got := put(t, s, owner, other, others, code); got != where {
			t.Errorf("PRD-05/S3 %s: %s, want %s", code, got, where)
		}
	}
	elsewhere := add(t, s, branch, false, named("Made-up Elsewhere"))
	theirs, _ := s.units(t.Context(), branch, elsewhere)
	if got := put(t, s, branch, elsewhere, theirs.Units[0].Id, "2000000000039"); got != where { // that shop does not sell Made-up Strip
		t.Errorf("PRD-05/S3 from a shop without the product: %s", got)
	}
	strange := add(t, s, stranger, false, named("Made-up Strange"))
	theirs, _ = s.units(t.Context(), stranger, strange)
	if got := put(t, s, stranger, strange, theirs.Units[0].Id, "2000000000039"); got != "2000000000039" {
		t.Errorf("PRD-05/S3 another group: %s", got)
	}

	version, code := read(t, s, owner, id).version, all.Units[1].Barcodes[0].Id
	before := rows(t, d.Owner, productEntries)
	_, _, again := s.addBarcode(t.Context(), owner, id, unit, catalogapi.ProductBarcodeAdd{Version: 1, Barcode: "02000000000039"})
	_, _, stale := s.addBarcode(t.Context(), owner, id, unit, catalogapi.ProductBarcodeAdd{Version: 1, Barcode: "2000000000060"})
	if gone := said(s.removeBarcode(t.Context(), owner, id, code, 1)); again != nil || said(stale) != "changed" || gone != "changed" || rows(t, d.Owner, productEntries) != before {
		t.Errorf("PRD-05/S11 again: %v, a new one from an old page: %v, taken off from an old page: %s", again, stale, gone)
	}
	first, second := said(s.removeBarcode(t.Context(), owner, id, code, version)), said(s.removeBarcode(t.Context(), owner, id, code, version))
	if got := said(s.removeBarcode(t.Context(), owner, other, code, read(t, s, owner, other).version)); first != "<nil>" || second != "<nil>" || got != "barcode_not_found" {
		t.Errorf("PRD-05/S5 PRD-05/S11 taken off: %s, again: %s, from another product: %s", first, second, got)
	}
	if got := sold(t, s, owner, "2000000000039"); got != "barcode_not_found" {
		t.Errorf("PRD-05/S5 scanned: %s", got)
	}
	scan(t, s, other, others, "2000000000039")
	if got := rows(t, d.Owner, "select concat(product_unit_id, ' ', removed_by, ' ', removed_at is null) from catalog.product_barcode where barcode = '2000000000039' and organization_id = 1 order by id"); got != fmt.Sprintf("%d 1 f\n%d  t", unit, others) {
		t.Errorf("PRD-05/S5 the rows are\n%s", got)
	}

	got := meanwhile(t, d.Owner, fmt.Sprintf("insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, %d, '2000000000077')", others), func() error {
		_, _, err := s.addBarcode(t.Context(), owner, id, unit, catalogapi.ProductBarcodeAdd{Version: read(t, s, owner, id).version, Barcode: "2000000000077"})
		return err
	})
	if said(got) != "barcode_taken" {
		t.Errorf("PRD-05/S3 another device at the same time: %s", said(got))
	}
}

func TestScan(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	scan(t, s, id, unit, "2000000000039")
	medicine := add(t, s, owner, false, drug())
	pack, _ := saveUnit(t, s, owner, medicine, 0, "กล่อง", 30)
	scan(t, s, medicine, pack, "2000000000046")
	for _, one := range []struct {
		scenario, code, want string
		who                  db.Actor
	}{
		{"PRD-05/S7", "2000000000039", "Made-up Strip แผง 10 true []", owner}, {"PRD-05/S7", "02000000000039", "Made-up Strip แผง 10 true []", owner},
		{"PRD-05/S7", "2000000000039", "Made-up Strip แผง 10 false [not_in_shop]", branch}, {"PRD-05/S7", "2000000000046", "Made-up Tab กล่อง 30 false [not_confirmed not_in_shop]", owner},
		{"PRD-05/S8", "2000000000053", "barcode_not_found", owner}, {"PRD-05/S8", "20000004", "barcode_not_found", owner}, {"PRD-05/S8", "200000000003", "invalid code", owner}, {"PRD-05/S8", "Made-up Strip", "invalid code", owner},
		{"PRD-05/S10", "2000000000039", "barcode_not_found", stranger},
	} {
		if got := sold(t, s, one.who, one.code); got != one.want {
			t.Errorf("%s %s: %s, want %s", one.scenario, one.code, got, one.want)
		}
	}
	if f, err := s.findBarcode(t.Context(), owner, "2000000000046"); err != nil || fmt.Sprint(f.Product.CannotSellBecause) != fmt.Sprint(read(t, s, owner, medicine).cannotSell) {
		t.Errorf("PRD-05/S7 the product says something else: %+v %v", f, err)
	}
	search := func(want string, all ...string) {
		t.Helper()
		for _, typed := range all {
			if got := found(t, s, owner, q(typed)); got != want {
				t.Errorf("PRD-05/S9 PRD-05/S4 %s finds %q, want %q", typed, got, want)
			}
		}
	}
	search("Made-up Strip", "2000000000039", "02000000000039", "2 000000 000039")
	search("", "200000000003", "000000000039", "20000000000391", "2000000000053")
	exec(t, d.Owner, "update catalog.product_barcode set confirmed_by = null, confirmed_at = null")
	if got := sold(t, s, owner, "2000000000039"); got != "Made-up Strip แผง 10 false [] unconfirmed" {
		t.Errorf("PRD-05/S4 scanned: %s", got)
	}
	search("", "2000000000039")
	if got := put(t, s, pharmacist, id, unit, "2000000000039"); got != "2000000000039" || sold(t, s, owner, "2000000000039") != "Made-up Strip แผง 10 true []" ||
		rows(t, d.Owner, "select confirmed_by::text from catalog.product_barcode where confirmed_at is not null") != "2" {
		t.Errorf("PRD-05/S4 scanned again on the unit: %s, then %s", got, sold(t, s, owner, "2000000000039"))
	}
	exec(t, d.Owner, "update catalog.product_barcode set removed_by = 1, removed_at = now()")
	search("", "2000000000039")
}

func TestTakeOffFromAnOldPage(t *testing.T) {
	s, d := setup(t)
	id, base, unit := strip(t, s, "Made-up Strip")
	scan(t, s, id, unit, "2000000000039")
	var code int64
	_, _ = fmt.Sscan(rows(t, d.Owner, "select id::text from catalog.product_barcode"), &code)
	version := read(t, s, owner, id).version
	if got := said(s.removeBarcode(t.Context(), owner, id, code, version)); got != "<nil>" {
		t.Fatal(got)
	}
	scan(t, s, id, base, "02000000000039")
	if got := said(s.removeBarcode(t.Context(), owner, id, code, version)); got != "changed" || sold(t, s, owner, "2000000000039") != "Made-up Strip เม็ด 1 true []" {
		t.Errorf("PRD-05/S18 %s, scanned: %s", got, sold(t, s, owner, "2000000000039"))
	}
}
