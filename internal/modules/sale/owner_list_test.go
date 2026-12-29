package sale

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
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

	for _, sql := range []string{"update sale.sale_review set amount = 1", "delete from sale.sale_review"} {
		if err := dbtest.Exec(t, s.pool, sql); db.Violated(err) != "sale_stays" {
			t.Errorf("BIL-01/S215 %s: %v", sql, err)
		}
		if err := dbtest.Exec(t, s.app, sql); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Errorf("BIL-01/S215 the program itself, %s: %v", sql, err)
		}
	}
	page := s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{})
	if len(page.Items) != 2 || len(page.People) != 1 {
		t.Fatalf("BIL-01/S216 %s", body(page))
	}
	at, came := body(page.Items[0].SoldAt), body(page.Items[0].ReceivedAt)
	equal(t, "BIL-01/S216 when it came", fmt.Sprint(page.Items[0].ReceivedAt.UnixMicro()), s.rows(t, "select (extract(epoch from created_at) * 1000000)::bigint from sale.sale"))
	equal(t, "BIL-01/S216 one of them, all that it says", strings.NewReplacer(`"soldAt":`+at, `"soldAt":"sold"`, came, `"came"`).Replace(body(page.Items[1])),
		`{"amountSatang":150,"billId":1,"deviceId":1,"deviceName":"หน้าร้าน","isUnproven":false,"line":2,"no":"RX-2569-12-A-000001","receivedAt":"came","sellerId":3,"sellerName":"สมมติ ผู้ช่วย","soldAt":"sold","staffId":3,"staffName":"สมมติ ผู้ช่วย","topic":"discount"}`)
	equal(t, "BIL-01/S217 one bill", body(page.People), `[{"amountSatang":335,"billCount":1,"isAmountPartial":false,"isUnproven":false,"staffId":3,"staffName":"สมมติ ผู้ช่วย","topic":"discount"}]`)
}

func TestWhatIsForTheOwnerAndWhatWaits(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew+"; insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_at, created_by) values (1, 3, 'retail', 1, null, '2026-06-02Z', '2026-01-01Z', 1)")
	unknown := func(giver int64) Bill {
		return with(sold(set(soaps(1, 1000), 500)), func(b *Bill) { gave(b, giver, giver); b.Lines[0].Unit = 99 })
	}
	noPrice := func(seller, giver int64) Bill {
		return with(sold(set(soaps(1, 1000), 1000)), func(b *Bill) { gave(b, seller, giver); b.Lines[0].Normal, b.SoldAt = nil, "2026-06-03T10:00:00+07:00" })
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
		{"BIL-01/S214 a line that is not known", unknown(4), "1:unit_other 0:no_total owner:1:4:? "},
		{"BIL-01/S219 by an owner", unknown(1), "1:unit_other 0:no_total "},
		{"BIL-01/S214 no normal price", noPrice(4, 4), "1:normal_unknown owner:1:4:? "},
		{"BIL-01/S219 no normal price, by an owner", noPrice(1, 1), "1:normal_unknown "},
		{"BIL-01/S219 by an owner, as an assistant says", noPrice(3, 1), "1:normal_unknown owner:1:1:? "},
		{"BIL-01/S209 BIL-01/S214 and somebody else takes some off", with(off(noPrice(3, 4), 500, 500), func(b *Bill) { b.Discount.By = new(int64(3)) }), "1:normal_unknown owner:1:4:? owner:0:3:500 "},
		{"BIL-01/S219 and the owner who sells it", with(off(noPrice(1, 4), 500, 500), func(b *Bill) { b.Discount.By = new(int64(1)) }), "1:normal_unknown owner:1:4:? "},
		{"BIL-01/S214 a price when it was sold is not known", with(noPrice(4, 4), func(b *Bill) { b.SoldAt = "x" }), "0:sold_at_wrong owner:1:4:? "},
		{"BIL-01/S214 when it was sold is not known", with(off(sold(soaps(1, 1000)), 101, 101), func(b *Bill) { gave(b, 4, 4); b.SoldAt = "x" }), "0:sold_at_wrong "},
	} {
		equal(t, one.what, s.reasons(t, byte(i+1), one.bill), one.want)
	}
}

// listing is a bill of seller, sold and come at a moment each, with what is for the owner in it, such as "(4, 100)": who gave it and how much, one for each line.
func listing(shop int, sold, came string, seller int, topic, all string) string {
	return fmt.Sprintf(`insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at, created_at) select shop_id, legal_entity_id, gen_random_uuid(), device.id, '{}', '', %d, '%s', '%s'
			from org.device join org.shop on shop.id = shop_id where shop_id = %d order by device.id limit 1;
		create temp table its on commit drop as select row_number() over () as n, staff, amount from (values %s) as v (staff, amount);
		insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) select %[4]d, (select max(id) from sale.sale), n, 'สมมติ', 'สมมติ', 1, 1 from its;
		insert into sale.sale_review (shop_id, sale_id, line_id, topic, staff_id, amount) select %[4]d, l.sale_id, l.id, '%[6]s', staff, amount from its join sale.sale_line l on l.position = n and l.sale_id = (select max(id) from sale.sale);
		drop table its;`, seller, sold, came, shop, all, topic)
}

func TestTheListOfTheOwner(t *testing.T) {
	s := setup(t)
	s.run(t, "alter table sale.sale_review disable trigger keep; alter table sale.sale_line disable trigger keep; "+
		listing(1, "2026-12-27 23:59+07", "2026-12-27 23:59+07", 3, "discount", "(3, 100), (3, 50)")+
		listing(1, "2026-12-28 00:00+07", "2026-12-28 00:00+07", 3, "discount", "(4, 1000), (3, null)")+
		listing(1, "2026-12-28 09:00+07", "2026-12-28 09:00+07", 4, "discount", "(null::bigint, null::bigint), (4, 5)")+
		listing(2, "2026-12-28 09:00+07", "2026-12-28 09:00+07", 2, "discount", "(2, 7)"))
	now := time.Date(2026, 12, 28, 23, 0, 0, 0, thai)
	claimed := map[bool]string{true: "claimed "}
	say := func(who viewer, p saleapi.ListForOwnerParams) (all string) {
		page := s.forOwner(t, who, now, p)
		number := func(n *int64) string {
			if n == nil {
				return "?"
			}
			return fmt.Sprint(*n)
		}
		for _, one := range page.Items {
			all += fmt.Sprint(one.BillId, ":", claimed[one.IsUnproven], number(one.StaffId), ":", number(one.AmountSatang), " ")
		}
		all += "|"
		for _, one := range page.People {
			all += fmt.Sprint(" ", claimed[one.IsUnproven], number(one.StaffId), ":", one.BillCount, ":", number(one.AmountSatang), ":", one.IsAmountPartial)
		}
		return all
	}
	days := func(from, to string, staff *int64) saleapi.ListForOwnerParams {
		return saleapi.ListForOwnerParams{From: &from, To: &to, StaffId: staff}
	}
	const people = "| claimed 4:1:1000:false 3:2:150:true 4:1:5:false ?:1:?:true"
	equal(t, "BIL-01/S216 BIL-01/S217 all", say(manager, saleapi.ListForOwnerParams{}), "3:?:? 3:4:5 2:claimed 4:1000 2:3:? 1:3:100 1:3:50 "+people)
	equal(t, "BIL-01/S217 what somebody sold, whomever they name", say(manager, saleapi.ListForOwnerParams{SellerId: new(int64(3))}), "2:claimed 4:1000 2:3:? 1:3:100 1:3:50 "+people)
	equal(t, "BIL-01/S216 BIL-01/S217 of one", say(manager, saleapi.ListForOwnerParams{StaffId: new(int64(3))}), "2:3:? 1:3:100 1:3:50 "+people)
	equal(t, "BIL-01/S216 the day before, in Thailand", say(manager, days("2026-12-27", "2026-12-27", nil)), "1:3:100 1:3:50 | 3:1:150:false")
	equal(t, "BIL-01/S216 the day", say(manager, days("2026-12-28", "2026-12-28", nil)), "3:?:? 3:4:5 2:claimed 4:1000 2:3:? | claimed 4:1:1000:false 4:1:5:false 3:1:?:true ?:1:?:true")
	equal(t, "BIL-01/S218 another shop", say(viewer{Actor: branch}, saleapi.ListForOwnerParams{}), "4:2:7 | 2:1:7:false")
	own := manager
	own.Staff, own.onlyOwn = 4, true
	equal(t, "BIL-01/S218 only their own bills", say(own, saleapi.ListForOwnerParams{}), "3:?:? 3:4:5 | 4:1:5:false ?:1:?:true")
	for what, p := range map[string]saleapi.ListForOwnerParams{"no day": days("2026-02-30", "", nil), "backwards": days("2026-12-28", "2026-12-27", nil), "no page": {Page: new("x")}} {
		if _, err := s.ownerList(t.Context(), manager, now, p); err == nil {
			t.Errorf("BIL-01/S216 %s is refused", what)
		}
	}

	s.run(t, listing(1, "2026-12-20 09:00+07", "2026-12-20 09:00+07", 3, "discount", "(3, 1)"+strings.Repeat(", (3, 1)", 2*onPage))) // all in one bill
	lines, p := []int32{}, days("2026-12-20", "2026-12-20", nil)
	for i, want := range []int{onPage, onPage, 1} {
		page := s.forOwner(t, manager, now, p)
		for _, one := range page.Items {
			lines = append(lines, *one.Line)
		}
		if len(page.Items) != want || (page.Next == nil) != (i == 2) || body(page.People) != `[{"amountSatang":101,"billCount":1,"isAmountPartial":false,"isUnproven":false,"staffId":3,"staffName":null,"topic":"discount"}]` {
			t.Fatalf("BIL-01/S216 BIL-01/S217 page %d has %d: %s", i, len(page.Items), body(page.People))
		}
		p.Page = page.Next
	}
	whole := make([]int32, 2*onPage+1)
	for i := range whole {
		whole[i] = int32(i + 1)
	}
	equal(t, "BIL-01/S216 BIL-01/S230 each once", fmt.Sprint(lines), fmt.Sprint(whole))

	// Two things of line 26 are the last of a page and the first of the next.
	s.run(t, listing(1, "2026-12-10 09:00+07", "2026-12-10 09:00+07", 3, "discount", "(3, 1)"+strings.Repeat(", (3, 1)", 29))+
		"insert into sale.sale_review (shop_id, sale_id, line_id, topic, staff_id, amount) select 1, sale_id, id, 'below_cost', 3, 1 from sale.sale_line where position > 1 and sale_id = (select max(id) from sale.sale)")
	p = days("2026-12-10", "2026-12-10", nil)
	first := s.forOwner(t, manager, now, p)
	p.Page = first.Next
	seen := map[string]bool{}
	for _, one := range append(first.Items, s.forOwner(t, manager, now, p).Items...) {
		seen[fmt.Sprint(one.Topic, *one.Line)] = true
	}
	equal(t, "BIL-01/S230 two things of a line, on two pages", fmt.Sprint(first.Items[onPage-1].Topic, *first.Items[onPage-1].Line, " ", len(seen)), "discount26 59")
}

// A made-up cost of seven digits, so that a sign of it anywhere is found.
const secretCost = 7654321

func TestLateBillsAndCosts(t *testing.T) {
	s := setup(t)
	now := time.Date(2026, 12, 28, 23, 0, 0, 0, thai)
	bills := func(topic string) string {
		return "alter table sale.sale_review disable trigger keep; alter table sale.sale_line disable trigger keep; " +
			listing(1, "2026-12-28 09:00+07", "2026-12-28 09:01+07", 3, "discount", "(3, 100), (3, 50)") +
			listing(1, "2026-10-01 09:00+07", "2026-12-28 10:00+07", 4, "discount", "(4, 7), (4, null)") + // three months on the way
			listing(1, "2026-12-27 09:00+07", "2026-12-29 09:00+07", 3, "discount", "(3, 9)") + // it came after now
			listing(1, "2026-12-20 09:00+07", "2026-12-20 09:00+07", 3, "discount", "(3, 1)") +
			listing(1, "2026-12-28 08:00+07", "2026-12-28 08:00+07", 3, topic, fmt.Sprintf("(3, %d), (3, 11)"+strings.Repeat(", (3, 1)", onPage), secretCost)) +
			listing(2, "2026-12-28 08:00+07", "2026-12-28 08:00+07", 2, topic, fmt.Sprintf("(2, %d)", secretCost))
	}
	s.run(t, bills("below_cost"))
	noCosts, week := manager, saleapi.ListForOwnerParams{From: new("2026-12-22"), To: new("2026-12-28")}
	noCosts.seesCosts = false
	say := func(p saleapi.ListForOwnerParams) (all string) {
		for _, one := range s.forOwner(t, noCosts, now, p).Items {
			all += fmt.Sprint(one.BillId, ":", *one.Line, " ")
		}
		return all
	}
	equal(t, "BIL-01/S229 BIL-01/S230 sold or come in the week, what came last first", say(week), "3:1 2:1 2:2 1:1 1:2 ")
	equal(t, "BIL-01/S229 the day when it was sold", say(saleapi.ListForOwnerParams{From: new("2026-10-01"), To: new("2026-10-01")}), "2:1 2:2 ")
	equal(t, "BIL-01/S229 the day when it came", say(saleapi.ListForOwnerParams{From: new("2026-12-29"), To: new("2026-12-29")}), "3:1 ")
	people := func(page saleapi.OwnerListPage) (all string) {
		for _, one := range page.People {
			all += fmt.Sprint(one.Topic, ":", *one.StaffId, ":", one.BillCount, ":", *one.AmountSatang, ":", one.IsAmountPartial, " ")
		}
		return all
	}
	all := s.forOwner(t, manager, now, week)
	equal(t, "BIL-01/S229 BIL-01/S233 the sums, of each topic", people(all), fmt.Sprintf("discount:3:2:159:false discount:4:1:7:true below_cost:3:1:%d:false ", secretCost+11+onPage))
	last := all.Items[onPage-1]
	equal(t, "BIL-01/S232 who may see costs", fmt.Sprint(len(all.Items), last.Topic, *last.Line, all.Next != nil), fmt.Sprintf("%d%s%d true", onPage, saleapi.BelowCost, onPage-5))
	week.Page = all.Next
	equal(t, "BIL-01/S230 and the rest", fmt.Sprint(len(s.forOwner(t, manager, now, week).Items)), "7")
	week.Page = nil
	week.Topic = new(saleapi.Discount)
	equal(t, "BIL-01/S233 only discounts, and the sums stay", say(week)+people(s.forOwner(t, manager, now, week)), "3:1 2:1 2:2 1:1 1:2 "+people(all))
	week.Topic = new(saleapi.BelowCost)
	its := s.forOwner(t, manager, now, week)
	equal(t, "BIL-01/S233 only what is below its cost", fmt.Sprint(len(its.Items), its.Items[0].BillId, *its.Items[0].AmountSatang, its.Next != nil), fmt.Sprintf("%d 5 %d true", onPage, secretCost))

	// All that somebody without the right can ask gets the same as if there were none, letter by letter.
	own := noCosts
	own.Staff, own.onlyOwn = 3, true
	asks := func() (all string) {
		for _, who := range []viewer{noCosts, own, {Actor: branch}} {
			for _, p := range []saleapi.ListForOwnerParams{{}, {Topic: new(saleapi.Discount)}, {Topic: new(saleapi.BelowCost)}, {StaffId: new(int64(3))}, {SellerId: new(int64(3))}, {Page: new("1798426800000000.5.3.below_cost")}} {
				all += body(s.forOwner(t, who, now, p)) + "\n"
			}
		}
		return all
	}
	seen := asks()
	ownCosts := own
	ownCosts.seesCosts = true
	equal(t, "BIL-01/S232 only of their own bills", people(s.forOwner(t, ownCosts, now, saleapi.ListForOwnerParams{Topic: new(saleapi.BelowCost)})), fmt.Sprintf("discount:3:3:160:false below_cost:3:1:%d:false ", secretCost+11+onPage))
	ownCosts.Staff = 4
	equal(t, "BIL-01/S232 not of those of others", people(s.forOwner(t, ownCosts, now, saleapi.ListForOwnerParams{})), "discount:4:1:7:true ")
	s.run(t, "delete from sale.sale_review where topic = 'below_cost'")
	equal(t, "BIL-01/S232 no sign of a cost", seen, asks())
	if strings.Contains(seen, "76543") || strings.Contains(seen, "below") {
		t.Errorf("BIL-01/S232 %s", seen)
	}
}
