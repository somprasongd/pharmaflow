package stock

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const notThis = stockapi.LotUnfitUndoneByHand

// mistaken is a stock with people, bills and receipts, for which back is what customers brought back.
func mistaken(t *testing.T) (s *Service, pool *pgxpool.Pool, back map[TookFrom]int32) {
	t.Helper()
	s, pool = holding(t)
	back = map[TookFrom]int32{}
	return s.Undoing(func(context.Context, db.Reader, []string, []int64) (map[TookFrom]int32, error) {
		all := map[TookFrom]int32{}
		for of, n := range back {
			all[of] = n
		}
		return all, nil
	}).Naming(func(context.Context, db.Reader, []string) (map[string]Bill, error) {
		return map[string]Bill{"sale.sale_line:1": {ID: 7, No: new("MADE-UP 7")}}, nil
	}).Numbering(func(_ context.Context, _ db.Reader, lines []int64) (map[int64]CameWith, error) {
		all := map[int64]CameWith{}
		for _, line := range lines {
			all[line] = CameWith{ID: line * 10, No: new(fmt.Sprint("RC-", line))}
		}
		return all, nil
	}), pool, back
}

// undoes is where it went, or the refusal with how it is now, for who saw where it would go.
func (s *Service) undoes(t *testing.T, who db.Actor, key byte, fill int64, qty int32, reason string) string {
	t.Helper()
	to := sell
	if page, err := s.fills(t.Context(), who, stockapi.ListBackorderFillsParams{Before: new(fill + 1)}, false); err == nil && len(page.Fills) > 0 {
		to = page.Fills[0].UndoesTo
	}
	return s.asksToUndo(t, who, key, fill, stockapi.BackorderUndoRequest{StaffId: who.Staff, Qty: qty, To: to, Reason: reason})
}

func (s *Service) asksToUndo(t *testing.T, who db.Actor, key byte, fill int64, in stockapi.BackorderUndoRequest) string {
	t.Helper()
	out, err := s.undoFill(t.Context(), who, fill, [16]byte{key}, in)
	if no, is := errors.AsType[*notFilled](err); is {
		if no.Available != nil {
			return fmt.Sprint(no.Code, " ", *no.Available)
		}
		return no.Code
	} else if p, is := errors.AsType[*problem.Problem](err); is {
		return p.Code
	} else if err != nil {
		return said(err)
	}
	return string(out.To)
}

// filledPage tells each as "id, lot, quantity, who or which receipt filled it, what can be undone and to where, what was".
func (s *Service) filledPage(t *testing.T, who db.Actor, p stockapi.ListBackorderFillsParams, seesWhy bool) (string, stockapi.BackorderFillPage) {
	t.Helper()
	page, err := s.fills(t.Context(), who, p, seesWhy)
	if err != nil {
		t.Fatal(err)
	}
	all := []string{}
	for _, f := range page.Fills {
		text := fmt.Sprint(f.Id, " ", orNone(f.LotNo), " ", f.Qty, " ", orNone(f.ByName))
		if f.Receipt != nil {
			text += fmt.Sprint(" ", f.Receipt.ReceiptId, " ", *f.Receipt.ReceiptNo)
		}
		text += fmt.Sprint(" ", f.CanUndo, " ", f.UndoesTo)
		if u := f.Undone; u != nil {
			text += fmt.Sprint(" undone ", u.Qty, " ", u.IsByHand, " ", orNone(u.ByName), " ", orNone(u.Reason))
		}
		all = append(all, text)
	}
	return strings.Join(all, ", "), page
}

const fillIDs = "select m.id::text from stock.stock_movement m where m.backorder_id is not null and m.type = 'sale' order by m.id"

// Line 1 sold 5 before its lot came in, and customers may have brought some of that back.
func TestUndoAFill(t *testing.T) {
	for _, way := range []string{"program", "person", "receipt"} {
		for _, came := range []int32{0, 2, 5} {
			for _, lot := range []string{"for sale", "nothing left", "expired", "held", "some held", "voided"} {
				what := fmt.Sprintf("%s, came back %d, %s", way, came, lot)
				s, pool, back := mistaken(t)
				s.soldOn(t, "2026-03-10", out(1, 1, 5))
				of := on(in(1, 1, 8, new("2099-01-01")), "2026-03-10")
				if lot == "nothing left" {
					of.Qty = 5
				}
				by := "stock.backorder_fill:1"
				switch way {
				case "program":
					by = "purchase.goods_receipt_line:1"
					s.comes(t, of)
				case "person":
					s.stocked(t, of)
					equal(t, what, s.chooses(t, helper, 9, 1, 1, 5), "1")
				case "receipt":
					s.stocked(t, on(of, "2026-03-11"))
					equal(t, what, s.fillsLate(t, helper, 9, helper.Staff, Came{[]int64{1}, []int64{1}}), "1 closed, 0 partly, 0 open")
				}
				if came > 0 {
					s.brings(t, back, 1, 1, 1, Sellable, came)
				}
				to, left := "sellable", of.Qty-5+came
				switch lot {
				case "expired":
					run(t, pool, "update stock.lot set exp_date = '2026-03-12'")
					to = "quarantined"
				case "held":
					s.moved(t, owner, 1, 1, sell, hold, left-1, "x1")
					s.moved(t, owner, 1, 2, sell, waste, 1, "x1")
					to = "quarantined"
				case "some held":
					s.moved(t, owner, 1, 1, sell, hold, 1, "x1")
				case "voided":
					s.voids(t, 1)
				}
				id := int64(0)
				if _, err := fmt.Sscan(rows(t, pool, fillIDs), &id); err != nil {
					t.Fatal(err)
				}
				was, can := rows(t, pool, waits)+"|"+moves(t, pool), 5-came
				if lot == "voided" {
					can = 0
				}
				row, page := s.filledPage(t, helper, stockapi.ListBackorderFillsParams{}, false)
				if got := page.Fills[0]; got.CanUndo != can || can > 0 && string(got.UndoesTo) != to || (got.Receipt != nil) != (way == "program") || (got.Undone != nil) != (lot == "voided" && came < 5) {
					t.Errorf("BUY-04/S65 BUY-04/S67 BUY-04/S68 %s: %s", what, row)
				}
				equal(t, "BUY-04/S67 not what can be undone: "+what, s.undoes(t, owner, 1, id, can+1, "x1"), fmt.Sprint("undo_other ", can))
				equal(t, "BUY-04/S67 nothing changed: "+what, rows(t, pool, waits)+"|"+moves(t, pool), was)
				if can == 0 {
					continue
				}
				has(t, pool)
				before := rows(t, pool, "select coalesce(sum(qty), 0)::text from stock.stock_balance where status = '"+to+"'")
				equal(t, "BUY-04/S66 BUY-04/S68 "+what, s.undoes(t, owner, 7, id, can, " ผิดล็อต สมมติ "), to)
				has(t, pool)
				equal(t, "BUY-04/S66 BUY-04/S68 back in the lot, and it waits again: "+what, rows(t, pool, "select (sum(qty) - "+before+")::text from stock.stock_balance where status = '"+to+"'")+"|"+rows(t, pool, waits), fmt.Sprintf("%d|1 %d", can, can))
				equal(t, "BUY-04/S66 who, and why: "+what, rows(t, pool, "select concat_ws(' ', fill_id = "+fmt.Sprint(id)+", qty, to_status, reason, created_by) from stock.backorder_undo")+"|"+rows(t, pool, undone), fmt.Sprintf("t %d %s ผิดล็อต สมมติ 1|sale.sale_line:1 1 sellable %d 1 %s มีคนถอนการปิดค้าง 1", can, to, can, by))
				if to == "quarantined" {
					equal(t, "BUY-04/S68 what the page of it says: "+what, told(s.heldPage(t, owner, nil).Lots[0].Moves[:1]), fmt.Sprintf("sellable>quarantined %d สมมติ เจ้าของ ผิดล็อต สมมติ stock.lot_move:%s", can, rows(t, pool, "select max(id)::text from stock.lot_move")))
				}
				n := moves(t, pool)
				equal(t, "BUY-04/S69 again: "+what, s.undoes(t, owner, 7, id, can, "ผิดล็อต สมมติ")+"|"+s.undoes(t, owner, 8, id, can, "x1"), to+"|undo_other 0")
				equal(t, "BUY-04/S69 once: "+what, moves(t, pool), n)
				equal(t, "BUY-04/S81 then the receipt is voided: "+what, s.voids(t, 1)+"|"+has(t, pool)+"|"+rows(t, pool, waits), fmt.Sprintf("[] 0|<nil> 0||1 %d", can))
			}
		}
	}
}

func TestUndoRefuses(t *testing.T) {
	s, pool, _ := mistaken(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 3), out(2, 2, 2))
	s.comes(t, on(in(1, 1, 9, nil), "2026-03-01"), on(in(2, 2, 9, nil), "2026-03-01"))
	was := moves(t, pool)
	id := [2]int64{}
	if _, err := fmt.Sscanf(rows(t, pool, fillIDs), "%d, %d", &id[0], &id[1]); err != nil {
		t.Fatal(err)
	}
	received := id[0] - 1 // a movement that filled nothing
	for what, got := range map[string][2]string{
		"BUY-04/S66 no reason":                    {s.undoes(t, owner, 1, id[0], 3, " - "), "invalid"},
		"BUY-04/S66 too long":                     {s.undoes(t, owner, 1, id[0], 3, strings.Repeat("ก", 201)), "invalid"},
		"BUY-04/S82 may not":                      {s.undoes(t, helper, 1, id[0], 3, "x1"), "forbidden"},
		"BUY-04/S82 of another shop":              {s.undoes(t, branch, 1, id[0], 3, "x1"), "backorder_fill_not_found"},
		"BUY-04/S82 what filled nothing":          {s.undoes(t, owner, 1, received, 3, "x1"), "backorder_fill_not_found"},
		"BUY-04/S69 of who worked here before":    {s.asksToUndo(t, owner, 1, id[0], stockapi.BackorderUndoRequest{StaffId: 3, Qty: 3, To: sell, Reason: "x1"}), "asked_before"},
		"BUY-04/S67 fewer than there are to undo": {s.undoes(t, owner, 1, id[0], 2, "x1"), "undo_other 3"},
	} {
		equal(t, what, got[0], got[1])
	}
	equal(t, "nothing changed", moves(t, pool)+rows(t, pool, "select reason from stock.backorder_undo"), was)
	run(t, pool, "create function stock.fails() returns trigger language plpgsql as 'begin raise ''made up''; end'; create trigger fails before insert on stock.stock_movement for each row when (new.type = 'void') execute function stock.fails()")
	s.undoes(t, owner, 1, id[0], 3, "x1")
	equal(t, "BUY-04/S66 it fails half way", moves(t, pool)+rows(t, pool, "select reason from stock.backorder_undo")+"|"+rows(t, pool, waits), was+"|")
	run(t, pool, "drop trigger fails on stock.stock_movement")
	equal(t, "BUY-04/S69 the key of another", s.undoes(t, owner, 1, id[0], 3, "x1")+"|"+s.undoes(t, owner, 1, id[1], 3, "x1")+"|"+s.undoes(t, owner, 1, id[0], 2, "x1")+"|"+s.undoes(t, owner, 1, id[0], 3, "x2"), "sellable|request_reused|request_reused|request_reused")
	for sql, want := range map[string]string{"update stock.backorder_undo set qty = 1": "42501 ", "delete from stock.backorder_undo": "42501 "} {
		if got := said(s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, sql); return err })); !strings.HasPrefix(got, want) {
			t.Errorf("BUY-04/S66 %s: %s", sql, got)
		}
	}
}

func TestNotFilledAgainByItself(t *testing.T) {
	s, pool, _ := mistaken(t)
	lot := func(ref int, no *string, expires, day string) Receipt {
		r := on(in(ref, 1, 9, new(expires)), day)
		r.LotNo = no
		return r
	}
	s.soldOn(t, "2026-03-10", out(1, 1, 3))
	s.comes(t, lot(1, new("Made-up 1"), "2099-01-01", "2026-03-01"))
	first := int64(0)
	_, _ = fmt.Sscan(rows(t, pool, fillIDs), &first)
	equal(t, "undone", s.undoes(t, owner, 1, first, 3, "x1"), "sellable")
	got, _ := s.listed(t, owner, stockapi.ListBackordersParams{Why: new(stockapi.BackorderWhyUndoneByHand)})
	equal(t, "BUY-04/S80 what the list says", got+"|"+s.toChoose(t, owner, 1), "1 undone_by_hand 3|1 undone_by_hand 3, 1 Made-up 1 2099-01-01 false 2026-03-01 9 [undone_by_hand]")
	s.comes(t, lot(2, new("made-UP1"), "2099-01-01", "2026-03-01"))
	s.comes(t, lot(3, new("MADE-UP 1"), "2099-01-01", "2026-03-11"))
	equal(t, "BUY-04/S80 BUY-04/S87 one that says the same, and the button of the receipt", rows(t, pool, waits)+"|"+s.toFill(t, Came{[]int64{1}, []int64{3}})+"|"+s.fillsLate(t, owner, 2, 1, Came{[]int64{1}, []int64{3}}), "1 3|0 lines, 0 partly, 0 later|problem: nothing_to_fill")
	equal(t, "BUY-04/S80 a person may, who has read it", s.chooses(t, owner, 3, 1, 1, 1)+"|"+s.chooses(t, owner, 4, 1, 1, 1, notThis), "unfit_other [undone_by_hand]|1")
	_, _ = fmt.Sscan(strings.Split(rows(t, pool, fillIDs), ", ")[1], &first)
	equal(t, "BUY-04/S69 that was undone too, and is sent again", s.chooses(t, owner, 4, 1, 1, 1, notThis)+"|"+s.undoes(t, owner, 5, first, 1, "x1")+"|"+s.chooses(t, owner, 4, 1, 1, 1, notThis)+"|"+rows(t, pool, waits), "1|sellable|fill_undone 3|1 3")
	s.comes(t, lot(4, new("Made-up 1"), "2099-01-02", "2026-03-01"))
	equal(t, "BUY-04/S80 another one fills the rest", rows(t, pool, waits)+"|"+rows(t, pool, "select concat_ws(' ', lot_id, qty_delta) from stock.stock_movement where type = 'sale' order by id offset 2"), "|4 -3")
}

// The same lot may have come with two receipts, and then it is another row of the same goods.
func TestUndoWhenTheSameLotIsHeld(t *testing.T) {
	const day = "2099-01-01"
	lot := func(ref int, product int64, qty int32, no, expires string) Receipt {
		r := on(in(ref, product, qty, known(expires)), "2026-03-01")
		r.LotNo = known(no)
		return r
	}
	seen := func(to *stockapi.LotPart, because *stockapi.UndoHeldWhy) string {
		text := string(*to)
		if because != nil {
			text += " " + string(*because)
		}
		return text
	}
	for what, c := range map[string]struct {
		one, two Receipt // what filled it, and one of which some is taken out
		part     stockapi.LotPart
		qty      int32
		want     string
	}{
		"kept apart":                        {lot(1, 1, 3, "Made-up 1", day), lot(2, 1, 4, "made-UP1", day), hold, 4, "quarantined same_lot_held"},
		"waits to be destroyed":             {lot(1, 1, 3, "Made-up 1", day), lot(2, 1, 4, "Made-up 1", day), waste, 4, "quarantined same_lot_held"},
		"some of this one can be sold":      {lot(1, 1, 5, "Made-up 1", day), lot(2, 1, 4, "Made-up 1", day), hold, 4, "quarantined same_lot_held"},
		"nobody knows the day of either":    {lot(1, 1, 3, "Made-up 1", ""), lot(2, 1, 4, "Made-up 1", ""), hold, 4, "quarantined same_lot_held"},
		"this one is over":                  {lot(1, 1, 3, "Made-up 1", "2026-03-20"), lot(2, 1, 4, "Made-up 1", "2026-03-20"), hold, 4, "quarantined lot_expired"},
		"some of that can be sold":          {lot(1, 1, 3, "Made-up 1", day), lot(2, 1, 4, "Made-up 1", day), hold, 3, "sellable"},
		"another day":                       {lot(1, 1, 3, "Made-up 1", day), lot(2, 1, 4, "Made-up 1", "2099-01-02"), hold, 4, "sellable"},
		"nobody knows the day of that":      {lot(1, 1, 3, "Made-up 1", day), lot(2, 1, 4, "Made-up 1", ""), hold, 4, "sellable"},
		"another number":                    {lot(1, 1, 3, "Made-up 1", day), lot(2, 1, 4, "Made-up 2", day), hold, 4, "sellable"},
		"nobody knows the number of either": {lot(1, 1, 3, "", day), lot(2, 1, 4, "", day), hold, 4, "sellable"},
		"of another product":                {lot(1, 1, 3, "Made-up 1", day), lot(2, 2, 4, "Made-up 1", day), hold, 4, "sellable"},
	} {
		s, pool, _ := mistaken(t)
		s.soldOn(t, "2026-03-10", out(1, 1, 3))
		s.comes(t, c.one)
		s.stocked(t, c.two)
		equal(t, what, s.moved(t, owner, 2, 1, sell, c.part, c.qty, "x1"), "1")
		_, page := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{}, false)
		f := page.Fills[0]
		equal(t, "BUY-04/S89 before the press: "+what, seen(&f.UndoesTo, f.HeldBecause), c.want)
		to, was := f.UndoesTo, moves(t, pool)
		ask := stockapi.BackorderUndoRequest{StaffId: owner.Staff, Qty: 3, To: hold, Reason: "x1"}
		if to == hold {
			ask.To = sell
		}
		_, err := s.undoFill(t.Context(), owner, f.Id, [16]byte{2}, ask)
		if no, is := errors.AsType[*notFilled](err); !is || fmt.Sprint(no.Code, " ", *no.Available, " ", seen(no.UndoesTo, no.HeldBecause)) != "undo_other 3 "+c.want || moves(t, pool) != was {
			t.Errorf("BUY-04/S90 somebody saw %s: %s: %v", ask.To, what, err)
		}
		ask.To = to
		equal(t, "BUY-04/S89 BUY-04/S90 as it is: "+what, s.asksToUndo(t, owner, 2, f.Id, ask)+"|"+rows(t, pool, "select to_status from stock.backorder_undo")+"|"+rows(t, pool, "select status from stock.stock_movement where lot_id = 1 order by id desc limit 1"), string(to+"|"+to+"|"+to))
		has(t, pool)
		equal(t, "BUY-04/S90 the same key, as if it went elsewhere: "+what, s.asksToUndo(t, owner, 2, f.Id, stockapi.BackorderUndoRequest{StaffId: owner.Staff, Qty: 3, To: waste, Reason: "x1"}), "request_reused")
	}
}

// The receipt of the other lot was voided, so nothing of it is here to tell.
func TestUndoWhenTheSameLotWasHeld(t *testing.T) {
	lot := func(ref int, qty int32, no string) Receipt {
		r := on(in(ref, 1, qty, new("2099-01-01")), "2026-03-01")
		r.LotNo = &no
		return r
	}
	const was = "quarantined same_lot_was_held"
	for what, c := range map[string]struct {
		no         string
		held       int32
		part       stockapi.LotPart
		then, want string
	}{
		"kept apart":                            {"made-UP1", 4, hold, "void", was},
		"waited to be destroyed":                {"Made-up 1", 4, waste, "void", was},
		"some of it could be sold":              {"Made-up 1", 3, hold, "void", "sellable"},
		"what was not kept apart had been sold": {"Made-up 1", 3, hold, "sell void", was},
		"released before":                       {"Made-up 1", 4, hold, "release void", "sellable"},
		"apart in the one in its place too":     {"Made-up 1", 4, hold, "void correct", "quarantined same_lot_held"},
		"and released there":                    {"Made-up 1", 4, hold, "void correct release", "sellable"},
		"or what was of two lots":               {"Made-up 1", 4, hold, "void correct2 release", was},
		"another one was released":              {"Made-up 1", 4, hold, "void other", was},
		"another number":                        {"Made-up 2", 4, hold, "void", "sellable"},
		"and another is now":                    {"Made-up 1", 4, hold, "void again", "quarantined same_lot_held"},
	} {
		s, pool, _ := mistaken(t)
		from := map[Place]Source{{3, Quarantined}: {map[bool][]int64{false: {2}, true: {2, 1}}[strings.Contains(c.then, "correct2")], true}} // what "correct" does
		s = s.Tracing(func(context.Context, db.Reader, []int64) (map[Place]Source, error) { return from, nil })
		first, left := int64(0), int32(2)
		s.soldOn(t, "2026-03-10", out(1, 1, 3))
		if strings.HasPrefix(c.then, "sell") {
			s.soldOn(t, "2026-03-10", out(2, 1, 1))
			left = 0
		}
		s.comes(t, lot(1, 3+left, "Made-up 1"))
		s.stocked(t, lot(2, 4, c.no))
		moves := func(who db.Actor, lot int64, key byte, from, to stockapi.LotPart, qty int32, why string) {
			if got := s.moved(t, who, lot, key, from, to, qty, why); strings.Trim(got, "0123456789") != "" {
				t.Fatalf("%s: %s", what, got)
			}
		}
		moves(owner, 2, 1, sell, c.part, c.held, "ถูกเรียกคืน สมมติ")
		for key, step := range strings.Fields(c.then) {
			key := byte(10 + key)
			switch step {
			case "void":
				s.voids(t, 2)
			case "sell":
				equal(t, what, s.chooses(t, owner, key, 2, 2, 1), "1")
			case "release":
				of := int64(2)
				if strings.HasPrefix(c.then, "void") {
					of = 3
				}
				moves(druggist, of, key, hold, sell, 1, "ตรวจแล้ว สมมติ")
			case "correct", "correct2": // in place of this lot, or also of another one
				goods := []Receipt{lot(3, 4, c.no)}
				if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
					lots, err := s.Receive(ctx, tx, goods)
					if err != nil {
						return err
					}
					return s.KeepApart(ctx, tx, goods, lots, []Apart{{0, Quarantined, 4}}, "แก้ใบรับ สมมติ")
				}); err != nil {
					t.Fatal(what, err)
				}
			case "other", "again":
				s.stocked(t, lot(3, 4, c.no))
				moves(owner, 3, key, sell, hold, 4, "กล่องบุบ สมมติ")
				if step == "other" {
					moves(druggist, 3, key+50, hold, sell, 4, "ตรวจแล้ว สมมติ")
				}
			}
		}
		_, _ = fmt.Sscan(rows(t, pool, fillIDs), &first)
		page, err := s.fills(t.Context(), owner, stockapi.ListBackorderFillsParams{Before: new(first + 1)}, false)
		if err != nil {
			t.Fatal(err)
		}
		f := page.Fills[0]
		got := string(f.UndoesTo)
		if f.HeldBecause != nil {
			got += " " + string(*f.HeldBecause)
		}
		equal(t, "BUY-04/S114 before the press: "+what, got, c.want)
		equal(t, "BUY-04/S114 "+what, s.asksToUndo(t, owner, 99, f.Id, stockapi.BackorderUndoRequest{StaffId: owner.Staff, Qty: 3, To: f.UndoesTo, Reason: "x1"}), string(f.UndoesTo))
		has(t, pool)
		said := ""
		for _, l := range s.heldPage(t, owner, nil).Lots {
			if l.Id == 1 {
				said = told(l.SameLotMoves)
			}
		}
		if isTold := strings.Contains(said, "ถูกเรียกคืน สมมติ") || strings.Contains(said, "กล่องบุบ สมมติ"); isTold != (f.UndoesTo == hold) {
			t.Errorf("BUY-04/S115 why the other one was: %s: %q", what, said)
		}
	}
}

func TestOnlyOnePlaceAsksForTheSameLot(t *testing.T) {
	sql, _ := os.ReadFile("internal/stockdb/queries.sql")
	here, asks := os.DirFS("."), 0
	files, _ := fs.Glob(here, "*.go")
	for _, name := range files {
		if text, _ := fs.ReadFile(here, name); !strings.HasSuffix(name, "_test.go") {
			asks += strings.Count(string(text), ".SameHeld(")
		}
	}
	equal(t, "BUY-04/S118 queries, and who uses them: stock.same_held does not know of what was released since", fmt.Sprint(strings.Count(string(sql), "stock.same_held("), asks), "1 1")
}

func TestUndoneLotsWithoutANumber(t *testing.T) {
	for _, expires := range []*string{nil, new("2099-01-01")} {
		s, pool, _ := mistaken(t)
		s.soldOn(t, "2026-03-10", out(1, 1, 3))
		s.comes(t, on(in(1, 1, 3, expires), "2026-03-01"))
		id := int64(0)
		_, _ = fmt.Sscan(rows(t, pool, fillIDs), &id)
		equal(t, "undone", s.undoes(t, owner, 1, id, 3, "x1"), "sellable")
		got, _ := s.listed(t, owner, stockapi.ListBackordersParams{})
		equal(t, "BUY-04/S91 this very lot", got, "1 undone_by_hand 3")
		s.comes(t, on(in(2, 1, 2, expires), "2026-03-01"))
		equal(t, "BUY-04/S91 another one without a number", rows(t, pool, waits)+"|"+rows(t, pool, "select concat_ws(' ', lot_id, qty_delta) from stock.stock_movement where type = 'sale' order by id desc limit 1"), "1 1|2 -2")
	}
}

func TestUndoOfWhatWasMerged(t *testing.T) {
	s, pool, _ := mistaken(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 3))
	s.comes(t, on(in(1, 1, 3, nil), "2026-03-01"))
	_, page := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{}, false)
	run(t, pool, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 1, 2, 2, 1, 1)")
	_, now := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{}, false)
	equal(t, "BUY-04/S92 before the press", fmt.Sprint(page.Fills[0].IsMerged, now.Fills[0].IsMerged), "false true")
	got := s.undoes(t, owner, 1, now.Fills[0].Id, 3, "x1")
	list, _ := s.listed(t, owner, stockapi.ListBackordersParams{})
	equal(t, "BUY-04/S92 it waits, and no lot can be chosen", got+"|"+list, "sellable|1 merged 3")
}

// What customers brought back stays with what was undone, whatever fills the line from the same lot later.
func TestUndoAfterAReturn(t *testing.T) {
	s, pool, back := mistaken(t)
	first := int64(0)
	s.soldOn(t, "2026-03-10", out(1, 1, 5), out(2, 2, 9))
	s.stocked(t, on(in(1, 1, 9, nil), "2026-03-01"), on(in(2, 2, 9, nil), "2026-03-01"))
	for key := range byte(8) {
		s.chooses(t, owner, 20+key, 2, 2, 1)
	}
	equal(t, "the ninth, and later the tenth", s.chooses(t, owner, 1, 1, 1, 5), "9")
	s.brings(t, back, 1, 1, 1, Sellable, 1)
	ids := strings.Split(rows(t, pool, fillIDs), ", ")
	_, _ = fmt.Sscan(ids[8], &first)
	equal(t, "BUY-04/S67 some came back", s.undoes(t, owner, 2, first, 4, "x1")+"|"+s.chooses(t, owner, 3, 1, 1, 2, notThis), "sellable|10")
	got, _ := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{}, true)
	equal(t, "BUY-04/S67 what each can undo now", strings.Join(strings.Fields(strings.Join(strings.Split(got, ", ")[:2], ", "))[1:], " "), "- 2 สมมติ เจ้าของ 2 sellable, "+ids[8]+" - 5 สมมติ เจ้าของ 0 sellable undone 4 true สมมติ เจ้าของ x1")
	equal(t, "BUY-04/S81 and then the receipt is voided", s.voids(t, 1)+"|"+rows(t, pool, waits), "[] 1|<nil> 1|1 4, 2 1")
}

func TestUndoAtOnce(t *testing.T) {
	s, pool, back := mistaken(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 3), out(2, 1, 3), out(3, 1, 3), out(4, 1, 3))
	s.comes(t, on(in(1, 1, 12, nil), "2026-03-01"))
	ids := [4]int64{}
	if _, err := fmt.Sscanf(rows(t, pool, fillIDs), "%d, %d, %d, %d", &ids[0], &ids[1], &ids[2], &ids[3]); err != nil {
		t.Fatal(err)
	}
	undo := func(key byte, n int) func() string {
		return func() string { return s.undoes(t, owner, key, ids[n], 3, "x1") }
	}
	equal(t, "BUY-04/S69 two people", s.atOnce(t, pool, undo(1, 0), undo(2, 0)), "sellable|undo_other 0")
	equal(t, "BUY-04/S69 the same twice", s.atOnce(t, pool, undo(3, 1), undo(3, 1)), "sellable|sellable")
	sell := func() string { return s.take(t, owner, out(9, 1, 7)) }
	equal(t, "BUY-04/S69 with a sale", s.atOnce(t, pool, undo(4, 2), sell)+"|"+has(t, pool), "sellable|[{sale.sale_line:9 1 7}]|1 sellable 2")
	s.brings(t, back, 1, 9, 1, Sellable, 7)
	equal(t, "BUY-04/S69 with who voids the receipt", s.atOnce(t, pool, func() string { return s.voids(t, 1) }, undo(5, 3))+"|"+has(t, pool)+"|"+rows(t, pool, waits), "[] 1|<nil> 1|undo_other 0||1 3, 2 3, 3 3, 4 3")

	s, pool, _ = mistaken(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 3))
	s.comes(t, on(in(1, 1, 3, nil), "2026-03-01"))
	_, _ = fmt.Sscan(rows(t, pool, fillIDs), &ids[0])
	equal(t, "BUY-04/S69 with goods that come in", s.atOnce(t, pool, undo(1, 0), func() string { s.comes(t, on(in(2, 1, 4, new("2099-01-01")), "2026-03-01")); return "in" })+"|"+has(t, pool)+"|"+rows(t, pool, waits), "sellable|in|1 sellable 3, 2 sellable 1|")
}

func TestFilledPages(t *testing.T) {
	s, _, _ := mistaken(t)
	lot := on(in(1, 1, 99, new("2099-01-01")), "2026-03-01")
	lot.LotNo = new("MADE-UP 1")
	s.soldOn(t, "2026-03-10", out(1, 1, 1))
	s.comes(t, lot, on(in(2, 2, 9, nil), "2026-03-01"))
	got, page := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{}, true)
	f := page.Fills[0]
	equal(t, "BUY-04/S65 what it says", strings.Join(strings.Fields(got)[1:], " ")+fmt.Sprint("|", f.ProductId, f.TradeName, " ", f.BaseUnit, " ", *f.ExpiresOn, " ", f.IsExpired, " ", f.SoldAt.UTC().Format("2006-01-02"), " ", f.FilledAt.After(f.SoldAt), " ", f.Bill.BillId, *f.Bill.BillNo), "MADE-UP 1 1 - 10 RC-1 1 sellable|1Made-up A เม็ดสมมติ 2099-01-01 false 2026-03-09 true 7MADE-UP 7")
	for i := range 51 {
		s.soldOn(t, "2026-03-10", picked(out(10+i, 1, 1), 99, 1))
		s.chooses(t, owner, byte(10+i), int64(2+i), 1, 1, otherLot)
	}
	_, page = s.filledPage(t, owner, stockapi.ListBackorderFillsParams{}, true)
	equal(t, "BUY-04/S65 BUY-04/S35 the last first, and a bill that they may not open", fmt.Sprint(len(page.Fills), " ", *page.Fills[0].ByName, " ", page.Fills[0].Bill == nil, " ", *page.Next == page.Fills[49].Id), "50 สมมติ เจ้าของ true true")
	s.soldOn(t, "2026-03-10", picked(out(99, 2, 1), 98, 1))
	s.chooses(t, owner, 99, 53, 2, 1, otherLot)
	_, rest := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{Before: page.Next}, true)
	equal(t, "BUY-04/S65 the next page, when something was filled since", fmt.Sprint(len(rest.Fills), " ", rest.Next == nil, " ", rest.Fills[1].Id == f.Id), "2 true true")
	count := func(q string, who db.Actor) int {
		_, found := s.filledPage(t, who, stockapi.ListBackorderFillsParams{Q: &q}, false)
		return len(found.Fills)
	}
	equal(t, "BUY-04/S65 BUY-04/S82 by name, and another shop", fmt.Sprint(count("MADE b", owner), count("x", owner), count("", branch)), "1 0 0")
	s.undoes(t, owner, 100, f.Id, 1, "x1")
	equal(t, "BUY-04/S65 why, only for who may adjust stock", s.lastUndone(t, f.Id, true)+"|"+s.lastUndone(t, f.Id, false), "true สมมติ เจ้าของ x1|true สมมติ เจ้าของ -")
	s.voids(t, 1)
	equal(t, "BUY-04/S65 the receipt was voided", s.lastUndone(t, page.Fills[49].Id, true), "false สมมติ เจ้าของ -")
}

func (s *Service) lastUndone(t *testing.T, fill int64, seesWhy bool) string {
	t.Helper()
	_, page := s.filledPage(t, owner, stockapi.ListBackorderFillsParams{Before: new(fill + 1)}, seesWhy)
	u := page.Fills[0].Undone
	return fmt.Sprint(u.IsByHand, " ", orNone(u.ByName), " ", orNone(u.Reason))
}
