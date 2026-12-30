package catalog

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const (
	actions = "select staff_id || ' ' || action || ' ' || entity from platform.audit_log where staff_id is not null order by id"
	codeA   = "2000000000022"
	codeB   = "2000000000039"
)

// addedAt is a product as the till of who sent it, with who added it and a barcode.
func addedAt(t *testing.T, s *Service, who db.Actor, id byte, name string, by int64, barcode string) int64 {
	t.Helper()
	in, at := fromTill(id, name), time.Date(2026, 12, 30, 17, 5, 0, 0, time.UTC)
	in.By, in.At, in.Barcode, in.Satang = &by, &at, &barcode, 2500+int64(id)
	out, whys := sent(t, s, who, in)
	if whys != "[]" {
		t.Fatalf("%s: %s", name, whys)
	}
	return out.Product
}

func whatTillsSaid(t *testing.T, s *Service, who db.Actor, id int64) catalogapi.TillProduct {
	t.Helper()
	found, err := s.tillProduct(t.Context(), who, id)
	if err != nil {
		t.Fatalf("product %d for %+v: %v", id, who, err)
	}
	return found
}

func confirmIt(t *testing.T, s *Service, who db.Actor, id int64, version int32, barcode *string) string {
	t.Helper()
	return said(s.confirmTillProduct(t.Context(), who, id, catalogapi.TillProductConfirm{Version: version, Barcode: barcode}))
}

func text(s *string) string {
	if s == nil {
		return "-"
	}
	return *s
}

func addsOf(p catalogapi.TillProduct) (all string) {
	for _, a := range p.Adds {
		at := "-"
		if a.SaidAt != nil {
			at = a.SaidAt.UTC().Format("2006-01-02 15:04")
		}
		all += fmt.Sprintf("[%d %s/%s %s %s %s %s %d %s]", a.ProductId, a.Shop, a.Device, text(a.SaidBy), at, a.Name, a.Unit, a.Satang, text(a.Barcode))
	}
	return all
}

func TestConfirmProductFromTill(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	first := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	second := addedAt(t, s, till(1, 2), 2, "ของสมมติ ข", 2, codeB)
	nobody, _ := sent(t, s, till(1, 2), fromTill(3, "ของสมมติ ค"))

	// What the shop changed since is not in what the till sent.
	if got := change(t, s, owner, second, false, func(d *details) { d.TradeName = "Made-up new name" }); got != "<nil>" {
		t.Fatal(got)
	}
	for id, want := range map[int64]string{
		first:          "one/one สมมติ เจ้าของ 2026-12-30 17:05 ของสมมติ ก ชิ้น 2501 " + codeA + "]",
		second:         "one/two สมมติ เภสัช 2026-12-30 17:05 ของสมมติ ข ชิ้น 2502 " + codeB + "]",
		nobody.Product: "one/two - - ของสมมติ ค ชิ้น 2500 -]",
	} {
		if got := addsOf(whatTillsSaid(t, s, owner, id)); got != fmt.Sprintf("[%d %s", id, want) {
			t.Errorf("POS-03/S60 %s, want %s", got, want)
		}
	}
	if typed := add(t, s, owner, false, bare(ptr("food"))); said(tillOnly(s.tillProduct(t.Context(), owner, typed))) != "not_found" || confirmIt(t, s, owner, typed, 1, nil) != "not_found" {
		t.Error("POS-03/S60 a product that no till added")
	}
	if n := waitsFromTill(t, s, owner); n != 3 {
		t.Errorf("POS-03/S61 it was only looked at, and %d wait", n)
	}
	exec(t, d.Owner, "truncate platform.audit_log")
	its := whatTillsSaid(t, s, owner, first)
	if its.LookedAt != nil || text(its.ToConfirm) != codeA {
		t.Errorf("POS-03/S61 before: %+v", its)
	}
	version := read(t, s, owner, first).version
	if got := confirmIt(t, s, owner, first, version, its.ToConfirm); got != "<nil>" {
		t.Fatalf("POS-03/S61 %s", got)
	}
	now := whatTillsSaid(t, s, pharmacist, first)
	if now.LookedAt == nil || text(now.LookedBy) != "สมมติ เจ้าของ" || now.ToConfirm != nil || waitsFromTill(t, s, owner) != 2 || text(whatTillsSaid(t, s, owner, second).ToConfirm) != codeB {
		t.Errorf("POS-03/S61 after: %+v", now)
	}
	trace := rows(t, d.Owner, actions)
	if trace != "1 product.from_till_confirmed catalog.product_barcode\n1 product.from_till_confirmed catalog.till_product" {
		t.Errorf("POS-03/S61 the trace is\n%s", trace)
	}

	// The second one has the page of before, and then the page of now.
	if got := confirmIt(t, s, pharmacist, first, version, its.ToConfirm); got != "changed" {
		t.Errorf("POS-03/S66 with the old page: %s", got)
	}
	if got := confirmIt(t, s, pharmacist, first, read(t, s, owner, first).version, nil); got != "already_confirmed" {
		t.Errorf("POS-03/S66 with the page of now: %s", got)
	}
	if got := confirmIt(t, s, owner, first, version, its.ToConfirm); got != "<nil>" {
		t.Errorf("POS-03/S66 sent again: %s", got)
	}
	if again := whatTillsSaid(t, s, owner, first); text(again.LookedBy) != "สมมติ เจ้าของ" || !again.LookedAt.Equal(*now.LookedAt) || rows(t, d.Owner, actions) != trace {
		t.Errorf("POS-03/S66 the first one is not who confirmed it any more: %+v", again)
	}

	// Without a barcode the product stays as it is, and the second one hears of it all the same.
	version = read(t, s, owner, nobody.Product).version
	if got := confirmIt(t, s, pharmacist, nobody.Product, version, nil) + confirmIt(t, s, owner, nobody.Product, version, nil); got != "<nil>already_confirmed" || read(t, s, owner, nobody.Product).version != version {
		t.Errorf("POS-03/S61 POS-03/S66 without a barcode: %s", got)
	}
	// Saved with the form: its barcode is left, and that is what is confirmed.
	left := catalogapi.TillProductConfirm{Version: read(t, s, owner, second).version, Barcode: ptr(codeB), BarcodeOnly: true}
	if got := said(s.confirmTillProduct(t.Context(), pharmacist, second, left)); got != "<nil>" || waitsFromTill(t, s, owner) != 0 {
		t.Errorf("POS-03/S61 the barcode that was left: %s", got)
	}
	if kept := whatTillsSaid(t, s, owner, second); text(kept.LookedBy) != "สมมติ เจ้าของ" {
		t.Errorf("POS-03/S66 who saved it first: %+v", kept)
	}
}

func tillOnly(_ catalogapi.TillProduct, err error) error { return err }

func TestFormOfProductFromTill(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	drug, unknown := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA), addedAt(t, s, till(1, 2), 2, "ของสมมติ ข", 2, codeB)
	version := read(t, s, owner, drug).version
	if got := change(t, s, owner, drug, false, func(d *details) { d.Kind = ptr("drug") }) + change(t, s, owner, unknown, false, func(d *details) { d.Kind = nil }); got != "<nil><nil>" {
		t.Fatalf("POS-03/S62 %s", got)
	}
	if p, u := read(t, s, owner, drug), read(t, s, owner, unknown); !p.needsPharmacist() || !strings.Contains(state(u), "kind_unknown") || p.waitsFromTill || u.waitsFromTill {
		t.Errorf("POS-03/S62 a drug %s, not known %s", state(p), state(u))
	}
	if got := confirmIt(t, s, pharmacist, drug, version, ptr(codeA)); got != "changed" || !read(t, s, owner, drug).needsPharmacist() {
		t.Errorf("POS-03/S66 somebody saved it first: %s", got)
	}
	if got := said(s.confirmTillProduct(t.Context(), owner, drug, catalogapi.TillProductConfirm{Version: read(t, s, owner, drug).version, Barcode: ptr(codeA), BarcodeOnly: true})); got != "<nil>" || !read(t, s, owner, drug).needsPharmacist() {
		t.Errorf("POS-03/S62 the barcode of the drug is confirmed (%s), and a pharmacist has to look all the same", got)
	}
}

func TestBarcodeThatIsNotConfirmedWithIt(t *testing.T) {
	s, d := setup(t)
	// The owner also works in the shop of the other legal entity.
	exec(t, d.Owner, tills+"; insert into org.staff_shop (shop_id, staff_id, role) values (2, 1, 'owner')")
	renamed, moved := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA), addedAt(t, s, till(1, 2), 2, "ของสมมติ ข", 2, codeB)
	refuse := func(scenario string, who db.Actor, id int64, code string, left int64) {
		t.Helper()
		version := read(t, s, who, id).version
		if its := whatTillsSaid(t, s, who, id); its.ToConfirm != nil || its.MustScan != (its.BarcodeAt == nil) {
			t.Errorf("%s the page offers %+v", scenario, its)
		}
		if got := confirmIt(t, s, who, id, version, &code); got != "changed" {
			t.Errorf("%s POS-03/S69 with the barcode: %s", scenario, got)
		}
		if got := confirmIt(t, s, who, id, version, nil); got != "<nil>" && got != "already_confirmed" || waitsFromTill(t, s, owner) != left {
			t.Errorf("%s: %s, and %d wait", scenario, got, waitsFromTill(t, s, owner))
		}
		if got := rows(t, d.Owner, "select count(*)::text from catalog.product_barcode where confirmed_at is not null and barcode = '"+code+"' and removed_at is null and product_unit_id in (select id from catalog.product_unit where product_id = "+fmt.Sprint(id)+")"); got != "0" {
			t.Errorf("%s the barcode was confirmed", scenario)
		}
	}
	refuse("POS-03/S61 added in another shop", db.Actor{Shop: 2, Staff: 1}, renamed, codeA, 2)
	exec(t, d.Owner, "delete from catalog.product_price") // with a price the base unit keeps its name
	if got := change(t, s, owner, renamed, false, func(d *details) { d.BaseUnit = "กล่อง" }); got != "<nil>" {
		t.Fatal(got)
	}
	refuse("POS-03/S61 its unit has another name", owner, renamed, codeA, 2)
	// Taken off here and put on another product.
	unitsOf := func(id int64) catalogapi.ProductUnits {
		t.Helper()
		page, err := s.units(t.Context(), owner, id)
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	if err := s.removeBarcode(t.Context(), owner, moved, unitsOf(moved).Units[0].Barcodes[0].Id, unitsOf(moved).Version); err != nil {
		t.Fatal(err)
	}
	other := add(t, s, owner, false, bare(ptr("food")))
	if whatTillsSaid(t, s, owner, moved).BarcodeAt != nil {
		t.Error("POS-03/S64 nothing has the barcode")
	}
	if _, _, err := s.addBarcode(t.Context(), owner, other, unitsOf(other).Units[0].Id, catalogapi.ProductBarcodeAdd{Version: unitsOf(other).Version, Barcode: codeB}); err != nil {
		t.Fatal(err)
	}
	its := whatTillsSaid(t, s, owner, moved)
	if its.BarcodeAt == nil || its.BarcodeAt.ProductId != other || text(its.Adds[0].Barcode) != codeB || whatTillsSaid(t, s, owner, renamed).BarcodeAt != nil {
		t.Errorf("POS-03/S60 POS-03/S64 %+v", its)
	}
	refuse("POS-03/S64", owner, moved, codeB, 1)
}

func TestWhoHearsOfProductFromTill(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	first, again := addedAt(t, s, till(1, 1), 1, "ของสมมติ", 1, codeA), addedAt(t, s, till(1, 2), 2, "ของสมมติ", 2, codeB)
	addedAt(t, s, till(1, 2), 3, "ของสมมติ อื่น", 2, "2000000000046")
	elsewhere := addedAt(t, s, till(2, 3), 4, "ของสมมติ", 3, "2000000000053")

	if got := addsOf(whatTillsSaid(t, s, owner, again)); strings.Count(got, "[") != 2 || !strings.HasPrefix(got, fmt.Sprintf("[%d one/two สมมติ เภสัช", again)) || !strings.Contains(got, fmt.Sprintf("[%d one/one สมมติ เจ้าของ", first)) || !strings.Contains(got, "2501 ") || !strings.Contains(got, "2502 ") {
		t.Errorf("POS-03/S67 %s", got)
	}
	other := db.Actor{Shop: 2, Staff: 3}
	hidden := func(when string) {
		t.Helper()
		if its := whatTillsSaid(t, s, other, first); strings.Contains(addsOf(its), "one/") || its.LookedBy != nil || its.HasMore {
			t.Errorf("POS-03/S65 %s, the other legal entity sees %+v", when, its)
		}
		if p := read(t, s, other, first); p.fromTill == nil || !p.fromTill.IsElsewhere || p.fromTill.SaidAt != nil || p.fromTill.SaidBy != nil {
			t.Errorf("POS-03/S65 POS-03/S70 %s, the product tells the other legal entity %+v", when, p.fromTill)
		}
	}
	hidden("before")
	if got := addsOf(whatTillsSaid(t, s, owner, elsewhere)); strings.Contains(got, "two/") || strings.Count(got, "[") != 2 {
		t.Errorf("POS-03/S65 shop 1 sees of the product of shop 2 %s", got)
	}
	got, p := confirmIt(t, s, owner, first, read(t, s, owner, first).version, ptr(codeA)), read(t, s, owner, first)
	if got != "<nil>" || p.fromTill.SaidAt == nil || p.fromTill.SaidBy == nil || p.fromTill.IsElsewhere {
		t.Errorf("POS-03/S65 its own shop: %s, and it sees %+v", got, p.fromTill)
	}
	hidden("after")
	if said(tillOnly(s.tillProduct(t.Context(), stranger, first))) != "not_found" || confirmIt(t, s, stranger, again, 1, nil) != "not_found" {
		t.Error("POS-03/S65 another group finds it")
	}
}

// Whatever became of the product since the page was opened, nobody hears that they confirmed what they did not.
func TestOldPageOfProductFromTill(t *testing.T) {
	type its = catalogapi.TillProductConfirm
	for name, one := range map[string]struct {
		meanwhile func(t *testing.T, s *Service, id int64, page catalogapi.ProductUnits)
		page      its
		want      string
		again     string // what the same request gets after that
	}{
		"nothing":            {nil, its{}, "<nil>", "<nil>"},
		"nothing, old price": {nil, its{PriceSatang: new(int64(2600))}, "changed", "changed"},
		"barcode taken off": {func(t *testing.T, s *Service, id int64, page catalogapi.ProductUnits) {
			if err := s.removeBarcode(t.Context(), pharmacist, id, page.Units[0].Barcodes[0].Id, page.Version); err != nil {
				t.Fatal(err)
			}
		}, its{}, "changed", "changed"},
		"barcode scanned by another": {func(t *testing.T, s *Service, id int64, page catalogapi.ProductUnits) {
			if _, _, err := s.addBarcode(t.Context(), pharmacist, id, page.Units[0].Id, catalogapi.ProductBarcodeAdd{Version: page.Version, Barcode: codeA}); err != nil {
				t.Fatal(err)
			}
		}, its{}, "changed", "changed"},
		"another name": {func(t *testing.T, s *Service, id int64, _ catalogapi.ProductUnits) {
			change(t, s, pharmacist, id, false, func(d *details) { d.TradeName = "Made-up other" })
		}, its{}, "changed", "changed"},
	} {
		for _, only := range []bool{false, true} { // whether this person saved the product before the page was opened
			t.Run(fmt.Sprint(name, only), func(t *testing.T) {
				s, d := setup(t)
				exec(t, d.Owner, tills)
				id := addedAt(t, s, till(1, 1), 0, "ของสมมติ", 1, codeA)
				if only {
					change(t, s, owner, id, false, func(d *details) { d.TradeName = "Made-up saved" })
				}
				page, err := s.units(t.Context(), owner, id)
				if err != nil {
					t.Fatal(err)
				}
				if one.meanwhile != nil {
					one.meanwhile(t, s, id, page)
				}
				in := one.page
				in.Version, in.Barcode, in.BarcodeOnly = page.Version, ptr(codeA), only
				before := rows(t, d.Owner, actions)
				if got := said(s.confirmTillProduct(t.Context(), owner, id, in)); got != one.want || (rows(t, d.Owner, actions) == before) != (got != "<nil>") {
					t.Errorf("POS-03/S69 %s, trace %s", got, rows(t, d.Owner, actions))
				}
				if got := said(s.confirmTillProduct(t.Context(), owner, id, in)); got != one.again {
					t.Errorf("POS-03/S69 again: %s", got)
				}
				in.Barcode = nil // a page that shows no barcode
				if got := said(s.confirmTillProduct(t.Context(), owner, id, in)); got != "changed" {
					t.Errorf("POS-03/S69 without the barcode, from the old page: %s", got)
				}
			})
		}
	}
}

func TestPriceThatIsConfirmed(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	id, other := addedAt(t, s, till(1, 1), 0, "ของสมมติ ก", 1, codeA), addedAt(t, s, till(1, 2), 1, "ของสมมติ ข", 2, codeB)
	set := func(satang int64) {
		t.Helper()
		all, err := s.productPrices(t.Context(), owner, id)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.savePrice(t.Context(), owner, id, all.Units[0].Id, wantedPrice{version: all.Units[0].Version, kind: catalogapi.PriceRetail, minQty: 1, satang: &satang}); err != nil {
			t.Fatal(err)
		}
	}
	with := func(id, satang int64, barcode string) string {
		t.Helper()
		return said(s.confirmTillProduct(t.Context(), owner, id, catalogapi.TillProductConfirm{Version: 1, Barcode: &barcode, PriceSatang: &satang}))
	}
	set(2600)
	if got := with(id, 2500, codeA); got != "changed" || waitsFromTill(t, s, owner) != 2 {
		t.Errorf("POS-03/S71 the price changed since: %s", got)
	}
	if got := with(other, 2501, codeB) + with(id, 2600, codeA); got != "<nil><nil>" || waitsFromTill(t, s, owner) != 0 {
		t.Errorf("POS-03/S71 the price of now: %s", got)
	}
	set(2700)
	if got := with(id, 2600, codeA) + with(id, 2700, codeA); got != "<nil>changed" {
		t.Errorf("POS-03/S71 sent again, and with a price that was not confirmed: %s", got)
	}
}

func TestMoreThanAPageOfTheSameName(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	for i := range byte(21) {
		if i == 20 {
			if its := whatTillsSaid(t, s, owner, 1); len(its.Adds) != 20 || its.HasMore {
				t.Errorf("POS-03/S72 with 20: %d, more %v", len(its.Adds), its.HasMore)
			}
		}
		sent(t, s, till(1, 1), fromTill(i+1, "ของสมมติ"))
	}
	if its := whatTillsSaid(t, s, owner, 1); len(its.Adds) != 20 || !its.HasMore {
		t.Errorf("POS-03/S72 with 21: %d, more %v", len(its.Adds), its.HasMore)
	}
}
