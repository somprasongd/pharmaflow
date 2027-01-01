package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/db/dbtest"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	noGoods = "นับผิด สมมติ บอกไว้"
	dropped = "select concat_ws(' ', id, kind, qty, undoes_id, ref, created_by) from stock.backorder_drop order by id"
)

// asks is the number of the row and how many, or the refusal with how it is now.
func (s *Service) asks(t *testing.T, who db.Actor, key byte, in ending) string {
	t.Helper()
	if in.staff == 0 {
		in.staff = who.Staff
	}
	out, err := s.end(t.Context(), who, [16]byte{key}, in)
	if no, is := errors.AsType[*notFilled](err); is {
		return fmt.Sprint(no.Code, " ", *no.Available)
	} else if p, is := errors.AsType[*problem.Problem](err); is {
		text := p.Code
		for _, f := range p.Fields {
			text += " " + f.Name
		}
		return text
	} else if err != nil {
		return said(err)
	}
	return fmt.Sprint(out.EndId, ":", out.Qty)
}

func (s *Service) gaveUp(t *testing.T, key byte, backorder int64, qty int32) string {
	t.Helper()
	return s.asks(t, owner, key, ending{backorder: backorder, qty: qty, reason: noGoods})
}

// bringsBack is a customer who brings back so many of a line that had no lot. It gives how many were too many.
func (s *Service) bringsBack(t *testing.T, document, line int, qty int32) string {
	t.Helper()
	missing := int64(0)
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) (err error) {
		missing, err = s.TakeBack(ctx, tx, fmt.Sprintf("sale.sale_return:%d", document), nil, []Unfilled{{out(line, 1, 1).Ref, qty, 0}})
		return err
	}); err != nil {
		return said(err)
	}
	return fmt.Sprint("missing ", missing)
}

func TestEndABackorder(t *testing.T) {
	s, pool := holding(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 5), out(2, 1, 2))
	for _, one := range []struct {
		scenario string
		who      db.Actor
		in       ending
		want     string
	}{
		{"BUY-04/S55 no reason and no number", owner, ending{backorder: 1, reason: " "}, "invalid reason qty"},
		{"BUY-04/S55 a long reason", owner, ending{backorder: 1, qty: 1, reason: strings.Repeat("ก", 201)}, "invalid reason"},
		{"BUY-04/S56 may only receive", helper, ending{backorder: 1, qty: 1, reason: noGoods}, "forbidden"},
		{"BUY-04/S56 another shop", branch, ending{backorder: 1, qty: 1, reason: noGoods}, "backorder_not_found"},
		{"BUY-04/S55 more than waits", owner, ending{backorder: 1, qty: 6, reason: noGoods}, "backorder_filled 5"},
		{"BUY-04/S95 asked by another", owner, ending{backorder: 1, qty: 3, reason: noGoods, staff: 3}, "asked_before"},
		{"BUY-04/S55 a part", owner, ending{backorder: 1, qty: 3, reason: noGoods}, "1:3"},
		{"BUY-04/S95 again, whoever asked", owner, ending{backorder: 1, qty: 3, reason: noGoods, staff: 3}, "1:3"},
		{"BUY-04/S95 another number", owner, ending{backorder: 1, qty: 2, reason: noGoods}, "request_reused"},
		{"BUY-04/S95 another reason", owner, ending{backorder: 1, qty: 3, reason: "x"}, "request_reused"},
		{"BUY-04/S95 another backorder", owner, ending{backorder: 2, qty: 3, reason: noGoods}, "request_reused"},
		{"BUY-04/S95 to take it back", owner, ending{undoes: 1, reason: noGoods}, "request_reused"},
	} {
		equal(t, one.scenario, s.asks(t, one.who, 1, one.in), one.want)
	}
	equal(t, "BUY-04/S55 more than the rest", s.gaveUp(t, 2, 1, 3), "backorder_filled 2")
	equal(t, "BUY-04/S55 what waits, and the row", rows(t, pool, waits)+"|"+rows(t, pool, dropped), "1 2, 2 2|1 not_coming 3 1")
	s.comes(t, on(in(1, 1, 9, nil), "2026-03-01"))
	equal(t, "BUY-04/S55 a receipt fills only the rest", rows(t, pool, waits)+"|"+has(t, pool), "|1 sellable 5")

	undo := ending{undoes: 1, reason: "มาแล้ว สมมติ"}
	equal(t, "BUY-04/S58 no reason", s.asks(t, owner, 3, ending{undoes: 1}), "invalid reason")
	equal(t, "BUY-04/S56 may only receive, and another shop", s.asks(t, helper, 3, undo)+" "+s.asks(t, branch, 3, undo), "forbidden backorder_end_not_found")
	equal(t, "BUY-04/S58 all of it, and again", s.asks(t, owner, 3, undo)+" "+s.asks(t, owner, 3, undo), "2:3 2:3")
	equal(t, "BUY-04/S58 twice, and the taking back", s.asks(t, owner, 4, undo)+" "+s.asks(t, owner, 4, ending{undoes: 2, reason: noGoods}), "nothing_to_undo nothing_to_undo")
	equal(t, "BUY-04/S58 it waits again, and the first row is as it was", rows(t, pool, waits)+"|"+rows(t, pool, dropped), "1 3|1 not_coming 3 1, 2 waits_again 3 1 1")
	equal(t, "BUY-04/S58 somebody chooses a lot", s.chooses(t, owner, 5, 1, 1, 1), "1")
	s.comes(t, on(in(2, 1, 9, nil), "2026-03-01"))
	equal(t, "BUY-04/S58 and a receipt", rows(t, pool, waits)+"|"+has(t, pool), "|1 sellable 4, 2 sellable 7")
	if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
		n, err := FilledAtReceipt(ctx, r, []string{"purchase.goods_receipt_line:2"}, nil)
		equal(t, "BUY-04/S58 what that receipt says it filled", fmt.Sprint(n), "{1 0 0}")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	equal(t, "BUY-04/S59 the trace, without the reason", rows(t, pool, "select concat_ws(' ', action, entity, entity_id, staff_id, reason, before, after) from platform.audit_log order by id"),
		"backorder.ended stock.backorder_drop 1 1, backorder.end_undone stock.backorder_drop 2 1")
	equal(t, "BUY-04/S59 what the trace calls them", Sentences[backorderEnded]+"|"+Sentences[backorderEndUndone], "เลิกค้างรับเข้า เพราะไม่มีใบรับมา|ย้อนการเลิกค้างรับเข้า")
	if err := dbtest.Meanwhile(t, pool, "update org.staff set updated_at = now() where id = 1; insert into org.staff_permission (shop_id, staff_id, permission, allowed) values (1, 1, 'adjust-stock', false)", func() error {
		equal(t, "BUY-04/S56 taken away on the way", s.gaveUp(t, 6, 1, 1), "forbidden")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestWhatEndedComesBack(t *testing.T) {
	s, pool := holding(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 5), out(2, 1, 3))
	equal(t, "one part and another", s.gaveUp(t, 1, 1, 2)+" "+s.gaveUp(t, 2, 1, 1), "1:2 2:1")
	equal(t, "BUY-04/S93 what waits goes first, and then what ended first", s.bringsBack(t, 1, 1, 3), "missing 0")
	equal(t, "BUY-04/S94 each row says what it was of", rows(t, pool, waits)+"|"+rows(t, pool, dropped), "2 3|1 not_coming 2 1, 2 not_coming 1 1, 3 returned 2 sale.sale_return:1 1, 4 returned 1 1 sale.sale_return:1 1")
	equal(t, "BUY-04/S58 BUY-04/S93 only what did not come back waits again", s.asks(t, owner, 3, ending{undoes: 1, reason: noGoods})+" "+rows(t, pool, waits), "5:1 1 1, 2 3")
	equal(t, "BUY-04/S93 the rest, and one too many", s.bringsBack(t, 2, 1, 3)+" "+rows(t, pool, waits), "missing 1 2 3")
	equal(t, "BUY-04/S58 all of it came back", s.asks(t, owner, 4, ending{undoes: 2, reason: noGoods}), "nothing_to_undo")
	equal(t, "BUY-04/S93 back first, and then the end", s.bringsBack(t, 3, 2, 1)+" "+s.gaveUp(t, 5, 2, 3)+" "+s.gaveUp(t, 5, 2, 2), "missing 0 backorder_filled 2 9:2")
}

func TestEndsAndUndoneFills(t *testing.T) {
	s, pool, _ := mistaken(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 5))
	first := on(in(1, 1, 3, nil), "2026-03-01")
	first.LotNo = new("MADE-UP 1")
	s.comes(t, first)
	fill := int64(0)
	_, _ = fmt.Sscan(rows(t, pool, fillIDs), &fill)
	equal(t, "BUY-04/S99 a part ended, and what was filled is undone", s.gaveUp(t, 1, 1, 2)+" "+rows(t, pool, waits)+"|"+s.undoes(t, owner, 2, fill, 3, "x1")+" "+rows(t, pool, waits), "1:2 |sellable 1 3")
	equal(t, "BUY-04/S99 that can end too, and no more", s.gaveUp(t, 3, 1, 4)+" "+s.gaveUp(t, 3, 1, 1)+" "+rows(t, pool, waits), "backorder_filled 3 2:1 1 2")
	s.comes(t, on(in(2, 1, 9, nil), "2026-03-01"))
	equal(t, "BUY-04/S99 a receipt fills only what waits", rows(t, pool, waits)+"|"+has(t, pool), "|1 sellable 3, 2 sellable 7")
	equal(t, "BUY-04/S99 that receipt is voided", s.voids(t, 2)+" "+rows(t, pool, waits), "[] 1|<nil> 1 1 2")
	equal(t, "BUY-04/S99 the first end is taken back", s.asks(t, owner, 4, ending{undoes: 1, reason: noGoods})+" "+rows(t, pool, waits), "3:2 1 4")
	equal(t, "BUY-04/S99 all of it comes back, the one that ended last", s.bringsBack(t, 1, 1, 5)+" "+s.bringsBack(t, 2, 1, 1)+" "+rows(t, pool, waits), "missing 0 missing 1 ")
}

func TestEndAtOnce(t *testing.T) {
	s, pool := holding(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 3), out(2, 1, 3), out(3, 1, 3), out(4, 1, 3), out(5, 1, 3))
	s.stocked(t, on(in(1, 1, 20, nil), "2026-03-11"))
	end := func(key byte, backorder int64) func() string {
		return func() string { return s.gaveUp(t, key, backorder, 2) }
	}
	equal(t, "BUY-04/S60 two people", s.atOnce(t, pool, end(1, 1), end(2, 1)), "1:2|backorder_filled 1")
	equal(t, "BUY-04/S95 the same twice", s.atOnce(t, pool, end(3, 2), end(3, 2)), "2:2|2:2")
	equal(t, "BUY-04/S60 a lot first", s.atOnce(t, pool, func() string { return s.chooses(t, owner, 4, 3, 1, 3, cameLater) }, end(5, 3)), "1|backorder_filled 0")
	equal(t, "BUY-04/S60 a customer first", s.atOnce(t, pool, func() string { return s.bringsBack(t, 1, 4, 2) }, end(6, 4)), "missing 0|backorder_filled 1")
	comes := func(ref int, qty int32) func() string {
		return func() string { s.comes(t, on(in(ref, 1, qty, nil), "2026-03-01")); return "came" }
	}
	equal(t, "BUY-04/S60 the end first", s.atOnce(t, pool, end(7, 5), comes(2, 9))+" "+rows(t, pool, waits), "4:2|came ")
	s.soldOn(t, "2026-03-10", out(6, 2, 1))
	undo := func() string { return s.asks(t, owner, 8, ending{undoes: 4, reason: noGoods}) }
	equal(t, "BUY-04/S60 the taking back, and then a receipt", s.atOnce(t, pool, undo, comes(3, 1))+" "+rows(t, pool, waits), "5:2|came 5 1, 6 1")
}

// What code forgets to look at, the database refuses, as pharmaflow_app.
func TestNoMoreThanEnded(t *testing.T) {
	s, _ := holding(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 5), out(2, 1, 5))
	equal(t, "one that ended, and some came back", s.gaveUp(t, 1, 1, 3)+" "+s.bringsBack(t, 1, 1, 3), "1:3 missing 0") // 2 that waited, and 1 of the end
	const add, event = "insert into stock.backorder_drop (backorder_id, qty, kind, undoes_id, ref, event_id, reason, created_by) values ", ", gen_random_uuid(), 'x', 1)"
	for _, one := range []struct{ what, sql, want string }{
		{"more than waits", add + "(2, 6, 'not_coming', null, null" + event, "23514 backorder_left_not_negative"},
		{"no reason", add + "(2, 1, 'not_coming', null, null, gen_random_uuid(), null, 1)", "23514 backorder_drop_who_and_why"},
		{"nobody", add + "(2, 1, 'not_coming', null, null, gen_random_uuid(), 'x', null)", "23514 backorder_drop_who_and_why"},
		{"more than is left of the end", add + "(1, 3, 'waits_again', 1, null" + event, "23514 backorder_drop_no_more_than_ended"},
		{"more comes back than is left of the end", add + "(1, 3, 'returned', 1, 'sale.made_up:1', null, null, 1)", "23514 backorder_drop_no_more_than_ended"},
		{"the end of another backorder", add + "(2, 1, 'waits_again', 1, null" + event, "23514 backorder_drop_no_more_than_ended"},
		{"what came back", add + "(1, 1, 'waits_again', 2, null" + event, "23514 backorder_drop_no_more_than_ended"},
		{"of nothing", add + "(1, 1, 'waits_again', null, null" + event, "23514 backorder_drop_way"},
		{"some of it", add + "(1, 1, 'waits_again', 1, null" + event, "<nil>"},
		{"twice", add + "(1, 1, 'waits_again', 1, null" + event, "23505 backorder_drop_undone_once"},
		{"a row that is changed", "update stock.backorder_drop set reason = 'x'", "42501 "},
	} {
		err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error { _, err := tx.Exec(ctx, one.sql); return err })
		equal(t, "BUY-04/S97 "+one.what, said(err), one.want)
	}
}

func TestPagesOfEnds(t *testing.T) {
	s, pool := holding(t)
	s.soldOn(t, "2026-03-10", out(1, 1, 99))
	for key := range byte(51) {
		s.gaveUp(t, key+1, 1, 1)
	}
	s.asks(t, druggist, 99, ending{undoes: 51, reason: "x"})
	page := func(who db.Actor, before *int64) stockapi.BackorderEndPage {
		out, err := s.ends(t.Context(), who, before)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	one := page(owner, nil)
	first, second := one.Ends[0], one.Ends[1]
	equal(t, "BUY-04/S98 the newest first", fmt.Sprintf("%d %d, %d %d %s %d, %d %t %s %d %d", len(one.Ends), *one.Next, first.Id, *first.Undoes, *first.StaffName, first.CanUndoQty, second.Id, second.Undoes == nil, second.Reason, second.CanUndoQty, one.Ends[2].CanUndoQty),
		"50 3, 52 51 สมมติ เภสัชกร 0, 51 true "+noGoods+" 0 1")
	rest := page(owner, one.Next)
	equal(t, "BUY-04/S98 BUY-04/S56 the next page, and another shop", fmt.Sprint(len(rest.Ends), rest.Ends[0].Id, rest.Next == nil, len(page(branch, nil).Ends)), "2 2 true 0")
	equal(t, "one for each", rows(t, pool, waits), "1 49")
}

// Whatever comes first, all that was sold waits, has a lot, came back or ended. The model does by hand what the rules say.
func TestEveryOrderOfEnds(t *testing.T) {
	type end struct {
		id   int64
		left int32
	}
	type line struct {
		waits, filled, back int32
		ends                []end
		accepts             []stockapi.LotUnfit // what who chooses lot 1 for it has to say
	}
	type fill struct {
		id, line, lot int64
		qty           int32
	}
	const sold, all = 12, `select concat_ws(' ', o.qty, (select coalesce(-sum(m.qty_delta), 0) from stock.stock_movement m where m.backorder_id = b.id), (select coalesce(sum(d.qty), 0) from stock.backorder_drop d where d.backorder_id = b.id and d.kind = 'returned'),
		(select coalesce(sum(e.qty - (select coalesce(sum(d.qty), 0) from stock.backorder_drop d where d.undoes_id = e.id)), 0) from stock.backorder_drop e where e.backorder_id = b.id and e.kind = 'not_coming')) from stock.backorder b join stock.backorder_left o on o.backorder_id = b.id order by b.id`
	const since = "select concat_ws(' ', id, backorder_id, lot_id, -qty_delta) from stock.stock_movement where backorder_id is not null and type = 'sale' and id > %d order by id"
	dice := int32(612) // the same numbers each time, so that a failure comes again
	throw := func(sides int32) int32 { dice = (dice*75 + 74) % 65537; return dice / 7 % sides }
	for round := range 3 {
		s, pool, _ := mistaken(t)
		s.soldOn(t, "2026-03-10", out(1, 1, sold), out(2, 1, sold), out(3, 1, sold))
		s.stocked(t, on(in(1, 1, 1000, nil), "2026-03-11")) // for who chooses it
		fresh := line{waits: sold, accepts: []stockapi.LotUnfit{cameLater}}
		lines, steps, fills, last, made, receipts := []line{fresh, fresh, fresh}, []string{}, []fill{}, int64(0), 1, []int{} // a receipt has the number of its lot
		waitAgain := func(its func(fill) bool) (n int) {
			for _, f := range fills {
				if its(f) {
					n++
					l := &lines[f.line-1]
					if l.waits, l.filled = l.waits+f.qty, l.filled-f.qty; f.lot == 1 {
						l.accepts = []stockapi.LotUnfit{notThis, cameLater}
					}
				}
			}
			fills = slices.DeleteFunc(fills, its)
			return n
		}
		for step := range 90 {
			i, qty, key := int(throw(3)), throw(4)+1, byte(step+1)
			l, got, want := &lines[i], "", ""
			what := [...]string{"end", "undo", "back", "receipt", "choose", "unfill", "void"}[throw(7)]
			switch what {
			case "end":
				if got, want = s.gaveUp(t, key, int64(i+1), qty), fmt.Sprint("backorder_filled ", l.waits); qty <= l.waits {
					one := end{left: qty}
					_, _ = fmt.Sscanf(got, "%d:", &one.id)
					want, l.ends, l.waits = fmt.Sprint(one.id, ":", qty), append(l.ends, one), l.waits-qty
				}
			case "undo":
				if len(l.ends) == 0 {
					continue
				}
				its := &l.ends[int(throw(60))%len(l.ends)]
				if got, want = s.asks(t, owner, key, ending{undoes: its.id, reason: "x"}), "nothing_to_undo"; its.left > 0 {
					_, got, _ = strings.Cut(got, ":")
					want = fmt.Sprint(its.left)
					l.waits, its.left = l.waits+its.left, 0
				}
			case "back":
				got = s.bringsBack(t, step+1, i+1, qty)
				some := min(qty, l.waits)
				l.waits, l.back, qty = l.waits-some, l.back+some, qty-some
				for k := range l.ends {
					some = min(qty, l.ends[k].left)
					l.ends[k].left, l.back, qty = l.ends[k].left-some, l.back+some, qty-some
				}
				want = fmt.Sprint("missing ", qty)
			case "receipt":
				made++
				one := on(in(made, 1, qty, nil), "2026-03-01")
				one.LotNo, receipts = new(fmt.Sprint("MADE-UP ", made)), append(receipts, made) // another lot than each that somebody undid
				s.comes(t, one)
				for k := range lines {
					some := min(qty, lines[k].waits)
					lines[k].waits, lines[k].filled, qty = lines[k].waits-some, lines[k].filled+some, qty-some
				}
			case "choose":
				if got, want = s.chooses(t, owner, key, int64(i+1), 1, qty, l.accepts...), fmt.Sprint("backorder_filled ", l.waits); qty <= l.waits {
					want = got
					l.waits, l.filled = l.waits-qty, l.filled+qty
				}
			case "unfill":
				if len(fills) == 0 {
					continue
				}
				its := fills[int(throw(60))%len(fills)]
				got, want = s.undoes(t, owner, key, its.id, its.qty, "x1"), "sellable"
				waitAgain(func(f fill) bool { return f.id == its.id })
			case "void":
				if len(receipts) == 0 {
					continue
				}
				k := int(throw(60)) % len(receipts)
				got = s.voids(t, receipts[k])
				n := waitAgain(func(f fill) bool { return f.lot == int64(receipts[k]) })
				want, receipts = fmt.Sprintf("[] %d|<nil> %d", n, n), slices.Delete(receipts, k, k+1)
			}
			for text := range strings.SplitSeq(rows(t, pool, fmt.Sprintf(since, last)), ", ") {
				one := fill{}
				if n, _ := fmt.Sscan(text, &one.id, &one.line, &one.lot, &one.qty); n == 4 {
					fills, last = append(fills, one), one.id
				}
			}
			steps = append(steps, fmt.Sprint(what, " ", i+1))
			now := []string{}
			for _, l := range lines {
				ended := int32(0)
				for _, e := range l.ends {
					ended += e.left
				}
				if l.waits+l.filled+l.back+ended != sold {
					t.Fatal("the model is wrong")
				}
				now = append(now, fmt.Sprint(l.waits, " ", l.filled, " ", l.back, " ", ended))
			}
			if is := rows(t, pool, all); got != want || is != strings.Join(now, ", ") {
				t.Fatalf("BUY-04/S96 BUY-04/S99 round %d, after %q: got %q and %s, want %q and %s", round, steps, got, is, want, strings.Join(now, ", "))
			}
		}
	}
}
