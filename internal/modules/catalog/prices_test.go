package catalog

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

const (
	retail, member = catalogapi.PriceRetail, catalogapi.PriceMember
	priceRows      = "select count(*) || ' ' || (select count(*) from platform.audit_log where action like 'product.price_%') from catalog.product_price"
)

func unitPrices(t *testing.T, s *Service, who db.Actor, product, unit int64) catalogapi.UnitPrices {
	t.Helper()
	all, err := s.productPrices(t.Context(), who, product)
	if err != nil {
		t.Fatal(said(err))
	}
	for _, u := range all.Units {
		if u.Id == unit {
			return u
		}
	}
	return catalogapi.UnitPrices{}
}

// set sets a price from what the page shows now. No satang: it stops the price.
func set(t *testing.T, s *Service, who db.Actor, product, unit int64, kind catalogapi.PriceType, minQty int32, satang int64, later ...time.Time) string {
	t.Helper()
	in := wantedPrice{version: unitPrices(t, s, who, product, unit).Version, kind: kind, minQty: minQty}
	if satang != 0 {
		in.satang = &satang
	}
	if len(later) > 0 {
		in.startsAt = &later[0]
	}
	return said(s.savePrice(t.Context(), who, product, unit, in))
}

// must sets prices that nothing is wrong with.
func must(t *testing.T, s *Service, who db.Actor, product, unit int64, kind catalogapi.PriceType, minQty int32, satang int64, later ...time.Time) {
	t.Helper()
	if got := set(t, s, who, product, unit, kind, minQty, satang, later...); got != "<nil>" {
		t.Fatalf("%s %d %d: %s", kind, minQty, satang, got)
	}
}

// costs is what a line costs and why, or unknown.
func costs(t *testing.T, s *Service, who db.Actor, unit int64, quantity int32, isMember bool, at time.Time) string {
	t.Helper()
	got := "unknown"
	if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
		all, err := s.pricesOf(ctx, r, at, isMember, []Bought{{unit, quantity}})
		if err == nil && all[0].Total != nil {
			got = fmt.Sprint(*all[0].Total, " ", all[0].From)
		}
		return err
	}); err != nil {
		t.Fatal(said(err))
	}
	return got
}

// clock is that of the database, which says when a price begins. It is not quite the one of this computer.
func clock(t *testing.T, d dbtest.DB) (now time.Time) {
	t.Helper()
	if err := d.Owner.QueryRow(t.Context(), "select clock_timestamp()").Scan(&now); err != nil {
		t.Fatal(err)
	}
	return now
}

func shownPrices(all []catalogapi.ProductPrice) string {
	out := []string{}
	for _, p := range all {
		satang := "none"
		if p.PriceSatang != nil {
			satang = fmt.Sprint(*p.PriceSatang)
		}
		out = append(out, fmt.Sprint(p.PriceType, " ", p.MinQty, " ", satang))
	}
	return strings.Join(out, ", ")
}

func TestPricesOfAShop(t *testing.T) {
	s, d := setup(t)
	id, base, unit := strip(t, s, "Made-up Strip")
	began := time.Now()
	must(t, s, owner, id, unit, retail, 1, 12_000)
	must(t, s, owner, id, unit, retail, 10, 11_000)
	must(t, s, pharmacist, id, unit, member, 1, 11_500)
	u := unitPrices(t, s, owner, id, unit)
	if got := shownPrices(u.Now); got != "member 1 11500, retail 1 12000, retail 10 11000" || len(u.Later) != 0 {
		t.Fatalf("PRD-08/S1 %s, later %s", got, shownPrices(u.Later))
	}
	if p := u.Now[0]; p.SetBy == nil || *p.SetBy != "สมมติ เภสัช" || p.SetAt.Before(began.Add(-time.Minute)) {
		t.Errorf("PRD-08/S1 set by %v at %v", p.SetBy, p.SetAt)
	}
	if got := shownPrices(unitPrices(t, s, branch, id, unit).Now) + costs(t, s, branch, unit, 1, true, clock(t, d)); got != "unknown" {
		t.Errorf("PRD-08/S1 another shop has %s", got)
	}
	must(t, s, branch, id, unit, retail, 1, 9_000)
	if theirs, ours := costs(t, s, branch, unit, 1, false, clock(t, d)), costs(t, s, owner, unit, 1, false, clock(t, d)); theirs != "9000 retail" || ours != "12000 retail" {
		t.Errorf("PRD-08/S1 with a price in both shops: there %s, here %s", theirs, ours)
	}
	if got := shownPrices(unitPrices(t, s, owner, id, base).Now); got != "" {
		t.Errorf("PRD-08/S1 another unit has %s", got)
	}

	now := clock(t, d)
	for _, one := range []struct {
		scenario string
		quantity int32
		member   bool
		want     string
	}{
		{"PRD-08/S6", 1, false, "12000 retail"}, {"PRD-08/S6", 9, false, "108000 retail"}, {"PRD-08/S6", 10, false, "110000 quantity"},
		{"PRD-08/S6", 2, true, "23000 member"}, {"PRD-08/S6", 10, true, "110000 quantity"}, {"PRD-08/S7", 0, false, "unknown"},
	} {
		if got := costs(t, s, owner, unit, one.quantity, one.member, now); got != one.want {
			t.Errorf("%s %d, member %v: %s, want %s", one.scenario, one.quantity, one.member, got, one.want)
		}
	}
	must(t, s, owner, id, unit, member, 1, 12_000)
	if got := costs(t, s, owner, unit, 1, true, clock(t, d)); got != "12000 retail" {
		t.Errorf("PRD-08/S6 as much as retail: %s", got)
	}
	must(t, s, owner, id, unit, retail, 1, 13_000)
	must(t, s, owner, id, unit, member, 1, 0)
	if was, is := costs(t, s, owner, unit, 1, true, now), costs(t, s, owner, unit, 1, true, clock(t, d)); was != "11500 member" || is != "13000 retail" {
		t.Errorf("PRD-08/S5 it was %s and is %s", was, is)
	}
	must(t, s, owner, id, unit, retail, 1, 0)
	must(t, s, owner, id, base, member, 1, 500)
	if got := costs(t, s, owner, unit, 9, true, clock(t, d)) + ", " + costs(t, s, owner, base, 1, false, clock(t, d)) + ", " + costs(t, s, owner, 9999, 1, false, clock(t, d)); got != "unknown, unknown, unknown" {
		t.Errorf("PRD-08/S7 without a price that holds: %s", got)
	}

	all, err := s.priceChanges(t.Context(), owner, id, nil)
	if err != nil || len(all.Changes) != 8 || all.Next != nil {
		t.Fatalf("PRD-08/S5 %d changes, %v", len(all.Changes), err)
	}
	if c := all.Changes[1]; c.Unit != "แผง" || c.Factor != 10 || c.Price.PriceSatang != nil || *c.Price.SetBy != "สมมติ เจ้าของ" || c.IsCancelled || c.IsRetired {
		t.Errorf("PRD-08/S5 the change is %+v", c)
	}
	exec(t, d.Owner, fmt.Sprintf(`insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by)
		select 1, %d, 'retail', 1, n, now(), 1 from generate_series(1, 100) n`, unit))
	first, _ := s.priceChanges(t.Context(), owner, id, nil)
	if first.Next == nil {
		t.Fatal("PRD-08/S5 no second page")
	}
	if rest, err := s.priceChanges(t.Context(), owner, id, first.Next); err != nil || len(first.Changes) != 100 || len(rest.Changes) != 8 || rest.Next != nil {
		t.Errorf("PRD-08/S5 pages of %d and %d, %v", len(first.Changes), len(rest.Changes), err)
	}
}

func TestPricesThatAreWrong(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	past, far := time.Now().Add(-time.Hour), time.Now().AddDate(2, 0, 0)
	ok := int64(1000)
	for _, one := range []struct {
		in   wantedPrice
		want string
	}{
		{wantedPrice{kind: retail, minQty: 1, satang: new(int64)}, "invalid priceSatang"}, {wantedPrice{kind: retail, minQty: 1, satang: ptrTo(-1)}, "invalid priceSatang"},
		{wantedPrice{kind: retail, minQty: 1, satang: ptrTo(100_000_001)}, "invalid priceSatang"}, {wantedPrice{kind: retail, satang: &ok}, "invalid minQty"},
		{wantedPrice{kind: retail, minQty: 100_001, satang: &ok}, "invalid minQty"}, {wantedPrice{kind: member, minQty: 2, satang: &ok}, "invalid minQty"},
		{wantedPrice{kind: retail, minQty: 1, satang: &ok, isTotal: true}, "invalid isTotal"}, {wantedPrice{kind: "wholesale", minQty: 1, satang: &ok}, "invalid priceType"},
		{wantedPrice{kind: retail, minQty: 1, satang: &ok, startsAt: &past}, "invalid startsAt"}, {wantedPrice{kind: retail, minQty: 1, satang: &ok, startsAt: &far}, "invalid startsAt"},
	} {
		if got := said(s.savePrice(t.Context(), owner, id, unit, one.in)); got != one.want {
			t.Errorf("PRD-08/S2 %+v: %s, want %s", one.in, got, one.want)
		}
	}
	if got := rows(t, d.Owner, priceRows); got != "0 0" {
		t.Errorf("PRD-08/S2 rows and entries: %s", got)
	}
	june, july := time.Now().AddDate(0, 1, 0), time.Now().AddDate(0, 2, 0)
	for step := range int32(4) {
		must(t, s, owner, id, unit, retail, step+2, 900)
	}
	must(t, s, owner, id, unit, retail, 6, 800, july)
	if got := set(t, s, owner, id, unit, retail, 7, 700, june) + ", " + set(t, s, owner, id, unit, retail, 7, 700); got != "invalid minQty, invalid minQty" {
		t.Errorf("PRD-08/S3 a sixth step in July: %s", got)
	}
	must(t, s, owner, id, unit, retail, 2, 0, july)
	must(t, s, owner, id, unit, retail, 7, 700, july)
	if got := cancel(t, s, owner, id, unit, retail, 2, july); got != "invalid minQty" {
		t.Errorf("PRD-08/S3 the step that was to stop stays: %s", got)
	}
}

func ptrTo(n int64) *int64 { return &n }

func cancel(t *testing.T, s *Service, who db.Actor, product, unit int64, kind catalogapi.PriceType, minQty int32, at time.Time) string {
	t.Helper()
	return said(s.savePrice(t.Context(), who, product, unit, wantedPrice{version: unitPrices(t, s, who, product, unit).Version, kind: kind, minQty: minQty, startsAt: &at, cancel: true}))
}

func TestPricesForLater(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	soon, later := time.Now().Add(24*time.Hour), time.Now().Add(48*time.Hour)
	must(t, s, owner, id, unit, retail, 1, 1000)
	must(t, s, owner, id, unit, retail, 1, 1200, soon)
	must(t, s, owner, id, unit, retail, 1, 0, later)
	must(t, s, owner, id, unit, retail, 1, 1100)
	u := unitPrices(t, s, owner, id, unit)
	if now, next := shownPrices(u.Now), shownPrices(u.Later); now != "retail 1 1100" || next != "retail 1 1200, retail 1 none" {
		t.Errorf("PRD-08/S4 now %s, later %s", now, next)
	}
	when := func() string {
		return strings.Join([]string{costs(t, s, owner, unit, 1, false, soon.Add(-time.Second)), costs(t, s, owner, unit, 1, false, soon.Add(time.Second)), costs(t, s, owner, unit, 1, false, later.Add(time.Second))}, ", ")
	}
	if got := when(); got != "1100 retail, 1200 retail, unknown" {
		t.Errorf("PRD-08/S4 %s", got)
	}
	version := u.Version
	if got := cancel(t, s, owner, id, unit, retail, 1, later) + ", " + when(); got != "<nil>, 1100 retail, 1200 retail, 1200 retail" {
		t.Errorf("PRD-08/S4 the last one is cancelled: %s", got)
	}
	if got := cancel(t, s, owner, id, unit, retail, 1, later.Add(time.Hour)) + ", " + cancel(t, s, owner, id, unit, member, 1, soon); got != "price_not_found, price_not_found" {
		t.Errorf("PRD-08/S4 nothing to cancel: %s", got)
	}

	before := rows(t, d.Owner, priceRows)
	old := func(in wantedPrice) string {
		in.version = version
		in.minQty = 1
		return said(s.savePrice(t.Context(), owner, id, unit, in))
	}
	got := strings.Join([]string{old(wantedPrice{kind: retail, satang: ptrTo(1100)}), old(wantedPrice{kind: retail, satang: ptrTo(1200), startsAt: &soon}), old(wantedPrice{kind: retail, startsAt: &later, cancel: true}), old(wantedPrice{kind: member})}, " ")
	if got != "<nil> <nil> <nil> <nil>" || rows(t, d.Owner, priceRows) != before {
		t.Errorf("PRD-08/S12 sent again: %s, and %s rows and entries became %s", got, before, rows(t, d.Owner, priceRows))
	}
	got = strings.Join([]string{old(wantedPrice{kind: retail, satang: ptrTo(1300)}), old(wantedPrice{kind: retail}), old(wantedPrice{kind: retail, startsAt: &soon, cancel: true})}, " ")
	if got != "changed changed changed" || rows(t, d.Owner, priceRows) != before {
		t.Errorf("PRD-08/S12 from an old page: %s, and %s rows and entries became %s", got, before, rows(t, d.Owner, priceRows))
	}
}

func TestPricesOfDrugs(t *testing.T) {
	s, d := setup(t)
	unknown := bare(nil)
	unknown.TradeName = "Made-up Unknown"
	for name, made := range map[string]details{"a drug": drug(), "no kind": unknown} {
		id := add(t, s, owner, false, made)
		all, err := s.productPrices(t.Context(), owner, id)
		if err != nil {
			t.Fatal(err)
		}
		unit := all.Units[0].Id
		for _, who := range []db.Actor{owner, branch} {
			must(t, s, who, id, unit, retail, 1, 1000)
			must(t, s, who, id, unit, retail, 3, 800)
			must(t, s, who, id, unit, member, 1, 500)
		}
		try := func(when, want string, who db.Actor) {
			t.Helper()
			if got := costs(t, s, who, unit, 3, true, clock(t, d)); got != want {
				t.Errorf("PRD-08/S8 %s, %s: %s, want %s", name, when, got, want)
			}
		}
		try("closed", "3000 retail", owner)
		exec(t, d.Owner, `insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', true, 'สมมติ', now(), 1, 1)
			on conflict (shop_id, key) do update set enabled = true, reason = 'สมมติ'`)
		try("open", "2400 quantity", owner)
		try("open in another shop", "3000 retail", branch)
		exec(t, d.Owner, "update org.shop_option set enabled = false, reason = null")
		try("closed again", "3000 retail", owner)
	}
}

func TestPricesWhileItMayBeADrug(t *testing.T) {
	s, d := setup(t)
	for name, how := range map[string]func(*details){
		"was a drug":        func(d *details) { d.Kind, d.LegalClass = ptr("food"), nil },
		"named like a drug": nil,
	} {
		made := drug()
		if how == nil {
			made = named("Made-up Product A")
		}
		id := add(t, s, owner, false, made)
		all, err := s.productPrices(t.Context(), owner, id)
		if err != nil {
			t.Fatal(err)
		}
		unit := all.Units[0].Id
		must(t, s, owner, id, unit, retail, 1, 1000)
		must(t, s, owner, id, unit, retail, 3, 800)
		must(t, s, owner, id, unit, member, 1, 500)
		if how != nil {
			if got := change(t, s, owner, id, false, how); got != "<nil>" {
				t.Fatal(got)
			}
		}
		if got := costs(t, s, owner, unit, 3, true, clock(t, d)); got != "3000 retail" {
			t.Errorf("PRD-08/S17 %s, and no pharmacist has looked: %s %s", name, got, state(read(t, s, owner, id)))
		}
		if got := change(t, s, pharmacist, id, true, func(*details) {}); got != "<nil>" {
			t.Fatal(got)
		}
		if got := costs(t, s, owner, unit, 3, true, clock(t, d)); got != "1500 member" {
			t.Errorf("PRD-08/S17 %s, and a pharmacist said it is none: %s", name, got)
		}
	}
}

func TestPriceOfSomeTogether(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	must(t, s, owner, id, unit, retail, 1, 4000)
	if got := said(s.savePrice(t.Context(), owner, id, unit, wantedPrice{version: unitPrices(t, s, owner, id, unit).Version, kind: retail, minQty: 3, satang: ptrTo(10_000), isTotal: true})); got != "<nil>" {
		t.Fatal(got)
	}
	for quantity, want := range map[int32]string{2: "8000 retail", 3: "10000 quantity", 4: "13333 quantity", 5: "16667 quantity", 6: "20000 quantity"} {
		if got := costs(t, s, owner, unit, quantity, false, clock(t, d)); got != want {
			t.Errorf("PRD-08/S9 %d: %s, want %s", quantity, got, want)
		}
	}
}

func TestPriceStaysWithItsUnit(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	other, _, _ := strip(t, s, "Made-up Other")
	scan(t, s, id, unit, "2000000000039")
	asked := func() *int64 {
		f, err := s.findBarcode(t.Context(), owner, "2000000000039")
		if err != nil {
			t.Fatal(said(err))
		}
		return f.PriceSatang
	}
	if got := asked(); got != nil {
		t.Errorf("PRD-08/S15 without a price: %d", *got)
	}
	must(t, s, owner, id, unit, retail, 1, 1000)
	must(t, s, owner, id, unit, member, 1, 500)
	if got := asked(); got == nil || *got != 1000 {
		t.Errorf("PRD-08/S15 scanned: %v", got)
	}
	sold := clock(t, d)
	twelve, got := saveUnit(t, s, owner, id, unit, "แผง", 12)
	if u := unitPrices(t, s, owner, id, twelve); got != "<nil>" || u.Factor != 12 || u.Version != 0 || len(u.Now) != 0 || asked() != nil {
		t.Errorf("PRD-08/S10 the new unit: %s %+v", got, u)
	}
	if was, is := costs(t, s, owner, unit, 1, false, sold), costs(t, s, owner, unit, 1, false, clock(t, d)); was != "1000 retail" || is != "unknown" {
		t.Errorf("PRD-08/S10 PRD-08/S7 the old unit cost %s and costs %s", was, is)
	}
	if all, err := s.priceChanges(t.Context(), owner, id, nil); err != nil || len(all.Changes) != 2 || !all.Changes[0].IsRetired || all.Changes[0].Factor != 10 {
		t.Errorf("PRD-08/S10 the history: %+v %v", all, err)
	}
	if a, b := set(t, s, owner, id, unit, retail, 1, 1000), set(t, s, owner, other, twelve, retail, 1, 1000); a != "unit_not_found" || b != "unit_not_found" {
		t.Errorf("PRD-08/S10 a price for the old unit: %s, for a unit of another product: %s", a, b)
	}
}

func TestWhoSetsPrices(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	must(t, s, owner, id, unit, retail, 1, 1000)
	before := rows(t, d.Owner, priceRows)
	in := wantedPrice{version: unitPrices(t, s, owner, id, unit).Version, kind: retail, minQty: 1, satang: ptrTo(1)}
	_, prices := s.productPrices(t.Context(), stranger, id)
	_, changes := s.priceChanges(t.Context(), stranger, id, nil)
	if got := strings.Join([]string{said(s.savePrice(t.Context(), stranger, id, unit, in)), said(prices), said(changes), costs(t, s, stranger, unit, 1, false, clock(t, d))}, " "); got != "not_found not_found not_found unknown" {
		t.Errorf("PRD-08/S11 another group: %s", got)
	}
	exec(t, d.Owner, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'edit-prices', false)") // edit-products stays
	if got := said(s.savePrice(t.Context(), owner, id, unit, in)); got != "forbidden" || rows(t, d.Owner, priceRows) != before {
		t.Errorf("PRD-08/S11 the right is gone: %s", got)
	}
}

func TestPricesLeaveTraces(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	soon := time.Now().Add(time.Hour)
	must(t, s, owner, id, unit, retail, 1, 1000)
	must(t, s, pharmacist, id, unit, retail, 1, 1200, soon)
	if got := cancel(t, s, owner, id, unit, retail, 1, soon); got != "<nil>" {
		t.Fatal(got)
	}
	must(t, s, owner, id, unit, retail, 1, 0)
	want := "1 product.price_set 1000 false\n2 product.price_set 1200 false\n1 product.price_cancelled  true\n1 product.price_stopped  false"
	if got := rows(t, d.Owner, "select concat(staff_id, ' ', action, ' ', after ->> 'price_satang', ' ', after ->> 'is_cancelled') from platform.audit_log where entity = 'catalog.product_price' order by id"); got != want {
		t.Errorf("PRD-08/S14 got\n%s\nwant\n%s", got, want)
	}
}

func TestDatabaseKeepsPrices(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	must(t, s, owner, id, unit, retail, 1, 1000)
	const row = "insert into catalog.product_price (product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 'retail', 1, "
	for sql, want := range map[string]string{
		"update catalog.product_price set price_satang = 1": "permission denied",
		"delete from catalog.product_price":                 "permission denied",
		row + "0, now(), 1)":                                "product_price_price_satang_check",
		row + "1, now() - interval '1 second', 1)":          "product_price_not_back",
		"insert into catalog.product_price (product_unit_id, price_type, min_qty, starts_at, created_at, created_by) values (1, 'retail', 1, now(), now(), 1)": "permission denied",
		"insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, starts_at, created_by) values (2, 1, 'retail', 1, now(), 1)":        "row-level security",
	} {
		if err := db.New(d.App).Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "made.up", ""); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		}); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("PRD-08/S13 %s: got %v, want %s", sql, err, want)
		}
	}
}

func TestRenameUnitWithPrices(t *testing.T) {
	s, d := setup(t)
	id := add(t, s, owner, false, named("Made-up Bar"))
	box, _ := saveUnit(t, s, owner, id, 0, "ลัง", 12)
	rename := func(what, to, want string) {
		t.Helper()
		if got := change(t, s, owner, id, false, func(d *details) { d.BaseUnit = to }); got != want {
			t.Errorf("PRD-08/S16 %s: got %s, want %s", what, got, want)
		}
	}
	rename("nobody has a price", "ซอง", "<nil>")
	must(t, s, branch, id, box, retail, 1, 10000)
	before := read(t, s, owner, id)
	rename("the other shop has one of a box", "กล่อง", "unit_in_use")
	if after := read(t, s, owner, id); after.version != before.version || after.details.BaseUnit != "ซอง" {
		t.Errorf("PRD-08/S16 refused, but it is %+v", after)
	}
	if got := change(t, s, owner, id, false, func(d *details) { d.Manufacturer = ptr("Made-up Maker") }); got != "<nil>" {
		t.Errorf("PRD-08/S16 something else: %s", got)
	}
	for who, want := range map[db.Actor]bool{owner: true, stranger: false} {
		if err := db.New(d.App).Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
			var has bool
			if err := r.QueryRow(ctx, "select catalog.has_price($1)", id).Scan(&has); err != nil || has != want {
				t.Errorf("PRD-08/S16 shop %d is told %v: %v", who.Shop, has, err)
			}
			return nil
		}); err != nil {
			t.Error(err)
		}
	}
	tomorrow := clock(t, d).Add(24 * time.Hour)
	must(t, s, branch, id, box, retail, 1, 0)
	must(t, s, branch, id, box, retail, 1, 11000, tomorrow)
	rename("one is set for tomorrow", "กล่อง", "unit_in_use")
	if got := cancel(t, s, branch, id, box, retail, 1, tomorrow); got != "<nil>" {
		t.Fatal(got)
	}
	rename("stopped and cancelled", "กล่อง", "<nil>")

	now := read(t, s, owner, id)
	now.details.BaseUnit = "แผง"
	got := meanwhile(t, d.Owner, fmt.Sprintf("select 1 from catalog.product where id = %d for no key update; insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) select shop_id, product_unit_id, price_type, min_qty, 10000, now(), created_by from catalog.product_price limit 1", id),
		func() error { return s.changeProduct(t.Context(), owner, id, now.version, false, now.details) })
	if said(got) != "unit_in_use" {
		t.Errorf("PRD-08/S16 another device sets a price at the same time: %s", said(got))
	}
	old := wantedPrice{version: unitPrices(t, s, branch, id, box).Version, kind: retail, minQty: 1, satang: ptrTo(9000)}
	got = meanwhile(t, d.Owner, fmt.Sprintf("select 1 from catalog.product where id = %d for no key update; insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) select shop_id, product_unit_id, price_type, min_qty, 12000, now(), created_by from catalog.product_price limit 1", id),
		func() error { return s.savePrice(t.Context(), branch, id, box, old) })
	if said(got) != "changed" {
		t.Errorf("PRD-08/S16 two devices set the price at the same time: %s", said(got))
	}
}

func TestPageFromBeforeARename(t *testing.T) {
	s, d := setup(t)
	id, _, unit := strip(t, s, "Made-up Strip")
	soon := clock(t, d).Add(time.Hour)
	must(t, s, owner, id, unit, retail, 1, 1000)
	must(t, s, owner, id, unit, member, 1, 900, soon)
	page, kept := unitPrices(t, s, owner, id, unit), rows(t, d.Owner, priceRows)
	try := func(name, base string) string {
		in := wantedPrice{version: page.Version, seen: &seenUnit{name, base, page.ReadAt}, kind: retail, minQty: 1}
		stop, setTo, again, cancelled := in, in, in, in
		setTo.satang, again.satang = ptrTo(2000), ptrTo(1000)
		cancelled.kind, cancelled.startsAt, cancelled.cancel = member, &soon, true
		out := []string{}
		for _, one := range []wantedPrice{setTo, again, stop, cancelled} {
			out = append(out, said(s.savePrice(t.Context(), owner, id, unit, one)))
		}
		return strings.Join(out, " ")
	}
	if _, got := saveUnit(t, s, owner, id, unit, "กล่อง", 10); got != "<nil>" {
		t.Fatal(got)
	}
	const refused = "changed changed changed changed"
	for _, was := range [][2]string{{"แผง", "เม็ด"}, {"กล่อง", "แคปซูล"}, {"", ""}} {
		if got := try(was[0], was[1]); got != refused || rows(t, d.Owner, priceRows) != kept {
			t.Errorf("PRD-08/S23 a page that calls them %q: %s", was, got)
		}
	}
	if got := unitPrices(t, s, owner, id, unit); got.Name != "กล่อง" || got.Version != page.Version {
		t.Errorf("PRD-08/S23 only the name is new: %+v", got)
	}
	if got := try("กล่อง", "เม็ด"); got != "<nil> changed changed changed" { // the first one gave the prices another version
		t.Errorf("PRD-08/S23 a page of now: %s", got)
	}
}

func TestPageFromBeforeAPriceBegan(t *testing.T) {
	dbtest.Alone(t, "a price begins 2 seconds after it started")
	s, d := setup(t)
	var id, base, unit int64
	var soon time.Time
	var page, calm catalogapi.UnitPrices
	// Once more with a longer time when this computer was too slow, and it began already.
	for wait := 2 * time.Second; len(page.Later) != 1; wait *= 4 {
		id, base, unit = strip(t, s, "Made-up Strip "+wait.String())
		must(t, s, owner, id, unit, retail, 1, 12_050)
		must(t, s, owner, id, base, retail, 1, 1300)
		soon = clock(t, d).Add(wait)
		got := set(t, s, owner, id, unit, retail, 1, 13_000, soon) + set(t, s, owner, id, base, member, 1, 1200, soon) + cancel(t, s, owner, id, base, member, 1, soon)
		page, calm = unitPrices(t, s, owner, id, unit), unitPrices(t, s, owner, id, base)
		if began := len(page.Later) != 1; !began && got != "<nil><nil><nil>" || began && wait > time.Minute {
			t.Fatal(began, got)
		}
	}
	for !clock(t, d).After(soon) {
		time.Sleep(100 * time.Millisecond)
	}
	from := func(page catalogapi.UnitPrices, in wantedPrice) string {
		in.version, in.seen, in.minQty = page.Version, &seenUnit{page.Name, "เม็ด", page.ReadAt}, 1
		return said(s.savePrice(t.Context(), owner, id, page.Id, in))
	}
	kept, tomorrow := rows(t, d.Owner, priceRows), soon.Add(24*time.Hour)
	for what, in := range map[string]wantedPrice{
		"stop": {kind: retail}, "change": {kind: retail, satang: ptrTo(12_500)}, "for members": {kind: member, satang: ptrTo(9000)},
		"for later": {kind: retail, satang: ptrTo(14_000), startsAt: &tomorrow}, "cancel": {kind: retail, startsAt: &soon, cancel: true},
	} {
		if got := from(page, in); got != "changed" || rows(t, d.Owner, priceRows) != kept {
			t.Errorf("PRD-08/S26 %s, from a page of before: %s", what, got)
		}
	}
	if got := costs(t, s, owner, unit, 1, false, clock(t, d)); got != "13000 retail" {
		t.Errorf("PRD-08/S26 the price that began: %s", got)
	}
	// Its answer was lost, and meanwhile the price began.
	if got := from(page, wantedPrice{kind: retail, satang: ptrTo(13_000), startsAt: &soon}); got != "<nil>" || rows(t, d.Owner, priceRows) != kept {
		t.Errorf("PRD-08/S26 PRD-08/S12 sent again after it began: %s", got)
	}
	if got := from(calm, wantedPrice{kind: retail, satang: ptrTo(1400)}); got != "<nil>" {
		t.Errorf("PRD-08/S26 what was cancelled does not begin: %s", got)
	}
	page = unitPrices(t, s, owner, id, unit)
	first := from(page, wantedPrice{kind: retail})
	kept = rows(t, d.Owner, priceRows)
	if again := from(page, wantedPrice{kind: retail}); first != "<nil>" || again != "<nil>" || rows(t, d.Owner, priceRows) != kept {
		t.Errorf("PRD-08/S26 PRD-08/S12 from a page of now, and sent again: %s, %s", first, again)
	}
}

func TestPageSaysWhichPricesAreUsed(t *testing.T) {
	s, d := setup(t)
	medicine, food := add(t, s, owner, false, drug()), add(t, s, owner, false, named("Made-up Bar"))
	unsure := bare(nil)
	unsure.TradeName = "Made-up Unknown"
	unknown := add(t, s, owner, false, unsure)
	try := func(when string, who db.Actor, product int64, want string) {
		t.Helper()
		all, err := s.productPrices(t.Context(), who, product)
		if err != nil {
			t.Fatal(said(err))
		}
		unit := all.Units[0].Id
		if len(all.Units[0].Now) == 0 {
			must(t, s, who, product, unit, retail, 1, 1000)
			must(t, s, who, product, unit, retail, 3, 800)
			must(t, s, who, product, unit, member, 1, 900)
		}
		at := clock(t, d)
		// What the page says, and what a line really costs.
		if got := fmt.Sprint(all.UsesMember, all.UsesQuantity, " ", costs(t, s, who, unit, 1, true, at), " ", costs(t, s, who, unit, 3, false, at)); got != want {
			t.Errorf("PRD-08/S21 %s: %s, want %s", when, got, want)
		}
	}
	try("a drug", owner, medicine, "false false 1000 retail 3000 retail")
	try("no kind", owner, unknown, "false false 1000 retail 3000 retail")
	try("food", owner, food, "true true 900 member 2400 quantity")
	exec(t, d.Owner, "insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', true, 'สมมติ', now(), 1, 1)")
	try("a drug, opened", owner, medicine, "false true 1000 retail 2400 quantity")
	try("a drug in another shop", branch, medicine, "false false 1000 retail 3000 retail")
}

// priceCases is test/cases/line-price.json, which the rules of the terminal in packages/rules have to give the same
// answers to. The file says what each field is.
type priceCases struct {
	About        []string
	StartsAt, At time.Time
	Groups       []struct {
		Name    string
		Product struct {
			Kind                           *string
			NeedsPharmacist, NamedLikeDrug *bool
		}
		UnitRetiredAt *time.Time
		Prices        []struct {
			Kind                 string
			MinQty               int32
			Satang               *int64
			IsTotal, IsCancelled bool
			StartsAt             *time.Time
		}
		Lines []struct {
			Name          string
			Quantity      *int32
			IsMember      bool
			DrugBulkPrice *bool
			At            *time.Time
			Want          string
		}
	}
}

// readPriceCases refuses a field that this side does not know: it would be left out of the test in silence.
func readPriceCases(file []byte) (all priceCases, err error) {
	from := json.NewDecoder(bytes.NewReader(file))
	from.DisallowUnknownFields()
	if err := from.Decode(&all); err != nil {
		return all, err
	}
	if len(all.Groups) == 0 {
		return all, errors.New("no cases")
	}
	for _, g := range all.Groups {
		if len(g.Lines) == 0 {
			return all, errors.New("no cases")
		} else if g.Product.NeedsPharmacist == nil || g.Product.NamedLikeDrug == nil {
			return all, errors.New("nobody said whether it may be a drug")
		}
		for _, l := range g.Lines {
			if l.Quantity == nil {
				return all, errors.New("no quantity")
			}
		}
	}
	return all, nil
}

func TestPriceCasesThatTheTerminalHasToo(t *testing.T) {
	file, err := os.ReadFile("../../../test/cases/line-price.json")
	if err != nil {
		t.Fatal(err)
	}
	all, err := readPriceCases(file)
	if err != nil {
		t.Fatalf("POS-02/S8 %v", err)
	}
	s, d := setup(t)
	put := func(sql string, args ...any) {
		t.Helper()
		if err := dbtest.Exec(t, d.Owner, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	for i, g := range all.Groups {
		id, _, unit := strip(t, s, fmt.Sprint("Made-up Strip ", i))
		put(`update catalog.product set kind = $2::text, kind_by = case when $2 is not null then kind_by end, kind_at = case when $2 is not null then kind_at end,
			legal_class = case when $2 = 'drug' then 'dangerous' end, needs_pharmacist = $3, named_like_drug = $4 where id = $1`, id, g.Product.Kind, *g.Product.NeedsPharmacist, *g.Product.NamedLikeDrug)
		if g.UnitRetiredAt != nil {
			put("update catalog.product_unit set retired_at = $2, retired_by = 1 where id = $1", unit, g.UnitRetiredAt)
		}
		for _, p := range g.Prices {
			starts := all.StartsAt
			if p.StartsAt != nil {
				starts = *p.StartsAt
			}
			put(`insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, is_total, is_cancelled, starts_at, created_at, created_by)
				values (1, $1, $2, $3, $4, $5, $6, $7, $7, 1)`, unit, p.Kind, p.MinQty, p.Satang, p.IsTotal, p.IsCancelled, starts)
		}
		for _, l := range g.Lines {
			put("delete from org.shop_option")
			if l.DrugBulkPrice != nil {
				put("insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', $1, case when $1 then 'สมมติ' end, now(), 1, 1)", *l.DrugBulkPrice)
			}
			at := all.At
			if l.At != nil {
				at = *l.At
			}
			got := "unknown"
			if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
				is, err := s.pricesOf(ctx, r, at, l.IsMember, []Bought{{unit, *l.Quantity}})
				if err == nil && is[0].Total != nil {
					got = fmt.Sprintf("%d %s, %d for %d", *is[0].Total, is[0].From, is[0].Satang, is[0].Per)
				}
				return err
			}); err != nil {
				t.Fatal(said(err))
			}
			if got != l.Want {
				t.Errorf("POS-02/S8 %s: %s: %s, want %s", g.Name, l.Name, got, l.Want)
			}
		}
	}
}

func TestPriceCasesThatSayNothing(t *testing.T) {
	for _, file := range []string{"", "{", "{}", `{"groups": []}`, `{"groups": [{"lines": []}]}`, `{"groups": [{"lines": [{"quantity": 1}]}]}`, `{"groups": [{"product": {"needsPharmacist": false, "namedLikeDrug": false}, "lines": [{}]}]}`, `{"note": ""}`, `{"groups": [{"note": ""}]}`,
		`{"groups": [{"product": {"type": "drug"}}]}`, `{"groups": [{"prices": [{"min": 1}]}]}`, `{"groups": [{"lines": [{"member": true}]}]}`} {
		if _, err := readPriceCases([]byte(file)); err == nil {
			t.Errorf("POS-02/S8 %s is taken for cases", file)
		}
	}
}
