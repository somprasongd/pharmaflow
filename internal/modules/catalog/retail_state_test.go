package catalog

import (
	"fmt"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestProductsWithoutPrice(t *testing.T) {
	s, d := setup(t)
	tomorrow := time.Now().Add(24 * time.Hour).Truncate(time.Second)
	unit := func(product int64, name string) int64 {
		var id int64
		if err := d.Owner.QueryRow(t.Context(), "select id from catalog.product_unit where product_id = $1 and name = $2", product, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	made := func(name string, isDrug bool) (id, base int64) {
		what := bare(ptr("food"))
		if isDrug {
			what = drug()
		}
		what.TradeName = name
		id = inShop(t, s, owner, add(t, s, owner, false, what))
		return id, unit(id, what.BaseUnit)
	}
	// want is whether the list says that there is a price, and when the first begins that was set for later.
	check := func(scenario string, who db.Actor, id int64, want string) {
		t.Helper()
		page, err := s.products(t.Context(), who, catalogapi.ListProductsParams{})
		if err != nil {
			t.Fatal(said(err))
		}
		got := "not there"
		for _, p := range page.Products {
			if p.Id == id {
				if got = fmt.Sprint(p.Price.HasPrice); p.Price.StartsAt != nil {
					got += fmt.Sprint(" in ", p.Price.StartsAt.Sub(tomorrow))
				}
			}
		}
		if got != want {
			t.Errorf("%s: %s, want %s", scenario, got, want)
		}
	}

	a, aUnit := made("Made-up A", false)
	check("PRD-01/S131 never priced", owner, a, "false")
	must(t, s, owner, a, aUnit, member, 1, 500)
	check("PRD-01/S131 only for members", owner, a, "false")
	must(t, s, owner, a, aUnit, retail, 1, 900, tomorrow.Add(time.Hour))
	must(t, s, owner, a, aUnit, retail, 1, 800, tomorrow)
	check("PRD-01/S132 the first that begins", owner, a, "false in 0s")
	if err := s.savePrice(t.Context(), owner, a, aUnit, wantedPrice{version: unitPrices(t, s, owner, a, aUnit).Version, kind: retail, minQty: 1, startsAt: &tomorrow, cancel: true}); err != nil {
		t.Fatal(said(err))
	}
	check("PRD-01/S132 one that was cancelled does not count", owner, a, "false in 1h0m0s")

	b, bUnit := made("Made-up B", false)
	must(t, s, owner, b, bUnit, retail, 1, 700)
	check("PRD-01/S131 priced", owner, b, "true")
	must(t, s, owner, b, bUnit, retail, 1, 0, tomorrow)
	check("PRD-01/S131 it ends later", owner, b, "true")
	must(t, s, owner, b, bUnit, retail, 1, 0)
	check("PRD-01/S131 PRD-01/S132 it ended, and the end that was set for later is no price", owner, b, "false")

	c, _ := made("Made-up C", false)
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, %d, 'ลังสมมติ', 12, false)", c))
	must(t, s, owner, c, unit(c, "ลังสมมติ"), retail, 1, 5000)
	check("PRD-01/S131 one unit is enough", owner, c, "true")
	exec(t, d.Owner, fmt.Sprintf("update catalog.product_unit set retired_at = now(), retired_by = 1 where id = %d", unit(c, "ลังสมมติ")))
	check("PRD-01/S131 of a unit that is not used any more", owner, c, "false")

	e, eUnit := made("Made-up E", false)
	must(t, s, owner, e, eUnit, retail, 3, 600)
	check("PRD-01/S131 by quantity, of what is no drug", owner, e, "true")
	f, fUnit := made("Made-up F", true)
	must(t, s, owner, f, fUnit, retail, 3, 600)
	check("PRD-01/S131 by quantity, of a drug", owner, f, "false")

	if got, want := found(t, s, owner, catalogapi.ListProductsParams{NoPrice: new(true)}), "Made-up A, Made-up B, Made-up C, Made-up F"; got != want {
		t.Errorf("PRD-01/S133 %s, want %s", got, want)
	}
	if got, want := found(t, s, owner, catalogapi.ListProductsParams{NoPrice: new(true), Kind: ptr("drug")}), "Made-up F"; got != want {
		t.Errorf("PRD-01/S133 with another filter: %s, want %s", got, want)
	}
	exec(t, d.Owner, "insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', true, 'สมมติ', now(), 1, 1)")
	check("PRD-01/S131 the shop opened it", owner, f, "true")

	inShop(t, s, branch, e)
	check("PRD-01/S131 the price of another shop", branch, e, "false")
	if got := found(t, s, stranger, catalogapi.ListProductsParams{NoPrice: new(true)}); got != "" {
		t.Errorf("PRD-01/S135 another group: %s", got)
	}
}

func TestPagesWithoutPrice(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, `insert into catalog.product (organization_id, trade_name) select 1, 'Made-up ' || lpad(n::text, 3, '0') from generate_series(1, 53) n;
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, id, 'ชิ้น', 1, true from catalog.product;
		insert into catalog.shop_product (shop_id, product_id) select 1, id from catalog.product`)
	ask := catalogapi.ListProductsParams{NoPrice: new(true)}
	page, err := s.products(t.Context(), owner, ask)
	if err != nil || len(page.Products) != productsOnPage || page.Next == nil {
		t.Fatalf("PRD-01/S133 the first page: %v, %d products", err, len(page.Products))
	}
	last := page.Products[productsOnPage-1].Id
	must(t, s, owner, last, last, retail, 1, 500) // the last one that the page shows. Its only unit has the same number
	if ask.Page = page.Next; found(t, s, owner, ask) != "Made-up 051, Made-up 052, Made-up 053" {
		t.Error("PRD-01/S133 the second page:", found(t, s, owner, ask))
	}
}
