package stock

import (
	"context"
	"fmt"
	"maps"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

const undone = "select concat_ws(' ', ref, lot_id, status, qty_delta, backorder_id, filled_by, reason, created_by) from stock.stock_movement where type = 'void' and backorder_id is not null order by id"

// undoing is a stock for which back is what customers brought back.
func undoing(t *testing.T) (s *Service, pool *pgxpool.Pool, back map[TookFrom]int32) {
	t.Helper()
	s, pool = setup(t)
	back = map[TookFrom]int32{}
	return s.Undoing(all(back)), pool, back
}

func all(back map[TookFrom]int32) CameBack {
	return func(context.Context, db.Reader, []string, []int64) (map[TookFrom]int32, error) {
		return maps.Clone(back), nil
	}
}

// brings is a customer who brings back some of a line that came from a lot.
func (s *Service) brings(t *testing.T, back map[TookFrom]int32, document, line int, lot int64, to Status, qty int32) {
	t.Helper()
	equal(t, "brought back", s.move(t, owner, Movement{Ref: fmt.Sprintf("sale.sale_return_line:%d", document), Type: Return, Lot: lot, To: to, Qty: qty, Reason: "สมมติ"}), "<nil>")
	back[TookFrom{out(line, 1, 1).Ref, lot}] += qty
}

// voids says first what it would do, and then does it.
func (s *Service) voids(t *testing.T, line int) string {
	t.Helper()
	refs, before := []string{in(line, 1, 1, nil).Ref}, ""
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		short, n, err := s.Voiding(ctx, r, refs)
		before = fmt.Sprint(short, " ", n)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		return s.VoidReceived(ctx, tx, refs, "ยกเลิกใบรับ สมมติ")
	})
	after := int64(0)
	if failed := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) (err error) { after, err = WaitAgain(ctx, r, refs); return err }); failed != nil {
		t.Fatal(failed)
	}
	return before + "|" + said(err) + fmt.Sprint(" ", after)
}

// Line 1 sold 5 before the lot of 10 came in. Line 2 took 4 of that lot when it was sold.
func TestVoidWhatFilledBackorders(t *testing.T) {
	for _, filled := range []int32{5, 2, 0} {
		for _, came := range []string{"nothing", "sellable", "quarantined", "without a lot"} {
			for _, normal := range []string{"none", "sold", "sold and back"} {
				if filled == 0 && (came == "sellable" || came == "quarantined") || filled == 5 && came == "without a lot" {
					continue // there is none of it to bring
				}
				what := fmt.Sprintf("filled %d, came back %s, %s", filled, came, normal)
				s, pool, back := undoing(t)
				s.take(t, owner, out(1, 1, 5))
				s.stocked(t, in(1, 1, 10, nil))
				if filled > 0 {
					equal(t, what, s.fill(t, owner, 1, 1, 1, filled), fmt.Sprint("1 ", filled))
				}
				undo, open := filled, 5-filled
				switch came {
				case "sellable", "quarantined":
					s.brings(t, back, 1, 1, 1, Status(came), 1)
					undo--
				case "without a lot":
					if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
						_, err := s.TakeBack(ctx, tx, "sale.sale_return:9", nil, []Unfilled{{out(1, 1, 1).Ref, 1, 0}})
						return err
					}); err != nil {
						t.Fatal(err)
					}
					open--
				}
				if normal != "none" {
					s.take(t, owner, out(2, 1, 4))
				}
				if normal == "sold and back" {
					s.brings(t, back, 2, 2, 1, Sellable, 4)
				}
				again := min(undo, 1)
				was, sum := rows(t, pool, waits)+"|"+has(t, pool), rows(t, pool, "select count(*)::text from stock.stock_movement")
				if normal == "sold" {
					equal(t, "BUY-04/S24 "+what, s.voids(t, 1), fmt.Sprintf("[{purchase.goods_receipt_line:1 4}] %d|short [{purchase.goods_receipt_line:1 4}] 0", again))
					equal(t, "BUY-04/S24 nothing changed: "+what, rows(t, pool, waits)+"|"+has(t, pool)+rows(t, pool, "select count(*)::text from stock.stock_movement"), was+sum)
					continue
				}
				equal(t, "BUY-04/S25 BUY-04/S26 BUY-04/S61 "+what, s.voids(t, 1), fmt.Sprintf("[] %d|<nil> %d", again, again))
				equal(t, "BUY-04/S26 the lot is empty, and what was undone waits: "+what, rows(t, pool, waits)+"|"+has(t, pool), fmt.Sprintf("1 %d|", open+undo))
				want := ""
				if undo > 0 {
					want = fmt.Sprintf("sale.sale_line:1 1 sellable %d 1 purchase.goods_receipt_line:1 ยกเลิกใบรับ สมมติ 1", undo)
				}
				equal(t, "BUY-04/S25 what undid it: "+what, rows(t, pool, undone), want)
				n := moves(t, pool)
				equal(t, "BUY-04/S63 again: "+what, s.voids(t, 1), fmt.Sprintf("[] 0|<nil> %d", again))
				equal(t, "BUY-04/S63 once: "+what, moves(t, pool), n)
			}
		}
	}
}

// Line 1 took 3 of the lot when it was sold, as the seller said, and got 2 more of it later. Line 2 got some of it too, and of another lot.
func TestVoidWhatOneLineTookTwice(t *testing.T) {
	for back1, want := range map[int32]string{
		0: "[{purchase.goods_receipt_line:1 3}] 2|short [{purchase.goods_receipt_line:1 3}] 0|2 1",
		3: "[] 2|<nil> 2|1 2, 2 3",
		4: "[] 2|<nil> 2|1 1, 2 3",
		5: "[] 1|<nil> 1|2 3",
	} {
		s, pool, back := undoing(t)
		s.stocked(t, in(1, 1, 10, nil))
		equal(t, "apart", s.move(t, owner, Movement{Ref: "stock.made_up:1", Type: QuarantineIn, Lot: 1, From: Sellable, To: Quarantined, Qty: 7, Reason: "x"}), "<nil>")
		s.take(t, owner, picked(out(1, 1, 5), 1, 5), out(2, 1, 4))
		equal(t, "not apart", s.move(t, owner, Movement{Ref: "stock.made_up:2", Type: QuarantineOut, Lot: 1, From: Quarantined, To: Sellable, Qty: 7, Reason: "x"}), "<nil>")
		s.stocked(t, in(2, 1, 1, nil))
		equal(t, "filled", s.fill(t, owner, 1, 7, 1, 2)+", "+s.fill(t, owner, 2, 8, 1, 2)+", "+s.fill(t, owner, 2, 9, 2, 1), "1 2, 1 2, 2 1")
		if back1 > 0 {
			s.brings(t, back, 1, 1, 1, Sellable, back1)
		}
		equal(t, fmt.Sprintf("BUY-04/S25 BUY-04/S26 %d came back", back1), s.voids(t, 1)+"|"+rows(t, pool, waits), want)
		if back1 == 0 {
			continue
		}
		equal(t, "BUY-04/S25 what another lot filled stays", has(t, pool)+rows(t, pool, "select sum(qty_delta)::text from stock.stock_movement where filled_by = 'purchase.goods_receipt_line:9'"), "-1")
		n := moves(t, pool)
		equal(t, "BUY-04/S5 a fill that was undone is not done again", s.fill(t, owner, 2, 8, 1, 2), "1 2")
		equal(t, "BUY-04/S5 nothing moved", moves(t, pool), n)
	}
}

func TestTwoLotsFilledOneBackorder(t *testing.T) {
	s, pool, _ := undoing(t)
	s.take(t, owner, out(1, 1, 5))
	s.stocked(t, in(1, 1, 3, nil), in(2, 1, 2, nil))
	equal(t, "filled", s.fill(t, owner, 1, 1, 1, 3)+", "+s.fill(t, owner, 1, 2, 2, 2), "1 3, 2 2")
	err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		refs := []string{in(1, 1, 1, nil).Ref, in(2, 1, 1, nil).Ref}
		_, n, err := s.Voiding(ctx, tx, refs)
		if err != nil {
			return err
		} else if err := s.VoidReceived(ctx, tx, refs, "x"); err != nil {
			return err
		}
		after, err := WaitAgain(ctx, tx, refs)
		equal(t, "BUY-04/S61 before and after", fmt.Sprint(n, " ", after), "1 1")
		return err
	})
	equal(t, "BUY-04/S25 all of it waits", said(err)+" "+rows(t, pool, waits), "<nil> 1 5")
}

func TestDatabaseAndUndoing(t *testing.T) {
	s, pool, _ := undoing(t)
	s.take(t, owner, out(1, 1, 5), out(2, 1, 2))
	s.stocked(t, in(1, 1, 10, nil))
	s.fill(t, owner, 1, 1, 1, 5)
	s.fill(t, owner, 2, 1, 1, 2)
	adds := func(lot int, change string) string {
		_, err := pool.Exec(t.Context(), "insert into stock.stock_movement (shop_id, lot_id, status, type, ref, reason, backorder_id, filled_by, qty_delta) values (1, "+fmt.Sprint(lot)+", "+change+")")
		return said(err)
	}
	const its = "'void', 'sale.sale_line:2', 'x', 2, 'purchase.goods_receipt_line:1', "
	equal(t, "BUY-04/S25 it only puts back", adds(1, "'sellable', "+its+"-1")+", "+adds(1, "'quarantined', "+its+"1"), "23514 stock_movement_fills, 23514 stock_movement_fills")
	s.stocked(t, in(2, 1, 9, nil))
	equal(t, "BUY-04/S66 more than filled it, what never did, and another lot", adds(1, "'sellable', "+its+"3")+", "+adds(1, "'sellable', 'void', 'x', 'x', 2, 'x', 1")+", "+adds(2, "'sellable', "+its+"2"), "23514 stock_movement_undoes, 23514 stock_movement_undoes, 23514 stock_movement_undoes")
	equal(t, "BUY-04/S25 once", adds(1, "'sellable', "+its+"2")+", "+adds(1, "'sellable', "+its+"2"), "<nil>, 23505 stock_movement_filled_once")
	back := s.back
	s.back = nil
	err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		return s.VoidReceived(ctx, tx, []string{in(1, 1, 1, nil).Ref}, "x")
	})
	equal(t, "BUY-04/S26 nobody knows what came back", said(err), "stock: nobody can say what customers brought back, see Undoing")
	s.back = back
	equal(t, "BUY-04/S61 what was undone before does not count", s.voids(t, 1), "[] 1|<nil> 1")
}

func TestVoidALotThatSomebodyChose(t *testing.T) {
	back := map[TookFrom]int32{}
	s, pool := holding(t)
	s = s.Undoing(all(back))
	s.soldOn(t, "2026-03-10", out(1, 1, 5))
	s.stocked(t, on(in(1, 1, 4, nil), "2026-03-11"))
	equal(t, "BUY-04/S37", s.chooses(t, owner, 1, 1, 1, 4, cameLater), "1")
	s.brings(t, back, 1, 1, 1, Sellable, 1)
	equal(t, "BUY-04/S36 before", s.toChoose(t, owner, 1), "1 received_after_sale 1, 1 - - false 2026-03-11 1 [received_after_sale]")
	equal(t, "BUY-04/S25 its receipt is voided", s.voids(t, 1), "[] 1|<nil> 1")
	equal(t, "BUY-04/S25 what goes back", rows(t, pool, undone), "sale.sale_line:1 1 sellable 3 1 stock.backorder_fill:1 ยกเลิกใบรับ สมมติ 1")
	equal(t, "BUY-04/S33 BUY-04/S36 no lot is left, so none can be chosen", s.toChoose(t, owner, 1)+"|"+s.chooses(t, owner, 2, 1, 1, 1, cameLater), "1 not_received 4|not_enough 0")
	equal(t, "BUY-04/S39 the first request again", s.chooses(t, owner, 1, 1, 1, 4, cameLater)+"|"+rows(t, pool, waits)+"|"+has(t, pool), "fill_undone 4|1 4|")
	s.stocked(t, on(in(2, 1, 9, nil), "2026-03-01"))
	equal(t, "BUY-04/S37 another lot", s.chooses(t, owner, 2, 1, 2, 5)+"|"+s.chooses(t, owner, 2, 1, 2, 4), "backorder_filled 4|2")
	equal(t, "BUY-04/S39 each of them again", s.chooses(t, owner, 1, 1, 1, 4, cameLater)+"|"+s.chooses(t, owner, 2, 1, 2, 4), "fill_undone 0|2")
	equal(t, "BUY-04/S37 what is left", rows(t, pool, waits)+"|"+has(t, pool), "|2 sellable 5")
}
