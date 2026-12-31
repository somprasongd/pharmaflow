package sale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

func tillID(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", 100+n) }

// fresh is number n of the made-up products that somebody added while they sold: 3 baht for 1, and 1 baht more for each after it. barcode: empty for none.
func fresh(n int, barcode string) NewProduct {
	p := NewProduct{ID: tillID(n), Name: fmt.Sprintf("ของสมมติ %d", n), Unit: fmt.Sprintf("ชิ้น %d", n), Satang: new(int64(200 + 100*n)), By: new(int64(1)), At: new("2026-06-01T09:59:00+07:00")}
	if barcode != "" {
		p.Barcode = &barcode
	}
	return p
}

// of is a line with so many of it.
func (p NewProduct) of(qty int32) Line {
	total := int64(qty) * amount(p.Satang)
	return Line{Name: p.Name, UnitName: p.Unit, Factor: 1, Qty: qty, From: catalog.FromRetail, Normal: &total, Total: &total, NewProduct: p.ID}
}

// adds is a bill of June 2026, from before the server knew any of these.
func adds(products []NewProduct, lines ...Line) Bill {
	return with(sold(lines...), func(b *Bill) { b.NewProducts = products })
}

// These say of each line its product, what it lacks and why people look at it, and of each product from a till all that came with it.
const (
	ofLines = `select concat_ws(' ', right(s.event_id::text, 2)::int || '/' || l.position, coalesce((select t.name from catalog.till_product t where t.product_id = l.product_id), l.product_id::text, '-'), (select sum(o.qty) from stock.backorder o where o.ref = 'sale.sale_line:' || l.id),
		(select string_agg(c.why, ' ' order by c.why) from sale.sale_check c where c.line_id = l.id and c.why not in ('short', 'lot_received_since', 'drug_rules_unchecked', 'history_unchecked', 'limit_unchecked', 'prescription_unchecked'))) from sale.sale_line l join sale.sale s on s.shop_id = l.shop_id and s.id = l.sale_id order by s.id, l.position`
	ofTill  = `select concat_ws(' ', t.from_device, t.name, t.unit_name, t.price_satang, coalesce(b.barcode, '-'), coalesce(t.said_by::text, '?'), coalesce(to_char(t.said_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI'), '?')) from catalog.till_product t left join catalog.product_barcode b on b.id = t.barcode_id order by t.from_device, t.till_id`
	ofWhole = "select coalesce(string_agg(right(s.event_id::text, 2)::int || ' ' || c.why, ', ' order by s.id, c.why), '') from sale.sale_check c join sale.sale s on s.shop_id = c.shop_id and s.id = c.sale_id where c.line_id is null and c.why not like 'seller%' and c.why not like 'sold%' and c.why not like 'duty%'"
)

func TestABillWithNewProducts(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 9, new("2099-12-31"), nil)
	a, b, c := fresh(1, "2000000000022"), fresh(2, ""), fresh(3, "2000000000039")
	bill := func(no int, b Bill) string { b.No = fmt.Sprintf("RX-2569-06-A-%06d", no); return body(b) }
	first := bill(1, adds([]NewProduct{b, a}, a.of(2), soaps(1, 1000), b.of(3), a.of(1)))
	answer := s.send(t, 1, event(1), "1", first)
	const lines, made = "1/1 ของสมมติ 1 2, 1/2 2, 1/3 ของสมมติ 2 3, 1/4 ของสมมติ 1 1", "1 ของสมมติ 1 ชิ้น 1 300 2000000000022 1 2026-06-01 02:59, 1 ของสมมติ 2 ชิ้น 2 400 - 1 2026-06-01 02:59"
	equal(t, "POS-03/S15 POS-03/S17 each line has its own product, and nothing of the price is said", s.rows(t, ofLines), lines)
	equal(t, "POS-03/S15 as the till said", s.rows(t, ofTill)+"|"+s.rows(t, ofWhole), made+"|")
	equal(t, "POS-03/S15 in the trace", s.rows(t, "select distinct entity from platform.audit_log where action = '"+productsAdded+"' order by entity"), "catalog.product, catalog.product_barcode, catalog.product_price, catalog.product_unit, catalog.shop_product, catalog.till_product")
	equal(t, "BIL-01/S261 for the owner", s.rows(t, fmt.Sprintf(listed, 1)), "new_product:3:1:400 new_product:1:1:300 ")

	again := strings.Replace(answer, "recorded", "same", 1)
	equal(t, "POS-03/S16 sent again", s.send(t, 1, event(1), "1", first), again)
	next := bill(2, adds([]NewProduct{a, c}, c.of(1), a.of(5)))
	s.send(t, 1, event(2), "2", next)
	s.send(t, 2, event(3), "1", body(adds([]NewProduct{b}, b.of(1)))) // the same number of another device is another product
	equal(t, "POS-03/S16 POS-03/S19 one product for all bills of a device", s.rows(t, ofLines), lines+", 2/1 ของสมมติ 3 1, 2/2 ของสมมติ 1 5, 3/1 ของสมมติ 2 1")
	equal(t, "POS-03/S16 and no more", s.rows(t, ofTill), made+", 1 ของสมมติ 3 ชิ้น 3 500 2000000000039 1 2026-06-01 02:59, 2 ของสมมติ 2 ชิ้น 2 400 - 1 2026-06-01 02:59")
	equal(t, "POS-03/S16 the lines name different ones", s.rows(t, "select count(distinct product_id) from sale.sale_line where product_id > 2"), "4")
	equal(t, "BIL-01/S261 only of the bill that made it", s.rows(t, strings.Replace(listed, "r.sale_id = %d", "r.sale_id = (select id from sale.sale where bill_no like '%2')", 1)), "new_product:1:1:500 ")

	s.run(t, "update catalog.product set trade_name = 'แก้แล้ว', updated_at = clock_timestamp() where id = (select product_id from catalog.till_product where name = 'ของสมมติ 3')")
	s.send(t, 1, event(4), "3", bill(4, adds([]NewProduct{c}, c.of(1))))
	equal(t, "POS-03/S17 somebody changed it since", s.rows(t, "select string_agg(why, ' ' order by why) from sale.sale_check c join sale.sale_line l on l.id = c.line_id where l.sale_id = (select id from sale.sale where bill_no like '%4') and why <> 'short'"), ProductChanged)
}

func TestNewProductsAtOnce(t *testing.T) {
	s := setup(t)
	const x, y = "2000000000046", "2000000000053"
	answers := make(chan string, 6)
	go func() {
		answers <- s.send(t, 1, event(1), "1", body(adds([]NewProduct{fresh(1, x), fresh(2, y)}, fresh(1, x).of(1), fresh(2, y).of(1))))
	}()
	go func() {
		answers <- s.send(t, 1, event(1), "1", body(adds([]NewProduct{fresh(1, x), fresh(2, y)}, fresh(1, x).of(1), fresh(2, y).of(1))))
	}()
	go func() {
		answers <- s.send(t, 1, event(2), "2", body(adds([]NewProduct{fresh(2, y), fresh(1, x)}, fresh(2, y).of(1), fresh(1, x).of(1))))
	}()
	go func() {
		answers <- s.send(t, 2, event(3), "1", body(adds([]NewProduct{fresh(1, y), fresh(2, x)}, fresh(1, y).of(1), fresh(2, x).of(1))))
	}()
	results := []string{}
	for range 4 {
		var one Sent
		if err := json.Unmarshal([]byte(soon.From(t, "a bill", answers)), &one); err != nil {
			t.Fatal(err)
		}
		results = append(results, one.Result)
	}
	slices.Sort(results)
	equal(t, "POS-03/S16 POS-03/S19 at once", strings.Join(results, " "), "recorded recorded recorded same")
	equal(t, "POS-03/S19 each barcode has one product, all of one device", s.rows(t, "select count(*) || ' ' || count(distinct from_device) || ' ' || count(distinct barcode_id) from catalog.till_product")+"|"+s.rows(t, "select count(*) from catalog.product"), "2 1 2|4")
	lost := s.rows(t, "select count(*) from sale.sale_line where product_id is null")
	if waits := s.rows(t, "select count(*) from sale.sale_check where why = 'new_barcode_taken'"); lost != waits || lost != "2" && lost != "4" { // of the device that came second
		t.Errorf("POS-03/S19 %s lines without a product, and %s say why", lost, waits)
	}
}

func TestNewProductsThatCannotBeMade(t *testing.T) {
	s := setup(t)
	s.run(t, `insert into drugref.ingredient (code, name_en, name_th, warning_sources) values ('ING-90004', 'Madeup D', 'สมมติ', 1);
		insert into catalog.product_barcode (organization_id, product_unit_id, barcode, created_by) values (1, 3, '2000000000022', 1)`)
	good := fresh(1, "2000000000039")
	seq := 0
	send := func(b Bill) string {
		seq++
		b.No = fmt.Sprintf("RX-2569-06-A-%06d", seq)
		s.send(t, 1, event(seq), fmt.Sprint(seq), body(b))
		return strings.ReplaceAll(s.rows(t, strings.Replace(ofLines, "order by s.id", fmt.Sprintf("where s.id = %d order by s.id", seq), 1)), fmt.Sprint(seq, "/"), "") + "|" + s.rows(t, strings.Replace(ofWhole, "where", fmt.Sprintf("where s.id = %d and", seq), 1))
	}
	made := 1
	as := func(change func(*NewProduct)) NewProduct {
		made++
		p := fresh(made, "")
		change(&p)
		return p
	}
	both := func(p NewProduct) Bill { return adds([]NewProduct{good, p}, p.of(1), good.of(1)) }
	const fine = ", 2 ของสมมติ 1 1"
	noTotal := func(id int) string { return fmt.Sprintf("%d no_total", id) }
	for _, one := range []struct {
		what string
		bill Bill
		want string
	}{
		{"POS-03/S18 no name", both(as(func(p *NewProduct) { p.Name = " " })), "1 - new_name_wrong product_unknown" + fine + "|" + noTotal(1)},
		{"POS-03/S18 a long name", both(as(func(p *NewProduct) { p.Name = strings.Repeat("ก", 201) })), "1 - new_name_wrong product_unknown" + fine + "|" + noTotal(2)},
		{"POS-03/S18 BIL-01/S260 nothing of it", both(as(func(p *NewProduct) { p.Name, p.Unit, p.Satang = "\x00", "", nil })), "1 - new_name_wrong new_price_wrong new_unit_wrong product_unknown" + fine + "|" + noTotal(3)},
		{"POS-03/S18 no price", both(as(func(p *NewProduct) { p.Satang = new(int64(0)) })), "1 - new_price_wrong product_unknown" + fine + "|" + noTotal(4)},
		{"POS-03/S19 BIL-01/S260 the barcode of another product", both(as(func(p *NewProduct) { p.Barcode = new("2000000000022") })), "1 - new_barcode_taken product_unknown" + fine + "|" + noTotal(5)},
		{"POS-03/S20 no barcode at all", both(as(func(p *NewProduct) {
			p.Name, p.Barcode = "ของสมมติ ข", new("ไม่ใช่เลข")
		})), "1 ของสมมติ ข 1" + fine + "|"},
		{"POS-03/S20 perhaps an ID card", both(as(func(p *NewProduct) {
			p.Name, p.Barcode = "ของสมมติ ค", new(fmt.Sprintf("3%011d%d", 2, 1))
		})), "1 ของสมมติ ค 1" + fine + "|"},
		{"POS-03/S21 BIL-01/S260 another price than the first time", with(adds([]NewProduct{good}, good.of(1)), func(b *Bill) { b.NewProducts[0].Satang = new(int64(999)) }), "1 ของสมมติ 1 1 new_product_differs|"},
		{"POS-03/S22 the name of a drug", both(as(func(p *NewProduct) { p.Name = "Madeup D" })), "1 Madeup D 1 named_like_drug" + fine + "|9 no_pharmacist_on_duty"},
		{"POS-03/S23 nothing says what it is", adds([]NewProduct{good}, fresh(77, "").of(1), good.of(1)), "1 - new_product_wrong product_unknown" + fine + "|" + noTotal(10)},
		{"POS-03/S23 it has a number too", adds([]NewProduct{good}, with2(good.of(1), 2, 3), good.of(1)), "1 - new_product_wrong product_unknown" + fine + "|" + noTotal(11)},
		{"POS-03/S23 BIL-01/S260 no line has it", adds([]NewProduct{good, fresh(78, "")}, good.of(1)), "1 ของสมมติ 1 1|12 new_product_wrong"},
		{"POS-03/S23 twice in one bill", adds([]NewProduct{good, good}, good.of(1)), "1 ของสมมติ 1 1|13 new_product_wrong"},
	} {
		equal(t, one.what, send(one.bill), one.want)
	}
	equal(t, "POS-03/S18 POS-03/S19 only these were made", s.rows(t, "select string_agg(name, ', ' order by name) from catalog.till_product"), "Madeup D, ของสมมติ 1, ของสมมติ ข, ของสมมติ ค")
	equal(t, "POS-03/S20 without that barcode", s.rows(t, "select count(*) from catalog.product_barcode"), "2")
	equal(t, "POS-03/S22 nobody looked at the gates of a drug", s.rows(t, "select string_agg(c.why, ' ' order by c.why) from sale.sale_check c join sale.sale_line l on l.id = c.line_id where l.sale_id = 9 and l.position = 1 and c.why like '%unchecked'"), "drug_rules_unchecked history_unchecked limit_unchecked prescription_unchecked")
	equal(t, "POS-03/S18 all that came is kept", s.rows(t, "select json_array_length(content -> 'newProducts') || ' ' || length(content -> 'newProducts' -> 1 ->> 'name') from sale.sale where id = 2"), "2 201")
	bill, err := s.bill(t.Context(), manager, 5)
	if err != nil {
		t.Fatal(err)
	}
	equal(t, "POS-03/S19 BIL-01/S262 the page says which product has it", body(bill.Lines[0].Check.HasBarcode)+body(bill.Lines[1].Check.HasBarcode), `"Made-up B"null`)
	taken := []NewProduct{fresh(80, " 2000000 000039"), fresh(81, "2000000000046"), fresh(82, "2000000000022"), fresh(83, "2000000000022")} // one of them is of no product until now
	seq++
	s.sendWith(t, SoldWith{}, 2, event(seq), "", "1", body(adds(taken, taken[0].of(1), taken[1].of(1), taken[2].of(1), taken[3].of(1))))
	if bill, err = s.bill(t.Context(), manager, int64(seq)); err != nil {
		t.Fatal(err)
	}
	var names []*string
	for _, l := range bill.Lines {
		names = append(names, l.Check.HasBarcode)
	}
	equal(t, "BIL-01/S262 each line its own", body(names), `["ของสมมติ 1",null,"Made-up B","Made-up B"]`)
}

func with2(l Line, product, unit int64) Line {
	l.Product, l.Unit = product, unit
	return l
}

func TestWhoAddedAProductAndWhen(t *testing.T) {
	s := setup(t)
	late := fresh(1, "")
	late.At = new(time.Now().Add(time.Hour).Format(time.RFC3339))
	now := fresh(2, "")
	now.At, now.By = new(time.Now().Add(4*time.Minute).Format(time.RFC3339)), nil
	none := fresh(3, "")
	none.At, none.By = new("ไม่ใช่เวลา"), new(int64(99))
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{late, now, none}, late.of(1), now.of(1), none.of(1))))
	equal(t, "POS-03/S24 a time that cannot be, and nobody", s.rows(t, "select concat_ws(' ', name, said_at is not null, coalesce(said_by::text, '?')) from catalog.till_product order by name"), "ของสมมติ 1 f 1, ของสมมติ 2 t ?, ของสมมติ 3 f ?")
	parties, isAll := partiesIn([]byte(body(with(adds([]NewProduct{fresh(1, "")}, late.of(1)), func(b *Bill) { b.NewProducts[0].By = new(int64(7)) }))))
	equal(t, "BIL-01/S263 a party", fmt.Sprint(parties, isAll), "[1 7] true")
	_, isAll = partiesIn([]byte(body(adds([]NewProduct{now}, now.of(1)))))
	equal(t, "BIL-01/S263 not all are known", fmt.Sprint(isAll), "false")

	restored, sold := twice(t, func(shop) {})
	a := fresh(1, "")
	a.By = new(int64(3)) // who was added before the restore, and is somebody else now
	next := restored.rows(t, "select max(id) + 1 from catalog.product")
	old := pieces(4, 1) // the number that the new product gets
	equal(t, "POS-03/S25 the next number", next, "4")
	old.Unit = 6
	restored.sendWith(t, sold, 1, event(5), "A", "1", body(adds([]NewProduct{a}, old, a.of(1), pieces(1, 1))))
	equal(t, "POS-03/S25 the old number is not the new product", restored.rows(t, ofLines), "5/1 - product_unknown, 5/2 ของสมมติ 1 1, 5/3 1")
	equal(t, "POS-03/S24 nobody knows who", restored.rows(t, "select coalesce(said_by::text, '?') from catalog.till_product")+restored.rows(t, fmt.Sprintf(listed, 1)), "?new_product:2:?:300 ")
}

func TestApprovedWithNewProducts(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew)
	a, b := fresh(1, ""), fresh(2, "")
	less := with(adds([]NewProduct{a, b}, set(a.of(1), 100), b.of(1)), func(b *Bill) { gave(b, 3, 3) })
	of := asSeen(event(1), less, 1, ofDiscount)
	s.entered(t, 1, 1, "2026-06-01T09:58:00+07:00", "right", false, body(of))
	less.Approvals = of.with(1)
	s.send(t, 1, event(1), "1", body(less))
	const approval = "select coalesce(string_agg(c.why, ' ' order by c.why), '') from sale.sale_check c where c.sale_id = %d and c.why like 'approv%%'"
	equal(t, "POS-03/S26 it holds", s.rows(t, fmt.Sprintf(approval, 1))+"|"+s.rows(t, fmt.Sprintf(listed, 1)), "|new_product:1:1:300 new_product:2:1:400 ")

	of = asSeen(event(2), less, 1, ofDiscount)
	of.Lines[0].NewProduct = b.ID
	s.entered(t, 2, 1, "2026-06-01T09:58:00+07:00", "right", false, body(of))
	less.Approvals = of.with(2)
	s.send(t, 1, event(2), "2", body(less))
	equal(t, "POS-03/S26 of another new product", s.rows(t, fmt.Sprintf(approval, 2)), ApprovalOther)

	drug, products := adds([]NewProduct{a, b}, a.of(1), b.of(2)), []*catalog.ToPrice{nil, nil}
	seen := asSeen(event(3), drug, 1, ofControlled)
	seen.Lines[0].NewProduct, seen.Lines[1].NewProduct = b.ID, a.ID
	if !asSeen(event(3), drug, 1, ofControlled).holds(ofControlled, drug, products) || seen.holds(ofControlled, drug, products) {
		t.Error("POS-03/S26 so many of one is not so many of the other")
	}
}

func TestNewProductsOnThePages(t *testing.T) {
	s := setup(t)
	a, b := fresh(1, ""), fresh(2, "")
	b.By = new(int64(2)) // who has no role in this shop, and did not sell it
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a, b}, a.of(2), b.of(1), soaps(1, 1000))))
	topic := saleapi.NewProduct
	page := s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{Topic: &topic})
	if len(page.Items) != 2 || len(page.People) != 2 {
		t.Fatalf("BIL-01/S261 %s", body(page))
	}
	one := func(i saleapi.OwnerListItem) string {
		return fmt.Sprintf("%d %s %d %d %t", *i.Line, *i.ProductName, *i.AmountSatang, *i.StaffId, i.IsUnproven)
	}
	equal(t, "BIL-01/S261 what it says", one(page.Items[0])+", "+one(page.Items[1]), "1 ของสมมติ 1 300 1 false, 2 ของสมมติ 2 400 2 true")
	for _, p := range page.People {
		if p.BillCount != 1 || p.AmountSatang != nil || p.IsAmountPartial {
			t.Errorf("BIL-01/S261 prices come to nothing together: %s", body(p))
		}
	}
}

func TestNewProductsComeBackBeforeTheyCameIn(t *testing.T) {
	s := setup(t)
	a, b := fresh(1, ""), fresh(2, "")
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a, b}, a.of(3), b.of(1))))
	equal(t, "POS-03/S27 some of a line", s.gives(t, till, 1, 1, asks(300, without(1, 1, unchecked)))+" "+s.rows(t, waiting), "RF-RX-2569-12-A-000001-1 300 1:2, 2:1")
	equal(t, "POS-03/S27 the rest of the bill, and nothing waits", s.gives(t, till, 1, 2, voids(asks(1000, without(1, 2, unchecked), without(2, 1, unsellable))))+" "+s.rows(t, waiting), "RF-RX-2569-12-A-000001-2 1000 1:0, 2:0")
	equal(t, "POS-03/S27 all of the money went back", fmt.Sprint(*s.returnsOf(t, 1).LeftSatang), "0")
}

func TestNewProductsComeBack(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 9, nil, nil)
	a, b := fresh(1, ""), fresh(2, "")
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a, b}, a.of(3), soaps(1, 1000), b.of(1))))
	next := adds([]NewProduct{a}, a.of(2))
	next.No = "RX-2569-12-A-000002"
	s.send(t, 1, event(2), "2", body(next))
	whole := voids(asks(2300, back(1, 0, 3, sellable), back(2, 0, 1, sellable), back(3, 0, 1, sellable)))
	equal(t, "POS-03/S27 nobody says what never had a lot", s.gives(t, till, 2, 1, asks(300, back(1, 0, 1, sellable)))+", "+s.gives(t, till, 1, 2, whole), "lines.0.lotId, lines.0.lotId")
	products := strings.Split(s.rows(t, "select product_id from catalog.till_product order by name"), ", ")
	for i, qty := range []int32{10, 4} { // lots 2 and 3
		product, err := strconv.ParseInt(products[i], 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		s.receive(t, 2+i, product, qty, nil, nil)
	}
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) (err error) {
		for i, fill := range []stock.Fill{{Lot: 2, Qty: 3}, {Lot: 3, Qty: 1}, {Lot: 2, Qty: 2}} { // as the lines were sold
			fill.Backorder, fill.By = int64(i+1), fmt.Sprintf("purchase.goods_receipt_line:%d", fill.Lot)
			_, one := s.stock.FillBackorder(ctx, tx, fill)
			err = errors.Join(err, one)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "POS-03/S27 what was sold is out", s.rows(t, balances), "1 sellable 8, 2 sellable 5, 3 sellable 3")
	equal(t, "POS-03/S27 one comes back", s.gives(t, till, 2, 3, asks(300, back(1, 0, 1, sellable))), "RF-RX-2569-12-A-000002-1 300")
	equal(t, "POS-03/S27 the whole bill", s.gives(t, till, 1, 4, whole), "RF-RX-2569-12-A-000001-1 2300")
	equal(t, "POS-03/S27 no more than was sold", s.gives(t, till, 1, 5, whole)+", "+s.gives(t, till, 2, 6, asks(600, back(1, 0, 2, sellable))), "returned_too_many 1, returned_too_many 1")
	equal(t, "POS-03/S27 the goods", s.rows(t, balances), "1 sellable 9, 2 sellable 9, 3 sellable 4")
	equal(t, "POS-03/S27 the money", s.rows(t, "select concat_ws(' ', r.sale_id, r.is_void, r.amount, (select sum(p.amount) from sale.sale_return_payment p where p.return_id = r.id)) from sale.sale_return r order by r.id"), "2 f 300 300, 1 t 2300 2300")
}

func TestABillAndItsProductsAreAllOrNothing(t *testing.T) {
	s := setup(t)
	text := body(adds([]NewProduct{fresh(1, "2000000000022"), fresh(2, "")}, fresh(1, "").of(1), fresh(2, "").of(1)))
	const there = "select concat_ws(' ', (select count(*) from sale.sale), (select count(*) from catalog.till_product), (select count(*) from catalog.product where id > 2), (select count(*) from catalog.product_barcode), (select count(*) from stock.backorder))"
	was := s.rows(t, there)
	fail := func(code string) { // after the products were made
		s.run(t, `create or replace function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up' using errcode = '`+code+`'; end $$;
			create or replace trigger fail before insert on stock.backorder for each row execute function public.fail()`)
	}
	fail("53100") // the disk is full
	if got := s.send(t, 1, event(1), "1", text); !strings.HasPrefix(got, "db: not available") {
		t.Errorf("POS-03/S15 %s", got)
	}
	equal(t, "POS-03/S15 neither of them, and it comes again", s.rows(t, there)+"|"+s.rows(t, sent), was+"|")
	fail("XX000")
	equal(t, "POS-03/S15 our own mistake", s.send(t, 1, event(1), "1", text), keptAnswer)
	equal(t, "POS-03/S15 no product without its bill, of which all is kept", s.rows(t, there)+"|"+s.rows(t, sent), was+fmt.Sprintf("|1 1 failed %d", len(text)))
	s.run(t, "drop trigger fail on stock.backorder")
	s.send(t, 1, event(1), "1", text)
	equal(t, "POS-03/S15 both of them", s.rows(t, there), "1 2 2 1 2")
}

func TestWhoAddedAProductDoesNotCloseTheBill(t *testing.T) {
	s := withClosers(t)
	a := fresh(1, "")
	a.By = new(int64(3))
	s.send(t, 1, event(1), "1", body(adds([]NewProduct{a}, a.of(1))))
	ref := s.ref(t, 3)
	equal(t, "BIL-01/S263 who added it, who sold it and somebody else", s.closes(t, 3, ref, why)+", "+s.closes(t, 1, ref, why)+", "+s.closes(t, 4, ref, why), "own_bill, own_bill, สมมติ สี่ false")
}

func TestTheExampleOfANewProduct(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/sent-bill.json")
	var file struct {
		Bill           map[string]json.RawMessage
		NewProducts    json.RawMessage
		NewProductLine json.RawMessage
	}
	if err := errors.Join(err, json.Unmarshal(text, &file)); err != nil {
		t.Fatal(err)
	}
	was, why := understand([]byte(body(file.Bill)))
	if why != "" || strings.Contains(body(was), "newProduct") {
		t.Errorf("POS-03/S28 a bill without them says nothing of them: %s %s", why, body(was))
	}
	file.Bill["discount"] = json.RawMessage("null")
	file.Bill["rulesVersion"] = json.RawMessage(fmt.Sprint(rulesVersion))
	file.Bill["newProducts"], file.Bill["lines"] = file.NewProducts, json.RawMessage("["+string(file.NewProductLine)+"]")
	b, why := understand([]byte(body(file.Bill)))
	if why != "" || len(b.NewProducts) != 1 || b.newOf(0) == nil || *b.newOf(0).Barcode != "2000000000022" {
		t.Errorf("POS-03/S15 the example: %s %+v", why, b)
	}
	s := setup(t)
	s.send(t, 1, event(1), "1", body(b))
	equal(t, "POS-03/S15 the example is taken", s.rows(t, ofLines), "1/1 ของสมมติ ก 2")
	b.NewProducts = slices.Repeat(b.NewProducts, mostParts)
	if _, why := understand([]byte(body(b))); why != TooMuch {
		t.Errorf("POS-03/S15 more than a bill can have: %s", why)
	}
}
