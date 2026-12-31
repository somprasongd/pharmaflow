package catalog

import (
	"fmt"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestClassFromTill(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	at := time.Date(2026, 6, 1, 3, 0, 0, 0, time.UTC)
	adds := func(n byte, by int64, isRight bool) product {
		t.Helper()
		in := fromTill(n, "ของสมมติ")
		in.By, in.At, in.Drug = new(int64(1)), &at, &TillDrug{Class: "dangerous", By: &by, At: &at, IsRight: isRight}
		out, whys := sent(t, s, till(1, 1), in)
		if whys != "[]" || out.WasChecked != (isRight && by == 2) {
			t.Fatalf("POS-03/S77 %+v", out)
		}
		return read(t, s, owner, out.Product)
	}
	confirmed, waits, stranger := adds(1, 2, true), adds(2, 1, false), adds(3, 3, true) // 3 is of another shop
	if p := confirmed; p.checkedAt == nil || !p.checkedAt.Equal(at) || p.checkedBy == nil || *p.checkedBy != "สมมติ เภสัช" || p.needsPharmacist() || len(p.cannotSell) > 0 || !p.waitsFromTill {
		t.Errorf("POS-03/S77 %+v", p)
	}
	if c := confirmed.fromTill.ClassSaid; c == nil || c.LegalClass != "dangerous" || c.SaidBy == nil || *c.SaidBy != "สมมติ เภสัช" || !c.SaidAt.Equal(at) {
		t.Errorf("POS-03/S87 %+v", c)
	}
	for _, p := range []product{waits, stranger} {
		if p.checkedAt != nil || !p.needsPharmacist() || *p.details.LegalClass != "dangerous" || len(p.cannotSell) != 1 {
			t.Errorf("POS-03/S79 %+v", p)
		}
	}
	if stranger.fromTill.ClassSaid.SaidBy != nil || *waits.fromTill.ClassSaid.SaidBy != "สมมติ เจ้าของ" {
		t.Error("POS-03/S87 who is not known")
	}
	if n := waitsFromTill(t, s, owner); n != 3 {
		t.Errorf("POS-03/S77 %d wait", n)
	}
	if plain, _ := sent(t, s, till(1, 1), fromTill(4, "ของสมมติ")); read(t, s, owner, plain.Product).fromTill.ClassSaid != nil {
		t.Error("POS-03/S87 nobody said it")
	}

	var id int64
	if err := d.Owner.QueryRow(t.Context(), "select min(product_id) from catalog.till_product").Scan(&id); err != nil {
		t.Fatal(err)
	}
	other := db.Actor{Shop: 2, Staff: 3}
	if p := read(t, s, other, id); p.fromTill.ClassSaid != nil || p.checkedBy != nil || p.checkedAt == nil {
		t.Errorf("POS-03/S88 another shop sees %+v %v", p.fromTill, p.checkedBy)
	}
	if its := whatTillsSaid(t, s, other, id); len(its.Adds) != 0 {
		t.Errorf("POS-03/S88 another shop sees %+v", its)
	}
	if its := whatTillsSaid(t, s, owner, id); its.Adds[0].ClassSaid == nil || *its.Adds[0].ClassSaid.SaidBy != "สมมติ เภสัช" {
		t.Errorf("POS-03/S87 %+v", its)
	}
	if got := change(t, s, pharmacist, id, true, func(d *details) { d.TradeName = "Made-up name" }); got != "<nil>" {
		t.Fatal(got)
	}
	if p := read(t, s, other, id); p.checkedBy == nil {
		t.Error("POS-03/S88 whoever confirmed it on the page of the product is named as before")
	}

	for _, one := range [][2]string{
		{"class_said = 'unknown'", "till_product_class"}, {"class_said = 'made up'", "till_product_class_said_fkey"},
		{"class_said = null, class_at = null", "till_product_class"}, {"class_said = null, class_by = null", "till_product_class"},
		{"class_by = null", ""}, {"class_said = null, class_by = null, class_at = null", ""},
	} {
		sql, want := one[0], one[1]
		if _, err := d.Owner.Exec(t.Context(), "update catalog.till_product set "+sql+" where class_said is not null"); (err == nil) != (want == "") || err != nil && db.Violated(err) != want {
			t.Errorf("POS-03/S91 %s: %v", sql, err)
		}
	}
}

func TestAProductFromATillWasConfirmed(t *testing.T) {
	s, d := setup(t)
	exec(t, d.Owner, tills)
	at := time.Date(2026, 6, 1, 3, 0, 0, 0, time.UTC)
	adds := func(n byte, by int64, isRight bool) (id int64, wasChecked bool) {
		t.Helper()
		in := fromTill(n, "ของสมมติ")
		in.Drug = &TillDrug{Class: "dangerous", By: &by, At: &at, IsRight: isRight}
		out, _ := sent(t, s, till(1, 1), in)
		return out.Product, out.WasChecked
	}
	for n, isRight := range map[byte]bool{1: true, 2: false} { // confirmed at the till, or later on the page of the product
		id, was := adds(n, 2, isRight)
		if _, again := adds(n, 2, isRight); was != isRight || again != isRight {
			t.Errorf("POS-03/S100 confirmed %v, and then %v", was, again)
		}
		if !isRight {
			if got := change(t, s, pharmacist, id, true, func(*details) {}); got != "<nil>" {
				t.Fatal(got)
			}
		}
		if _, got := saveUnit(t, s, owner, id, 0, "กล่องสมมติ", 10); got != "" && got != "<nil>" {
			t.Fatal(got)
		}
		if read(t, s, owner, id).checkedAt != nil {
			t.Error("POS-03/S100 it has to be confirmed again")
		}
		if _, was := adds(n, 2, isRight); !was {
			t.Error("POS-03/S100 nobody knows that it was confirmed once")
		}
	}
	main, _ := adds(1, 2, true)
	it, was := adds(3, 2, false)
	into := fmt.Sprintf("insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select 1, %d, %d, id, 1, 1 from catalog.product_unit where product_id = %[2]d and is_base", it, main)
	exec(t, d.Owner, into+"; update catalog.product set checked_at = null, checked_by = null where id = "+fmt.Sprint(main))
	_, still := adds(3, 2, false)
	if got := change(t, s, pharmacist, main, true, func(*details) {}); got != "<nil>" {
		t.Fatal(got)
	}
	if _, is := adds(3, 2, false); was || still || !is {
		t.Errorf("POS-03/S160 confirmed %v, merged into one that is not %v, and into one that is %v", was, still, is)
	}
}
