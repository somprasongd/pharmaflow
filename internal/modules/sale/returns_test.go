package sale

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
)

// cameBack writes a return of bill 1 past the checks of returnGoods. parts: line, lot, quantity, condition and satang of each.
func cameBack(n int, satang int64, parts string) string {
	return fmt.Sprintf(`select set_config('pf.staff_id', '1', true), set_config('pf.shop_id', '1', true), set_config('pf.device_id', '2', true), set_config('pf.action', 'bill.returned', true);
		insert into sale.sale_return (legal_entity_id, sale_id, n, return_no, event_id, content_hash, reason, amount) values (1, 1, %d, 'RF-MADE-UP-%[1]d', gen_random_uuid(), '', 'สมมติ แพ้ยา', %d);
		insert into sale.sale_return_line (return_id, line_id, lot_id, qty_base, condition, amount) select max(r.id), v.* from sale.sale_return r, (values %s) v group by 2, 3, 4, 5, 6 order by 2, 3;
		insert into sale.sale_return_payment (return_id, method, channel, amount) select max(r.id), 'cash', 'เงินสด', %[2]d from sale.sale_return r`, n, satang, parts)
}

func (s shop) returnsOf(t *testing.T, bill int64) saleapi.BillReturns {
	t.Helper()
	out, err := s.returns(t.Context(), manager, true, bill)
	if err != nil {
		t.Fatalf("bill %d: %v", bill, err)
	}
	for i := range out.Returns {
		if age := time.Since(*out.Returns[i].At); age < -time.Minute || age > time.Hour {
			t.Errorf("BIL-03/S7 returned %v ago", age)
		}
		out.Returns[i].At = &time.Time{}
	}
	return out
}

func TestWhatCanComeBack(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 2, new("2099-12-31"), new(int64(500*2)))
	s.receive(t, 2, 2, 5, nil, nil)
	s.run(t, "update stock.lot set lot_no = 'สมมติ-1' where id = 1")
	unknown := soaps(1, 1000)
	unknown.Product = 99
	mixed := pieces(2, 6, 1, 2, 2, 4) // lot 2 is all but one
	b := off(bill(1, mixed, pieces(1, 5), unknown), 200, 100, 70, 30)
	s.record(t, till, 1, pays(b, -50, coins(*b.Total-50)))
	const paid = 12000 - 200 - 50
	line := func(n, qty int, why string, net, lacks int, lots ...string) string {
		return fmt.Sprintf(`{"lacksQty":%d,"line":%d,"lots":[%s],"netSatang":%d,"qtyBase":%d,"why":%s}`, lacks, n, strings.Join(lots, ","), net, qty, why)
	}
	lot := func(id int, about string, expired bool, sold, back int) string {
		return fmt.Sprintf(`{%s,"isExpired":%t,"leftQty":%d,"lotId":%d,"lotNo":%s,"returnedQty":%d,"soldQty":%d}`, strings.Split(about, "|")[0], expired, sold-back, id, strings.Split(about, "|")[1], back, sold)
	}
	const one, two = `"expiresOn":"2099-12-31"|"สมมติ-1"`, `"expiresOn":null|null`
	last := line(3, 1, `"line_not_in_stock"`, 970, 0)
	is := s.returnsOf(t, 1)
	equal(t, "BIL-03/S1 BIL-03/S2 BIL-03/S3 BIL-03/S4 nothing came back", body(is), fmt.Sprintf(`{"cashStepSatang":25,"leftSatang":10830,"lines":[%s,%s,%s],"paidSatang":%d,"returns":[],"why":null}`,
		line(1, 6, "null", 5900, 0, lot(1, one, false, 2, 0), lot(2, two, false, 4, 0)), line(2, 5, "null", 4930, 5, lot(0, `"expiresOn":null|null`, false, 5, 0)), last, paid))

	s.run(t, cameBack(1, 983, "(1, 1, 1, 'sellable', 983)")) // 5900 ÷ 6 is 983.33
	s.run(t, cameBack(2, 1967, "(1, 1, 1, 'unchecked', 983), (1, 2, 1, 'unsellable', 984)"))
	s.receive(t, 3, 1, 9, new("2099-01-31"), nil)
	for i, qty := range []int32{1, 2} {
		if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
			_, err := s.stock.FillBackorder(ctx, tx, stock.Fill{Backorder: 1, By: fmt.Sprintf("purchase.goods_receipt_line:%d", 3+i), Lot: 3, Qty: qty})
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	s.run(t, "update stock.lot set exp_date = '2026-01-31' where id = 1")
	is = s.returnsOf(t, 1)
	equal(t, "BIL-03/S1 BIL-03/S2 BIL-03/S4 after two came back and goods came in", body(is.Lines), "["+strings.Join([]string{
		line(1, 6, "null", 5900, 0, lot(1, `"expiresOn":"2026-01-31"|"สมมติ-1"`, true, 2, 2), lot(2, two, false, 4, 1)),
		line(2, 5, "null", 4930, 2, lot(3, `"expiresOn":"2099-01-31"|null`, false, 3, 0), lot(0, `"expiresOn":null|null`, false, 2, 0)), last}, ",")+"]")
	equal(t, "BIL-03/S4 what is left", fmt.Sprint(*is.PaidSatang, *is.LeftSatang), fmt.Sprint(paid, 2950+4930))
	head := `{"amountSatang":%d,"at":"0001-01-01T00:00:00Z","deviceId":2,"deviceName":"หลังร้าน","isVoid":false,"lines":[%s],"no":"RF-MADE-UP-%d","payments":[{"amountSatang":%[1]d,"channel":"เงินสด","method":"cash"}],"reason":"สมมติ แพ้ยา","returnId":%[3]d,"staffId":1,"staffName":"สมมติ เจ้าของ"}`
	part := func(satang int, condition string, lot int) string {
		return fmt.Sprintf(`{"amountSatang":%d,"condition":"%s","line":1,"lotId":%d,"qty":1}`, satang, condition, lot)
	}
	equal(t, "BIL-03/S7", body(is.Returns), "["+fmt.Sprintf(head, 983, part(983, "sellable", 1), 1)+","+fmt.Sprintf(head, 1967, part(983, "unchecked", 1)+","+part(984, "unsellable", 2), 2)+"]")

	s.run(t, "alter table sale.sale_line disable trigger keep; update sale.sale_line set qty_base = null where id = 3")
	is = s.returnsOf(t, 1)
	equal(t, "BIL-03/S6 a quantity that is not known", fmt.Sprintln(*is.Why, is.PaidSatang == nil, is.LeftSatang == nil, is.Lines[0].NetSatang == nil, is.Lines[2].QtyBase == nil, len(is.Returns)), "bill_amount_unknown true true true true 2\n")
}

// A terminal says null for the part of a line that may have no discount (noShare of packages/rules/src/price/bill-discount.ts).
func TestLineWithoutAPartOfTheDiscount(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 5, nil, nil)
	s.receive(t, 2, 1, 5, nil, nil)
	s.run(t, "update catalog.product set kind = 'drug', legal_class = 'general', updated_at = '2026-01-01Z' where id = 1")
	b := off(bill(1, soaps(2, 1000), pieces(1, 1)), 100, 100, 0)
	b.Lines[1].Discount = nil
	s.send(t, 1, event(1), "1", body(pays(b, 0, coins(2900))))
	equal(t, "BIL-03/S6 what the server has against it", s.rows(t, "select why from sale.sale_check where why like '%discount%' or why like '%total%'"), "")
	is := s.returnsOf(t, 1)
	equal(t, "BIL-03/S4 BIL-03/S6", body([]any{is.Why, is.Lines[0].NetSatang, is.Lines[1].NetSatang, is.PaidSatang, is.LeftSatang}), "[null,1900,1000,2900,2900]")
}

// allFromOne is what a bill says, when every line was sold from one lot.
func allFromOne(b Bill) (is returnable) {
	for i, l := range b.Lines {
		is.lines = append(is.lines, returnableLine{qty: l.Qty, lots: []returnableLot{{stock.SoldLot{Lot: int64(i), Qty: l.Qty}, 0}}})
	}
	is.why = is.price(b)
	return is
}

// Every way to bring a bill back, in one return or in many: from each state to each that has more.
func TestEveryOrderComesToWhatWasPaid(t *testing.T) {
	three := func() Bill { return bill(1, soaps(4, 333), soaps(3, 1000), soaps(2, 1)) }
	for name, b := range map[string]Bill{
		"plain":                      three(),
		"a discount":                 off(three(), 100, 31, 69, 0),
		"a discount and rounded":     pays(off(three(), 100, 31, 68, 1), -31, coins(4334-100-31)),
		"rounded by more than parts": pays(off(three(), 100, 31, 69, 0), -99, coins(3000), coins(4334-100-99-3000)),
		"a drug has no part":         with(off(three(), 100, 100, 0, 0), func(b *Bill) { b.Lines[1].Discount, b.Lines[2].Discount = nil, nil }),
		"rounded up":                 pays(three(), 25, coins(4359)),
		"a line for nothing":         pays(off(bill(1, soaps(3, 100), soaps(4, 7), soaps(2, 0)), 28, 0, 28, 0), -75, coins(225)),
	} {
		is := allFromOne(b)
		if is.why != "" || is.paid != b.sum().Int64() {
			t.Fatalf("BIL-03/S5 %s: %q, paid %d", name, is.why, is.paid)
		}
		states := [][3]int32{}
		for i := range is.lines[0].qty + 1 {
			for j := range is.lines[1].qty + 1 {
				for k := range is.lines[2].qty + 1 {
					states = append(states, [3]int32{i, j, k})
				}
			}
		}
		refunded := map[[3]int32]int64{{}: 0} // in all, by what came back
		for _, from := range states {         // each comes after all that it can come from
			now := returnable{lines: append([]returnableLine(nil), is.lines...), paid: is.paid, refunded: refunded[from]}
			for i := range from {
				now.lines[i].back = from[i]
			}
			for _, to := range states {
				parts, isMore := []part{}, to != from
				for i := range to {
					parts, isMore = append(parts, part{line: i, qty: to[i] - from[i]}), isMore && to[i] >= from[i]
				}
				if !isMore {
					continue
				}
				satang, _ := now.comesTo(parts)
				all, isKnown := refunded[to]
				if sum := now.refunded + satang; satang < 0 || sum > is.paid || isKnown && sum != all {
					t.Fatalf("BIL-03/S5 %s: %d for %v after %v, %d in all and %d the other way, of %d", name, satang, to, from, sum, all, is.paid)
				}
				refunded[to] = now.refunded + satang
			}
		}
		if last := refunded[states[len(states)-1]]; last != is.paid {
			t.Errorf("BIL-03/S5 %s: %d in all, paid %d", name, last, is.paid)
		}
	}
}

func TestCashThatComesBackAsOnTheScreen(t *testing.T) {
	text, err := os.ReadFile("../../../test/cases/return-cash.json")
	var file struct {
		About []string
		Cases []struct {
			Name       string
			Paid, Step int64
			Lines      [][2]int32
			Returns    []struct {
				Line, Qty           int32
				Other, Amount, Cash int64
			}
		}
	}
	in := json.NewDecoder(bytes.NewReader(text))
	in.DisallowUnknownFields()
	if err := errors.Join(err, in.Decode(&file)); err != nil || len(file.Cases) == 0 {
		t.Fatal("BIL-03/S57 no cases ", err)
	}
	for _, c := range file.Cases {
		b := returnable{paid: c.Paid, step: c.Step}
		for _, l := range c.Lines {
			b.lines = append(b.lines, returnableLine{net: int64(l[0]), qty: l[1]})
		}
		for i, r := range c.Returns {
			satang, _ := b.comesTo([]part{{line: int(r.Line) - 1, qty: r.Qty}})
			up := b.cashUp(satang-r.Other, satang)
			equal(t, fmt.Sprintf("BIL-03/S57 BIL-03/S58 BIL-03/S59 %s, return %d", c.Name, i+1), fmt.Sprint(satang, satang-r.Other+up), fmt.Sprint(r.Amount, r.Cash))
			b.refunded += satang + up
			b.lines[r.Line-1].back += r.Qty
		}
		if len(c.Returns) > 1 {
			equal(t, "BIL-03/S58 in all, "+c.Name, fmt.Sprint(b.refunded), fmt.Sprint(c.Paid))
		}
	}
}

func TestBillsWithoutAnAmount(t *testing.T) {
	plain := func() Bill { return bill(1, soaps(2, 1000), soaps(1, 500)) }
	less := func() Bill { return off(plain(), 100, 80, 20) }
	for i, one := range []struct {
		b    Bill
		want string
	}{
		{plain(), ""}, {less(), ""},
		{with(plain(), func(b *Bill) { b.Total = nil }), amountUnknown},
		{with(plain(), func(b *Bill) { b.Lines[1].Total = nil }), amountUnknown},
		{with(less(), func(b *Bill) { b.Lines[1].Discount = nil }), amountUnknown},
		{with(less(), func(b *Bill) { b.Lines[0].Discount, b.Lines[1].Discount = nil, nil }), amountUnknown},
		{with(off(plain(), 100, 100, 0), func(b *Bill) { b.Lines[1].Discount = nil }), ""},
		{with(plain(), func(b *Bill) { b.Cash = nil }), amountUnknown},
		{pays(plain(), 0, coins(2000), Payment{Method: new("card")}), amountUnknown},
		{with(plain(), func(b *Bill) { b.Total = new(int64(2499)) }), amountWrong},
		{pays(plain(), 0, coins(2499)), amountWrong},
		{pays(plain(), 0, coins(2600), coins(-100)), amountWrong},
		{with(less(), func(b *Bill) { b.Lines[1].Discount = new(int64(501)) }), amountWrong},
		{with(less(), func(b *Bill) { b.Lines[1].Discount = new(int64(-20)) }), amountWrong},
	} {
		equal(t, fmt.Sprintf("BIL-03/S6 bill %d", i), allFromOne(one.b).why, one.want)
	}
}

func TestReturnStays(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 5, nil, nil)
	s.record(t, till, 1, bill(1, soaps(2, 1000)))
	s.run(t, cameBack(1, 1000, "(1, 1, 1, 'sellable', 1000)"))
	const as = "select set_config('pf.staff_id', '1', true), set_config('pf.shop_id', '1', true), set_config('pf.action', 'bill.returned', true); "
	for _, sql := range []string{
		"update sale.sale_return set amount = 1", "delete from sale.sale_return", "update sale.sale_return_line set qty_base = 2", "delete from sale.sale_return_line",
		"update sale.sale_return_payment set amount = 1", "delete from sale.sale_return_payment",
		"insert into sale.sale_return_line (return_id, line_id, lot_id, qty_base, condition, amount) values (1, 1, 1, 1, 'sellable', 1)",
		"insert into sale.sale_return_payment (return_id, method, amount) values (1, 'cash', 1)",
	} {
		if err := dbtest.Exec(t, s.pool, as+sql); err == nil || !strings.Contains(err.Error(), "a return stays as it is") {
			t.Errorf("BIL-03/S10 %s: %v", sql, err)
		}
	}
	s.record(t, till, 2, bill(2, soaps(1, 1000)))
	for parts, want := range map[string]string{"(2, 1, 1, 'unchecked', 1)": "belongs to another bill", "(1, 1, 1, 'unchecked', 1), (1, 1, 2, 'unchecked', 1)": "sale_return_line_once"} {
		if err := dbtest.Exec(t, s.pool, cameBack(2, 1, parts)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("BIL-03/S10 %s: %v", parts, err)
		}
	}
	for who, want := range map[db.Actor]int{till: 1, branch: 0} {
		if err := dbtest.Read(t, s.db, who, func(ctx context.Context, r db.Reader) error {
			var heads, lines, payments int
			err := r.QueryRow(ctx, "select (select count(*) from sale.sale_return), (select count(*) from sale.sale_return_line), (select count(*) from sale.sale_return_payment)").Scan(&heads, &lines, &payments)
			equal(t, fmt.Sprintf("BIL-03/S10 shop %d", who.Shop), fmt.Sprint(heads, lines, payments), fmt.Sprint(want, want, want))
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}
