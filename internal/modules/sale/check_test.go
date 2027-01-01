package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// Made up, after known: product 1 is a drug and 2 is none. One of product 2 is 8 baht for whoever buys 3, and so is one of
// product 1, which no drug may use. A box of product 1 was 10 baht, 15 from July 2026, and has no price from October on.
// 3 is an assistant, 4 a pharmacist until June 2026, and 5 an owner whom somebody saved in July.
const more = `update catalog.product set kind = 'drug', needs_pharmacist = false, legal_class = 'dangerous', kind_by = 1, kind_at = '2026-01-01Z' where id = 1;
	update catalog.product set kind = 'household', needs_pharmacist = false, kind_by = 1, kind_at = '2026-01-01Z' where id = 2;
	insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) values (1, 1, 'retail', 3, 800, '2026-01-01Z', '2026-01-01Z', 1), (1, 3, 'retail', 3, 800, '2026-01-01Z', '2026-01-01Z', 1),
		(1, 2, 'retail', 1, 1500, '2026-07-01Z', '2026-01-01Z', 1), (1, 2, 'retail', 1, null, '2026-10-01Z', '2026-01-01Z', 1);
	insert into org.staff (organization_id, name, license_no, created_at, updated_at) values (1, 'สมมติ ผู้ช่วย', null, '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ เภสัชกร', 'สมมติ 9', '2026-01-01Z', '2026-01-01Z'), (1, 'สมมติ เพิ่งแก้', null, '2026-01-01Z', '2026-07-01Z');
	insert into org.staff_shop (shop_id, staff_id, role, valid_until, updated_at) values (1, 3, 'assistant', null, '2026-01-01Z'), (1, 4, 'pharmacist', '2026-06-30', '2026-01-01Z'), (1, 5, 'owner', null, '2026-01-01Z')`

const june = "2026-06-01T10:00:00+07:00"

// sold is a bill of June 2026 that the owner made.
func sold(lines ...Line) Bill {
	b := bill(1, lines...)
	b.SoldAt = june
	return b
}

// soaps is a line of product 2 for so much each, from the price by quantity when it is not 10 baht.
func soaps(qty int32, each int64) Line {
	l := pieces(2, qty)
	if l.Normal, l.Total = new(int64(qty)*each), new(int64(qty)*each); each != 1000 {
		l.From = catalog.FromQuantity
	}
	return l
}

func box() Line {
	l := pieces(1, 1)
	l.Unit, l.UnitName, l.Factor = 2, "กล่อง", 10
	return l
}

// set is the line when somebody sets another price for one.
func set(l Line, each int64) Line {
	l.From, l.Override, l.OverrideBy, l.Total = fromOverride, &each, new(int64(1)), new(int64(l.Qty)*each)
	return l
}

// off gives the bill a discount in satang, with these parts for its lines.
func off(b Bill, satang int64, parts ...int64) Bill {
	b.Discount = &Discount{Satang: &satang, By: b.Seller}
	for i, part := range parts {
		b.Lines[i].Discount = new(part)
	}
	b.Total = sum(b.Lines)
	b.Cash = paid(b.Total)
	return b
}

// gave says who sold, and who gave all that costs less.
func gave(b *Bill, seller, giver int64) {
	b.Seller = &seller
	if b.Discount != nil {
		b.Discount.By = &giver
	}
	for i := range b.Lines {
		if b.Lines[i].Override != nil {
			b.Lines[i].OverrideBy = &giver
		}
	}
}

func with(b Bill, change func(*Bill)) Bill {
	change(&b)
	return b
}

// reasons are those of a new bill, for whoever may not see costs, and what it has for the owner. There are too few goods here, so short is left out.
func (s shop) reasons(t *testing.T, event byte, b Bill) (all string) {
	t.Helper()
	var is Recorded
	if text := s.record(t, till, event, b); json.Unmarshal([]byte(text), &is) != nil {
		return text
	}
	for _, c := range is.Checks {
		if slices.ContainsFunc(notBuilt, func(g gatesWithoutRules) bool { return g.why == c.Why }) {
			continue // everything in gates_test.go has these
		}
		if c.Why != "short" && c.Why != NumberUsed {
			all += fmt.Sprintf("%d:%s ", c.Line, c.Why)
		}
	}
	return all + s.rows(t, fmt.Sprintf(listed, is.ID))
}

// listed is what the owner may look at of a bill: the line, or 0 for all of it, who gave it and how much, as "owner:0:3:100 ", or "below_cost:1:3:100 ".
const listed = "select coalesce(string_agg(concat_ws(':', case r.topic when 'discount' then 'owner' else r.topic end, coalesce(l.position, 0), coalesce(r.staff_id::text, '?'), coalesce(r.amount::text, '?')) || ' ', '' order by r.id), '') from sale.sale_review r left join sale.sale_line l on l.id = r.line_id where r.sale_id = %d"

func TestBillThatIsNotWhatItCosts(t *testing.T) {
	s := setup(t)
	if err := dbtest.Exec(t, s.pool, more); err != nil {
		t.Fatal(err)
	}
	by := func(seller int64) func(*Bill) { return func(b *Bill) { gave(b, seller, seller) } }
	total := func(satang int64) func(*Bill) { return func(b *Bill) { b.Total, b.Cash = &satang, paid(&satang) } }
	cash := func(amount, tendered, change *int64) func(*Bill) {
		return func(b *Bill) { b.Cash = &Cash{amount, tendered, change} }
	}
	n := func(satang int64) *int64 { return &satang }
	half := func(b *Bill) {
		b.Discount = &Discount{Share: new(int32(5000))}
		gave(b, 3, 3)
	}
	at := func(when string) func(*Bill) { return func(b *Bill) { b.SoldAt = when } }
	member, normal, factor := soaps(1, 1000), soaps(1, 1000), soaps(1, 1000)
	member.From, normal.Normal, factor.Factor = catalog.FromMember, new(int64(900)), 2
	stranger := pieces(1, 1) // product 1 in the unit of product 2
	stranger.Unit = 3
	for i, one := range []struct {
		what string
		bill Bill
		want string
	}{
		{"BIL-01/S26 as it was sold", sold(box(), pieces(1, 4), soaps(2, 800), soaps(1, 800)), ""},
		{"BIL-01/S26 the price of another day", with(sold(box()), at("2026-07-02T10:00:00+07:00")), "1:line_total_other 0:total_other "},
		{"BIL-01/S27 only the bill", with(sold(box(), soaps(1, 1000)), total(1)), "0:total_other "},
		{"BIL-01/S27 only the line", with(sold(soaps(1, 1000), soaps(1, 900)), total(2000)), "2:line_total_other "},
		{"BIL-01/S27 the price before it was set", sold(set(normal, 1000)), "1:line_total_other "},
		{"BIL-01/S27 the parts of a discount", off(sold(soaps(1, 1000), soaps(1, 1000)), 100, 100, 0), "1:discount_other 2:discount_other "},
		{"BIL-01/S27 the right parts", off(sold(soaps(1, 1000), soaps(1, 1000)), 100, 50, 50), ""},
		{"BIL-01/S27 a price for members", sold(member), "1:member_price 1:line_total_other "},
		{"BIL-01/S27 a drug for less", sold(set(pieces(1, 1), 900)), "1:no_discount 0:no_total "},
		{"BIL-01/S27 a discount for a drug", off(sold(pieces(1, 1)), 100, 100), "0:discount_too_large "},
		{"BIL-01/S28 no price then", with(sold(box()), at("2026-10-02T10:00:00+07:00")), "1:no_price 0:no_total "},
		{"BIL-01/S28 a unit of another product does not count", sold(soaps(2, 1000), stranger, factor), "2:unit_other 3:unit_other 0:no_total "},
		{"BIL-01/S28 nobody knows when", with(sold(set(soaps(1, 1000), 1)), at("x")), "0:sold_at_wrong owner:1:1:? "},
		{"BIL-01/S29 older rules", with(sold(box()), func(b *Bill) { b.RulesVersion-- }), "0:rules_other "},
		{"BIL-01/S29 newer rules, and other amounts", with(sold(soaps(1, 900)), func(b *Bill) { b.RulesVersion++ }), "0:rules_other 1:amount_by_rules 0:amount_by_rules "},
		{"BIL-01/S30 an owner", sold(set(soaps(1, 1000), 1)), ""},
		{"BIL-01/S30 a pharmacist at the ceiling", with(sold(set(soaps(1, 1000), 900)), by(4)), ""},
		{"BIL-01/S30 a pharmacist over it", with(sold(set(soaps(1, 1000), 899)), by(4)), "owner:1:4:101 "},
		{"BIL-01/S30 a pharmacist on the day after the last", with(with(off(sold(soaps(1, 1000)), 1, 1), by(4)), at("2026-07-01T00:30:00+07:00")), "0:seller_not_here owner:0:4:1 "},
		{"BIL-01/S30 an assistant", with(off(sold(soaps(1, 1000)), 1, 1), by(3)), "owner:0:3:1 "},
		{"BIL-01/S39 somebody who was saved since", with(off(sold(soaps(1, 1000)), 1, 1), by(5)), "0:seller_changed "},
		{"BIL-01/S30 nobody", with(off(sold(soaps(1, 1000)), 1, 1), by(99)), "0:seller_not_here owner:0:99:1 "},
		{"BIL-01/S30 an assistant, with a line that nobody can price", with(sold(soaps(1, 1000), stranger), half), "2:unit_other 0:no_total owner:0:3:? "},
		{"BIL-01/S30 so with a price that somebody set", with(sold(set(soaps(1, 1000), 1), stranger), by(3)), "2:unit_other 0:no_total owner:1:3:999 "},
		{"BIL-01/S30 an amount for all of it may be for the other line", with(sold(soaps(1, 1000), stranger), func(b *Bill) { half(b); b.Discount.Share, b.Discount.Satang = nil, n(500) }), "2:unit_other 0:no_total "},
		{"BIL-01/S30 a pharmacist under the ceiling, with such a line", with(sold(set(soaps(1, 1000), 900), stranger), by(4)), "2:unit_other 0:no_total "},
		{"BIL-01/S30 a price, with a discount that is too large", with(sold(set(soaps(1, 1000), 1)), func(b *Bill) { half(b); b.Discount.Share, b.Discount.Satang = nil, n(5000) }), "0:discount_too_large owner:1:3:999 "},
		{"BIL-01/S30 a price, with a discount that is none", with(sold(set(soaps(1, 1000), 1)), func(b *Bill) { half(b); b.Discount.Share = nil }), "0:wrong_input owner:1:3:999 "},
		{"BIL-01/S34 paid with just that", with(sold(box()), cash(n(1000), n(1000), n(0))), ""},
		{"BIL-01/S34 a satang less than the bill", with(sold(box()), cash(n(999), n(1000), n(1))), "0:paid_other "},
		{"BIL-01/S34 too much change", with(sold(box()), cash(n(1000), n(2000), n(1001))), "0:change_other "},
		{"BIL-01/S34 less than nothing", with(sold(box()), cash(n(1000), n(500), n(-500))), "0:change_other "},
		{"BIL-01/S34 nobody knows the change", with(sold(box()), cash(n(1000), n(2000), nil)), "0:change_unknown "},
		{"BIL-01/S34 whatever the time was", with(with(sold(box()), cash(n(1), n(1), n(0))), at("x")), "0:sold_at_wrong 0:paid_other "},
		{"BIL-01/S32 another shop", with(sold(box()), func(b *Bill) { b.Shop.TaxID = new("0999999999999") }), "0:shop_other "},
		{"BIL-01/S32 another VAT", with(sold(box()), func(b *Bill) { b.Shop.VATRegistered, b.Shop.VATRate = new(true), new(int32(700)) }), "0:vat_other "},
	} {
		equal(t, one.what, s.reasons(t, byte(i+1), one.bill), one.want)
	}
	equal(t, "BIL-01/S27 every one is there, and asked for its goods", s.rows(t, "select concat_ws(' ', count(distinct l.sale_id), count(*) - count(c)) from sale.sale_line l left join sale.sale_check c on c.line_id = l.id and c.why = 'short'"), "36 0")

	first := s.record(t, till, 1, sold(box(), pieces(1, 4), soaps(2, 800), soaps(1, 800)))
	if err := dbtest.Exec(t, s.pool, `update catalog.product set updated_at = '2026-06-02Z' where id = 1; update org.shop set updated_at = '2026-06-02Z' where id = 1`); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S26 sent again after a change", s.record(t, till, 1, sold(box(), pieces(1, 4), soaps(2, 800), soaps(1, 800))), first)
	b := with(sold(pieces(1, 1), soaps(1, 900)), total(1))
	equal(t, "BIL-01/S28 BIL-01/S32 saved since", s.reasons(t, 101, b), "0:shop_changed 1:product_changed 2:line_total_other 0:no_total ")
	if err := dbtest.Exec(t, s.pool, `update catalog.product set updated_at = '2026-06-01Z' where id = 1; update org.shop set updated_at = null where id = 1; update org.legal_entity set updated_at = '2026-06-02Z' where id = 1;
		insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_bulk_price', true, 'เหตุสมมติ', '2026-06-02Z', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-01/S28 BIL-01/S32 a topic was opened since", s.reasons(t, 102, b), "0:shop_changed 1:topic_changed 2:line_total_other 0:no_total ")
	bulk := pieces(1, 3)
	bulk.From, bulk.Normal, bulk.Total = catalog.FromQuantity, new(int64(2400)), new(int64(2400))
	equal(t, "BIL-01/S26 and it is open", s.reasons(t, 103, with(sold(bulk), at("2026-06-03T10:00:00+07:00"))), "")
}

func TestBelowCost(t *testing.T) {
	s := setup(t)
	if err := dbtest.Exec(t, s.pool, more); err != nil {
		t.Fatal(err)
	}
	s.receive(t, 1, 2, 20, new("2099-12-31"), new(int64(19980))) // 9.99 baht for each
	s.receive(t, 2, 1, 1, new("2099-12-31"), new(int64(1001)))
	if err := dbtest.Exec(t, s.pool, "update stock.lot set created_at = '2026-01-01Z'"); err != nil {
		t.Fatal(err)
	}
	stranger := pieces(1, 1)
	stranger.Unit = 3
	for i, one := range []struct {
		what string
		bill Bill
		want string
	}{
		{"at a satang more", sold(soaps(1, 1000)), ""},
		{"after a discount", off(sold(soaps(1, 1000), soaps(1, 1000)), 4, 2, 2), "below_cost:1:1:1 below_cost:2:1:1 "},
		{"by a price that somebody set", sold(soaps(1, 1000), set(soaps(1, 1000), 998)), "below_cost:2:1:1 "},
		{"the device says it is more", with(off(sold(soaps(1, 1000)), 4), func(b *Bill) { b.Total, b.Cash = new(int64(996)), paid(new(int64(996))) }), "1:discount_other below_cost:1:1:3 "},
		{"a part has no known cost", sold(set(pieces(1, 2), 1)), "1:no_discount 0:no_total "},
		{"with a line that nobody can price, and no total of the device", with(sold(set(soaps(1, 1000), 998), stranger), func(b *Bill) { b.Lines[0].Total = nil }), "1:total_unknown 2:unit_other 0:no_total below_cost:1:1:1 "},
		{"nobody knows when", with(sold(set(soaps(1, 1000), 998)), func(b *Bill) { b.SoldAt = "x" }), "0:sold_at_wrong owner:1:1:? below_cost:1:1:1 "},
		{"too much off as well", with(sold(set(soaps(1, 1000), 850)), func(b *Bill) { gave(b, 3, 3) }), "owner:1:3:150 below_cost:1:3:149 "},
	} {
		equal(t, "BIL-01/S31 BIL-01/S231 "+one.what, s.reasons(t, byte(i+1), one.bill), one.want)
	}
	equal(t, "BIL-01/S231 nothing of it waits", s.rows(t, "select count(*) from sale.sale_check where why = 'below_cost'"), "0")
	low := off(sold(soaps(1, 1000)), 4, 4)
	low.No, low.SoldAt = "RX-2569-12-A-000099", time.Now().Format(time.RFC3339)
	equal(t, "BIL-01/S31 the device gets no hint", s.send(t, 1, event(9), "9", body(low)), `{"result":"recorded","billId":9,"checks":0}`)
	equal(t, "BIL-01/S31 and it is kept", s.rows(t, fmt.Sprintf(listed, 9)), "below_cost:1:1:3 ")
	var is Recorded
	s.asBefore(t)
	_ = json.Unmarshal([]byte(s.record(t, till, 2, off(sold(soaps(1, 1000), soaps(1, 1000)), 4, 2, 2))), &is)
	equal(t, "BIL-01/S31 of a bill from before", fmt.Sprint(is.Below), "[1 2]")

	s.run(t, "update stock.lot set unit_cost = 666.666667 where product_id = 2") // 3 for 20 baht
	equal(t, "BIL-01/S231 as much as it cost, and then less", s.reasons(t, 21, off(sold(set(soaps(3, 800), 700)), 100, 100))+"|"+s.reasons(t, 22, off(sold(set(soaps(3, 800), 700)), 101, 101)), "|below_cost:1:1:1 ")

	s.run(t, "update stock.lot set unit_cost = 999 where product_id = 2; revoke select on catalog.product_price from pharmaflow_app")
	equal(t, "BIL-01/S231 when nothing can be compared", s.reasons(t, 20, sold(set(soaps(1, 1000), 998))), "0:check_failed owner:1:1:? below_cost:1:1:1 ")
}

func TestHowMuchBelowCost(t *testing.T) {
	n := func(satang int64) *int64 { return &satang }
	for _, one := range []struct {
		what  string
		total *int64
		cost  string
		made  sums
		want  string
	}{
		{"less than a satang is nothing", n(333), "333.333333", sums{}, ""},
		{"as much as it cost, which was rounded up", n(2000), "2000.000001", sums{}, ""},
		{"a satang less than that", n(1999), "2000.000001", sums{}, "1"},
		{"a satang less than what was rounded down", n(999), "999.999999", sums{}, "1"},
		{"as much as it cost", n(333), "333", sums{}, ""},
		{"the server makes it less", n(300), "333", sums{lines: []int{1}, totals: []int64{290}, shares: []int64{0}}, "43"},
		{"the device makes it less", n(280), "333", sums{lines: []int{1}, totals: []int64{290}, shares: []int64{0}}, "53"},
		{"a cost that nobody knows", n(1), "", sums{lines: []int{1}, totals: []int64{1}, shares: []int64{0}}, ""},
		{"nobody knows what it came to", nil, "333", sums{}, ""},
		{"more than anything costs", n(math.MinInt64), "333", sums{}, "?"},
	} {
		got := ""
		for _, g := range ofCosts(Bill{Seller: n(3), Lines: []Line{{Qty: 3, Factor: 1, Total: one.total}}}, []string{one.cost}, one.made) {
			if got = "?"; g.satang != nil {
				got = fmt.Sprint(*g.satang)
			}
		}
		equal(t, "BIL-01/S231 "+one.what, got, one.want)
	}
}

// The window of the cart says the same of each of these cases (web/src/features/sale/cart-costs.test.tsx).
func TestCostOfALine(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/line-cost.json")
	var file struct {
		Cases []struct {
			Name        string
			Qty, Factor int32
			Taken       [][2]any
			Kept        string
			Total, Off  int64
			Cost, Below int64
		}
	}
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil || len(file.Cases) == 0 {
		t.Fatal("no cases", err)
	}
	for _, one := range file.Cases {
		sum, pieces := "0", 0.0
		for _, lot := range one.Taken {
			qty := lot[1].(float64)
			for range int(qty) {
				sum = plus(sum, lot[0].(string))
			}
			pieces += qty
		}
		equal(t, "POS-02/S187 what is kept: "+one.Name, fmt.Sprint(sum, pieces), fmt.Sprint(one.Kept, float64(one.Qty*one.Factor)))
		low := func(total int64) string {
			return below(Line{Qty: one.Qty, Factor: one.Factor}, &total, &one.Off, one.Kept).String()
		}
		equal(t, "POS-02/S187 BIL-01/S231 "+one.Name, low(one.Total), fmt.Sprint(one.Below))
		equal(t, "POS-02/S187 what it cost: "+one.Name, low(one.Off), fmt.Sprint(one.Cost)) // nothing was paid
	}
}

func TestCompareThatFails(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 5, new("2099-12-31"), nil)
	if err := dbtest.Exec(t, s.pool, "revoke select on catalog.product_price from pharmaflow_app"); err != nil {
		t.Fatal(err)
	}
	b := bill(1, set(soaps(1, 1000), 900))
	equal(t, "BIL-01/S33", s.send(t, 1, event(1), "1", body(b)), `{"result":"recorded","billId":1,"checks":1}`)
	equal(t, "BIL-01/S33 the reasons and the stock", s.rows(t, "select why from sale.sale_check order by id")+"|"+s.rows(t, left), "check_failed|1 4")
	equal(t, "BIL-01/S33 BIL-01/S214 the price that somebody set", s.rows(t, fmt.Sprintf(listed, 1)), "owner:1:1:? ")
	if _, err := look(t.Context(), nil, pgtype.UUID{}, time.Now(), added{Bill: b, sent: b}, nil); err == nil {
		t.Error("BIL-01/S33 a mistake of the program ends it")
	}
}

func TestCompareAsksOnce(t *testing.T) {
	s := setup(t)
	conf, asked := s.app.Config(), &counter{}
	conf.ConnConfig.Tracer = asked
	pool, err := pgxpool.NewWithConfig(t.Context(), conf)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	asks := func(lines int) (n int) {
		b := sold(slices.Repeat([]Line{pieces(1, 1), soaps(1, 1000), box()}, lines)...)
		if err := dbtest.Write(t, db.New(pool), till, func(ctx context.Context, tx *db.Tx) error {
			before := asked.n
			_, err := lookAgain(ctx, tx, pgtype.UUID{}, time.Now(), added{Bill: b, sent: b}, nil)
			n = asked.n - before
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	asks(1) // the first use of a connection may ask more
	if one, many := asks(1), asks(100); one != many || one > 6 {
		t.Errorf("BIL-01/S33 %d statements for 3 lines, and %d for 300", one, many)
	}
}

func TestRulesOfTheTerminal(t *testing.T) {
	code, err := os.ReadFile("../../../packages/rules/src/index.ts") // whole, so that the gate sees that only this file is read
	if err != nil {
		t.Fatal(err)
	}
	if there := regexp.MustCompile(`(?m)^export const rulesVersion = (\d+)$`).FindSubmatch(code); there == nil || string(there[1]) != fmt.Sprint(rulesVersion) {
		t.Errorf("BIL-01/S29 packages/rules has version %s and check.go %d: when priceBill gives the same prices, write that number there too", there, rulesVersion)
	}
}

// amounts is what the server made of each bill and its lines, as total and discount.
const amounts = "select string_agg(concat_ws(' ', coalesce(l.position, 0), p.total, coalesce(p.discount::text, '?')), ', ' order by l.position nulls first) from sale.sale_priced p left join sale.sale_line l on l.id = p.line_id group by p.sale_id order by p.sale_id"

func TestWhatTheServerMadeOfABill(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	stranger := pieces(1, 1)
	stranger.Unit = 3
	low := off(sold(soaps(1, 900), soaps(1, 1000)), 100, 100, 0)
	const bills = "select count(*)::text from sale.sale"
	for i, one := range []struct {
		what, want string
		bill       Bill
	}{
		{"what the device said does not count", "0 1900 ?, 1 1000 50, 2 1000 50", low},
		{"no discount", "0 1000 ?, 1 1000 0", sold(soaps(1, 1000))},
		{"a line that nobody can price", "1 1000 ?", off(sold(soaps(1, 1000), stranger), 100, 100)},
		{"nobody knows when", "", with(sold(soaps(1, 1000)), func(b *Bill) { b.SoldAt = "x" })},
		{"no lines", "", sold()},
	} {
		s.run(t, "truncate sale.sale_priced")
		s.record(t, till, byte(i+1), one.bill)
		equal(t, "BIL-01/S43 "+one.what, s.rows(t, amounts), one.want)
		equal(t, "BIL-01/S43 the bill is there, "+one.what, s.rows(t, bills), fmt.Sprint(i+1))
	}
	s.run(t, "truncate sale.sale_priced")
	s.record(t, till, 50, sold(soaps(1, 1000)))
	s.run(t, "update catalog.product_price set price_satang = 1")
	s.record(t, till, 50, sold(soaps(1, 1000)))
	equal(t, "BIL-01/S43 again, after another price", s.rows(t, amounts), "0 1000 ?, 1 1000 0")
	for _, sql := range []string{"update sale.sale_priced set total = 1", "delete from sale.sale_priced", "insert into sale.sale_priced (shop_id, sale_id, total) values (1, 1, 1)"} {
		if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "sale_stays" {
			t.Errorf("BIL-01/S43 %s: %v", sql, err)
		}
	}
	if err := dbtest.Read(t, s.db, branch, func(ctx context.Context, r db.Reader) error {
		var n int
		err := r.QueryRow(ctx, "select count(*) from sale.sale_priced").Scan(&n)
		equal(t, "BIL-01/S43 another shop sees nothing", fmt.Sprint(n), "0")
		return err
	}); err != nil {
		t.Error("BIL-01/S43 ", err)
	}
	s.run(t, "truncate sale.sale_priced; revoke select on catalog.product_price from pharmaflow_app")
	s.record(t, till, 60, sold(soaps(1, 1000)))
	equal(t, "BIL-01/S43 the comparison fails", s.rows(t, amounts)+s.rows(t, bills), "7")
}
