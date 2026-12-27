package purchase

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

type newPrices = []purchaseapi.GoodsReceiptNewPrice

// In all of these the helper types and the owner confirms, unless a test says so.

func TestPriceSetOnReceipt(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	run(t, pool, "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, 300, clock_timestamp() + interval '1 day', 1), (1, 1, 'retail', 1, null, clock_timestamp() + interval '2 days', 1), (1, 1, 'member', 1, 1, clock_timestamp() + interval '1 hour', 1)")
	was := rows(t, pool, history)
	one := s.begin(t, helper, priced(billOf(boxes(10, 10000)), perBox(2000, 2000), perTablet(200, 250)))
	seen := &newPrices{perBox(2000, 2000), perTablet(200, 250)}

	next := s.receipt(t, one.Id).UnitPrices
	equal(t, "BUY-01/S66 what comes next", fmt.Sprint(*next[0].Next.PriceSatang, next[1].Next == nil), "300 true")
	run(t, pool, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'price-on-receipt', false)")
	theirs, err := s.goodsReceipt(t.Context(), assistant, one.Id)
	equal(t, "BUY-01/S66 not to who may not set it", fmt.Sprint(err, *theirs.UnitPrices[0].PriceSatang, theirs.UnitPrices[0].Next == nil), "<nil> 200 true")

	run(t, pool, "create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$")
	for _, table := range []string{"catalog.product_price", "stock.stock_movement"} {
		run(t, pool, "create trigger fail before insert on "+table+" for each row execute function public.fail()")
		if _, err := s.confirmReceipt(t.Context(), till.Actor, one.Id, purchaseapi.GoodsReceiptConfirm{Version: 1, SeenPrices: seen}); err == nil {
			t.Error("BUY-01/S66 it did not fail: " + table)
		}
		run(t, pool, "drop trigger fail on "+table)
		equal(t, "BUY-01/S66 nothing happened: "+table, rows(t, pool, lots)+rows(t, pool, kept)+rows(t, pool, history), "01 200 250 draft 3, 2 2000 2000 draft 3"+was)
	}

	for range 2 { // the second time it is sent again
		equal(t, "BUY-01/S66", s.triedWith(t, till.Actor, one.Id, 1, seen), "1 set, 2 same")
	}
	equal(t, "BUY-01/S66 one more, and the others stay", rows(t, pool, history), was+", 1 250 1")
	equal(t, "BUY-01/S66 in stock once", rows(t, pool, lots), 1)
	equal(t, "BUY-01/S66 in the receipt", became(s.receipt(t, one.Id).PriceOutcomes)+" "+rows(t, pool, kept), "1 set, 2 same 1 200 250 set 3, 2 2000 2000 same 3")
	next = s.begin(t, till.Actor, billOf(boxes(10, 10000))).State.UnitPrices
	equal(t, "BUY-01/S66 it holds now, and the next one comes", fmt.Sprint(*next[0].PriceSatang, *next[0].Next.PriceSatang, *next[1].PriceSatang), "250 300 2000")
}

func TestPriceNeedsWhoSawIt(t *testing.T) {
	typed, other := newPrices{perTablet(200, 250)}, newPrices{perTablet(200, 260)}
	none := newPrices{}
	const without = "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, '%s', false)"
	for _, one := range []struct {
		what, change string
		seen         *newPrices
		want         string
	}{
		{"nothing sent", "", nil, "1 proposed"},
		{"as it is", "", &typed, "1 set"},
		{"another price", "", &other, "price_changed"},
		{"one that has none", "", &none, "price_changed"},
		{"without the right", fmt.Sprintf(without, "price-on-receipt"), &typed, "1 proposed"},
		{"only without the one for the page", fmt.Sprintf(without, "edit-prices"), &typed, "1 set"},
	} {
		s, pool := checking(t)
		asks(t, pool, 1, "200")
		was := rows(t, pool, history)
		draft := s.begin(t, helper, priced(billOf(tablets(100, 10000)), typed...))
		if one.change != "" {
			run(t, pool, one.change) // after they opened the page
		}
		equal(t, "BUY-01/S67 "+one.what, s.triedWith(t, till.Actor, draft.Id, 1, one.seen), one.want)
		in, now := "1", was
		switch one.want {
		case "price_changed":
			in = "0"
		case "1 set":
			now += ", 1 250 1"
		}
		equal(t, "BUY-01/S67 "+one.what+", in stock and the prices", rows(t, pool, lots)+" "+rows(t, pool, history), in+" "+now)
	}

	s, pool := checking(t)
	asks(t, pool, 1, "200")
	draft := s.begin(t, helper, priced(billOf(tablets(100, 10000)), typed...))
	if _, err := s.changeReceipt(t.Context(), helper, draft.Id, 1, priced(billOf(tablets(100, 10000)), perTablet(200, 1))); err != nil {
		t.Fatal(err)
	}
	_, err := s.confirmReceipt(t.Context(), till.Actor, draft.Id, purchaseapi.GoodsReceiptConfirm{Version: 1, SeenPrices: &typed})
	p, _ := errors.AsType[*problem.Problem](err)
	equal(t, "BUY-01/S67 typed after they opened the page", p != nil && p.Code == "price_changed" && strings.Contains(p.Message, "บรรทัด 1 หน่วย เม็ด (1 เม็ด) 0.01 บาท"), true)
	equal(t, "BUY-01/S67 nothing came in", rows(t, pool, lots), 0)
}

func TestNewPriceAgainstCost(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	units := func(c purchaseapi.GoodsReceiptChecks) string {
		said := []string{}
		for _, u := range c.Lines[0].Unusual {
			for _, p := range u.Prices {
				said = append(said, fmt.Sprint(p.Unit.UnitName, " ", p.PriceSatang, " ", p.IsNew))
			}
		}
		return strings.Join(said, ", ")
	}
	says := func(what, want string, all ...purchaseapi.GoodsReceiptNewPrice) {
		t.Helper()
		c := s.begin(t, helper, priced(billOf(boxes(10, 10000)), all...)).State.Checks
		equal(t, "BUY-01/S68 "+what, units(c), want)
		equal(t, "BUY-01/S68 "+what+", in red", odd(c) == "price", want != "")
	}
	// A tablet costs 1.00 and a box 10.00.
	says("as it was", "")
	says("the unit that came", "กล่อง 10000 true", perBox(2000, 10000))
	says("nearly", "", perBox(2000, 9999), perTablet(200, 999))
	says("another unit", "เม็ด 1000 true", perTablet(200, 1000))
	says("too little", "เม็ด 20 true", perTablet(200, 20))
	says("both", "เม็ด 20 true, กล่อง 10000 true", perBox(2000, 10000), perTablet(200, 20))
	huge := perTablet(200, 1000) // unusual for the tablet that there is
	huge.UnitFactor = 2_147_483_647
	says("a unit that is not", "", huge)
	asks(t, pool, 2, "10000")
	says("what the shop asks now may stay", "กล่อง 10000 false", perBox(10000, 2000))

	bad, version := perBox(10000, 20000), int32(1)
	one := s.begin(t, helper, priced(billOf(boxes(10, 10000)), bad))
	equal(t, "BUY-01/S68 it stops the receipt", s.triedWith(t, till.Actor, one.Id, 1, &newPrices{bad}), "unusual")
	equal(t, "BUY-01/S68 nothing came in", rows(t, pool, lots), 0)
	equal(t, "BUY-01/S68 accepted", s.accept(t, till.Actor, one.Id, 1, 0, s.receipt(t, one.Id).Checks), "")
	save := func(all ...purchaseapi.GoodsReceiptNewPrice) string {
		t.Helper()
		state, err := s.changeReceipt(t.Context(), till.Actor, one.Id, version, priced(billOf(boxes(10, 10000)), all...))
		if err != nil {
			t.Fatal(err)
		}
		version = state.Version
		return odd(state.Checks)
	}
	for what, all := range map[string]newPrices{"another": {perBox(10000, 20001)}, "one more": {bad, perTablet(200, 250)}, "none": {}} {
		equal(t, "BUY-01/S68 "+what, save(all...), "price")
		equal(t, "BUY-01/S68 as it was accepted", save(bad), "price+")
	}
	equal(t, "BUY-01/S68 accepted as it is", s.triedWith(t, till.Actor, one.Id, version, &newPrices{bad}), "2 set")
}

// Who accepts a line accepts the unusual prices that the screen showed, and no others.
func TestAcceptedPricesAreThoseShown(t *testing.T) {
	const markup = "insert into org.shop_setting (shop_id, key, value) values (1, 'unusual_markup_times', '%d')"
	misnamed := perTablet(200, 20)
	misnamed.UnitName = "เม็ดสมมติ"
	for _, one := range []struct {
		what   string
		typed  newPrices
		change string
		then   newPrices // saved after the change. None: nobody saves
		want   string    // of the line after that
		stale  string    // of who accepts from the screen of before. Only when nobody saves
	}{
		{"nothing changed", newPrices{perTablet(200, 800), perBox(2000, 12000)}, "", newPrices{perBox(2000, 12000), perTablet(200, 800)}, "price+", ""},
		{"other times, and the same prices", newPrices{perTablet(200, 800), perBox(2000, 12000)}, fmt.Sprintf(markup, 9), nil, "price+", ""},
		{"other times, and one more price", newPrices{perTablet(200, 800), perBox(2000, 12000)}, fmt.Sprintf(markup, 7), nil, "price", "changed"},
		{"other times, and one less", newPrices{perTablet(200, 1000), perBox(2000, 12000)}, fmt.Sprintf(markup, 11), nil, "price", "changed"},
		{"another name of a unit", newPrices{misnamed, perBox(2000, 10000)}, "", newPrices{perTablet(200, 20), perBox(2000, 10000)}, "price", ""},
	} {
		s, pool := checking(t)
		asks(t, pool, 1, "200")
		asks(t, pool, 2, "2000")
		line := billOf(boxes(10, 10000))
		draft := s.begin(t, helper, priced(line, one.typed...))
		equal(t, "BUY-01/S68 before: "+one.what, odd(draft.State.Checks), "price")
		equal(t, "BUY-01/S68 accepted: "+one.what, s.accept(t, till.Actor, draft.Id, 1, 0, draft.State.Checks), "")
		if one.change != "" {
			run(t, pool, one.change)
		}
		version := int32(1)
		if one.then != nil {
			state, err := s.changeReceipt(t.Context(), helper, draft.Id, 1, priced(line, one.then...))
			if err != nil {
				t.Fatal(err)
			}
			version = state.Version
		} else {
			equal(t, "BUY-01/S68 from the screen of before: "+one.what, s.accept(t, till.Actor, draft.Id, 1, 0, draft.State.Checks), one.stale)
		}
		now := s.receipt(t, draft.Id)
		equal(t, "BUY-01/S68 "+one.what, odd(now.Checks), one.want)
		got := s.triedWith(t, till.Actor, draft.Id, version, now.Details.NewPrices)
		equal(t, "BUY-01/S68 confirmed: "+one.what, got == "unusual", one.want == "price")
		if one.want == "price" {
			equal(t, "BUY-01/S68 accepted again: "+one.what, s.accept(t, till.Actor, draft.Id, version, 0, now.Checks), "")
			equal(t, "BUY-01/S68 confirmed then: "+one.what, s.triedWith(t, till.Actor, draft.Id, version, now.Details.NewPrices), "1 set, 2 set")
		}
	}
}

func setAtOnce(t *testing.T, s *Service, pool *pgxpool.Pool, hold string) []string {
	t.Helper()
	one, two := productTwo(1, 100), tablets(100, 10000)
	first := s.begin(t, till.Actor, priced(billOf(one, two), perTablet(200, 250)))
	d := priced(billOf(two, one), perTablet(200, 260))
	d.SupplierId = new(int64(2))
	second := s.begin(t, helper, d)
	return bothWait(t, pool, hold, func() string { return s.triedWith(t, till.Actor, first.Id, 1, &newPrices{perTablet(200, 250)}) },
		func() string { return s.triedWith(t, helper, second.Id, 1, &newPrices{perTablet(200, 260)}) })
}

func TestSetPriceAtOnce(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	got := setAtOnce(t, s, pool, "select from catalog.product for update")
	slices.Sort(got)
	equal(t, "BUY-01/S69 two receipts", strings.Join(got, ", ")+" "+rows(t, pool, lots), "1 set, price_changed 2")
	equal(t, "BUY-01/S69 one price more", rows(t, pool, "select count(*)::text from catalog.product_price"), 2)
}
