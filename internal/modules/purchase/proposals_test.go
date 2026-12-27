package purchase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	decided = "select concat_ws(' ', price_id, is_taken, coalesce(reason, '-'), created_by) from purchase.goods_receipt_price_decision order by price_id"
	setOne  = "insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, 1, 'retail', 1, "
)

// waits is what waits for a decision in shop 1.
func (s *Service) waits(t *testing.T) []purchaseapi.PriceProposal {
	t.Helper()
	page, err := s.proposals(t.Context(), till.Actor, nil)
	if err != nil {
		t.Fatal(err)
	}
	return page.Proposals
}

// inShort is the unit of each, what the shop asks now, what it is to ask, and whether that is unusual.
func inShort(t *testing.T, all []purchaseapi.PriceProposal) string {
	t.Helper()
	said := []string{}
	for _, p := range all {
		said = append(said, strings.ReplaceAll(fmt.Sprint(p.Unit.UnitId, " ", inJSON(t, p.NowSatang), ">", p.PriceSatang, " ", inJSON(t, p.IsUnusual)), "null", "-"))
	}
	return strings.Join(said, ", ")
}

// taken is a decision by somebody whose screen shows this.
func taken(p purchaseapi.PriceProposal) purchaseapi.PriceDecision {
	return purchaseapi.PriceDecision{IsTaken: true, Seen: &purchaseapi.PriceProposalSeen{NowSatang: p.NowSatang, PriceSatang: p.PriceSatang, IsUnusual: p.IsUnusual}}
}

// takes is also for two at once: whatever goes wrong is in the answer.
func (s *Service) takes(t *testing.T, who db.Actor, p purchaseapi.PriceProposal) string {
	err := s.decide(t.Context(), who, p.Id, taken(p))
	if _, is := errors.AsType[*problem.Problem](err); err != nil && !is {
		return err.Error()
	}
	return refused(t, err)
}

func (s *Service) declines(t *testing.T, who db.Actor, id int64, reason *string) string {
	t.Helper()
	return refused(t, s.decide(t.Context(), who, id, purchaseapi.PriceDecision{Reason: reason}))
}

// proposing has 10 boxes that came for so much, and these new prices that wait. A tablet is 2.00 and a box 20.00.
func proposing(t *testing.T, all ...purchaseapi.GoodsReceiptNewPrice) (*Service, *pgxpool.Pool, []purchaseapi.PriceProposal) {
	t.Helper()
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	s.came(t, till, priced(billOf(boxes(10, 10000)), all...))
	waits := s.waits(t)
	if len(waits) != len(all) {
		t.Fatalf("%d wait, want %d", len(waits), len(all))
	}
	return s, pool, waits
}

func TestPricesThatWait(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	run(t, pool, setOne+"300, '2099-01-01T00:00:00Z', 1)")
	d := priced(billOf(boxes(10, 10000)), perTablet(200, 250), perBox(2000, 2000))
	one := s.begin(t, helper, d)
	if _, err := s.changeReceipt(t.Context(), till.Actor, one.Id, 1, priced(d, perTablet(200, 260), perBox(2000, 2000))); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-01/S80 a draft", len(s.waits(t)), 0)
	equal(t, "confirmed", s.tried(t, till.Actor, one.Id, 2), "1 proposed, 2 same")
	set := newPrices{perBox(2000, 2100)}
	equal(t, "set at once", s.triedWith(t, till.Actor, s.begin(t, helper, priced(billOf(boxes(10, 10000)), set...)).Id, 1, &set), "2 set")
	equal(t, "BUY-01/S80 the others do not wait", inShort(t, s.waits(t)), "1 200>260 false")
	p := s.waits(t)[0]
	equal(t, "BUY-01/S80 all about it", fmt.Sprint(p.ReceiptId, p.ReceiptNo == *s.receipt(t, one.Id).ReceiptNo, p.ProductId, p.TradeName, unitText(p.Unit), unitText(*p.UnitNow), *p.ThenSatang, *p.NowSatang, p.PriceSatang, *p.Next.PriceSatang, p.Next.StartsAt.Year(), *p.IsUnusual, *p.KeyedBy, *p.SavedBy),
		"1 true 1Made-up Aเม็ด (1 เม็ด)เม็ด (1 เม็ด)200 200 260 300 2099 falseสมมติ ผู้ช่วยสมมติ เจ้าของ")

	run(t, pool, "insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) select 1, 1, 'หน่วยสมมติ ' || n, n, false from generate_series(201, 260) n")
	many := newPrices{}
	for i := range int32(60) {
		many = append(many, purchaseapi.GoodsReceiptNewPrice{ProductId: 1, UnitId: 5 + int64(i), UnitName: fmt.Sprint("หน่วยสมมติ ", 201+i), UnitFactor: 201 + i, BaseUnit: "เม็ด", PriceSatang: 50000})
	}
	s.came(t, till, priced(billOf(boxes(10, 10000)), many...))
	seen, before := map[int64]bool{}, (*int64)(nil)
	for _, want := range []int{50, 11} {
		page, err := s.proposals(t.Context(), till.Actor, before)
		if err != nil || len(page.Proposals) != want {
			t.Fatalf("BUY-01/S80 a page of %d: %v, want %d", len(page.Proposals), err, want)
		}
		for _, p := range page.Proposals {
			seen[p.Id] = true
		}
		before = page.Next
		rest, err := s.proposals(t.Context(), till.Actor, &page.Proposals[want-1].Id)
		equal(t, "BUY-01/S80 none of them again", fmt.Sprint(err, len(seen)+len(rest.Proposals)), "<nil> 61")
		s.declines(t, till.Actor, page.Proposals[want-1].Id, nil) // before the next page
	}
	equal(t, "BUY-01/S80 all of them, once", fmt.Sprint(len(seen), before == nil, len(s.waits(t))), "61 true 50")
}

func TestPriceIsTaken(t *testing.T) {
	s, pool, waits := proposing(t, perTablet(200, 250), perBox(2000, 2500))
	run(t, pool, setOne+"300, '2099-01-01T00:00:00Z', 1)")
	was := rows(t, pool, history)
	tablet := waits[slices.IndexFunc(waits, func(p purchaseapi.PriceProposal) bool { return p.Unit.UnitId == 1 })]
	run(t, pool, "alter table catalog.product_price add constraint fail check (price_satang <> 250)")
	equal(t, "BUY-01/S81 it fails", db.Violated(s.decide(t.Context(), helper, tablet.Id, taken(tablet))), "fail")
	run(t, pool, "alter table catalog.product_price drop constraint fail")
	equal(t, "BUY-01/S81 nothing happened", rows(t, pool, decided)+rows(t, pool, history), was)
	equal(t, "BUY-01/S81", s.takes(t, helper, tablet), "")
	equal(t, "BUY-01/S81 the prices", rows(t, pool, history), was+", 1 250 3")
	equal(t, "BUY-01/S81 who", rows(t, pool, decided), fmt.Sprint(tablet.Id, " t - 3"))
	equal(t, "BUY-01/S81 when, and in the audit log", rows(t, pool, "select concat_ws(' ', d.created_at > now() - interval '1 minute', l.action, l.staff_id, count(*)) from purchase.goods_receipt_price_decision d, platform.audit_log l where l.action like 'price_proposal%' group by d.created_at, l.action, l.staff_id"), "t price_proposal.taken 3 2")
	equal(t, "BUY-01/S81 the other waits", inShort(t, s.waits(t)), "2 2000>2500 false")
	asks(t, pool, 2, "2500")
	was = rows(t, pool, history)
	equal(t, "BUY-01/S81 the shop asks it already", s.takes(t, till.Actor, s.waits(t)[0]), "")
	equal(t, "BUY-01/S81 no price more", rows(t, pool, history)+" "+fmt.Sprint(len(s.waits(t))), was+" 0")
}

func TestPriceIsTakenAsItWasSeen(t *testing.T) {
	for _, one := range []struct {
		what, change string
		differ       func(*purchaseapi.PriceProposal)
		now          string
	}{
		{"somebody set another", setOne + "210, clock_timestamp(), 1)", nil, "1 210>250 false"},
		{"there is none any more", setOne + "null, clock_timestamp(), 1)", nil, "1 ->250 false"},
		{"another price now", "", func(p *purchaseapi.PriceProposal) { p.NowSatang = new(int64(199)) }, "1 200>250 false"},
		{"no price now", "", func(p *purchaseapi.PriceProposal) { p.NowSatang = nil }, "1 200>250 false"},
		{"another new price", "", func(p *purchaseapi.PriceProposal) { p.PriceSatang = 240 }, "1 200>250 false"},
		{"another warning", "", func(p *purchaseapi.PriceProposal) { p.IsUnusual = new(true) }, "1 200>250 false"},
		{"no warning known", "", func(p *purchaseapi.PriceProposal) { p.IsUnusual = nil }, "1 200>250 false"},
	} {
		s, pool, waits := proposing(t, perTablet(200, 250))
		run(t, pool, one.change)
		if one.differ != nil {
			one.differ(&waits[0])
		}
		was := rows(t, pool, history)
		says, now := "ตอนนี้ยังไม่มีราคา", s.waits(t)
		if now[0].NowSatang != nil {
			says = "ราคาตอนนี้ " + baht(*now[0].NowSatang)
		}
		if no := inJSON(t, s.decide(t.Context(), till.Actor, waits[0].Id, taken(waits[0]))); !strings.Contains(no, `"price_changed"`) || !strings.Contains(no, says+" · ราคาที่เสนอ 2.50 บาท") {
			t.Errorf("BUY-01/S82 %s: %s", one.what, no)
		}
		equal(t, "BUY-01/S82 nothing changed: "+one.what, rows(t, pool, decided)+rows(t, pool, history), was)
		equal(t, "BUY-01/S82 the list says "+one.what, inShort(t, now), one.now)
		equal(t, "BUY-01/S82 seen, "+one.what, s.takes(t, till.Actor, now[0]), "")
		equal(t, "BUY-01/S82 taken, "+one.what, rows(t, pool, history), was+", 1 250 1")
	}
	s, _, waits := proposing(t, perTablet(200, 250))
	equal(t, "BUY-01/S82 not said what they saw", refused(t, s.decide(t.Context(), till.Actor, waits[0].Id, purchaseapi.PriceDecision{IsTaken: true})), "invalid seen")
}

func TestUnitOfProposalChanged(t *testing.T) {
	const retire = "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2"
	for _, one := range []struct{ what, change, now, code string }{
		{"another name", "update catalog.product_unit set name = 'หีบ' where id = 2", "หีบ (10 เม็ด)", "unit_changed"},
		{"another name of the base unit", "update catalog.product_unit set name = 'แคปซูล' where id = 1", "กล่อง (10 แคปซูล)", "unit_changed"},
		{"another came in its place", retire + "; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, replaces_id) values (1, 1, 'กล่อง', 12, false, 2)", "กล่อง (12 เม็ด)", "unit_changed"},
		{"not used any more", retire, "เลิกใช้", "unit_changed"},
		{"the shop does not sell the product", "insert into catalog.shop_product (shop_id, product_id, suspended, suspended_reason) values (1, 1, true, 'made up')", "กล่อง (10 เม็ด)", ""},
	} {
		for _, isTaken := range []bool{true, false} {
			s, pool, waits := proposing(t, perBox(2000, 2500))
			run(t, pool, one.change)
			was, now := rows(t, pool, history), s.waits(t)[0]
			unit := "เลิกใช้"
			if now.UnitNow != nil {
				unit = unitText(*now.UnitNow)
			}
			equal(t, "BUY-01/S83 the list says "+one.what, unit, one.now)
			if !isTaken {
				equal(t, "BUY-01/S83 declined: "+one.what, s.declines(t, till.Actor, now.Id, nil), "")
				equal(t, "BUY-01/S83 nothing waits: "+one.what, fmt.Sprint(len(s.waits(t)), rows(t, pool, history)), "0"+was)
				continue
			}
			equal(t, "BUY-01/S83 from the page of before: "+one.what, s.takes(t, till.Actor, waits[0]), one.code)
			if one.code != "" {
				no := inJSON(t, s.decide(t.Context(), till.Actor, now.Id, taken(now)))
				equal(t, "BUY-01/S83 "+one.what, strings.Contains(no, one.code) && strings.Contains(no, one.now), true)
				equal(t, "BUY-01/S83 no price: "+one.what, rows(t, pool, decided)+rows(t, pool, history), was)
			}
		}
	}
}

func TestPriceIsDecidedOnce(t *testing.T) {
	s, pool, waits := proposing(t, perTablet(200, 250), perBox(2000, 2500))
	slices.SortFunc(waits, func(a, b purchaseapi.PriceProposal) int { return int(a.Unit.UnitId - b.Unit.UnitId) })
	tablet, box, was := waits[0], waits[1], rows(t, pool, history)
	equal(t, "BUY-01/S84 too long", s.declines(t, till.Actor, box.Id, new(strings.Repeat("ก", 201))), "invalid reason")
	why := taken(box)
	why.Reason = new("สมมติ")
	equal(t, "BUY-01/S84 a reason to take it", refused(t, s.decide(t.Context(), till.Actor, box.Id, why)), "invalid reason")
	equal(t, "BUY-01/S84", s.declines(t, till.Actor, box.Id, new(" แพงไป ")), "")
	equal(t, "BUY-01/S84 no other price, and it waits no more", rows(t, pool, history)+" "+inShort(t, s.waits(t)), was+" 1 200>250 false")
	equal(t, "BUY-01/S81 taken", s.takes(t, till.Actor, tablet), "")
	asks(t, pool, 1, "270")
	const entries = "select count(*)::text from platform.audit_log"
	after, log := rows(t, pool, history)+rows(t, pool, decided), rows(t, pool, entries)
	equal(t, "BUY-01/S85 the same again", s.takes(t, till.Actor, tablet)+s.declines(t, till.Actor, box.Id, new("แพงไป")), "")
	equal(t, "BUY-01/S85 otherwise", s.declines(t, till.Actor, tablet.Id, nil)+" "+s.takes(t, till.Actor, box), "price_decided price_decided")
	equal(t, "BUY-01/S85 another reason", s.declines(t, till.Actor, box.Id, nil), "price_decided")
	equal(t, "BUY-01/S85 somebody else", strings.Contains(inJSON(t, s.decide(t.Context(), helper, box.Id, purchaseapi.PriceDecision{Reason: new("แพงไป")})), `"price_decided","Message":"ข้อเสนอนี้ตัดสินไปแล้ว: สมมติ เจ้าของ ไม่รับ`), true)
	equal(t, "BUY-01/S85 nothing more", rows(t, pool, history)+rows(t, pool, decided)+rows(t, pool, entries), after+log)
}

func TestPriceIsDecidedAtOnce(t *testing.T) {
	const hold = "select from catalog.product where id = 1 for update"
	s, pool, waits := proposing(t, perTablet(200, 250))
	was := rows(t, pool, history)
	got := bothWait(t, pool, hold, func() string { return s.takes(t, till.Actor, waits[0]) }, func() string { return s.takes(t, helper, waits[0]) })
	slices.Sort(got)
	equal(t, "BUY-01/S85 both at once", strings.Join(got, "|"), "|price_decided")
	equal(t, "BUY-01/S85 one price more", strings.Count(strings.TrimPrefix(rows(t, pool, history), was), "250"), 1)

	s, pool, waits = proposing(t, perTablet(200, 250))
	seen := newPrices{perTablet(200, 260)}
	draft := s.begin(t, helper, priced(billOf(boxes(10, 10000)), seen...))
	was = rows(t, pool, history)
	got = bothWait(t, pool, hold, func() string { return s.takes(t, till.Actor, waits[0]) }, func() string { return s.triedWith(t, helper, draft.Id, 1, &seen) })
	now := strings.TrimPrefix(rows(t, pool, history), was)
	if all := strings.Join(got, "|") + now; all != "|price_changed, 1 250 1" && all != "price_changed|1 set, 1 260 3" {
		t.Errorf("BUY-01/S86 with a receipt: %s", all)
	}

	s, pool, waits = proposing(t, perTablet(200, 250))
	got = bothWait(t, pool, "select from catalog.product where id = 1 for no key update; "+setOne+"230, clock_timestamp(), 1)", func() string { return s.takes(t, till.Actor, waits[0]) }, func() string { return s.takes(t, helper, waits[0]) })
	equal(t, "BUY-01/S86 the page with the prices was first", strings.Join(got, " ")+rows(t, pool, decided), "price_changed price_changed")
}

// Neither of the two sets a price, so catalog.SetRetail does not look at the right.
func TestRightToDecideIsTakenAway(t *testing.T) {
	s, pool, _ := proposing(t, perTablet(200, 250), perBox(2000, 2500))
	asks(t, pool, 1, "250")
	asks(t, pool, 2, "2500")
	waits := s.waits(t)
	got := bothWait(t, pool, "select from org.staff where id = 3 for no key update; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'price-on-receipt', false)",
		func() string { return s.takes(t, helper, waits[0]) }, func() string { return s.declines(t, helper, waits[1].Id, nil) })
	equal(t, "BUY-01/S89 the right is gone", strings.Join(got, " ")+rows(t, pool, decided), "forbidden forbidden")
}

func TestProposalsOfManyReceipts(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	first := s.begin(t, helper, priced(billOf(boxes(10, 10000)), perTablet(200, 250)))
	second := s.begin(t, helper, priced(billOf(boxes(10, 10000)), perTablet(200, 260)))
	for _, id := range []int64{second.Id, first.Id} {
		equal(t, "confirmed", s.tried(t, till.Actor, id, 1), "1 proposed")
	}
	waits := s.waits(t)
	equal(t, "BUY-01/S87 the one confirmed last is first", inShort(t, waits), "1 200>250 false, 1 200>260 false")
	equal(t, "BUY-01/S87 taken", s.takes(t, till.Actor, waits[0]), "")
	equal(t, "BUY-01/S87 the other waits", inShort(t, s.waits(t)), "1 250>260 false")
	equal(t, "BUY-01/S87 from the page of before", s.takes(t, till.Actor, waits[1]), "price_changed")
}

func TestUnusualProposal(t *testing.T) {
	s, pool, waits := proposing(t, perTablet(200, 1000)) // a tablet cost 1.00
	equal(t, "BUY-01/S88 much more than it cost", inShort(t, waits), "1 200>1000 true")
	run(t, pool, "insert into org.shop_setting (shop_id, key, value) values (1, 'unusual_markup_times', '11')")
	equal(t, "BUY-01/S88 other limits", s.takes(t, till.Actor, waits[0])+" "+inShort(t, s.waits(t)), "price_changed 1 200>1000 false")
	run(t, pool, "delete from org.shop_setting")
	equal(t, "BUY-01/S88 seen", s.takes(t, helper, waits[0]), "") // who may not see costs

	unknown, free := boxes(10, 10000), boxes(10, 0)
	unknown.LineTotal, free.Qty, free.FreeQty = nil, new(int32(0)), new(int32(10))
	type lines = []purchaseapi.GoodsReceiptLine
	for _, one := range []struct {
		what  string
		lines lines
		price int64
		want  string
	}{
		{"nearly", lines{boxes(10, 10000)}, 999, "false"},
		{"nearly too little", lines{boxes(10, 10000)}, 21, "false"},
		{"too little", lines{boxes(10, 10000)}, 20, "true"},
		{"no cost is known", lines{unknown}, 250, "null"},
		{"only free", lines{free}, 250, "null"},
		{"one of two is not known", lines{boxes(10, 10000), unknown}, 250, "null"},
		{"one of two is unusual", lines{unknown, boxes(10, 1000)}, 250, "true"},
	} {
		s, pool := checking(t)
		asks(t, pool, 1, "200")
		s.came(t, till, priced(billOf(one.lines...), perTablet(200, one.price)))
		equal(t, "BUY-01/S88 "+one.what, inJSON(t, s.waits(t)[0].IsUnusual), one.want)
	}
}

func TestServerCannotChangeADecision(t *testing.T) {
	s, pool, waits := proposing(t, perTablet(200, 250), perBox(2000, 2500))
	equal(t, "declined", s.declines(t, till.Actor, waits[0].Id, nil), "")
	s.came(t, till, priced(billOf(boxes(10, 10000)), perBox(2000, 2000))) // row 3 is what the shop asks already
	was := rows(t, pool, decided)
	const add = "insert into purchase.goods_receipt_price_decision (price_id, is_taken, created_by) values (%d, true, 1)"
	for _, one := range []struct {
		who      db.Actor
		sql, why string
	}{
		{till.Actor, "update purchase.goods_receipt_price_decision set is_taken = true", "permission denied"},
		{till.Actor, "delete from purchase.goods_receipt_price_decision", "permission denied"},
		{till.Actor, fmt.Sprintf(add, waits[0].Id), "goods_receipt_price_decision_once"},
		{till.Actor, fmt.Sprintf(add, 3), "only a proposed price"},
		{other.Actor, fmt.Sprintf(add, waits[1].Id), "only a proposed price"},
	} {
		if err := s.db.Write(t.Context(), one.who, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, priceTaken, ""); err != nil { // or the audit log refuses it first
				return err
			}
			_, err := tx.Exec(ctx, one.sql)
			return err
		}); !strings.Contains(fmt.Sprint(err), one.why) {
			t.Errorf("BUY-01/S90 %s: %v, want %s", one.sql, err, one.why)
		}
	}
	equal(t, "BUY-01/S90", rows(t, pool, decided), was)
}

func TestTokenTellsNoPrice(t *testing.T) {
	s, pool := checking(t)
	asks(t, pool, 1, "200")
	tokens := map[bool]map[string]bool{true: {}, false: {}}
	for _, price := range []int64{250, 1000, 20} { // the last two are unusual
		one := s.begin(t, till.Actor, priced(billOf(boxes(10, 10000)), perTablet(200, price)))
		for _, who := range []receiver{till, assistant} {
			read, err := s.goodsReceipt(t.Context(), who, one.Id)
			if err != nil {
				t.Fatal(err)
			}
			equal(t, "BUY-01/S91 what they see", fmt.Sprint(read.IsMoneyHidden, odd(read.Checks) != ""), fmt.Sprint(who == assistant, who == till && price != 250))
			tokens[who == till][read.Checks.Lines[0].Seen] = true
		}
	}
	equal(t, "BUY-01/S91 tokens", fmt.Sprint(len(tokens[true]), len(tokens[false])), "3 1")
}
