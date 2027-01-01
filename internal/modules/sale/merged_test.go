package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Made up, after setup: what the first till product was merged into, as so many of one of its units.
const (
	intoBox  = "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select 1, min(product_id), 1, 2, 10, 1 from catalog.till_product"
	splitAll = "update catalog.product_merge set undone_at = now(), undone_by = 1 where undone_at is null"

	// eachLine says of each line of a bill its product, how much of the base unit, what it was called and cost, and the lots.
	eachLine = `select concat_ws(' ', l.position, l.product_id, l.qty_base, l.printed_name, l.unit_name, l.qty, l.total, (select string_agg(t.lot_id || ':' || t.qty_base, ' ') from sale.sale_line_lot t where t.line_id = l.id)) from sale.sale_line l join sale.sale s on s.id = l.sale_id where right(s.event_id::text, 2)::int = %d order by l.position`
	whys     = `select coalesce(string_agg(c.why, ' ' order by c.why), '') from sale.sale_check c join sale.sale s on s.id = c.sale_id where right(s.event_id::text, 2)::int = %d and c.why not in ('drug_rules_unchecked', 'history_unchecked', 'limit_unchecked', 'prescription_unchecked', 'sold_long_ago', 'lot_received_since')`
)

// byNumber is a line as a till has it that knows already which product of the shop it is.
func (p NewProduct) byNumber(product, unit int64, qty int32) Line {
	l := p.of(qty)
	l.Product, l.Unit, l.NewProduct = product, unit, ""
	return l
}

func TestLateBillsOfAMergedProduct(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 200, new("2099-12-31"), nil)
	a, seq := fresh(1, "2000000000022"), 0
	send := func(b Bill) string {
		t.Helper()
		seq++
		b.No = fmt.Sprintf("RX-2569-06-A-%06d", seq)
		s.send(t, 1, event(seq), fmt.Sprint(seq), body(b))
		return s.rows(t, fmt.Sprintf(eachLine, seq)) + "|" + s.rows(t, fmt.Sprintf(whys, seq))
	}
	byTill := adds([]NewProduct{a}, a.of(2), soaps(1, 1000))
	equal(t, "POS-03/S130 before", send(byTill), "1 3 2 ของสมมติ 1 ชิ้น 1 2 600, 2 2 1 Made-up ชิ้น 1 1000|short short")
	s.run(t, intoBox+"; update catalog.product set trade_name = 'Made-up A2', updated_at = clock_timestamp() where id = 1")
	at := time.Now().Format(time.RFC3339Nano) // after the product was there, and before somebody changed the main one
	now := func(lines ...Line) Bill { return with(sold(lines...), func(b *Bill) { b.SoldAt = at }) }
	s.run(t, "update catalog.product set updated_at = clock_timestamp() where id = 1")
	ofMain := "1 1 20 ของสมมติ 1 ชิ้น 1 2 600 1:20, 2 2 1 Made-up ชิ้น 1 1000|short"
	equal(t, "POS-03/S130 by the number of the till, and somebody changed the main one since", send(byTill), ofMain)
	equal(t, "POS-03/S130 by the number of the product", send(now(a.byNumber(3, 4, 2), soaps(1, 1000))), ofMain)
	equal(t, "POS-03/S130 what came is kept", s.rows(t, "select content -> 'lines' -> 0 ->> 'product' from sale.sale order by id desc limit 1"), "3")
	if got := send(now(a.byNumber(3, 4, 1<<30))); !strings.HasPrefix(got, "1 1 ของสมมติ 1") || !strings.Contains(got, "qty_wrong") {
		t.Errorf("POS-03/S130 more than can be: %s", got)
	}
	if got := send(now(a.byNumber(3, 1, 1))); !strings.Contains(got, "unit_other") {
		t.Errorf("POS-03/S130 a unit of another product: %s", got)
	}

	dear := a.byNumber(3, 4, 1)
	dear.Normal, dear.Total = new(int64(1000)), new(int64(1000)) // what the main one costs
	equal(t, "POS-03/S133 not the price of when it was sold", send(now(dear)), "1 1 10 ของสมมติ 1 ชิ้น 1 1 1000 1:10|line_total_other total_other")
	s.run(t, "update catalog.shop_product set suspended = true, suspended_reason = 'เหตุสมมติ', updated_at = '2026-01-01Z', created_at = '2026-01-01Z' where product_id = 3 and shop_id = 1")
	equal(t, "POS-03/S133 suspended before", send(now(a.byNumber(3, 4, 1))), "1 1 10 ของสมมติ 1 ชิ้น 1 1 300 1:10|suspended")
	s.run(t, "update catalog.shop_product set suspended = false, suspended_reason = null where product_id = 3; update catalog.shop_product set suspended = true, suspended_reason = 'เหตุสมมติ' where product_id = 1 and shop_id = 1")
	equal(t, "POS-03/S130 the shop does not sell the main one", send(now(a.byNumber(3, 4, 1))), "1 1 10 ของสมมติ 1 ชิ้น 1 1 300 1:10|")

	s.run(t, splitAll)
	equal(t, "POS-03/S135 split", send(now(a.byNumber(3, 4, 2))), "1 3 2 ของสมมติ 1 ชิ้น 1 2 600|short")
	equal(t, "POS-03/S135 those of meanwhile stay", s.rows(t, fmt.Sprintf(eachLine, 2))+"|", strings.TrimSuffix(ofMain, "short"))

	products := func(code string) string {
		return fmt.Sprint(len(strings.Fields(s.found(t, manager, time.Now(), saleapi.ListBillsParams{Barcode: &code}))))
	}
	s.run(t, "insert into catalog.product_barcode (organization_id, product_unit_id, barcode, confirmed_by, confirmed_at) values (1, 1, '2000000000039', 1, now())")
	apart := products("2000000000022") + " " + products("2000000000039")
	s.run(t, intoBox)
	equal(t, "POS-03/S138 the bills of both", apart+", "+products("2000000000022")+" "+products("2000000000039"), "1 6, 7 7")
}

func TestABillOfAMergedProductOnce(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 1, 100, new("2099-12-31"), nil)
	a := fresh(1, "")
	first := body(adds([]NewProduct{a}, a.of(1)))
	s.send(t, 1, event(1), "1", first)
	next := sold(a.byNumber(3, 4, 1))
	next.No = "RX-2569-06-A-000002"
	tx, err := s.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	if _, err := tx.Exec(t.Context(), intoBox); err != nil {
		t.Fatal(err)
	}
	answers := make(chan string, 2)
	for range 2 {
		go func() { answers <- s.send(t, 1, event(2), "2", body(next)) }()
	}
	for n := 0; s.rows(t, "select (count(*) > 0)::text from pg_locks where not granted and database is not distinct from (select oid from pg_database where datname = current_database())") != "true"; n++ {
		if n == 1000 {
			t.Fatal("POS-03/S131 the bill does not wait")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if both := soon.From(t, "one", answers) + soon.From(t, "the other", answers); strings.Count(both, `"recorded"`) != 1 || strings.Count(both, `"same"`) != 1 {
		t.Errorf("POS-03/S131 with the merge: %s", both)
	}
	if again := s.send(t, 1, event(1), "1", first); !strings.Contains(again, `"same"`) {
		t.Errorf("POS-03/S131 sent again: %s", again)
	}
	equal(t, "POS-03/S131 each line is of one of the two, and the stock went once", s.rows(t, fmt.Sprintf(eachLine, 1))+", "+s.rows(t, fmt.Sprintf(eachLine, 2))+"|"+s.rows(t, left)+"|"+s.rows(t, "select count(*) from sale.sale"),
		"1 3 1 ของสมมติ 1 ชิ้น 1 1 300, 1 1 10 ของสมมติ 1 ชิ้น 1 1 300 1:10|1 90|2")
}

func TestAMergedProductIsWhatTheMainOneIs(t *testing.T) {
	s := setup(t)
	s.run(t, classers)
	s.receive(t, 1, 1, 200, new("2099-12-31"), nil)
	a := fresh(1, "")
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a}, a.of(1))))
	s.receive(t, 2, 3, 1, nil, nil)
	whole := asks(300, back(1, 2, 1, sellable))
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.stock.FillBackorder(ctx, tx, stock.Fill{Backorder: 1, Lot: 2, Qty: 1, By: "purchase.goods_receipt_line:2"})
		return err
	}); err != nil {
		t.Fatal(err)
	}

	s.run(t, intoBox) // a dangerous drug
	next := func(n int, b Bill) string {
		b.No, b.SoldAt = fmt.Sprintf("RX-2569-06-A-%06d", n), time.Now().Format(time.RFC3339Nano)
		s.send(t, 1, event(n), fmt.Sprint(n), body(b))
		return s.rows(t, fmt.Sprintf(whys, n))
	}
	drug, byNumber := next(2, sold(set(pieces(1, 10), 1000))), next(3, sold(a.byNumber(3, 4, 1)))
	if byNumber == "" || !strings.Contains(drug, byNumber) {
		t.Errorf("POS-03/S132 as a thing by the number of the product: %q, and the drug itself %q", byNumber, drug)
	}
	if got := next(4, adds([]NewProduct{a}, a.of(1))); !strings.Contains(got, "new_class_differs") {
		t.Errorf("POS-03/S132 as a thing by the number of the till: %q", got)
	}
	if got := next(5, adds([]NewProduct{s.pinned(t, 1, a.as("dangerous", 11, stated))}, a.of(1))); strings.Contains(got, "new_class_differs") {
		t.Errorf("POS-03/S132 as the drug that it is: %q", got)
	}
	less := sold(set(a.byNumber(3, 4, 2), 200))
	if got := next(9, less); !strings.Contains(got, noLess) {
		t.Errorf("POS-03/S132 POS-03/S133 a lower price for what is a drug now: %q", got)
	}
	if got := next(10, off(sold(a.byNumber(3, 4, 2)), 100, 100)); !strings.Contains(got, tooLarge) {
		t.Errorf("POS-03/S132 POS-03/S133 the discount of a bill: %q", got)
	}
	s.run(t, regulated+`; insert into drugref.dosage_form (code, name_th, route, area) values ('tablet', 'สมมติ', 'oral', 'systemic') on conflict do nothing;`+has("ING-00221")+as("tablet", "เม็ด", 0))
	if two, three := next(7, sold(a.byNumber(3, 4, 2))), next(8, sold(a.byNumber(3, 4, 3))); strings.Contains(two, OverLimit) || !strings.Contains(three, OverLimit) {
		t.Errorf("POS-03/S132 20 tablets of the main one are no more than may be, and 30 are: %q, %q", two, three)
	}
	s.run(t, "insert into org.shop_option (shop_id, key, enabled, reason, switched_at, switched_by, updated_by) values (1, 'drug_item_discount', true, 'เหตุสมมติ', now() + interval '1 hour', 1, 1)")
	if got := next(12, less); !strings.Contains(got, TopicChanged) || strings.Contains(got, noLess) {
		t.Errorf("POS-03/S132 nobody knows whether drugs had discounts then: %q", got)
	}
	equal(t, "POS-03/S134 no pharmacist", s.gives(t, till, 1, 1, whole), "needs_pharmacist")
	s.run(t, splitAll)
	equal(t, "POS-03/S135 a thing again", next(6, sold(a.byNumber(3, 4, 1))), "short")
	equal(t, "POS-03/S135 a lower price for a thing", next(11, less), "short")
	if got := s.gives(t, till, 1, 2, whole); !strings.HasPrefix(got, "RF-") {
		t.Errorf("POS-03/S135 anybody: %s", got)
	}
}

func TestReturnsFromADeviceOfAMergedProduct(t *testing.T) {
	s := withClosers(t)
	s.receive(t, 2, 1, 100, new("2099-12-31"), nil)
	a := fresh(1, "")
	s.send(t, 1, "01000000-0000-0000-0000-000000000000", "1", body(adds([]NewProduct{a}, a.of(2))))
	s.run(t, intoBox)
	s.record(t, till, 2, with(sold(a.byNumber(3, 4, 2)), func(b *Bill) { b.No = "RX-2569-06-A-000002" }))
	before := s.rows(t, balances)
	one := func(n int, bill byte) string {
		return s.brings(t, 1, "", took(n, bill, fields{"lines": lines(back(1, 0, 1, unchecked)), "amountSatang": 300, "payments": inWays(300)})) + " " + s.rows(t, last)
	}
	equal(t, "POS-03/S154 one of two", one(3, 2), "ok | 2 10 unchecked 300 | 300 cash 300")
	equal(t, "POS-03/S154 the other", one(4, 2), "ok | 2 10 unchecked 300 | 300 cash 300")
	equal(t, "POS-03/S154 all of it is there again", before+", then "+s.rows(t, balances), "1 sellable 500, 2 sellable 80, then 1 sellable 500, 2 sellable 80, 2 quarantined 20")
	equal(t, "POS-03/S154 nothing is left", one(5, 2), "ok 1:too_many:10 amount_other | | 300 cash 300")
	equal(t, "POS-03/S154 a bill of before", one(6, 1), "ok 1:no_lot:1 | | 300 cash 300")
	huge := s.brings(t, 1, "", took(7, 2, fields{"lines": lines(back(1, 0, 1<<30, unchecked), back(1, 0, 1<<29, unchecked))})) + " " + s.rows(t, last)
	equal(t, "POS-03/S154 more than can be", huge, "ok 1:too_many:2147483647 amount_other | | 1000 cash 1000")
}

func TestTheSetAfterAMerge(t *testing.T) {
	s := setup(t)
	a := fresh(1, "2000000000022")
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a}, a.of(1))))
	old, there := s.set(t, till), s.set(t, branch)
	if strings.Contains(body(old), "replaces") {
		t.Error("POS-03/S128 nothing was merged, and the field is there")
	}
	s.run(t, intoBox)
	check := func(what string, who db.Actor, kept saleapi.SaleSet, want, sent string) {
		t.Helper()
		c := s.changed(t, who, keptOf(kept))
		same(t, what, put(kept, c), s.set(t, who))
		ids, told := []int64{}, ""
		for _, p := range c.Products {
			if ids = append(ids, p.Id); p.Replaces != nil {
				told = body(p.Replaces)
			}
		}
		equal(t, what, fmt.Sprint(ids, c.GoneProducts, told), sent+want)
	}
	const of = `"productId":3,`
	check("POS-03/S128 the till that added it", till, old, `[{"factor":10,`+of+`"tillId":"`+a.ID+`","unitId":2}]`, "[1] [3]")
	check("POS-03/S128 POS-03/S136 another shop of the group", branch, there, `[{"factor":10,`+of+`"unitId":2}]`, "[1] [3]")
	s.run(t, splitAll)
	same(t, "POS-03/S135 split, and the set is the one of before", s.set(t, till), old)
}

func TestWhatThePageOfAMainProductSays(t *testing.T) {
	s := setup(t)
	s.run(t, `drop index org.organization_only_one; insert into org.organization (name) values ('other group'); insert into org.legal_entity (organization_id, name) values (2, 'c'); insert into org.shop (legal_entity_id, name) values (3, 'three');
		insert into org.staff (organization_id, name) values (2, 'สมมติ คนนอก'); insert into org.staff_shop (shop_id, staff_id, role) values (3, 3, 'owner');
		update catalog.product set strength_text = '5 made up' where id = 2; insert into catalog.product (organization_id, trade_name) values (1, 'Made-up C'); insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 3, 'ชิ้น', 1, true)`)
	says := func(who db.Actor, main int64) string {
		t.Helper()
		all, err := s.mergedInto(t.Context(), who, main)
		if err != nil || all == nil { // the page gets a list also when it is empty
			t.Fatal(all, err)
		}
		out := []string{}
		for _, m := range all {
			strength, by := "-", "-"
			if m.StrengthText != nil {
				strength = *m.StrengthText
			}
			if m.MergedBy != nil {
				by = *m.MergedBy
			}
			if at := s.rows(t, fmt.Sprintf("select (created_at = '%s')::text from catalog.product_merge where id = %d", m.MergedAt.Format(time.RFC3339Nano), m.MergeId)); at != "true" {
				t.Errorf("POS-03/S166 merged at %v", m.MergedAt)
			}
			out = append(out, fmt.Sprint(m.MergeId, " ", m.ProductId, " ", m.TradeName, " ", strength, " ", m.Unit, " ", m.Factor, " ", by, " ", m.BillsWithMainSinceMerge, map[bool]string{true: " no drug"}[m.IsNoDrug], map[bool]string{true: " waits"}[m.NeedsPharmacist]))
		}
		return strings.Join(out, ", ")
	}
	other := func(qty int32) Line {
		l := pieces(1, qty)
		l.Product, l.Unit, l.UnitName = 3, 4, "ชิ้น"
		return l
	}
	merge := func(product, unit, by int) {
		s.run(t, fmt.Sprintf("insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) select 1, %d, 1, id, factor, %d from catalog.product_unit where id = %d", product, by, unit))
	}

	s.record(t, till, 1, bill(1, pieces(1, 1)))
	equal(t, "POS-03/S166 nothing", says(till, 1), "")
	merge(2, 2, 1)
	equal(t, "POS-03/S166 no bill since", says(till, 1), "1 2 Made-up B 5 made up กล่อง 10 สมมติ เจ้าของ 0 no drug")
	s.record(t, till, 2, bill(2, pieces(2, 1)))
	s.record(t, till, 3, bill(3, pieces(1, 1), pieces(1, 2))) // once
	s.record(t, till, 4, bill(4, other(1)))                   // another product
	s.record(t, till, 5, with(bill(5, pieces(1, 1)), func(b *Bill) { b.SoldAt = time.Now().AddDate(0, 0, -1).Format(time.RFC3339) }))
	s.record(t, branch, 1, bill(1, pieces(1, 1)))
	merge(3, 1, 2)
	s.record(t, till, 6, bill(6, other(1)))
	equal(t, "POS-03/S166 every bill with the main one that came since, of each merge", says(till, 1), "1 2 Made-up B 5 made up กล่อง 10 สมมติ เจ้าของ 4 no drug, 2 3 Made-up C - เม็ด 1 - 1 waits")
	equal(t, "POS-03/S166 in the other shop", says(branch, 1), "1 2 Made-up B 5 made up กล่อง 10 - 1 no drug, 2 3 Made-up C - เม็ด 1 สมมติ บริษัทอื่น 0 waits")
	equal(t, "POS-03/S166 not on the page of a merged one, or of another group", says(till, 2)+says(db.Actor{Shop: 3, Staff: 3}, 1), "")
	s.run(t, splitAll)
	equal(t, "POS-03/S166 split", says(till, 1), "")
}
