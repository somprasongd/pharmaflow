package sale

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// counted says how often something is read.
type counted struct {
	db.Reader
	times int
}

func (c *counted) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	c.times++
	return c.Reader.Query(ctx, sql, args...)
}

// costsNow is the costs of these bills, and how often it read for that.
func (s shop) costsNow(t *testing.T, who db.Actor, bills ...int64) (all map[int64][]LineCost, times int) {
	t.Helper()
	if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) (err error) {
		c := &counted{Reader: r}
		all, err = CostsNow(ctx, c, bills)
		times = c.times
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return all, times
}

// costOf is what the page of a bill says of the first line: the cost, how many of it came later, and how many came back without a lot.
func costOf(b saleapi.BillDetails) string {
	satang, part := "?", (*b.CostParts)[0]
	if its := (*b.Costs)[0]; its != nil {
		satang = *its
	}
	return fmt.Sprintf("%s +%d -%d", satang, part.LaterQty, part.ReturnedQty)
}

func TestCostsThatComeAfterTheSale(t *testing.T) {
	s := setup(t)
	receipts, key := 0, byte(0)
	// lot is one more, of just so many. cost: of all of it, or ? when it is not known.
	lot := func(what string) (id int64, qty int32) {
		var cost string
		if _, err := fmt.Sscan(what, &qty, &cost); err != nil {
			t.Fatal(what, err)
		}
		var its *int64
		if cost != "?" {
			its = new(int64)
			if _, err := fmt.Sscan(cost, its); err != nil {
				t.Fatal(what, err)
			}
		}
		receipts++
		s.receive(t, receipts, 1, qty, nil, its)
		return int64(receipts), qty
	}
	const kept = `select concat_ws(' ', 'lot', line_id, lot_id, qty_base, unit_cost) from sale.sale_line_lot union all select concat_ws(' ', 'check', sale_id, why) from sale.sale_check
		union all select concat_ws(' ', 'review', sale_id, topic) from sale.sale_review union all select s::text from sale.sale s union all select l::text from sale.sale_line l order by 1`
	noCosts := manager
	noCosts.seesCosts = false
	all := []string{}
	for i, c := range []struct {
		scenario, had string      // had: the lot that there was, as in lot
		steps         [][2]string // what happens to a bill of 5 for 10 baht each, and the cost after it
	}{
		{"BUY-04/S27 all of a lot", "5 2500", [][2]string{{"", "2500 +0 -0"}, {"back 2", "2500 +0 -0"}, {"void 0 3", "2500 +0 -0"}}},
		{"BUY-04/S28 a lot without a cost", "5 ?", [][2]string{{"", "? +0 -0"}}},
		{"BUY-04/S27 none, and one receipt", "", [][2]string{{"", "? +0 -0"}, {"fill 5 2500", "2500 +5 -0"}, {"back 5", "2500 +5 -0"}}},
		{"BUY-04/S27 none, and two receipts", "", [][2]string{{"", "? +0 -0"}, {"fill 2 900", "? +0 -0"}, {"fill 3 1000", "1899.999999 +5 -0"}, {"void 0 5", "1899.999999 +5 -0"}}},
		{"BUY-04/S27 far more than was paid", "", [][2]string{{"fill 5 900000", "900000 +5 -0"}}},
		{"BUY-04/S27 some of a lot", "2 1000", [][2]string{{"", "? +0 -0"}, {"fill 1 400", "? +0 -0"}, {"fill 2 1", "1401 +3 -0"}}},
		{"BUY-04/S28 some of a lot without a cost", "2 ?", [][2]string{{"fill 3 900", "? +0 -0"}}},
		{"BUY-04/S28 filled by one without a cost", "2 1000", [][2]string{{"fill 2 ?", "? +0 -0"}, {"fill 1 100", "? +0 -0"}}},
		{"BUY-04/S28 filled by one that was free", "2 1000", [][2]string{{"fill 3 0", "1000 +3 -0"}}},
		{"BUY-04/S30 back before any receipt", "", [][2]string{{"without 2", "? +0 -0"}, {"fill 3 900", "900 +3 -2"}, {"back 1", "900 +3 -2"}}},
		{"BUY-04/S30 back after some was filled", "", [][2]string{{"fill 3 900", "? +0 -0"}, {"without 1", "? +0 -0"}, {"without 1", "900 +3 -2"}}},
		{"BUY-04/S30 all without a lot came back, and none of the lot", "2 1000", [][2]string{{"without 2", "? +0 -0"}, {"without 1", "1000 +0 -3"}}},
		{"BUY-04/S30 what is left has no cost", "2 ?", [][2]string{{"without 3", "? +0 -0"}}},
		{"BUY-04/S30 some of the lot came back", "2 1000", [][2]string{{"back 2", "? +0 -0"}, {"fill 3 900", "1900 +3 -0"}}},
		{"BUY-04/S30 the whole bill, without any lot", "", [][2]string{{"void 5 0", "0 +0 -5"}}},
		{"BUY-04/S30 the whole bill, with one", "2 1000", [][2]string{{"void 3 2", "1000 +0 -3"}}},
		{"BUY-04/S30 the whole bill, some of it filled", "2 1000", [][2]string{{"fill 1 400", "? +0 -0"}, {"void 2 3", "1400 +1 -2"}}},
		{"BUY-04/S29 taken back, and filled by another", "2 1000", [][2]string{{"fill 3 900", "1900 +3 -0"}, {"undo", "? +0 -0"}, {"fill 3 600", "1600 +3 -0"}}},
		{"BUY-04/S29 some came back before the rest was taken back", "", [][2]string{{"fill 5 900", "900 +5 -0"}, {"back 2", "900 +5 -0"}, {"undo", "? +0 -0"}, {"fill 3 600", "960 +5 -0"}}},
		{"BUY-04/S57 some of it ended", "", [][2]string{{"end 1", "? +0 -0"}, {"fill 4 400", "? +0 -0"}, {"again", "? +0 -0"}, {"fill 1 100", "500 +5 -0"}}},
		{"BUY-04/S57 BUY-04/S99 taken back, some of it ended, and that is taken back too", "", [][2]string{{"fill 5 900", "900 +5 -0"}, {"undo", "? +0 -0"}, {"end 2", "? +0 -0"}, {"fill 3 600", "? +0 -0"}, {"again", "? +0 -0"}, {"fill 2 400", "1000 +5 -0"}}},
		{"BUY-04/S57 what ended came back", "", [][2]string{{"fill 2 1000", "? +0 -0"}, {"end 3", "? +0 -0"}, {"without 2", "? +0 -0"}, {"without 1", "1000 +2 -3"}}},
	} {
		id := int64(i + 1)
		if c.had != "" {
			lot(c.had)
		}
		s.record(t, till, byte(i+1), bill(i+1, pieces(1, 5)))
		last := ""
		for k, step := range c.steps {
			what := fmt.Sprintf("%s, bill %d, step %d %q", c.scenario, id, k+1, step[0])
			before, seen := s.rows(t, kept), body(s.details(t, noCosts, id))
			how, more, _ := strings.Cut(step[0], " ")
			var a, b int32
			_, _ = fmt.Sscan(more, &a, &b)
			// goods gives back so many of the lots of the bill, the first one first.
			goods := func(qty int32) (lines []saleapi.BillReturnLine) {
				for _, l := range s.returnsOf(t, id).Lines[0].Lots {
					if some := min(qty, l.LeftQty); l.LotId > 0 && some > 0 {
						lines, qty = append(lines, back(1, l.LotId, some, unsellable)), qty-some
					}
				}
				return lines
			}
			gives := func(r saleapi.BillReturnRequest) {
				key++
				if got := s.gives(t, till, id, key, r); !strings.HasPrefix(got, "RF-") {
					t.Fatal(what, got)
				}
			}
			switch how {
			case "fill":
				its, qty := lot(more)
				if got := s.fills(t, s.waitsFor(t, id), receipts, its, qty); got != "ok" {
					t.Fatal(what, got)
				}
				equal(t, what+" keeps the bill, the queue and the list for the owner", s.rows(t, kept), before)
			case "end":
				s.ended(t, s.waitsFor(t, id), a)
			case "again":
				s.waitAgain(t)
			case "undo":
				equal(t, what, s.voided(t, receipts), "<nil>")
			case "back":
				gives(asks(int64(a)*1000, goods(a)...))
			case "without":
				gives(asks(int64(a)*1000, without(1, a, unchecked)))
			case "void":
				lines := goods(b)
				if a > 0 {
					lines = append(lines, without(1, a, unchecked))
				}
				gives(voids(asks(int64(a+b)*1000, lines...)))
			}
			last = costOf(s.details(t, manager, id))
			equal(t, what, last, step[1])
			now := body(s.details(t, noCosts, id))
			equal(t, "BUY-04/S31 "+what, now, seen)
			if strings.Contains(strings.ToLower(now), "cost") || strings.Contains(now, "laterQty") {
				t.Errorf("BUY-04/S31 %s: %s", what, now)
			}
		}
		all = append(all, last)
	}
	bills, got := []int64{}, []string{}
	for i := range all {
		bills = append(bills, int64(i+1))
	}
	costs, times := s.costsNow(t, till, bills...)
	for _, id := range bills {
		one, satang := costs[id][0], "?"
		if one.Satang != nil {
			satang = *one.Satang
		}
		got = append(got, fmt.Sprintf("%s +%d -%d", satang, one.Later, one.Returned))
	}
	_, ofOne := s.costsNow(t, till, 3)
	equal(t, "BUY-04/S27 all bills at once", fmt.Sprint(got, times), fmt.Sprint(all, ofOne))
	none, _ := s.costsNow(t, branch, bills...)
	equal(t, "BUY-04/S27 another shop", fmt.Sprint(none), "map[]")
}

// waitsFor is the backorder of a bill of one line.
func (s shop) waitsFor(t *testing.T, bill int64) (id int64) {
	t.Helper()
	if _, err := fmt.Sscan(s.rows(t, fmt.Sprintf("select b.id from stock.backorder b join sale.sale_line l on b.ref = 'sale.sale_line:' || l.id where l.sale_id = %d", bill)), &id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestCostsOfABillWithMoreLines(t *testing.T) {
	s := setup(t)
	s.receive(t, 1, 2, 9, nil, new(int64(900)))
	unknown := pieces(1, 1)
	unknown.Product = 77
	s.record(t, till, 1, bill(1, pieces(1, 3), soaps(2, 1000), unknown, pieces(1, 2)))
	s.receive(t, 2, 1, 3, nil, new(int64(600)))
	equal(t, "BUY-04/S27 the first line", s.fills(t, 1, 2, 2, 3), "ok")
	b := s.details(t, manager, 1)
	equal(t, "BUY-04/S27 BUY-04/S28 each line has its own", body(b.Costs)+body(b.CostParts), `["600","200",null,null][{"laterQty":3,"returnedQty":0},{"laterQty":0,"returnedQty":0},{"laterQty":0,"returnedQty":0},{"laterQty":0,"returnedQty":0}]`)
}
