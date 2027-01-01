package sale

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// ended says that so many of a backorder will never come.
func (s shop) ended(t *testing.T, backorder int64, qty int32) {
	t.Helper()
	s.run(t, fmt.Sprintf("insert into stock.backorder_drop (shop_id, backorder_id, qty, kind, event_id, reason, created_by) values (1, %d, %d, 'not_coming', gen_random_uuid(), 'นับผิด สมมติ', 1)", backorder, qty))
}

// waitAgain takes back the last one of these, without what came back since.
func (s shop) waitAgain(t *testing.T) {
	t.Helper()
	s.run(t, `insert into stock.backorder_drop (shop_id, backorder_id, qty, kind, undoes_id, event_id, reason, created_by) select 1, e.backorder_id, e.qty - coalesce((select sum(d.qty) from stock.backorder_drop d where d.undoes_id = e.id), 0),
		'waits_again', e.id, gen_random_uuid(), 'มาแล้ว สมมติ', 2 from stock.backorder_drop e where e.kind = 'not_coming' order by e.id desc limit 1`)
}

func TestWhatEndedComesBackToTheBill(t *testing.T) {
	const no = "RF-RX-2569-12-A-000001-"
	for name, steps := range map[string][][2]string{ // of 5 pieces, 2 were of a lot. After each: what can come back without a lot, and of the lot, and what waits
		"BUY-04/S93 all of it, and the whole bill": {{"end 3", "3 2 1:0"}, {"void 3", no + "1 5000 0 0 1:0"}},
		"BUY-04/S93 a part, and the whole bill":    {{"end 2", "3 2 1:1"}, {"void 3", no + "1 5000 0 0 1:0"}},
		"BUY-04/S93 back first":                    {{"back 2", no + "1 2000 1 2 1:1"}, {"end 1", "1 2 1:0"}, {"back 1", no + "2 1000 0 2 1:0"}, {"back 1", "returned_too_many 1 0 2 1:0"}},
		"BUY-04/S93 what waits goes first":         {{"end 2", "3 2 1:1"}, {"back 1", no + "1 1000 2 2 1:0"}, {"back 3", "returned_too_many 1 2 2 1:0"}, {"back 2", no + "2 2000 0 2 1:0"}},
		"BUY-04/S93 taken back after a return":     {{"end 3", "3 2 1:0"}, {"back 1", no + "1 1000 2 2 1:0"}, {"again 0", "2 2 1:2"}, {"back 2", no + "2 2000 0 2 1:0"}},
		"BUY-04/S93 a return of before 00115":      {{"back 1", no + "1 1000 2 2 1:2"}, {"old 3", "2 2 1:3"}, {"end 2", "2 2 1:1"}, {"back 2", no + "2 2000 0 2 1:0"}},
	} {
		s := setup(t)
		s.receive(t, 1, 2, 2, nil, nil)
		s.record(t, till, 1, bill(1, soaps(5, 1000)))
		went := s.rows(t, moved)
		for i, step := range steps {
			what, qty, got := "", int32(0), ""
			_, _ = fmt.Sscan(step[0], &what, &qty)
			switch what {
			case "end":
				s.ended(t, 1, qty)
			case "again":
				s.waitAgain(t)
			case "old": // it dropped nothing
				s.run(t, fmt.Sprint("delete from stock.backorder_drop; update stock.backorder_left set qty = ", qty))
			case "back":
				got = s.gives(t, till, 1, byte(i+1), asks(int64(qty)*1000, without(1, qty, unsellable))) + " "
			case "void":
				equal(t, name+": no lot moved before", s.rows(t, moved), went)
				got = s.gives(t, till, 1, byte(i+1), voids(asks(5000, back(1, 1, 2, sellable), without(1, qty, unchecked)))) + " "
			}
			l := s.returnsOf(t, 1).Lines[0]
			equal(t, fmt.Sprint(name, ", step ", i+1, " ", step[0]), fmt.Sprint(got, l.LacksQty, " ", l.Lots[0].LeftQty, " ", s.rows(t, waiting)), step[1])
		}
	}
}

func TestTheOwnerSeesWhatEnded(t *testing.T) {
	s := setup(t)
	s.record(t, till, 1, bill(1, pieces(1, 3)))
	s.ended(t, 1, 2)
	s.waitAgain(t)
	s.ended(t, 1, 1)
	s.run(t, "update stock.backorder_drop set created_at = '2026-12-27 23:59+07' where id = 1; update stock.backorder_drop set created_at = '2026-12-28 00:00+07' where id > 1")
	say := func(who viewer, from, to string) string {
		page := s.forOwner(t, who, time.Date(2026, 12, 28, 23, 0, 0, 0, thai), saleapi.ListForOwnerParams{From: &from, To: &to, Topic: new(saleapi.Discount)})
		all := fmt.Sprint(page.BackorderEnds.Count)
		for _, one := range page.BackorderEnds.Latest {
			all += fmt.Sprint(", ", one.Id, " ", body(one.StaffName), " ", one.Undoes != nil, " ", one.TradeName, " ", one.Qty, " ", one.Reason)
		}
		return all
	}
	who, product := body(s.rows(t, "select name from org.staff where id = 1")), s.rows(t, "select trade_name from catalog.product where id = 1")
	first, last := fmt.Sprintf(", 1 %s false %s 2 นับผิด สมมติ", who, product), fmt.Sprintf(", 3 %s false %s 1 นับผิด สมมติ, 2 null true %s 2 มาแล้ว สมมติ", who, product, product) // 2 has no role in this shop
	equal(t, "BUY-04/S59 both days, whatever is filtered", say(manager, "2026-12-27", "2026-12-28"), "3"+last+first)
	equal(t, "BUY-04/S59 one day", say(manager, "2026-12-27", "2026-12-27")+"|"+say(manager, "2026-12-28", "2026-12-28"), "1"+first+"|2"+last)
	own := manager
	own.onlyOwn = true
	equal(t, "BUY-04/S59 only what they said themselves", say(own, "2026-12-27", "2026-12-28"), "2"+strings.Split(last, ", 2 ")[0]+first)
	equal(t, "BUY-04/S59 another shop", say(viewer{Actor: db.Actor{Shop: 2, Staff: 2}}, "2026-12-27", "2026-12-28"), "0")

	s.record(t, till, 2, bill(2, pieces(1, 60)))
	s.run(t, `insert into stock.backorder_drop (shop_id, backorder_id, qty, kind, event_id, reason, created_by, created_at) select 1, 2, 1, 'not_coming', gen_random_uuid(), 'x', 1, '2026-12-28 12:00+07' from generate_series(1, 51)`)
	for page, want := range map[string]string{"": "53 50", "1798426800000000.5.3.below_cost": "none"} {
		p, got := saleapi.ListForOwnerParams{From: new("2026-12-28"), To: new("2026-12-28")}, "none"
		if page != "" {
			p.Page = &page
		}
		if ends := s.forOwner(t, manager, time.Date(2026, 12, 28, 23, 0, 0, 0, thai), p).BackorderEnds; ends != nil {
			got = fmt.Sprint(ends.Count, " ", len(ends.Latest))
		}
		equal(t, "BUY-04/S59 how many there are, only on the first page: "+page, got, want)
	}
}

func TestTheOwnerSeesWhoChoseALot(t *testing.T) {
	s := setup(t)
	s.record(t, till, 1, bill(1, pieces(1, 9)))
	s.receive(t, 1, 2, 9, nil, new(int64(7654321)))
	const chose = "insert into stock.backorder_fill (shop_id, event_id, backorder_id, lot_id, qty, unfit, created_at, created_by) select 1, gen_random_uuid(), 1, 1, %d, '{%s}', '%s', %d from generate_series(1, %d)"
	s.run(t, fmt.Sprintf(chose, 1, "expired_before_sale,named_other_lot", "2026-12-27 23:59:59+07", 1, 1)+";"+fmt.Sprintf(chose, 2, "box_day_differs", "2026-12-28 00:00+07", 2, 1)+";"+fmt.Sprintf(chose, 3, "", "2026-12-28 01:00+07", 1, 1)+";"+
		fmt.Sprintf(chose, 4, "received_after_sale", "2026-12-28 23:59:59+07", 1, 1)+";"+fmt.Sprintf(chose, 5, "received_after_sale", "2026-12-29 00:00+07", 1, 51))
	now := time.Date(2026, 12, 29, 23, 0, 0, 0, thai)
	say := func(who viewer, from, to string) string {
		page := s.forOwner(t, who, now, saleapi.ListForOwnerParams{From: &from, To: &to, Topic: new(saleapi.Discount), StaffId: new(int64(9))})
		all := fmt.Sprint(page.LotChoices.Count)
		for _, one := range page.LotChoices.Latest {
			all += fmt.Sprint(", ", one.StaffId, " ", body(one.StaffName), " ", one.TradeName, " ", body(one.LotNo), " ", one.Qty, one.BaseUnit, " ", one.Unfit)
		}
		if strings.Contains(body(page.LotChoices), "7654321") {
			t.Error("BUY-04/S126 the answer has what the lot cost")
		}
		return all
	}
	who := body(s.rows(t, "select name from org.staff where id = 1"))
	first, other, last := ", 1 "+who+" Made-up A null 1เม็ด [expired_before_sale named_other_lot]", ", 2 null Made-up A null 2เม็ด [box_day_differs]", ", 1 "+who+" Made-up A null 4เม็ด [received_after_sale]" // 2 has no role in this shop
	equal(t, "BUY-04/S124 BUY-04/S126 by the Thai day on which they chose, the last first, and after them what only came after the sale, whatever is filtered", say(manager, "2026-12-27", "2026-12-28"), "3"+other+first+last)
	equal(t, "BUY-04/S126 one day", say(manager, "2026-12-27", "2026-12-27")+"|"+say(manager, "2026-12-28", "2026-12-28"), "1"+first+"|2"+other+last)
	own := manager
	own.onlyOwn = true
	equal(t, "BUY-04/S126 only what they chose themselves, though they sold all of it", say(own, "2026-12-27", "2026-12-28"), "2"+first+last)
	equal(t, "BUY-04/S126 another shop", say(viewer{Actor: db.Actor{Shop: 2, Staff: 2}}, "2026-12-27", "2026-12-28"), "0")
	equal(t, "BUY-04/S127 no more than 50, and how many there are", fmt.Sprint(strings.Count(say(manager, "2026-12-29", "2026-12-29"), ", "), " ", say(manager, "2026-12-29", "2026-12-29")[:2]), "50 51")
	equal(t, "BUY-04/S127 what one press for a receipt added hides none of the others", fmt.Sprint(strings.HasPrefix(say(manager, "2026-12-27", "2026-12-29"), "54"+other+first+", ")), "true")
	if next := s.forOwner(t, manager, now, saleapi.ListForOwnerParams{Page: new("1798426800000000.5.3.discount")}); next.LotChoices != nil {
		t.Error("BUY-04/S127 it is also on the next page")
	}
}

func TestTheBillSaysWhatStillWaits(t *testing.T) {
	s := withClosers(t)
	s.send(t, 1, event(1), "1", body(bill(1, pieces(1, 3))))
	says := func(what, want string) {
		t.Helper()
		equal(t, "BUY-04/S101 "+what, fmt.Sprint(s.shown(t, 1), "|", s.returnsOf(t, 1).Lines[0].LacksQty), want)
	}
	s.ended(t, 1, 1)
	says("some of it ended", "false true true short|3")
	s.ended(t, 1, 2)
	says("all of it ended, and can still come back", "false true false short|3")
	s.waitAgain(t)
	says("the end is taken back", "false true true short|3")
}

// Each of two lots had 1 of the 3 that a bill says, so 2 wait for each.
func TestADeviceBringsBackWhatEnded(t *testing.T) {
	const byLot, drops = "select concat(b.claimed_lot, ':', l.qty) from stock.backorder_left l join stock.backorder b on b.id = l.backorder_id order by b.claimed_lot", "select concat_ws(' ', b.claimed_lot, d.qty, d.apart, d.undoes_id) from stock.backorder_drop d join stock.backorder b on b.id = d.backorder_id where d.kind = 'returned' order by d.id"
	s := setup(t)
	s.receive(t, 1, 1, 1, nil, nil)
	s.receive(t, 2, 1, 1, nil, nil)
	s.record(t, till, 1, bill(1, pieces(1, 6, 1, 3, 2, 3)))
	s.ended(t, 2, 1)
	s.ended(t, 1, 1)
	equal(t, "BUY-04/S100 what waits for the lot", s.alone(t, 1, back(1, 2, 2, unsellable))+" "+s.rows(t, byLot)+"|"+s.rows(t, drops), "ok 1:1, 2:0|2 1 1")
	equal(t, "BUY-04/S100 what ended of it", s.alone(t, 2, back(1, 2, 1, unsellable))+" "+s.rows(t, byLot)+"|"+s.rows(t, drops)+"|"+s.rows(t, whyLook), "ok 1:1, 2:0|2 1 1, 2 1 1 1|")
	equal(t, "BUY-04/S100 what waits for the other lot stays, and what ended of it", s.alone(t, 3, back(1, 2, 1, unsellable))+" "+s.rows(t, byLot)+"|"+s.rows(t, drops)+"|"+s.rows(t, whyLook), "ok 1:1, 2:0|2 1 1, 2 1 1 1|return_too_many 1, return_amount_other")
}
