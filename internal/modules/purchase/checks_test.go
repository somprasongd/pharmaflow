package purchase

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// helper receives goods and may not see costs. Supplier 2 is another one.
const helpers = `insert into org.staff (organization_id, name) values (1, 'สมมติ ผู้ช่วย'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 3, 'owner');
	insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'view-cost', false); insert into purchase.supplier (organization_id, name) values (1, 'สมมติ ค้าส่งรายที่สอง')`

var helper = db.Actor{Shop: 1, Staff: 3, Device: 2}

// tablets are so many of product 1 for so much, and boxes hold 10 of them.
func tablets(qty int32, satang int64) purchaseapi.GoodsReceiptLine {
	l := pieces()
	l.Qty, l.LineTotal, l.LineDiscount = &qty, &satang, new(int64(0))
	return l
}

func boxes(qty int32, satang int64) purchaseapi.GoodsReceiptLine {
	l := tablets(qty, satang)
	l.UnitId, l.UnitName, l.UnitFactor = new(int64(2)), new("กล่อง"), new(int32(10))
	return l
}

func free(l purchaseapi.GoodsReceiptLine) purchaseapi.GoodsReceiptLine {
	l.Qty, l.FreeQty = l.FreeQty, l.Qty
	return l
}

// billOf has no VAT, so that a line costs what it says.
func billOf(lines ...purchaseapi.GoodsReceiptLine) purchaseapi.GoodsReceiptDetails {
	return purchaseapi.GoodsReceiptDetails{SupplierId: new(int64(1)), ReceivedOn: new("2026-01-31"), TaxMode: purchaseapi.TaxNone, BillDiscount: new(int64(0)), Lines: lines}
}

func (s *Service) begin(t *testing.T, who db.Actor, d purchaseapi.GoodsReceiptDetails) purchaseapi.GoodsReceiptStarted {
	t.Helper()
	key := [16]byte{}
	_, _ = rand.Read(key[:])
	begun, err := s.startReceipt(t.Context(), who, key, d)
	if err != nil {
		t.Fatal(err)
	}
	return begun
}

// accept says yes to a line as it is on the screen of c. -1: the total of the bill.
func (s *Service) accept(t *testing.T, who db.Actor, id int64, version int32, line int32, c purchaseapi.GoodsReceiptChecks) string {
	t.Helper()
	in := purchaseapi.GoodsReceiptAccept{Version: version, Seen: c.Bill.Seen}
	if line >= 0 {
		in.Line, in.Seen = &line, c.Lines[line].Seen
	}
	_, err := s.acceptLine(t.Context(), who, id, in)
	return refused(t, err)
}

// came confirms a receipt, whatever is unusual in it.
func (s *Service) came(t *testing.T, who receiver, d purchaseapi.GoodsReceiptDetails) int64 {
	t.Helper()
	one := s.begin(t, who.Actor, d)
	for i := range d.Lines {
		equal(t, "accepted", s.accept(t, who.Actor, one.Id, 1, int32(i), one.State.Checks), "")
	}
	equal(t, "confirmed", strings.HasPrefix(s.confirm(t, who, one.Id, 1), "RC-"), true)
	return one.Id
}

// odd is what is unusual in each line, with a + when somebody accepted it, and then in the total. blind is what nobody can tell.
func odd(c purchaseapi.GoodsReceiptChecks) string {
	all := []string{}
	for _, one := range append(append([]purchaseapi.GoodsReceiptChecked{}, c.Lines...), c.Bill) {
		names := []string{}
		for _, u := range one.Unusual {
			name := string(u.Check)
			if u.AcceptedAt != nil {
				name += "+"
			}
			names = append(names, name)
		}
		all = append(all, strings.Join(names, " "))
	}
	return strings.Trim(strings.Join(all, "|"), "|")
}

func blind(c purchaseapi.GoodsReceiptChecks) string {
	return fmt.Sprint(c.Lines[0].Unchecked, c.Bill.Unchecked)
}

func checking(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	s, pool := receiving(t)
	run(t, pool, helpers)
	return s, pool
}

// asks sets what shop 1 asks for one of a unit from now on.
func asks(t *testing.T, pool *pgxpool.Pool, unit int, satang string) {
	t.Helper()
	run(t, pool, fmt.Sprintf("insert into catalog.product_price (shop_id, product_unit_id, price_type, min_qty, price_satang, starts_at, created_by) values (1, %d, 'retail', 1, %s, clock_timestamp(), 1)", unit, satang))
}

func TestChecksOfLines(t *testing.T) {
	s, pool := checking(t)
	first := s.begin(t, till.Actor, billOf(tablets(100, 10000)))
	equal(t, "BUY-02/S7 never received", odd(first.State.Checks)+blind(first.State.Checks), "[cost price quantity unit amount] [total]")
	s.begin(t, till.Actor, billOf(tablets(100, 90000)))
	gone := s.begin(t, till.Actor, billOf(tablets(9000, 90000)))
	equal(t, "BUY-02/S14 thrown away", refused(t, s.discardReceipt(t.Context(), till.Actor, gone.Id, 1)), "")
	equal(t, "BUY-02/S7 it stops nothing", strings.HasPrefix(s.confirm(t, till, first.Id, 1), "RC-"), true)
	says := func(what, want string, lines ...purchaseapi.GoodsReceiptLine) {
		t.Helper()
		equal(t, what, odd(s.begin(t, till.Actor, billOf(lines...)).State.Checks), want)
	}
	// 100 tablets for 100.00 came before. A draft and one that was thrown away do not count (S14).
	says("BUY-02/S1 BUY-02/S14 twice", "cost", tablets(100, 20000))
	says("BUY-02/S1 nearly", "", tablets(100, 19999))
	says("BUY-02/S1 half", "cost", tablets(100, 5000))
	says("BUY-02/S1 nearly half", "", tablets(100, 5001))
	says("BUY-02/S3 ten times", "quantity", tablets(1000, 100000))
	says("BUY-02/S3 nearly", "", tablets(999, 99900))
	says("BUY-02/S3 two lots", "quantity|quantity", tablets(500, 50000), tablets(500, 50000))
	says("BUY-02/S3 far less", "", tablets(1, 100))
	says("BUY-02/S4 BUY-02/S1 a box", "unit", boxes(20, 20000))
	says("BUY-02/S8 for nothing", "cost", tablets(100, 0))
	given := s.begin(t, till.Actor, billOf(free(tablets(100, 0))))
	equal(t, "BUY-02/S8 free", odd(given.State.Checks)+blind(given.State.Checks), "[cost price] [total]")

	for _, one := range [][2]string{{"1000", "price"}, {"999", ""}, {"20", "price"}, {"21", ""}} {
		asks(t, pool, 1, one[0])
		says("BUY-02/S2 the price is "+one[0], one[1], tablets(100, 10000))
	}
	asks(t, pool, 1, "1000")
	says("BUY-02/S2 a box without a price", "price unit", boxes(10, 10000))
	asks(t, pool, 2, "2000")
	says("BUY-02/S2 a box with its own", "unit", boxes(10, 10000))
	asks(t, pool, 1, "null")
	asks(t, pool, 2, "null")

	amount := func(qty int32, price, total int64) purchaseapi.GoodsReceiptLine {
		l := tablets(qty, total)
		l.UnitPrice = &price
		return l
	}
	other := func(l purchaseapi.GoodsReceiptLine) purchaseapi.GoodsReceiptLine { // never came, so nothing else is told
		l.ProductId, l.UnitId, l.UnitName, l.BaseUnit = 2, new(int64(4)), new("ชิ้น"), new("ชิ้น")
		return l
	}
	for total, want := range map[int64]string{9999: "", 10001: "", 9997: "", 10002: "amount", 9996: "amount"} {
		says(fmt.Sprint("BUY-02/S5 ", total), want, other(amount(3, 3333, total)))
	}
	says("BUY-02/S5 nothing bought", "amount", other(free(tablets(3, 500))))

	s.came(t, till, billOf(free(tablets(100, 0))))
	says("BUY-02/S8 what was free is not the time before", "", tablets(100, 19999))
	s.came(t, till, billOf(boxes(10, 30000)))
	says("BUY-02/S4 both came", "", boxes(10, 30000))
	says("BUY-02/S1 against the last one", "cost", tablets(100, 10000))
	run(t, pool, "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, replaces_id) values (1, 1, 'กล่อง', 12, false, 2)")
	twelve := boxes(10, 36000)
	twelve.UnitId, twelve.UnitFactor = new(int64(5)), new(int32(12))
	says("BUY-02/S4 in place of one that came", "", twelve)

	d := billOf(tablets(100, 30000))
	d.SupplierId, d.BillDiscount = new(int64(2)), nil
	s.came(t, till, d)
	unknown := s.begin(t, till.Actor, billOf(tablets(100, 90000)))
	equal(t, "BUY-02/S7 the cost before is not known", odd(unknown.State.Checks)+blind(unknown.State.Checks), "[cost price amount] [total]")
	none := tablets(100, 1)
	none.Qty = nil
	unknown = s.begin(t, till.Actor, billOf(none))
	equal(t, "BUY-02/S7 how many is not known", odd(unknown.State.Checks)+blind(unknown.State.Checks), "[cost price quantity amount] [total]")
}

func TestTotalOfBill(t *testing.T) {
	s, _ := checking(t)
	two := tablets(1, 5500)
	two.LineDiscount = new(int64(500))
	for _, one := range []struct {
		mode  purchaseapi.TaxMode
		total int64
		want  string
	}{{purchaseapi.TaxNone, 14000, "[]"}, {purchaseapi.TaxNone, 14002, "[]"}, {purchaseapi.TaxNone, 13998, "[]"}, {purchaseapi.TaxNone, 14003, "total[]"}, {purchaseapi.TaxNone, 13997, "total[]"}, {purchaseapi.TaxIncluded, 14000, "[]"}, {purchaseapi.TaxAdded, 14980, "[]"}, {purchaseapi.TaxAdded, 14000, "total[]"}, {purchaseapi.TaxUnknown, 14000, "[total]"}} {
		d := billOf(tablets(1, 10000), two)
		d.TaxMode, d.BillDiscount, d.BillTotal = one.mode, new(int64(1000)), &one.total
		c := s.begin(t, till.Actor, d).State.Checks
		equal(t, fmt.Sprint("BUY-02/S6 BUY-02/S7 ", one.mode, one.total), odd(c)+fmt.Sprint(c.Bill.Unchecked), one.want)
	}
	d := billOf()
	d.BillTotal = new(int64(1))
	equal(t, "BUY-02/S6 no lines", fmt.Sprint(s.begin(t, till.Actor, d).State.Checks.Bill.Unchecked), "[total]")
	d = billOf(tablets(1, 10000))
	d.BillTotal = new(int64(9998))
	one := s.begin(t, till.Actor, d)
	equal(t, "BUY-02/S9 the total stops it", s.confirm(t, till, one.Id, 1), "unusual")
	equal(t, "BUY-02/S9 accepted", s.accept(t, till.Actor, one.Id, 1, -1, one.State.Checks), "")
	equal(t, "BUY-02/S9 it goes on", strings.HasPrefix(s.confirm(t, till, one.Id, 1), "RC-"), true)
	equal(t, "BUY-02/S9 it stays", odd(s.receipt(t, one.Id).Checks), "total+")
}

func TestAcceptUnusual(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	d := billOf(tablets(100, 20000), tablets(100, 20000))
	key := [16]byte{7}
	begun, err := s.startReceipt(t.Context(), till.Actor, key, d)
	if err != nil {
		t.Fatal(err)
	}
	id, first := begun.Id, begun.State.Checks
	version := int32(1)
	now := func() string { t.Helper(); return odd(s.receipt(t, id).Checks) }
	save := func() {
		t.Helper()
		state, err := s.changeReceipt(t.Context(), till.Actor, id, version, d)
		if err != nil {
			t.Fatal(err)
		}
		version = state.Version
	}
	const yeses = "select string_agg(concat_ws(' ', id, line_id, kind, created_by, created_at), ', ' order by id) from purchase.goods_receipt_accepted"
	equal(t, "BUY-02/S9", s.confirm(t, till, id, 1), "unusual")
	equal(t, "BUY-02/S9 nothing came in", rows(t, pool, "select count(*)::text from stock.lot"), 1)
	equal(t, "BUY-02/S9 one line", s.accept(t, till.Actor, id, 1, 0, first)+now(), "cost+|cost")
	_, err = s.confirmReceipt(t.Context(), till.Actor, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
	p, _ := errors.AsType[*problem.Problem](err)
	equal(t, "BUY-02/S9 the other one stops it", p != nil && strings.Contains(p.Message, "บรรทัด 2 (ทุนเทียบครั้งก่อน)") && !strings.Contains(p.Message, "บรรทัด 1"), true)

	was := rows(t, pool, yeses)
	equal(t, "BUY-02/S11 sent again", s.accept(t, helper, id, 1, 0, first)+s.accept(t, till.Actor, id, 1, 0, first), "receipt_of_other")
	save()
	again, err := s.startReceipt(t.Context(), till.Actor, key, d)
	equal(t, "BUY-02/S11 begun again", fmt.Sprint(odd(again.State.Checks), err), "cost+|cost<nil>")
	equal(t, "BUY-02/S11 the same draft again", rows(t, pool, yeses)+now(), was+"cost+|cost")
	d.Lines[0].LotNo, d.Lines[1].LineTotal = new("MADE-UP-L9"), new(int64(10000))
	save()
	equal(t, "BUY-02/S10 only the lot", now(), "cost+")
	equal(t, "BUY-02/S12 from an old draft", s.accept(t, till.Actor, id, 1, 0, first), "changed")
	d.Lines[0].LineTotal = new(int64(30000))
	save()
	equal(t, "BUY-02/S10 another amount", now(), "cost")

	screen := s.receipt(t, id).Checks
	equal(t, "BUY-02/S10", s.accept(t, till.Actor, id, version, 0, screen)+now(), "cost+")
	s.came(t, till, billOf(tablets(100, 12000)))
	equal(t, "BUY-02/S10 another cost before", now(), "cost")
	equal(t, "BUY-02/S10 the screen is old", s.accept(t, till.Actor, id, version, 0, screen)+" "+now(), "changed cost")
	screen = s.receipt(t, id).Checks
	equal(t, "BUY-02/S10 seen again", s.accept(t, till.Actor, id, version, 0, screen)+now(), "cost+")
	asks(t, pool, 1, "3000")
	equal(t, "BUY-02/S10 a price", now(), "cost+ price|price")
	screen = s.receipt(t, id).Checks
	s.accept(t, till.Actor, id, version, 0, screen)
	asks(t, pool, 1, "3001")
	equal(t, "BUY-02/S10 another price", now(), "cost+ price|price")
	equal(t, "BUY-02/S10 the screen is old", s.accept(t, till.Actor, id, version, 0, screen), "changed")
	screen = s.receipt(t, id).Checks
	s.accept(t, till.Actor, id, version, 0, screen)
	s.accept(t, till.Actor, id, version, 1, screen)

	kept := d.Lines[1]
	d.Lines = d.Lines[:1]
	save()
	d.Lines = append(d.Lines, kept)
	save()
	equal(t, "BUY-02/S11 a line that was away", now(), "cost+ price+|price")
	asks(t, pool, 1, "null")
	equal(t, "BUY-02/S9 all is accepted", strings.HasPrefix(s.confirm(t, till, id, version), "RC-"), true)
	one := s.receipt(t, id).Checks
	equal(t, "BUY-02/S9 only what held stays", odd(one)+" "+*one.Lines[0].Unusual[0].AcceptedBy, "cost+ สมมติ เจ้าของ")
	equal(t, "BUY-02/S14 confirmed", s.accept(t, till.Actor, id, version, 0, screen), "receipt_confirmed")
	for _, sql := range []string{"delete from purchase.goods_receipt_accepted", "update purchase.goods_receipt_accepted set created_by = 2", "insert into purchase.goods_receipt_accepted (shop_id, receipt_id, kind, seen, created_by) values (1, 1, 'total', 'x', 1)"} {
		if _, err := pool.Exec(t.Context(), sql); db.Violated(err) != "goods_receipt_stays" {
			t.Errorf("BUY-02/S9 %s: %v", sql, err)
		}
	}

	draft := s.begin(t, till.Actor, billOf(tablets(100, 90000)))
	equal(t, "BUY-02/S14 of another shop", s.accept(t, other.Actor, draft.Id, 1, 0, draft.State.Checks), "receipt_not_found")
	_, err = s.acceptLine(t.Context(), till.Actor, draft.Id, purchaseapi.GoodsReceiptAccept{Version: 1, Line: new(int32(1))})
	equal(t, "BUY-02/S14 no such line", refused(t, err), "invalid line")
	there := s.begin(t, other.Actor, billOf(tablets(100, 90000))).State.Checks
	equal(t, "BUY-02/S14 what came to another shop", odd(there)+blind(there), "[cost price quantity unit amount] [total]")
}

func TestUnusualTimesOfShop(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	run(t, pool, "insert into org.shop_setting (shop_id, key, value) values (1, 'unusual_cost_times', '3'), (2, 'unusual_cost_times', '20')")
	equal(t, "BUY-02/S15 nearly", odd(s.begin(t, till.Actor, billOf(tablets(100, 29999))).State.Checks), "")
	equal(t, "BUY-02/S15", odd(s.begin(t, till.Actor, billOf(tablets(100, 30000))).State.Checks), "cost")
}

func TestTwoOfOneProductAtOnce(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	low, high := billOf(tablets(100, 5500)), billOf(tablets(100, 19000)) // each is fine after 100.00, and not after the other
	high.SupplierId = new(int64(2))
	one, two := s.begin(t, till.Actor, low), s.begin(t, helper, high)
	equal(t, "BUY-02/S12 before", odd(one.State.Checks)+odd(two.State.Checks), "")
	got := bothWait(t, pool, "select pg_advisory_xact_lock(hashtextextended('stock.product 1 1', 0))",
		func() string { return s.confirm(t, till, one.Id, 1) }, func() string { return s.confirm(t, receiver{helper, false}, two.Id, 1) })
	equal(t, "BUY-02/S12 at the same moment "+got[0]+" "+got[1], (got[0] == "unusual") != (got[1] == "unusual"), true)
	equal(t, "BUY-02/S12 one came in", rows(t, pool, "select count(*)::text from stock.lot"), 2)
}

func TestWhoMayNotSeeCosts(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	d := billOf(tablets(100, 30000))
	high := s.begin(t, helper, d)
	d.Lines[0].LineTotal = new(int64(3000))
	low := s.begin(t, helper, d)
	text := func(v any) string {
		all, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(all)
	}
	equal(t, "BUY-02/S13 up or down", text(high.State), text(low.State))
	d.Lines[0].LineTotal = new(int64(10000))
	equal(t, "BUY-02/S13 as when it is fine", text(s.begin(t, helper, d).State), text(low.State))
	d.Lines[0].LineTotal = new(int64(3000))
	equal(t, "BUY-02/S13 what they get", odd(low.State.Checks)+fmt.Sprint(low.State.Checks.Lines[0].AtConfirm)+blind(low.State.Checks), "[cost price quantity][amount] [total]")
	equal(t, "BUY-02/S13 who may gets it at once", odd(s.receipt(t, low.Id).Checks), "cost")
	refusal := func(id int64) string {
		_, err := s.confirmReceipt(t.Context(), helper, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
		p, _ := errors.AsType[*problem.Problem](err)
		return text(p)
	}
	equal(t, "BUY-02/S13 the refusal", refusal(high.Id), refusal(low.Id))
	mine, err := s.goodsReceipt(t.Context(), receiver{helper, false}, low.Id)
	if err != nil || strings.Contains(text(mine), "compared") || strings.Contains(text(mine), "10000") {
		t.Errorf("BUY-02/S13 %v %s", err, text(mine))
	}
	seen := s.receipt(t, low.Id).Checks.Lines[0].Compared
	equal(t, "BUY-02/S13 who may", text(seen), `{"lastCost":10000,"lastQty":100,"mostQty":100,"priceFactor":null,"priceSatang":null}`)

	equal(t, "BUY-02/S13 their own", s.accept(t, helper, low.Id, 1, 0, mine.Checks)+odd(mine.Checks), "cost")
	if log := rows(t, pool, "select concat_ws(' ', action, reason, before, after, other_columns) from platform.audit_log where action in ('goods_receipt.accepted', 'goods_receipt.told_unusual') order by id"); !strings.Contains(log, `"kind": "cost"`) || strings.Count(log, `"kinds": "cost"`) != 2 || regexp.MustCompile("10000|3000").MatchString(log) {
		t.Errorf("BUY-02/S13 the log: %s", log)
	}
	equal(t, "BUY-02/S13 it goes on", strings.HasPrefix(s.confirm(t, receiver{helper, false}, low.Id, 1), "RC-"), true)
	of := s.begin(t, till.Actor, d)
	equal(t, "BUY-02/S13 of another", s.accept(t, helper, of.Id, 1, 0, of.State.Checks), "receipt_of_other")
}

func TestOneAnswerForEachProduct(t *testing.T) {
	s, pool := checking(t)
	b := func(satang int64) purchaseapi.GoodsReceiptLine {
		l := tablets(100, satang)
		l.ProductId, l.UnitId, l.UnitName, l.BaseUnit = 2, new(int64(4)), new("ชิ้น"), new("ชิ้น")
		return l
	}
	s.came(t, till, billOf(tablets(100, 10000), b(10000)))
	me := receiver{helper, false}
	type draft struct {
		id      int64
		version int32
	}
	start := func(lines ...purchaseapi.GoodsReceiptLine) *draft {
		return &draft{s.begin(t, helper, billOf(lines...)).Id, 1}
	}
	save := func(who receiver, d *draft, lines ...purchaseapi.GoodsReceiptLine) string {
		t.Helper()
		state, err := s.changeReceipt(t.Context(), who.Actor, d.id, d.version, billOf(lines...))
		if err != nil {
			t.Fatal(err)
		}
		d.version = state.Version
		return odd(state.Checks)
	}
	reads := func(who receiver, d *draft) purchaseapi.GoodsReceiptChecks {
		t.Helper()
		one, err := s.goodsReceipt(t.Context(), who, d.id)
		if err != nil {
			t.Fatal(err)
		}
		return one.Checks
	}
	tries := func(d *draft) string {
		t.Helper()
		_, err := s.confirmReceipt(t.Context(), helper, d.id, purchaseapi.GoodsReceiptConfirm{Version: d.version})
		if p, ok := errors.AsType[*problem.Problem](err); ok {
			return p.Message
		}
		return fmt.Sprint(err)
	}

	one := start(tablets(100, 30000))
	first := tries(one)
	equal(t, "BUY-02/S16 the name", strings.Contains(first, "บรรทัด 1 (ทุนเทียบครั้งก่อน)"), true)
	for _, satang := range []int64{10000, 19999, 20000, 1} {
		equal(t, fmt.Sprint("BUY-02/S16 then ", satang), save(me, one, tablets(100, satang))+" "+tries(one), "cost "+first)
	}
	save(me, one)
	equal(t, "BUY-02/S16 away and back", save(me, one, tablets(100, 10000))+" "+tries(one), "cost "+first)
	equal(t, "BUY-02/S16 accepted", s.accept(t, helper, one.id, one.version, 0, reads(me, one))+odd(reads(me, one)), "cost+")
	equal(t, "BUY-02/S16 another amount after that", save(me, one, tablets(100, 10001))+" "+tries(one), "cost "+first)
	equal(t, "BUY-02/S16 who may sees that it is held", fmt.Sprint(reads(till, one).Lines[0].Unusual[0].IsHeld), "true")
	equal(t, "BUY-02/S16 who may accepts it", s.accept(t, till.Actor, one.id, one.version, 0, reads(till, one)), "")
	equal(t, "BUY-02/S16 it goes on", tries(one), "<nil>")

	many := start(tablets(100, 10001), tablets(100, 90000), tablets(100, 10002))
	tries(many)
	equal(t, "BUY-02/S16 every line alike", odd(reads(me, many)), "cost|cost|cost")

	wrong := tablets(100, 30000)
	wrong.UnitPrice = new(int64(1))
	other := start(wrong)
	said := tries(other)
	equal(t, "BUY-02/S16 only what they know", strings.Contains(said, "จำนวนคูณราคา") && !strings.Contains(said, "ทุน"), true)
	equal(t, "BUY-02/S16 nothing was told", rows(t, pool, fmt.Sprint("select count(*)::text from purchase.goods_receipt_told where receipt_id = ", other.id)), 0)

	two := start(tablets(100, 10000), b(90000))
	stop := tries(two)
	equal(t, "BUY-02/S16 the other product", strings.Contains(stop, "บรรทัด 2 (ทุนเทียบครั้งก่อน)") && !strings.Contains(stop, "บรรทัด 1"), true)
	for _, satang := range []int64{19999, 20001} { // fine, and not
		equal(t, fmt.Sprint("BUY-02/S16 not checked again ", satang), save(me, two, tablets(100, satang), b(90000))+fmt.Sprint(strings.Contains(tries(two), "บรรทัด 1 (แก้ตัวเลขหลังตรวจแล้ว)")), "changed|costtrue")
	}
	equal(t, "BUY-02/S16 as it was", save(me, two, tablets(100, 10000), b(90000))+fmt.Sprint(len(reads(me, two).Lines[0].Unusual)), "cost0")
	equal(t, "BUY-02/S16 the line", s.accept(t, helper, two.id, two.version, 1, reads(me, two)), "")
	equal(t, "BUY-02/S16 nothing else to do", tries(two), "<nil>")

	last := start(tablets(100, 90000))
	tries(last)
	equal(t, "BUY-02/S16 who may saves it", save(till, last, tablets(100, 10000)), "")
	const log = "select concat_ws(' ', staff_id, after) from platform.audit_log where action = 'goods_receipt.told_unusual' order by id"
	if got := rows(t, pool, log); !strings.Contains(got, fmt.Sprintf(`3 {"kinds": "cost", "product_id": 1, "receipt_id": %d}`, one.id)) || !strings.Contains(got, fmt.Sprintf(`3 {"kinds": "", "product_id": 1, "receipt_id": %d}`, two.id)) || strings.Count(got, "kinds") != 5 {
		t.Errorf("BUY-02/S16 the log: %s", got)
	}
}
