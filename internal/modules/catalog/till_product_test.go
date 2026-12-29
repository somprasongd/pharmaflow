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
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Tills that send by themselves: 1 and 2 in shop 1, 3 in shop 2, and 4 in shop 3 of another group.
const tills = `insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'one', 1), (1, 'B', 'two', 1), (2, 'A', 'three', 3), (3, 'A', 'four', 4)`

func till(shop, device int64) db.Actor {
	return db.Actor{Shop: shop, Device: device, Job: "send-bill"}
}

func fromTill(id byte, name string) FromTill {
	return FromTill{ID: [16]byte{id}, Name: name, Unit: "ชิ้น", Satang: 2500}
}

func send(t *testing.T, s *Service, who db.Actor, in FromTill, meanwhile ...func()) (out AddedFromTill, err error) {
	t.Helper()
	err = dbtest.Write(t, s.db, who, func(ctx context.Context, tx *db.Tx) (err error) {
		if err := audit.Do(ctx, tx, "bill.made_up", ""); err != nil {
			return err
		}
		out, err = s.AddFromTill(ctx, tx, in)
		for _, do := range meanwhile {
			do()
		}
		return err
	})
	return out, err
}

// sent is send of what makes no error, with the whys as text.
func sent(t *testing.T, s *Service, who db.Actor, in FromTill) (AddedFromTill, string) {
	t.Helper()
	out, err := send(t, s, who, in)
	if err != nil {
		t.Fatalf("%q: %v", in.Name, err)
	}
	return out, fmt.Sprint(out.Whys)
}

// onDevice is the product as a till gets it.
func onDevice(t *testing.T, s *Service, who db.Actor, id int64) (p ForDevice) {
	t.Helper()
	if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
		all, err := AllForDevice(ctx, r, time.Now().Add(time.Minute))
		if at := slices.IndexFunc(all, func(p ForDevice) bool { return p.ID == id }); at >= 0 {
			p = all[at]
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return p
}

func waitsFromTill(t *testing.T, s *Service, who db.Actor) (n int64) {
	t.Helper()
	if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) (err error) {
		n, err = CountFromTill(ctx, r)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestProductFromTill(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	in := fromTill(1, " ของ   สมมติ ")
	out, whys := sent(t, s, till(1, 1), in)
	if out.Product == 0 || whys != "[]" {
		t.Fatalf("POS-03/S1 %+v", out)
	}
	p := read(t, s, owner, out.Product)
	if p.details.TradeName != "ของ สมมติ" || *p.details.Kind != "other" || p.details.IngredientsKnown != catalogapi.IngredientsUnknown || state(p) != "[] true" || p.needsPharmacist() {
		t.Errorf("POS-03/S1 %+v", p)
	}
	here := onDevice(t, s, till(1, 1), out.Product)
	if !here.IsSold || len(here.Units) != 1 || here.Units[0].ID != out.Unit || here.Units[0].Factor != 1 || len(here.Units[0].Prices) != 1 || *here.Units[0].Prices[0].Satang != 2500 {
		t.Errorf("POS-03/S1 the till gets %+v", here)
	}
	if there := onDevice(t, s, till(2, 3), out.Product); there.ID == 0 || there.IsSold {
		t.Errorf("POS-03/S1 the other shop gets %+v", there)
	}
	if got := rows(t, d.Owner, "select (select count(*) from stock.stock_balance) || ' ' || (select count(*) from stock.stock_movement)"); got != "0 0" {
		t.Errorf("POS-03/S1 stock %s", got)
	}
	if here.TillID == nil || *here.TillID != in.ID || onDevice(t, s, till(1, 2), out.Product).TillID != nil {
		t.Errorf("POS-03/S12 the number of the till: %v", here.TillID)
	}

	// Nobody was there, so nobody is said to have done it.
	if got := rows(t, d.Owner, `select num_nonnulls(p.created_by, p.kind_by, u.created_by, h.created_by, r.created_by, t.said_by, t.said_at)::text from catalog.product p
		join catalog.product_unit u on u.product_id = p.id join catalog.shop_product h on h.product_id = p.id join catalog.product_price r on r.product_unit_id = u.id join catalog.till_product t on t.product_id = p.id`); got != "0" {
		t.Errorf("POS-03/S8 %s are known", got)
	}
	prices, err := s.productPrices(t.Context(), owner, out.Product)
	if err != nil || len(prices.Units[0].Now) != 1 || prices.Units[0].Now[0].SetBy != nil {
		t.Errorf("POS-03/S8 who set the price: %+v %v", prices, err)
	}
}

func TestProductFromTillAgain(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	type answer struct {
		out AddedFromTill
		err error
	}
	second := make(chan answer, 1)
	in := fromTill(1, "ของสมมติ")
	first, err := send(t, s, till(1, 1), in, func() { // the other one comes before this one is saved
		go func() {
			out, err := send(t, s, till(1, 1), in)
			second <- answer{out, err}
		}()
		for end := time.Now().Add(20 * time.Second); rows(t, d.Owner, "select count(*)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == "0" && time.Now().Before(end) && len(second) == 0; {
			time.Sleep(10 * time.Millisecond)
		}
	})
	if other := <-second; err != nil || other.err != nil || other.out.Product != first.Product || other.out.Unit != first.Unit || len(other.out.Whys) != 0 {
		t.Errorf("POS-03/S2 at once: %+v %v, %+v", first, err, other)
	}
	exec(t, d.Owner, "update catalog.product set trade_name = 'Made-up new name'; update catalog.product_unit set name = 'กล่อง'") // by the shop
	for how, change := range map[string]func(*FromTill){
		"[]":        func(in *FromTill) { in.Name = "  ของสมมติ " },
		"[differs]": func(in *FromTill) { in.Name = "ของอื่น" }, "[differs] ": func(in *FromTill) { in.Satang = 2600 }, " [differs]": func(in *FromTill) { in.Unit = "กล่อง" }, " [differs] ": func(in *FromTill) { in.Name = "" },
	} {
		again := in
		change(&again)
		if out, whys := sent(t, s, till(1, 1), again); out.Product != first.Product || out.Unit != first.Unit || whys != strings.TrimSpace(how) {
			t.Errorf("POS-03/S3 %+v: %+v", again, out)
		}
	}
	const all = "select (select count(*) from catalog.product) || ' ' || (select count(*) from catalog.product_price) || ' ' || (select count(*) from catalog.till_product)"
	if got := rows(t, d.Owner, all); got != "1 1 1" {
		t.Errorf("POS-03/S2 POS-03/S3 products, prices and what tills said: %s", got)
	}

	seen := map[int64]bool{first.Product: true}
	for _, who := range []db.Actor{till(1, 2), till(2, 3), till(3, 4)} {
		out, whys := sent(t, s, who, in)
		if seen[out.Product] || whys != "[]" {
			t.Errorf("POS-03/S4 %+v gets %+v", who, out)
		}
		seen[out.Product] = true
		if who.Shop == 3 {
			if _, err := s.product(t.Context(), owner, out.Product); said(err) != "not_found" {
				t.Errorf("POS-03/S4 another group sees it: %v", err)
			}
			if _, err := s.product(t.Context(), stranger, first.Product); said(err) != "not_found" {
				t.Errorf("POS-03/S4 it sees that of another group: %v", err)
			}
		}
	}
}

func TestProductFromTillThatIsWrong(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	for want, in := range map[string]FromTill{
		"[name_wrong unit_wrong price_wrong]": {ID: [16]byte{1}, Name: " ", Unit: "-"},
		"[name_wrong]":                        {ID: [16]byte{2}, Name: strings.Repeat("ก", 201), Unit: "ชิ้น", Satang: 1},
		"[unit_wrong]":                        {ID: [16]byte{3}, Name: "ของ", Unit: "a\x00", Satang: 1},
		"[price_wrong]":                       {ID: [16]byte{4}, Name: "ของ", Unit: "ชิ้น", Satang: MostSatang + 1},
		"[price_wrong] ":                      {ID: [16]byte{5}, Name: "ของ", Unit: "ชิ้น", Satang: -1},
	} {
		if out, whys := sent(t, s, till(1, 1), in); out.Product != 0 || out.Unit != 0 || whys != strings.TrimSpace(want) {
			t.Errorf("POS-03/S6 %s: %+v", want, out)
		}
	}
	if got := rows(t, d.Owner, "select count(*)::text from catalog.product"); got != "0" {
		t.Errorf("POS-03/S6 %s were made", got)
	}

	out, whys := sent(t, s, till(1, 1), fromTill(6, "Made-up product a")) // the name of a drug in the central data
	if p := read(t, s, owner, out.Product); whys != "[named_like_drug]" || state(p) != "[named_like_drug] true" || !p.needsPharmacist() {
		t.Errorf("POS-03/S5 %s, %+v", whys, p)
	}
	if again, whys := sent(t, s, till(1, 1), fromTill(6, "Made-up product a")); again.Product != out.Product || whys != "[named_like_drug]" {
		t.Errorf("POS-03/S5 sent again: %+v", again)
	}
	if got := change(t, s, pharmacist, out.Product, true, func(*details) {}); got != "<nil>" || state(read(t, s, owner, out.Product)) != "[] false" {
		t.Errorf("POS-03/S5 a pharmacist looked: %s", got)
	}
	if _, whys := sent(t, s, till(1, 1), fromTill(6, "Made-up product a")); whys != "[]" {
		t.Errorf("POS-03/S5 sent again after that: %s", whys)
	}
}

// likeBoth is a barcode that begins with prefix, has the right check digit, and is like the number of an ID card too.
func likeBoth(t *testing.T, prefix string) string {
	t.Helper()
	for n := range 1000 {
		code := prefix + fmt.Sprintf("%0*d", 12-len(prefix), n)
		barcode, card := 0, 0
		for i := range 12 {
			digit := int(code[i] - '0')
			barcode += digit * (1 + 2*(i%2))
			card += digit * (13 - i)
		}
		if last := (10 - barcode%10) % 10; last == (11-card%11)%10 {
			return code + fmt.Sprint(last)
		}
	}
	t.Fatal("none is like both")
	return ""
}

func TestBarcodeFromTill(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	for n, one := range []struct{ barcode, whys, has string }{
		{" 2000000 000053", "[]", "[{2000000000053 true}]"},
		{"2000000000053", "[barcode_taken]", "[]"},
		{"2000000000054", "[barcode_wrong]", "[]"},
		{"ก\x00", "[barcode_wrong]", "[]"},
		{" ", "[]", "[]"},
		{likeBoth(t, "3"), "[barcode_forbidden]", "[]"},
		{likeBoth(t, "885"), "[]", ""},
	} {
		in := fromTill(byte(n), "ของสมมติ")
		in.Barcode = &one.barcode
		out, whys := sent(t, s, till(1, 1), in)
		if whys != one.whys || out.Product == 0 {
			t.Errorf("POS-03/S7 number %d: %+v, want %s", n, out, one.whys)
			continue
		}
		if has := fmt.Sprint(onDevice(t, s, till(1, 1), out.Product).Units[0].Barcodes); one.has != "" && has != one.has {
			t.Errorf("POS-03/S7 number %d is there as %s", n, has)
		}
	}
	if got := rows(t, d.Owner, "select count(*) || ' ' || count(confirmed_by) from catalog.product_barcode"); got != "2 0" {
		t.Errorf("POS-03/S7 barcodes and those that somebody confirmed: %s", got)
	}
}

func TestScanWhatATillAdded(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	in := fromTill(1, "ของสมมติ")
	in.Barcode = ptr("2000000000053")
	out, _ := sent(t, s, till(1, 1), in)
	inShop(t, s, branch, out.Product)
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, %d, '2000000000022')", out.Unit)) // as one of the central data
	people := map[int64]db.Actor{1: owner, 2: branch}
	scans := func(when string, who db.Actor, want string) {
		t.Helper()
		if got := fmt.Sprint(onDevice(t, s, who, out.Product).Units[0].Barcodes); got != want {
			t.Errorf("POS-03/S7 %s, a till of shop %d gets %s, want %s", when, who.Shop, got, want)
		}
		page, err := s.units(t.Context(), people[who.Shop], out.Product)
		if err != nil {
			t.Fatal(err)
		}
		says := []BarcodeForDevice{}
		for _, b := range page.Units[0].Barcodes {
			found, err := s.findBarcode(t.Context(), people[who.Shop], b.Barcode)
			if err != nil || found.CanScan != b.CanScan || found.CanSell != b.CanScan || found.IsConfirmed != (b.ConfirmedAt != nil) {
				t.Errorf("POS-03/S7 %s, who looks for %s in shop %d gets %+v %v", when, b.Barcode, who.Shop, found, err)
			}
			says = append(says, BarcodeForDevice{b.Barcode, b.CanScan})
		}
		if got := fmt.Sprint(says); got != want {
			t.Errorf("POS-03/S7 %s, the page of the product in shop %d says %s, want %s", when, who.Shop, got, want)
		}
	}
	yes := true
	waits := func(when string, want int64) {
		t.Helper()
		page, err := s.products(t.Context(), owner, catalogapi.ListProductsParams{FromTill: &yes})
		if n := waitsFromTill(t, s, owner); err != nil || n != want || int64(len(page.Products)) != want {
			t.Errorf("POS-03/S9 POS-03/S10 %s: %d wait and the list has %d, want %d: %v", when, n, len(page.Products), want, err)
		}
	}
	const onlyIts, none = "[{2000000000053 true} {2000000000022 false}]", "[{2000000000053 false} {2000000000022 false}]"
	scans("at once", till(1, 1), onlyIts)
	scans("at once", till(1, 2), onlyIts)
	scans("at once", till(2, 3), none)

	if got := change(t, s, owner, out.Product, false, func(*details) {}); got != "<nil>" {
		t.Errorf("POS-03/S10 %s", got)
	}
	waits("saved, and nobody confirmed its barcode", 1)
	scans("saved as it is", till(1, 1), onlyIts)
	exec(t, d.Owner, "delete from catalog.product_price") // with a price the base unit keeps its name
	for _, name := range []string{"กล่อง", "ชิ้น"} {
		if got := change(t, s, owner, out.Product, false, func(d *details) { d.BaseUnit = name }); got != "<nil>" {
			t.Fatalf("POS-03/S7 %s", got)
		}
		scans("the unit became "+name, till(1, 1), none)
	}
	version := func() int32 { return read(t, s, owner, out.Product).version }
	added, _, err := s.addBarcode(t.Context(), owner, out.Product, out.Unit, catalogapi.ProductBarcodeAdd{Version: version(), Barcode: *in.Barcode})
	if err != nil {
		t.Fatal(err)
	}
	waits("confirmed", 0)
	scans("confirmed", till(2, 3), onlyIts)
	if got := change(t, s, owner, out.Product, false, func(d *details) { d.BaseUnit = "ถุง" }); got != "<nil>" {
		t.Fatalf("POS-03/S7 %s", got)
	}
	waits("to be confirmed again", 1)
	scans("to be confirmed again", till(1, 1), none)
	if err := s.removeBarcode(t.Context(), owner, out.Product, added.Id, version()); err != nil {
		t.Fatal(err)
	}
	waits("taken off", 0)
}

func TestOnlyATillHasNobody(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	out, _ := sent(t, s, till(1, 1), fromTill(1, "ของสมมติ"))
	typed := add(t, s, owner, false, bare(ptr("food")))
	price := func(shop, product, satang int64) string {
		return fmt.Sprintf("insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at) select %d, id, 'retail', 1, %d, now() from catalog.product_unit where product_id = %d", shop, satang, product)
	}
	for what, one := range map[string]struct {
		sql string
		ok  bool
	}{
		"a kind":                        {"insert into catalog.product (organization_id, trade_name, kind, kind_at) values (1, 'Made-up', 'food', now())", false},
		"a kind of what somebody typed": {fmt.Sprintf("update catalog.product set kind_by = null, created_by = null where id = %d", typed), false},
		"a price":                       {price(1, typed, 2500), false},
		"another price":                 {price(1, out.Product, 2600), false},
		"a price of another shop":       {price(2, out.Product, 2500), false},
		"its price":                     {price(1, out.Product, 2500), true},
		"a price for members":           {strings.Replace(price(1, out.Product, 2500), "'retail'", "'member'", 1), false},
		"a price from five on":          {strings.Replace(price(1, out.Product, 2500), "'retail', 1", "'retail', 5", 1), false},
		"a price of five together":      {strings.NewReplacer("starts_at)", "starts_at, is_total)", "'retail', 1", "'retail', 5", "now()", "now(), true").Replace(price(1, out.Product, 2500)), false},
		"no kind":                       {"insert into catalog.product (organization_id, trade_name) values (1, 'Made-up')", true},
	} {
		if _, err := d.Owner.Exec(t.Context(), one.sql); one.ok != (err == nil) || !one.ok && db.Violated(err) != "only_from_till" {
			t.Errorf("POS-03/S14 %s: %v", what, err)
		}
	}
}

func TestWhoTheTillNames(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	at := time.Date(2026, 12, 30, 17, 5, 0, 0, time.UTC) // after midnight in Thailand
	for n, one := range []struct {
		by   int64
		want string
	}{{2, "สมมติ เภสัช"}, {3, ""}, {4, ""}, {99, ""}} { // of another shop, of another group, and nobody
		in := fromTill(byte(n), "ของสมมติ")
		in.By, in.At = &one.by, &at
		out, _ := sent(t, s, till(1, 1), in)
		p := read(t, s, owner, out.Product)
		if p.fromTill == nil || p.fromTill.SaidAt == nil || !p.fromTill.SaidAt.Equal(at) || (p.fromTill.SaidBy == nil) != (one.want == "") || one.want != "" && *p.fromTill.SaidBy != one.want {
			t.Errorf("POS-03/S8 POS-03/S11 %d: %+v", one.by, p.fromTill)
		}
	}
	if p := read(t, s, owner, add(t, s, owner, false, bare(ptr("food")))); p.fromTill != nil {
		t.Errorf("POS-03/S11 no till added it: %+v", p.fromTill)
	}
}

func TestLookAtWhatATillAdded(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	inShop(t, s, owner, add(t, s, owner, false, bare(ptr("food"))))
	first, _ := sent(t, s, till(1, 1), fromTill(1, "ของสมมติ 1"))
	second, _ := sent(t, s, till(1, 1), fromTill(2, "ของสมมติ 2"))
	sent(t, s, till(2, 3), fromTill(1, "ของสมมติ 3"))
	yes := true
	counts := func(scenario string, want int64) {
		t.Helper()
		page, err := s.products(t.Context(), owner, catalogapi.ListProductsParams{FromTill: &yes})
		if n := waitsFromTill(t, s, owner); err != nil || n != want || int64(len(page.Products)) != want {
			t.Errorf("%s %d wait and the list has %d, want %d: %v", scenario, n, len(page.Products), want, err)
		}
	}
	counts("POS-03/S9", 2)
	if got := suspend(s, t, owner, second.Product, 1, true, "สมมติ"); got != "<nil>" {
		t.Fatal(got)
	}
	counts("POS-03/S9 suspended", 2)

	if got := change(t, s, owner, first.Product, false, func(d *details) { d.BaseUnit = "" }); got != "invalid baseUnit" {
		t.Errorf("POS-03/S10 %s", got)
	}
	counts("POS-03/S10 refused", 2)
	const trail = "select staff_id || ' ' || action from platform.audit_log where entity = 'catalog.till_product' and change = 'update' order by id"
	for range 2 {
		if got := change(t, s, owner, first.Product, false, func(*details) {}); got != "<nil>" {
			t.Errorf("POS-03/S10 %s", got)
		}
	}
	counts("POS-03/S10 saved as it is", 1)
	if got := change(t, s, pharmacist, second.Product, false, func(d *details) { d.Manufacturer = ptr("Made-up Maker") }); got != "<nil>" {
		t.Errorf("POS-03/S10 %s", got)
	}
	counts("POS-03/S10 changed", 0)
	if got := rows(t, d.Owner, trail); got != "1 product.looked_at\n2 product.changed" {
		t.Errorf("POS-03/S10 the trail has %s", got)
	}
	if n := waitsFromTill(t, s, branch); n != 1 {
		t.Errorf("POS-03/S9 %d wait in the other shop", n)
	}
	if p := read(t, s, owner, first.Product); p.version != 1 || p.fromTill == nil {
		t.Errorf("POS-03/S10 POS-03/S11 looked at: %+v", p)
	}
}
