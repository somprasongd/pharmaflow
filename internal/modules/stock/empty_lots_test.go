package stock

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func (s *Service) emptyPage(t *testing.T, who db.Actor, product int64, before *int64) (ids []int64, page stockapi.EmptyLotPage) {
	t.Helper()
	page, err := s.emptyLots(t.Context(), who, product, before)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range page.Lots {
		if ids = append(ids, l.Id); l.Sellable+l.Quarantined+l.ToDestroy != 0 || l.Cost != nil {
			t.Errorf("STK-05/S43 STK-05/S45 lot %d: %+v", l.Id, l)
		}
	}
	return ids, page
}

func TestEmptyLots(t *testing.T) {
	s, pool := holding(t)
	s.stocked(t, in(1, 1, 10, day(t, pool, 1)), in(2, 1, 10, day(t, pool, 2)), in(3, 1, 5, day(t, pool, 3)), in(4, 1, 5, nil), in(5, 1, 5, nil), in(6, 1, 5, nil), in(7, 2, 5, nil))
	empty := func(who db.Actor, product int64) string {
		ids, _ := s.emptyPage(t, who, product, nil)
		return fmt.Sprint(ids)
	}
	equal(t, "STK-05/S44 none yet", empty(owner, 1), "[]")

	equal(t, "kept apart", s.moved(t, owner, 2, 1, sell, hold, 4, "x1")+s.moved(t, owner, 3, 2, sell, waste, 5, "x2")+s.moved(t, owner, 4, 3, sell, hold, 2, "x3")+s.moved(t, owner, 5, 4, sell, hold, 5, "x4"), "1234")
	s.take(t, owner, out(1, 1, 16))
	equal(t, "STK-05/S43 the first is sold, and of the second some is kept apart", empty(owner, 1), "[1]")
	equal(t, "let go", s.moved(t, druggist, 2, 5, hold, sell, 4, "x5"), "5")
	s.take(t, owner, out(2, 1, 4))
	run(t, pool, "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 3, 'to_destroy', -5, 'destroy', 'stock.made_up:1', 'สมมติ ทำลาย')")
	equal(t, "voided", said(s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		return s.VoidReceived(ctx, tx, []string{"purchase.goods_receipt_line:4"}, "ยกเลิกใบรับ สมมติ")
	})), "<nil>")
	equal(t, "STK-05/S43 sold, let go and sold, destroyed and voided, but not what is only kept apart", empty(owner, 1), "[4 3 2 1]")

	const by = " สมมติ เจ้าของ "
	equal(t, "STK-05/S43 who let it go", told(s.movesPage(t, 2, nil).Moves), "quarantined>sellable 4 สมมติ เภสัชกร x5 stock.lot_move:5; sellable>quarantined 4"+by+"x1 stock.lot_move:1")
	equal(t, "STK-05/S43 destroyed", told(s.movesPage(t, 3, nil).Moves), "to_destroy>? 5 ? สมมติ ทำลาย stock.made_up:1; sellable>to_destroy 5"+by+"x2 stock.lot_move:2")
	equal(t, "STK-05/S43 voided", told(s.movesPage(t, 4, nil).Moves), "quarantined>? 2"+by+"ยกเลิกใบรับ สมมติ purchase.goods_receipt_line:4; sellable>quarantined 2"+by+"x3 stock.lot_move:3")
	before := has(t, pool)
	key := byte(10)
	for lot, want := range map[int64]string{1: "short", 2: "short", 3: "short", 4: "lot_voided"} {
		for _, way := range [][2]stockapi.LotPart{{sell, hold}, {hold, sell}} {
			if got := s.moved(t, druggist, lot, key, way[0], way[1], 1, "x"); !strings.HasPrefix(got, want) {
				t.Errorf("STK-05/S43 lot %d from %s: %s, want %s", lot, way[0], got, want)
			}
			key++
		}
	}
	equal(t, "STK-05/S43 nothing moved", has(t, pool), before)

	// What others have looks like what is not there at all.
	run(t, pool, `drop index org.organization_only_one; insert into org.organization (name) values ('other group'); insert into org.legal_entity (organization_id, name) values (2, 'c'), (1, 'd');
		insert into org.shop (legal_entity_id, name) values (3, 'three'), (1, 'four'); insert into org.staff (organization_id, name) values (2, 'สมมติ คนนอก'); insert into org.staff_shop (shop_id, staff_id, role) values (3, 5, 'owner'), (4, 1, 'owner');
		insert into stock.lot (shop_id, product_id) values (2, 1), (4, 1)`)
	equal(t, "STK-05/S45 another legal entity, another group and another shop of the same one", empty(branch, 1)+empty(db.Actor{Shop: 3, Staff: 5}, 1)+empty(db.Actor{Shop: 4, Staff: 1}, 1)+empty(owner, 99), "[8][][9][]")
	equal(t, "STK-05/S45 theirs is not here, also for who works in both shops", empty(owner, 1)+empty(owner, 2), "[4 3 2 1][]")
	for _, who := range []db.Actor{branch, {Shop: 3, Staff: 5}, {Shop: 4, Staff: 1}} {
		_, err := s.moves(t.Context(), who, 2, nil)
		equal(t, "STK-05/S45 the moves of another shop", said(err), "problem: lot_not_found")
	}
}

func TestEmptyLotPages(t *testing.T) {
	s, pool := holding(t)
	run(t, pool, "insert into stock.lot (shop_id, product_id) select 1, 1 from generate_series(1, 101); insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 60, 'sellable', 1, 'receive', 'purchase.made_up:1')")
	all, sizes := []int64{}, []int{}
	for next, more := (*int64)(nil), true; more && len(sizes) < 9; more = next != nil {
		ids, page := s.emptyPage(t, owner, 1, next)
		next, all, sizes = page.Next, append(all, ids...), append(sizes, len(ids))
	}
	slices.Reverse(all)
	equal(t, "STK-05/S44 each once, the last to come in first", fmt.Sprint(sizes, slices.IsSorted(all), len(slices.Compact(all)), slices.Contains(all, 60)), "[50 50] true 100 false")
}
