package stock

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func TestChooseALotAfterGoodsCameBack(t *testing.T) {
	s, _ := holding(t)
	s.soldOn(t, "2026-03-10", picked(out(1, 1, 5), 99, 5), picked(out(2, 1, 2), 99, 2), out(3, 2, 2))
	s.stocked(t, in(1, 1, 9, nil), in(2, 1, 9, nil))
	back := func(document int, its UnfilledOf) {
		t.Helper()
		if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
			_, err := s.TakeBack(ctx, tx, fmt.Sprintf("sale.sale_return:%d", document), nil, nil, its)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	chooses := func(key byte, backorder, lot int64, qty int32) string {
		t.Helper()
		out, err := s.fillByHand(t.Context(), owner, backorder, [16]byte{key}, stockapi.BackorderFillRequest{StaffId: 1, LotId: lot, Qty: qty, Unfit: []stockapi.LotUnfit{otherLot, cameLater}})
		if err != nil {
			return fmt.Sprintf("%+v", err)
		}
		return fmt.Sprint(out.ToKeepApart)
	}
	back(1, UnfilledOf{Unfilled{"sale.sale_line:1", 3, 3}, 99}) // as a device without a server says it, with the lot
	equal(t, "BUY-04/S116 the lot that somebody chose", chooses(1, 1, 1, 1), "3")
	equal(t, "BUY-04/S116 another lot, and what was said already", chooses(2, 2, 2, 1), "0")
	back(2, UnfilledOf{Unfilled{"sale.sale_line:1", 1, 1}, 99})
	equal(t, "BUY-04/S112 only what came back since", chooses(3, 2, 1, 1), "1")
	equal(t, "BUY-04/S112 sent again, after the others", chooses(1, 1, 1, 1)+" "+chooses(2, 2, 2, 1)+" "+chooses(3, 2, 1, 1), "3 0 1")
}

// 2 of the 5 that line 1 sold came back damaged, and nobody else says so. Somebody gives up what still waits of it, and takes that back. Each time that a person says that the lot came before the sale is told how many to move.
func TestEndedAndConfirmedInAnyOrder(t *testing.T) {
	for _, c := range []struct{ steps, want string }{
		{"return end say undo say say", "2 0 0"},
		{"return say end undo say", "2 0"},
		{"return end undo say say", "2 0"},
		{"end return say undo say say", "0 2 0"}, // what had ended has no receipt, until somebody takes that back
		{"end return undo say say", "2 0"},
		{"end undo return say say", "2 0"},
		{"say end return undo say say", "0 2 0"},
		{"say end return undo", "0"},                   // what was said stays
		{"most return say undo say say", "1 1 0"},      // one of them was of what still waited
		{"end return undo say unsay say say", "2 2 0"}, // what nobody says any more is for the next one
		{"end return undo say end2 undo2 say", "2 0"},
		{"end return undo say move say", "2 0"},
	} {
		s, pool, _ := mistaken(t)
		s.soldOn(t, "2026-03-10", out(1, 1, 5), out(2, 1, 9))
		s.stocked(t, in(1, 1, 30, nil))
		said, again, ended, accepts := []string{}, []func() string{}, "", []stockapi.LotUnfit{cameLater}
		for n, step := range strings.Fields(c.steps) {
			key := byte(n + 1)
			switch step {
			case "return":
				if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
					_, err := s.TakeBack(ctx, tx, "sale.sale_return:1", nil, []Unfilled{{out(1, 1, 1).Ref, 2, 2}})
					return err
				}); err != nil {
					t.Fatal(err)
				}
			case "end", "end2", "most":
				var left int32
				_, _ = fmt.Sscan(rows(t, pool, "select qty::text from stock.backorder_left where backorder_id = 1"), &left)
				if step == "most" {
					left--
				}
				if ended, _, _ = strings.Cut(s.gaveUp(t, key, 1, left), ":"); ended == "" || strings.Contains(ended, "_") {
					t.Fatal(c.steps, ended)
				}
			case "undo", "undo2":
				id := int64(0)
				_, _ = fmt.Sscan(ended, &id)
				if got := s.asks(t, owner, key, ending{undoes: id, reason: "x"}); !strings.Contains(got, ":") {
					t.Fatal(c.steps, got)
				}
			case "say":
				ask := stockapi.BackorderFillRequest{StaffId: 1, LotId: 1, Qty: 1, Unfit: accepts}
				say := func() string {
					out, err := s.fillByHand(t.Context(), owner, 2, [16]byte{key}, ask)
					if err != nil {
						return fmt.Sprintf("%+v", err)
					}
					return fmt.Sprint(out.ToKeepApart)
				}
				said, again = append(said, say()), append(again, say)
			case "unsay":
				ids, id := strings.Split(rows(t, pool, fillIDs), ", "), int64(0)
				_, _ = fmt.Sscan(ids[len(ids)-1], &id)
				equal(t, c.steps, s.undoes(t, owner, key, id, 1, "x1"), "sellable")
				again, accepts = nil, []stockapi.LotUnfit{notThis, cameLater}
			case "move":
				s.moved(t, owner, 1, key, sell, hold, 2, "x1")
			}
		}
		equal(t, "BUY-04/S110 BUY-04/S112 BUY-04/S94 "+c.steps, strings.Join(said, " "), c.want)
		said = said[len(said)-len(again):]
		for n, say := range again {
			equal(t, "BUY-04/S112 sent again: "+c.steps, say(), said[n])
		}
	}
}

func TestNoMoreThanTheLotHasLeftOfWhatIsSaidTwice(t *testing.T) {
	for _, c := range []struct {
		moved int32
		from  int64
		want  string
	}{{0, 1, "2"}, {3, 1, "2"}, {3, 2, "3"}} { // 5 are left. 3 of them have to be moved already, or 2 are left after that. BUY-04/S119: or the 3 were of the other lot of the receipt
		s, _ := holding(t)
		s.soldOn(t, "2026-03-10", picked(out(1, 1, 9), 99, 9))
		s.stocked(t, in(1, 1, 7, nil), in(2, 1, 7, nil))
		says := []string{}
		for n := range int64(2) {
			if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
				_, err := s.TakeBack(ctx, tx, fmt.Sprintf("sale.sale_return:%d", n+1), nil, []Unfilled{{"sale.sale_line:1", 3, 3}})
				return err
			}); err != nil {
				t.Fatal(err)
			}
			out, err := s.fillByHand(t.Context(), owner, 1, [16]byte{byte(n + 1)}, stockapi.BackorderFillRequest{StaffId: 1, LotId: 1, Qty: 1, Unfit: []stockapi.LotUnfit{otherLot, cameLater}})
			if err != nil {
				t.Fatal(err)
			}
			if says = append(says, fmt.Sprint(out.ToKeepApart)); n == 0 && c.moved > 0 {
				s.moved(t, owner, c.from, 1, sell, hold, c.moved, "x1")
			}
		}
		equal(t, fmt.Sprint("BUY-04/S110 BUY-04/S119 ", c.moved, " were moved of lot ", c.from), strings.Join(says, " "), "3 "+c.want)
	}
}

// asked keeps what is asked of the database.
type asked struct {
	db.Reader
	sql  string
	args []any
}

func (r *asked) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	r.sql, r.args = sql, args
	return r.Reader.Query(ctx, sql, args...)
}

// What one bill took is found by its lines or its lots. A plan that only looks for the shop goes through all that ever moved there.
func TestOneBillReadsOnlyItsOwnMovements(t *testing.T) {
	s, pool, _ := undoing(t)
	// Some of others, so that it is worth to look for one.
	run(t, pool, `insert into stock.lot (shop_id, product_id) select 1, 1 from generate_series(1, 300);
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) select 1, id, 'sellable', 9, 'receive', 'purchase.goods_receipt_line:' || id from stock.lot;
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) select 1, id, 'sellable', -1, 'sale', 'sale.sale_line:' || id from stock.lot;
		insert into stock.backorder (shop_id, ref, product_id, qty, why, sold_at) select 1, 'sale.sale_line:' || id, 1, 1, 'short', now() from stock.lot;
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, backorder_id, filled_by) select 1, split_part(ref, ':', 2)::bigint, 'sellable', -1, 'sale', ref, id, 'purchase.goods_receipt_line:' || split_part(ref, ':', 2) from stock.backorder; analyze stock.backorder; analyze stock.lot; analyze stock.stock_movement`)
	lines, lots, shop := []string{"sale.sale_line:1"}, []int64{1}, owner.Shop
	for name, ask := range map[string]func(ctx context.Context, r db.Reader) error{
		"what it took":        func(ctx context.Context, r db.Reader) error { _, err := SoldBy(ctx, r, lines); return err },
		"what its lines fill": func(ctx context.Context, r db.Reader) error { _, err := FilledSince(ctx, r, lines); return err },
		"what it waits for":   func(ctx context.Context, r db.Reader) error { _, err := StillWaits(ctx, r, lines); return err },
		"its products": func(ctx context.Context, r db.Reader) error {
			_, err := stockdb.New(r).ProductsOfSold(ctx, stockdb.ProductsOfSoldParams{Shop: shop, Refs: lines})
			return err
		},
		"what it moved": func(ctx context.Context, r db.Reader) error {
			_, err := stockdb.New(r).MovedBefore(ctx, stockdb.MovedBeforeParams{Shop: shop, Refs: lines})
			return err
		},
		"what filled it": func(ctx context.Context, r db.Reader) error {
			_, err := stockdb.New(r).TakenBySameLines(ctx, stockdb.TakenBySameLinesParams{Shop: shop, Lots: lots})
			return err
		},
	} {
		plan := []string{}
		if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			was := &asked{Reader: r}
			if err := ask(ctx, was); err != nil {
				return err
			}
			// They are still so few that it would read all of them.
			if err := r.QueryRow(ctx, "select set_config('enable_seqscan', 'off', true)").Scan(new(string)); err != nil {
				return err
			}
			found, err := r.Query(ctx, "explain (costs off) "+was.sql, was.args...)
			if err != nil {
				return err
			}
			plan, err = pgx.CollectRows(found, pgx.RowTo[string])
			return err
		}); err != nil {
			t.Fatal(name, err)
		}
		for i, line := range plan {
			if !strings.Contains(line, "Scan") || !strings.Contains(line, "stock_movement") || strings.Contains(line, "Bitmap Heap Scan") {
				continue
			}
			if how := plan[min(i+1, len(plan)-1)]; !strings.Contains(how, "Index Cond") || !strings.Contains(how, "ref = ") && !strings.Contains(how, "lot_id = ") && !strings.Contains(how, "backorder_id = ") {
				t.Errorf("BUY-04/S117 %s:\n%s", name, strings.Join(plan, "\n"))
			}
		}
	}
}
