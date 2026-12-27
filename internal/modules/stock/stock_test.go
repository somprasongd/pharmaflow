package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// Made-up people and products: 1 works in shop 1, and 2 in shop 2 of another legal entity.
const people = `insert into org.organization (name) values ('group'); insert into org.legal_entity (organization_id, name) values (1, 'a'), (1, 'b');
	insert into org.shop (legal_entity_id, name) values (1, 'one'), (2, 'two');
	insert into org.staff (organization_id, name) values (1, 'สมมติ เจ้าของ'), (1, 'สมมติ บริษัทอื่น');
	insert into org.staff_shop (shop_id, staff_id, role) values (1, 1, 'owner'), (2, 2, 'owner');
	insert into catalog.product (organization_id, trade_name) values (1, 'Made-up A'), (1, 'Made-up B')`

var (
	owner  = db.Actor{Shop: 1, Staff: 1}
	branch = db.Actor{Shop: 2, Staff: 2}
)

func setup(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	d := dbtest.New(t)
	if _, err := d.Owner.Exec(t.Context(), people); err != nil {
		t.Fatal(err)
	}
	return New(db.New(d.App)), d.Owner
}

func rows(t *testing.T, pool *pgxpool.Pool, sql string) string {
	t.Helper()
	found, err := pool.Query(t.Context(), sql)
	if err != nil {
		t.Fatal(err)
	}
	all, err := pgx.CollectRows(found, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(all, ", ")
}

// has is how many of each part of each lot there are, as "lot status quantity". It fails when a balance is not the sum of its movements.
func has(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	if wrong := rows(t, pool, `select concat_ws(' ', lot_id, status, m.qty, b.qty) from (select shop_id, lot_id, status, sum(qty_delta) as qty from stock.stock_movement group by 1, 2, 3) m
		full join stock.stock_balance b using (shop_id, lot_id, status) where m.qty is distinct from b.qty or b.qty < 0`); wrong != "" {
		t.Errorf("STK-02/S1 the sum of the movements is not the balance: %s", wrong)
	}
	return rows(t, pool, "select concat_ws(' ', lot_id, status, qty) from stock.stock_balance where qty > 0 order by lot_id, status desc")
}

func moves(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	return rows(t, pool, "select count(*)::text from stock.stock_movement")
}

// day is a Thai day, so many days from today.
func day(t *testing.T, pool *pgxpool.Pool, from int) *string {
	t.Helper()
	return new(rows(t, pool, fmt.Sprintf("select (org.today() + %d)::text", from)))
}

func (s *Service) receive(t *testing.T, who db.Actor, all ...Receipt) (lots []Received, err error) {
	t.Helper()
	err = s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) (err error) {
		lots, err = s.Receive(ctx, tx, all)
		return err
	})
	return lots, err
}

func (s *Service) take(t *testing.T, who db.Actor, all ...Sale) string {
	t.Helper()
	return s.takeAt(t, who, time.Now(), all...)
}

func (s *Service) takeAt(t *testing.T, who db.Actor, at time.Time, all ...Sale) string {
	t.Helper()
	var taken []Taken
	if err := s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) (err error) {
		taken, err = s.Take(ctx, tx, at, all)
		return err
	}); err != nil {
		return said(err)
	}
	lots, lacks := []string{}, []string{}
	for i, one := range taken {
		for _, l := range one.Lots {
			lots = append(lots, "{"+all[i].Ref+" "+gave(l)+"}")
		}
		for _, b := range one.Backorders {
			lack := fmt.Sprintf("{%s %d", all[i].Ref, b.Qty)
			if b.Why != LacksStock || b.Named != nil {
				lack += fmt.Sprint(" ", b.Why, " ", *b.Named)
			}
			lacks = append(lacks, lack+"}")
		}
	}
	if len(lacks) > 0 {
		return fmt.Sprint(lots, " short ", lacks)
	}
	return fmt.Sprint(lots)
}

// gave is the lot and the quantity, then what one cost when that is known, and why somebody has to look at it.
func gave(l TakenLot) string {
	text := fmt.Sprint(l.Lot, " ", l.Qty)
	if l.Cost != nil {
		text += " @" + *l.Cost
	}
	return strings.TrimSpace(text + " " + string(l.Look))
}

func (s *Service) move(t *testing.T, who db.Actor, all ...Movement) string {
	t.Helper()
	return said(s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error { return s.Move(ctx, tx, all) }))
}

func said(err error) string {
	if short, ok := errors.AsType[*ShortError](err); ok {
		return fmt.Sprint("short ", short.Lines)
	} else if pg, ok := errors.AsType[*pgconn.PgError](err); ok {
		return pg.Code + " " + pg.ConstraintName
	}
	return fmt.Sprint(err)
}

func in(ref int, product int64, qty int32, expires *string) Receipt {
	return Receipt{Ref: fmt.Sprintf("purchase.goods_receipt_line:%d", ref), Product: product, Qty: qty, Expires: expires}
}

func out(ref int, product int64, qty int32) Sale {
	return Sale{Ref: fmt.Sprintf("sale.sale_line:%d", ref), Product: product, Qty: qty}
}

func (s *Service) stocked(t *testing.T, all ...Receipt) {
	t.Helper()
	if _, err := s.receive(t, owner, all...); err != nil {
		t.Fatal(err)
	}
}

func equal(t *testing.T, scenario, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s got %q, want %q", scenario, got, want)
	}
}

func TestReceive(t *testing.T) {
	s, pool := setup(t)
	twice, once := in(1, 1, 3, new("2099-12-31")), in(3, 1, 7, nil)
	twice.LotNo, twice.Made, twice.Cost, once.Cost = new("MADE-UP"), new("2026-01-31"), new(int64(100)), new(int64(0))
	again := twice
	again.Ref, again.Cost = "purchase.goods_receipt_line:2", nil
	lots, err := s.receive(t, owner, twice, again, once)
	if err != nil || fmt.Sprint(lots) != "[{1 false} {2 false} {3 false}]" {
		t.Fatalf("STK-01/S1 %v %v", lots, err)
	}
	equal(t, "STK-01/S1", has(t, pool), "1 sellable 3, 2 sellable 3, 3 sellable 7")
	equal(t, "STK-01/S1 STK-01/S6", rows(t, pool, `select concat_ws(' ', id, coalesce(lot_no, 'null'), coalesce(mfg_date::text, 'null'), coalesce(exp_date::text, 'null'), coalesce(unit_cost::text, 'null'), created_by) from stock.lot order by id`),
		"1 MADE-UP 2026-01-31 2099-12-31 33.333333 1, 2 MADE-UP 2026-01-31 2099-12-31 null 1, 3 null null null 0.000000 1")
	uneven := in(4, 2, 999_999, nil)
	uneven.Cost = new(int64(1_234_567))
	s.stocked(t, uneven)
	equal(t, "STK-01/S6 the cost of the whole line", rows(t, pool, "select round(unit_cost * 999999)::text from stock.lot where id = 4"), "1234567")
	wrong := in(5, 1, 1, new("2026-01-01"))
	wrong.Made = new("2026-01-02")
	_, err = s.receive(t, owner, wrong)
	equal(t, "STK-01/S1 made after it expires", said(err), "23514 lot_made_before_it_expires")
	if _, err := s.receive(t, owner, in(6, 1, 0, nil)); err == nil {
		t.Error("STK-01/S1 received nothing, and it is not refused")
	}
}

func TestTakeWhatExpiresFirst(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 5, nil), in(2, 1, 5, day(t, pool, 90)), in(3, 1, 5, day(t, pool, 0)), in(4, 1, 5, day(t, pool, -1)), in(5, 1, 5, day(t, pool, 90)), in(6, 2, 5, day(t, pool, 1)))
	equal(t, "STK-01/S2 STK-01/S3", s.take(t, owner, out(1, 1, 7)), "[{sale.sale_line:1 3 5} {sale.sale_line:1 2 2}]")
	equal(t, "STK-01/S2", s.take(t, owner, out(2, 1, 9)), "[{sale.sale_line:2 2 3} {sale.sale_line:2 5 5} {sale.sale_line:2 1 1}]")
	equal(t, "STK-01/S2 two products", s.take(t, owner, out(3, 2, 1), out(4, 1, 3), out(5, 1, 1)), "[{sale.sale_line:3 6 1} {sale.sale_line:4 1 3} {sale.sale_line:5 1 1}]")
	equal(t, "STK-01/S3 only expired", s.take(t, owner, out(6, 1, 1)), "[] short [{sale.sale_line:6 1}]")
	s.stocked(t, in(7, 1, 5, nil))
	equal(t, "STK-01/S5 one product twice", s.take(t, owner, out(7, 1, 3), out(8, 1, 3), out(9, 2, 3)), "[{sale.sale_line:7 7 3} {sale.sale_line:8 7 2} {sale.sale_line:9 6 3}] short [{sale.sale_line:8 1}]")
	for _, wrong := range [][]Sale{{out(10, 2, 0)}, {out(10, 2, -1)}, {out(10, 2, 1), out(10, 2, 1)}} {
		if got := s.take(t, owner, wrong...); !strings.HasPrefix(got, "stock: ") {
			t.Errorf("STK-01/S5 %v is not refused: %s", wrong, got)
		}
	}
	equal(t, "STK-01/S5", has(t, pool), "4 sellable 5, 6 sellable 1")
}

func TestTakeOnlyWhatIsForSale(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 5, nil), in(2, 1, 5, nil))
	if _, err := pool.Exec(t.Context(), `insert into stock.stock_movement (shop_id, lot_id, status, type, ref, reason, qty_delta) values (1, 1, 'to_destroy', 'adjust', 'stock.made_up:1', 'x', 3),
		(1, 2, 'sellable', 'adjust', 'stock.made_up:2', 'x', -5), (1, 2, 'to_destroy', 'adjust', 'stock.made_up:2', 'x', 5)`); err != nil {
		t.Fatal(err)
	}
	equal(t, "STK-01/S4 to destroy", s.take(t, owner, out(1, 1, 6)), "[{sale.sale_line:1 1 5}] short [{sale.sale_line:1 1}]")
	equal(t, "STK-01/S4 to destroy", has(t, pool), "1 to_destroy 3, 2 to_destroy 5")
}

func TestBuddhistYear(t *testing.T) {
	s, pool := setup(t)
	expires, both := in(2, 1, 1, new("2569-12-31")), in(3, 1, 1, new("2569-12-31"))
	both.Made = new("2400-01-01")
	_, err := s.receive(t, owner, in(1, 1, 1, nil), expires, both)
	const why = " ดูเหมือนปี พ.ศ. ต้องเป็นปี ค.ศ."
	if p, ok := errors.AsType[*problem.Problem](err); !ok || fmt.Sprint(p.Fields) != "[{1.expires"+why+"} {2.made"+why+"} {2.expires"+why+"}]" {
		t.Errorf("STK-01/S10 %#v", err)
	}
	equal(t, "STK-01/S10 nothing of the request", moves(t, pool), "0")
	if _, err := s.receive(t, owner, in(1, 1, 1, new("2569"))); err == nil {
		t.Error("STK-01/S10 a year is no day, and it is not refused")
	}
	s.stocked(t, in(4, 1, 1, new("2399-12-31")))
	for column, want := range map[string]string{"mfg_date": "23514 lot_made_in_christian_year", "exp_date": "23514 lot_expires_in_christian_year"} {
		_, err := pool.Exec(t.Context(), "insert into stock.lot (shop_id, product_id, "+column+") values (1, 1, '2400-01-01')")
		equal(t, "STK-01/S10 "+column, said(err), want)
	}
}

func TestMove(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 10, nil))
	s.take(t, owner, out(1, 1, 6))
	move := func(ref int, as Type, from, to Status, qty int32) Movement {
		return Movement{Ref: fmt.Sprintf("sale.made_up:%d", ref), Type: as, Lot: 1, From: from, To: to, Qty: qty, Reason: "สมมติ"}
	}
	for _, one := range []struct {
		scenario   string
		move       Movement
		want, left string
	}{
		{"STK-02/S6 back to sell", move(1, Return, "", Sellable, 1), "<nil>", "1 sellable 5"},
		{"STK-02/S6 back and not looked at", move(2, Return, "", Quarantined, 2), "<nil>", "1 sellable 5, 1 quarantined 2"},
		{"STK-02/S6 a bill that does not hold", move(3, Void, "", Sellable, 3), "<nil>", "1 sellable 8, 1 quarantined 2"},
		{"STK-02/S6 kept apart", move(4, QuarantineIn, Sellable, Quarantined, 7), "<nil>", "1 sellable 1, 1 quarantined 9"},
		{"STK-02/S6 not kept apart any more", move(5, QuarantineOut, Quarantined, Sellable, 1), "<nil>", "1 sellable 2, 1 quarantined 8"},
		{"STK-02/S6 a receipt that does not hold", move(6, Void, Sellable, "", 1), "<nil>", "1 sellable 1, 1 quarantined 8"},
		{"STK-02/S6 more than there is", move(7, QuarantineIn, Sellable, Quarantined, 5), "short [{sale.made_up:7 4}]", "1 sellable 1, 1 quarantined 8"},
		{"STK-02/S6 a return that takes", move(8, Return, Quarantined, Sellable, 1), "stock: return cannot move from quarantined to sellable", "1 sellable 1, 1 quarantined 8"},
		{"STK-02/S6 kept apart from nowhere", move(8, QuarantineIn, "", Quarantined, 1), "stock: quarantine_in cannot move from  to quarantined", "1 sellable 1, 1 quarantined 8"},
		{"STK-02/S6 a sale has Take", move(8, sold, Sellable, "", 1), "stock: sale cannot move from sellable to ", "1 sellable 1, 1 quarantined 8"},
	} {
		equal(t, one.scenario, s.move(t, owner, one.move), one.want)
		equal(t, one.scenario+" STK-02/S1", has(t, pool), one.left)
	}
	none, silent := move(8, Return, "", Sellable, 1), move(8, Return, "", Sellable, 1)
	none.Lot, silent.Reason = 99, ""
	equal(t, "STK-02/S6 no such lot", s.move(t, owner, move(9, Return, "", Sellable, 1), none), "problem: lot_not_found")
	equal(t, "STK-02/S6 without a reason", s.move(t, owner, silent), "23514 stock_movement_why")
	equal(t, "STK-02/S6 two that take too much together", s.move(t, owner, move(8, Void, Sellable, "", 1), move(9, QuarantineIn, Sellable, Quarantined, 1)), "short [{sale.made_up:9 1}]")
	equal(t, "STK-02/S6 nothing of them is left", has(t, pool), "1 sellable 1, 1 quarantined 8")
	equal(t, "STK-01/S4 kept apart", s.take(t, owner, out(9, 1, 2))+has(t, pool), "[{sale.sale_line:9 1 1}] short [{sale.sale_line:9 1}]1 quarantined 8")
}

func TestSentAgain(t *testing.T) {
	s, pool := setup(t)
	receipt := in(1, 1, 10, nil)
	s.stocked(t, receipt, in(2, 1, 10, nil))
	first := s.take(t, owner, out(1, 1, 12))
	back := []Movement{{Ref: "sale.sale_return_line:1", Type: Return, Lot: 1, To: Quarantined, Qty: 2, Reason: "สมมติ"}, {Ref: "sale.sale_return_line:1", Type: Return, Lot: 2, To: Sellable, Qty: 1, Reason: "สมมติ"}}
	apart := Movement{Ref: "stock.made_up:1", Type: QuarantineIn, Lot: 2, From: Sellable, To: Quarantined, Qty: 9, Reason: "สมมติ"}
	equal(t, "STK-02/S5", s.move(t, owner, back...)+s.move(t, owner, apart), "<nil><nil>")
	before, n := has(t, pool), moves(t, pool)

	corrected := receipt
	corrected.LotNo, corrected.Made, corrected.Expires, corrected.Cost = new("OTHER"), new("2026-01-01"), new("2099-01-01"), new(int64(5))
	for _, again := range []Receipt{receipt, corrected} {
		lots, err := s.receive(t, owner, again)
		equal(t, "STK-02/S5 received", fmt.Sprint(lots, err), "[{1 true}] <nil>")
	}
	equal(t, "STK-02/S5 the lot is as it was", rows(t, pool, "select num_nonnulls(lot_no, mfg_date, exp_date, unit_cost)::text from stock.lot where id = 1"), "0")
	equal(t, "STK-02/S5 taken, when it would not be enough now", s.take(t, owner, out(1, 1, 12)), first)
	slices.Reverse(back)
	equal(t, "STK-02/S5 returned", s.move(t, owner, back...), "<nil>")
	equal(t, "STK-02/S5 kept apart", s.move(t, owner, apart), "<nil>")

	other, less := receipt, apart
	other.Qty, less.Qty = 9, 8
	_, err := s.receive(t, owner, other)
	equal(t, "STK-02/S5 another receipt", said(err), said(ErrOtherContent))
	_, err = s.receive(t, owner, in(1, 2, 10, nil))
	equal(t, "STK-02/S5 a receipt of another product", said(err), said(ErrOtherContent))
	equal(t, "STK-02/S5 another quantity", s.take(t, owner, out(1, 1, 11)), said(ErrOtherContent))
	equal(t, "STK-02/S5 another product", s.take(t, owner, out(1, 2, 12)), said(ErrOtherContent))
	equal(t, "STK-02/S5 only a part of the return", s.move(t, owner, back[0]), said(ErrOtherContent))
	equal(t, "STK-02/S5 less kept apart", s.move(t, owner, less), said(ErrOtherContent))
	equal(t, "STK-02/S5 nothing moved", has(t, pool)+" "+moves(t, pool), before+" "+n)
}

func TestDatabaseKeepsTheSum(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 3, nil))
	const add = "insert into stock.stock_movement (lot_id, status, type, ref, qty_delta) values (1, "
	for _, one := range []struct{ scenario, sql, want string }{
		{"STK-02/S2", "update stock.stock_movement set qty_delta = 9", "42501 "},
		{"STK-02/S2", "delete from stock.stock_movement", "42501 "},
		{"STK-02/S2", "update stock.stock_balance set qty = 9", "42501 "},
		{"STK-02/S2", "insert into stock.stock_balance (shop_id, lot_id, status, qty) values (1, 1, 'quarantined', 9)", "42501 "},
		{"STK-02/S2", "delete from stock.stock_balance", "42501 "},
		{"STK-02/S2", "update stock.lot set product_id = 2", "42501 "},
		{"STK-02/S2", "update stock.lot set exp_date = null", "42501 "},
		{"STK-02/S2", "update stock.lot set unit_cost = 0", "42501 "},
		{"STK-02/S2", "delete from stock.lot", "42501 "},
		{"STK-02/S3", add + "'sellable', 'sale', 'sale.sale_line:1', -4)", "23514 stock_balance_not_negative"},
		{"STK-02/S3", add + "'quarantined', 'sale', 'sale.sale_line:1', -1)", "23514 stock_balance_not_negative"},
		{"STK-02/S3", add + "'sellable', 'sale', 'sale.sale_line:1', 1)", "23514 stock_movement_direction"},
		{"STK-02/S5", add + "'sellable', 'sale', 'sale.sale_line:1', -1), (1, 'sellable', 'sale', 'sale.sale_line:1', -1)", "23505 stock_movement_shop_id_ref_type_lot_id_status_key"},
	} {
		err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			_, err := tx.Exec(ctx, one.sql)
			return err
		})
		equal(t, one.scenario+" "+one.sql, said(err), one.want)
	}
	equal(t, "STK-02/S3", has(t, pool), "1 sellable 3")
}

func TestCallerFails(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 3, nil))
	failed := errors.New("the bill")
	err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if taken, err := s.Take(ctx, tx, time.Now(), []Sale{out(1, 1, 2)}); err != nil || len(taken[0].Lots) != 1 {
			t.Errorf("STK-02/S7 %v %v", taken, err)
		}
		return failed
	})
	equal(t, "STK-02/S7", fmt.Sprintln(errors.Is(err, failed), has(t, pool), moves(t, pool)), "true 1 sellable 3 1\n")
}

func TestOtherShop(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 3, nil))
	equal(t, "STK-01/S9", s.take(t, branch, out(1, 1, 1)), "[] short [{sale.sale_line:1 1}]")
	equal(t, "STK-01/S9", s.move(t, branch, Movement{Ref: "sale.made_up:1", Type: Void, Lot: 1, From: Sellable, Qty: 1, Reason: "สมมติ"}), "problem: lot_not_found")
	if err := s.db.Write(t.Context(), branch, func(ctx context.Context, tx *db.Tx) error {
		var seen int
		if err := tx.QueryRow(ctx, "select (select count(*) from stock.lot) + (select count(*) from stock.stock_movement) + (select count(*) from stock.stock_balance)").Scan(&seen); err != nil || seen != 0 {
			t.Errorf("STK-01/S9 sees %d rows: %v", seen, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for sql, want := range map[string]string{
		"insert into stock.stock_movement (shop_id, lot_id, status, type, ref, qty_delta) values (1, 1, 'sellable', 'receive', 'sale.made_up:1', 1)": "42501 ",
		"insert into stock.stock_movement (lot_id, status, type, ref, qty_delta) values (1, 'sellable', 'receive', 'sale.made_up:1', 1)":             "23503 stock_movement_shop_id_lot_id_fkey",
	} {
		err := s.db.Write(t.Context(), branch, func(ctx context.Context, tx *db.Tx) error {
			_, err := tx.Exec(ctx, sql)
			return err
		})
		equal(t, "STK-01/S9 "+sql, said(err), want)
	}
	equal(t, "STK-01/S9", has(t, pool), "1 sellable 3")
}

func TestFourAtOnce(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 6, new("2099-01-01")), in(2, 1, 4, nil))
	answers := make([]string, 4)
	var all sync.WaitGroup
	for i := range answers {
		all.Go(func() { answers[i] = s.take(t, owner, out(i+1, 1, 3)) })
	}
	soon.Ended(t, "four sales", all.Wait)
	short := slices.DeleteFunc(slices.Clone(answers), func(a string) bool { return !strings.Contains(a, "] short [") })
	if len(short) != 1 || !strings.HasSuffix(short[0], " 2}]") {
		t.Errorf("STK-02/S4 one of four lacks 2: %q", answers)
	}
	equal(t, "STK-02/S4", has(t, pool), "")
}

func TestTheSameAtOnce(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 6, nil))
	answers := make([]string, 2)
	var all sync.WaitGroup
	for i := range answers {
		all.Go(func() { answers[i] = s.take(t, owner, out(1, 1, 2)) })
	}
	soon.Ended(t, "the same sale twice", all.Wait)
	equal(t, "STK-02/S5 at the same moment", strings.Join(answers, "|"), "[{sale.sale_line:1 1 2}]|[{sale.sale_line:1 1 2}]")
	equal(t, "STK-02/S5 at the same moment", has(t, pool), "1 sellable 4")
}

func TestSaleWaitsForReceipt(t *testing.T) {
	s, pool := setup(t)
	answer := make(chan string, 1)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if _, err := s.Receive(ctx, tx, []Receipt{in(1, 1, 5, nil)}); err != nil {
			return err
		}
		go func() { answer <- s.take(t, owner, out(1, 1, 5)) }()
		const waits = "select count(*)::text from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())"
		for end := time.Now().Add(20 * time.Second); rows(t, pool, waits) == "0"; time.Sleep(10 * time.Millisecond) {
			if time.Now().After(end) {
				return errors.New("the sale does not wait")
			}
		}
		return nil
	}); err != nil {
		t.Errorf("STK-02/S8 %v", err)
	}
	equal(t, "STK-02/S8", soon.From(t, "the sale", answer), "[{sale.sale_line:1 1 5}]")
}

func TestHasMoved(t *testing.T) {
	s, pool := setup(t)
	if _, err := pool.Exec(t.Context(), `drop index org.organization_only_one; insert into org.organization (name) values ('other group'); insert into org.legal_entity (organization_id, name) values (2, 'c');
		insert into org.shop (legal_entity_id, name) values (3, 'three'); insert into org.staff (organization_id, name) values (2, 'สมมติ คนนอก'); insert into org.staff_shop (shop_id, staff_id, role) values (3, 3, 'owner')`); err != nil {
		t.Fatal(err)
	}
	s.stocked(t, in(1, 1, 5, nil))
	s.take(t, owner, out(1, 1, 5)) // all of it is gone
	for _, one := range []struct {
		scenario string
		who      db.Actor
		product  int64
		want     bool
	}{
		{"BUY-01/S17 this shop", owner, 1, true},
		{"BUY-01/S17 another shop of the group", branch, 1, true},
		{"BUY-01/S17 never", owner, 2, false},
		{"BUY-01/S17 another group learns nothing", db.Actor{Shop: 3, Staff: 3}, 1, false},
	} {
		if err := s.db.Read(t.Context(), one.who, func(ctx context.Context, r db.Reader) error {
			got, err := HasMoved(ctx, r, one.product)
			equal(t, one.scenario, fmt.Sprint(got), fmt.Sprint(one.want))
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestVoidReceived(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 10, nil), in(2, 1, 5, nil), in(3, 1, 4, nil))
	void := func(ctx context.Context, tx *db.Tx, line int) error {
		return s.VoidReceived(ctx, tx, []string{in(line, 1, 1, nil).Ref}, "สมมติ")
	}
	voids := func(who db.Actor, line int) string {
		return said(s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) error { return void(ctx, tx, line) }))
	}
	equal(t, "BUY-05/S7 the same line twice", voids(owner, 1)+voids(owner, 1), "<nil><nil>")
	equal(t, "BUY-05/S10 not there, and of another shop", voids(owner, 9)+" "+voids(branch, 2), fmt.Sprint(ErrNoLot, " ", ErrNoLot))
	equal(t, "BUY-05/S3 the other lots stay", has(t, pool), "2 sellable 5, 3 sellable 4")

	answer := make(chan string, 1)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := Lock(ctx, tx, []int64{1}); err != nil {
			return err
		}
		go func() { answer <- voids(owner, 2) }()
		if err := waiting(t, pool, "1"); err != nil {
			return err
		}
		// Who has the lot while it waits for the product would wait for ever, together with the move below.
		if _, err := tx.Exec(ctx, "select from stock.lot where shop_id = 1 and id = 2 for no key update nowait"); err != nil {
			return err
		}
		return s.Move(ctx, tx, []Movement{{Ref: "stock.made_up:1", Type: QuarantineIn, Lot: 2, From: Sellable, To: Quarantined, Qty: 2, Reason: "สมมติ"}})
	}); err != nil {
		t.Fatal("BUY-05/S6", err)
	}
	equal(t, "BUY-05/S6 it takes what was kept apart meanwhile", soon.From(t, "the void", answer)+" "+has(t, pool), "<nil> 3 sellable 4")

	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := void(ctx, tx, 3); err != nil {
			return err
		}
		go func() { answer <- s.fixed(t, owner, 3, fix(0, "MADE-UP", "", "")) }()
		return waiting(t, pool, "1")
	}); err != nil {
		t.Fatal("BUY-05/S6", err)
	}
	equal(t, "BUY-05/S6 BUY-05/S22 a correction waits, and comes too late", soon.From(t, "the correction", answer)+has(t, pool), "lot_voided 0 -")
}
