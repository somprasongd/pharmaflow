package sale

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
)

func (s shop) forOwner(t *testing.T, who viewer, now time.Time, p saleapi.ListForOwnerParams) saleapi.OwnerListPage {
	t.Helper()
	page, err := s.ownerList(t.Context(), who, now, p)
	if err != nil {
		t.Fatal(err)
	}
	return page
}

func TestTheOwnerSeesADiscountOverTheCeiling(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	s.isUsedBy(t, 3)
	s.receive(t, 1, 2, 100, new("2099-12-31"), nil)
	less := with(off(bill(1, soaps(1, 1000), set(soaps(1, 1000), 850)), 185, 100, 85), func(b *Bill) { gave(b, 3, 3) })
	less.Total = new(int64(1665))
	less.Cash = paid(less.Total)
	fine := body(less)
	equal(t, "BIL-01/S209 recorded", s.send(t, 1, event(1), "1", fine), `{"result":"recorded","billId":1,"checks":0}`)
	equal(t, "BIL-01/S209 nothing waits, and the goods left", s.rows(t, "select count(*) from sale.sale_check")+"|"+s.entries(t, owner)+"|"+s.rows(t, left), "0||1 98")
	list := s.rows(t, fmt.Sprintf(listed, 1))
	equal(t, "BIL-01/S209 a price and the discount of the bill", list, "owner:2:3:150 owner:0:3:185 ")

	s.run(t, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'exceed-discount-limit', true); update org.staff set updated_at = now()")
	equal(t, "BIL-01/S215 sent again", s.send(t, 1, event(1), "1", fine), `{"result":"same","billId":1,"checks":0}`)
	equal(t, "BIL-01/S215 the same list", s.rows(t, fmt.Sprintf(listed, 1))+s.rows(t, "select count(*) from sale.sale_review"), list+"2")

	page := s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{})
	if len(page.Items) != 2 || len(page.People) != 1 {
		t.Fatalf("BIL-01/S216 %s", body(page))
	}
	at := body(page.Items[0].SoldAt)
	equal(t, "BIL-01/S216 one of them, all that it says", strings.Replace(body(page.Items[1]), at, `"sold"`, 1),
		`{"amountSatang":150,"billId":1,"deviceId":1,"deviceName":"หน้าร้าน","line":2,"no":"RX-2569-12-A-000001","sellerId":3,"sellerName":"สมมติ ผู้ช่วย","soldAt":"sold","staffId":3,"staffName":"สมมติ ผู้ช่วย","topic":"discount"}`)
	equal(t, "BIL-01/S217 one bill", body(page.People), `[{"amountSatang":335,"billCount":1,"isAmountPartial":false,"staffId":3,"staffName":"สมมติ ผู้ช่วย"}]`)
}

func TestWhatIsForTheOwnerAndWhatWaits(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew)
	unknown := func(giver int64) Bill {
		return with(sold(set(soaps(1, 1000), 500)), func(b *Bill) { gave(b, giver, giver); b.Lines[0].Unit = 99 })
	}
	for i, one := range []struct {
		what string
		bill Bill
		want string
	}{
		{"BIL-01/S210 a pharmacist, all that they may", with(off(sold(soaps(1, 1000)), 100, 100), func(b *Bill) { gave(b, 4, 4) }), ""},
		{"BIL-01/S210 a pharmacist, for more", with(sold(set(soaps(1, 1000), 5000)), func(b *Bill) { gave(b, 4, 4) }), ""},
		{"BIL-01/S210 an assistant, for more", with(sold(set(soaps(1, 1000), 5000)), func(b *Bill) { gave(b, 3, 3) }), "1:giver_no_right "},
		{"BIL-01/S210 a pharmacist, for more, and then too much off", with(off(sold(set(soaps(1, 1000), 2000)), 1500, 1500), func(b *Bill) { gave(b, 4, 4) }), "owner:0:4:1500 "},
		{"BIL-01/S214 for a member", with(off(sold(soaps(1, 1000)), 101, 101), func(b *Bill) { gave(b, 4, 4); b.Lines[0].From = catalog.FromMember }), "1:member_price 1:line_total_other owner:0:4:101 "},
		{"BIL-01/S214 a line that is not known", unknown(4), "1:unit_other 0:no_total "},
		{"BIL-01/S214 when it was sold is not known", with(off(sold(soaps(1, 1000)), 101, 101), func(b *Bill) { gave(b, 4, 4); b.SoldAt = "x" }), "0:sold_at_wrong "},
	} {
		equal(t, one.what, s.reasons(t, byte(i+1), one.bill), one.want)
	}
}

// listing is a bill of seller at a moment, with what is for the owner in it, such as "(4, 100)": who gave it and how much.
func listing(shop int, sold string, seller int, all string) string {
	return fmt.Sprintf(`insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at, created_at) select shop_id, legal_entity_id, gen_random_uuid(), device.id, '{}', '', %d, '%s', '2026-12-28 12:00+07'
			from org.device join org.shop on shop.id = shop_id where shop_id = %d order by device.id limit 1;
		insert into sale.sale_review (shop_id, sale_id, topic, staff_id, amount) select %[3]d, (select max(id) from sale.sale), 'discount', staff, amount from (values %[4]s) as v (staff, amount);`, seller, sold, shop, all)
}

func TestTheListOfTheOwner(t *testing.T) {
	s := setup(t)
	s.run(t, "alter table sale.sale_review drop constraint sale_review_once, disable trigger keep; "+
		listing(1, "2026-12-27 23:59+07", 3, "(3, 100), (3, 50)")+
		listing(1, "2026-12-28 00:00+07", 3, "(4, 1000), (3, null)")+
		listing(1, "2026-12-28 09:00+07", 4, "(null::bigint, null::bigint)")+
		listing(2, "2026-12-28 09:00+07", 2, "(2, 7)"))
	now := time.Date(2026, 12, 28, 23, 0, 0, 0, thai)
	say := func(who viewer, p saleapi.ListForOwnerParams) (all string) {
		page := s.forOwner(t, who, now, p)
		number := func(n *int64) string {
			if n == nil {
				return "?"
			}
			return fmt.Sprint(*n)
		}
		for _, one := range page.Items {
			all += fmt.Sprint(one.BillId, ":", number(one.StaffId), ":", number(one.AmountSatang), " ")
		}
		all += "|"
		for _, one := range page.People {
			all += fmt.Sprint(" ", number(one.StaffId), ":", one.BillCount, ":", number(one.AmountSatang), ":", one.IsAmountPartial)
		}
		return all
	}
	days := func(from, to string, staff *int64) saleapi.ListForOwnerParams {
		return saleapi.ListForOwnerParams{From: &from, To: &to, StaffId: staff}
	}
	const people = "| 4:1:1000:false 3:2:150:true ?:1:?:true"
	equal(t, "BIL-01/S216 BIL-01/S217 all", say(manager, saleapi.ListForOwnerParams{}), "3:?:? 2:3:? 2:4:1000 1:3:50 1:3:100 "+people)
	equal(t, "BIL-01/S216 BIL-01/S217 of one", say(manager, saleapi.ListForOwnerParams{StaffId: new(int64(3))}), "2:3:? 1:3:50 1:3:100 "+people)
	equal(t, "BIL-01/S216 the day before, in Thailand", say(manager, days("2026-12-27", "2026-12-27", nil)), "1:3:50 1:3:100 | 3:1:150:false")
	equal(t, "BIL-01/S216 the day", say(manager, days("2026-12-28", "2026-12-28", nil)), "3:?:? 2:3:? 2:4:1000 | 4:1:1000:false 3:1:?:true ?:1:?:true")
	equal(t, "BIL-01/S218 another shop", say(viewer{Actor: branch}, saleapi.ListForOwnerParams{}), "4:2:7 | 2:1:7:false")
	own := manager
	own.Staff, own.onlyOwn = 4, true
	equal(t, "BIL-01/S218 only their own bills", say(own, saleapi.ListForOwnerParams{}), "3:?:? | ?:1:?:true")
	for what, p := range map[string]saleapi.ListForOwnerParams{"no day": days("2026-02-30", "", nil), "backwards": days("2026-12-28", "2026-12-27", nil), "no page": {Page: new("x")}} {
		if _, err := s.ownerList(t.Context(), manager, now, p); err == nil {
			t.Errorf("BIL-01/S216 %s is refused", what)
		}
	}

	s.run(t, listing(1, "2026-12-20 09:00+07", 3, "(3, 1)"+strings.Repeat(", (3, 1)", 2*onPage))) // all in one bill
	seen, p := 0, days("2026-12-20", "2026-12-20", nil)
	for i, want := range []int{onPage, onPage, 1} {
		page := s.forOwner(t, manager, now, p)
		for _, one := range page.Items {
			seen += int(*one.AmountSatang)
		}
		if len(page.Items) != want || (page.Next == nil) != (i == 2) || body(page.People) != `[{"amountSatang":101,"billCount":1,"isAmountPartial":false,"staffId":3,"staffName":null}]` {
			t.Fatalf("BIL-01/S216 BIL-01/S217 page %d has %d: %s", i, len(page.Items), body(page.People))
		}
		if p.Page = page.Next; i < 2 && !strings.HasSuffix(*p.Page, "."+s.rows(t, fmt.Sprintf("select id from sale.sale_review order by id desc offset %d limit 1", (i+1)*onPage-1))) {
			t.Errorf("BIL-01/S216 page %d ends at %s", i, *p.Page)
		}
	}
	equal(t, "BIL-01/S216 each once", fmt.Sprint(seen), fmt.Sprint(2*onPage+1))
}
