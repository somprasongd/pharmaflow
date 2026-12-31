package sale

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/modules/stock"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

const (
	sellable, unchecked, unsellable = saleapi.ReturnedSellable, saleapi.ReturnedUnchecked, saleapi.ReturnedUnsellable

	balances = "select concat_ws(' ', lot_id, status, qty) from stock.stock_balance where qty > 0 order by lot_id, status desc"
	returned = "select concat_ws(' ', (select count(*) from sale.sale_return), (select count(*) from sale.sale_return_line), (select count(*) from sale.sale_return_payment), (select count(*) from stock.stock_movement where type = 'return'))"
)

// back is some of a line that comes back. Lot 0: nobody said which.
func back(line int32, lot int64, qty int32, condition saleapi.BillReturnedLineCondition) saleapi.BillReturnLine {
	l := saleapi.BillReturnLine{Line: line, Qty: qty, Condition: condition}
	if lot > 0 {
		l.LotId = &lot
	}
	return l
}

// without is some that never had a lot.
func without(line, qty int32, condition saleapi.BillReturnedLineCondition) saleapi.BillReturnLine {
	l := back(line, 0, qty, condition)
	l.LotId = new(int64)
	return l
}

// asks is a request for that much in cash.
func asks(satang int64, lines ...saleapi.BillReturnLine) saleapi.BillReturnRequest {
	r := saleapi.BillReturnRequest{Reason: "typed-reason", AmountSatang: satang, Lines: lines}
	if satang > 0 {
		r.Payments = []saleapi.BillReturnedPayment{{Method: inCash, AmountSatang: satang}}
	}
	return r
}

func voids(r saleapi.BillReturnRequest) saleapi.BillReturnRequest {
	r.IsVoid = true
	return r
}

// gives is the number of the return and its amount, or the code of the refusal with its line and amount, or its field.
func (s shop) gives(t *testing.T, who db.Actor, bill int64, key byte, in saleapi.BillReturnRequest) string {
	t.Helper()
	var out saleapi.BillReturned
	err := dbtest.Within(t, "the return", func(ctx context.Context) (err error) {
		out, err = s.returnGoods(ctx, who, bill, [16]byte{key}, in)
		return err
	})
	if e, is := errors.AsType[*notReturned](err); is {
		if e.Line != nil {
			return fmt.Sprint(e.Code, " ", *e.Line)
		} else if e.AmountSatang != nil {
			return fmt.Sprint(e.Code, " ", *e.AmountSatang)
		}
		return e.Code
	}
	if p, is := errors.AsType[*problem.Problem](err); is && len(p.Fields) > 0 {
		return p.Fields[0].Name
	} else if is {
		return p.Code
	} else if err != nil {
		return err.Error()
	}
	return fmt.Sprint(out.No, " ", out.AmountSatang)
}

func TestReturn(t *testing.T) {
	s := setup(t)
	for ref, product := range []int64{2, 2, 1} {
		s.receive(t, ref+1, product, 5, new("2099-12-31"), nil)
	}
	s.record(t, till, 1, bill(1, pieces(2, 5, 1, 2, 2, 3), pieces(1, 2)))
	const bills = "select md5(string_agg(x::text, '|' order by x::text)) from (select b::text x from sale.sale b union all select l::text from sale.sale_line l union all select l::text from sale.sale_line_lot l union all select p::text from sale.sale_payment p) all_of_it"
	was := s.rows(t, bills)

	first := asks(3000, back(1, 1, 1, sellable), back(1, 2, 1, unsellable), back(2, 0, 1, unchecked))
	first.Payments = []saleapi.BillReturnedPayment{{Method: inCash, AmountSatang: 1200}, {Method: "transfer", Channel: new("ธนาคารสมมติ"), AmountSatang: 1800}}
	equal(t, "BIL-03/S11 BIL-03/S12 BIL-03/S13", s.gives(t, second, 1, 1, first), "RF-RX-2569-12-A-000001-1 3000")
	equal(t, "BIL-03/S11 the bill", s.rows(t, bills), was)
	equal(t, "BIL-03/S11", s.rows(t, "select concat_ws(' ', sale_id, n, reason, amount, is_void, created_by, device_id, created_at > now() - interval '1 minute') from sale.sale_return"), "1 1 typed-reason 3000 f 1 2 t")
	equal(t, "BIL-03/S11 the goods", s.rows(t, "select concat_ws(' ', line_id, lot_id, qty_base, condition, amount) from sale.sale_return_line order by id"), "1 1 1 sellable 1000, 1 2 1 unsellable 1000, 2 3 1 unchecked 1000")
	equal(t, "BIL-03/S20", s.rows(t, "select concat_ws(' ', method, channel, amount) from sale.sale_return_payment order by id"), "cash 1200, transfer ธนาคารสมมติ 1800")
	const stock = "1 sellable 4, 2 sellable 2, 2 quarantined 1, 3 sellable 3, 3 quarantined 1"
	equal(t, "BIL-03/S16", s.rows(t, balances), stock)
	equal(t, "BIL-03/S24 the movements", s.rows(t, "select distinct concat_ws(' ', reason, created_by) from stock.stock_movement where type = 'return'"), "ลูกค้าคืนสินค้า 1")
	equal(t, "BIL-03/S24 the trace", s.rows(t, "select concat_ws(' ', count(*) > 0, count(*) filter (where a::text like '%typed-reason%')) from platform.audit_log a where action = 'bill.returned'"), "t 0")

	// Of line 1 there is 1 left of lot 1 and 2 of lot 2, and of line 2 there is 1.
	last := back(2, 3, 1, unchecked)
	paying := func(all ...saleapi.BillReturnedPayment) saleapi.BillReturnRequest {
		r := asks(1000, last)
		r.Payments = all
		return r
	}
	for i, one := range []struct {
		scenario string
		in       saleapi.BillReturnRequest
		want     string
	}{
		{"BIL-03/S13 no lot", asks(1000, back(1, 0, 1, sellable)), "lines.0.lotId"},
		{"BIL-03/S13 a lot of another line", asks(1000, back(1, 3, 1, sellable)), "lines.0.lotId"},
		{"BIL-03/S13 no such line", asks(1000, back(3, 3, 1, sellable)), "lines.0.line"},
		{"BIL-03/S14 after another return", asks(2000, back(1, 1, 2, sellable)), "returned_too_many 1"},
		{"BIL-03/S14 in two of one return", asks(2000, back(1, 1, 1, sellable), back(1, 1, 1, unchecked)), "returned_too_many 1"},
		{"BIL-03/S15 twice", asks(2000, back(1, 2, 1, sellable), back(1, 2, 1, sellable)), "lines.1.line"},
		{"BIL-03/S14 nothing of a lot", asks(0, back(1, 2, 0, sellable)), "lines.0.qty"},
		{"BIL-03/S14 less than nothing", asks(0, back(1, 2, -1, sellable), back(1, 1, 1, sellable)), "lines.0.qty"},
		{"BIL-03/S11 nothing", asks(0), "lines"},
		{"BIL-03/S16", asks(1000, back(1, 2, 1, "as good as new")), "lines.0.condition"},
		{"BIL-03/S19 more", asks(1001, last), "amount_changed 1000"},
		{"BIL-03/S20 too little", paying(saleapi.BillReturnedPayment{Method: inCash, AmountSatang: 999}), "payments"},
		{"BIL-03/S20 below 0", paying(saleapi.BillReturnedPayment{Method: inCash, AmountSatang: -1}), "payments.0.amountSatang"},
		{"BIL-03/S20 nothing in one way", paying(saleapi.BillReturnedPayment{Method: inCash}, saleapi.BillReturnedPayment{Method: inCash, AmountSatang: 1000}), "payments.0.amountSatang"},
		{"BIL-03/S20 a way without a name", paying(saleapi.BillReturnedPayment{Method: inCash, Channel: new("  "), AmountSatang: 1000}), "payments.0.channel"},
		{"BIL-03/S20 another way", paying(saleapi.BillReturnedPayment{Method: "shells", AmountSatang: 1000}), "payments.0.method"},
	} {
		equal(t, one.scenario, s.gives(t, till, 1, byte(10+i), one.in), one.want)
	}
	for _, reason := range []string{" ", strings.Repeat("ก", 201)} {
		in := asks(1000, last)
		in.Reason = reason
		equal(t, "BIL-03/S24 the reason", s.gives(t, till, 1, 90, in), "reason")
	}
	equal(t, "BIL-03/S22 something else", s.gives(t, till, 1, 1, asks(1000, last)), "request_reused")
	equal(t, "BIL-03/S22 again", s.gives(t, second, 1, 1, first), "RF-RX-2569-12-A-000001-1 3000")
	equal(t, "BIL-03/S14 BIL-03/S19 BIL-03/S22 nothing more", s.rows(t, returned)+"|"+s.rows(t, balances), "1 3 2 3|"+stock)
}

func TestManyReturnsComeToWhatWasPaid(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 3, nil, nil)
	s.receive(t, 2, 1, 4, nil, nil)
	free := pieces(1, 1)
	free.Total = new(int64(0))
	const paid = 3*333 + 2000 - 100 - 24
	s.record(t, till, 1, pays(off(bill(1, soaps(3, 333), pieces(1, 2), free), 100, 33, 67, 0), -24, coins(paid)))
	was := s.rows(t, balances)
	sum := int64(0)
	for i, line := range []int32{1, 2, 1, 3, 2, 1} {
		in, satang := asks(-1, back(line, 0, 1, sellable)), int64(0)
		if _, err := fmt.Sscanf(s.gives(t, till, 1, 99, in), "amount_changed %d", &satang); err != nil && line != 3 {
			t.Fatalf("BIL-03/S19 return %d: %v", i, err)
		}
		equal(t, "BIL-03/S5", s.gives(t, till, 1, byte(i), asks(satang, back(line, 0, 1, sellable))), fmt.Sprintf("RF-RX-2569-12-A-000001-%d %d", i+1, satang))
		sum += satang
	}
	equal(t, "BIL-03/S5 in all", fmt.Sprint(sum, " ", s.rows(t, "select sum(amount)::text from sale.sale_return_payment")), fmt.Sprint(paid, " ", paid))
	equal(t, "BIL-03/S16 every lot has what it had", was+"|"+s.rows(t, balances), "2 sellable 1|1 sellable 3, 2 sellable 4")
	equal(t, "BIL-03/S14 one more", s.gives(t, till, 1, 98, asks(0, back(1, 0, 1, sellable))), "returned_too_many 1")
}

// The shop does not round, then it does by 1 baht.
func TestCashComesBackInCoins(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 3, nil, nil)
	s.record(t, till, 1, bill(1, soaps(3, 333)))
	one := back(1, 0, 1, sellable)
	in := func(cash, bank int64) saleapi.BillReturnRequest {
		r := asks(cash+bank, one)
		if r.Payments = nil; cash > 0 {
			r.Payments = append(r.Payments, saleapi.BillReturnedPayment{Method: inCash, AmountSatang: cash})
		}
		if bank > 0 {
			r.Payments = append(r.Payments, saleapi.BillReturnedPayment{Method: "transfer", AmountSatang: bank})
		}
		return r
	}
	for i, step := range []struct {
		scenario   string
		key        byte
		cash, bank int64
		want       string
	}{
		{"BIL-03/S60 not up to the step", 1, 349, 0, "amount_changed 333"},
		{"BIL-03/S60 above the step", 1, 351, 0, "amount_changed 333"},
		{"BIL-03/S60 the next step", 1, 375, 0, "amount_changed 333"},
		{"BIL-03/S60 down", 1, 325, 0, "amount_changed 333"},
		{"BIL-03/S60 a transfer", 1, 0, 350, "amount_changed 333"},
		{"BIL-03/S60 the cash was in steps before", 1, 217, 133, "amount_changed 333"},
		{"BIL-03/S57 BIL-03/S60", 1, 250, 100, "RF-RX-2569-12-A-000001-1 350"},
		{"", 0, 0, 0, ""}, // now it rounds
		{"BIL-03/S61 again", 1, 250, 100, "RF-RX-2569-12-A-000001-1 350"},
		{"BIL-03/S61 by the step of before", 2, 325, 0, "amount_changed 316"},
		{"BIL-03/S57 BIL-03/S59", 3, 400, 0, "RF-RX-2569-12-A-000001-2 400"},
		{"BIL-03/S58 more than they paid", 4, 300, 0, "amount_changed 249"},
		{"BIL-03/S58", 5, 249, 0, "RF-RX-2569-12-A-000001-3 249"},
	} {
		if step.key == 0 {
			s.run(t, "insert into org.shop_setting (shop_id, key, value) values (1, 'cash_rounding', '100')")
			equal(t, "BIL-03/S57 what the shop set", fmt.Sprint(s.returnsOf(t, 1).CashStepSatang), "100")
			continue
		}
		equal(t, fmt.Sprintf("%s (%d)", step.scenario, i), s.gives(t, till, 1, step.key, in(step.cash, step.bank)), step.want)
	}
	equal(t, "BIL-03/S63", s.rows(t, "select concat_ws(' ', r.amount, p.method, p.amount) from sale.sale_return r join sale.sale_return_payment p on p.return_id = r.id order by p.id"), "350 cash 250, 350 transfer 100, 400 cash 400, 249 cash 249")
}

func TestReturnsAtOnce(t *testing.T) {
	s := withClosers(t)
	s.record(t, till, 1, bill(1, soaps(1, 1000)))
	s.record(t, till, 2, bill(2, soaps(1, 1000)))
	// Two of them are one person at one device, who waits for themselves first. The third is somebody else at another.
	last, other, answers := asks(1000, back(1, 0, 1, sellable)), db.Actor{Shop: 1, Staff: 3, Device: 2}, make(chan string, 3)
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error {
		if err := saledb.New(tx).LockReturns(ctx, saledb.LockReturnsParams{Shop: 1, Sale: 1}); err != nil {
			return err
		}
		go func() { answers <- s.gives(t, till, 1, 1, last) }()
		go func() { answers <- s.gives(t, till, 1, 1, last) }()
		go func() { answers <- s.gives(t, other, 1, 2, last) }()
		for range 1000 {
			if s.rows(t, "select count(distinct l.pid)::text from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()") == "3" {
				return nil
			}
			time.Sleep(10 * time.Millisecond)
		}
		return errors.New("the three do not wait")
	}); err != nil {
		t.Fatal("BIL-03/S15 ", err)
	}
	all := []string{soon.From(t, "one", answers), soon.From(t, "another", answers), soon.From(t, "the last", answers)}
	slices.Sort(all)
	equal(t, "BIL-03/S15 BIL-03/S22", strings.Join(slices.Compact(all), ", "), "RF-RX-2569-12-A-000001-1 1000, returned_too_many 1")
	equal(t, "BIL-03/S15 BIL-03/S22 once", s.rows(t, returned)+"|"+s.rows(t, balances), "1 1 1 1|1 sellable 499")

	// The same key for two bills, which do not wait for each other before the return is there.
	s.record(t, till, 3, bill(3, soaps(1, 1000)))
	held := strings.NewReplacer("values (1, 1, 1,", "values (1, 2, 1,", "gen_random_uuid()", "'09000000-0000-0000-0000-000000000000'").Replace(cameBack(1, 1000, "(2, 1, 1, 'sellable', 1000)"))
	if err := dbtest.Meanwhile(t, s.pool, held, func() error {
		equal(t, "BIL-03/S22 another bill at the same moment", s.gives(t, till, 3, 9, last), "request_reused")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-03/S22 another bill later", s.gives(t, till, 3, 9, last), "request_reused")

	equal(t, "BIL-03/S23 may not refund", s.gives(t, db.Actor{Shop: 1, Staff: 6}, 3, 3, last), "forbidden")
	equal(t, "BIL-03/S23 another shop", s.gives(t, db.Actor{Shop: 2, Staff: 2}, 3, 3, last), "not_found")
	for _, taken := range [][2]string{ // while the request was on its way
		{"update org.staff set sales_scope = 'own' where id = 3", "not_found"},
		{"update org.staff set updated_at = now() where id = 3; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 3, 'refund', false)", "forbidden"},
	} {
		if err := dbtest.Meanwhile(t, s.pool, taken[0], func() error {
			equal(t, "BIL-03/S23 "+taken[0], s.gives(t, other, 3, 3, last), taken[1])
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestWhoMaySayThatItCanBeSoldAgain(t *testing.T) {
	s := setup(t)
	s.run(t, more+";"+crew)
	s.receive(t, 1, 1, 9, new("2099-12-31"), nil) // a drug
	s.receive(t, 2, 1, 9, nil, nil)
	s.receive(t, 3, 2, 9, nil, nil) // not a drug
	s.receive(t, 4, 2, 9, new("2099-12-31"), nil)
	s.record(t, till, 1, bill(1, pieces(1, 6, 1, 3, 2, 3), pieces(2, 6, 3, 3, 4, 3)))
	pharmacist := db.Actor{Shop: 1, Staff: 11, Device: 2}
	const unknown = "update catalog.product set kind = null, kind_by = null, kind_at = null where id = 2"
	for i, one := range []struct {
		scenario, before string
		who              db.Actor
		line             saleapi.BillReturnLine
		want             string
	}{
		{"BIL-03/S17 a drug", "", till, back(1, 1, 1, sellable), "needs_pharmacist"},
		{"BIL-03/S17 a drug that waits", "", till, back(1, 1, 1, unchecked), "1"},
		{"BIL-03/S17 a drug, by a pharmacist", "", pharmacist, back(1, 1, 1, sellable), "2"},
		{"BIL-03/S18 a drug without a day", "", till, back(1, 2, 1, sellable), "needs_pharmacist"},
		{"BIL-03/S18 a drug without a day, by a pharmacist", "", pharmacist, back(1, 2, 1, sellable), "3"},
		{"BIL-03/S17 no drug", "", till, back(2, 4, 1, sellable), "4"},
		{"BIL-03/S18 no drug, and no day", "", till, back(2, 3, 1, sellable), "5"},
		{"BIL-03/S17 no kind", unknown, till, back(2, 3, 1, sellable), "needs_pharmacist"},
		{"BIL-03/S17 no kind, by a pharmacist", "", pharmacist, back(2, 3, 1, sellable), "6"},
		{"BIL-03/S18 expired", "update stock.lot set exp_date = '2026-01-31' where id in (1, 4)", pharmacist, back(1, 1, 1, sellable), "lot_expired 1"},
		{"BIL-03/S18 expired and no drug", "update catalog.product set kind = 'household', kind_by = 1, kind_at = now() where id = 2", till, back(2, 4, 1, sellable), "lot_expired 2"},
		{"BIL-03/S18 expired, for the quarantine", "", till, back(2, 4, 1, unsellable), "7"},
	} {
		if one.before != "" {
			s.run(t, one.before)
		}
		got := strings.TrimPrefix(s.gives(t, one.who, 1, byte(i), asks(1000, one.line)), "RF-RX-2569-12-A-000001-")
		equal(t, one.scenario, strings.TrimSuffix(got, " 1000"), one.want)
	}
	equal(t, "BIL-03/S17 who said so", s.rows(t, "select string_agg(created_by::text, ' ' order by n) from sale.sale_return"), "1 11 11 1 1 11 1")
}

func TestReturnThatBreaks(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 5, nil, nil)
	s.receive(t, 2, 1, 5, nil, nil)
	s.record(t, till, 1, bill(1, soaps(2, 1000), pieces(1, 2)))
	in := asks(2000, back(1, 0, 1, sellable), back(2, 0, 1, unchecked))
	const saves = "select count(*)::text from platform.audit_log where action = 'bill.returned'"
	s.run(t, "alter table stock.stock_movement add constraint made_up check (type <> 'return' or lot_id <> 2)") // the last thing that it writes
	if got := s.gives(t, till, 1, 1, in); !strings.Contains(got, "made_up") {
		t.Errorf("BIL-03/S25 got %q", got)
	}
	equal(t, "BIL-03/S25", s.rows(t, returned)+"|"+s.rows(t, balances)+"|"+s.rows(t, saves), "0 0 0 0|1 sellable 3, 2 sellable 3|0")
	s.run(t, "alter table stock.stock_movement drop constraint made_up")
	equal(t, "BIL-03/S25 again", s.gives(t, till, 1, 1, in), "RF-RX-2569-12-A-000001-1 2000")
}

func TestCancelBill(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 9, nil, nil)
	unknown, noTotal, wrongTotal := soaps(1, 1000), bill(4, soaps(1, 1000)), bill(5, soaps(1, 1000))
	unknown.Product, noTotal.Total, wrongTotal.Total = 99, nil, new(int64(999))
	s.record(t, till, 1, pays(bill(1, soaps(3, 1000), soaps(2, 333)), -16, coins(3650)))
	s.record(t, till, 2, bill(2, soaps(1, 1000), pieces(1, 2))) // product 1 has not come in
	s.record(t, till, 3, bill(3, soaps(1, 1000), unknown))
	s.record(t, till, 4, noTotal)
	s.record(t, till, 5, wrongTotal)
	was := s.rows(t, "select md5(string_agg(s::text, '|' order by id)) from sale.sale s")
	soap := back(1, 0, 1, sellable)
	for i, one := range []struct {
		scenario string
		bill     int64
		in       saleapi.BillReturnRequest
		want     string
	}{
		{"BIL-03/S26 some came back before", 1, asks(1000, soap), "RF-RX-2569-12-A-000001-1 1000"},
		{"BIL-03/S27 a line is not there", 1, voids(asks(2000, back(1, 0, 2, sellable))), "bill_not_whole 2"},
		{"BIL-03/S27 one is not there", 1, voids(asks(1650, soap, back(2, 0, 2, sellable))), "bill_not_whole 1"},
		{"BIL-03/S26", 1, voids(asks(2650, back(1, 0, 2, sellable), back(2, 0, 2, unchecked))), "RF-RX-2569-12-A-000001-2 2650"},
		{"BIL-03/S26 twice", 1, voids(asks(0, soap)), "returned_too_many 1"},
		{"BIL-03/S27 it waits for goods", 2, voids(asks(1000, soap)), "bill_not_whole 2"},
		{"BIL-03/S21 nobody said that it never had a lot", 2, asks(2000, back(2, 0, 2, unchecked)), "lines.0.lotId"},
		{"BIL-03/S27 not in the stock", 3, voids(asks(1000, soap)), "line_not_in_stock 2"},
		{"BIL-03/S21 not in the stock", 3, asks(1000, back(2, 0, 1, unchecked)), "line_not_in_stock 2"},
		{"BIL-03/S27 the other line", 3, asks(1000, soap), "RF-RX-2569-12-A-000003-1 1000"},
		{"BIL-03/S21 no amount", 4, asks(1000, soap), amountUnknown},
		{"BIL-03/S21 a wrong amount", 5, asks(999, soap), amountWrong},
	} {
		equal(t, one.scenario, s.gives(t, till, one.bill, byte(i), one.in), one.want)
	}
	equal(t, "BIL-03/S26 the bills", s.rows(t, "select md5(string_agg(s::text, '|' order by id)) from sale.sale s"), was)
	equal(t, "BIL-03/S26 which", s.rows(t, "select concat_ws(' ', sale_id, n, is_void, amount) from sale.sale_return order by id"), "1 1 f 1000, 1 2 t 2650, 3 1 f 1000")

	s.receive(t, 2, 1, 5, nil, nil)
	if err := dbtest.Write(t, s.db, till, func(ctx context.Context, tx *db.Tx) error { // 1 of the 2 that bill 2 lacks
		_, err := s.stock.FillBackorder(ctx, tx, stock.Fill{Backorder: 1, By: "purchase.goods_receipt_line:2", Lot: 2, Qty: 1})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BIL-03/S13 one lot, and some without any", s.gives(t, till, 2, 90, asks(1000, back(2, 0, 1, unchecked))), "lines.0.lotId")
	equal(t, "BIL-03/S13 somebody said the lot", s.gives(t, till, 2, 90, asks(1000, back(2, 2, 1, unchecked))), "RF-RX-2569-12-A-000002-1 1000")
}
