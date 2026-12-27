package purchase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"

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
	d.NewPrices = &all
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
	return s.triedWith(t, who, id, version, nil)
}

// triedWith is tried by somebody who saw these new prices.
func (s *Service) triedWith(t *testing.T, who db.Actor, id int64, version int32, seen *[]purchaseapi.GoodsReceiptNewPrice) string {
	t.Helper()
	done, err := s.confirmReceipt(t.Context(), who, id, purchaseapi.GoodsReceiptConfirm{Version: version, SeenPrices: seen})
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
	equal(t, "BUY-01/S58 a unit that came and one that did not", sorted(pricesOf(s.receipt(t, one.Id).Details)), "true")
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
	equal(t, "BUY-01/S58 sent again in another order", save(helper, 1, priced(d, perBox(2000, 2500), perTablet(0, 250))), "1")
	equal(t, "BUY-01/S61 one is taken out, and another person saves the other", save(till.Actor, 1, priced(d, perTablet(0, 250)))+rows(t, pool, kept), "21 - 250 draft 3")

	bad := perTablet(0, 0)
	bad.UnitName, bad.SeenSatang = " ", new(int64(0))
	of2 := perTablet(0, 100_000_001)
	of2.ProductId, of2.UnitId = 2, 4
	mixed := perBox(0, 1)
	mixed.UnitId = 4
	equal(t, "BUY-01/S59", save(till.Actor, 2, priced(d, of2, perBox(0, -1), perBox(0, 1), bad, mixed)),
		"0invalid details.newPrices.0.priceSatang details.newPrices.1.priceSatang details.newPrices.2.unitId details.newPrices.3.unitId details.newPrices.3.seenSatang details.newPrices.3.priceSatang details.newPrices.4.unitId details.newPrices.0.unitId details.newPrices.4.unitId")
	equal(t, "BUY-01/S59 nothing was saved", rows(t, pool, kept), "1 - 250 draft 3")
}

func TestSaveWithoutNewPrices(t *testing.T) {
	s, pool := checking(t)
	line, two := tablets(100, 10000), productTwo(1, 100)
	of2 := perTablet(0, 700)
	of2.ProductId, of2.UnitId, of2.UnitName, of2.BaseUnit = 2, 4, *two.UnitName, *two.BaseUnit
	one := s.begin(t, helper, priced(billOf(line, two), perTablet(0, 250), perBox(0, 2500), of2))
	version := int32(1)
	save := func(d purchaseapi.GoodsReceiptDetails) string {
		t.Helper()
		state, err := s.changeReceipt(t.Context(), till.Actor, one.Id, version, d)
		if err != nil {
			t.Fatal(err)
		}
		version = state.Version
		return fmt.Sprint(version, ": ", rows(t, pool, kept))
	}
	const both = "1 - 250 draft 3, 2 - 2500 draft 3"
	equal(t, "BUY-01/S61 a page that does not know them changes nothing", save(billOf(line, two)), "1: "+both+", 4 - 700 draft 3")
	more := tablets(200, 20000)
	equal(t, "BUY-01/S61 it changes a line", save(billOf(more, two)), "2: "+both+", 4 - 700 draft 3")
	equal(t, "BUY-01/S61 it takes a product out", save(billOf(more)), "3: "+both)
	equal(t, "BUY-01/S61 an empty list", save(priced(billOf(more))), "4: ")
}

func TestNewPriceIsProposed(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(boxes(10, 12300)))
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	was := rows(t, pool, history)
	run(t, pool, noPrices)
	for i, who := range []db.Actor{helper, till.Actor} { // the second may set prices
		one := s.begin(t, helper, priced(billOf(boxes(10, 12300)), perTablet(200, 250), perBox(2000, 2000)))
		const mine = " from purchase.goods_receipt_price where receipt_id = "
		if i == 0 {
			run(t, pool, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on stock.stock_movement for each row execute function public.fail()`)
			if _, err := s.confirmReceipt(t.Context(), who, one.Id, purchaseapi.GoodsReceiptConfirm{Version: 1}); err == nil {
				t.Error("BUY-01/S60 it did not fail")
			}
			equal(t, "BUY-01/S60 the stock fails", rows(t, pool, kept), "1 200 250 draft 3, 2 2000 2000 draft 3")
			run(t, pool, "drop trigger fail on stock.stock_movement")
		}
		for range 2 { // the second time it is sent again
			equal(t, "BUY-01/S60", s.tried(t, who, one.Id, 1), "1 proposed, 2 same")
		}
		equal(t, "BUY-01/S60 in the receipt", became(s.receipt(t, one.Id).PriceOutcomes), "1 proposed, 2 same")
		equal(t, "BUY-01/S60 who typed it", rows(t, pool, "select concat_ws(' ', unit_id, outcome, updated_by)"+mine+fmt.Sprint(one.Id)+" order by unit_id"), "1 proposed 3, 2 same 3")
		equal(t, "BUY-01/S60 in stock, and no other price", rows(t, pool, lots)+" "+rows(t, pool, history), fmt.Sprint(2+i, " ", was))
	}

	for _, sql := range []string{"update purchase.goods_receipt_price set price_satang = 1", "delete from purchase.goods_receipt_price",
		"insert into purchase.goods_receipt_price (shop_id, receipt_id, product_id, unit_id, unit_name, unit_factor, base_unit, price_satang, created_by, updated_by) values (1, 1, 2, 4, 'x', 1, 'x', 1, 1, 1)"} {
		if _, err := pool.Exec(t.Context(), sql); db.Violated(err) != "goods_receipt_stays" {
			t.Errorf("BUY-01/S64 %s: %v", sql, err)
		}
	}
	for who, want := range map[db.Actor]int{till.Actor: 2, other.Actor: 0} {
		if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) error {
			found, err := purchasedb.New(r).ListReceiptPrices(ctx, purchasedb.ListReceiptPricesParams{Shop: 1, Receipt: 2})
			equal(t, fmt.Sprint("BUY-01/S64 seen from shop ", who.Shop), len(found), want)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestNewPriceTellsNoCost(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(boxes(10, 12300)))
	asks(t, pool, 1, "200")
	// The last time a tablet cost 1.23, which the helper does not know. Now they type 9.00, and see another price than there is.
	mine := s.begin(t, helper, priced(billOf(tablets(100, 90000)), perTablet(150, 1000)))
	_, err := s.confirmReceipt(t.Context(), helper, mine.Id, purchaseapi.GoodsReceiptConfirm{Version: 1})
	p, _ := errors.AsType[*problem.Problem](err)
	equal(t, "BUY-01/S65 before the check of the cost", p != nil && p.Code == "price_changed", true)
	equal(t, "BUY-01/S65 it told nothing about the cost", rows(t, pool, "select count(*)::text from purchase.goods_receipt_told"), 0)
	read, err := s.goodsReceipt(t.Context(), assistant, mine.Id)
	log := rows(t, pool, "select concat_ws(' ', before, after, other_columns) from platform.audit_log where after ? 'price_satang' or before ? 'price_satang' or after ? 'outcome'")
	if all := inJSON(t, []any{mine, p, read}) + log; err != nil || !strings.Contains(log, `"price_satang": 1000`) || regexp.MustCompile(`12300|\b123\b|compared|"costs"`).MatchString(all) {
		t.Errorf("BUY-01/S65 %v %s", err, all)
	}
}

func TestPriceChangedMeanwhile(t *testing.T) {
	const priceOne = "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, "
	const retire = "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2"
	renamed, strip, twelve := perTablet(200, 250), perBox(0, 2500), perBox(0, 2500)
	renamed.UnitName, renamed.BaseUnit = "แคปซูล", "แคปซูล"
	strip.UnitName = "หีบ"
	twelve.UnitId, twelve.UnitFactor = 5, 12
	type prices = []purchaseapi.GoodsReceiptNewPrice
	for _, one := range []struct {
		what, before, change string
		typed                purchaseapi.GoodsReceiptNewPrice
		says                 string // the start of what the refusal says about it
		now                  string // the unit in the draft
		then                 prices // what somebody saves who does as it says
	}{
		{"BUY-01/S62 somebody set another", "", priceOne + "210, clock_timestamp(), 1)", perTablet(200, 250), "ราคาตอนนี้เปลี่ยนไปแล้ว", "1 เม็ด (1 เม็ด)", prices{perTablet(210, 250)}},
		{"BUY-01/S62 one that was set for later began", priceOne + "220, clock_timestamp() + interval '1 day', 1)", "update catalog.product_price set starts_at = clock_timestamp() where price_satang = 220", perTablet(200, 250), "ราคาตอนนี้เปลี่ยนไปแล้ว", "1 เม็ด (1 เม็ด)", prices{perTablet(220, 250)}},
		{"BUY-01/S62 there is none any more", "", priceOne + "null, clock_timestamp(), 1)", perTablet(200, 250), "ราคาตอนนี้เปลี่ยนไปแล้ว", "1 เม็ด (1 เม็ด)", prices{perTablet(0, 250)}},
		{"BUY-01/S63 the base unit has another name", "", "update catalog.product_unit set name = 'แคปซูล' where id = 1", perTablet(200, 250), "", "1 แคปซูล (1 แคปซูล)", prices{renamed}}, // the line says so
		{"BUY-01/S63 the unit has another name", "", "update catalog.product_unit set name = 'หีบ' where id = 2", perBox(0, 2500), "ตอนนี้เป็น หีบ (10 เม็ด)", "2 หีบ (10 เม็ด)", prices{strip}},
		{"BUY-01/S63 another came in its place", "", retire + "; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, replaces_id) values (1, 1, 'กล่อง', 12, false, 2)", perBox(0, 2500), "มี กล่อง (12 เม็ด) มาแทน", "5 กล่อง (12 เม็ด)", prices{twelve}},
		{"BUY-01/S63 the unit is not used any more", "", retire, perBox(0, 2500), "เลิกใช้แล้ว ให้เอาราคาใหม่ของหน่วยนี้ออก", "", prices{}},
	} {
		s, pool := checking(t)
		what, line := one.what, tablets(100, 10000)
		asks(t, pool, 1, "200")
		if one.before != "" {
			run(t, pool, one.before)
		}
		draft := s.begin(t, till.Actor, priced(billOf(line), one.typed))
		equal(t, what+", not yet", len(draft.State.StalePrices), 0)
		run(t, pool, one.change)
		was := rows(t, pool, history)
		_, err := s.confirmReceipt(t.Context(), till.Actor, draft.Id, purchaseapi.GoodsReceiptConfirm{Version: 1})
		p, _ := errors.AsType[*problem.Problem](err)
		if one.says == "" {
			equal(t, what, refused(t, err), "invalid details.lines.0.unitId")
		} else if p == nil || p.Code != "price_changed" || !strings.Contains(p.Message, "บรรทัด 1 หน่วย "+unitText(unitOfPrice(one.typed))+" "+one.says) {
			t.Errorf("%s: %v", what, err)
		}
		equal(t, what+", nothing happened", rows(t, pool, lots)+rows(t, pool, history), "0"+was)
		now := s.receipt(t, draft.Id)
		if len(now.StalePrices) != 1 {
			t.Errorf("%s: the draft says %v", what, now.StalePrices)
			continue
		}
		unit := ""
		if u := now.StalePrices[0].UnitNow; u != nil {
			unit = fmt.Sprint(u.UnitId, " ", unitText(*u))
		}
		equal(t, what+", the draft says so and keeps it", fmt.Sprint(now.StalePrices[0].UnitId, unit, inJSON(t, *now.Details.NewPrices)), fmt.Sprint(one.typed.UnitId, one.now, inJSON(t, prices{one.typed})))
		want := ""
		for _, p := range one.then {
			want, line.UnitName, line.BaseUnit = fmt.Sprint(p.UnitId, " proposed"), &p.BaseUnit, &p.BaseUnit
		}
		if _, err := s.changeReceipt(t.Context(), till.Actor, draft.Id, 1, priced(billOf(line), one.then...)); err != nil {
			t.Fatal(err)
		}
		equal(t, what+", done as it says", s.tried(t, till.Actor, draft.Id, 2), want)
	}
}

func TestPriceAtOnce(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	one, two := productTwo(1, 100), tablets(100, 10000)
	first := s.begin(t, till.Actor, priced(billOf(one, two), perTablet(200, 250)))
	d := priced(billOf(two, one), perTablet(200, 260))
	d.SupplierId = new(int64(2))
	second := s.begin(t, helper, d)
	got := bothWait(t, pool, `select from catalog.product where id = 1 for no key update; insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, 230, clock_timestamp(), 1)`,
		func() string { return s.tried(t, till.Actor, first.Id, 1) }, func() string { return s.tried(t, helper, second.Id, 1) })
	equal(t, "BUY-01/S62 the page with the prices was first", strings.Join(got, " ")+rows(t, pool, lots), "price_changed price_changed0")
}
