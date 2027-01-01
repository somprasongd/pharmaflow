package stock

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const heldOnPage, movesOfHeld, movesOnPage = 50, 5, 50

// held reads one page of the lots with something that is kept apart.
func (s *Service) held(ctx context.Context, who db.Actor, page *string) (out stockapi.HeldLotPage, err error) {
	after := int64(0)
	if page != nil {
		if after, err = strconv.ParseInt(*page, 10, 64); err != nil || after < 1 {
			return out, problem.Wrong(problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"})
		}
	}
	out.Lots = []stockapi.HeldLot{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		rows, err := stockdb.New(r).ListHeld(ctx, stockdb.ListHeldParams{Shop: who.Shop, After: after, Most: heldOnPage + 1})
		if err != nil {
			return err
		}
		if len(rows) > heldOnPage {
			rows = rows[:heldOnPage]
			out.Next = new(strconv.FormatInt(rows[heldOnPage-1].ID, 10))
		}
		lots, products := []int64{}, []int64{}
		for _, row := range rows {
			lots, products = append(lots, row.ID), append(products, row.ProductID)
		}
		shelf, err := catalog.OnShelf(ctx, r, products)
		if err != nil {
			return err
		}
		moves, err := s.movesOf(ctx, r, lots, nil, movesOfHeld+1, false)
		if err != nil {
			return err
		} else if err := s.explain(ctx, r, moves); err != nil {
			return err
		}
		same, hasMore, err := s.movesOfSame(ctx, r, lots)
		if err != nil {
			return err
		}
		for _, row := range rows {
			product, ok := shelf[row.ProductID]
			if !ok { // a lot that is left out would look as if there were none
				return fmt.Errorf("stock: nobody knows product %d of lot %d", row.ProductID, row.ID)
			}
			its := moves[row.ID]
			out.Lots = append(out.Lots, stockapi.HeldLot{Id: row.ID, ProductId: row.ProductID, TradeName: product.TradeName, StrengthText: product.Strength, BaseUnit: product.BaseUnit, StoragePlace: product.Place,
				LotNo: row.LotNo, ExpiresOn: known(row.Expires), IsExpired: row.IsExpired, Quarantined: row.Quarantined, ToDestroy: row.ToDestroy,
				Moves: its[:min(len(its), movesOfHeld)], HasMoreMoves: len(its) > movesOfHeld, SameLotMoves: same[row.ID], HasMoreSameLotMoves: hasMore[row.ID]})
		}
		return nil
	})
	return out, err
}

// sameHeld is stock.same_held of each of these lots, without those that were held and of which somebody has released what came in their place. Everybody asks here.
func (s *Service) sameHeld(ctx context.Context, r db.Reader, lots []int64) ([]stockdb.SameHeldRow, error) {
	pairs, err := stockdb.New(r).SameHeld(ctx, stockdb.SameHeldParams{Shop: r.Actor().Shop, Lots: lots})
	if err != nil {
		return nil, err
	}
	were := []int64{}
	for _, p := range pairs {
		if !p.IsNow {
			were = append(were, p.Lot)
		}
	}
	released, err := s.releasedLater(ctx, r, were)
	return slices.DeleteFunc(pairs, func(p stockdb.SameHeldRow) bool { return !p.IsNow && released[p.Lot] }), err
}

// movesOfSame gives why the other lots that say the same are kept apart, or were when their receipt was voided: up to movesOfHeld of each, and whether there are more. What customers brought back comes last, as it never stops after a recall. Without any such lot there is nothing.
func (s *Service) movesOfSame(ctx context.Context, r db.Reader, lots []int64) (all map[int64][]stockapi.LotMove, hasMore map[int64]bool, err error) {
	pairs, err := s.sameHeld(ctx, r, lots)
	if err != nil || len(pairs) == 0 {
		return nil, nil, err
	}
	others := []int64{}
	for _, p := range pairs {
		others = append(others, p.Lot)
	}
	slices.Sort(others)
	moves, err := s.movesOf(ctx, r, slices.Compact(others), nil, movesOfHeld+1, true)
	if err != nil {
		return nil, nil, err
	}
	all, hasMore = map[int64][]stockapi.LotMove{}, map[int64]bool{}
	for _, p := range pairs {
		its := moves[p.Lot]
		all[p.Of], hasMore[p.Of] = append(all[p.Of], its[:min(len(its), movesOfHeld)]...), hasMore[p.Of] || len(its) > movesOfHeld
	}
	if err := s.explain(ctx, r, all); err != nil {
		return nil, nil, err
	}
	return all, hasMore, nil
}

// movesOf gives what moved these lots in or out of what is kept apart, by their numbers, the newest first. onlyIn: as HeldMoves says.
func (s *Service) movesOf(ctx context.Context, r db.Reader, lots []int64, before *int64, most int32, onlyIn bool) (map[int64][]stockapi.LotMove, error) {
	rows, err := stockdb.New(r).HeldMoves(ctx, stockdb.HeldMovesParams{Shop: r.Actor().Shop, Lots: lots, Before: before, Most: most, OnlyIn: onlyIn})
	if err != nil {
		return nil, err
	}
	people, lines, all := []int64{}, []int64{}, map[int64][]stockapi.LotMove{}
	for _, row := range rows {
		if line := returnLine(row.Ref); line > 0 {
			lines = append(lines, line)
		}
		if row.CreatedBy != nil {
			people = append(people, *row.CreatedBy)
		}
	}
	names, err := org.NamesHere(ctx, r, people)
	if err != nil {
		return nil, err
	}
	came := map[int64]CustomerReturn{}
	if len(lines) > 0 {
		if came, err = s.returns(ctx, r, lines); err != nil {
			return nil, err
		}
	}
	for _, row := range rows {
		one := stockapi.LotMove{Id: row.ID, At: row.CreatedAt.Time, From: known(row.FromStatus), To: known(row.ToStatus), Qty: row.Qty, Reason: row.Reason, Document: row.Ref}
		if row.CreatedBy != nil {
			one.ByName = known(names[*row.CreatedBy])
		}
		if c, ok := came[returnLine(row.Ref)]; ok {
			one.CustomerReturn = &stockapi.LotMoveReturn{BillId: c.Bill, BillNo: c.BillNo, No: c.No, Condition: c.Condition, Reason: c.Reason, IsReasonUnknown: c.IsReasonUnknown}
		}
		all[row.LotID] = append(all[row.LotID], one)
	}
	return all, nil
}

// returnLine is the number of the line of a return that a movement came with. 0: another document.
func returnLine(ref string) int64 {
	number, is := strings.CutPrefix(ref, "sale.sale_return_line:")
	if !is {
		return 0
	}
	line, _ := strconv.ParseInt(number, 10, 64)
	return line
}

// moves reads one page of that for one lot.
func (s *Service) moves(ctx context.Context, who db.Actor, lot int64, before *int64) (out stockapi.LotMovePage, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		found, err := stockdb.New(r).ProductsOfLots(ctx, stockdb.ProductsOfLotsParams{Shop: who.Shop, Lots: []int64{lot}})
		if err != nil {
			return err
		} else if len(found) == 0 {
			return ErrNoLot
		}
		all, err := s.movesOf(ctx, r, []int64{lot}, before, movesOnPage+1, false)
		if err != nil {
			return err
		}
		out.Moves = append([]stockapi.LotMove{}, all[lot]...)
		if len(out.Moves) > movesOnPage {
			out.Moves = out.Moves[:movesOnPage]
			out.Next = &out.Moves[movesOnPage-1].Id
		}
		return s.explain(ctx, r, map[int64][]stockapi.LotMove{lot: out.Moves})
	})
	return out, err
}
