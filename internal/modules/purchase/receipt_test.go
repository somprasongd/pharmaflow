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
	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchasedb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Two made-up products. Units: 1 is the base of product 1 and 2 a box of 10 of it, 3 is retired, and 4 is the base of
// product 2. Shop 1 is registered for VAT, and nobody knows about shop 2. Supplier 1 has no licence.
const goods = `insert into catalog.product (organization_id, trade_name) values (1, 'Made-up A'), (1, 'Made-up B');
	insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, retired_at, retired_by) values (1, 1, 'เม็ด', 1, true, null, null), (1, 1, 'กล่อง', 10, false, null, null), (1, 1, 'ลัง', 100, false, now(), 1), (1, 2, 'ชิ้น', 1, true, null, null);
	insert into org.device (shop_id, code, name, created_by) values (1, 'A', 'หน้าร้าน', 1), (1, 'B', 'หลังร้าน', 1), (2, 'A', 'หน้าร้าน', 2);
	insert into org.device_session (shop_id, device_id, staff_id, token_hash) select shop_id, id, created_by, sha256('x') from org.device;
	update org.legal_entity set vat_registered = true, vat_rate = 700 where id = 1;
	insert into purchase.supplier (organization_id, name) values (1, 'สมมติ ค้าส่ง')`

var (
	till  = receiver{db.Actor{Shop: 1, Staff: 1, Device: 1}, true, true}
	other = receiver{db.Actor{Shop: 2, Staff: 2, Device: 3}, true, true}
)

func receiving(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	s, pool := setup(t)
	run(t, pool, goods)
	return s, pool
}

// bought is a bill that can be confirmed: 10 boxes and 2 free ones for 107 baht with VAT.
func bought() purchaseapi.GoodsReceiptDetails {
	return purchaseapi.GoodsReceiptDetails{SupplierId: new(int64(1)), BillNo: new("MADE-UP 1"), ReceivedOn: new("2026-01-31"), DueOn: new("2026-03-02"), TaxMode: purchaseapi.TaxIncluded, BillDiscount: new(int64(0)),
		Lines: []purchaseapi.GoodsReceiptLine{{ProductId: 1, UnitId: new(int64(2)), UnitName: new("กล่อง"), UnitFactor: new(int32(10)), BaseUnit: new("เม็ด"), Qty: new(int32(10)), FreeQty: new(int32(2)), LineTotal: new(int64(10700)), LineDiscount: new(int64(0)),
			LotNo: new("MADE-UP-L1"), MadeOn: new("2026-01-01"), ExpiresOn: new("2099-12-31")}}}
}

// pieces is a line that counts in the base unit of product 1.
func pieces() purchaseapi.GoodsReceiptLine {
	return purchaseapi.GoodsReceiptLine{ProductId: 1, UnitId: new(int64(1)), UnitName: new("เม็ด"), UnitFactor: new(int32(1)), BaseUnit: new("เม็ด"), Qty: new(int32(1)), FreeQty: new(int32(0))}
}

func (s *Service) draft(t *testing.T, key byte, d purchaseapi.GoodsReceiptDetails) int64 {
	t.Helper()
	begun, err := s.startReceipt(t.Context(), till.Actor, [16]byte{key}, d)
	if err != nil {
		t.Fatal(err)
	}
	return begun.Id
}

func (s *Service) receipt(t *testing.T, id int64) purchaseapi.GoodsReceipt {
	t.Helper()
	one, err := s.goodsReceipt(t.Context(), till, id)
	if err != nil {
		t.Fatal(err)
	}
	return one
}

// confirm answers with the number, and with "again" when it was confirmed before, or with the refusal.
func (s *Service) confirm(t *testing.T, who receiver, id int64, version int32) string {
	t.Helper()
	return s.confirmSeen(t, who, id, version)
}

// confirmSeen says which receipts of the same bill the person saw.
func (s *Service) confirmSeen(t *testing.T, who receiver, id int64, version int32, same ...int64) string {
	t.Helper()
	done, err := s.confirmReceipt(t.Context(), who.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: version, SameBills: same})
	if err != nil {
		return refused(t, err)
	} else if done.IsAgain {
		return done.ReceiptNo + " again"
	}
	return done.ReceiptNo
}

// earlier writes a confirmed receipt of supplier 1 as device A made it in some month.
func (s *Service) earlier(t *testing.T, pool *pgxpool.Pool, shop int, period string, no int, bill string) {
	t.Helper()
	run(t, pool, fmt.Sprintf(`insert into purchase.goods_receipt (shop_id, request_key, supplier_id, received_date, bill_no, created_by, updated_by) values (%d, gen_random_uuid(), 1, '2017-01-31', '%s', 1, 1);
		update purchase.goods_receipt set status = 'confirmed', device_code = 'A', period = '%s', running_no = %d, confirmed_at = now(), confirmed_by = 1 where bill_no = '%[2]s'`, shop, bill, period, no))
}

func second[T any](_ T, err error) error { return err }

const inStock = `select concat_ws(' ', l.product_id, l.lot_no, l.exp_date, m.qty_delta, coalesce(l.unit_cost::float8::text, '?'), m.ref) from stock.lot l join stock.stock_movement m on m.lot_id = l.id and m.shop_id = l.shop_id order by l.id`

func TestDraftOfReceipt(t *testing.T) {
	s, pool := receiving(t)
	little := purchaseapi.GoodsReceiptDetails{TaxMode: purchaseapi.TaxUnknown, Lines: []purchaseapi.GoodsReceiptLine{{ProductId: 1}}}
	id := s.draft(t, 1, little)
	one := s.receipt(t, id)
	equal(t, "BUY-01/S1 only what is known", fmt.Sprint(one.Details.SupplierId == nil, one.Details.BillDiscount == nil, one.Details.Lines[0].Qty == nil, said(*one.Costs) == "?", one.Warnings.License == nil, one.Version), "true true true true true 1")
	again, err := s.startReceipt(t.Context(), till.Actor, [16]byte{1}, bought())
	equal(t, "BUY-01/S1 the same request", fmt.Sprint(again.Id, again.IsNew, again.Status, again.State.Version, err), fmt.Sprint(id, false, "draft", 1, nil))
	equal(t, "BUY-01/S1 it saves nothing", s.receipt(t, id).Details.SupplierId == nil, true)

	two := bought()
	two.Lines = append(two.Lines, purchaseapi.GoodsReceiptLine{ProductId: 2})
	change := func(version int32, d purchaseapi.GoodsReceiptDetails) string {
		state, err := s.changeReceipt(t.Context(), till.Actor, id, version, d)
		if err == nil && state.Version != s.receipt(t, id).Version {
			t.Errorf("BUY-01/S2 it answers with version %d", state.Version)
		}
		return refused(t, err)
	}
	equal(t, "BUY-01/S2", change(1, two), "")
	equal(t, "BUY-01/S2 more lines", fmt.Sprint(len(s.receipt(t, id).Details.Lines), " ", said(*s.receipt(t, id).Costs)), "2 10000 ?")
	equal(t, "BUY-01/S2 sent again", change(1, two), "")
	equal(t, "BUY-01/S2 nothing changed", s.receipt(t, id).Version, 2)
	equal(t, "BUY-01/S2 somebody was first", change(1, bought()), "changed")
	equal(t, "BUY-01/S2 fewer lines", change(2, bought()), "")
	equal(t, "BUY-01/S2 fewer lines", len(s.receipt(t, id).Details.Lines), 1)

	wrong := bought()
	wrong.SupplierId, wrong.BillNo, wrong.ReceivedOn, wrong.DueOn, wrong.TaxMode, wrong.VatRate, wrong.BillDiscount = new(int64(9)), new(strings.Repeat("ก", 101)), new("2569-01-31"), new("2026-02-30"), purchaseapi.TaxNone, new(int32(700)), new(int64(-1))
	wrong.Lines = []purchaseapi.GoodsReceiptLine{{ProductId: 9, Qty: new(int32(-1)), LineTotal: new(int64(mostSatang + 1))}, {ProductId: 1, UnitId: new(int64(4)), UnitName: new("ชิ้น"), UnitFactor: new(int32(1)), BaseUnit: new("ชิ้น")}, {ProductId: 1, UnitId: new(int64(1))}}
	equal(t, "BUY-01/S3", change(3, wrong), "invalid details.billNo details.receivedOn details.dueOn details.vatRate details.billDiscount details.lines.0.qty details.lines.0.lineTotal details.lines.2.unitId details.supplierId details.lines.0.productId details.lines.1.unitId")
	equal(t, "BUY-01/S3 nothing was saved", s.receipt(t, id).Version, 3)

	equal(t, "BUY-01/S4 an old form", refused(t, s.discardReceipt(t.Context(), till.Actor, id, 2)), "changed")
	for range 2 {
		equal(t, "BUY-01/S4", refused(t, s.discardReceipt(t.Context(), till.Actor, id, 3)), "")
	}
	_, err = s.startReceipt(t.Context(), till.Actor, [16]byte{1}, bought())
	equal(t, "BUY-01/S1 the same request after that", refused(t, err), "receipt_discarded")
	page, err := s.goodsReceipts(t.Context(), till.Actor, purchaseapi.ListGoodsReceiptsParams{})
	_, gone := s.goodsReceipt(t.Context(), till, id)
	equal(t, "BUY-01/S4 it is gone", fmt.Sprint(len(page.Receipts), " ", err, " ", refused(t, gone), " ", s.confirm(t, till, id, 3)), "0 <nil> receipt_not_found receipt_not_found")
	equal(t, "BUY-01/S1 BUY-01/S4 nothing in stock", rows(t, pool, inStock), "")
}

func TestCostRightEnds(t *testing.T) {
	s, pool := receiving(t)
	id := s.draft(t, 1, bought())
	run(t, pool, `insert into org.staff (organization_id, name) values (1, 'สมมติ คนที่สอง'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'owner');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'view-cost', false)`) // after the guard let the request in
	who := db.Actor{Shop: 1, Staff: 3, Device: 2}
	_, changed := s.changeReceipt(t.Context(), who, id, 1, bought())
	_, confirmed := s.confirmReceipt(t.Context(), who, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
	equal(t, "BUY-01/S15 the right has ended", refused(t, changed)+" "+refused(t, s.discardReceipt(t.Context(), who, id, 1))+" "+refused(t, confirmed), "receipt_of_other receipt_of_other receipt_of_other")
}

func TestConfirmReceipt(t *testing.T) {
	s, pool := receiving(t)
	d := bought()
	free := pieces()
	free.Qty, free.FreeQty, free.LineTotal, free.LineDiscount, free.LotNo = new(int32(0)), new(int32(5)), new(int64(0)), new(int64(0)), new("MADE-UP-L2")
	d.Lines = append(d.Lines, free, purchaseapi.GoodsReceiptLine{ProductId: 2, UnitId: new(int64(4)), UnitName: new("ชิ้น"), UnitFactor: new(int32(1)), BaseUnit: new("ชิ้น"), Qty: new(int32(3)), FreeQty: new(int32(0))})
	id := s.draft(t, 1, d)
	s.earlier(t, pool, 1, "2560-01", 7, "MADE-UP 0")
	month := rows(t, pool, "select (extract(year from org.today())::integer + 543)::text || to_char(org.today(), '-MM')")
	equal(t, "BUY-01/S6", s.confirm(t, till, id, 1), "RC-"+month+"-A-000001")
	const all = "1 MADE-UP-L1 2099-12-31 120 83.333333 purchase.goods_receipt_line:1, 1 MADE-UP-L2 5 0 purchase.goods_receipt_line:2, 2 3 ? purchase.goods_receipt_line:3"
	equal(t, "BUY-01/S5 BUY-01/S12 BUY-01/S13", rows(t, pool, inStock), all)
	one := s.receipt(t, id)
	equal(t, "BUY-01/S12 in the receipt", fmt.Sprint(said(*one.Costs), " ", *one.Details.VatRate, " ", one.Status), "10000 0 ? 700 confirmed")

	equal(t, "BUY-01/S7 again", s.confirm(t, till, id, 1), "RC-"+month+"-A-000001 again")
	equal(t, "BUY-01/S7 from an older draft", s.confirm(t, till, id, 0), "changed")
	equal(t, "BUY-01/S7 once in stock", rows(t, pool, inStock), all)
	equal(t, "BUY-01/S8", refused(t, second(s.changeReceipt(t.Context(), till.Actor, id, 1, bought())))+" "+refused(t, s.discardReceipt(t.Context(), till.Actor, id, 1)), "receipt_confirmed receipt_confirmed")
	for _, sql := range []string{"update purchase.goods_receipt set bill_no = 'x'", "delete from purchase.goods_receipt", "update purchase.goods_receipt_line set qty = 1", "delete from purchase.goods_receipt_line",
		"insert into purchase.goods_receipt_line (shop_id, receipt_id, position, product_id, base_unit, created_by, updated_by) values (1, 1, 9, 1, 'x', 1, 1)"} {
		if _, err := pool.Exec(t.Context(), sql); db.Violated(err) != "goods_receipt_stays" {
			t.Errorf("BUY-01/S8 %s: %v", sql, err)
		}
	}

	bill := bought()
	bill.BillNo = nil // the same bill is for S14
	next := s.draft(t, 2, bill)
	equal(t, "BUY-01/S16", s.confirm(t, other, next, 1), "receipt_not_found")
	equal(t, "BUY-01/S6 the next one", s.confirm(t, till, next, 1), "RC-"+month+"-A-000002")
	back := till
	back.Device = 2
	equal(t, "BUY-01/S6 another device", s.confirm(t, back, s.draft(t, 3, bill), 1), "RC-"+month+"-B-000001")
}

func TestWhatConfirmingNeeds(t *testing.T) {
	s, pool := receiving(t)
	empty := purchaseapi.GoodsReceiptDetails{TaxMode: purchaseapi.TaxUnknown}
	equal(t, "BUY-01/S9 empty", s.confirm(t, till, s.draft(t, 1, empty), 1), "invalid details.supplierId details.receivedOn details.lines")
	bad := bought()
	bad.ReceivedOn, bad.BillDiscount = new(rows(t, pool, "select (org.today() + 1)::text")), new(int64(20000))
	big, none, tooMuch := bad.Lines[0], bad.Lines[0], bad.Lines[0]
	bad.Lines[0].MadeOn, bad.Lines[0].ExpiresOn = new("2026-02-01"), new("2026-01-31")
	big.Qty = new(int32(mostOfUnit))
	none.Qty, none.FreeQty = new(int32(0)), new(int32(0))
	bad.Lines = append(bad.Lines, big, none, purchaseapi.GoodsReceiptLine{ProductId: 1, LineTotal: new(int64(0)), LineDiscount: new(int64(0))})
	equal(t, "BUY-01/S9", s.confirm(t, till, s.draft(t, 2, bad), 1),
		"invalid details.receivedOn details.lines.0.expiresOn details.lines.1.qty details.lines.2.qty details.lines.3.unitId details.lines.3.qty")
	bad = bought()
	tooMuch.LineDiscount = new(int64(10701))
	bad.BillDiscount = new(int64(10701))
	equal(t, "BUY-01/S9 the discount of the bill", s.confirm(t, till, s.draft(t, 3, bad), 1), "invalid details.billDiscount")
	bad.Lines = append(bad.Lines, tooMuch)
	equal(t, "BUY-01/S9 the discount of a line", s.confirm(t, till, s.draft(t, 5, bad), 1), "invalid details.lines.1.lineDiscount")
	equal(t, "BUY-01/S9 nothing came in", rows(t, pool, inStock), "")

	least := purchaseapi.GoodsReceiptDetails{SupplierId: new(int64(1)), ReceivedOn: new("2026-01-31"), TaxMode: purchaseapi.TaxUnknown, Lines: []purchaseapi.GoodsReceiptLine{pieces()}}
	id := s.draft(t, 4, least)
	run(t, pool, `
		create function public.fail() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$; create trigger fail before insert on stock.stock_movement for each row execute function public.fail()`)
	if _, err := s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1}); err == nil {
		t.Error("BUY-01/S19 it did not fail")
	}
	equal(t, "BUY-01/S19 nothing stays", rows(t, pool, "select status from purchase.goods_receipt where id = "+fmt.Sprint(id))+rows(t, pool, "select 'lot' from stock.lot"), "draft")
	run(t, pool, "drop trigger fail on stock.stock_movement")
	equal(t, "BUY-01/S9 BUY-01/S19 the least that is needed", strings.HasSuffix(s.confirm(t, till, id, 1), "-A-000001"), true)
}

func TestWarningsOfReceipt(t *testing.T) {
	s, pool := receiving(t)
	first := s.draft(t, 1, bought())
	warned := func(id int64) string {
		w := s.receipt(t, id).Warnings
		same := "new"
		for i, one := range w.SameBills {
			if same = fmt.Sprintf("as %d of %s", one.Id, *one.ReceivedOn); i > 0 {
				t.Errorf("BUY-01/S14 %d is one too many", one.Id)
			}
		}
		return fmt.Sprint(*w.License, " ", w.IsSupplierRetired, " ", same)
	}
	d := bought()
	d.BillNo = new(" made-up  1")
	next := s.draft(t, 2, d)
	equal(t, "BUY-01/S14 the other is a draft", warned(next), "missing false new")
	s.confirm(t, till, first, 1)
	equal(t, "BUY-01/S14 the same bill", warned(next), fmt.Sprintf("missing false as %d of 2026-01-31", first))
	equal(t, "BUY-01/S14 not of itself", warned(first), "missing false new")
	s.earlier(t, pool, 2, "2560-01", 1, "MADE-UP 9")
	d.BillNo = new("MADE-UP 9")
	equal(t, "BUY-01/S14 of another shop", warned(s.draft(t, 3, d)), "missing false new")
	// As the owner of the tables, who sees every shop: a transaction of a legal entity would too.
	found, err := purchasedb.New(pool).SameBills(t.Context(), purchasedb.SameBillsParams{Shop: 1, Supplier: 1, BillNo: "MADE-UP 9"})
	equal(t, "BUY-01/S14 the query itself asks for the shop", fmt.Sprint(len(found), err), "0 <nil>")
	s.licensed(t, pool, 1, "MADE-UP 1", nil)
	equal(t, "BUY-01/S14 no last day", warned(first), "expiry_unknown false new")
	run(t, pool, "update purchase.supplier_license set expires_on = '2020-12-31'; update purchase.supplier set retired_at = now(), retired_by = 1")
	equal(t, "BUY-01/S14 nobody saw it", s.confirm(t, till, next, 1)+rows(t, pool, "select count(*)::text from stock.lot"), "same_bill1")
	done, err := s.confirmReceipt(t.Context(), till.Actor, next, purchaseapi.GoodsReceiptConfirm{Version: 1, SameBills: []int64{first}})
	equal(t, "BUY-01/S14 it goes on", fmt.Sprint(err, " ", *done.Warnings.License, " ", done.Warnings.IsSupplierRetired, " ", done.Warnings.SameBills[0].Id), fmt.Sprintf("<nil> expired true %d", first))
}

// bothWait runs two at once while hold keeps a lock that both need, and gives their answers in the order of the calls.
func bothWait(t *testing.T, pool *pgxpool.Pool, hold string, calls ...func() string) []string {
	t.Helper()
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := tx.Exec(t.Context(), hold); err != nil {
		t.Fatal(err)
	}
	answers := make([]chan string, len(calls))
	for i, call := range calls {
		answers[i] = make(chan string, 1)
		go func() { answers[i] <- call() }()
	}
	const waits = "select count(distinct l.pid)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()"
	for end := time.Now().Add(20 * time.Second); rows(t, pool, waits) != fmt.Sprint(len(calls)); time.Sleep(10 * time.Millisecond) {
		if len(answers[0])+len(answers[1]) > 0 || time.Now().After(end) {
			t.Error("one of them does not wait")
			break
		}
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	return []string{soon.From(t, "the first", answers[0]), soon.From(t, "the second", answers[1])}
}

func TestConfirmAtOnce(t *testing.T) {
	s, pool := receiving(t)
	bill := bought()
	bill.BillNo = nil
	one, two, three := s.draft(t, 1, bill), s.draft(t, 2, bill), s.draft(t, 3, bill)
	back := till
	back.Device = 2
	confirms := func(who receiver, id int64) func() string { return func() string { return s.confirm(t, who, id, 1) } }
	got := bothWait(t, pool, "select from purchase.goods_receipt where id = 1 for update", confirms(till, one), confirms(back, one))
	equal(t, "BUY-01/S7 one number", strings.TrimSuffix(got[0], " again") == strings.TrimSuffix(got[1], " again") && strings.HasSuffix(got[0], "again") != strings.HasSuffix(got[1], "again"), true)
	equal(t, "BUY-01/S7 once in stock", rows(t, pool, "select count(*)::text from stock.stock_movement"), 1)

	got = bothWait(t, pool, "select from org.device_session for update", confirms(till, two), confirms(till, three))
	equal(t, "BUY-01/S6 one after the other "+got[0]+" "+got[1], rows(t, pool, "select concat(count(*), ' ', count(*) filter (where n = running_no)) from (select running_no, row_number() over (partition by device_code order by running_no) as n from purchase.goods_receipt) x"), "3 3")
}

func TestThreeOfOneBill(t *testing.T) {
	s, pool := receiving(t)
	c, b, a := s.draft(t, 1, bought()), s.draft(t, 2, bought()), s.draft(t, 3, bought()) // the one confirmed last is the oldest draft
	s.confirm(t, till, a, 1)
	equal(t, "BUY-01/S14 the second saw the first", strings.HasSuffix(s.confirmSeen(t, till, b, 1, a), "-000002"), true)
	for _, seen := range [][]int64{nil, {a}, {b}} {
		_, err := s.confirmReceipt(t.Context(), till.Actor, c, purchaseapi.GoodsReceiptConfirm{Version: 1, SameBills: seen})
		p, _ := errors.AsType[*problem.Problem](err)
		equal(t, fmt.Sprint("BUY-01/S14 saw only ", seen), p != nil && p.Code == "same_bill" && strings.Contains(p.Message, "-000001") != slices.Contains(seen, a) && strings.Contains(p.Message, "-000002") != slices.Contains(seen, b), true)
	}
	equal(t, "BUY-01/S14 the third did not come in", rows(t, pool, "select count(*)::text from stock.lot"), 2)
	warned := s.receipt(t, c).Warnings.SameBills
	equal(t, "BUY-01/S14 it tells both", fmt.Sprint(len(warned), warned[0].Id, warned[1].Id), fmt.Sprint(2, a, b))
	equal(t, "BUY-01/S14 saw both", strings.HasSuffix(s.confirmSeen(t, till, c, 1, a, b), "-000003"), true)
	equal(t, "BUY-01/S7 sent again", strings.HasSuffix(s.confirmSeen(t, till, c, 1), "-000003 again"), true)
	equal(t, "BUY-01/S7 once in stock", rows(t, pool, "select count(*)::text from stock.lot"), 3)
}

func TestSameBillAtOnce(t *testing.T) {
	s, pool := receiving(t)
	one, two := s.draft(t, 1, bought()), s.draft(t, 2, bought())
	back := till
	back.Device, back.Staff = 2, 3
	run(t, pool, "insert into org.staff (organization_id, name) values (1, 'สมมติ คนที่สอง'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'owner')")
	got := bothWait(t, pool, "select from purchase.supplier for update", func() string { return s.confirm(t, till, one, 1) }, func() string { return s.confirm(t, back, two, 1) })
	equal(t, "BUY-01/S14 at the same moment "+got[0]+" "+got[1], (got[0] == "same_bill") != (got[1] == "same_bill"), true)
	equal(t, "BUY-01/S14 one came in", rows(t, pool, "select count(*)::text from stock.lot"), 1)
}

func TestUnitIsWhatThePersonSaw(t *testing.T) {
	s, pool := receiving(t)
	changes := func(all []purchaseapi.GoodsReceiptUnitChange) string {
		said := []string{}
		for _, c := range all {
			now := "nothing"
			if c.Now != nil {
				now = unitText(*c.Now)
			}
			said = append(said, fmt.Sprintf("%d: %s > %s", c.Line, unitText(c.Was), now))
		}
		return strings.Join(said, "; ")
	}
	// take makes a line count in what the screen shows after the change.
	take := func(d *purchaseapi.GoodsReceiptDetails, all []purchaseapi.GoodsReceiptUnitChange) {
		for _, c := range all {
			l := &d.Lines[c.Line]
			l.UnitId, l.UnitName, l.UnitFactor, l.BaseUnit = &c.Now.UnitId, &c.Now.UnitName, &c.Now.UnitFactor, &c.Now.BaseUnit
		}
	}
	for i, one := range []struct{ what, sql, says, in string }{
		{"the base unit", "update catalog.product_unit set name = 'แผง' where id = 1", "0: กล่อง (10 เม็ด) > กล่อง (10 แผง); 1: เม็ด (1 เม็ด) > แผง (1 แผง)", "120 1"},
		{"the name", "update catalog.product_unit set name = 'หีบ' where id = 2", "0: กล่อง (10 แผง) > หีบ (10 แผง)", "120 1"},
		{"how many are in it", "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, replaces_id) values (1, 1, 'หีบ', 12, false, 2)", "0: หีบ (10 แผง) > หีบ (12 แผง)", "144 1"},
	} {
		what := "BUY-01/S18 " + one.what
		d := bought()
		d.BillNo, d.Lines = nil, append(d.Lines, pieces())
		seen := s.unitsNow(t, pool)
		take(&d, seen)
		before := s.draft(t, byte(10*i+1), d) // a draft from before
		run(t, pool, one.sql)

		begun, err := s.startReceipt(t.Context(), till.Actor, [16]byte{byte(10*i + 2)}, d) // a form that was open all the time
		equal(t, what+", first save", fmt.Sprint(changes(begun.State.UnitChanges), err), one.says+"<nil>")
		equal(t, what+", read", changes(s.receipt(t, before).UnitChanges), one.says)
		d.DueOn = new("2026-04-01")
		state, err := s.changeReceipt(t.Context(), till.Actor, before, 1, d) // saved by itself
		equal(t, what+", next save", fmt.Sprint(changes(state.UnitChanges), state.Version, err), one.says+"2 <nil>")
		equal(t, what+", nothing is lost", *s.receipt(t, before).Details.DueOn, "2026-04-01")

		_, err = s.confirmReceipt(t.Context(), till.Actor, before, purchaseapi.GoodsReceiptConfirm{Version: 2})
		p, _ := errors.AsType[*problem.Problem](err)
		if p == nil || len(p.Fields) != len(state.UnitChanges) || p.Fields[0].Name != "details.lines.0.unitId" || !strings.Contains(p.Fields[0].Message, unitText(state.UnitChanges[0].Was)) || !strings.Contains(p.Fields[0].Message, unitText(*state.UnitChanges[0].Now)) {
			t.Errorf("%s, confirmed: %v", what, p)
		}
		equal(t, what+", nothing came in", rows(t, pool, "select 'lot' from stock.lot"), "")

		take(&d, state.UnitChanges)
		state, err = s.changeReceipt(t.Context(), till.Actor, before, 2, d)
		equal(t, what+", seen", fmt.Sprint(changes(state.UnitChanges), state.Version, err), "3 <nil>")
		equal(t, what+", goes on", strings.HasPrefix(s.confirm(t, till, before, 3), "RC-"), true)
		equal(t, what+", as it was seen", rows(t, pool, "select string_agg(qty_delta::text, ' ' order by id) from stock.stock_movement"), one.in)
		run(t, pool, "truncate stock.stock_balance, stock.stock_movement, stock.lot_change, stock.lot cascade")
	}

	d := bought()
	take(&d, []purchaseapi.GoodsReceiptUnitChange{{Now: unitOf(5, "หีบ", 12, "แผง")}})
	id := s.draft(t, 90, d)
	run(t, pool, "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 5")
	equal(t, "BUY-01/S18 not used any more", changes(s.receipt(t, id).UnitChanges), "0: หีบ (12 แผง) > nothing")
	equal(t, "BUY-01/S18 not used any more", s.confirm(t, till, id, 1)+rows(t, pool, "select 'lot' from stock.lot"), "invalid details.lines.0.unitId")
}

func unitOf(id int64, name string, factor int32, base string) *purchaseapi.GoodsReceiptUnit {
	return &purchaseapi.GoodsReceiptUnit{UnitId: id, UnitName: name, UnitFactor: factor, BaseUnit: base}
}

// unitsNow is what a screen shows now for the box and the base unit of product 1.
func (s *Service) unitsNow(t *testing.T, pool *pgxpool.Pool) []purchaseapi.GoodsReceiptUnitChange {
	t.Helper()
	base := rows(t, pool, "select name from catalog.product_unit where id = 1")
	return []purchaseapi.GoodsReceiptUnitChange{{Line: 0, Now: unitOf(2, rows(t, pool, "select name from catalog.product_unit where id = 2"), 10, base)}, {Line: 1, Now: unitOf(1, base, 1, base)}}
}

func TestReceiptShowsLotsAsTheyAre(t *testing.T) {
	s, pool := receiving(t)
	d := bought()
	d.Lines = append(d.Lines, pieces())
	id := s.draft(t, 1, d)
	shown := func() (text string) {
		one := s.receipt(t, id)
		for i, l := range one.Details.Lines {
			for _, value := range []*string{l.LotNo, l.MadeOn, l.ExpiresOn} {
				if value == nil {
					value = new("-")
				}
				text += *value + " "
			}
			if one.Lots != nil {
				text += fmt.Sprint(one.Lots[i].Id, " ", one.Lots[i].IsCorrected, " ")
			}
		}
		return text
	}
	incomplete := func() string { // how many the filter shows, the pending work, and that of another shop
		page, err := s.goodsReceipts(t.Context(), till.Actor, purchaseapi.ListGoodsReceiptsParams{LotIncomplete: new(true)})
		if err != nil {
			t.Fatal(err)
		}
		var pending, elsewhere int64
		for who, n := range map[db.Actor]*int64{till.Actor: &pending, other.Actor: &elsewhere} {
			if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) (err error) {
				*n, err = CountLotIncomplete(ctx, r)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
		return fmt.Sprint(len(page.Receipts), pending, elsewhere)
	}
	equal(t, "STK-11/S12 a draft", shown(), "MADE-UP-L1 2026-01-01 2099-12-31 - - - ")
	equal(t, "STK-11/S13 a draft is no pending work", incomplete(), "1 0 0")
	s.confirm(t, till, id, 1)
	lines := rows(t, pool, "select l::text from purchase.goods_receipt_line l order by id")
	equal(t, "STK-11/S12 as it came in", shown(), "MADE-UP-L1 2026-01-01 2099-12-31 1 false - - - 2 false ")
	equal(t, "STK-11/S13 one lacks something", incomplete(), "1 1 0")
	correct := func(version int, no, expires string) {
		run(t, pool, fmt.Sprintf("select set_config('pf.staff_id', '1', true); insert into stock.lot_change (shop_id, lot_id, version, lot_no, mfg_date, exp_date, reason) values (1, 2, %d, %s, '2026-02-0%[1]d', %[3]s, 'สมมติ')", version, no, expires))
	}
	correct(1, "'MADE-UP-L2'", "null")
	equal(t, "STK-11/S13 still no last day", incomplete(), "1 1 0")
	correct(2, "'MADE-UP-L2'", "'2099-11-30'")
	equal(t, "STK-11/S12", shown(), "MADE-UP-L1 2026-01-01 2099-12-31 1 false MADE-UP-L2 2026-02-02 2099-11-30 2 true ")
	equal(t, "STK-11/S12 the receipt itself stays", rows(t, pool, "select l::text from purchase.goods_receipt_line l order by id"), lines)
	equal(t, "STK-11/S13 nothing to do", incomplete(), "0 0 0")
	correct(3, "null", "'2099-11-30'")
	equal(t, "STK-11/S13 cleared again", incomplete(), "1 1 0")
}

func TestReceiptOfAMergedProduct(t *testing.T) {
	s, pool := receiving(t)
	bill := bought()
	bill.BillNo = nil
	one, two := s.draft(t, 1, bill), s.draft(t, 2, bill)
	confirms := func(id int64) func() string { return func() string { return s.confirm(t, till, id, 1) } }
	// The merge was first, and saves while both wait for it.
	got := bothWait(t, pool, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 1, 2, 4, 1, 1)", confirms(one), confirms(two))
	equal(t, "POS-03/S163 at the same time", fmt.Sprint(got), "[invalid details.lines.0.productId invalid details.lines.0.productId]")
	equal(t, "POS-03/S163 again", s.confirm(t, till, one, 1), "invalid details.lines.0.productId")
	equal(t, "POS-03/S163 nothing came in", rows(t, pool, "select count(*)::text from stock.lot"), 0)
	run(t, pool, "update catalog.product_merge set undone_at = now(), undone_by = 1")
	equal(t, "POS-03/S163 split", strings.HasPrefix(s.confirm(t, till, one, 1), "RC-"), true)
}
