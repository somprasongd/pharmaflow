package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/soon"
)

// picked adds lots that the seller named, as lot and quantity in turn.
func picked(one Sale, lots ...int32) Sale {
	for pair := range slices.Chunk(lots, 2) {
		one.Picked = append(one.Picked, Picked{int64(pair[0]), pair[1]})
	}
	return one
}

func (s *Service) fill(t *testing.T, who db.Actor, backorder int64, by int, lot int64, qty int32) string {
	t.Helper()
	var taken TakenLot
	if err := s.db.Write(t.Context(), who, func(ctx context.Context, tx *db.Tx) (err error) {
		taken, err = s.FillBackorder(ctx, tx, Fill{backorder, in(by, 0, 0, nil).Ref, lot, qty})
		return err
	}); err != nil {
		return said(err)
	}
	return gave(taken)
}

func TestTakeWhatWasPicked(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 5, day(t, pool, 10)), in(2, 1, 5, day(t, pool, 90)))
	equal(t, "STK-02/S9 the lots in hand first", s.take(t, owner, out(1, 1, 3), picked(out(2, 1, 6), 2, 2, 1, 4)), "[{sale.sale_line:1 1 1} {sale.sale_line:1 2 2} {sale.sale_line:2 2 2} {sale.sale_line:2 1 4}]")
	n := moves(t, pool)
	for _, wrong := range []Sale{picked(out(3, 1, 2), 2, 1), picked(out(3, 1, 2), 2, 3), picked(out(3, 1, 2), 2, 1, 2, 1), picked(out(3, 1, 1), 2, 2, 1, -1)} {
		if got := s.take(t, owner, out(4, 1, 1), wrong); !strings.HasPrefix(got, "stock: ") {
			t.Errorf("STK-02/S9 %v is not refused: %s", wrong.Picked, got)
		}
	}
	if got := s.takeAt(t, owner, time.Time{}, out(3, 1, 1)); !strings.HasPrefix(got, "stock: ") {
		t.Errorf("STK-02/S11 a sale at no time is not refused: %s", got)
	}
	equal(t, "STK-02/S9 nothing moved", moves(t, pool), n)
}

func TestPickedLotCannotGiveIt(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 5, nil), in(2, 1, 5, nil), in(3, 2, 5, nil), in(4, 1, 5, nil), in(5, 1, 9, day(t, pool, 1)))
	if _, err := s.receive(t, branch, in(6, 1, 5, nil)); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), `insert into stock.stock_movement (shop_id, lot_id, status, type, ref, reason, qty_delta) values
		(1, 1, 'sellable', 'quarantine_in', 'stock.made_up:1', 'x', -3), (1, 1, 'quarantined', 'quarantine_in', 'stock.made_up:1', 'x', 3),
		(1, 4, 'sellable', 'adjust', 'stock.made_up:2', 'x', -5), (1, 4, 'to_destroy', 'adjust', 'stock.made_up:2', 'x', 5)`); err != nil {
		t.Fatal(err)
	}
	for _, one := range []struct {
		what string
		sale Sale
		want string
	}{
		{"not there", picked(out(1, 1, 2), 99, 2), "[] short [{sale.sale_line:1 2 lot_not_here 99}]"},
		{"of another shop", picked(out(2, 1, 1), 6, 1), "[] short [{sale.sale_line:2 1 lot_not_here 6}]"},
		{"of another product", picked(out(3, 1, 1), 3, 1), "[] short [{sale.sale_line:3 1 lot_of_another_product 3}]"},
		{"a part is kept apart", picked(out(4, 1, 4), 1, 4), "[{sale.sale_line:4 1 2}] short [{sale.sale_line:4 2 lot_held 1}]"},
		{"to be destroyed", picked(out(5, 1, 1), 4, 1), "[] short [{sale.sale_line:5 1 lot_held 4}]"},
		{"too few, and one that is not there", picked(out(6, 1, 8), 2, 7, 98, 1), "[{sale.sale_line:6 2 5}] short [{sale.sale_line:6 2 lot_short 2} {sale.sale_line:6 1 lot_not_here 98}]"},
	} {
		equal(t, "STK-02/S10 "+one.what, s.take(t, owner, one.sale), one.want)
	}
	equal(t, "STK-02/S10 no other lot was taken", has(t, pool), "1 quarantined 3, 3 sellable 5, 4 to_destroy 5, 5 sellable 9, 6 sellable 5")
}

func TestExpiredOnTheWay(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 5, day(t, pool, -3)), in(2, 1, 5, day(t, pool, -2)), in(3, 1, 5, nil))
	at, err := time.Parse(time.RFC3339, *day(t, pool, -2)+"T00:30:00+07:00") // still the day before in UTC
	if err != nil {
		t.Fatal(err)
	}
	for range 2 { // the second time from what the database kept
		equal(t, "STK-02/S11 STK-02/S12 it was good when it was sold", s.takeAt(t, owner, at, out(1, 1, 4)), "[{sale.sale_line:1 2 4 expired_since}]")
		equal(t, "STK-02/S11 STK-02/S12 it had expired, and nobody named it", s.takeAt(t, owner, at, out(2, 1, 7)), "[{sale.sale_line:2 2 1 expired_since} {sale.sale_line:2 3 5}] short [{sale.sale_line:2 1}]")
		equal(t, "STK-02/S11 STK-02/S12 it had expired, and the seller named it", s.takeAt(t, owner, at, picked(out(3, 1, 2), 1, 2)), "[{sale.sale_line:3 1 2 expired_when_sold}]")
	}
	equal(t, "STK-02/S11 what is left", has(t, pool), "1 sellable 3")
}

func TestBillSentAgain(t *testing.T) {
	s, pool := setup(t)
	costly := in(1, 1, 3, day(t, pool, 0))
	costly.Cost = new(int64(100))
	s.stocked(t, costly, in(2, 1, 2, nil))
	named, chosen, none := picked(out(1, 1, 6), 1, 5, 2, 1), out(2, 1, 3), out(3, 1, 4)
	named.OnBox = new("2099-01-31")
	first := s.take(t, owner, named, chosen, none)
	equal(t, "STK-02/S12 BUY-04/S3", first, "[{sale.sale_line:1 1 3 @33.333333} {sale.sale_line:1 2 1} {sale.sale_line:2 2 1}] short [{sale.sale_line:1 2 lot_short 1} {sale.sale_line:2 2} {sale.sale_line:3 4}]")
	s.stocked(t, in(3, 1, 9, nil))
	equal(t, "BUY-04/S4", s.fill(t, owner, 1, 3, 3, 2), "3 2")
	if _, err := pool.Exec(t.Context(), "update stock.lot set exp_date = '2020-01-01' where id = 1"); err != nil {
		t.Fatal(err)
	}
	before := has(t, pool) + moves(t, pool)
	equal(t, "STK-02/S12 the same answer", s.take(t, owner, named, chosen, none), first)
	otherBox, nobody, split := named, named, named
	otherBox.OnBox, nobody.Picked = nil, nil
	split.Picked = []Picked{{1, 4}, {2, 2}}
	for what, other := range map[string]Sale{"another day on the box": otherBox, "nobody named a lot": nobody, "others of each lot": split, "a lot named now": picked(chosen, 2, 3), "another product": out(2, 2, 3), "another product of what it had none of": out(3, 2, 4), "fewer": out(2, 1, 2)} {
		equal(t, "STK-02/S12 "+what, s.take(t, owner, other), said(ErrOtherContent))
	}
	equal(t, "STK-02/S12 nothing moved", has(t, pool)+moves(t, pool)+rows(t, pool, "select count(*)::text from stock.backorder"), before+"3")
}

func TestLastOneSoldTwice(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 1, nil), in(2, 2, 1, nil))
	answers := make(chan string, 2)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := Lock(ctx, tx, []int64{1}); err != nil {
			return err
		}
		go func() { answers <- s.take(t, owner, picked(out(1, 2, 1), 2, 1), out(2, 1, 1)) }()
		go func() { answers <- s.take(t, owner, out(3, 1, 1)) }()
		if err := waiting(t, pool, "2"); err != nil {
			return err
		}
		// A bill that has product 2 or its lot while it waits for product 1 would wait for ever, together with this.
		if _, err := tx.Exec(ctx, "set local lock_timeout = '2s'"); err != nil {
			return err
		} else if err := Lock(ctx, tx, []int64{2}); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "select from stock.lot where shop_id = 1 and id = 2 for no key update nowait")
		return err
	}); err != nil {
		t.Fatal("STK-02/S4 ", err)
	}
	got := soon.From(t, "one bill", answers) + soon.From(t, "the other", answers)
	equal(t, "BUY-04/S1 two bills, and one of them lacks it: "+got, fmt.Sprint(strings.Count(got, "] short [")), "1")
	equal(t, "BUY-04/S1", has(t, pool)+rows(t, pool, "select concat_ws(' ', product_id, qty, why) from stock.backorder"), "1 1 short")
}

func TestFillBackorder(t *testing.T) {
	s, pool := setup(t)
	s.stocked(t, in(1, 1, 2, nil))
	sale := out(1, 1, 8)
	sale.OnBox = new("2569-01-31") // the seller typed it so, and the bill is not refused for it
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	equal(t, "BUY-04/S1", s.takeAt(t, owner, at, sale, out(2, 2, 1)), "[{sale.sale_line:1 1 2}] short [{sale.sale_line:1 6} {sale.sale_line:2 1}]")
	const kept = "select (to_jsonb(b) - 'sold_at' - 'created_at')::text || extract(epoch from sold_at)::bigint from stock.backorder b where id = 1"
	row := `{"id": 1, "qty": 6, "ref": "sale.sale_line:1", "why": "short", "shop_id": 1, "created_by": 1, "product_id": 1, "claimed_lot": null, "box_expires_on": "2569-01-31"}` + fmt.Sprint(at.Unix())
	equal(t, "BUY-04/S2", rows(t, pool, kept), row)
	for _, sql := range []string{"update stock.backorder set qty = 1", "delete from stock.backorder"} {
		err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, sql); return err })
		equal(t, "BUY-04/S2 "+sql, said(err), "42501 ")
	}
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		moved, err := HasMoved(ctx, r, 2)
		equal(t, "BUY-04/S7", fmt.Sprint(moved), "true")
		return err
	}); err != nil {
		t.Fatal(err)
	}

	s.stocked(t, in(2, 1, 9, nil), in(3, 2, 9, nil), in(4, 1, 1, day(t, pool, -1)), in(5, 1, 4, nil))
	equal(t, "BUY-04/S4 one that is back", s.move(t, owner, Movement{Ref: "sale.made_up:1", Type: Return, Lot: 1, To: Sellable, Qty: 1, Reason: "สมมติ"},
		Movement{Ref: "stock.made_up:1", Type: QuarantineIn, Lot: 5, From: Sellable, To: Quarantined, Qty: 4, Reason: "สมมติ"}), "<nil>")
	for _, one := range []struct {
		what      string
		who       db.Actor
		backorder int64
		by        int
		lot       int64
		qty       int32
		want      string
	}{
		{"BUY-04/S4 a part", owner, 1, 1, 2, 2, "2 2"},
		{"BUY-04/S4 the lot that the line had already", owner, 1, 2, 1, 1, "1 1"},
		{"BUY-04/S4 expired", owner, 1, 3, 4, 1, "4 1 expired_since"},
		{"BUY-04/S5 again", owner, 1, 1, 2, 2, "2 2"},
		{"BUY-04/S5 again, with another quantity", owner, 1, 1, 2, 1, said(ErrOtherContent)},
		{"BUY-04/S5 again, with another lot", owner, 1, 1, 1, 2, said(ErrOtherContent)},
		{"BUY-04/S5 more than is open", owner, 1, 4, 2, 3, "problem: backorder_filled"},
		{"BUY-04/S5 nothing", owner, 1, 4, 2, 0, said(errQuantity)},
		{"BUY-04/S6 no such lot", owner, 1, 4, 99, 1, "problem: lot_not_found"},
		{"BUY-04/S6 a lot of another product", owner, 1, 4, 3, 1, "problem: lot_not_found"},
		{"BUY-04/S6 a lot that is kept apart", owner, 1, 4, 5, 2, "short [{purchase.goods_receipt_line:4 2}]"},
		{"BUY-04/S6 no such backorder", owner, 9, 4, 2, 1, "problem: backorder_not_found"},
		{"BUY-04/S6 a backorder of another shop", branch, 1, 4, 2, 1, "problem: backorder_not_found"},
	} {
		equal(t, one.what, s.fill(t, one.who, one.backorder, one.by, one.lot, one.qty), one.want)
	}

	answers := make(chan string, 2)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		if err := Lock(ctx, tx, []int64{1}); err != nil {
			return err
		}
		for by := range 2 {
			go func() { answers <- s.fill(t, owner, 1, 5+by, 2, 2) }()
		}
		return waiting(t, pool, "2")
	}); err != nil {
		t.Fatal("BUY-04/S5 ", err)
	}
	both := []string{soon.From(t, "one", answers), soon.From(t, "the other", answers)}
	slices.Sort(both)
	equal(t, "BUY-04/S5 two at once", strings.Join(both, "|"), "2 2|problem: backorder_filled")
	equal(t, "BUY-04/S5", has(t, pool), "2 sellable 5, 3 sellable 9, 5 quarantined 4")
	equal(t, "BUY-04/S4 what filled it", rows(t, pool, "select concat_ws(' ', ref, lot_id, qty_delta, backorder_id, created_by, created_at is not null, in_hand, look) from stock.stock_movement where filled_by is not null order by id"),
		"sale.sale_line:1 2 -2 1 1 t t, sale.sale_line:1 1 -1 1 1 t t, sale.sale_line:1 4 -1 1 1 t t expired_since, sale.sale_line:1 2 -2 1 1 t t")
	equal(t, "BUY-04/S4 the backorder is as it was", rows(t, pool, kept), row)
	if err := s.db.Write(t.Context(), branch, func(ctx context.Context, tx *db.Tx) error {
		var seen int
		if err := tx.QueryRow(ctx, "select count(*) from stock.backorder").Scan(&seen); err != nil || seen != 0 {
			return errors.Join(fmt.Errorf("sees %d rows", seen), err)
		}
		return nil
	}); err != nil {
		t.Error("BUY-04/S6 ", err)
	}
}

// What code forgets to look at, the database refuses, as pharmaflow_app.
func TestNoMoreThanWaits(t *testing.T) {
	s, pool := setup(t)
	equal(t, "BUY-04/S1", s.take(t, owner, out(1, 1, 5)), "[] short [{sale.sale_line:1 5}]")
	s.stocked(t, in(1, 1, 9, nil))
	const drop = "insert into stock.backorder_drop (backorder_id, qty, ref) values "
	for _, one := range []struct {
		what, sql, want string
		who             db.Actor
	}{
		{"a part comes back", drop + "(1, 2, 'sale.made_up:1')", "<nil>", owner},
		{"the same document again", drop + "(1, 1, 'sale.made_up:1')", "23505 backorder_drop_once", owner},
		{"more than waits", drop + "(1, 4, 'sale.made_up:2')", "23514 backorder_left_not_negative", owner},
		{"more than waits, from a lot", "insert into stock.stock_movement (shop_id, lot_id, status, type, ref, qty_delta, in_hand, backorder_id, filled_by) values (1, 1, 'sellable', 'sale', 'sale.sale_line:1', -4, true, 1, 'purchase.made_up:1')", "23514 backorder_left_not_negative", owner},
		{"by hand", "update stock.backorder_left set qty = 9", "42501 ", owner},
		{"a drop that is changed", "update stock.backorder_drop set qty = 9", "42501 ", owner},
		{"of another shop", drop + "(1, 1, 'sale.made_up:3')", "23503 backorder_drop_shop_id_backorder_id_fkey", branch},
	} {
		err := s.db.Write(t.Context(), one.who, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, one.sql); return err })
		equal(t, "BUY-04/S12 "+one.what, said(err), one.want)
	}
	equal(t, "BUY-04/S12 what waits", rows(t, pool, "select qty::text from stock.backorder_left"), "3")
	equal(t, "BUY-04/S13 no more than the rest", s.fill(t, owner, 1, 1, 1, 4)+"|"+s.fill(t, owner, 1, 1, 1, 3), "problem: backorder_filled|1 3")
}
