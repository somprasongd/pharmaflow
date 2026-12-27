package purchase

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	why     = "สมมติ คีย์ผิดใบ"
	inShop  = "select concat_ws(' ', lot_id, status, qty) from stock.stock_balance where qty > 0 order by lot_id, status"
	voided  = "select concat_ws(' ', receipt_id, created_by, reason) from purchase.goods_receipt_void order by id"
	outward = "select concat_ws(' ', ref, lot_id, status, qty_delta) from stock.stock_movement where type = 'void' order by id"
)

// voids answers with nothing, with "again", or with the refusal and each line that is short. It is also for two at once.
func (s *Service) voids(t *testing.T, who db.Actor, id int64, reason string) string {
	out, short, err := s.voidReceipt(t.Context(), who, id, reason)
	if p, is := errors.AsType[*problem.Problem](err); is && len(p.Fields) == 0 {
		return p.Code + lacking(short)
	} else if err != nil {
		return fmt.Sprint(err)
	} else if out.IsAgain {
		return "again"
	}
	return ""
}

func lacking(short []purchaseapi.GoodsReceiptShortLine) (all string) {
	for _, l := range short {
		all += fmt.Sprintf("|%d product %d %s %d of %s", l.Line, l.ProductId, text(l.LotNo), l.Missing, unitText(l.Unit))
	}
	return all
}

// preview is what a screen asks before.
func (s *Service) preview(t *testing.T, id int64) string {
	t.Helper()
	out, err := s.voidPreview(t.Context(), till.Actor, id)
	return refused(t, err) + fmt.Sprint(out.CanVoid) + lacking(out.Short)
}

// counts is how many the pending work says.
func (s *Service) counts(t *testing.T, count func(context.Context, db.Reader) (int64, error)) (n int64) {
	t.Helper()
	if err := s.db.Read(t.Context(), till.Actor, func(ctx context.Context, r db.Reader) (err error) { n, err = count(ctx, r); return err }); err != nil {
		t.Fatal(err)
	}
	return n
}

// moves writes a movement as another module does.
func moves(lot int, status string, qty int, kind, ref string) string {
	return fmt.Sprintf("insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, %d, '%s', %d, '%s', '%s', 'สมมติ');", lot, status, qty, kind, ref)
}

// arrived is a confirmed receipt of 120 tablets as 10 boxes and 2 free ones, 5 free tablets without a lot number, and 3 of product 2.
func arrived(t *testing.T) (*Service, *pgxpool.Pool, int64) {
	t.Helper()
	s, pool := checking(t)
	d, extra := bought(), free(tablets(5, 0))
	d.Lines = append(d.Lines, extra, productTwo(3, 900))
	return s, pool, s.came(t, till, d)
}

func TestVoidReceipt(t *testing.T) {
	s, pool, id := arrived(t)
	draft := s.draft(t, 1, bought())
	equal(t, "BUY-05/S2 BUY-05/S12 a draft", s.voids(t, till.Actor, draft, why)+" "+s.preview(t, draft), "receipt_draft receipt_draftfalse")
	equal(t, "BUY-05/S2 thrown away", refused(t, s.discardReceipt(t.Context(), till.Actor, draft, 1))+s.voids(t, till.Actor, draft, why)+s.preview(t, 99), "receipt_not_foundreceipt_not_foundfalse")
	for _, reason := range []string{"", " - ", "!!", strings.Repeat("ก", 201)} {
		_, _, err := s.voidReceipt(t.Context(), till.Actor, id, reason)
		equal(t, "BUY-05/S2 "+reason, refused(t, err), "invalid reason")
	}
	const kept = "select r::text from purchase.goods_receipt r union all select l::text from purchase.goods_receipt_line l union all select l::text from stock.lot l union all select m::text from stock.stock_movement m where type = 'receive' order by 1"
	before, one := rows(t, pool, kept), s.receipt(t, id)
	equal(t, "BUY-05/S12", s.preview(t, id), "true")

	run(t, pool, `create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on stock.stock_movement for each row when (new.lot_id = 3) execute function public.fail()`)
	equal(t, "BUY-05/S3 it fails half way", strings.Contains(s.voids(t, till.Actor, id, why), "made up"), true)
	run(t, pool, "drop trigger fail on stock.stock_movement")
	equal(t, "BUY-05/S2 BUY-05/S3 BUY-05/S12 nothing changed", rows(t, pool, voided)+rows(t, pool, inShop), "1 sellable 120, 2 sellable 5, 3 sellable 3")

	equal(t, "BUY-05/S1", s.voids(t, till.Actor, id, " "+why+" "), "")
	equal(t, "BUY-05/S3 all of it", rows(t, pool, outward)+"|"+rows(t, pool, inShop), "purchase.goods_receipt_line:1 1 sellable -120, purchase.goods_receipt_line:2 2 sellable -5, purchase.goods_receipt_line:3 3 sellable -3|")
	equal(t, "BUY-05/S1 BUY-05/S3 what was there stays", rows(t, pool, kept), before)
	now := s.receipt(t, id)
	if now.Voided == nil || now.Status != purchaseapi.ReceiptVoided {
		t.Fatalf("BUY-05/S1 the receipt does not say it: %+v", now)
	}
	equal(t, "BUY-05/S1 who and why", *now.Voided.By+" "+now.Voided.Reason+fmt.Sprint(" ", now.Voided.At.UnixMicro()), "สมมติ เจ้าของ "+why+rows(t, pool, "select ' ' || (extract(epoch from created_at) * 1000000)::bigint from purchase.goods_receipt_void"))
	now.Voided, now.Status = nil, one.Status
	equal(t, "BUY-05/S1 the rest is as it was", inJSON(t, now), inJSON(t, one))
	equal(t, "BUY-05/S1 the trace", rows(t, pool, "select concat_ws(' ', staff_id, action, change, after, reason) from platform.audit_log where entity = 'purchase.goods_receipt_void'"), fmt.Sprintf(`1 goods_receipt.voided insert {"receipt_id": %d}`, id))
	equal(t, "BUY-05/S1 the reason is in one place", rows(t, pool, "select count(*)::text from (select l::text as x from platform.audit_log l union all select m::text from stock.stock_movement m) a where x like '%คีย์ผิดใบ%'"), 0)

	equal(t, "BUY-05/S7", s.voids(t, till.Actor, id, why), "again")
	equal(t, "BUY-05/S7 another reason, another person", s.voids(t, till.Actor, id, "สมมติ อื่น")+" "+s.voids(t, helper, id, why), "receipt_voided receipt_voided")
	_, _, err := s.voidReceipt(t.Context(), helper, id, why)
	p, _ := errors.AsType[*problem.Problem](err)
	equal(t, "BUY-05/S7 who did", p != nil && strings.Contains(p.Message, "สมมติ เจ้าของ"), true)
	equal(t, "BUY-05/S7 once", rows(t, pool, voided)+"|"+rows(t, pool, "select count(*)::text from stock.stock_movement"), fmt.Sprintf("%d 1 %s|6", id, why))
	equal(t, "BUY-05/S11 sent again", s.confirm(t, till, id, 1)+" "+refused(t, second(s.changeReceipt(t.Context(), till.Actor, id, 1, bought())))+" "+refused(t, s.discardReceipt(t.Context(), till.Actor, id, 1)), "receipt_voided receipt_voided receipt_voided")
	equal(t, "BUY-05/S12 voided", s.preview(t, id), "receipt_voidedfalse")
}

func TestVoidOnlyWhatIsInTheShop(t *testing.T) {
	s, pool, id := arrived(t)
	run(t, pool, `select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, mfg_date, exp_date, reason) values (1, 1, 1, 'MADE-UP-NEW', null, '2099-11-30', 'สมมติ');`+
		moves(1, "sellable", -23, "sale", "sale.made_up:1")+moves(2, "sellable", -1, "adjust", "stock.made_up:1"))
	const lacks = "|0 product 1 MADE-UP-NEW 23 of กล่อง (10 เม็ด)|1 product 1 ? 1 of เม็ด (1 เม็ด)"
	equal(t, "BUY-05/S12", s.preview(t, id), "false"+lacks)
	equal(t, "BUY-05/S5", s.voids(t, till.Actor, id, why), "goods_gone"+lacks)
	equal(t, "BUY-05/S5 nothing changed", rows(t, pool, voided)+rows(t, pool, inShop)+string(s.receipt(t, id).Status), "1 sellable 97, 2 sellable 4, 3 sellable 3confirmed")

	run(t, pool, moves(2, "sellable", 1, "adjust", "stock.made_up:2")+moves(1, "quarantined", 20, "return", "sale.made_up:1")+moves(1, "to_destroy", 3, "return", "sale.made_up:1"))
	equal(t, "BUY-05/S4 BUY-05/S6 a corrected lot", s.voids(t, till.Actor, id, why), "")
	equal(t, "BUY-05/S4 from where it is", rows(t, pool, outward+" limit 3")+"|"+rows(t, pool, inShop), strings.ReplaceAll("L 1 sellable -97, L 1 quarantined -20, L 1 to_destroy -3|", "L", "purchase.goods_receipt_line:1"))
}

func TestVoidedDoesNotCount(t *testing.T) {
	s, _ := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	d := bought()
	d.Lines = []purchaseapi.GoodsReceiptLine{boxes(500, 5000000)} // ten times the cost, and no lot number
	d.Lines[0].ExpiresOn = new("2026-01-31")
	id := s.came(t, till, d)
	incomplete := func() (text string) {
		for _, status := range []*purchaseapi.GoodsReceiptStatus{nil, new(purchaseapi.ReceiptConfirmed), new(purchaseapi.ReceiptVoided)} {
			for _, lacks := range []bool{false, true} {
				page, err := s.goodsReceipts(t.Context(), till.Actor, purchaseapi.ListGoodsReceiptsParams{Status: status, LotIncomplete: &lacks})
				if err != nil {
					t.Fatal(err)
				}
				for _, one := range page.Receipts {
					text += fmt.Sprint(one.Id, string(one.Status)[:1], " ")
				}
				text += "/ "
			}
		}
		return text + fmt.Sprint(s.counts(t, CountLotIncomplete))
	}
	equal(t, "BUY-05/S8 before", incomplete(), "2c 1c / 2c 1c / 2c 1c / 2c 1c / / / 2")
	next := bought()
	next.Lines = []purchaseapi.GoodsReceiptLine{boxes(100, 100000)}
	open := s.begin(t, till.Actor, next)
	equal(t, "BUY-05/S8 before", odd(open.State.Checks)+fmt.Sprint(len(open.State.Warnings.SameBills)), "cost1")
	equal(t, "voided", s.voids(t, till.Actor, id, why), "")
	now := s.receipt(t, open.Id)
	equal(t, "BUY-05/S8 the last cost, the most and the unit are those of the first", odd(now.Checks)+fmt.Sprint(*now.Checks.Lines[0].Compared.LastCost, len(now.Warnings.SameBills)), "quantity unit10000 0")
	equal(t, "BUY-05/S8 BUY-05/S11", incomplete(), "3d 2v 1c / 3d 1c / 1c / 1c / 2v / / 1")
	equal(t, "accepted", s.accept(t, till.Actor, open.Id, 1, 0, now.Checks), "")
	equal(t, "BUY-05/S8 the same bill", strings.HasPrefix(s.confirm(t, till, open.Id, 1), "RC-"), true)
}

// tells voids a receipt, and says each price that it set as the one before and the one after. Both answers must say the same.
func (s *Service) tells(t *testing.T, id int64) (all string) {
	t.Helper()
	before, err := s.voidPreview(t.Context(), helper, id)
	out, _, failed := s.voidReceipt(t.Context(), helper, id, why)
	if err != nil || failed != nil || inJSON(t, before.Prices) != inJSON(t, out.Prices) {
		t.Fatalf("BUY-05/S12 the prices before and after: %v %v %v %v", before.Prices, out.Prices, err, failed)
	}
	for _, p := range out.Prices {
		all += fmt.Sprint(p.ProductId, " ", unitText(p.Unit), " ", text(p.BeforeSatang), ">", p.PriceSatang, ";")
	}
	return all
}

func TestVoidTellsThePriceBefore(t *testing.T) {
	for _, one := range []struct {
		name, meanwhile string
		takes           bool
		want            string
	}{
		{"changed meanwhile", "220", true, "1 เม็ด (1 เม็ด) 220>250;"},
		{"no price meanwhile", "null", true, "1 เม็ด (1 เม็ด) ?>250;"},
		{"it was asked already", "250", true, ""},
		{"declined", "220", false, ""},
	} {
		s, pool, _ := proposing(t, perTablet(200, 250)) // typed when the shop asked 200
		asks(t, pool, 1, one.meanwhile)
		waits := s.waits(t)[0]
		if one.takes {
			equal(t, one.name, s.takes(t, till.Actor, waits), "")
		} else {
			equal(t, one.name, s.declines(t, till.Actor, waits.Id, nil), "")
		}
		asks(t, pool, 1, "300") // nothing after it matters
		equal(t, "BUY-05/S9 "+one.name, s.tells(t, waits.ReceiptId), one.want)
	}
}

func TestVoidLeavesPrices(t *testing.T) {
	s, pool, waits := proposing(t, perTablet(200, 250), perBox(2000, 2500))
	first := waits[0].ReceiptId
	set := newPrices{perBox(2000, 2100), perTablet(200, 200)}
	id := s.begin(t, till.Actor, priced(billOf(boxes(10, 10000)), set...)).Id
	equal(t, "set", s.triedWith(t, till.Actor, id, 1, &set), "1 same, 2 set")
	equal(t, "BUY-05/S9 set at once", s.tells(t, id), "1 กล่อง (10 เม็ด) 2000>2100;")
	tablet := waits[slices.IndexFunc(waits, func(p purchaseapi.PriceProposal) bool { return p.Unit.UnitId == 1 })]
	equal(t, "taken", s.takes(t, till.Actor, tablet), "")
	equal(t, "BUY-05/S8 one waits", len(s.waits(t)), 1)
	box := s.waits(t)[0]
	was := rows(t, pool, history)
	equal(t, "BUY-05/S9 taken from a proposal", s.tells(t, first), "1 เม็ด (1 เม็ด) 200>250;")
	equal(t, "BUY-05/S8 nothing waits", len(s.waits(t)), 0)
	equal(t, "BUY-05/S8 no pending work", s.counts(t, CountProposals), 0)
	equal(t, "BUY-05/S9 too late", s.takes(t, till.Actor, box)+" "+s.declines(t, till.Actor, box.Id, nil), "receipt_voided receipt_voided")
	equal(t, "BUY-05/S9 the prices stay", rows(t, pool, history), was)
}

func TestVoidAtOnce(t *testing.T) {
	s, pool, id := arrived(t)
	void := func(who db.Actor) func() string { return func() string { return s.voids(t, who, id, why) } }
	hold := fmt.Sprintf("select from purchase.goods_receipt where id = %d for update", id)
	got := bothWait(t, pool, hold, void(till.Actor), void(helper))
	slices.Sort(got)
	equal(t, "BUY-05/S7 two devices", strings.Join(got, "|")+rows(t, pool, "select count(*)::text from stock.stock_movement where type = 'void'"), "|receipt_voided3")

	s, pool, id = arrived(t)
	sale := func() string {
		var taken []stock.Taken
		err := s.db.Write(t.Context(), helper, func(ctx context.Context, tx *db.Tx) (err error) {
			taken, err = s.stock.Take(ctx, tx, time.Now(), []stock.Sale{{Ref: "sale.made_up:1", Product: 1, Qty: 125}})
			return err
		})
		if err == nil && len(taken[0].Backorders) == 1 && taken[0].Backorders[0].Qty == 125 {
			return "short"
		}
		return fmt.Sprint(err)
	}
	got = bothWait(t, pool, "select pg_advisory_xact_lock(hashtextextended('stock.product 1 1', 0))", void(till.Actor), sale)
	if all := strings.Join(got, " "); all != " short" && all != "goods_gone|0 product 1 MADE-UP-L1 120 of กล่อง (10 เม็ด)|1 product 1 ? 5 of เม็ด (1 เม็ด) <nil>" {
		t.Errorf("BUY-05/S6 with a sale: %s", all)
	}
	equal(t, "BUY-05/S6 the balance", rows(t, pool, "select count(*)::text from stock.stock_balance where qty < 0 or lot_id < 3 and qty > 0"), 0)
}

func TestWhoMayVoid(t *testing.T) {
	s, pool, id := arrived(t)
	run(t, pool, "insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'adjust-stock', false)") // after the guard let the request in
	equal(t, "BUY-05/S10 the right has ended", s.voids(t, helper, id, why), "forbidden")
	_, err := s.voidPreview(t.Context(), other.Actor, id)
	equal(t, "BUY-05/S10 another shop", s.voids(t, other.Actor, id, why)+" "+refused(t, err), "receipt_not_found receipt_not_found")
	draft := s.draft(t, 1, bought())

	add := func(receipt int64) string {
		return fmt.Sprintf("insert into purchase.goods_receipt_void (receipt_id, reason) values (%d, 'สมมติ')", receipt)
	}
	for _, one := range []struct {
		who      db.Actor
		sql, why string
	}{
		{till.Actor, add(draft), "only a confirmed receipt"},
		{other.Actor, add(id), "only a confirmed receipt"},
		{till.Actor, add(id) + ", (" + fmt.Sprint(id) + ", 'สมมติ')", "goods_receipt_void_once"},
		{till.Actor, strings.ReplaceAll(add(id), "'สมมติ'", "' '"), "goods_receipt_void_reason_check"},
		{till.Actor, fmt.Sprintf("insert into purchase.goods_receipt_void (receipt_id, reason, created_by) values (%d, 'สมมติ', 3)", id), "permission denied"},
		{till.Actor, "update purchase.goods_receipt_void set reason = 'x'", "permission denied"},
		{till.Actor, "delete from purchase.goods_receipt_void", "permission denied"},
	} {
		if err := s.db.Write(t.Context(), one.who, func(ctx context.Context, tx *db.Tx) error {
			if err := audit.Do(ctx, tx, receiptVoided, ""); err != nil { // or the audit log refuses it first
				return err
			}
			_, err := tx.Exec(ctx, one.sql)
			return err
		}); !strings.Contains(fmt.Sprint(err), one.why) {
			t.Errorf("BUY-05/S13 %s: %v, want %s", one.sql, err, one.why)
		}
	}
	equal(t, "BUY-05/S10 BUY-05/S13 nothing changed", rows(t, pool, voided)+rows(t, pool, outward), "")
}
