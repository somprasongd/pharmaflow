package catalog

import (
	"cmp"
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

func equal(t *testing.T, scenario, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s got %q, want %q", scenario, got, want)
	}
}

func works(t *testing.T, got string) {
	t.Helper()
	if got != "<nil>" {
		t.Fatal(got)
	}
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
	must(t, s, owner, product, box, catalogapi.PriceRetail, 1, 5000)
	return product, base, box
}

func TestMergeAndSplit(t *testing.T) {
	s, d := merging(t)
	main, base, box := forSale(t, s, "Made-up Main")
	other, _, otherBox := forSale(t, s, "Made-up Other")
	id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	const both, at = "select p::text from catalog.product p order by id", "select updated_at::text from catalog.product order by id"
	products, times, traces, seen := rows(t, d.Owner, both), rows(t, d.Owner, at), rows(t, d.Owner, actions), asSeen(t, s, id, main, box)

	works(t, merge(t, s, owner, id, seen))
	const once = "|1 product.merged catalog.product_merge|1 product.merged catalog.product_barcode"
	trace := func() string {
		return strings.ReplaceAll(strings.TrimPrefix(rows(t, d.Owner, actions), traces), "\n", "|")
	}
	equal(t, "POS-03/S155 POS-03/S161 trace", trace(), once)
	equal(t, "POS-03/S155", rows(t, d.Owner, "select concat_ws(' ', product_id, into_id, into_unit_id, factor, needs_classifier, created_by) from catalog.product_merge"), fmt.Sprint(id, " ", main, " ", box, " 10 f 1"))
	equal(t, "POS-03/S155 both products as they were, or a late bill would wait", rows(t, d.Owner, both), products)
	if got := sold(t, s, owner, codeA); !strings.HasPrefix(got, "Made-up Main แผง 10 true []") || strings.Contains(got, "unconfirmed") {
		t.Errorf("POS-03/S161 %s", got)
	}
	if got := merge(t, s, pharmacist, id, seen); got != "<nil>" || trace() != once {
		t.Errorf("POS-03/S156 again: %s, trace %s", got, trace())
	}
	for what, in := range map[string]catalogapi.ProductMerge{"another unit": asSeen(t, s, id, main, base), "another product": asSeen(t, s, id, other, otherBox)} {
		equal(t, "POS-03/S156 "+what, merge(t, s, owner, id, in), "merged")
	}
	equal(t, "POS-03/S165 it does not wait while it is merged", fmt.Sprint(waitsFromTill(t, s, owner)), "0")

	for range 2 {
		if got := apart(t, s, d, owner, id); got != "<nil>" || trace() != once+"|1 product.split catalog.product_merge" {
			t.Errorf("POS-03/S165 %s, trace %s", got, trace())
		}
	}
	equal(t, "POS-03/S165 nobody changed them", rows(t, d.Owner, at), times)
	if waits := waitsFromTill(t, s, owner); waits != 1 || read(t, s, owner, id).mergedInto != nil {
		t.Errorf("POS-03/S165 %d wait", waits)
	}
	equal(t, "POS-03/S156 from the page of before the split", merge(t, s, owner, id, seen), "changed")

	seen = asSeen(t, s, id, main, box)
	for _, one := range []int64{id, main} {
		works(t, change(t, s, owner, one, false, func(d *details) { d.TradeName = "Made-up changed" }))
		equal(t, fmt.Sprint("POS-03/S156 somebody changed ", one), merge(t, s, owner, id, seen), "changed")
		seen = asSeen(t, s, id, main, box)
	}
	works(t, merge(t, s, owner, id, seen))
	latest := number(t, d, "select max(id)::text from catalog.product_merge")
	for what, got := range map[string]error{"of another product": s.splitProduct(t.Context(), owner, other, latest), "of another group": s.splitProduct(t.Context(), stranger, id, latest), "never": s.splitProduct(t.Context(), owner, id, 99)} {
		equal(t, "POS-03/S165 "+what, said(got), "merge_not_found")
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
		equal(t, "POS-03/"+what, merge(t, s, owner, one.id, in), one.want)
	}
	equal(t, "POS-03/S158 somebody of another group", merge(t, s, stranger, id, asSeen(t, s, id, main, box)), "not_found")
	exec(t, d.Owner, fmt.Sprintf("update catalog.product set named_like_drug = true where id = %d", main))
	equal(t, "POS-03/S158 the main one cannot be sold", merge(t, s, owner, id, asSeen(t, s, id, main, box)), "main_cannot_be_sold")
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
		equal(t, "POS-03/S159", merge(t, s, owner, id, asSeen(t, s, id, main, box)), want)
	}
	price := func(who db.Actor, unit, satang int64, later ...time.Time) {
		must(t, s, who, main, unit, catalogapi.PriceRetail, 1, satang, later...)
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
	works(t, suspend(s, t, branch, main, 1, true, "สมมติ"))
	tries("main_not_ready two")
	price(owner, box, 0)
	tries("main_not_ready one two")
	price(owner, box, 4500)
	works(t, suspend(s, t, branch, id, 1, true, "สมมติ")) // that shop does not sell what is merged
	tries("<nil>")
	works(t, apart(t, s, d, owner, id))
	exec(t, d.Owner, fmt.Sprintf("insert into drugref.legal_class (code, name_th, rank) values ('narcotic', 'ประเภทสมมติ', 7); update catalog.product set kind = 'drug', legal_class = 'narcotic', kind_by = 2, kind_at = now(), needs_pharmacist = false where id = %d", main))
	tries("main_cannot_be_sold") // no rule says how to sell that class
	equal(t, "POS-03/S159 without a group", rows(t, d.Owner, fmt.Sprintf("select coalesce(string_agg(x::text, ' '), '') from catalog.shops_not_ready(%d, %d) x", id, box)), "")
}

func TestWhoMayMergeADrug(t *testing.T) {
	const (
		checked = "kind = 'drug', legal_class = 'dangerous', kind_by = 2, kind_at = now(), needs_pharmacist = false, checked_by = 2, checked_at = now(), bottle_ml = 60"
		sellsIt = "kind = 'drug', legal_class = 'dangerous', kind_by = 2, kind_at = now(), needs_pharmacist = false"
		waits   = "kind = 'drug', legal_class = 'dangerous', kind_by = 2, kind_at = now(), needs_pharmacist = true, bottle_ml = 120" // nobody ever confirmed it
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
				equal(t, "POS-03/S160 split by the pharmacist", apart(t, s, d, pharmacist, id), "<nil>")
			} else if got := apart(t, s, d, owner, id); got != "<nil>" {
				t.Errorf("POS-03/S160 split: %s", got)
			} else {
				splits := map[bool]string{false: "<nil>", true: "pharmacist_only"}[one.main == checked] // who may say so said what it is
				equal(t, "POS-03/S160 the pharmacist merges too", merge(t, s, pharmacist, id, asSeen(t, s, id, main, box)), one.want)
				equal(t, "POS-03/S160 and another one splits", apart(t, s, d, owner, id), splits)
			}
		})
	}
}

func TestMergeSaysWhatIsInADrug(t *testing.T) {
	type how = func(*details)
	kind := func(is string) how { return func(d *details) { d.Kind, d.LegalClass = &is, nil } }
	class := func(is string) how { return func(d *details) { d.LegalClass = &is } }
	bottle := func(ml int32, known catalogapi.IngredientsKnown) how {
		return func(d *details) { d.BottleMl, d.IngredientsKnown = &ml, known }
	}
	unknown := func(d *details) { d.IngredientsKnown, d.Ingredients = catalogapi.IngredientsUnknown, nil }
	another, as := func(d *details) { d.Ingredients[0].Code = new("ING-90002") }, func(*details) {}
	const partial, complete = catalogapi.IngredientsPartial, catalogapi.IngredientsComplete
	for what, one := range map[string]struct {
		its, main how    // as a pharmacist confirmed them
		then, on  how    // what somebody who may not classify drugs changes since then: of what is merged, and of the main one
		want      string // for that person
	}{
		"all the same":                       {as, as, nil, nil, "<nil>"},
		"all the same, by the pharmacist":    {as, as, nil, nil, "<nil>"}, // says nothing new, so the owner may split it
		"nobody knows what is in it":         {unknown, as, nil, nil, "<nil>"},
		"another ingredient":                 {as, another, nil, nil, "pharmacist_only"},
		"another strength":                   {as, func(d *details) { d.Ingredients[0].Strength = new("2") }, nil, nil, "pharmacist_only"},
		"not all is known":                   {as, func(d *details) { d.IngredientsKnown = partial }, nil, nil, "pharmacist_only"},
		"nobody knows what the main one has": {as, unknown, nil, nil, "pharmacist_only"},
		"a food with something else in it":   {kind("food"), another, nil, nil, "pharmacist_only"},
		"a food with the same in it":         {kind("food"), as, nil, nil, "<nil> drug"},
		"two herbals, as in the form":        {kind("herbal"), func(d *details) { kind("herbal")(d); another(d) }, nil, nil, "<nil>"},
		"then unknown":                       {as, another, unknown, nil, "pharmacist_only"},
		"then as the main one":               {as, another, another, nil, "pharmacist_only"},
		"then the class of the main one":     {class("special"), as, class("dangerous"), nil, "pharmacist_only"},
		"a food, then unknown":               {kind("food"), another, unknown, nil, "pharmacist_only"},
		"then another name":                  {as, as, func(d *details) { d.TradeName = "Something else" }, nil, "<nil>"},
		"then the main one as it":            {another, as, nil, another, "main_cannot_be_sold"},
		"another bottle":                     {bottle(120, partial), bottle(60, partial), nil, nil, "pharmacist_only"},
		"another bottle, contents unknown":   {func(d *details) { unknown(d); d.BottleMl = new(int32(120)) }, bottle(60, partial), nil, nil, "pharmacist_only"},
		"then the same bottle":               {bottle(120, partial), bottle(60, partial), bottle(60, partial), nil, "pharmacist_only"},
		"nobody knows the bottle":            {unknown, bottle(60, partial), nil, nil, "<nil>"},
		"another bottle, and no limit":       {bottle(120, complete), bottle(60, complete), nil, nil, "<nil>"},
	} {
		t.Run(what, func(t *testing.T) {
			s, d := merging(t)
			main, _, box := forSale(t, s, "Made-up Main")
			id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
			for product, how := range map[int64]how{id: one.its, main: one.main} {
				works(t, change(t, s, pharmacist, product, true, func(d *details) {
					its := drug()
					d.Kind, d.LegalClass, d.IngredientsKnown, d.Ingredients = its.Kind, its.LegalClass, its.IngredientsKnown, its.Ingredients
					how(d)
				}))
			}
			for product, how := range map[int64]how{id: one.then, main: one.on} {
				if how != nil {
					works(t, change(t, s, owner, product, false, how))
				}
			}
			by := owner
			if strings.HasSuffix(what, "by the pharmacist") {
				by = pharmacist
			}
			for _, time := range []string{"first", "again after a split"} {
				equal(t, "POS-03/S160 "+time, merge(t, s, by, id, asSeen(t, s, id, main, box)), one.want)
				if one.want == "main_cannot_be_sold" {
					return
				}
				if one.want == "pharmacist_only" {
					if got := merge(t, s, pharmacist, id, asSeen(t, s, id, main, box)); !strings.HasPrefix(got, "<nil>") {
						t.Fatalf("POS-03/S160 the pharmacist: %s", got)
					}
				}
				if time == "first" {
					works(t, apart(t, s, d, pharmacist, id))
				}
			}
			works(t, change(t, s, owner, main, false, func(d *details) { d.StrengthText = new("9 made up") }))
			if got := sold(t, s, owner, codeA); isDrug(read(t, s, owner, main).details) && !strings.Contains(got, "not_confirmed") {
				t.Errorf("POS-03/S160 the main one changed since: %s", got)
			}
			equal(t, "POS-03/S160 split", apart(t, s, d, owner, id), strings.TrimSuffix(one.want, " drug"))
		})
	}
}

func TestMergeKnowsWhatTheTillSaid(t *testing.T) {
	s, d := merging(t)
	main, _, box := forSale(t, s, "Made-up Main")
	named, _ := sent(t, s, till(1, 1), fromTill(1, "Made-up product a")) // as a drug in the central data
	works(t, change(t, s, owner, named.Product, false, func(d *details) { d.TradeName = "Something else" }))
	equal(t, "POS-03/S160 it had the name of a drug", merge(t, s, owner, named.Product, asSeen(t, s, named.Product, main, box)), "pharmacist_only")
	equal(t, "POS-03/S236 it waits, and not for its barcode", fmt.Sprint(read(t, s, owner, named.Product).fromTill.IsBarcodeOfDrug), "false")
	works(t, change(t, s, pharmacist, named.Product, true, func(*details) {}))
	equal(t, "POS-03/S160 a pharmacist looked", merge(t, s, owner, named.Product, asSeen(t, s, named.Product, main, box)), "<nil>")

	id, was := addedAt(t, s, till(1, 1), 2, "ของสมมติ ข", 1, codeA), addedAt(t, s, till(1, 1), 3, "ของสมมติ ค", 1, codeB)
	exec(t, d.Owner, fmt.Sprintf("update catalog.till_product set class_said = 'dangerous' where product_id = %d", was))
	unit := number(t, d, fmt.Sprintf("select id::text from catalog.product_unit where product_id = %d", was))
	exec(t, d.Owner, fmt.Sprintf("update catalog.product set needs_pharmacist = id = %d", id))
	_, whys := sent(t, s, till(1, 1), fromTill(2, "ของสมมติ ข"))
	equal(t, "POS-03/S236 it waits for something else", merge(t, s, owner, id, asSeen(t, s, id, was, unit))+whys, "pharmacist_only[differs]") // from what the till said first
	exec(t, d.Owner, "update catalog.product set needs_pharmacist = false")
	equal(t, "POS-03/S160 the main one is no drug now", merge(t, s, owner, id, asSeen(t, s, id, was, unit)), "<nil>")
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
	equal(t, "POS-03/S161", merge(t, s, owner, id, asSeen(t, s, id, main, box)), fmt.Sprint("barcode_on_unit ", id, " ของสมมติ ก ลังสมมติ"))
	if err := s.removeBarcode(t.Context(), owner, id, number(t, d, fmt.Sprintf("select id::text from catalog.product_barcode where barcode = '%s'", codeB)), read(t, s, owner, id).version); err != nil {
		t.Fatal(err)
	}
	works(t, merge(t, s, owner, id, asSeen(t, s, id, main, box)))
	equal(t, "POS-03/S161 nobody saw it on a pack, and it is confirmed", rows(t, d.Owner, fmt.Sprintf("select (confirmed_at is null)::text from catalog.product_barcode where barcode = '%s'", codeA)), "true")
}

func TestUnitOfAMergeStays(t *testing.T) {
	s, d := merging(t)
	main, _, box := forSale(t, s, "Made-up Main")
	id := addedAt(t, s, till(1, 1), 1, "ของสมมติ ก", 1, codeA)
	works(t, merge(t, s, owner, id, asSeen(t, s, id, main, box)))
	exec(t, d.Owner, "update catalog.product_price set price_satang = null where created_by is not null") // a price keeps the name of the base unit too
	rename := func() string {
		return change(t, s, owner, main, false, func(d *details) { d.BaseUnit = "ชิ้นสมมติ" })
	}
	factor := func() string { _, got := saveUnit(t, s, owner, main, box, "แผง", 12); return got }
	for what, fn := range map[string]func() string{"another factor": factor, "retired": func() string { return retire(t, s, owner, main, box) }, "the base unit": rename} {
		equal(t, "POS-03/S162 "+what, fn(), "unit_in_use")
	}
	if _, got := saveUnit(t, s, owner, main, box, "แผงสมมติ", 10); got != "<nil>" {
		t.Errorf("POS-03/S162 another name: %s", got)
	}
	unused, got := saveUnit(t, s, owner, main, 0, "ลังสมมติ", 100)
	if got != "<nil>" || retire(t, s, owner, main, unused) != "<nil>" {
		t.Errorf("POS-03/S162 a unit that nothing is merged into: %s", got)
	}
	works(t, apart(t, s, d, owner, id))
	if a, b := rename(), factor(); a != "<nil>" || b != "<nil>" {
		t.Errorf("POS-03/S162 split: %s, %s", a, b)
	}
}

// Who may not classify drugs is here the owner. The till says that it is no drug, and its barcode is that of one. That the page of the bill says the same is in the tests of sale.
func TestTheBarcodeOfADrugIsNotForgotten(t *testing.T) {
	s, d := merging(t)
	drug, _, box := forSale(t, s, "Made-up Drug")
	other, _, otherBox := forSale(t, s, "Made-up Other")
	exec(t, d.Owner, fmt.Sprintf("update catalog.product set kind = 'drug', legal_class = 'dangerous', kind_by = 2, kind_at = now(), needs_pharmacist = false, checked_by = 2, checked_at = now() where id = %d", drug))
	put(t, s, owner, drug, box, codeA)
	one := fromTill(1, "ของสมมติ")
	one.Barcode, one.Line, one.Device = ptr(codeA), ptr("sale.sale_line:1"), 1
	bill := func(who db.Actor, main, unit int64) string {
		return said(dbtest.Write(t, s.db, who, func(ctx context.Context, tx *db.Tx) error {
			does := audit.Do(ctx, tx, "bill.made_up", "")
			_, _, err := s.MergeFromTill(ctx, tx, one, Same{Main: main, Unit: unit, Version: read(t, s, owner, main).version})
			return cmp.Or(err, does)
		}))
	}
	page := func(who db.Actor, main, unit int64) string {
		id := number(t, d, "select max(product_id)::text from catalog.till_product")
		if main == 0 {
			return apart(t, s, d, who, id)
		}
		return merge(t, s, who, id, asSeen(t, s, id, main, unit))
	}
	next := func(what, want string) {
		t.Helper()
		_, got := sent(t, s, till(1, 1), FromTill{ID: one.ID, Name: one.Name, Unit: one.Unit, Satang: one.Satang})
		equal(t, "POS-03/S235 the next bill, "+what, got, want)
	}
	const waits, no = "[barcode_of_drug]", "pharmacist_only"
	equal(t, "POS-03/S230 straight into another thing, or into the drug", bill(owner, other, otherBox)+" "+bill(owner, drug, box), no+" <nil>")
	next("while it is that drug", "[class_differs]")
	equal(t, "POS-03/S235 who pressed wrong splits them", page(owner, 0, 0), "<nil>")
	next("split", waits)
	equal(t, "POS-03/S235 then into another thing on its page, or into the drug again", page(owner, other, otherBox)+" "+page(owner, drug, box)+" "+page(owner, 0, 0), no+" <nil> drug <nil>")
	exec(t, d.Owner, "update catalog.product_barcode set removed_at = now(), removed_by = 1")
	next("the drug has it no more", waits)
	equal(t, "POS-03/S235 nor then", page(owner, other, otherBox), no)

	put(t, s, owner, drug, box, codeA)
	one.ID = [16]byte{2}
	equal(t, "POS-03/S230 who may classify drugs, and only they split it", bill(pharmacist, other, otherBox)+" "+page(owner, 0, 0), "<nil> "+no)
	next("they have looked", "[]")
	equal(t, "POS-03/S235 they split it, and somebody else goes on", page(pharmacist, 0, 0)+" "+page(owner, other, otherBox), "<nil> "+no)
	next("a pharmacist split them", waits)
	equal(t, "POS-03/S235 on its page too, only they split it", page(pharmacist, other, otherBox)+" "+page(owner, 0, 0)+" "+page(pharmacist, 0, 0), "<nil> "+no+" <nil>")

	id := number(t, d, "select max(product_id)::text from catalog.till_product")
	renames := func(who db.Actor, confirm bool, name string) string {
		return fmt.Sprint(change(t, s, who, id, confirm, func(d *details) { d.TradeName = name }), " ", read(t, s, who, id).cannotSell)
	}
	equal(t, "POS-03/S236 it waits, whoever saves it, and the page knows why", fmt.Sprint(renames(owner, false, "Made-up Renamed"), read(t, s, owner, id).fromTill.IsBarcodeOfDrug), "<nil> [not_confirmed]true")
	next("saved by somebody else", waits)
	equal(t, "POS-03/S236 a pharmacist confirms it", renames(pharmacist, true, "Made-up Renamed"), "<nil> []")
	next("a pharmacist confirmed it", "[]")
	equal(t, "POS-03/S230 still into another thing", page(owner, other, otherBox), no)
	equal(t, "POS-03/S236 made a drug and back, it waits again", renames(pharmacist, true, "Made-up Renamed")+change(t, s, pharmacist, id, false, func(d *details) { d.Kind, d.LegalClass = ptr("drug"), ptr("dangerous") })+renames(owner, false, "Made-up Renamed"), "<nil> []<nil><nil> [not_confirmed]")
	next("it waits again", waits)
}
