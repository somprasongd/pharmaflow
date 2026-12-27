package purchase

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/purchase/internal/purchaseapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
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
	says("BUY-02/S8 the one before it is", "cost", tablets(100, 20000))
	s.came(t, till, billOf(tablets(100, 10000), free(tablets(100, 0))))
	says("BUY-02/S8 free next to what was bought", "", tablets(100, 19999))
	says("BUY-02/S8 free next to what was bought", "cost", tablets(100, 20000))
	s.came(t, till, billOf(boxes(10, 30000)))
	says("BUY-02/S4 both came", "", boxes(10, 30000))
	says("BUY-02/S1 against the last one", "cost", tablets(100, 10000))
	run(t, pool, "update catalog.product_unit set retired_at = now(), retired_by = 1 where id = 2; insert into catalog.product_unit (organization_id, product_id, name, factor, is_base, replaces_id) values (1, 1, 'กล่อง', 12, false, 2)")
	twelve := boxes(10, 36000)
	twelve.UnitId, twelve.UnitFactor = new(int64(5)), new(int32(12))
	says("BUY-02/S4 in place of one that came", "", twelve)

	s.came(t, till, billOf(tablets(100, 0)))
	says("BUY-02/S8 for nothing twice", "", tablets(100, 0))
	says("BUY-02/S8 for something after nothing", "cost", tablets(100, 1))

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
	equal(t, "BUY-02/S10 a price", now(), "cost price|price")
	screen = s.receipt(t, id).Checks
	s.accept(t, till.Actor, id, version, 0, screen)
	asks(t, pool, 1, "3001")
	equal(t, "BUY-02/S10 another price", now(), "cost price|price")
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
	equal(t, "BUY-02/S10 no price, as when it was accepted", now(), "cost+")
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
		func() string { return s.confirm(t, till, one.Id, 1) }, func() string { return s.confirm(t, receiver{helper, false, false}, two.Id, 1) })
	equal(t, "BUY-02/S12 at the same moment "+got[0]+" "+got[1], (got[0] == "unusual") != (got[1] == "unusual"), true)
	equal(t, "BUY-02/S12 one came in", rows(t, pool, "select count(*)::text from stock.lot"), 2)
}

// TestAcceptedAsItIs changes one thing after another in a line with a wrong amount, and in what its cost comes from.
func TestAcceptedAsItIs(t *testing.T) {
	s, pool := checking(t)
	run(t, pool, "insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 2, 'กล่อง', 1, false)")
	line := func() purchaseapi.GoodsReceiptDetails {
		l := tablets(10, 6000)
		l.UnitPrice = new(int64(500))
		return billOf(l, productTwo(1, 10000))
	}
	for what, change := range map[string]func(d *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine){
		"product": func(_ *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine) {
			l.ProductId, l.UnitId, l.UnitName, l.BaseUnit = 2, new(int64(4)), new("ชิ้น"), new("ชิ้น")
		},
		"unit": func(_ *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine) {
			l.UnitId, l.UnitName, l.UnitFactor = new(int64(2)), new("กล่อง"), new(int32(10))
		},
		"qty": func(_ *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine) {
			l.Qty, l.UnitPrice = new(int32(5)), new(int64(1000))
		},
		"free": func(_ *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine) { l.FreeQty = new(int32(1)) },
		"unit price": func(_ *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine) {
			l.UnitPrice = new(int64(501))
		},
		"total": func(_ *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine) {
			l.LineTotal = new(int64(6001))
		},
		"discount": func(_ *purchaseapi.GoodsReceiptDetails, l *purchaseapi.GoodsReceiptLine) {
			l.LineDiscount = new(int64(1))
		},
		"bill discount": func(d *purchaseapi.GoodsReceiptDetails, _ *purchaseapi.GoodsReceiptLine) {
			d.BillDiscount = new(int64(100))
		},
	} {
		d := line()
		one := s.begin(t, till.Actor, d)
		equal(t, "BUY-02/S10", s.accept(t, till.Actor, one.Id, 1, 0, one.State.Checks)+odd(s.receipt(t, one.Id).Checks), "amount+")
		change(&d, &d.Lines[0])
		state, err := s.changeReceipt(t.Context(), till.Actor, one.Id, 1, d)
		equal(t, "BUY-02/S10 another "+what, fmt.Sprint(odd(state.Checks), err), "amount<nil>")
	}

	s.came(t, till, billOf(tablets(100, 10000)))
	many := s.begin(t, till.Actor, billOf(tablets(5000, 500000)))
	s.accept(t, till.Actor, many.Id, 1, 0, many.State.Checks)
	s.came(t, till, billOf(free(tablets(200, 0))))
	equal(t, "BUY-02/S10 another receipt has most", odd(s.receipt(t, many.Id).Checks), "quantity")
}

func TestLastIsLastInStock(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	slow := billOf(tablets(100, 15000))
	slow.SupplierId = new(int64(2))
	one, two := s.begin(t, till.Actor, slow), s.begin(t, helper, billOf(tablets(100, 10000)))
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := tx.Exec(t.Context(), "select from purchase.supplier where id = 2 for update"); err != nil {
		t.Fatal(err)
	}
	answer := make(chan string, 1)
	go func() { answer <- s.confirm(t, till, one.Id, 1) }()
	const waits = "select count(*)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()"
	for end := time.Now().Add(20 * time.Second); rows(t, pool, waits) == "0"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("it does not wait")
		}
	}
	equal(t, "BUY-02/S12 the quick one", strings.HasPrefix(s.confirm(t, assistant, two.Id, 1), "RC-"), true)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-02/S12 the slow one", strings.HasPrefix(soon.From(t, "the slow one", answer), "RC-"), true)
	equal(t, "BUY-02/S12 against the slow one", odd(s.begin(t, till.Actor, billOf(tablets(100, 25000))).State.Checks), "")
}

// productTwo is some of product 2.
func productTwo(qty int32, satang int64) purchaseapi.GoodsReceiptLine {
	l := tablets(qty, satang)
	l.ProductId, l.UnitId, l.UnitName, l.BaseUnit = 2, new(int64(4)), new("ชิ้น"), new("ชิ้น")
	return l
}

// goingOn is a draft that somebody goes on with.
type goingOn struct {
	s       *Service
	id      int64
	version int32
}

func (d *goingOn) save(t *testing.T, who receiver, lines ...purchaseapi.GoodsReceiptLine) string {
	t.Helper()
	state, err := d.s.changeReceipt(t.Context(), who.Actor, d.id, d.version, billOf(lines...))
	if err != nil {
		t.Fatal(err)
	}
	d.version = state.Version
	return odd(state.Checks)
}

func (d *goingOn) read(t *testing.T, who receiver) purchaseapi.GoodsReceiptChecks {
	t.Helper()
	one, err := d.s.goodsReceipt(t.Context(), who, d.id)
	if err != nil {
		t.Fatal(err)
	}
	return one.Checks
}

func (d *goingOn) accept(t *testing.T, who receiver, line int32) string {
	t.Helper()
	return d.s.accept(t, who.Actor, d.id, d.version, line, d.read(t, who))
}

// confirm gives what the refusal says of the lines, or nothing.
func (d *goingOn) confirm(t *testing.T, who receiver) string {
	t.Helper()
	_, err := d.s.confirmReceipt(t.Context(), who.Actor, d.id, purchaseapi.GoodsReceiptConfirm{Version: d.version})
	if p, ok := errors.AsType[*problem.Problem](err); ok && p.Code == "unusual" {
		said := strings.TrimPrefix(p.Message, "มีข้อผิดปกติที่ยังไม่มีใครยืนยัน: ")
		return said[:strings.Index(said, " แก้ให้ถูก")]
	} else if err != nil {
		t.Fatal(err)
	}
	return ""
}

var assistant = receiver{helper, false, false}

// tomorrow makes every answer a day older, also of confirmed receipts, which nobody else can change.
const tomorrow = "alter table purchase.goods_receipt_told disable trigger keep_receipt_told; update purchase.goods_receipt_told set created_at = created_at - interval '24 hours'; alter table purchase.goods_receipt_told enable trigger keep_receipt_told"

func TestWhoMayNotSeeCosts(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	asks(t, pool, 1, "1000")
	text := func(v any) string {
		all, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(all)
	}
	start := func(satang int64) purchaseapi.GoodsReceiptStarted {
		return s.begin(t, helper, billOf(tablets(100, satang)))
	}
	high, low := start(30000), start(4000)
	equal(t, "BUY-02/S13 up or down", odd(high.State.Checks), "")
	equal(t, "BUY-02/S13 fine or not", text(high.State), text(start(19999).State))
	equal(t, "BUY-02/S13 what they get", odd(low.State.Checks)+fmt.Sprint(low.State.Checks.Lines[0].AtConfirm)+blind(low.State.Checks), "price[cost][amount] [total]")
	many := s.begin(t, helper, billOf(tablets(1000, 150000), productTwo(1, 100))).State.Checks
	equal(t, "BUY-02/S13 the quantity at once", odd(many)+fmt.Sprint(many.Lines[1].AtConfirm, many.Lines[1].Unchecked), "quantity[cost] [price quantity unit amount]")
	equal(t, "BUY-02/S13 who may gets it at once", odd(s.receipt(t, high.Id).Checks), "cost")

	asks(t, pool, 1, "null")
	refusal := func(id int64) string {
		_, err := s.confirmReceipt(t.Context(), helper, id, purchaseapi.GoodsReceiptConfirm{Version: 1})
		p, _ := errors.AsType[*problem.Problem](err)
		return text(p)
	}
	up := refusal(high.Id)
	run(t, pool, tomorrow)
	equal(t, "BUY-02/S13 the refusal", up, refusal(low.Id))
	mine, err := s.goodsReceipt(t.Context(), assistant, low.Id)
	if err != nil || strings.Contains(text(mine), "compared") || strings.Contains(text(mine), "10000") {
		t.Errorf("BUY-02/S13 %v %s", err, text(mine))
	}
	equal(t, "BUY-02/S13 who may", text(s.receipt(t, low.Id).Checks.Lines[0].Compared), `{"lastCost":10000,"lastQty":100,"mostQty":100,"priceFactor":null,"priceSatang":null}`)
	equal(t, "BUY-02/S13 their own", s.accept(t, helper, low.Id, 1, 0, mine.Checks)+odd(mine.Checks), "cost")
	equal(t, "BUY-02/S13 it goes on", strings.HasPrefix(s.confirm(t, assistant, low.Id, 1), "RC-"), true)
	done := goingOn{s, low.Id, 1}
	equal(t, "BUY-02/S13 confirmed", odd(done.read(t, assistant))+blind(done.read(t, assistant))+odd(done.read(t, till)), "[] []cost+")
	if log := rows(t, pool, "select concat_ws(' ', action, reason, before, after - 'confirmed_at', other_columns) from platform.audit_log where action in ('goods_receipt.accepted', 'goods_receipt.told_cost', 'goods_receipt.confirmed')"); !strings.Contains(log, `"kind": "cost"`) || !strings.Contains(log, "is_cost_unusual") || regexp.MustCompile(`10000|30000|4000|300/|40/|is_cost_unusual"`).MatchString(log) {
		t.Errorf("BUY-02/S13 the log: %s", log)
	}

	// They know 40 satang for a tablet now, and not what others typed.
	asks(t, pool, 1, "2")
	for _, satang := range []int64{4000, 9000} {
		of := goingOn{s, s.begin(t, till.Actor, billOf(tablets(100, satang))).Id, 1}
		equal(t, "BUY-02/S13 of another", odd(of.read(t, assistant))+fmt.Sprint(of.read(t, assistant).Lines[0].AtConfirm), "[cost price]")
		equal(t, "BUY-02/S13 of another", of.accept(t, assistant, 0), "receipt_of_other")
		of.accept(t, till, 0)
		equal(t, "BUY-02/S13 of another, confirmed", of.confirm(t, till)+odd(of.read(t, assistant))+blind(of.read(t, assistant)), "[] []")
	}
}

func TestOneAnswerADay(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000), productTwo(100, 10000)))
	start := func(lines ...purchaseapi.GoodsReceiptLine) *goingOn {
		return &goingOn{s, s.begin(t, helper, billOf(lines...)).Id, 1}
	}
	const cost, changed = "(ทุนเทียบครั้งก่อน)", "(ตัวเลขต่างจากที่ตรวจไปแล้ว)"

	one := start(tablets(100, 30000))
	equal(t, "BUY-02/S16 the first time", one.confirm(t, assistant), "บรรทัด 1 "+cost)
	equal(t, "BUY-02/S16 and nothing came in", rows(t, pool, "select count(*)::text from stock.lot"), 2)
	equal(t, "BUY-02/S16 the same again", odd(one.read(t, assistant))+one.confirm(t, assistant), "costบรรทัด 1 "+cost)
	for _, satang := range []int64{10000, 19999, 20000, 1} { // fine, and not
		equal(t, fmt.Sprint("BUY-02/S16 then ", satang), one.save(t, assistant, tablets(100, satang))+one.confirm(t, assistant), "changedบรรทัด 1 "+changed)
		equal(t, fmt.Sprint("BUY-02/S16 in another draft ", satang), start(tablets(100, satang)).confirm(t, assistant), "บรรทัด 1 "+changed)
	}
	equal(t, "BUY-02/S16 as many for as much each", one.save(t, assistant, tablets(200, 60000)), "cost")
	one.save(t, assistant, tablets(100, 30000), tablets(100, 10000))
	equal(t, "BUY-02/S16 next to another lot", odd(one.read(t, assistant)), "changed|changed")
	one.save(t, assistant)
	equal(t, "BUY-02/S16 away and back", one.save(t, assistant, tablets(100, 10000)), "changed")
	equal(t, "BUY-02/S16 accepted", one.accept(t, assistant, 0)+odd(one.read(t, assistant)), "changed+")
	equal(t, "BUY-02/S16 and another one", one.save(t, assistant, tablets(100, 90000)), "changed")
	equal(t, "BUY-02/S16 who may sees what it is", odd(one.read(t, till)), "cost")
	equal(t, "BUY-02/S16 who may accepts it", one.accept(t, till, 0)+one.confirm(t, assistant), "")
	run(t, pool, tomorrow)

	many := start(tablets(100, 20000), tablets(100, 90000), tablets(100, 100000)) // the last time was 900.00
	equal(t, "BUY-02/S16 all lines of one product alike", many.confirm(t, assistant), "บรรทัด 1 "+cost+" · บรรทัด 2 "+cost+" · บรรทัด 3 "+cost)
	equal(t, "BUY-02/S16 one of them alone", many.save(t, assistant, tablets(100, 90000)), "changed")
	run(t, pool, tomorrow)

	wrong := tablets(100, 900)
	wrong.UnitPrice = new(int64(1))
	other := start(wrong)
	equal(t, "BUY-02/S16 what they know first", other.confirm(t, assistant), "บรรทัด 1 (จำนวนคูณราคาไม่ตรงยอดบรรทัด)")
	equal(t, "BUY-02/S16 no answer yet", fmt.Sprint(other.read(t, assistant).Lines[0].AtConfirm), "[cost]")

	two := start(tablets(100, 90000), productTwo(100, 90000))
	equal(t, "BUY-02/S16 the other product", two.confirm(t, assistant), "บรรทัด 2 "+cost)
	equal(t, "BUY-02/S16 nobody changed it", fmt.Sprint(len(two.read(t, assistant).Lines[0].Unusual), odd(two.read(t, assistant))), "0cost")
	equal(t, "BUY-02/S16 it was fine, and is not checked again", two.save(t, assistant, tablets(100, 90001), productTwo(100, 90000)), "changed|cost")
	two.save(t, assistant, tablets(100, 90000), productTwo(100, 90000))
	s.came(t, till, billOf(tablets(100, 100000)))
	equal(t, "BUY-02/S16 nobody changed it, and another receipt came", fmt.Sprint(len(two.read(t, assistant).Lines[0].Unusual), odd(two.read(t, assistant))), "0cost")
	s.came(t, till, billOf(tablets(100, 200000)))
	equal(t, "BUY-02/S16 it is not fine any more", two.confirm(t, assistant), "บรรทัด 1 "+cost+" · บรรทัด 2 "+cost)
	equal(t, "BUY-02/S16 both lines", two.accept(t, assistant, 0)+two.accept(t, assistant, 1)+two.confirm(t, assistant), "")

	const log = "select concat_ws(' ', staff_id, after) from platform.audit_log where action in ('goods_receipt.told_cost', 'goods_receipt.confirmed') and after ? 'product_id' and not after ? 'position'"
	for _, want := range []string{fmt.Sprintf(`3 {"product_id": 1, "receipt_id": %d}`, one.id), fmt.Sprintf(`3 {"product_id": 1, "receipt_id": %d}`, two.id), fmt.Sprintf(`3 {"product_id": 2, "receipt_id": %d}`, two.id)} {
		if got := rows(t, pool, log); strings.Count(got, want) != 1 {
			t.Errorf("BUY-02/S16 the log: %s, want %s", got, want)
		}
	}
}

// TestNothingUnusualUnseen goes the two ways that let something unusual in before, in one draft and in a new one.
func TestNothingUnusualUnseen(t *testing.T) {
	for _, isNew := range []bool{false, true} {
		s, pool := checking(t)
		s.came(t, till, billOf(tablets(100, 10000)))
		next := func(d *goingOn, lines ...purchaseapi.GoodsReceiptLine) (*goingOn, string) {
			if isNew {
				begun := s.begin(t, helper, billOf(lines...))
				return &goingOn{s, begun.Id, 1}, odd(begun.State.Checks)
			}
			return d, d.save(t, assistant, lines...)
		}
		stopped := func(d *goingOn, what, want string) {
			t.Helper()
			equal(t, fmt.Sprint("BUY-02/S17 ", what, isNew), d.confirm(t, assistant), "บรรทัด 1 ("+want+")")
		}

		first := &goingOn{s, s.begin(t, helper, billOf(tablets(100, 30000))).Id, 1}
		stopped(first, "the cost", "ทุนเทียบครั้งก่อน")
		first, says := next(first, tablets(90000, 9000000))
		equal(t, "BUY-02/S17 then the quantity", says, "quantity changed")
		stopped(first, "then the quantity", "จำนวนเทียบที่เคยรับ, ตัวเลขต่างจากที่ตรวจไปแล้ว")
		run(t, pool, tomorrow)

		second := &goingOn{s, s.begin(t, helper, billOf(tablets(1000, 100000))).Id, 1}
		stopped(second, "the quantity", "จำนวนเทียบที่เคยรับ")
		equal(t, "BUY-02/S17 accepted", second.accept(t, assistant, 0), "")
		second, says = next(second, tablets(1000, 10000000))
		equal(t, "BUY-02/S17 then the amount", says, "quantity")
		stopped(second, "then the amount", "จำนวนเทียบที่เคยรับ")
		second.accept(t, assistant, 0)
		stopped(second, "and the cost", "ทุนเทียบครั้งก่อน")
		equal(t, "BUY-02/S17 nothing came in", rows(t, pool, "select count(*)::text from stock.lot"), 1)
		second.save(t, assistant, tablets(1000, 20000000))
		equal(t, "BUY-02/S17 as it is now", second.accept(t, assistant, 0)+second.confirm(t, assistant), "")
		equal(t, "BUY-02/S17 it stays in the receipt", odd(second.read(t, till))+"/"+odd(second.read(t, assistant)), "cost+ quantity+ changed+/quantity+ changed+")
	}
}

func TestAcceptedIsNothingElse(t *testing.T) {
	s, pool := checking(t)
	s.came(t, till, billOf(tablets(100, 10000)))
	lots := &goingOn{s, s.begin(t, till.Actor, billOf(tablets(600, 60000), tablets(600, 60000))).Id, 1}
	equal(t, "BUY-02/S10 one lot", lots.accept(t, till, 0)+odd(lots.read(t, till)), "quantity+|quantity")
	equal(t, "BUY-02/S10 more of the other lot", lots.save(t, till, tablets(600, 60000), tablets(700, 70000)), "quantity|quantity")

	one := &goingOn{s, s.begin(t, helper, billOf(tablets(100, 30000))).Id, 1}
	equal(t, "BUY-02/S16 the cost", one.confirm(t, assistant), "บรรทัด 1 (ทุนเทียบครั้งก่อน)")
	equal(t, "BUY-02/S16 another cost", one.save(t, assistant, tablets(100, 90000)), "changed")
	equal(t, "BUY-02/S16 accepted that it changed", one.accept(t, assistant, 0)+odd(one.read(t, assistant)), "changed+")
	equal(t, "BUY-02/S16 and not the cost", odd(one.read(t, till)), "cost")

	run(t, pool, `insert into org.staff (organization_id, name) values (1, 'สมมติ ผู้ช่วยสอง'); insert into org.staff_shop (shop_id, staff_id, role) values (1, 4, 'owner');
		insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 4, 'view-cost', false)`)
	second := receiver{db.Actor{Shop: 1, Staff: 4, Device: 2}, false, false}
	theirs := &goingOn{s, s.begin(t, second.Actor, billOf(tablets(100, 90000))).Id, 1}
	equal(t, "BUY-02/S16 nobody told the second one", odd(theirs.read(t, second))+fmt.Sprint(theirs.read(t, second).Lines[0].AtConfirm), "[cost]")
	equal(t, "BUY-02/S16 the second one asks", theirs.confirm(t, second), "บรรทัด 1 (ทุนเทียบครั้งก่อน)")

	run(t, pool, tomorrow)
	equal(t, "BUY-02/S16 a day later the cost is open", one.confirm(t, assistant), "บรรทัด 1 (ทุนเทียบครั้งก่อน)")
}
