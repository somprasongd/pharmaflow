package stock

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func seen[T any](v *T) string {
	if v == nil {
		return "?"
	}
	return fmt.Sprint(*v)
}

func told(all []stockapi.LotMove) string {
	text := []string{}
	for _, m := range all {
		if time.Since(m.At).Abs() > time.Minute {
			text = append(text, fmt.Sprint("at ", m.At))
		}
		one := fmt.Sprint(seen(m.From), ">", seen(m.To), " ", m.Qty, " ", seen(m.ByName), " ", m.Reason, " ", m.Document)
		if c := m.CustomerReturn; c != nil {
			one += fmt.Sprint(" of ", c.BillId, " ", seen(c.BillNo), " ", c.No, " ", c.Condition, " ", seen(c.Reason))
			if c.IsReasonUnknown != nil {
				one += fmt.Sprint(" unknown ", *c.IsReasonUnknown)
			}
		}
		text = append(text, one)
	}
	return strings.Join(text, "; ")
}

func (s *Service) heldPage(t *testing.T, who db.Actor, page *string) stockapi.HeldLotPage {
	t.Helper()
	out, err := s.held(t.Context(), who, page)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func (s *Service) movesPage(t *testing.T, lot int64, before *int64) stockapi.LotMovePage {
	t.Helper()
	out, err := s.moves(t.Context(), owner, lot, before)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestHeldLots(t *testing.T) {
	s, pool := holding(t, in(1, 1, 10, nil), in(2, 2, 5, nil), in(3, 1, 5, nil), in(4, 1, 5, nil))
	asked := [][]int64{}
	s = s.Telling(func(_ context.Context, _ db.Reader, lines []int64) (map[int64]CustomerReturn, error) {
		asked = append(asked, lines)
		return map[int64]CustomerReturn{17: {Bill: 5, BillNo: new("MADE-UP"), No: "RF-1", Condition: "unchecked", Reason: new("typed")},
			19: {Bill: 6, No: "RF-2", Condition: "unchecked", IsReasonUnknown: new(true)}}, nil
	})
	run(t, pool, "update stock.lot set exp_date = '2020-12-31', lot_no = 'MADE-UP-1', unit_cost = 7777777 where id = 1")
	equal(t, "STK-05/S1 nothing yet", fmt.Sprint(len(s.heldPage(t, owner, nil).Lots), len(asked)), "0 0")
	equal(t, "STK-05/S1", s.moved(t, owner, 1, 1, sell, hold, 4, "x1")+s.moved(t, owner, 1, 2, hold, waste, 1, "x2")+s.moved(t, owner, 2, 3, sell, waste, 2, "x3")+
		s.moved(t, owner, 4, 4, sell, hold, 1, "x4")+s.moved(t, druggist, 4, 5, hold, sell, 1, "x5"), "12345")
	back := func(line, lot int64, qty int32) Movement {
		return Movement{Ref: fmt.Sprintf("sale.sale_return_line:%d", line), Type: Return, Lot: lot, To: Quarantined, Qty: qty, Reason: "ลูกค้าคืนสินค้า"}
	}
	equal(t, "STK-05/S3", s.move(t, owner, back(17, 1, 1), back(18, 2, 1)), "<nil>")

	page := s.heldPage(t, owner, nil)
	got := []string{}
	for _, l := range page.Lots {
		got = append(got, fmt.Sprint(l.Id, " ", l.ProductId, " ", l.TradeName, " ", seen(l.StrengthText), " ", l.BaseUnit, " ", seen(l.StoragePlace), " ", seen(l.LotNo), " ", seen(l.ExpiresOn), " ", l.IsExpired, " ", l.Quarantined, " ", l.ToDestroy, " ", l.HasMoreMoves))
	}
	equal(t, "STK-05/S1 the lots", strings.Join(got, ", "), "1 1 Made-up A 1 สมมติ เม็ดสมมติ A-2 MADE-UP-1 2020-12-31 true 4 1 false, 2 2 Made-up B ? ชิ้นสมมติ ? ? ? false 1 2 false")
	if text, _ := json.Marshal(page); strings.Contains(strings.ToLower(string(text)), "cost") || strings.Contains(string(text), "7777777") {
		t.Errorf("STK-05/S1 a cost: %s", text)
	}
	const by = " สมมติ เจ้าของ "
	equal(t, "STK-05/S2 STK-05/S3", told(page.Lots[0].Moves), "?>quarantined 1"+by+"ลูกค้าคืนสินค้า sale.sale_return_line:17 of 5 MADE-UP RF-1 unchecked typed; "+
		"quarantined>to_destroy 1"+by+"x2 stock.lot_move:2; sellable>quarantined 4"+by+"x1 stock.lot_move:1")
	equal(t, "STK-05/S3 a bill that this one may not open", told(page.Lots[1].Moves), "?>quarantined 1"+by+"ลูกค้าคืนสินค้า sale.sale_return_line:18; sellable>to_destroy 2"+by+"x3 stock.lot_move:3")
	equal(t, "STK-05/S3 asked once for all", fmt.Sprint(len(asked), len(asked[0])), "1 2")
	equal(t, "STK-05/S4 nothing is left there", told(s.movesPage(t, 4, nil).Moves), "quarantined>sellable 1 สมมติ เภสัชกร x5 stock.lot_move:5; sellable>quarantined 1"+by+"x4 stock.lot_move:4")
	equal(t, "STK-05/S2 it never moved that way", fmt.Sprintf("%#v", s.movesPage(t, 3, nil).Moves), "[]stockapi.LotMove{}")

	equal(t, "STK-05/S19", said(s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		return s.VoidReceived(ctx, tx, []string{"purchase.goods_receipt_line:2"}, "ยกเลิกใบรับ สมมติ")
	})), "<nil>")
	equal(t, "STK-05/S19 it left", fmt.Sprint(told(s.movesPage(t, 2, nil).Moves[:2]), "; ", len(s.heldPage(t, owner, nil).Lots)),
		"to_destroy>? 1"+by+"ยกเลิกใบรับ สมมติ purchase.goods_receipt_line:2; quarantined>? 1"+by+"ยกเลิกใบรับ สมมติ purchase.goods_receipt_line:2; 2")
	equal(t, "STK-05/S17 of another shop", fmt.Sprint(len(s.heldPage(t, branch, nil).Lots)), "0")
	_, err := s.moves(t.Context(), branch, 1, nil)
	_, none := s.moves(t.Context(), owner, 99, nil)
	equal(t, "STK-05/S17 the moves of another shop", said(err)+said(none), "problem: lot_not_foundproblem: lot_not_found")
	equal(t, "BIL-03/S87 nobody knows why it came back", s.move(t, owner, back(19, 3, 1))+told(s.movesPage(t, 3, nil).Moves), "<nil>?>quarantined 1"+by+"ลูกค้าคืนสินค้า sale.sale_return_line:19 of 6 ? RF-2 unchecked ? unknown true")
}

func TestWhyTheSameLotIsHeldAfterManyReturns(t *testing.T) {
	for returns, want := range map[int]string{4: "true 5 false", 6: "true 5 true"} {
		s, pool := holding(t, in(1, 1, 5, nil), in(2, 1, 5, nil))
		run(t, pool, "update stock.lot set lot_no = 'MADE-UP 1'")
		s = s.Telling(func(context.Context, db.Reader, []int64) (map[int64]CustomerReturn, error) { return nil, nil })
		equal(t, "held", s.moved(t, owner, 1, 1, sell, hold, 1, "x1")+s.moved(t, owner, 2, 2, sell, hold, 5, "ถูกเรียกคืน สมมติ"), "12")
		for n := range returns {
			equal(t, "back", s.move(t, owner, Movement{Ref: fmt.Sprint("sale.sale_return_line:", n+1), Type: Return, Lot: 2, To: Quarantined, Qty: 1, Reason: "x"}), "<nil>")
		}
		l := s.heldPage(t, owner, nil).Lots[0]
		equal(t, fmt.Sprint("BUY-04/S118 after returns: ", returns), fmt.Sprint(strings.HasPrefix(told(l.SameLotMoves), "sellable>quarantined 5 สมมติ เจ้าของ ถูกเรียกคืน"), " ", len(l.SameLotMoves), " ", l.HasMoreSameLotMoves), want)
	}
}

func TestHeldPages(t *testing.T) {
	s, pool := holding(t)
	run(t, pool, `insert into stock.lot (shop_id, product_id) select 1, 1 from generate_series(1, 101);
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) select 1, id, 'quarantined', 1, 'return', 'sale.made_up:' || id, 'x' from stock.lot;
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) select 1, 7, 'quarantined', 1, 'return', 'sale.other:' || n, n::text from generate_series(1, 100) n`)
	sizes, lots := []int{}, []int64{}
	for next, more := (*string)(nil), true; more && len(sizes) < 9; more = next != nil {
		page := s.heldPage(t, owner, next)
		for _, l := range page.Lots {
			if lots = append(lots, l.Id); l.HasMoreMoves != (l.Id == 7) || l.Id == 7 && len(l.Moves) != movesOfHeld {
				t.Errorf("STK-05/S4 lot %d has %d moves, and more: %t", l.Id, len(l.Moves), l.HasMoreMoves)
			}
		}
		next, sizes = page.Next, append(sizes, len(page.Lots))
	}
	equal(t, "STK-05/S4", fmt.Sprint(sizes, slices.IsSorted(lots), len(slices.Compact(lots))), "[50 50 1] true 101")
	moves, sizes := []int64{}, []int{}
	for next, more := (*int64)(nil), true; more && len(sizes) < 9; more = next != nil {
		page := s.movesPage(t, 7, next)
		for _, m := range page.Moves {
			moves = append(moves, -m.Id)
		}
		next, sizes = page.Next, append(sizes, len(page.Moves))
	}
	equal(t, "STK-05/S4 of one lot", fmt.Sprint(sizes, slices.IsSorted(moves), len(slices.Compact(moves))), "[50 50 1] true 101")
	for _, wrong := range []string{"", "x", "0", "-1"} {
		_, err := s.held(t.Context(), owner, &wrong)
		equal(t, "STK-05/S4 no such page "+wrong, said(err), "problem: invalid")
	}
}

func TestMoveAskedByAnother(t *testing.T) {
	s, pool := holding(t, in(1, 1, 10, nil))
	asks := func(key byte) string {
		_, err := s.moveLot(t.Context(), druggist, 1, [16]byte{key}, stockapi.LotMoveRequest{StaffId: owner.Staff, From: sell, To: hold, Qty: 2, Reason: "x1"})
		return said(err)
	}
	equal(t, "STK-05/S18 nothing was recorded", asks(1)+has(t, pool), "problem: asked_before1 sellable 10")
	equal(t, "STK-05/S18 it was", s.moved(t, owner, 1, 1, sell, hold, 2, "x1")+asks(1)+has(t, pool), "1<nil>1 sellable 8, 1 quarantined 2")
	equal(t, "STK-05/S18 who", rows(t, pool, "select created_by::text from stock.lot_move"), "1")
}
