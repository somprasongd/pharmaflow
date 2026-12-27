package purchase

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const links = "select concat_ws(' ', id, status, replaces_id) from purchase.goods_receipt where replaces_id is not null order by id"

func newKey() (key [16]byte) {
	_, _ = rand.Read(key[:])
	return key
}

// corrects answers with the number of the draft, with "again" when it was there, or with the refusal and each line that is
// short. It is also for two at once.
func (s *Service) corrects(t *testing.T, who db.Actor, id int64, key [16]byte, reason *string) string {
	out, short, err := s.correctReceipt(t.Context(), who, id, key, reason)
	if p, is := errors.AsType[*problem.Problem](err); is && len(p.Fields) > 0 {
		return p.Code + " " + p.Fields[0].Name
	} else if is {
		return p.Code + lacking(short)
	} else if err != nil {
		return fmt.Sprint(err)
	} else if !out.Draft.IsNew {
		return fmt.Sprint(out.Draft.Id, " again")
	}
	return fmt.Sprint(out.Draft.Id)
}

// corrected begins a draft in place of a receipt.
func (s *Service) corrected(t *testing.T, who db.Actor, id int64) purchaseapi.GoodsReceiptCorrected {
	t.Helper()
	out, _, err := s.correctReceipt(t.Context(), who, id, newKey(), new(why))
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// linked is what a receipt says about the other one.
func (s *Service) linked(t *testing.T, id int64) string {
	t.Helper()
	one, said := s.receipt(t, id), ""
	for _, l := range []*purchaseapi.GoodsReceiptLink{one.Replaces, one.ReplacedBy} {
		if l == nil {
			said += "-|"
		} else {
			said += fmt.Sprint(l.Id, " ", l.Status, " ", l.ReceiptNo != nil, "|")
		}
	}
	return said
}

func TestCorrectReceipt(t *testing.T) {
	s, pool, id := arrived(t)
	run(t, pool, `select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, mfg_date, exp_date, reason) values (1, 1, 1, 'MADE-UP-NEW', null, '2099-11-30', 'สมมติ')`)
	typed := bought() // and not what the receipt says now that it is confirmed
	typed.Lines[0].LotNo, typed.Lines[0].MadeOn, typed.Lines[0].ExpiresOn = new("MADE-UP-NEW"), nil, new("2099-11-30")
	typed.Lines = append(typed.Lines, free(tablets(5, 0)), productTwo(3, 900))
	stocked := rows(t, pool, inShop)
	draft := s.draft(t, 1, bought())
	for _, one := range []struct {
		what   string
		id     int64
		reason *string
		want   string
	}{{"no reason", id, nil, "invalid reason"}, {"a blank reason", id, new(" - "), "invalid reason"}, {"too long", id, new(strings.Repeat("ก", 201)), "invalid reason"}, {"a draft", draft, new(why), "receipt_draft"}, {"not there", 99, new(why), "receipt_not_found"}} {
		equal(t, "BUY-05/S14 "+one.what, s.corrects(t, till.Actor, one.id, newKey(), one.reason), one.want)
	}
	equal(t, "BUY-05/S14 thrown away", refused(t, s.discardReceipt(t.Context(), till.Actor, draft, 1))+s.corrects(t, till.Actor, draft, newKey(), new(why)), "receipt_not_found")

	run(t, pool, moves(1, "sellable", -23, "sale", "sale.made_up:1"))
	equal(t, "BUY-05/S15 some is gone", s.corrects(t, till.Actor, id, newKey(), new(why)), "goods_gone|0 product 1 MADE-UP-NEW 23 of กล่อง (10 เม็ด)")
	run(t, pool, moves(1, "sellable", 23, "return", "sale.made_up:1"))
	run(t, pool, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on purchase.goods_receipt_line for each row when (new.position = 3) execute function public.fail()`)
	equal(t, "BUY-05/S15 it fails half way", strings.Contains(s.corrects(t, till.Actor, id, newKey(), new(why)), "made up"), true)
	run(t, pool, "drop trigger fail on purchase.goods_receipt_line")
	equal(t, "BUY-05/S15 nothing changed", rows(t, pool, voided)+rows(t, pool, links)+rows(t, pool, inShop)+string(s.receipt(t, id).Status), stocked+"confirmed")

	key := newKey()
	next, _, err := s.correctReceipt(t.Context(), till.Actor, id, key, new(" "+why+" "))
	if err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-05/S14 both", fmt.Sprint(rows(t, pool, voided), rows(t, pool, inShop), " ", next.Draft.IsNew, next.Draft.Status, " ", next.Voided.Reason), fmt.Sprintf("%d 1 %s truedraft %[2]s", id, why))
	equal(t, "BUY-05/S14 the trace", rows(t, pool, fmt.Sprintf("select distinct action from platform.audit_log where entity = 'purchase.goods_receipt_void' or entity = 'purchase.goods_receipt' and entity_id = '%d'", next.Draft.Id)), "goods_receipt.corrected")
	equal(t, "BUY-05/S16 a draft", s.linked(t, id)+" "+s.linked(t, next.Draft.Id), fmt.Sprintf("-|%d draft false| %d voided true|-|", next.Draft.Id, id))
	now := s.receipt(t, next.Draft.Id)
	equal(t, "BUY-05/S17 as it was typed, with the lots of now", inJSON(t, now.Details), inJSON(t, typed))
	equal(t, "BUY-05/S17 the lot", text(now.Details.Lines[0].LotNo, now.Details.Lines[0].MadeOn, now.Details.Lines[0].ExpiresOn, now.Details.Lines[1].LotNo), "MADE-UP-NEW ? 2099-11-30 ?")
	equal(t, "BUY-05/S19 sent again", s.corrects(t, till.Actor, id, key, new(why)), fmt.Sprint(next.Draft.Id, " again"))
	equal(t, "BUY-05/S19 the key of another", s.corrects(t, till.Actor, id, [16]byte{1}, new(why)), "request_reused")
	equal(t, "BUY-05/S19 to begin another draft", refused(t, second(s.startReceipt(t.Context(), till.Actor, key, bought()))), "request_reused")
	equal(t, "BUY-05/S18 confirmed again", s.accept(t, till.Actor, next.Draft.Id, 1, 0, now.Checks)+s.confirm(t, till, next.Draft.Id, 1)[:3], "RC-")
	filter := purchaseapi.ListGoodsReceiptsParams{LotIncomplete: new(true)}
	page, err := s.goodsReceipts(t.Context(), till.Actor, filter)
	equal(t, "BUY-05/S18 it lacks a lot again", fmt.Sprint(err, len(page.Receipts), s.counts(t, CountLotIncomplete)), "<nil> 1 1")
	equal(t, "BUY-05/S16 with a number", s.linked(t, id), fmt.Sprintf("-|%d confirmed true|", next.Draft.Id))
}

func TestCorrectRateOfVAT(t *testing.T) {
	for _, one := range []struct {
		what  string
		typed *int32
		isOld bool
		want  string
	}{{"nobody typed it", nil, false, "? 10000"}, {"typed", new(int32(500)), false, "500 10190"}, {"nobody knows", nil, true, "1000 9727"}} {
		s, pool := checking(t)
		run(t, pool, "update org.legal_entity set vat_rate = 1000 where id = 1") // a mistake
		d := bought()
		d.VatRate = one.typed
		id := s.came(t, till, d)
		if one.isOld {
			run(t, pool, "alter table purchase.goods_receipt disable trigger keep_receipt; update purchase.goods_receipt set is_rate_filled = null; alter table purchase.goods_receipt enable trigger keep_receipt")
		}
		run(t, pool, "update org.legal_entity set vat_rate = 700 where id = 1")
		now := s.receipt(t, s.corrected(t, till.Actor, id).Draft.Id)
		equal(t, "BUY-05/S17 the rate: "+one.what, text(now.Details.VatRate)+" "+said(*now.Costs), one.want)
	}
}

func TestCorrectUnknownAndOldUnits(t *testing.T) {
	s, pool := checking(t)
	d := billOf(boxes(10, 0), tablets(5, 0))
	d.BillDiscount, d.TaxMode, d.Lines[0].LineTotal, d.Lines[0].LineDiscount, d.Lines[1].LineTotal = nil, purchaseapi.TaxUnknown, nil, nil, nil
	id := s.came(t, till, d)
	run(t, pool, `update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2; update catalog.product_unit set name = 'เม็ดใหม่' where id = 1`)
	next := s.corrected(t, till.Actor, id).Draft
	one := s.receipt(t, next.Id)
	l := one.Details.Lines[0]
	equal(t, "BUY-05/S17 not known", text(one.Details.BillDiscount, one.Details.TaxMode, one.Details.BillNo, l.LineTotal, l.LineDiscount, l.UnitPrice, l.LotNo)+" "+said(*one.Costs), "? unknown ? ? ? ? ? ? ?")
	changes := next.State.UnitChanges
	equal(t, "BUY-05/S17 the units", fmt.Sprint(len(changes), unitText(changes[0].Was), changes[0].Now == nil, unitText(changes[1].Was), unitText(*changes[1].Now)), "2กล่อง (10 เม็ด)trueเม็ด (1 เม็ด)เม็ดใหม่ (1 เม็ดใหม่)")
	equal(t, "BUY-05/S17 nobody looked", s.confirm(t, till, next.Id, 1), "invalid details.lines.0.unitId details.lines.1.unitId")
	page, err := s.goodsReceipts(t.Context(), till.Actor, purchaseapi.ListGoodsReceiptsParams{LotIncomplete: new(true)})
	equal(t, "BUY-05/S18 lots that lack something", fmt.Sprint(err, len(page.Receipts), page.Receipts[0].Id == next.Id, s.counts(t, CountLotIncomplete)), "<nil> 1 true 0")
}

func TestCorrectDecidesAgain(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	asks(t, pool, 1, "200")
	asks(t, pool, 2, "2000")
	d := priced(bought(), perTablet(200, 250), perBox(2000, 2500))
	d.TaxMode, d.Lines = purchaseapi.TaxNone, []purchaseapi.GoodsReceiptLine{tablets(100, 50000)}
	id := s.came(t, till, d) // both prices wait, and somebody said that the cost is right
	waits := s.waits(t)
	box := waits[slices.IndexFunc(waits, func(p purchaseapi.PriceProposal) bool { return p.Unit.UnitId == 2 })]
	equal(t, "taken", s.takes(t, till.Actor, box), "")
	tablet := s.waits(t)[0]
	equal(t, "declined", s.declines(t, till.Actor, tablet.Id, nil), "")
	asked := rows(t, pool, history)
	out := s.corrected(t, till.Actor, id)
	state := out.Draft.State
	equal(t, "BUY-05/S18 nobody accepted it", odd(state.Checks)+" "+s.confirm(t, till, out.Draft.Id, 1), "cost price_changed")
	equal(t, "BUY-05/S18 not the same bill", len(state.Warnings.SameBills), 0)
	equal(t, "BUY-05/S18 the cost before", *s.receipt(t, out.Draft.Id).Checks.Lines[0].Compared.LastCost, 10000)
	equal(t, "BUY-05/S18 only what the shop asks now is stale", fmt.Sprint(len(state.StalePrices), state.StalePrices[0].UnitId), "1 2")
	equal(t, "BUY-05/S23", fmt.Sprint(len(out.Prices), out.Prices[0].PriceSatang, *out.Prices[0].NowSatang), "1 2500 2500")
	equal(t, "BUY-05/S18 no price holds or waits", fmt.Sprint(rows(t, pool, "select coalesce(outcome, 'draft') from purchase.goods_receipt_price where receipt_id = "+fmt.Sprint(out.Draft.Id)), len(s.waits(t)), rows(t, pool, history) == asked), "draft, draft0 true")
	equal(t, "BUY-05/S18 only the tablet", second(s.changeReceipt(t.Context(), till.Actor, out.Draft.Id, 1, priced(d, perTablet(200, 250)))), nil)
	equal(t, "BUY-05/S18 it still needs a yes", s.confirm(t, till, out.Draft.Id, 2), "unusual")
	now := s.receipt(t, out.Draft.Id)
	equal(t, "BUY-05/S18 then it waits again", s.accept(t, till.Actor, out.Draft.Id, 2, 0, now.Checks)+s.confirm(t, till, out.Draft.Id, 2)[:3]+fmt.Sprint(len(s.waits(t))), "RC-1")
	waiting := s.corrected(t, till.Actor, out.Draft.Id).Draft
	equal(t, "BUY-05/S18 one that waited", fmt.Sprint(*(*s.receipt(t, waiting.Id).Details.NewPrices)[0].SeenSatang, len(waiting.State.StalePrices), len(s.waits(t))), "200 0 0")
	for _, satang := range []string{"null", "300"} { // no price, and then one of a unit that is not used any more
		asks(t, pool, 2, satang)
		if satang != "null" {
			run(t, pool, "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2")
		}
		again, _, err := s.correctReceipt(t.Context(), till.Actor, id, newKey(), nil)
		equal(t, "BUY-05/S23 "+satang, fmt.Sprint(err, len(again.Prices), again.Prices[0].NowSatang == nil), "<nil> 1 true")
	}
}

func TestCorrectLater(t *testing.T) {
	s, pool, id := arrived(t)
	equal(t, "voided", s.voids(t, till.Actor, id, why), "")
	equal(t, "BUY-05/S20 another reason", s.corrects(t, till.Actor, id, newKey(), new("สมมติ อื่น")), "receipt_voided")
	first := newKey()
	equal(t, "BUY-05/S20 later", s.corrects(t, till.Actor, id, first, nil), "2")
	equal(t, "BUY-05/S20 there is one", s.corrects(t, till.Actor, id, newKey(), nil)+" "+s.corrects(t, till.Actor, id, newKey(), new(why)), "2 again 2 again")
	equal(t, "thrown away", refused(t, s.discardReceipt(t.Context(), till.Actor, 2, 1)), "")
	equal(t, "BUY-05/S16 nothing is in its place", s.linked(t, id), "-|-|")
	equal(t, "BUY-05/S19 the request of that one", s.corrects(t, till.Actor, id, first, nil), "receipt_discarded")
	next := s.corrected(t, till.Actor, id).Draft
	state := s.receipt(t, next.Id)
	equal(t, "BUY-05/S20 once more", s.accept(t, till.Actor, next.Id, 1, 0, state.Checks)+s.confirm(t, till, next.Id, 1)[:3], "RC-")
	last := s.corrected(t, till.Actor, next.Id).Draft.Id
	equal(t, "BUY-05/S20 one after the other", s.linked(t, next.Id), fmt.Sprintf("%d voided true|%d draft false|", id, last))
	equal(t, "BUY-05/S20 the first keeps its own", s.corrects(t, till.Actor, id, newKey(), nil), fmt.Sprint(next.Id, " again"))
	equal(t, "BUY-05/S14 nothing in the shop", rows(t, pool, inShop), "")

	for reason, want := range map[*string]string{new(why): "receipt_voided", nil: "2 again"} {
		s, pool, id = arrived(t)
		run(t, pool, "update org.staff_permission set allowed = true")
		if reason == nil {
			equal(t, "voided", s.voids(t, till.Actor, id, why), "")
		}
		from := func(who db.Actor) func() string {
			return func() string { return s.corrects(t, who, id, newKey(), reason) }
		}
		// Two people: the commands of one wait for each other anyway.
		got := bothWait(t, pool, fmt.Sprintf("select from purchase.goods_receipt where id = %d for update", id), from(till.Actor), from(helper))
		slices.Sort(got)
		equal(t, "BUY-05/S19 two devices", strings.Join(got, "|")+"|"+rows(t, pool, links), fmt.Sprintf("2|%s|2 draft %d", want, id))
	}
}

func TestOneKeyForTwoReceipts(t *testing.T) {
	s, pool, id := arrived(t)
	other := s.came(t, till, billOf(tablets(1, 100)))
	run(t, pool, "update org.staff_permission set allowed = true")
	from := func(who db.Actor, id int64) func() string {
		return func() string { return s.corrects(t, who, id, [16]byte{9}, new(why)) }
	}
	hold := "insert into purchase.goods_receipt (shop_id, request_key, created_by, updated_by) values (1, '09000000-0000-0000-0000-000000000000', 1, 1)"
	got := bothWait(t, pool, hold, from(till.Actor, id), from(helper, other))
	equal(t, "BUY-05/S19 one key", strings.Join(got, " ")+rows(t, pool, voided), "request_reused request_reused")
}

func TestWhoMayCorrect(t *testing.T) {
	s, pool, id := arrived(t) // the owner typed it
	equal(t, "BUY-05/S21 another shop", s.corrects(t, other.Actor, id, newKey(), new(why)), "receipt_not_found")
	equal(t, "BUY-05/S21 what somebody else typed", s.corrects(t, helper, id, newKey(), new(why))+rows(t, pool, voided), "receipt_of_other")
	equal(t, "voided", s.voids(t, helper, id, why), "")
	equal(t, "BUY-05/S21 also when it is voided", s.corrects(t, helper, id, newKey(), nil)+rows(t, pool, links), "receipt_of_other")

	s, pool = checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	theirs := s.begin(t, helper, billOf(tablets(100, 11000))).Id
	equal(t, "confirmed", s.confirm(t, receiver{Actor: helper}, theirs, 1)[:3], "RC-") // they got to know that 1.10 is not unusual
	for _, right := range []string{"adjust-stock", "receive-goods"} {
		run(t, pool, fmt.Sprintf("insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, '%s', false)", right))
		equal(t, "BUY-05/S21 without "+right, s.corrects(t, helper, theirs, newKey(), new(why)), "forbidden")
		run(t, pool, fmt.Sprintf("delete from org.staff_permission where permission = '%s'", right))
	}
	run(t, pool, "update org.staff_permission set allowed = true where permission = 'view-cost'")
	mine := s.begin(t, till.Actor, billOf(tablets(100, 12345))).Id
	equal(t, "confirmed", s.confirm(t, receiver{Actor: helper}, mine, 1)[:3], "RC-")
	run(t, pool, "update org.staff_permission set allowed = false where permission = 'view-cost'")
	equal(t, "BUY-05/S21 they only confirmed it, when they saw costs", s.corrects(t, helper, mine, newKey(), new(why)), "receipt_of_other")
	next := s.corrected(t, helper, theirs)
	seen, err := s.goodsReceipt(t.Context(), assistant, next.Draft.Id)
	equal(t, "BUY-05/S21 only what they typed", fmt.Sprint(err, seen.IsMoneyHidden, *seen.Details.Lines[0].LineTotal, seen.Costs == nil, seen.Checks.Lines[0].Compared == nil), "<nil> false 11000 true true")
	equal(t, "BUY-05/S21 no cost in the answer", next.Draft.State.Checks.Lines[0].Compared == nil, true)
	guess := second(s.changeReceipt(t.Context(), helper, next.Draft.Id, 1, billOf(tablets(100, 20000))))
	seen, _ = s.goodsReceipt(t.Context(), assistant, next.Draft.Id)
	equal(t, "BUY-05/S21 another guess gets no result", refused(t, guess)+odd(seen.Checks)+" "+s.confirm(t, receiver{Actor: helper}, next.Draft.Id, 2), "changed unusual")
	equal(t, "BUY-05/S21 no cost in the trace", rows(t, pool, "select count(*)::text from platform.audit_log l where concat(l.before, l.after) ~ ': (1[01]000|12345)[,}]'"), 0)
}

// Who may not see costs any more gets nothing that somebody else typed, whatever came first.
func TestCorrectAfterTheRightEnds(t *testing.T) {
	const right = "update org.staff_permission set allowed = %t where permission = 'view-cost'"
	for _, one := range []struct {
		what   string
		begins db.Actor
		change bool // by the owner, before it is confirmed
		isOld  bool
	}{{"changed meanwhile", helper, true, false}, {"in place of what somebody else typed", till.Actor, false, false}, {"nobody knows", helper, false, true}} {
		s, pool := checking(t)
		id := s.begin(t, one.begins, billOf(tablets(100, 11111))).Id
		if one.change {
			equal(t, one.what, refused(t, second(s.changeReceipt(t.Context(), till.Actor, id, 1, billOf(tablets(100, 22222))))), "")
		}
		run(t, pool, fmt.Sprintf(right, true))
		version := s.receipt(t, id).Version
		equal(t, one.what, s.confirm(t, receiver{Actor: helper}, id, version)[:3], "RC-")
		if one.begins == till.Actor {
			id = s.corrected(t, helper, id).Draft.Id
			run(t, pool, fmt.Sprintf(right, false))
			seen, err := s.goodsReceipt(t.Context(), assistant, id)
			equal(t, "BUY-05/S21 the draft itself", fmt.Sprint(err, seen.IsMoneyHidden, seen.Details.Lines[0].LineTotal == nil), "<nil> true true")
			equal(t, "BUY-05/S21 the draft itself", s.confirm(t, receiver{Actor: helper}, id, 1), "receipt_of_other")
			run(t, pool, fmt.Sprintf(right, true))
			equal(t, one.what, s.confirm(t, receiver{Actor: helper}, id, 1)[:3], "RC-")
		}
		if one.isOld {
			run(t, pool, "alter table purchase.goods_receipt disable trigger keep_receipt; update purchase.goods_receipt set is_of_others = null; alter table purchase.goods_receipt enable trigger keep_receipt")
		}
		run(t, pool, fmt.Sprintf(right, false))
		equal(t, "BUY-05/S21 "+one.what, s.corrects(t, helper, id, newKey(), new(why)), "receipt_of_other")
		equal(t, "BUY-05/S21 it still holds", s.voids(t, helper, id, why), "")
	}
}

func TestReplacesInTheDatabase(t *testing.T) {
	s, _, id := arrived(t)
	draft := s.draft(t, 1, bought())
	equal(t, "voided", s.voids(t, till.Actor, id, why), "")
	alive := s.came(t, till, billOf(tablets(1, 100)))
	add := func(replaces int64) string {
		return fmt.Sprintf("insert into purchase.goods_receipt (request_key, replaces_id, created_by, updated_by) values (gen_random_uuid(), %d, 1, 1);", replaces)
	}
	for _, one := range []struct {
		who      db.Actor
		sql, why string
	}{
		{till.Actor, add(draft), "only a voided receipt"},
		{till.Actor, add(alive), "only a voided receipt"},
		{other.Actor, add(id), "only a voided receipt"},
		{till.Actor, add(id) + add(id), "goods_receipt_replaced_once"},
		{till.Actor, fmt.Sprintf("update purchase.goods_receipt set replaces_id = %d where id = %d", id, draft), "permission denied"},
	} {
		if err := s.db.Write(t.Context(), one.who, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, receiptStarted, ""); err != nil {
				return err
			}
			for _, sql := range strings.Split(strings.TrimSuffix(one.sql, ";"), ";") {
				if _, err := tx.Exec(ctx, sql); err != nil {
					return err
				}
			}
			return nil
		}); !strings.Contains(fmt.Sprint(err), one.why) {
			t.Errorf("BUY-05/S24 %s: %v, want %s", one.sql, err, one.why)
		}
	}
}
