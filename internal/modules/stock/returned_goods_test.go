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
	equal(t, "BUY-04/S115 the lot that somebody chose", chooses(1, 1, 1, 1), "3")
	equal(t, "BUY-04/S115 another lot, and what was said already", chooses(2, 2, 2, 1), "0")
	back(2, UnfilledOf{Unfilled{"sale.sale_line:1", 1, 1}, 99})
	equal(t, "BUY-04/S112 only what came back since", chooses(3, 2, 1, 1), "1")
	equal(t, "BUY-04/S112 sent again, after the others", chooses(1, 1, 1, 1)+" "+chooses(2, 2, 2, 1)+" "+chooses(3, 2, 1, 1), "3 0 1")
}

func TestNoMoreThanTheLotHasLeftOfWhatIsSaidTwice(t *testing.T) {
	for _, c := range []struct {
		moved int32
		want  string
	}{{0, "2"}, {3, "2"}} { // 5 are left. 3 of them have to be moved already, or 2 are left after that
		s, _ := holding(t)
		s.soldOn(t, "2026-03-10", picked(out(1, 1, 9), 99, 9))
		s.stocked(t, in(1, 1, 7, nil))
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
				s.moved(t, owner, 1, 1, sell, hold, c.moved, "x1")
			}
		}
		equal(t, fmt.Sprint("BUY-04/S110 ", c.moved, " were moved"), strings.Join(says, " "), "3 "+c.want)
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
				t.Errorf("BUY-04/S116 %s:\n%s", name, strings.Join(plan, "\n"))
			}
		}
	}
}
