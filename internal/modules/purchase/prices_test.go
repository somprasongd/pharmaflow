package purchase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// perTablet and perBox are new prices of product 1. seen 0: it had none.
func perTablet(seen, satang int64) purchaseapi.GoodsReceiptNewPrice {
	p := purchaseapi.GoodsReceiptNewPrice{ProductId: 1, UnitId: 1, UnitName: "เม็ด", UnitFactor: 1, BaseUnit: "เม็ด", PriceSatang: satang}
	if seen != 0 {
		p.SeenSatang = &seen
	}
	return p
}

func perBox(seen, satang int64) purchaseapi.GoodsReceiptNewPrice {
	p := perTablet(seen, satang)
	p.UnitId, p.UnitName, p.UnitFactor = 2, "กล่อง", 10
	return p
}

func priced(d purchaseapi.GoodsReceiptDetails, all ...purchaseapi.GoodsReceiptNewPrice) purchaseapi.GoodsReceiptDetails {
	d.NewPrices = all
	return d
}

func inJSON(t *testing.T, v any) string {
	t.Helper()
	all, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(all)
}

// noPrices takes the right to set prices from the helper.
const noPrices = "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'edit-prices', false)"

// history is every price that shop 1 set, and kept what became of the new prices of receipts and who typed them.
const (
	history = "select concat_ws(' ', product_unit_id, coalesce(price_satang::text, '-'), created_by) from catalog.product_price where shop_id = 1 order by id"
	kept    = "select concat_ws(' ', unit_id, coalesce(seen_satang::text, '-'), price_satang, coalesce(outcome, 'draft'), updated_by) from purchase.goods_receipt_price order by receipt_id, unit_id"
	lots    = "select count(*)::text from stock.lot"
)

func became(all []purchaseapi.GoodsReceiptPriceOutcome) string {
	said := []string{}
	for _, one := range all {
		said = append(said, fmt.Sprint(one.UnitId, " ", one.Outcome))
	}
	return strings.Join(said, ", ")
}

// tried confirms a receipt, and gives what became of its prices or the refusal.
func (s *Service) tried(t *testing.T, who db.Actor, id int64, version int32) string {
	t.Helper()
	done, err := s.confirmReceipt(t.Context(), who, id, purchaseapi.GoodsReceiptConfirm{Version: version})
	if err != nil {
		return refused(t, err)
	}
	return became(done.PriceOutcomes)
}

func TestNewPriceInDraft(t *testing.T) {
	s, pool := checking(t)
	run(t, pool, noPrices)
	asks(t, pool, 2, "2000")
	d := priced(billOf(boxes(10, 10000)), perBox(2000, 2500), perTablet(0, 250))
	one := s.begin(t, helper, d)
	const both = `[{"productId":1,"unitId":1,"unitName":"เม็ด","unitFactor":1,"baseUnit":"เม็ด","seenSatang":null,"priceSatang":250},{"productId":1,"unitId":2,"unitName":"กล่อง","unitFactor":10,"baseUnit":"เม็ด","seenSatang":2000,"priceSatang":2500}]`
	sorted := func(all []purchaseapi.GoodsReceiptNewPrice) string {
		var got, want any
		_ = json.Unmarshal([]byte(inJSON(t, all)), &got)
		_ = json.Unmarshal([]byte(both), &want)
		return fmt.Sprint(fmt.Sprint(got) == fmt.Sprint(want))
	}
	equal(t, "BUY-01/S58 a unit that came and one that did not", sorted(s.receipt(t, one.Id).Details.NewPrices), "true")
	now := []string{}
	for _, u := range one.State.UnitPrices {
		now = append(now, u.Unit.UnitName+" "+strings.ReplaceAll(inJSON(t, u.PriceSatang), "null", "-"))
	}
	equal(t, "BUY-01/S58 what the shop asks now", strings.Join(now, ", "), "เม็ด -, กล่อง 2000")
	equal(t, "BUY-01/S58 a draft changes no price", rows(t, pool, history), "2 2000 1")
	save := func(who db.Actor, version int32, d purchaseapi.GoodsReceiptDetails) string {
		state, err := s.changeReceipt(t.Context(), who, one.Id, version, d)
		return fmt.Sprint(state.Version, refused(t, err))
	}
	equal(t, "BUY-01/S58 sent again in another order", save(helper, 1, priced(d, perTablet(0, 250), perBox(2000, 2500))), "1")
	equal(t, "BUY-01/S58 one is taken out, and another person saves the other", save(till.Actor, 1, priced(d, perTablet(0, 250)))+rows(t, pool, kept), "21 - 250 draft 3")

	bad := perTablet(0, 0)
	bad.UnitName, bad.SeenSatang = " ", new(int64(0))
	of2 := perTablet(0, 100_000_001)
	of2.ProductId, of2.UnitId = 2, 4
	mixed := perBox(0, 1)
	mixed.UnitId = 4
	equal(t, "BUY-01/S59", save(till.Actor, 2, priced(d, bad, perBox(0, -1), perBox(0, 1), of2, mixed)),
		"0invalid details.newPrices.0.unitId details.newPrices.0.seenSatang details.newPrices.0.priceSatang details.newPrices.1.priceSatang details.newPrices.2.unitId details.newPrices.3.priceSatang details.newPrices.4.unitId details.newPrices.3.unitId details.newPrices.4.unitId")
	equal(t, "BUY-01/S59 nothing was saved", rows(t, pool, kept), "1 - 250 draft 3")
}

func TestNewPriceHolds(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	run(t, pool, "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, 300, clock_timestamp() + interval '1 day', 1)")
	was := rows(t, pool, history)
	one := s.begin(t, till.Actor, priced(billOf(boxes(10, 10000)), perTablet(200, 250), perBox(2000, 2000)))

	run(t, pool, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on catalog.product_price for each row execute function public.fail()`)
	if _, err := s.confirmReceipt(t.Context(), till.Actor, one.Id, purchaseapi.GoodsReceiptConfirm{Version: 1}); err == nil {
		t.Error("BUY-01/S61 it did not fail")
	}
	equal(t, "BUY-01/S61 the price fails", rows(t, pool, lots)+" "+rows(t, pool, kept), "0 1 200 250 draft 1, 2 2000 2000 draft 1")
	run(t, pool, `drop trigger fail on catalog.product_price; create trigger fail before insert on stock.stock_movement for each row execute function public.fail()`)
	if _, err := s.confirmReceipt(t.Context(), till.Actor, one.Id, purchaseapi.GoodsReceiptConfirm{Version: 1}); err == nil {
		t.Error("BUY-01/S61 it did not fail")
	}
	equal(t, "BUY-01/S61 the stock fails", rows(t, pool, history), was)
	run(t, pool, "drop trigger fail on stock.stock_movement")

	for range 2 { // the second time it is sent again
		equal(t, "BUY-01/S60 BUY-01/S62", s.tried(t, till.Actor, one.Id, 1), "1 set, 2 same")
	}
	equal(t, "BUY-01/S60 BUY-01/S62 one more, and the others stay", rows(t, pool, history), was+", 1 250 1")
	equal(t, "BUY-01/S60 in stock once", rows(t, pool, lots), 1)
	equal(t, "BUY-01/S60 in the receipt", became(s.receipt(t, one.Id).PriceOutcomes), "1 set, 2 same")
	next := s.begin(t, till.Actor, billOf(boxes(10, 10000))).State.UnitPrices
	equal(t, "BUY-01/S60 it holds now", fmt.Sprint(*next[0].PriceSatang, *next[1].PriceSatang), "250 2000")

	for _, sql := range []string{"update purchase.goods_receipt_price set price_satang = 1", "delete from purchase.goods_receipt_price",
		"insert into purchase.goods_receipt_price (shop_id, receipt_id, product_id, unit_id, unit_name, unit_factor, base_unit, price_satang, created_by, updated_by) values (1, 1, 2, 4, 'x', 1, 'x', 1, 1, 1)"} {
		if _, err := pool.Exec(t.Context(), sql); db.Violated(err) != "goods_receipt_stays" {
			t.Errorf("BUY-01/S67 %s: %v", sql, err)
		}
	}
	for who, want := range map[db.Actor]int{till.Actor: 2, other.Actor: 0} {
		if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
			found, err := purchasedb.New(r).ListReceiptPrices(ctx, purchasedb.ListReceiptPricesParams{Shop: 1, Receipt: one.Id})
			equal(t, fmt.Sprint("BUY-01/S67 seen from shop ", who.Shop), len(found), want)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestNewPriceIsProposed(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(boxes(10, 12300)))
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	was := rows(t, pool, history)
	one := s.begin(t, helper, priced(billOf(boxes(10, 12300)), perTablet(200, 250), perBox(2000, 2000)))
	run(t, pool, noPrices) // after they opened the page
	for range 2 {
		equal(t, "BUY-01/S63", s.tried(t, helper, one.Id, 1), "1 proposed, 2 same")
	}
	equal(t, "BUY-01/S63 in stock, and no other price", rows(t, pool, lots)+" "+rows(t, pool, history), "2 "+was)
	equal(t, "BUY-01/S63 it waits for a decision", rows(t, pool, kept), "1 200 250 proposed 3, 2 2000 2000 same 3")

	// The last time a tablet cost 1.23, which the helper does not know. Now they type 9.00, and see another price than there is.
	d := priced(billOf(tablets(100, 90000)), perTablet(150, 1000))
	mine := s.begin(t, helper, d)
	_, err := s.confirmReceipt(t.Context(), helper, mine.Id, purchaseapi.GoodsReceiptConfirm{Version: 1})
	p, _ := errors.AsType[*problem.Problem](err)
	equal(t, "BUY-01/S64 BUY-01/S68 who may not set prices", p != nil && p.Code == "price_changed" && strings.Contains(p.Message, "บรรทัด 1 หน่วย เม็ด (1 เม็ด)"), true)
	equal(t, "BUY-01/S68 it told nothing about the cost", rows(t, pool, "select count(*)::text from purchase.goods_receipt_told where receipt_id = "+fmt.Sprint(mine.Id)), 0)
	read, err := s.goodsReceipt(t.Context(), assistant, mine.Id)
	log := rows(t, pool, "select concat_ws(' ', before, after, other_columns) from platform.audit_log where after ? 'price_satang' or before ? 'price_satang' or after ? 'outcome'")
	if all := inJSON(t, []any{mine, p, read}) + log; err != nil || !strings.Contains(log, `"outcome": "proposed"`) || regexp.MustCompile(`12300|\b123\b|compared|"costs"`).MatchString(all) {
		t.Errorf("BUY-01/S68 %v %s", err, all)
	}
	theirs := goingOn{s, s.begin(t, till.Actor, priced(billOf(tablets(100, 90000)), perTablet(200, 1))).Id, 1}
	equal(t, "BUY-01/S68 of another", odd(theirs.read(t, till))+" "+odd(theirs.read(t, assistant)), "cost price unit unit")
}

func TestPriceChangedMeanwhile(t *testing.T) {
	set := func(satang, starts string) string {
		return fmt.Sprintf("insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, %s, %s, 1)", satang, starts)
	}
	renamed := perTablet(200, 250)
	renamed.UnitName, renamed.BaseUnit = "แคปซูล", "แคปซูล"
	twelve := perBox(0, 2500)
	twelve.UnitId, twelve.UnitFactor = 5, 12
	const retire = "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2"
	for _, one := range []struct {
		what, before, change string
		typed, seen          purchaseapi.GoodsReceiptNewPrice
		want                 string
	}{
		{"BUY-01/S64 somebody set another", "", set("210", "clock_timestamp()"), perTablet(200, 250), perTablet(210, 250), "price_changed"},
		{"BUY-01/S64 one that was set for later began", set("220", "clock_timestamp() + interval '1 second'"), "select pg_sleep(1)", perTablet(200, 250), perTablet(220, 250), "price_changed"},
		{"BUY-01/S64 there is none any more", "", set("null", "clock_timestamp()"), perTablet(200, 250), perTablet(0, 250), "price_changed"},
		{"BUY-01/S65 the base unit has another name", "", "update catalog.product_unit set name = 'แคปซูล' where id = 1", perTablet(200, 250), renamed, "invalid details.lines.0.unitId"}, // the line says so first
		{"BUY-01/S65 the unit has another name", "", "update catalog.product_unit set name = 'หีบ' where id = 2", perBox(0, 2500), func() purchaseapi.GoodsReceiptNewPrice { p := perBox(0, 2500); p.UnitName = "หีบ"; return p }(), "price_changed"},
		{"BUY-01/S65 the unit holds more", "", retire + "; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, replaces_id) values (1, 1, 'กล่อง', 12, false, 2)", perBox(0, 2500), twelve, "price_changed"},
		{"BUY-01/S65 the unit is not used any more", "", retire, perBox(0, 2500), perTablet(200, 250), "price_changed"},
	} {
		s, pool := checking(t)
		what, line := one.what, tablets(100, 10000)
		asks(t, pool, 1, "200")
		if one.before != "" {
			run(t, pool, one.before)
		}
		draft := s.begin(t, till.Actor, priced(billOf(line), one.typed))
		equal(t, what+", not yet", fmt.Sprint(draft.State.StalePrices), "[]")
		run(t, pool, one.change)
		was := rows(t, pool, history)
		equal(t, what, s.tried(t, till.Actor, draft.Id, 1), one.want)
		equal(t, what+", nothing happened", rows(t, pool, lots)+rows(t, pool, history), "0"+was)
		now := s.receipt(t, draft.Id)
		equal(t, what+", the draft says so and keeps it", fmt.Sprint(now.StalePrices, inJSON(t, now.Details.NewPrices[0])), fmt.Sprint([]int64{one.typed.UnitId}, inJSON(t, one.typed)))
		line.UnitName, line.BaseUnit = &one.seen.BaseUnit, &one.seen.BaseUnit
		if _, err := s.changeReceipt(t.Context(), till.Actor, draft.Id, 1, priced(billOf(line), one.seen)); err != nil {
			t.Fatal(err)
		}
		equal(t, what+", seen", s.tried(t, till.Actor, draft.Id, 2), fmt.Sprint(one.seen.UnitId, " set"))
	}
}

func TestNewPriceAgainstCost(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	says := func(what, want string, all ...purchaseapi.GoodsReceiptNewPrice) {
		t.Helper()
		equal(t, "BUY-01/S66 "+what, odd(s.begin(t, till.Actor, priced(billOf(boxes(10, 10000)), all...)).State.Checks), want)
	}
	// A tablet costs 1.00 and a box 10.00.
	says("as it was", "")
	says("the unit that came", "price", perBox(2000, 10000))
	says("nearly", "", perBox(2000, 9999))
	says("another unit", "price", perTablet(200, 1000))
	says("too little", "price", perTablet(200, 20))
	says("fine", "", perTablet(200, 999), perBox(2000, 9999))
	asks(t, pool, 2, "10000")
	says("instead of one that is wrong", "", perBox(10000, 2000))

	one := s.begin(t, till.Actor, priced(billOf(boxes(10, 10000)), perBox(10000, 20000)))
	equal(t, "BUY-01/S66 with what it was compared", *one.State.Checks.Lines[0].Compared.PriceSatang, 20000)
	equal(t, "BUY-01/S66 it stops the receipt", s.tried(t, till.Actor, one.Id, 1), "unusual")
	version := int32(1)
	save := func(all []purchaseapi.GoodsReceiptNewPrice) string {
		t.Helper()
		state, err := s.changeReceipt(t.Context(), till.Actor, one.Id, version, priced(billOf(boxes(10, 10000)), all...))
		if err != nil {
			t.Fatal(err)
		}
		version = state.Version
		return odd(state.Checks)
	}
	equal(t, "BUY-01/S66 accepted", s.accept(t, till.Actor, one.Id, version, 0, one.State.Checks), "")
	for what, all := range map[string][]purchaseapi.GoodsReceiptNewPrice{"another": {perBox(10000, 20001)}, "one more": {perBox(10000, 20000), perTablet(200, 250)}, "none": nil} {
		equal(t, "BUY-01/S66 "+what, save(all), "price")
		equal(t, "BUY-01/S66 as it was accepted", save([]purchaseapi.GoodsReceiptNewPrice{perBox(10000, 20000)}), "price+")
	}
	equal(t, "BUY-01/S66 accepted as it is", s.tried(t, till.Actor, one.Id, version), "2 set")
}

func atOnce(t *testing.T, s *Service, pool *pgxpool.Pool, hold string) (got []string) {
	t.Helper()
	one, two := productTwo(1, 100), tablets(100, 10000)
	first := s.begin(t, till.Actor, priced(billOf(one, two), perTablet(200, 250)))
	d := priced(billOf(two, one), perTablet(200, 260))
	d.SupplierId = new(int64(2))
	second := s.begin(t, helper, d)
	return bothWait(t, pool, hold, func() string { return s.tried(t, till.Actor, first.Id, 1) }, func() string { return s.tried(t, helper, second.Id, 1) })
}

func TestPriceAtOnce(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	got := atOnce(t, s, pool, `select from catalog.product where id = 1 for no key update; insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, 230, clock_timestamp(), 1)`)
	equal(t, "BUY-01/S69 the page with the prices was first", strings.Join(got, " ")+rows(t, pool, lots), "price_changed price_changed0")
	asks(t, pool, 1, "200")
	got = atOnce(t, s, pool, "select from catalog.product for update")
	slices.Sort(got)
	equal(t, "BUY-01/S69 two receipts", strings.Join(got, ", ")+" "+rows(t, pool, lots), "1 set, price_changed 2")
}
