package sale

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func overrides(page saleapi.OwnerListPage) (all string) {
	for _, one := range page.Items {
		if one.Topic == saleapi.Override {
			all += fmt.Sprint(one.BillId, ":", body(one.StaffId), ":", one.IsUnproven, ":", body(one.Line), ":", body(one.AmountSatang), " ")
		}
	}
	all += "|"
	for _, one := range page.People {
		if one.Topic == saleapi.Override {
			all += fmt.Sprint(" ", body(one.StaffId), ":", one.BillCount, ":", one.IsUnproven, ":", body(one.AmountSatang), ":", one.IsAmountPartial)
		}
	}
	return all
}

func TestTheOwnerSeesWhoSoldOnPastAGate(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	s.isUsedBy(t, 3)
	drug, pin := sells(3, box()), 0
	send := func(n byte, b Bill, result string, staff int64, gates ...[]int) {
		for _, its := range gates {
			pin++
			of := asSeen(fmt.Sprintf("%02x000000-0000-0000-0000-000000000000", n), b, staff, its...)
			s.entered(t, pin, staff, june, result, false, body(of))
			b.Approvals = append(b.Approvals, of.with(pin)...)
		}
		s.reasons(t, n, b)
	}
	lost := with(drug, func(b *Bill) { b.SoldAt = "x" })
	send(1, drug, "right", 4, []int{ofControlled, ofAllergy})
	send(2, drug, "right", 4, []int{ofControlled, ofInteraction})
	send(3, drug, "right", 4, []int{ofControlled, ofWarfarin, ofDiscount})
	send(4, drug, "wrong", 4, []int{ofAllergy})
	send(5, drug, "right", 4, []int{ofAllergy}, []int{ofAllergy, ofInteraction})
	send(6, drug, "right", 1, []int{ofInteraction}) // who may not
	send(7, lost, "right", 4, []int{ofAllergy})
	send(8, drug, "right", 4)
	page := s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{})
	equal(t, "BIL-01/S245 BIL-01/S247 who, and whether the server could make sure", overrides(page),
		"7:4:true:null:null 6:1:true:null:null 5:4:false:null:null 4:4:true:null:null 2:4:false:null:null 1:4:false:null:null | 4:3:false:null:false 4:2:true:null:false 1:1:true:null:false")
	equal(t, "BIL-01/S245 nothing more is kept", s.rows(t, "select count(*) from sale.sale_review"), "0")
	same := func(bill int64) string {
		for _, one := range page.Items {
			if one.BillId == bill {
				return regexp.MustCompile(`"(billId|receivedAt)":("[^"]*"|\d+)`).ReplaceAllString(body(one), "")
			}
		}
		return "none"
	}
	equal(t, "BIL-01/S246 gate 7 is told as gate 6 is", same(2), same(1))
	if text := body(page); strings.Contains(text, "gate") || strings.Contains(text, "why") || strings.Contains(text, "Made-up") {
		t.Errorf("BIL-01/S246 %s", text)
	}
	for what, one := range map[string]struct {
		p    saleapi.ListForOwnerParams
		want int
	}{"topic": {saleapi.ListForOwnerParams{Topic: new(saleapi.Override)}, 6}, "person": {saleapi.ListForOwnerParams{Topic: new(saleapi.Override), StaffId: new(int64(1))}, 1},
		"another topic": {saleapi.ListForOwnerParams{Topic: new(saleapi.Discount)}, 0}, "seller": {saleapi.ListForOwnerParams{SellerId: new(int64(4))}, 0}} {
		its := s.forOwner(t, manager, time.Now(), one.p)
		if len(its.Items) != one.want || body(its.People) != body(page.People) {
			t.Errorf("BIL-01/S248 by %s: %s", what, body(its))
		}
	}
}

// passed is a bill of 2 Dec 2026 in which two people went past a gate, one of them twice, and which has a discount and four lines with one too. So a page ends between the two people, if they had the same place.
const passed = `insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, parties, content, bill_no, seller_id, sold_at, created_at) select 1, 1, gen_random_uuid(), 1, '{1,3,4}',
		'{"approvals":[{"staff":4,"gates":[6]},{"staff":1,"gates":[4,7]},{"staff":4,"gates":[7]},{"staff":3,"gates":[4]},{"staff":3,"gates":null}]}', '', 3, '2026-12-02 09:00+07', '2026-12-02 09:00+07' from generate_series(1, 21);
	insert into sale.sale_line (shop_id, sale_id, position, printed_name, unit_name, factor, qty) select 1, id, n, 'สมมติ', 'สมมติ', 1, 1 from sale.sale, generate_series(1, 4) n;
	insert into sale.sale_review (shop_id, sale_id, line_id, topic, staff_id, amount) select 1, sale_id, id, 'discount', 3, 5 from sale.sale_line union all select 1, id, null, 'discount', 3, 7 from sale.sale`

func TestPagesOfWhoSoldOnPastAGate(t *testing.T) {
	s := setup(t)
	s.run(t, "alter table sale.sale_review disable trigger keep; alter table sale.sale_line disable trigger keep; "+passed)
	now, p, seen, sizes := time.Date(2026, 12, 3, 9, 0, 0, 0, thai), saleapi.ListForOwnerParams{}, map[string]int{}, ""
	for {
		page := s.forOwner(t, manager, now, p)
		sizes += fmt.Sprint(len(page.Items), " ")
		for _, one := range page.Items {
			seen[fmt.Sprint(one.BillId, one.Topic, body(one.StaffId), body(one.Line))]++
		}
		if p.Page = page.Next; p.Page == nil {
			equal(t, "BIL-01/S248 the sums, on the last page too", overrides(saleapi.OwnerListPage{People: page.People}), "| 1:21:false:null:false 4:21:false:null:false")
			break
		}
	}
	for what, n := range seen {
		if n != 1 {
			t.Errorf("BIL-01/S248 %s is there %d times", what, n)
		}
	}
	equal(t, "BIL-01/S248 each once", fmt.Sprint(len(seen), " in ", sizes), "147 in 50 50 47 ")
}

func TestHowOftenHistoryWasNotAskedFor(t *testing.T) {
	s := setup(t)
	s.run(t, more+`; alter table sale.sale_line disable trigger keep; alter table sale.sale_check disable trigger keep;
		insert into catalog.product (organization_id, trade_name, needs_pharmacist, kind, kind_by, kind_at) values (1, 'Made-up C', false, 'supplement', 1, now()), (1, 'Made-up D', false, 'herbal', 1, now());
		create temp table its as select * from (values (1, 3, '{1,1}'::bigint[], 'none', null, 28), (1, 3, '{2,4}', 'some', null, 28), (1, 3, '{1}', 'all', null, 28), (1, 3, '{1}', null, null, 28), (1, 3, '{1}', 'all', 'rules_other', 28), (1, 3, '{1}', '', 'gates_unreadable', 28),
			(1, 3, '{2}', null, null, 28), (1, 3, '{3}', 'none', null, 28), (1, 4, '{1}', 'all', null, 28), (1, null, '{4}', 'none', null, 28), (1, 3, '{1}', 'none', null, 20), (2, 2, '{1}', 'none', null, 28)) v (shop, seller, products, asked, doubt, day);
		insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at, created_at) select shop, h.legal_entity_id, gen_random_uuid(), (select min(id) from org.device where shop_id = shop),
			case when asked is null then '{}' else json_build_object('checked', json_build_object('asked', asked, 'lines', null)) end, '', seller, make_timestamptz(2026, 12, day, 9, 0, 0, '+07'), make_timestamptz(2026, 12, day, 9, 0, 0, '+07') from its join org.shop h on h.id = shop order by its.ctid;
		insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty) select s.shop_id, s.id, p.n, p.id, 'สมมติ', 'สมมติ', 1, 1 from (select *, row_number() over (order by id) as nth from sale.sale) s join (select *, row_number() over (order by ctid) as nth from its) i using (nth), unnest(i.products) with ordinality p (id, n);
		insert into sale.sale_check (shop_id, sale_id, why) select s.shop_id, s.id, i.doubt from (select *, row_number() over (order by id) as nth from sale.sale) s join (select *, row_number() over (order by ctid) as nth from its) i using (nth) where i.doubt is not null`)
	now := time.Date(2026, 12, 28, 23, 0, 0, 0, thai)
	week := saleapi.ListForOwnerParams{From: new("2026-12-22")}
	say := func(who viewer, p saleapi.ListForOwnerParams) (all string) {
		for _, one := range *s.forOwner(t, who, now, p).Asked {
			all += fmt.Sprint(body(one.SellerId), ":", one.BillCount, ":", one.NoneCount, ":", one.SomeCount, ":", one.UnknownCount, " ")
		}
		return all
	}
	own := manager
	own.Staff, own.onlyOwn = 4, true
	const all = "3:6:1:1:3 null:1:1:0:0 4:1:0:0:0 "
	equal(t, "BIL-01/S249 BIL-01/S250 of each who sold a drug or a herbal: all, nothing asked, some, not known", say(manager, week), all)
	equal(t, "BIL-01/S249 the days", say(manager, saleapi.ListForOwnerParams{To: new("2026-12-20")}), "3:1:1:0:0 ")
	filtered := week
	filtered.Topic, filtered.SellerId, filtered.StaffId = new(saleapi.InDate), new(int64(4)), new(int64(4))
	equal(t, "BIL-01/S253 whatever is filtered", say(manager, filtered), all)
	equal(t, "BIL-01/S253 only their own", say(own, week), "4:1:0:0:0 ")
	equal(t, "BIL-01/S253 another shop", say(viewer{Actor: branch}, week), "2:1:1:0:0 ")
	week.Page = new("1798426800000000.5.3.discount")
	if page := s.forOwner(t, manager, now, week); page.Asked != nil || page.Shifts != nil {
		t.Errorf("BIL-01/S253 a later page has them: %s", body(page))
	}
}

func TestShiftsThatTheProgramOpened(t *testing.T) {
	s := setup(t)
	of := func(shift int, day string, staff int, text string) string {
		return strings.NewReplacer(event(900), event(shift), "2026-08-01", day, `"staffId":1`, fmt.Sprintf(`"staffId":%d`, staff)).Replace(text)
	}
	const byProgram, counted = `,"amountSatang":null,"isByProgram":true`, `,"amountSatang":100000`
	s.takes(t, till, aShift...) // the program opened it, somebody counted, and then it was opened again
	s.takes(t, till, of(901, "2026-08-02", 1, inShift(21, "open", byProgram)), of(901, "2026-08-02", 1, inShift(22, "close", counted)), of(901, "2026-08-02", 1, inShift(23, "count", counted)),
		of(902, "2026-08-03", 2, inShift(24, "open", byProgram)), of(903, "2026-08-04", 1, inShift(25, "open", `,"amountSatang":5,"isByProgram":false`)))
	say := func(who viewer, p saleapi.ListForOwnerParams) string {
		page := s.forOwner(t, who, time.Now(), p)
		all := fmt.Sprint(page.Shifts.Count, len(page.Items), len(page.People), page.Next == nil)
		for _, one := range page.Shifts.Latest {
			all += fmt.Sprint(" ", one.Id, ":", one.DeviceName, ":", body(one.StaffId), ":", one.OpenedAt.In(thai).Format("01-02"), ":", one.IsCounted)
		}
		return all
	}
	day := func(from, to string) saleapi.ListForOwnerParams {
		return saleapi.ListForOwnerParams{From: &from, To: &to}
	}
	const all = "3 0 0 true 11:หน้าร้าน:2:08-03:false 8:หน้าร้าน:1:08-02:false 1:หน้าร้าน:1:08-01:true"
	equal(t, "BIL-01/S251 BIL-01/S252 those that came lately", say(manager, saleapi.ListForOwnerParams{}), all)
	equal(t, "BIL-01/S251 of the day", say(manager, day("2026-08-02", "2026-08-02")), "1 0 0 true 8:หน้าร้าน:1:08-02:false")
	equal(t, "BIL-01/S253 whatever is filtered", say(manager, saleapi.ListForOwnerParams{Topic: new(saleapi.Discount), StaffId: new(int64(9))}), all)
	own := manager
	own.Staff, own.onlyOwn = 2, true
	equal(t, "BIL-01/S253 only in their own name", say(own, saleapi.ListForOwnerParams{}), "1 0 0 true 11:หน้าร้าน:2:08-03:false")
	equal(t, "BIL-01/S253 another shop", say(viewer{Actor: db.Actor{Shop: 2, Staff: 2}}, saleapi.ListForOwnerParams{}), "0 0 0 true")
	if text := body(s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{}).Shifts); strings.Contains(text, "atang") || strings.Contains(text, "100000") {
		t.Errorf("BIL-01/S252 an amount: %s", text)
	}

	s.run(t, `insert into sale.shift_event (shop_id, device_id, content, event_id, shift_id, device_seq, kind, is_by_program, happened_at, created_at) select 1, 1, 'x', gen_random_uuid(), gen_random_uuid(), 100 + n, 'open', true, '2026-07-01Z', '2026-07-01Z'::timestamptz + n * interval '1 minute' from generate_series(1, 51) n`)
	page := s.forOwner(t, manager, time.Now(), day("2026-07-01", "2026-07-01"))
	if its := page.Shifts.Latest; page.Shifts.Count != 51 || len(its) != onPage || !its[0].ReceivedAt.After(its[onPage-1].ReceivedAt) {
		t.Errorf("BIL-01/S251 %d of %d", len(its), page.Shifts.Count)
	}
}

// notAsked is what a device says of a bill of so many lines when nobody asked anything.
func notAsked(lines int) *Checked {
	return &Checked{slices.Repeat([]*CheckedLine{{[]int{}, 1}}, lines), noneAsked}
}

// PostgreSQL reads nothing in a json with this letter, and a bill may have it in any text.
func TestTheOwnerSeesABillWithALetterThatPostgresCannotRead(t *testing.T) {
	s := setup(t)
	s.run(t, more)
	s.isUsedBy(t, 3)
	send := func(n byte, no, name string) {
		b := with(off(sold(pieces(1, 1), soaps(1, 1000)), 400, 200, 200), func(b *Bill) {
			gave(b, 3, 3)
			b.No, b.Shop.Name, b.SoldAt = no, &name, time.Now().Add(-time.Minute).Format(time.RFC3339)
			b.Checked = notAsked(2)
		})
		b.Approvals = asSeen(fmt.Sprintf("%02x000000-0000-0000-0000-000000000000", n), b, 4, ofAllergy).with(int(n))
		s.reasons(t, n, b)
	}
	say := func(p saleapi.ListForOwnerParams, bill int64) (all string) {
		page := s.forOwner(t, manager, time.Now(), p)
		for _, one := range page.Items {
			if one.BillId == bill {
				all += fmt.Sprint(one.Topic, ":", body(one.StaffId), ":", body(one.AmountSatang), " ")
			}
		}
		for _, one := range page.People {
			all += fmt.Sprint(one.Topic, ":", one.BillCount, " ")
		}
		for _, one := range *page.Asked {
			all += fmt.Sprint(one.BillCount, ":", one.NoneCount, ":", one.UnknownCount)
		}
		return all
	}
	send(1, "RX-1", "one")
	equal(t, "BIL-01/S257 without it", say(saleapi.ListForOwnerParams{}, 1), "discount:3:400 override:4:null discount:1 override:1 1:1:0")
	send(2, "RX-2\x00", "one")
	send(3, "RX-3", "\x00\x00\\\x00 \\u0000")
	for bill := int64(2); bill <= 3; bill++ {
		equal(t, "BIL-01/S257 with it", say(saleapi.ListForOwnerParams{}, bill), "discount:3:400 override:4:null discount:3 override:3 3:3:0")
		equal(t, "BIL-01/S257 with it, of a topic", say(saleapi.ListForOwnerParams{Topic: new(saleapi.Override), StaffId: new(int64(4))}, bill), "override:4:null discount:3 override:3 3:3:0")
	}
	equal(t, "BIL-01/S257 the bills are as they came", s.rows(t, `select count(*) from sale.sale where strpos(content::text, '\u0000') > 0`), "2")
	s.run(t, `alter table sale.sale_line disable trigger keep; insert into sale.sale (shop_id, legal_entity_id, event_id, device_id, content, bill_no, seller_id, sold_at) values (1, 1, gen_random_uuid(), 1, '{"checked":{"asked":"none\u0000"}}', '', 3, now());
		insert into sale.sale_line (shop_id, sale_id, position, product_id, printed_name, unit_name, factor, qty) select 1, max(id), 1, 1, 'สมมติ', 'สมมติ', 1, 1 from sale.sale`)
	equal(t, "BIL-01/S257 what has it itself is not known", say(saleapi.ListForOwnerParams{}, 0), "discount:3 override:3 4:3:1")
}

func TestTheOwnerIsToldOfNobodyFromBeforeARestore(t *testing.T) {
	s, from := twice(t, func(shop) {})
	s.run(t, "update catalog.product set kind = null, kind_by = null, kind_at = null where id = 1")
	send := func(n int, from SoldWith, seller, approver int64, lines ...Line) {
		b := with(bill(n, lines...), func(b *Bill) {
			b.SoldAt, b.Seller, b.Checked = time.Now().Format(time.RFC3339), &seller, notAsked(len(lines))
			b.Lines[0].Override, b.Lines[0].OverrideBy, b.Lines[0].From = new(int64(1)), &approver, fromOverride
		})
		b.Approvals = append(asSeen(event(n), b, approver, ofAllergy).with(n), asSeen(event(n), b, 1, ofInteraction).with(50+n)...)
		if got := s.sendWith(t, from, 1, event(n), "A", fmt.Sprint(n), body(b)); !strings.HasPrefix(got, `{"result":"recorded"`) {
			t.Fatal(got)
		}
	}
	send(1, from, 3, 3, pieces(1, 1))
	page := s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{})
	equal(t, "BIL-01/S258 not the new person with that number", overrides(page), "1:null:false:null:null 1:1:true:null:null | 1:1:true:null:false null:1:false:null:false")
	for _, one := range page.Items {
		if one.Topic == saleapi.Discount && one.StaffId != nil || strings.Contains(body(one), "หลังกู้") {
			t.Errorf("BIL-01/S258 %s", body(one))
		}
	}
	equal(t, "BIL-01/S258 nor when somebody looks for the new one", body(s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{StaffId: new(int64(3))}).Items), "[]")
	say := func() (all string) {
		for _, one := range *s.forOwner(t, manager, time.Now(), saleapi.ListForOwnerParams{}).Asked {
			all += fmt.Sprint(body(one.SellerId), ":", one.BillCount, ":", one.NoneCount, ":", one.UnknownCount, " ")
		}
		return all
	}
	equal(t, "BIL-01/S258 who sold is not known either", say(), "null:1:1:0 ")
	send(2, from, 1, 1, other(3, 4, 1))
	send(3, from, 1, 1, other(3, 4, 1), pieces(1, 1))
	equal(t, "BIL-01/S259 only a product that is not known, and with one that is", say(), "1:2:1:1 null:1:1:0 ")
}
