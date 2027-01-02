package sale

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

var manager = viewer{Actor: till, seesCosts: true, seesQueue: true, seesPeople: true}

func (s shop) billsAt(t *testing.T, who viewer, now time.Time, p saleapi.ListBillsParams) (out saleapi.BillPage, err error) {
	t.Helper()
	err = dbtest.Within(t, "the bills", func(ctx context.Context) (err error) {
		out, err = s.bills(ctx, who, now, p)
		return err
	})
	return out, err
}

// found is the numbers of the bills of the first page.
func (s shop) found(t *testing.T, who viewer, now time.Time, p saleapi.ListBillsParams) string {
	t.Helper()
	out, err := s.billsAt(t, who, now, p)
	if err != nil {
		return err.Error()
	}
	all := []string{}
	for _, b := range out.Bills {
		all = append(all, fmt.Sprint(b.BillId))
	}
	return strings.Join(all, " ")
}

func (s shop) details(t *testing.T, who viewer, id int64) saleapi.BillDetails {
	t.Helper()
	out, err := s.bill(t.Context(), who, id)
	if err != nil {
		t.Fatalf("bill %d: %v", id, err)
	}
	return out
}

func TestWhatABillSays(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 500, new("2099-12-31"), new(int64(500*500))) // 5 baht for each
	s.run(t, "update stock.lot set lot_no = 'สมมติ-1'")
	b := off(bill(1, soaps(2, 1000), set(soaps(1, 1000), 400)), 240, 200, 40)
	b = pays(b, -60, seenBy(1, "transfer", 1000), coins(1100), coins(0))
	b.Total = new(int64(2161)) // one more than it comes to
	secret := `{"recipientName":"สมมติ ผู้รับ","answers":{"allergy":"สมมติ แพ้ยา"},`
	s.send(t, 1, event(1), "1", strings.Replace(body(b), "{", secret, 1))
	s.asBefore(t)
	s.run(t, "alter table sale.sale disable trigger keep; update sale.sale set created_at = '2026-12-01T03:00Z', sold_at = '2026-12-01T02:00Z'")
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, thai)
	utc := strings.NewReplacer(body(time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC).Local()), `"came"`, body(time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC).Local()), `"sold"`)
	const head = `{"billId":1,"check":{"isWaiting":true,"serverTotalSatang":2160},"deviceId":1,"deviceName":"หน้าร้าน","itemCount":2,"listedAt":"sold","methods":["transfer","cash"],"no":"RX-2569-12-A-000001","receivedAt":"came","sellerId":1,"sellerName":"สมมติ เจ้าของ","series":"A","soldAt":"sold","totalSatang":2161}`
	page, err := s.billsAt(t, manager, now, saleapi.ListBillsParams{})
	equal(t, "BIL-01/S120 BIL-01/S135", utc.Replace(body(page))+fmt.Sprint(err), `{"bills":[`+head+`],"from":"2026-09-04","to":"2026-12-02"}<nil>`)
	is := s.details(t, manager, 1)
	equal(t, "BIL-01/S128 the head", utc.Replace(body(is.Bill)), head)
	lot := func(qty int) string {
		return fmt.Sprintf(`"lots":[{"expiresOn":"2099-12-31","isCorrected":false,"lotId":1,"lotNo":"สมมติ-1","qty":%d}]`, qty)
	}
	equal(t, "BIL-01/S128 BIL-01/S134 the lines", body(is.Lines), `[{"check":{"serverDiscountSatang":200,"serverTotalSatang":2000},"discountSatang":200,"line":1,`+lot(2)+`,"name":"Made-up","qty":2,"qtyBase":2,"setPriceSatang":null,"totalSatang":2000,"unitName":"ชิ้น"},`+
		`{"check":{"serverDiscountSatang":40,"serverTotalSatang":400},"discountSatang":40,"line":2,`+lot(1)+`,"name":"Made-up","qty":1,"qtyBase":1,"setPriceSatang":400,"totalSatang":400,"unitName":"ชิ้น"}]`)
	s.run(t, "select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, exp_date, reason) values (1, 1, 1, 'สมมติ-2', '2098-11-30', 'สมมติ')")
	s.run(t, "update stock.lot_change set created_at = created_at - interval '1 hour'") // before the sale, or it would say what the lot was (S312)
	equal(t, "BIL-01/S128 a lot that somebody corrected", body(s.details(t, manager, 1).Lines[1].Lots), `[{"expiresOn":"2098-11-30","isCorrected":true,"lotId":1,"lotNo":"สมมติ-2","qty":1}]`)
	equal(t, "BIL-01/S134 the costs", body(is.Costs), `["1000","500"]`)
	cash := `{"amountSatang":%d,"changeSatang":1000,"channel":"เงินสด","confirmerId":null,"confirmerName":null,"method":"cash","tenderedSatang":%d}`
	equal(t, "BIL-01/S129 BIL-01/S135 without the reference", body(is.Payments)+body(is.RoundingSatang), `[{"amountSatang":1000,"changeSatang":null,"channel":"ช่องทางสมมติ","confirmerId":1,"confirmerName":"สมมติ เจ้าของ","method":"transfer","tenderedSatang":null},`+
		fmt.Sprintf(cash, 1100, 2100)+","+fmt.Sprintf(cash, 0, 1000)+"]-60")
	s.send(t, 1, event(1), "1", body(bill(1, soaps(1, 7)))) // something else as the same bill
	reasons := func(who viewer) (all string) {
		for _, r := range *s.details(t, who, 1).Reasons {
			if all += " " + r.Why; r.Line != nil {
				all += fmt.Sprint(":", *r.Line)
			}
		}
		return all
	}
	seen := reasons(manager)
	for _, one := range []string{" total_other", " paid_other", " unknown_fields", " other_content", " price_set:2", " below_cost:2"} {
		if !strings.Contains(seen+" ", one+" ") {
			t.Errorf("BIL-01/S130 no%s in%s", one, seen)
		}
	}
	noCosts := viewer{Actor: till, seesQueue: true}
	equal(t, "BIL-01/S134 the reasons", reasons(noCosts), strings.Replace(seen, " below_cost:2", "", 1))
	if text := body(s.details(t, noCosts, 1)); strings.Contains(text, "cost") {
		t.Errorf("BIL-01/S134 %s", text)
	}
	s.run(t, "insert into sale.queue_closing (shop_id, entry, reason, created_by) values (1, '"+event(1)+"', 'สมมติ', 1); insert into sale.queue_closed (shop_id, closing_id, check_id, other_id, sent_id) select 1, 1, check_id, other_id, sent_id from sale.queue_thing where why <> 'below_cost'")
	equal(t, "BIL-01/S130 closed", fmt.Sprint(reasons(noCosts), s.details(t, noCosts, 1).Bill.Check.IsWaiting, reasons(manager), s.details(t, manager, 1).Bill.Check.IsWaiting), "false below_cost:2true")
	equal(t, "BIL-01/S134 the filter", s.found(t, noCosts, now, saleapi.ListBillsParams{Waiting: new(true)})+"|"+s.found(t, manager, now, saleapi.ListBillsParams{Waiting: new(true)}), "|1")
}

func TestBillsThatSayLittle(t *testing.T) {
	s := setup(t)
	unknown := with(bill(2, soaps(1, 1000)), func(b *Bill) { b.Lines[0].Product, b.SoldAt = 99, "x" })
	for i, b := range []Bill{{}, unknown, bill(3, soaps(1, 1000)), {}, pays(bill(5), 0, Payment{Method: new("barter")}, Payment{}), bill(6)} {
		s.record(t, till, byte(i+1), b)
	}
	page, err := s.billsAt(t, manager, time.Now(), saleapi.ListBillsParams{})
	if err != nil || len(page.Bills) != 6 {
		t.Fatalf("BIL-01/S136 %d bills: %v", len(page.Bills), err)
	}
	of := func(i int) string {
		b, d := page.Bills[slices.IndexFunc(page.Bills, func(b saleapi.BillInList) bool { return b.BillId == int64(i) })], s.details(t, manager, int64(i))
		prices := []any{}
		for k, l := range d.Lines {
			prices = append(prices, l.Name, l.TotalSatang, l.Check.ServerTotalSatang, len(l.Lots), (*d.Costs)[k])
		}
		return body([]any{b.No, b.SoldAt != nil, b.SellerName, b.TotalSatang, b.Check.ServerTotalSatang, b.ItemCount, b.Methods, prices, len(d.Payments), d.RoundingSatang})
	}
	for i, want := range []string{`[null,false,null,null,null,0,[],[],0,null]`, `["RX-2569-12-A-000002",false,"สมมติ เจ้าของ",1000,null,1,["cash"],["Made-up",1000,null,0,null],1,null]`,
		`["RX-2569-12-A-000003",true,"สมมติ เจ้าของ",1000,1000,1,["cash"],["Made-up",1000,1000,0,null],1,null]`, `[null,false,null,null,null,0,[],[],0,null]`, `["RX-2569-12-A-000005",true,"สมมติ เจ้าของ",1000,null,0,[null],[],2,0]`} {
		equal(t, fmt.Sprint("BIL-01/S136 BIL-01/S129 bill ", i+1), of(i+1), want)
	}
}

const bare = "insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at, created_at) "

func TestDaysOfBills(t *testing.T) {
	s := setup(t)
	s.run(t, bare+`select 1, 1, gen_random_uuid(), 1, '{}', '', 1, sold::timestamptz, came::timestamptz from (values (1, '2026-12-27 23:59:59+07', '2026-12-28 09:00+07'), (2, '2026-12-28 00:00+07', '2026-12-28 09:00+07'), (3, null, '2026-12-27 23:00+07'),
		(4, '2099-01-01 00:00+07', '2026-12-27 22:00+07'), (5, '2026-12-28 00:02+07', '2026-12-27 23:57+07'), (6, '2026-09-30 00:00+07', '2026-12-28 09:00+07'), (7, '2026-09-29 23:59+07', '2026-12-28 09:00+07')) as v (n, sold, came) order by n`)
	now := time.Date(2026, 12, 28, 0, 30, 0, 0, thai).UTC() // the day before, in UTC
	for _, one := range []struct{ scenario, from, to, want, days string }{
		{"BIL-01/S122 the last day", "2026-12-28", "2026-12-28", "5 2", "2026-12-28 2026-12-28"},
		{"BIL-01/S122 the day before", "2026-12-27", "2026-12-27", "1 3 4", "2026-12-27 2026-12-27"},
		{"BIL-01/S122 both", "2026-12-27", "2026-12-28", "5 2 1 3 4", "2026-12-27 2026-12-28"},
		{"BIL-01/S123 no days", "", "", "5 2 1 3 4 6", "2026-09-30 2026-12-28"},
		{"BIL-01/S123 only the last", "", "2026-12-27", "1 3 4 6 7", "2026-09-29 2026-12-27"},
		{"BIL-01/S123 only the first", "2026-12-28", "", "5 2", "2026-12-28 2026-12-28"},
		{"BIL-01/S123 the most", "2025-12-28", "2026-12-28", "5 2 1 3 4 6 7", "2025-12-28 2026-12-28"},
		{"BIL-01/S123 too many", "2025-12-27", "2026-12-28", "from", ""}, {"BIL-01/S123 backwards", "2026-12-28", "2026-12-27", "from", ""},
		{"BIL-01/S123 a Buddhist year", "", "2569-12-28", "to", ""}, {"BIL-01/S123 no day", "2026-02-30", "", "from", ""},
	} {
		p := saleapi.ListBillsParams{From: &one.from, To: &one.to}
		page, err := s.billsAt(t, manager, now, p)
		if one.days == "" {
			if err == nil || !strings.Contains(body(err), `"`+one.want+`"`) {
				t.Errorf("%s: %s", one.scenario, body(err))
			}
			continue
		}
		equal(t, one.scenario, s.found(t, manager, now, p), one.want)
		equal(t, one.scenario+" said", *page.From+" "+*page.To, one.days)
	}
}

func TestPagesOfBills(t *testing.T) {
	s := setup(t)
	add := func(from, to int, at string) {
		s.run(t, fmt.Sprintf(bare+"select 1, 1, gen_random_uuid(), 1, '{}', '', 1, %s, '2026-12-28Z' from generate_series(%d, %d) n", at, from, to))
	}
	add(1, 60, "'2026-12-20Z'") // all at once
	add(61, 110, "'2026-12-20Z'::timestamptz + n * interval '1 microsecond'")
	now, seen, p := time.Date(2026, 12, 28, 12, 0, 0, 0, thai), map[int64]bool{}, saleapi.ListBillsParams{}
	for i, want := range []int{onPage, onPage, 11} { // and the one that came late
		page, err := s.billsAt(t, manager, now, p)
		if err != nil || len(page.Bills) != want || (page.Next == nil) != (i == 2) {
			t.Fatalf("BIL-01/S121 page %d has %d bills: %v", i, len(page.Bills), err)
		}
		for _, b := range page.Bills {
			if seen[b.BillId] {
				t.Errorf("BIL-01/S121 bill %d comes twice", b.BillId)
			}
			seen[b.BillId] = true
		}
		if p.Page = page.Next; i == 0 {
			add(1, 1, "'2026-12-27Z'") // a new one, and one that came late
			add(1, 1, "'2026-12-19Z'")
		}
	}
	for _, page := range []string{"", "1", "1.", "x.1", "1.x", "-1.1", "99999999999999999.1", "1.1234567890123456789"} {
		if _, err := s.billsAt(t, manager, now, saleapi.ListBillsParams{Page: &page}); err == nil {
			t.Errorf("BIL-01/S121 page %q", page)
		}
	}
}

func TestFindBills(t *testing.T) {
	s := setup(t)
	s.run(t, `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at) values (1, 1, gen_random_uuid(), 1, '{}', 'RX-2569-12-A-000123', 1, now()), (1, 1, gen_random_uuid(), 1, '{}', 'RX-2569-12-A-000124', 1, now()), (1, 1, gen_random_uuid(), 2, '{}', 'RX-2569-12-B-000123', 2, now()), (1, 1, gen_random_uuid(), 2, '{}', 'X_9%', null, now()), (1, 1, gen_random_uuid(), 2, '{}', 'OLD-000777', null, '2015-01-01');
		insert into sale.sale_payment (shop_id, sale_id, method) values (1, 1, 'cash'), (1, 2, 'cash'), (1, 2, 'card'), (1, 3, 'transfer'); insert into sale.sale_check (shop_id, sale_id, why) values (1, 3, 'total_other')`)
	type ask = saleapi.ListBillsParams
	method := func(m string) *saleapi.BillPayMethod { return new(saleapi.BillPayMethod(m)) }
	for i, one := range []struct {
		scenario string
		p        ask
		want     string
	}{
		{"BIL-01/S124", ask{Method: method("cash")}, "2 1"}, {"BIL-01/S124", ask{Method: method("card")}, "2"}, {"BIL-01/S124", ask{Method: method("promptpay")}, ""}, {"BIL-01/S124", ask{DeviceId: new(int64(2))}, "4 3"}, {"BIL-01/S124", ask{SellerId: new(int64(1))}, "2 1"},
		{"BIL-01/S124", ask{Waiting: new(true)}, "3"}, {"BIL-01/S124", ask{Waiting: new(false)}, "4 2 1"},
		{"BIL-01/S125", ask{No: new("123")}, "3 1"}, {"BIL-01/S125", ask{No: new(" a-000123 ")}, "1"}, {"BIL-01/S125", ask{No: new("RX-2569-12-A-000124")}, "2"}, {"BIL-01/S125", ask{No: new("RX")}, ""}, {"BIL-01/S125", ask{No: new("%")}, "4"}, {"BIL-01/S125", ask{No: new("_9%")}, "4"}, {"BIL-01/S125", ask{No: new("_")}, ""},
		{"BIL-01/S126", ask{No: new("123"), Method: method("transfer"), DeviceId: new(int64(2)), SellerId: new(int64(2)), Waiting: new(true)}, "3"}, {"BIL-01/S126", ask{No: new("123"), Method: method("card")}, ""}, {"BIL-01/S126", ask{No: new(" ")}, "4 3 2 1"},
		{"BIL-01/S127", ask{No: new("999")}, ""}, {"BIL-01/S127", ask{No: new("1\x00\xff")}, ""}, {"BIL-01/S127", ask{No: new("\x00")}, ""}, {"BIL-01/S127", ask{No: new("12\x003")}, ""},
		{"BIL-01/S139", ask{No: new("a-000777")}, ""}, {"BIL-01/S139", ask{No: new("000777")}, "5"}, {"BIL-01/S139", ask{No: new("000777"), To: new("2026-12-28")}, ""}, {"BIL-01/S139", ask{No: new("000777"), From: new("2015-01-01"), To: new("2015-01-01")}, "5"},
	} {
		equal(t, fmt.Sprintf("%s %d %s", one.scenario, i, body(one.p)), s.found(t, manager, time.Now(), one.p), one.want)
	}
	if page, err := s.billsAt(t, manager, time.Now(), ask{No: new("000777")}); err != nil || page.From != nil || page.To != nil {
		t.Errorf("BIL-01/S139 the answer names days: %s %v", body(page), err)
	}
	if _, err := s.billsAt(t, manager, time.Now(), ask{Method: method("x")}); err == nil {
		t.Error("BIL-01/S124 a way to pay that there is not")
	}
}

func TestBillsOfBeforeARestore(t *testing.T) {
	s, old := twice(t, func(shop) {})
	b := bill(1, other(3, 4, 1), pieces(1, 1))
	b.Seller, b.Lines[0].Name = new(int64(3)), "สมมติ ก่อนกู้"
	s.sendWith(t, old, 1, event(1), "A", "1", body(b))
	is := s.details(t, manager, 1)
	equal(t, "BIL-01/S137", body([]any{is.Bill.SellerId, is.Bill.SellerName, is.Lines[0].Name, len(is.Lines[0].Lots), len(is.Lines[1].Lots)}), `[null,null,"สมมติ ก่อนกู้",0,1]`)
	equal(t, "BIL-01/S137 in the list, and not of the new person", s.found(t, manager, time.Now(), saleapi.ListBillsParams{})+"|"+
		s.found(t, viewer{Actor: db.Actor{Shop: 1, Staff: 3}, onlyOwn: true}, time.Now(), saleapi.ListBillsParams{}), "1|")
}
