package catalog

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// merged says that one base unit of a product is as much as one unit of another, as the page that merges them will.
func merged(product, into, unit int64) string {
	return fmt.Sprintf("insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select u.organization_id, %d, %d, u.id, u.factor, 1 from catalog.product_unit u where u.id = %d", product, into, unit)
}

const split = "update catalog.product_merge set undone_at = now(), undone_by = 1 where undone_at is null"

func TestAMergedProductCountsAsTheMainOne(t *testing.T) {
	pics := withSenders(t)
	s, d := pics.Service, dbtest.DB{Owner: pics.owner}
	exec(t, d.Owner, tills)
	main, _, box := strip(t, s, "Made-up Main")
	other := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, "2000000000060")
	id := addedAt(t, s, till(1, 1), 2, "ของสมมติ ข", 1, codeA)
	exec(t, d.Owner, fmt.Sprintf(`update catalog.shop_product set is_quick = true where product_id in (%[1]d, %[2]d); insert into catalog.shop_product (shop_id, product_id) values (2, %[1]d), (2, %[2]d);
		insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at) select 1, id, '%[3]s', 1, now() from catalog.product_unit where product_id = %[1]d and is_base;
		update catalog.product set kind = 'drug', legal_class = 'dangerous', needs_pharmacist = true where id = %[1]d`, id, main, codeB))
	pics.waits(t, receiver, id, 1)
	names := func(who db.Actor) (n int, has bool) {
		if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
			all, err := AllForDevice(ctx, r, time.Now())
			for _, p := range all {
				has = has || p.ID == id
			}
			n = len(all)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return n, has
	}
	looks := func() string {
		waits := listed(t, s, owner, 20)
		n, has := names(owner)
		asked, err := s.waitingPictures(t.Context(), owner, nil)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Join([]string{found(t, s, owner, q("ของสมมติ")), found(t, s, owner, q(codeB)), found(t, s, owner, catalogapi.ListProductsParams{FromTill: new(true)}), found(t, s, branch, q("")), todo(t, s, owner),
			waits[:strings.Index(waits, ",")], fmt.Sprint(waitsFromTill(t, s, owner)), fmt.Sprint(strings.Contains(waits, "ของสมมติ ข")), fmt.Sprint(n, has, len(asked.Pictures)), sold(t, s, owner, codeA), sold(t, s, till(1, 1), codeB)}, "|")
	}
	const before = "ของสมมติ ก, ของสมมติ ข|ของสมมติ ข|ของสมมติ ก, ของสมมติ ข|Made-up Main, ของสมมติ ข|1 0 2|2|2|true|3 true 1|ของสมมติ ข ชิ้น 1 false [not_confirmed] unconfirmed|ของสมมติ ข ชิ้น 1 false [not_confirmed]"
	const while = "ของสมมติ ก|Made-up Main|ของสมมติ ก|Made-up Main|0 0 2|1|1|false|2 false 0|Made-up Main แผง 10 true [] unconfirmed|Made-up Main แผง 10 true []"
	if got := looks(); got != before {
		t.Fatalf("POS-03/S125 before\n%s\nwant\n%s", got, before)
	}
	theirs := inShop(t, s, stranger, add(t, s, stranger, false, named("Made-up theirs")))
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at) select 2, id, '%s', 4, now() from catalog.product_unit where product_id = %d", codeA, theirs))

	exec(t, d.Owner, merged(id, main, box))
	if got := looks(); got != while {
		t.Errorf("POS-03/S125 POS-03/S127 POS-03/S128 merged\n%s\nwant\n%s", got, while)
	}
	p := read(t, s, owner, id)
	if p.mergedInto == nil || p.mergedInto.Id != main || p.mergedInto.TradeName != "Made-up Main" || p.details.TradeName != "ของสมมติ ข" || read(t, s, owner, main).mergedInto != nil || read(t, s, owner, other).mergedInto != nil {
		t.Errorf("POS-03/S126 %+v", p.mergedInto)
	}
	if p := read(t, s, branch, id); p.mergedInto == nil || p.mergedInto.Id != main {
		t.Errorf("POS-03/S136 another shop of the group %+v", p.mergedInto)
	}
	units, err := s.units(t.Context(), owner, id)
	others, err2 := s.units(t.Context(), owner, other)
	if err := errors.Join(err, err2); err != nil {
		t.Fatal(err)
	}
	const trail = "select count(*)::text || ' ' || (select string_agg(p::text, '|' order by id) from catalog.product p) from platform.audit_log"
	was, unit := rows(t, d.Owner, trail), units.Units[0].Id
	_, saved := saveUnit(t, s, owner, id, 0, "ลังสมมติ", 2)
	for what, got := range map[string]string{
		"details": change(t, s, owner, id, false, func(d *details) { d.TradeName = "Made-up" }), "confirm": change(t, s, pharmacist, id, true, func(*details) {}), "unit": saved, "barcode": put(t, s, owner, id, unit, "2000000000053"),
		"in the shop": keep(s, t, owner, id, 1, ptr("A-1"), nil), "suspend": suspend(s, t, owner, id, 1, true, "สมมติ"), "price": set(t, s, owner, id, unit, catalogapi.PriceRetail, 1, 100),
		"till": confirmIt(t, s, owner, id, p.version, ptr(codeA)), "picture": said(s.removePicture(t.Context(), owner, id, 0)), "label": said(dbtest.Write(t, s.db, owner, func(ctx context.Context, tx *db.Tx) error { _, err := s.WhatToChange(ctx, tx, id); return err })),
		"sent picture": func() string { _, got := pics.offerOf(t, receiver, id, 2, p.version, madeUp(t, 9)); return got }(),
	} {
		if got != "merged" {
			t.Errorf("POS-03/S126 %s: %s", what, got)
		}
	}
	if rows(t, d.Owner, trail) != was {
		t.Error("POS-03/S126 something was saved")
	}
	if got := put(t, s, owner, other, others.Units[0].Id, codeA); !strings.Contains(got, fmt.Sprint(" ", main, " Made-up Main แผง")) {
		t.Errorf("POS-03/S127 on another product: %s", got)
	}
	if got := change(t, s, owner, main, false, func(d *details) { d.TradeName = "Made-up Main" }); got != "<nil>" {
		t.Errorf("POS-03/S126 the main one: %s", got)
	}
	if got := sold(t, s, stranger, codeA); !strings.HasPrefix(got, "Made-up theirs ชิ้น 1") {
		t.Errorf("POS-03/S136 another group: %s", got)
	}
	exec(t, d.Owner, split)
	if got := looks(); got != before {
		t.Errorf("POS-03/S135 split again\n%s\nwant\n%s", got, before)
	}
	exec(t, d.Owner, merged(id, main, box))
	if got := looks(); got != while {
		t.Errorf("POS-03/S135 merged again\n%s", got)
	}
}

func TestNextPageAfterAMerge(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, many)
	ask := q("group 7 ")
	page, err := s.products(t.Context(), owner, ask)
	if err != nil || page.Next == nil {
		t.Fatal(err)
	}
	last := page.Products[len(page.Products)-1].Id
	exec(t, d.Owner, "insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, min(id), 'หีบสมมติ', 99, false from catalog.product")
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select 1, %d, product_id, id, 99, 1 from catalog.product_unit where name = 'หีบสมมติ'", last))
	seen := map[int64]bool{}
	for ; ; page, err = s.products(t.Context(), owner, ask) {
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range page.Products {
			seen[p.Id] = true
		}
		if ask.Page = page.Next; page.Next == nil {
			break
		}
	}
	if len(seen) != 110 {
		t.Errorf("POS-03/S125 %d products after the page that ends with the merged one", len(seen))
	}
}

func TestWhatADeviceGetsOfAMerge(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	main, base, box := strip(t, s, "Made-up Main")
	inShop(t, s, branch, main)
	a := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	b := addedAt(t, s, till(1, 2), 2, "ของสมมติ ข", 1, codeB)
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, %d, 'ลังสมมติ', 5, false)", b))
	exec(t, d.Owner, fmt.Sprintf("insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at) select 1, id, '2000000000053', 1, now() from catalog.product_unit where product_id = %d and factor = 5", b))
	exec(t, d.Owner, merged(a, main, box)+";"+merged(b, main, base))
	says := func(who db.Actor) (all string) {
		p := onDevice(t, s, who, main)
		for _, r := range p.Replaces {
			till := "-"
			if r.TillID != nil {
				till = fmt.Sprint(r.TillID[0])
			}
			all += fmt.Sprintf("%d as %s, %d of %d; ", r.Product, till, r.Factor, r.Unit)
		}
		for _, u := range p.Units {
			all += fmt.Sprint(u.Name, " ", len(u.Barcodes), " ")
		}
		return all
	}
	want := func(a1, b1 string) string {
		return fmt.Sprintf("%d as %s, 10 of %d; %d as %s, 1 of %d; เม็ด 1 แผง 1 ", a, a1, box, b, b1, base)
	}
	for who, wanted := range map[db.Actor]string{till(1, 1): want("1", "-"), till(1, 2): want("-", "2"), till(2, 3): want("-", "-")} {
		if got := says(who); got != wanted {
			t.Errorf("POS-03/S128 POS-03/S136 device %d gets %s, want %s", who.Device, got, wanted)
		}
	}
	if got := sold(t, s, owner, "2000000000053"); got != "no_product" && !strings.Contains(got, "not") {
		t.Errorf("POS-03/S127 a unit of which nobody said how much it is: %s", got)
	}

	if theirs, whys := sent(t, s, till(1, 2), FromTill{ID: [16]byte{9}, Name: "ของสมมติ ค", Unit: "ชิ้น", Satang: 100, Barcode: new(codeA)}); whys != "[barcode_taken]" {
		t.Errorf("POS-03/S127 a new product with the barcode: %+v", theirs)
	}
	for _, one := range []struct {
		what, main string
		said       *TillDrug
		want       string
	}{
		{"sold as a drug, and it is none", "kind = 'food', legal_class = null, needs_pharmacist = false", &TillDrug{Class: "dangerous"}, "[]"},
		{"sold as a thing, and it is none", "kind = 'food', legal_class = null, needs_pharmacist = false", nil, "[]"},
		{"of that class", "kind = 'drug', legal_class = 'dangerous'", &TillDrug{Class: "dangerous"}, "[]"},
		{"of another class", "kind = 'drug', legal_class = 'special'", &TillDrug{Class: "dangerous"}, "[class_differs]"},
		{"sold as a thing, and it is a drug", "kind = 'drug', legal_class = 'dangerous'", nil, "[class_differs]"},
	} {
		exec(t, d.Owner, fmt.Sprintf("update catalog.product set %s where id = %d", one.main, main))
		in := fromTill(1, "ของสมมติ ก")
		in.Satang, in.Barcode, in.Drug = 2501, new(codeA), one.said
		if out, whys := sent(t, s, till(1, 1), in); out.Product != a || whys != one.want {
			t.Errorf("POS-03/S132 %s: %+v %s", one.what, out, whys)
		}
	}
}

func TestDatabaseKeepsMerges(t *testing.T) {
	s, d := setup(t)
	a, aBase, aBox := strip(t, s, "Made-up A")
	b, bBase, _ := strip(t, s, "Made-up B")
	c, cBase, cBox := strip(t, s, "Made-up C")
	theirs := inShop(t, s, stranger, add(t, s, stranger, false, named("Made-up theirs")))
	var theirUnit int64
	if err := d.Owner.QueryRow(t.Context(), "select id from catalog.product_unit where product_id = $1", theirs).Scan(&theirUnit); err != nil {
		t.Fatal(err)
	}
	exec(t, d.Owner, fmt.Sprintf("update catalog.product_unit set retired_at = now(), retired_by = 1 where id = %d", cBox))
	as := func(who db.Actor, sql string) string {
		err := dbtest.Write(t, s.db, who, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, "product.made_up", ""); err != nil {
				return err
			}
			tag, err := tx.Exec(ctx, sql)
			if err == nil && tag.RowsAffected() == 0 {
				return errNoProduct
			}
			return err
		})
		if name := db.Violated(err); name != "" {
			return name
		}
		return said(err)
	}
	of := func(product, into, unit int64, factor int) string {
		return fmt.Sprintf("insert into catalog.product_merge (product_id, into_id, into_unit_id, factor, created_by) values (%d, %d, %d, %d, 1)", product, into, unit, factor)
	}
	const oneStep = "product_merge_one_step"
	for _, one := range []struct{ what, got, want string }{
		{"into itself", as(owner, of(a, a, aBase, 1)), oneStep},
		{"a unit of another product", as(owner, of(b, a, cBase, 1)), oneStep},
		{"another factor", as(owner, of(b, a, aBox, 9)), oneStep},
		{"a unit out of use", as(owner, of(b, c, cBox, 10)), oneStep},
		{"into one of another group", as(owner, of(b, theirs, theirUnit, 1)), oneStep},
		{"of another group", as(stranger, of(b, a, aBase, 1)), oneStep},
		{"the right one", as(owner, of(b, a, aBox, 10)), "<nil>"},
		{"twice", as(owner, of(b, c, cBase, 1)), "product_merge_once"},
		{"on from there", as(owner, of(a, c, cBase, 1)), oneStep},
		{"into what was merged", as(owner, of(c, b, bBase, 1)), oneStep},
		{"split by another group", as(stranger, split), "not_found"},
		{"split by nobody", as(owner, "update catalog.product_merge set undone_at = now()"), "product_merge_undone_by_one"},
		{"split", as(branch, split), "<nil>"},
		{"split twice", as(owner, "update catalog.product_merge set undone_at = now()"), "product_merge_undone_once"},
		{"the other way now", as(owner, of(a, b, bBase, 1)), "<nil>"},
	} {
		if one.got != one.want {
			t.Errorf("POS-03/S137 %s: %s, want %s", one.what, one.got, one.want)
		}
	}
	for _, sql := range []string{"delete from catalog.product_merge", "update catalog.product_merge set factor = 1"} {
		if got := as(owner, sql); !strings.Contains(got, "permission denied") {
			t.Errorf("POS-03/S137 %s: %s", sql, got)
		}
	}
	if got := rows(t, d.Owner, "select concat_ws(' ', staff_id, before is null, after ->> 'into_id', after ->> 'undone_by') from platform.audit_log where entity = 'catalog.product_merge' order by id"); got != fmt.Sprintf("1 t %d\n3 f 1\n1 t %d", a, b) {
		t.Errorf("POS-03/S137 the trace: %s", got)
	}
}
