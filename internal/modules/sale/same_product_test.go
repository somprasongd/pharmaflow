package sale

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const (
	// Made up, after classers: a barcode of product 2, which is no drug, and unit 4, a pack of 6 of it. 14 may do all here, 15 all but give a class, 3 may not edit products, and 7 edits products and sees no bills.
	taken = classers + `; insert into catalog.product_barcode (organization_id, product_unit_id, barcode, created_by) values (1, 3, '2000000000039', 1);
		insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 2, 'แพ็ค', 6, false);
		insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) values (1, 4, 'retail', 1, 5000, '2026-01-01Z', '2026-01-01Z', 1), (1, 2, 'retail', 1, 1000, '2026-12-01Z', '2026-12-01Z', 1);
		insert into org.staff_permission (shop_id, staff_id, permission, allowed, updated_at) values (1, 7, 'edit-products', true, '2026-01-01Z'), (1, 7, 'sell', false, '2026-01-01Z'), (1, 7, 'view-sales-report', false, '2026-01-01Z')`

	ofMerges = "select concat_ws(' ', t.from_device, t.name, t.made_for, m.into_id, m.into_unit_id, m.factor, m.created_by) from catalog.till_product t left join catalog.product_merge m on m.product_id = t.product_id and m.undone_at is null order by t.id"
	ofTraces = "select concat_ws(' ', entity, staff_id, count(*)) from platform.audit_log where action = '" + lineMerged + "' group by entity, staff_id order by entity"
	ofQueue  = "select (select string_agg(concat_ws(' ', c.sale_id, c.line_id, c.why), ',' order by c.id) from sale.sale_check c) || '|' || (select string_agg(l::text, ',' order by l.id) from sale.sale_line l) || '|' || coalesce((select string_agg(o::text, ',' order by o.id) from stock.backorder o), '') || '|' || (select count(*) from stock.stock_movement)"
)

// by is somebody of shop 1 at the device that sent none of the first bills.
func by(staff int64) db.Actor { return db.Actor{Shop: 1, Staff: staff, Device: 2} }

// sameAs says that a line of a bill is the same as a main product, as that is now unless it says another version.
func (s shop) sameAs(t *testing.T, who db.Actor, bill int64, line int32, in saleapi.BillLineMerge) (out string) {
	t.Helper()
	if in.IntoVersion == 0 {
		if _, err := fmt.Sscan(s.rows(t, fmt.Sprintf("select coalesce(max(version), 1)::text from catalog.product where id = %d", in.IntoId)), &in.IntoVersion); err != nil {
			t.Fatal(err)
		}
	}
	if err := dbtest.Within(t, "the merge of a line", func(ctx context.Context) error {
		isNowDrug, shops, err := s.mergeLine(ctx, who, bill, line, in)
		out = fmt.Sprint("done ", isNowDrug)
		if p, isProblem := errors.AsType[*problem.Problem](err); isProblem {
			out, err = strings.TrimSuffix(fmt.Sprint(p.Code, " ", shops), " []"), nil
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// told is what the page of a bill says of the product that a device added on a line.
func (s shop) toldOfLine(t *testing.T, who viewer, bill int64, line int) string {
	t.Helper()
	if check := s.details(t, who, bill).Lines[line-1].Check; check != nil {
		return body(check.AddedProduct)
	}
	return "nothing"
}

// next sends one more bill of a device, and gives its first line and why people look at it.
func (s shop) next(t *testing.T, device int64, n int, p NewProduct) string {
	t.Helper()
	b := adds([]NewProduct{p}, p.of(2))
	b.No = fmt.Sprintf("RX-2569-06-%s-%06d", map[int64]string{1: "A", 2: "B"}[device], n)
	s.send(t, device, event(n), fmt.Sprint(n), body(b))
	return s.rows(t, fmt.Sprintf(eachLine, n)) + "|" + s.rows(t, fmt.Sprintf(whys, n))
}

func isOf(main, unit int64) saleapi.BillLineMerge {
	return saleapi.BillLineMerge{IntoId: main, UnitId: unit}
}

func TestALineIsTheSameAsAProduct(t *testing.T) {
	s := setup(t)
	s.run(t, taken)
	s.receive(t, 1, 2, 500, new("2099-12-31"), nil)
	a := fresh(1, "2000000000039")
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a}, soaps(1, 1000), a.of(2))))
	queue := s.rows(t, ofQueue)
	equal(t, "POS-03/S183 it can", s.toldOfLine(t, manager, 1, 2)+s.toldOfLine(t, manager, 1, 1), `{"canMerge":true,"nextWhys":[]}null`)
	equal(t, "POS-03/S173", s.sameAs(t, by(14), 1, 2, isOf(2, 4)), "done false")
	line := s.rows(t, "select max(id)::text from sale.sale_line")
	merged, traces := "1 ของสมมติ 1 sale.sale_line:"+line+" 2 4 6 14", s.rows(t, ofTraces)
	equal(t, "POS-03/S173 as the bill says, of its device", s.rows(t, ofTill)+"|"+s.rows(t, ofMerges), "1 ของสมมติ 1 ชิ้น 1 300 - 1 2026-06-01 02:59|"+merged)
	equal(t, "POS-03/S173 the barcode stays", s.rows(t, "select string_agg(product_unit_id::text, ' ') from catalog.product_barcode where removed_at is null"), "3")
	equal(t, "POS-03/S173 in the trace", traces, "catalog.product 14 1, catalog.product_merge 14 1, catalog.product_price 14 1, catalog.product_unit 14 1, catalog.shop_product 14 1, catalog.till_product 14 1")
	equal(t, "POS-03/S173 the line in the trace", s.rows(t, "select after ->> 'made_for' from platform.audit_log where action = '"+lineMerged+"' and entity = 'catalog.till_product'"), "sale.sale_line:"+line)

	equal(t, "POS-03/S180 again", s.sameAs(t, by(1), 1, 2, isOf(2, 4)), "done false")
	equal(t, "POS-03/S180 into another", s.sameAs(t, by(14), 1, 2, isOf(1, 2))+", "+s.sameAs(t, by(14), 1, 2, isOf(2, 3)), "merged, merged")
	equal(t, "POS-03/S180 once", s.rows(t, ofMerges)+"|"+s.rows(t, ofTraces), merged+"|"+traces)
	equal(t, "POS-03/S179 the bill, its reasons and the stock", s.rows(t, ofQueue), queue)
	own := s.rows(t, "select product_id::text from catalog.till_product")
	equal(t, "POS-03/S183 done", s.toldOfLine(t, manager, 1, 2), `{"canMerge":false,"mergedInto":{"factor":6,"productId":2,"tradeName":"Made-up B","unitName":"แพ็ค"},"nextWhys":[],"productId":`+own+`}`)
	equal(t, "POS-03/S183 who may not open the queue", s.toldOfLine(t, viewer{Actor: till}, 1, 2), "nothing")

	equal(t, "POS-03/S176 sold before", s.next(t, 1, 2, a), "1 2 12 ของสมมติ 1 ชิ้น 1 2 600 1:12|")
	other := a
	other.Satang = new(int64(700))
	if got := s.next(t, 1, 3, other); !strings.HasPrefix(got, "1 2 12 ") || !strings.Contains(got, "new_product_differs") {
		t.Errorf("POS-03/S176 another price waits: %s", got)
	}
	replaces := func(who db.Actor) string {
		all := s.set(t, who).Products
		return body(all[slices.IndexFunc(all, func(p saleapi.ProductInSet) bool { return p.Id == 2 })].Replaces)
	}
	equal(t, "POS-03/S177 the till that added it", replaces(till), `[{"factor":6,"productId":`+own+`,"tillId":"`+a.ID+`","unitId":4}]`)
	equal(t, "POS-03/S177 another", replaces(second), `[{"factor":6,"productId":`+own+`,"unitId":4}]`)

	s.run(t, splitAll)
	equal(t, "POS-03/S183 it is there by itself", s.toldOfLine(t, manager, 1, 2), `{"canMerge":false,"nextWhys":[],"productId":`+own+`}`)
	equal(t, "POS-03/S182 so merge it on its page", s.sameAs(t, by(14), 1, 2, isOf(2, 4)), "product_exists")
}

func TestWhoMaySayWhatALineIs(t *testing.T) {
	s := setup(t)
	s.run(t, taken+"; update org.staff set sales_scope = 'own' where id = 13; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 13, 'edit-products', true)")
	a, drug := fresh(1, "2000000000039"), fresh(2, "2000000000039").as("dangerous", 11, stated)
	s.send(t, 1, event(1), "1", body(with(adds([]NewProduct{a}, a.of(1)), func(b *Bill) { b.Seller = new(int64(1)) })))
	s.send(t, 1, event(2), "2", body(with(adds([]NewProduct{drug}, drug.of(1)), func(b *Bill) { b.No = "RX-2569-06-A-000002" })))
	before := s.rows(t, "select count(*) from catalog.product")
	for what, one := range map[string][2]string{
		"S174 may not edit products":      {s.sameAs(t, by(3), 1, 1, isOf(2, 3)), "forbidden"},
		"S174 sees no bills":              {s.sameAs(t, by(7), 1, 1, isOf(2, 3)), "forbidden"},
		"S174 only their own":             {s.sameAs(t, by(13), 1, 1, isOf(2, 3)), "not_found"},
		"S174 the bill of another shop":   {s.sameAs(t, db.Actor{Shop: 2, Staff: 2}, 1, 1, isOf(2, 3)), "not_found"},
		"S174 no such bill":               {s.sameAs(t, by(14), 9, 1, isOf(2, 3)), "not_found"},
		"S175 a drug, and the main none":  {s.sameAs(t, by(15), 2, 1, isOf(2, 3)), "pharmacist_only"},
		"S175 a drug that nobody checked": {s.sameAs(t, by(15), 2, 1, isOf(1, 2)), "pharmacist_only"},
	} {
		equal(t, "POS-03/"+what, one[0], one[1])
	}
	equal(t, "POS-03/S174 POS-03/S175 nothing is left", s.rows(t, "select count(*) from catalog.product")+s.rows(t, ofTraces), before)

	equal(t, "POS-03/S175 who may give a class", s.sameAs(t, by(11), 2, 1, isOf(1, 2)), "done false")
	const own, unproven = `"mergedInto":{"factor":10,"productId":1,"tradeName":"Made-up A","unitName":"กล่อง"},`, `["new_class_no_right","new_class_unproven"]`
	says := func(id, whys string) string {
		return `{"canMerge":false,` + own + `"nextWhys":` + whys + `,"productId":` + id + `}`
	}
	first := s.rows(t, "select max(product_id)::text from catalog.till_product")
	equal(t, "POS-03/S183 nobody has confirmed either", s.toldOfLine(t, manager, 2, 1), says(first, unproven))
	if got := s.next(t, 1, 3, drug); !strings.HasPrefix(got, "1 1 20 ") || !strings.Contains(got, NewClassUnproven) || strings.Contains(got, NewClassDiffers) {
		t.Errorf("POS-03/S183 POS-03/S176 the next bill: %s", got)
	}
	s.run(t, "update catalog.product set checked_by = 11, checked_at = now() where id = 1")
	equal(t, "POS-03/S183 a pharmacist has", s.toldOfLine(t, manager, 2, 1), says(first, "[]"))
	if got := s.next(t, 1, 4, drug); !strings.HasPrefix(got, "1 1 20 ") || strings.Contains(got, "new_") {
		t.Errorf("POS-03/S176 the next bill, as somebody has confirmed the main one: %s", got)
	}

	equal(t, "POS-03/S175 a thing that is a drug", s.sameAs(t, by(15), 1, 1, isOf(1, 2)), "done true")
	equal(t, "POS-03/S183 the till sells it as a thing", s.toldOfLine(t, manager, 1, 1), says(s.rows(t, "select max(product_id)::text from catalog.till_product"), `["new_class_differs"]`))
	if got := s.next(t, 1, 5, a); !strings.HasPrefix(got, "1 1 20 ") || !strings.Contains(got, NewClassDiffers) {
		t.Errorf("POS-03/S176 the next bill as a thing: %s", got)
	}
	same := fresh(6, "2000000000039").as("dangerous", 11, stated)
	s.next(t, 1, 6, same)
	equal(t, "POS-03/S175 the same class, which a pharmacist confirmed", s.sameAs(t, by(15), 6, 1, isOf(1, 2)), "done false")
}

func TestTheBarcodeOfAnotherDrug(t *testing.T) {
	s := setup(t)
	s.run(t, taken+"; insert into catalog.product_barcode (organization_id, product_unit_id, barcode, created_by) values (1, 1, '2000000000046', 1)")
	a, b := fresh(1, "2000000000046"), fresh(2, "2000000000046")
	s.next(t, 1, 1, a)
	s.next(t, 1, 2, b)
	ofDrug := func(bill int64) string {
		its := s.details(t, manager, bill).Lines[0].Check
		return fmt.Sprint(its.AddedProduct != nil && its.AddedProduct.IsBarcodeOfDrug, " ", body(its.BarcodeOfDrug))
	}
	equal(t, "POS-03/S236 before it is merged", ofDrug(1), "true null")
	equal(t, "POS-03/S230 who may not give a class", s.sameAs(t, by(15), 1, 1, isOf(2, 3)), "pharmacist_only")
	if got := s.next(t, 1, 3, a); !strings.Contains(got, NewBarcodeOfDrug) {
		t.Errorf("POS-03/S230 the next bill: %s", got)
	}
	equal(t, "POS-03/S230 into what has the barcode", s.sameAs(t, by(15), 2, 1, isOf(1, 2)), "done true")
	equal(t, "POS-03/S230 who may, and who may split them", s.sameAs(t, by(11), 1, 1, isOf(2, 3))+" "+s.rows(t, "select string_agg(into_id || ' ' || needs_classifier, ', ' order by into_id) from catalog.product_merge"), "done false 1 false, 2 true")
	if got := s.next(t, 1, 4, a); !strings.HasPrefix(got, "1 2 ") || strings.Contains(got, "new_") {
		t.Errorf("POS-03/S230 the next bill once somebody has: %s", got)
	}
	s.run(t, splitAll)
	for i, p := range []NewProduct{a, b} { // of the drug, and of another thing
		said := s.details(t, manager, int64(i+1)).Lines[0].Check.AddedProduct.NextWhys
		if got := s.next(t, 1, i+5, p); !strings.HasPrefix(got, "1 ") || !strings.Contains(got, NewBarcodeOfDrug) || fmt.Sprint(said) != "["+NewBarcodeOfDrug+"]" {
			t.Errorf("POS-03/S235 split again: %s, and the page says %v", got, said)
		}
		equal(t, "POS-03/S236 the bill names the drug", ofDrug(int64(i+5)), `false "Made-up A"`)
	}
	var own, unit int64
	if _, err := fmt.Sscan(s.rows(t, "select product_id || ' ' || u.id from catalog.till_product t join catalog.product_unit u using (product_id) where t.name = '"+b.Name+"'"), &own, &unit); err != nil {
		t.Fatal(err)
	}
	byNumber := func(device int64, n int) string { // a bill of a till that has the product in its set
		l := b.of(2)
		l.NewProduct, l.Product, l.Unit = "", own, unit
		all := s.set(t, map[int64]db.Actor{1: till, 2: second}[device]).Products
		s.send(t, device, event(n), fmt.Sprint(n), body(with(sold(l), func(b *Bill) { b.No = fmt.Sprintf("RX-2569-06-%s-%06d", map[int64]string{1: "A", 2: "B"}[device], n) })))
		return fmt.Sprint(all[slices.IndexFunc(all, func(p saleapi.ProductInSet) bool { return p.Id == own })].CannotSellBecause, " ", strings.Contains(s.rows(t, fmt.Sprintf(whys, n)), "not_confirmed"))
	}
	const saved = "update catalog.product set updated_at = '2026-01-01Z'" // before those bills, or they say only that it changed since
	s.run(t, saved)
	equal(t, "POS-03/S236 by its number, of both tills", byNumber(1, 7)+", "+byNumber(2, 8), "[not_confirmed] true, [not_confirmed] true")
	s.run(t, fmt.Sprintf("update catalog.product set needs_pharmacist = false, checked_by = 11, checked_at = now() where id = %d; "+saved, own))
	equal(t, "POS-03/S236 a pharmacist confirmed it", byNumber(1, 9)+", "+byNumber(2, 10), "[] false, [] false")
	if got := s.next(t, 1, 11, b); strings.Contains(got, NewBarcodeOfDrug) || strings.Contains(got, "not_confirmed") {
		t.Errorf("POS-03/S236 as the till added it: %s", got)
	}
}

func TestWhyTheNextBillWaits(t *testing.T) {
	s := setup(t)
	s.run(t, taken+"; update catalog.product set checked_by = null, checked_at = null where id = 2") // nobody has to confirm what is no drug
	drug := fresh(1, "2000000000039").as("dangerous", 11, stated)
	thing, dear, renamed, n := drug, drug, drug, 4
	thing.Drug, dear.Satang, renamed.Name = nil, new(int64(700)), "ของสมมติ ชื่ออื่น"
	all := []NewProduct{drug, thing, dear, renamed}
	for i, p := range all {
		s.next(t, 1, i+1, p)
	}
	// is compares what the page of each of those bills says with what one more like it gets.
	is := func(what string, want ...string) {
		t.Helper()
		for i, p := range all {
			said := s.details(t, manager, int64(i+1)).Lines[0].Check.AddedProduct
			n++
			_, got, _ := strings.Cut(s.next(t, 1, n, p), "|")
			for _, why := range []string{NewClassUnproven, NewClassDiffers, NewProductDiffers} {
				if is := strings.Contains(want[i], why); strings.Contains(got, why) != is || slices.Contains(said.NextWhys, why) != is {
					t.Errorf("%s: bill %d says %v, and the next one gets %s, not %s", what, i+1, said.NextWhys, got, want[i])
				}
			}
		}
	}
	const unproven, class, other = NewClassUnproven + " ", NewClassDiffers + " ", NewProductDiffers + " "
	equal(t, "POS-03/S231 who may give a class", s.sameAs(t, by(11), 1, 1, isOf(2, 3)), "done false")
	is("POS-03/S231 POS-03/S233 it is no drug", "", class, other, other)
	s.run(t, "update catalog.product set needs_pharmacist = true where id = 2")
	is("POS-03/S231 the main one may be a drug", unproven, class, unproven+other, unproven+other)
	s.run(t, "update catalog.product set needs_pharmacist = false where id = 2; "+splitAll)
	is("POS-03/S231 split", unproven, class, unproven+other, unproven+other)
	s.run(t, "update catalog.product set legal_class = 'special', needs_pharmacist = false, checked_by = 11, checked_at = now() where id = (select product_id from catalog.till_product)")
	is("POS-03/S233 confirmed as another class", class, class, class+other, class+other)
}

func TestWhatALineMakes(t *testing.T) {
	s := setup(t)
	s.run(t, taken)
	a, both := fresh(1, "2000000000039"), fresh(2, "2000000000039")
	name, unit, price, two, own := a.of(1), a.of(1), a.of(2), both.of(1), both.of(1)
	name.Name, unit.UnitName, price.Normal = "ของสมมติ อีกชื่อ", "ลังใหญ่", new(int64(100))
	two.Product, two.Unit, own.Unit = 2, 3, 3
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a, both}, a.of(2), name, unit, price, two, own)))
	const plain, other = `{"canMerge":true,"nextWhys":[]}`, `{"canMerge":true,"makesOther":{"priceSatang":300,"tradeName":"ของสมมติ 1","unitName":"ชิ้น 1"},"nextWhys":[]}`
	for i, want := range []string{plain, other, other, other} {
		equal(t, fmt.Sprint("POS-03/S234 line ", i+1), s.toldOfLine(t, manager, 1, i+1), want)
	}
	for _, line := range []int32{5, 6} {
		equal(t, "POS-03/S232 it says two", s.toldOfLine(t, manager, 1, int(line))+" "+s.sameAs(t, by(14), 1, line, isOf(2, 3)), "null not_added")
	}
}

func TestTheSameBarcodeOnTwoDevices(t *testing.T) {
	s := setup(t)
	s.run(t, taken)
	a, b := fresh(1, "2000000000039"), fresh(1, "2000000000039")
	b.Name = "ของสมมติ อีกเครื่อง"
	s.next(t, 1, 1, a)
	s.next(t, 2, 2, b)
	equal(t, "POS-03/S178 the first", s.sameAs(t, by(14), 1, 1, isOf(2, 4)), "done false")
	if got := s.next(t, 2, 3, b); !strings.Contains(got, NewBarcodeTaken) {
		t.Errorf("POS-03/S178 the other one still waits: %s", got)
	}
	equal(t, "POS-03/S178 and can", s.toldOfLine(t, manager, 2, 1), `{"canMerge":true,"nextWhys":[]}`)
	s.run(t, "update catalog.product_barcode set removed_at = now(), removed_by = 1") // so the product could have it now
	equal(t, "POS-03/S178 the other", s.sameAs(t, by(14), 2, 1, isOf(2, 3)), "done false")
	equal(t, "POS-03/S173 no barcode for either", s.rows(t, "select count(*) from catalog.product_barcode where removed_at is null"), "0")
	of := "select ' sale.sale_line:' || min(l.id) from sale.sale_line l join sale.sale s on s.id = l.sale_id where right(s.event_id::text, 2)::int = "
	equal(t, "POS-03/S178 each its own", s.rows(t, ofMerges), "1 ของสมมติ 1"+s.rows(t, of+"1")+" 2 4 6 14, 2 ของสมมติ อีกเครื่อง"+s.rows(t, of+"2")+" 2 3 1 14")
	if got := s.next(t, 1, 4, a) + s.next(t, 2, 5, b); strings.Contains(got, "new_") {
		t.Errorf("POS-03/S178 the next bills of both: %s", got)
	}
}

func TestTwoPeopleAndABillAtOnce(t *testing.T) {
	s := setup(t)
	s.run(t, taken)
	a := fresh(1, "2000000000039")
	s.next(t, 1, 1, a)
	free := fresh(1, "") // it needs no barcode, so the bill alone would make it too
	answers := make(chan string, 3)
	tx, err := s.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	_, err = tx.Exec(t.Context(), "lock table catalog.till_product in access exclusive mode")
	for _, staff := range []int64{1, 14} {
		go func() { answers <- s.sameAs(t, by(staff), 1, 1, isOf(2, 4)) }()
	}
	go func() { answers <- s.next(t, 1, 2, free) }()
	if err := errors.Join(err, s.waits(t, 3), tx.Commit(t.Context())); err != nil {
		t.Fatal("POS-03/S180 ", err)
	}
	all := soon.From(t, "one", answers) + soon.From(t, "another", answers) + soon.From(t, "the last", answers)
	want := "1 11" // else the bill came first, and it is there by itself
	if strings.Count(all, "product_exists") == 2 {
		want = "1 00"
	} else if strings.Count(all, "done false") != 2 {
		t.Errorf("POS-03/S180 at once: %s", all)
	}
	equal(t, "POS-03/S180 one product and one merge", s.rows(t, "select concat((select count(*) from catalog.till_product), ' ', (select count(*) from catalog.product_merge), (select count(*) from platform.audit_log where action = '"+lineMerged+"' and entity = 'catalog.product_merge'))"), want)
}

func TestWhatStopsALine(t *testing.T) {
	s := setup(t)
	s.run(t, taken+`; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 2, 'ลัง', 60, false)`)
	a, unknown := fresh(1, "2000000000039"), soaps(1, 1000)
	unknown.Product = 99
	bad := []NewProduct{fresh(2, ""), fresh(3, ""), fresh(4, ""), fresh(5, "").as("nope", 11, stated)}
	bad[0].Name, bad[1].Unit, bad[2].Satang = " ", strings.Repeat("ก", 51), new(int64(0))
	s.send(t, 1, event(1), "1", body(adds(append([]NewProduct{a}, bad...), a.of(1), soaps(1, 1000), unknown, bad[0].of(1), bad[1].of(1), bad[2].of(1), bad[3].of(1))))
	const all = "select (select count(*) from catalog.product) || ' ' || (select count(*) from catalog.product_unit) || ' ' || (select count(*) from platform.audit_log)"
	before := s.rows(t, all)
	for what, one := range map[string][2]string{
		"S181 not of the group":              {s.sameAs(t, by(14), 1, 1, isOf(99, 3)), "not_found"},
		"S181 a unit of another":             {s.sameAs(t, by(14), 1, 1, isOf(2, 1)), "unit_not_found"},
		"S181 no price":                      {s.sameAs(t, by(14), 1, 1, isOf(2, 5)), "main_not_ready [1]"},
		"S181 somebody changed it":           {s.sameAs(t, by(14), 1, 1, saleapi.BillLineMerge{IntoId: 2, UnitId: 4, IntoVersion: 99}), "changed"},
		"S182 it has a product":              {s.sameAs(t, by(14), 1, 2, isOf(2, 4)), "line_has_product"},
		"S182 no device added it":            {s.sameAs(t, by(14), 1, 3, isOf(2, 4)), "not_added"},
		"S182 no line 0":                     {s.sameAs(t, by(14), 1, 0, isOf(2, 4)), "line_not_found"},
		"S182 no line 8":                     {s.sameAs(t, by(14), 1, 8, isOf(2, 4)), "line_not_found"},
		"S182 without a name":                {s.sameAs(t, by(14), 1, 4, isOf(2, 4)), "cannot_be_made"},
		"S182 a unit that is too long":       {s.sameAs(t, by(14), 1, 5, isOf(2, 4)), "cannot_be_made"},
		"S182 without a price":               {s.sameAs(t, by(14), 1, 6, isOf(2, 4)), "cannot_be_made"},
		"S182 a class that there is not one": {s.sameAs(t, by(14), 1, 7, isOf(2, 4)), "cannot_be_made"},
	} {
		equal(t, "POS-03/"+what, one[0], one[1])
	}
	equal(t, "POS-03/S183 none of those can", s.toldOfLine(t, manager, 1, 4)+s.toldOfLine(t, manager, 1, 5)+s.toldOfLine(t, manager, 1, 6)+s.toldOfLine(t, manager, 1, 7), strings.Repeat(`{"canMerge":false,"nextWhys":[]}`, 4))
	equal(t, "POS-03/S183 no device added it", s.toldOfLine(t, manager, 1, 3), "null")
	s.run(t, "alter table sale.sale disable trigger keep; update sale.sale set content = '[]'")
	equal(t, "POS-03/S182 nobody can read the bill", s.sameAs(t, by(14), 1, 1, isOf(2, 4)), "bill_unreadable")
	equal(t, "POS-03/S181 POS-03/S182 nothing is left", s.rows(t, all), before)
}

func TestAProductOfAnotherDeviceByHand(t *testing.T) {
	s := setup(t)
	for _, one := range []struct{ what, device, line, product, want string }{
		{"no line", "2", "null", "1", "till_product_its_device"},
		{"a line that is none", "2", "'sale.sale_line:0'", "1", "till_product_made_for_check"},
		{"a line", "2", "'sale.sale_line:7'", "1", ""},
		{"its own device", "1", "null", "2", ""},
	} {
		err := dbtest.Exec(t, s.pool, `select set_config('pf.shop_id', '1', true), set_config('pf.device_id', '1', true), set_config('pf.organization_id', '1', true), set_config('pf.legal_entity_id', '1', true), set_config('pf.staff_id', '1', true), set_config('pf.action', 'made.up', true);
			insert into catalog.till_product (organization_id, from_shop, from_device, made_for, product_id, till_id, name, unit_name, price_satang) values (1, 1, `+one.device+", "+one.line+", "+one.product+", gen_random_uuid(), 'ของสมมติ', 'ชิ้น', 100)")
		if db.Violated(err) != one.want || err != nil && one.want == "" {
			t.Errorf("POS-03/S184 %s: %v", one.what, err)
		}
	}
}
