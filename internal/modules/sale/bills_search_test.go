package sale

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
)

// goodsInBills is seven bills of December 2026, a minute apart, and the last one of January. Bills 2, 3 and 6 are damaged: without a line, with
// one that says nothing, and with one of an unknown product. Product 1 has a barcode on its box that nobody confirmed, and one of product 2 was taken off.
const goodsInBills = bare + `select 1, 1, gen_random_uuid(), 1 + n % 2, '{}', case when n in (2, 3) then '' else 'MADE-UP-00' || n end, case when n in (2, 3) then null else 1 end,
		case when n = 7 then '2026-01-02Z' else '2026-12-20Z'::timestamptz + n * interval '1 minute' end, now() from generate_series(1, 7) n;
	insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty) values (1, 1, 1, 1, 'Made-up Soap 50%', 'เม็ด', 1, 1), (1, 3, 1, null, '', '', 0, 0),
		(1, 4, 1, 1, 'Made-up Soap 50%', 'เม็ด', 1, 1), (1, 4, 2, 1, 'Made-up Soap 50%', 'กล่อง', 10, 1), (1, 4, 3, 2, 'สมมติ หม่อง_ก', 'ชิ้น', 1, 1), (1, 5, 1, 2, 'สมมติ หม่อง_ก', 'ชิ้น', 1, 1),
		(1, 6, 1, null, 'Made-up Soap 50%', '', 1, 1), (1, 7, 1, 1, 'Made-up Soap 50%', 'เม็ด', 1, 1);
	insert into sale.sale_payment (shop_id, sale_id, method) values (1, 1, 'cash'), (1, 4, 'cash'), (1, 4, 'card'), (1, 5, 'card');
	insert into sale.sale_check (shop_id, sale_id, why) values (1, 4, 'total_other'), (1, 6, 'product_unknown'), (1, 1, 'below_cost');
	insert into catalog.product_barcode (organization_id, product_unit_id, barcode) values (1, 2, '2000000000022'), (1, 3, '2000000000039');
	insert into catalog.product_barcode (organization_id, product_unit_id, barcode, removed_by, removed_at) values (1, 3, '2000000000046', 1, now())`

func TestFindBillsByWhatIsInThem(t *testing.T) {
	s := setup(t)
	s.run(t, goodsInBills)
	type ask = saleapi.ListBillsParams
	named := func(name string) ask { return ask{Product: &name} }
	scanned := func(code string) ask { return ask{Barcode: &code} }
	now, card := time.Date(2026, 12, 28, 12, 0, 0, 0, thai), saleapi.BillPayMethod("card")
	finds := func(scenario string, p ask, want string) {
		t.Helper()
		equal(t, scenario+" "+body(p), s.found(t, manager, now, p), want)
	}
	for _, one := range []struct {
		scenario string
		p        ask
		want     string
	}{
		{"BIL-01/S140 BIL-01/S145", named("Soap"), "6 4 1"}, {"BIL-01/S140", named(" made-up sOAP "), "6 4 1"}, {"BIL-01/S140", named("หม่อง"), "5 4"}, {"BIL-01/S140", named("%"), "6 4 1"}, {"BIL-01/S140", named("_"), "5 4"}, {"BIL-01/S140", named("0%"), "6 4 1"}, {"BIL-01/S140", named("S%p"), ""},
		{"BIL-01/S141 BIL-01/S145", scanned("2000000000022"), "4 1"}, {"BIL-01/S141", scanned(" 2 000000 000022 "), "4 1"}, {"BIL-01/S141", scanned("02000000000022"), "4 1"}, {"BIL-01/S141", scanned("2000000000039"), "5 4"},
		{"BIL-01/S142", named("ไม่มีชื่อนี้"), ""}, {"BIL-01/S142", named("Soap\x00"), ""}, {"BIL-01/S142", named("\xff"), ""}, {"BIL-01/S142 not known", scanned("2000000000053"), ""}, {"BIL-01/S142 taken off", scanned("2000000000046"), ""}, {"BIL-01/S142 a part", scanned("200000000002"), ""},
		{"BIL-01/S142 a wrong digit", scanned("2000000000021"), ""}, {"BIL-01/S142", scanned("x"), ""}, {"BIL-01/S142", scanned("%"), ""}, {"BIL-01/S142", scanned("2000000000022\x00"), ""}, {"BIL-01/S142", scanned("\xff"), ""},
		{"BIL-01/S143 both", ask{Product: new("หม่อง"), Barcode: new("2000000000022")}, "4"}, {"BIL-01/S143 no bill has both", ask{Product: new("Soap"), Barcode: new("2000000000053")}, ""},
		{"BIL-01/S143 all", ask{Product: new("soap"), Barcode: new("2000000000039"), No: new("004"), Method: &card, DeviceId: new(int64(1)), SellerId: new(int64(1)), Waiting: new(true)}, "4"},
		{"BIL-01/S143 the number", ask{Product: new("soap"), No: new("005")}, ""}, {"BIL-01/S143 the method", ask{Product: new("soap"), Method: &card}, "4"}, {"BIL-01/S143 the method", ask{Barcode: new("2000000000039"), Method: new(saleapi.BillPayMethod("cash"))}, "4"},
		{"BIL-01/S143 the device", ask{Product: new("soap"), DeviceId: new(int64(2))}, "1"}, {"BIL-01/S143 the seller", ask{Barcode: new("2000000000022"), SellerId: new(int64(2))}, ""}, {"BIL-01/S143 the queue", ask{Product: new("หม่อง"), Waiting: new(false)}, "5"},
		{"BIL-01/S143 blank", ask{Product: new(" "), Barcode: new("")}, "6 5 4 3 2 1"}, {"BIL-01/S143 blank", ask{Product: new("soap"), Barcode: new(" ")}, "6 4 1"}, {"BIL-01/S143 blank, and a number", ask{Product: new(""), Barcode: new(" "), No: new("007")}, "7"},
		{"BIL-01/S144", ask{Product: new("soap"), No: new("007")}, ""}, {"BIL-01/S144", ask{Barcode: new("2000000000022"), No: new("007")}, ""}, {"BIL-01/S144 named days", ask{Product: new("soap"), From: new("2026-01-02"), To: new("2026-01-02")}, "7"},
		{"BIL-01/S144 named days", ask{Barcode: new("2000000000022"), From: new("2026-01-01")}, "4 1 7"},
	} {
		finds(one.scenario, one.p, one.want)
	}
	for _, p := range []ask{named("soap"), named("ไม่มีชื่อนี้"), scanned("2000000000022"), scanned("x"), {Product: new("soap"), No: new("007")}, {Barcode: new("x"), No: new("007")}} {
		page, err := s.billsAt(t, manager, now, p)
		if err != nil || page.Bills == nil || page.From == nil || *page.From != "2026-09-30" || *page.To != "2026-12-28" {
			t.Errorf("BIL-01/S142 BIL-01/S144 %s says %s %v", body(p), body(page), err)
		}
		p.From = new("2025-12-27")
		if _, err := s.billsAt(t, manager, now, p); err == nil {
			t.Errorf("BIL-01/S144 %s of more than 366 days", body(p))
		}
	}
	noCosts := viewer{Actor: till, seesQueue: true}
	for _, p := range []ask{named("soap"), scanned("2000000000022")} {
		p.Waiting = new(true)
		seen := s.found(t, noCosts, now, p)
		p.Waiting = new(false)
		if not := s.found(t, noCosts, now, p); strings.Contains(seen, "1") || !strings.Contains(not, "1") {
			t.Errorf("BIL-01/S149 bill 1 is below its cost: waiting %q, and not %q", seen, not)
		}
	}

	s.run(t, "update catalog.product set trade_name = 'Made-up New' where id = 1; update catalog.product_barcode set product_unit_id = 3 where barcode = '2000000000022'")
	finds("BIL-01/S140 it has another name now", named("New"), "")
	finds("BIL-01/S140 it has another name now", named("Soap"), "6 4 1")
	finds("BIL-01/S141 it is on another product now", scanned("2000000000022"), "5 4")
}

func TestPagesOfBillsThatWereSearched(t *testing.T) {
	s := setup(t)
	s.run(t, goodsInBills+fmt.Sprintf(";"+bare+"select 1, 1, gen_random_uuid(), 1, '{}', '', 1, '2026-12-21Z', now() from generate_series(1, %d) n", 2*onPage)+
		"; insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty) select 1, id, 1, 2 - id % 2, case id % 2 when 0 then 'สมมติ หม่อง_ก' else 'Made-up Soap 50%' end, '', 1, 1 from sale.sale where id > 7")
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, thai)
	for _, p := range []saleapi.ListBillsParams{{Product: new("หม่อง")}, {Barcode: new("2000000000039")}} {
		seen := map[int64]bool{}
		for i, want := range []int{onPage, 2} { // 50 of the new ones, and bills 5 and 4
			page, err := s.billsAt(t, manager, now, p)
			if err != nil || len(page.Bills) != want || (page.Next == nil) != (i == 1) {
				t.Fatalf("BIL-01/S143 page %d of %s has %d bills: %v", i, body(p), len(page.Bills), err)
			}
			for _, b := range page.Bills {
				seen[b.BillId] = true
			}
			p.Page = page.Next
		}
		if len(seen) != onPage+2 {
			t.Errorf("BIL-01/S143 %d bills on the pages of %s", len(seen), body(p))
		}
	}
}
