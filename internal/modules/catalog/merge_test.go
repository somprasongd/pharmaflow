package catalog

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// merging is setup with the tills, and with what the module of the stock says about lots, which this one may not call.
func merging(t *testing.T) (*Service, dbtest.DB) {
	t.Helper()
	s, d := setup(t)
	exec(t, d.Owner, tills)
	return s.Merging(func(ctx context.Context, r db.Reader, product int64) (had bool, err error) {
		err = r.QueryRow(ctx, "select stock.had_lot($1)", product).Scan(&had)
		return had, err
	}), d
}

// asSeen is the request of who has the page of both products open.
func asSeen(t *testing.T, s *Service, id, main, unit int64) catalogapi.ProductMerge {
	t.Helper()
	return catalogapi.ProductMerge{Version: read(t, s, owner, id).version, IntoId: main, IntoVersion: read(t, s, owner, main).version, UnitId: unit}
}

func merge(t *testing.T, s *Service, who db.Actor, id int64, in catalogapi.ProductMerge) string {
	t.Helper()
	done, no, err := s.mergeProduct(t.Context(), who, id, in)
	got := said(err)
	if no.Code != "" && no.Code != got {
		t.Errorf("the refusal says %q and the error %q", no.Code, got)
	}
	if done.IsNowDrug && err == nil {
		got += " drug"
	}
	if no.At != nil {
		got += fmt.Sprint(" ", no.At.ProductId, " ", no.At.TradeName, " ", no.At.Unit)
	}
	if got += strings.TrimSuffix(" "+strings.Join(no.Shops, " "), " "); no.IsElsewhere {
		got += " elsewhere"
	}
	return got
}

// apart splits what a product is merged into now.
func apart(t *testing.T, s *Service, d dbtest.DB, who db.Actor, id int64) string {
	t.Helper()
	return said(s.splitProduct(t.Context(), who, id, number(t, d, fmt.Sprintf("select max(id)::text from catalog.product_merge where product_id = %d", id))))
}

func number(t *testing.T, d dbtest.DB, sql string) (n int64) {
	t.Helper()
	if _, err := fmt.Sscan(rows(t, d.Owner, sql), &n); err != nil {
		t.Fatal(err)
	}
	return n
}

// forSale is a main product with a price for its box of 10 in shop 1.
func forSale(t *testing.T, s *Service, name string) (product, base, box int64) {
	t.Helper()
	product, base, box = strip(t, s, name)
	if got := set(t, s, owner, product, box, catalogapi.PriceRetail, 1, 5000); got != "<nil>" {
		t.Fatal(got)
	}
	return product, base, box
}

func TestMergeAndSplit(t *testing.T) {
	s, d := merging(t)
	main, base, box := forSale(t, s, "Made-up Main")
	other, _, otherBox := forSale(t, s, "Made-up Other")
	id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	const both = "select p::text from catalog.product p order by id"
	products, traces, seen := rows(t, d.Owner, both), rows(t, d.Owner, actions), asSeen(t, s, id, main, box)
	since := func() string { return strings.TrimPrefix(rows(t, d.Owner, actions), traces) }

	if got := merge(t, s, owner, id, seen); got != "<nil>" {
		t.Fatalf("POS-03/S155 %s", got)
	}
	const once = "|1 product.merged catalog.product_merge|1 product.merged catalog.product_barcode"
	trace := func() string { return strings.ReplaceAll(since(), "\n", "|") }
	if got := trace(); got != once {
		t.Errorf("POS-03/S155 POS-03/S161 trace %s", got)
	}
	if got := rows(t, d.Owner, "select concat_ws(' ', product_id, into_id, into_unit_id, factor, needs_classifier, created_by) from catalog.product_merge"); got != fmt.Sprint(id, " ", main, " ", box, " 10 f 1") {
		t.Errorf("POS-03/S155 %s", got)
	}
	if rows(t, d.Owner, both) != products {
		t.Error("POS-03/S155 a product is another one now, and a late bill would wait")
	}
	if got := sold(t, s, owner, codeA); !strings.HasPrefix(got, "Made-up Main แผง 10 true []") || strings.Contains(got, "unconfirmed") {
		t.Errorf("POS-03/S161 %s", got)
	}
	if got := merge(t, s, pharmacist, id, seen); got != "<nil>" || trace() != once {
		t.Errorf("POS-03/S156 again: %s, trace %s", got, trace())
	}
	for what, in := range map[string]catalogapi.ProductMerge{"another unit": asSeen(t, s, id, main, base), "another product": asSeen(t, s, id, other, otherBox)} {
		if got := merge(t, s, owner, id, in); got != "merged" {
			t.Errorf("POS-03/S156 %s: %s", what, got)
		}
	}
	if waits := waitsFromTill(t, s, owner); waits != 0 {
		t.Errorf("POS-03/S165 %d wait while it is merged", waits)
	}

	when := rows(t, d.Owner, fmt.Sprintf("select updated_at::text from catalog.product where id = %d", id))
	for range 2 {
		if got := apart(t, s, d, owner, id); got != "<nil>" || trace() != once+"|1 product.split catalog.product_merge" {
			t.Errorf("POS-03/S165 %s, trace %s", got, trace())
		}
	}
	if rows(t, d.Owner, fmt.Sprintf("select updated_at::text from catalog.product where id = %d", id)) != when {
		t.Error("POS-03/S165 it looks as if somebody changed it")
	}
	if waits := waitsFromTill(t, s, owner); waits != 1 || read(t, s, owner, id).mergedInto != nil {
		t.Errorf("POS-03/S165 %d wait", waits)
	}
	if got := merge(t, s, owner, id, seen); got != "changed" {
		t.Errorf("POS-03/S156 from the page of before the split: %s", got)
	}

	seen = asSeen(t, s, id, main, box)
	for _, one := range []int64{id, main} {
		if got := change(t, s, owner, one, false, func(d *details) { d.TradeName = "Made-up changed" }); got != "<nil>" {
			t.Fatal(got)
		}
		if got := merge(t, s, owner, id, seen); got != "changed" {
			t.Errorf("POS-03/S156 somebody changed %d: %s", one, got)
		}
		seen = asSeen(t, s, id, main, box)
	}
	if got := merge(t, s, owner, id, seen); got != "<nil>" {
		t.Fatal(got)
	}
	latest := number(t, d, "select max(id)::text from catalog.product_merge")
	for what, got := range map[string]error{"of another product": s.splitProduct(t.Context(), owner, other, latest), "of another group": s.splitProduct(t.Context(), stranger, id, latest), "never": s.splitProduct(t.Context(), owner, id, 99)} {
		if said(got) != "merge_not_found" {
			t.Errorf("POS-03/S165 %s: %v", what, got)
		}
	}
	if got := apart(t, s, d, owner, id); got != "<nil>" || waitsFromTill(t, s, owner) != 0 {
		t.Errorf("POS-03/S165 somebody saved it before the merge: %s", got)
	}
}

func TestTwoMergeAtOnce(t *testing.T) {
	s, d := merging(t)
	main, _, box := forSale(t, s, "Made-up Main")
	id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	late := addedAt(t, s, till(1, 1), 2, "ของสมมติ ข", 1, codeB)
	// behind runs fns while somebody else has the product, and lets that one save when all of them wait.
	behind := func(sql string, fns ...func() string) (all []string) {
		t.Helper()
		tx, err := d.Owner.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
		if _, err := tx.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
		answers := make(chan string, len(fns))
		for _, fn := range fns {
			go func() { answers <- fn() }()
		}
		for n := 0; rows(t, d.Owner, "select count(distinct l.pid)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") != fmt.Sprint(len(fns)); n++ {
			if n == 1000 {
				t.Fatal("nobody waits")
			}
			time.Sleep(10 * time.Millisecond)
		}
		if err := tx.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		for range fns {
			all = append(all, soon.From(t, "an answer", answers))
		}
		return all
	}
	as := func(who db.Actor, id int64) func() string {
		in := asSeen(t, s, id, main, box)
		return func() string { return merge(t, s, who, id, in) }
	}
	got := behind(fmt.Sprintf("select from catalog.product where id = %d for update", id), as(owner, id), as(pharmacist, id))
	if !slices.Equal(got, []string{"<nil>", "<nil>"}) || rows(t, d.Owner, "select count(*)::text from catalog.product_merge") != "1" || strings.Count(rows(t, d.Owner, actions), "product.merged catalog.product_merge") != 1 {
		t.Errorf("POS-03/S156 %v, trace %s", got, rows(t, d.Owner, actions))
	}
	if got := behind(fmt.Sprintf("select from catalog.product where id = %[1]d for share; insert into stock.lot (shop_id, product_id) values (1, %[1]d)", late), as(owner, late)); got[0] != "had_lots" {
		t.Errorf("POS-03/S163 while it comes in: %v", got)
	}
}

func TestWhatCannotBeMerged(t *testing.T) {
	s, d := merging(t)
	main, _, box := forSale(t, s, "Made-up Main")
	other, _, otherBox := forSale(t, s, "Made-up Other")
	n := byte(0)
	theirs := inShop(t, s, stranger, add(t, s, stranger, false, named("Made-up theirs")))
	theirUnit := number(t, d, fmt.Sprintf("select id::text from catalog.product_unit where product_id = %d", theirs))
	fresh := func(barcode string) int64 {
		n++
		return addedAt(t, s, till(1, 1), n, fmt.Sprint("ของสมมติ ", n), 1, barcode)
	}
	id, here, there, isMain := fresh(codeA), fresh(codeB), fresh("2000000000046"), fresh("2000000000053")
	exec(t, d.Owner, fmt.Sprintf("insert into stock.lot (shop_id, product_id) values (1, %d), (2, %d)", here, there))
	exec(t, d.Owner, merged(fresh("2000000000060"), isMain, number(t, d, fmt.Sprintf("select id::text from catalog.product_unit where product_id = %d", isMain))))
	old, got := saveUnit(t, s, owner, main, 0, "ลังสมมติ", 100)
	if got != "<nil>" || retire(t, s, owner, main, old) != "<nil>" {
		t.Fatal(got)
	}
	exec(t, d.Owner, merged(other, main, box))
	before := rows(t, d.Owner, actions)
	for what, one := range map[string]struct {
		id, main, unit int64
		want           string
	}{
		"S157 not from a till":             {inShop(t, s, owner, add(t, s, owner, false, named("Made-up typed"))), main, box, "not_from_till"},
		"S157 a lot here":                  {here, main, box, "had_lots"},
		"S157 a lot in another shop":       {there, main, box, "had_lots"},
		"S157 another is merged into it":   {isMain, main, box, "is_main"},
		"S158 itself":                      {id, id, box, "same_product"},
		"S158 the main one is merged":      {id, other, otherBox, "main_merged"},
		"S158 a unit of another product":   {id, main, otherBox, "unit_not_found"},
		"S158 a unit that is not used":     {id, main, old, "unit_not_found"},
		"S158 of another group":            {id, theirs, theirUnit, "not_found"},
		"S158 no such product":             {id, 999, box, "not_found"},
		"S158 what is merged, not from it": {999, main, box, "not_found"},
	} {
		in := catalogapi.ProductMerge{IntoId: one.main, UnitId: one.unit}
		_, _ = fmt.Sscan(rows(t, d.Owner, fmt.Sprintf("select version::text from catalog.product where id = %d", one.id)), &in.Version)
		_, _ = fmt.Sscan(rows(t, d.Owner, fmt.Sprintf("select version::text from catalog.product where id = %d", one.main)), &in.IntoVersion)
		if got := merge(t, s, owner, one.id, in); got != one.want {
			t.Errorf("POS-03/%s: %s, want %s", what, got, one.want)
		}
	}
	if got := merge(t, s, stranger, id, asSeen(t, s, id, main, box)); got != "not_found" {
		t.Errorf("POS-03/S158 somebody of another group: %s", got)
	}
	exec(t, d.Owner, fmt.Sprintf("update catalog.product set named_like_drug = true where id = %d", main))
	if got := merge(t, s, owner, id, asSeen(t, s, id, main, box)); got != "main_cannot_be_sold" {
		t.Errorf("POS-03/S158 the main one cannot be sold: %s", got)
	}
	if now := rows(t, d.Owner, actions); strings.Contains(strings.TrimPrefix(now, before), "product.merged") {
		t.Errorf("POS-03/S157 something was saved: %s", now)
	}
}

func TestEveryShopCanSellTheMainOne(t *testing.T) {
	s, d := merging(t)
	main, base, box := strip(t, s, "Made-up Main")
	id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	tries := func(want string) {
		t.Helper()
		if got := merge(t, s, owner, id, asSeen(t, s, id, main, box)); got != want {
			t.Errorf("POS-03/S159 %q, want %q", got, want)
		}
	}
	price := func(who db.Actor, unit, satang int64, later ...time.Time) {
		t.Helper()
		if got := set(t, s, who, main, unit, catalogapi.PriceRetail, 1, satang, later...); got != "<nil>" {
			t.Fatal(got)
		}
	}
	price(owner, base, 500)
	tries("main_not_ready one") // of another unit
	price(owner, box, 5000, time.Now().Add(time.Hour))
	tries("main_not_ready one") // from later on
	price(owner, box, 4500)
	price(owner, box, 0)
	tries("main_not_ready one") // not any more
	price(owner, box, 4500)

	inShop(t, s, branch, id)
	tries("main_not_ready elsewhere")
	exec(t, d.Owner, "insert into org.staff_shop (shop_id, staff_id, role) values (2, 1, 'owner')")
	tries("main_not_ready two")
	inShop(t, s, branch, main)
	tries("main_not_ready two")
	price(branch, box, 4000)
	if got := suspend(s, t, branch, main, 1, true, "สมมติ"); got != "<nil>" {
		t.Fatal(got)
	}
	tries("main_not_ready two")
	if got := set(t, s, owner, main, box, catalogapi.PriceRetail, 1, 0); got != "<nil>" {
		t.Fatal(got)
	}
	tries("main_not_ready one two")
	price(owner, box, 4500)
	if got := suspend(s, t, branch, id, 1, true, "สมมติ"); got != "<nil>" { // that shop does not sell what is merged
		t.Fatal(got)
	}
	tries("<nil>")
	if got := rows(t, d.Owner, fmt.Sprintf("select coalesce(string_agg(x::text, ' '), '') from catalog.shops_not_ready(%d, %d) x", id, box)); got != "" {
		t.Errorf("POS-03/S159 without a group: %q", got)
	}
}

func TestWhoMayMergeADrug(t *testing.T) {
	const (
		checked = "kind = 'drug', legal_class = 'dangerous', kind_by = 2, kind_at = now(), needs_pharmacist = false, checked_by = 2, checked_at = now()"
		sellsIt = "kind = 'drug', legal_class = 'dangerous', kind_by = 2, kind_at = now(), needs_pharmacist = false"
		waits   = "kind = 'drug', legal_class = 'dangerous', kind_by = 2, kind_at = now(), needs_pharmacist = true"
		plain   = "kind = 'food', kind_by = 1, kind_at = now(), needs_pharmacist = false"
		herbal  = "kind = 'herbal', kind_by = 1, kind_at = now(), needs_pharmacist = false"
		other   = "kind = 'drug', legal_class = 'special', kind_by = 2, kind_at = now(), needs_pharmacist = false, checked_by = 2, checked_at = now()"
	)
	for what, one := range map[string]struct {
		its, said, main string // said: the class of the till
		want            string // for who may edit products and not classify drugs
	}{
		"the same drug":                      {waits, "", checked, "<nil>"},
		"the same, as the till said":         {waits, "dangerous", checked, "<nil>"},
		"another class at the till":          {waits, "special", checked, "pharmacist_only"},
		"another class":                      {waits, "", other, "pharmacist_only"},
		"nobody checked the main one":        {waits, "", sellsIt, "pharmacist_only"},
		"a drug into something else":         {waits, "", plain, "pharmacist_only"},
		"nobody knows what it is":            {"kind = null, kind_by = null, kind_at = null, needs_pharmacist = true", "", checked, "pharmacist_only"},
		"it was a drug":                      {"was_drug = true, " + strings.Replace(plain, "false", "true", 1), "", plain, "pharmacist_only"},
		"it has the name of a drug":          {"named_like_drug = true, " + plain, "", plain, "pharmacist_only"},
		"somebody said at the till it is":    {plain, "dangerous", plain, "pharmacist_only"},
		"a herbal into something else":       {herbal, "", plain, "pharmacist_only"},
		"a herbal into a drug":               {herbal, "", checked, "pharmacist_only drug"},
		"a herbal into a herbal":             {herbal, "", herbal, "<nil>"},
		"something else into a drug":         {plain, "", checked, "<nil> drug"},
		"something else into something else": {plain, "", plain, "<nil>"},
	} {
		t.Run(what, func(t *testing.T) {
			s, d := merging(t)
			main, _, box := forSale(t, s, "Made-up Main")
			id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
			exec(t, d.Owner, fmt.Sprintf("update catalog.product set %s where id = %d; update catalog.product set %s where id = %d", one.its, id, one.main, main))
			if one.said != "" {
				exec(t, d.Owner, fmt.Sprintf("update catalog.till_product set class_said = '%s' where product_id = %d", one.said, id))
			}
			seen := asSeen(t, s, id, main, box)
			refused, becomes, _ := strings.Cut(one.want, " ")
			if refused == "<nil>" {
				refused = one.want
			}
			if got := merge(t, s, owner, id, seen); got != refused {
				t.Fatalf("POS-03/S160 %s, want %s", got, refused)
			}
			if refused == "pharmacist_only" {
				if got := merge(t, s, pharmacist, id, seen); got != strings.TrimSuffix("<nil> "+becomes, " ") {
					t.Fatalf("POS-03/S160 the pharmacist: %s", got)
				}
				if got := apart(t, s, d, owner, id); got != "pharmacist_only" || read(t, s, owner, id).mergedInto == nil {
					t.Errorf("POS-03/S160 split without the right: %s", got)
				}
				if got := apart(t, s, d, pharmacist, id); got != "<nil>" {
					t.Errorf("POS-03/S160 split by the pharmacist: %s", got)
				}
			} else if got := apart(t, s, d, owner, id); got != "<nil>" {
				t.Errorf("POS-03/S160 split: %s", got)
			}
		})
	}
}

func TestBarcodesOfAMergedProduct(t *testing.T) {
	s, d := merging(t)
	main, _, box := forSale(t, s, "Made-up Main")
	id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	exec(t, d.Owner, fmt.Sprintf("update catalog.product_barcode set updated_by = 1 where barcode = '%s'", codeA)) // since then somebody has to scan it
	unit, got := saveUnit(t, s, owner, id, 0, "ลังสมมติ", 12)
	if got != "<nil>" {
		t.Fatal(got)
	}
	put(t, s, owner, id, unit, codeB)
	if got := merge(t, s, owner, id, asSeen(t, s, id, main, box)); got != fmt.Sprint("barcode_on_unit ", id, " ของสมมติ ก ลังสมมติ") {
		t.Errorf("POS-03/S161 %s", got)
	}
	if err := s.removeBarcode(t.Context(), owner, id, number(t, d, fmt.Sprintf("select id::text from catalog.product_barcode where barcode = '%s'", codeB)), read(t, s, owner, id).version); err != nil {
		t.Fatal(err)
	}
	if got := merge(t, s, owner, id, asSeen(t, s, id, main, box)); got != "<nil>" {
		t.Fatal(got)
	}
	if got := rows(t, d.Owner, fmt.Sprintf("select (confirmed_at is null)::text from catalog.product_barcode where barcode = '%s'", codeA)); got != "true" {
		t.Errorf("POS-03/S161 nobody saw it on a pack, and it is confirmed: %s", got)
	}
}

func TestUnitOfAMergeStays(t *testing.T) {
	s, d := merging(t)
	main, _, box := forSale(t, s, "Made-up Main")
	id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	if got := merge(t, s, owner, id, asSeen(t, s, id, main, box)); got != "<nil>" {
		t.Fatal(got)
	}
	exec(t, d.Owner, "update catalog.product_price set price_satang = null where created_by is not null") // a price keeps the name of the base unit too
	rename := func() string {
		return change(t, s, owner, main, false, func(d *details) { d.BaseUnit = "ชิ้นสมมติ" })
	}
	factor := func() string { _, got := saveUnit(t, s, owner, main, box, "แผง", 12); return got }
	for what, fn := range map[string]func() string{"another factor": factor, "retired": func() string { return retire(t, s, owner, main, box) }, "the base unit": rename} {
		if got := fn(); got != "unit_in_use" {
			t.Errorf("POS-03/S162 %s: %s", what, got)
		}
	}
	if _, got := saveUnit(t, s, owner, main, box, "แผงสมมติ", 10); got != "<nil>" {
		t.Errorf("POS-03/S162 another name: %s", got)
	}
	unused, got := saveUnit(t, s, owner, main, 0, "ลังสมมติ", 100)
	if got != "<nil>" || retire(t, s, owner, main, unused) != "<nil>" {
		t.Errorf("POS-03/S162 a unit that nothing is merged into: %s", got)
	}
	if got := apart(t, s, d, owner, id); got != "<nil>" {
		t.Fatal(got)
	}
	if a, b := rename(), factor(); a != "<nil>" || b != "<nil>" {
		t.Errorf("POS-03/S162 split: %s, %s", a, b)
	}
}
