package stock

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// listed is one page: each as "id why quantity".
func (s *Service) listed(t *testing.T, who db.Actor, p stockapi.ListBackordersParams) (string, stockapi.BackorderPage) {
	t.Helper()
	page, err := s.backorders(t.Context(), who, p)
	if err != nil {
		return said(err), page
	}
	all := []string{}
	for _, b := range page.Backorders {
		all = append(all, fmt.Sprint(b.Id, " ", b.Why, " ", b.Qty))
	}
	return strings.Join(all, ", "), page
}

func TestWhyItStillWaits(t *testing.T) {
	const sold, before, after = "2026-03-10", "2026-03-01", "2026-03-11"
	onBox := out(1, 1, 3)
	onBox.OnBox = new("2099-05-31")
	named := picked(out(1, 1, 3), 99, 3)
	lot := func(ref int, qty int32, expires *string, day string) Receipt {
		return on(in(ref, 1, qty, expires), day)
	}
	for _, one := range []struct {
		what string
		sale Sale
		lots []Receipt
		then string
		want string
	}{
		{"BUY-04/S33 merged, also when a lot would do", out(1, 1, 3), []Receipt{lot(1, 9, nil, before)}, "insert into catalog.product_merge (organization_id, product_id, into_id, into_unit_id, factor, created_by) values (1, 1, 2, 2, 1, 1)", "merged"},
		{"BUY-04/S33 nothing came", out(1, 1, 3), nil, "", "not_received"},
		{"BUY-04/S33 what came is gone", out(1, 1, 3), []Receipt{lot(1, 9, nil, before)}, "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 1, 'sellable', -9, 'sale', 'sale.sale_line:9')", "not_received"},
		{"BUY-04/S33 kept apart", out(1, 1, 3), []Receipt{lot(1, 9, nil, before)}, `insert into stock.stock_movement (shop_id, lot_id, status, type, ref, reason, qty_delta) values
			(1, 1, 'sellable', 'quarantine_in', 'stock.made_up:1', 'x', -9), (1, 1, 'quarantined', 'quarantine_in', 'stock.made_up:1', 'x', 9)`, "only_held"},
		{"BUY-04/S33 another lot, before what else stands in the way", named, []Receipt{lot(1, 9, nil, after)}, "", "named_other_lot"},
		{"BUY-04/S33 the day on the box", onBox, []Receipt{lot(1, 9, new("2099-01-31"), before)}, "", "box_day_differs"},
		{"BUY-04/S33 no day of the lot", onBox, []Receipt{lot(1, 9, nil, before)}, "", "lot_day_unknown"},
		{"BUY-04/S33 one lot of another day and one without", onBox, []Receipt{lot(1, 9, new("2099-01-31"), before), lot(2, 9, nil, before)}, "", "lot_day_unknown"},
		{"BUY-04/S33 it was over", out(1, 1, 3), []Receipt{lot(1, 9, new("2026-03-09"), before)}, "", "expired_before_sale"},
		{"BUY-04/S33 it came later", out(1, 1, 3), []Receipt{lot(1, 9, nil, after)}, "", "received_after_sale"},
		{"BUY-04/S33 one that was over and one that came later", out(1, 1, 3), []Receipt{lot(1, 9, new("2026-03-09"), before), lot(2, 9, new("2099-01-31"), after)}, "", "received_after_sale"},
		{"BUY-04/S34 fewer", out(1, 1, 3), []Receipt{lot(1, 2, nil, before)}, "", "not_enough"},
		{"BUY-04/S34 fewer, and more that cannot be it", out(1, 1, 3), []Receipt{lot(1, 2, nil, before), lot(2, 9, nil, after)}, "", "not_enough"},
		{"BUY-04/S34 enough in two lots", out(1, 1, 3), []Receipt{lot(1, 2, nil, before), lot(2, 1, nil, before)}, "", "fits_now"},
		{"BUY-04/S34 enough, whatever else is here", onBox, []Receipt{lot(1, 9, nil, after), lot(2, 9, new("2099-05-31"), before)}, "", "fits_now"},
	} {
		s, pool := shelf(t)
		s.soldOn(t, sold, one.sale)
		if len(one.lots) > 0 {
			s.stocked(t, one.lots...)
		}
		if one.then != "" {
			run(t, pool, one.then)
		}
		got, page := s.listed(t, owner, stockapi.ListBackordersParams{})
		equal(t, one.what, got, "1 "+one.want+" 3")
		equal(t, "BUY-04/S32 the count: "+one.what, fmt.Sprint(page.Counts), fmt.Sprintf("[{1 %s}]", one.want))
	}
}

func TestBackordersForTheSameLot(t *testing.T) {
	s, _ := shelf(t)
	s.soldOn(t, "2026-03-12", out(1, 1, 1))
	s.soldOn(t, "2026-03-11", out(2, 1, 3))
	s.soldOn(t, "2026-03-10", out(3, 1, 3))
	s.stocked(t, on(in(1, 1, 5, nil), "2026-03-01"))
	got, page := s.listed(t, owner, stockapi.ListBackordersParams{})
	equal(t, "BUY-04/S32 BUY-04/S34 what was sold first comes first", got, "3 fits_now 3, 2 not_enough 3, 1 not_enough 1")
	equal(t, "BUY-04/S32 the counts", fmt.Sprint(page.Counts), "[{2 not_enough} {1 fits_now}]")
	equal(t, "some of it is filled", s.fill(t, owner, 3, 9, 1, 2), "1 2")
	got, _ = s.listed(t, owner, stockapi.ListBackordersParams{})
	equal(t, "BUY-04/S34 what is left", got, "3 fits_now 1, 2 not_enough 3, 1 not_enough 1")
}

// reads counts what is asked of the database.
type reads struct {
	db.Reader
	n int
}

func (r *reads) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	r.n++
	return r.Reader.Query(ctx, sql, args...)
}

func TestBackorderPages(t *testing.T) {
	s, _ := shelf(t)
	s = s.Naming(func(_ context.Context, _ db.Reader, refs []string) (map[string]Bill, error) {
		return map[string]Bill{"sale.sale_line:1": {ID: 7, No: new("MADE-UP 7")}}, nil
	})
	asks := func() (n int) {
		if err := s.db.Read(t.Context(), owner, func(ctx context.Context, r db.Reader) error {
			c := &reads{Reader: r}
			all, err := waitingNow(ctx, c, []int64{1, 2})
			if err == nil {
				_, err = s.told(ctx, c, all)
			}
			n = c.n
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	first := out(1, 2, 1)
	first.OnBox = new("2099-05-31")
	s.soldOn(t, "2026-03-01", first)
	ofOne := asks()
	for i := 2; i <= 53; i++ {
		s.soldOn(t, "2026-03-02", out(i, 1, 1)) // all at one moment
	}
	s.takeAt(t, branch, time.Now(), out(90, 1, 1))
	equal(t, "BUY-04/S32 as many reads", fmt.Sprint(asks()), fmt.Sprint(ofOne))
	_, page := s.listed(t, owner, stockapi.ListBackordersParams{})
	b := page.Backorders[0]
	equal(t, "BUY-04/S32 BUY-04/S35 what it says", fmt.Sprint(b.ProductId, b.TradeName, " ", b.BaseUnit, " ", b.StrengthText == nil, " ", b.SoldAt.UTC().Format(time.RFC3339), " ", *b.BoxExpiresOn, " ", b.Bill.BillId, " ", *b.Bill.BillNo), "2Made-up B ชิ้นสมมติ true 2026-02-28T17:30:00Z 2099-05-31 7 MADE-UP 7")
	if next := page.Backorders[1]; next.Bill != nil || next.BoxExpiresOn != nil || *next.StrengthText != "1 สมมติ" {
		t.Errorf("BUY-04/S32 BUY-04/S35 what nobody knows, and a bill that they may not open: %+v", next)
	}
	equal(t, "BUY-04/S32 the first page", fmt.Sprint(len(page.Backorders), page.Backorders[49].Id, page.Counts), "50 50 [{53 not_received}]")
	got, _ := s.listed(t, owner, stockapi.ListBackordersParams{Page: page.Next})
	equal(t, "BUY-04/S32 the next page", got, "51 not_received 1, 52 not_received 1, 53 not_received 1")
	s.stocked(t, on(in(1, 1, 1, nil), "2026-03-01"))
	equal(t, "the last one of the page is filled", s.fill(t, owner, 50, 1, 1, 1), "1 1")
	got, page = s.listed(t, owner, stockapi.ListBackordersParams{Page: page.Next})
	equal(t, "BUY-04/S32 the rest", got+fmt.Sprint(page.Next == nil, page.Counts), "51 not_received 1, 52 not_received 1, 53 not_received 1true [{52 not_received}]")

	for _, one := range []struct{ q, want string }{{"MADE-upb", "1 not_received 1"}, {" b made", "1 not_received 1"}, {"made-up c", ""}} {
		got, _ := s.listed(t, owner, stockapi.ListBackordersParams{Q: &one.q})
		equal(t, "BUY-04/S32 looks for "+one.q, got, one.want)
	}
	s.stocked(t, on(in(2, 2, 1, new("2099-05-31")), "2026-03-01"))
	got, page = s.listed(t, owner, stockapi.ListBackordersParams{Why: new(stockapi.BackorderWhyFitsNow)})
	equal(t, "BUY-04/S32 by why", got+fmt.Sprint(page.Counts), "1 fits_now 1[{51 not_received} {1 fits_now}]")
	equal(t, "BUY-04/S32 all came back", s.drops(t, 1), "")
	got, _ = s.listed(t, owner, stockapi.ListBackordersParams{Why: new(stockapi.BackorderWhyFitsNow)})
	equal(t, "BUY-04/S32 nothing of it waits", got, "")
	got, _ = s.listed(t, branch, stockapi.ListBackordersParams{})
	equal(t, "BUY-04/S41 only of the shop", got, "54 not_received 1")
	for _, p := range []stockapi.ListBackordersParams{{Page: new("x")}, {Page: new("1.2x")}, {Page: new("99999999999999999999.1")}, {Why: new(stockapi.BackorderWhy("x"))}} {
		if _, err := s.backorders(t.Context(), owner, p); err == nil || !strings.Contains(fmt.Sprintf("%+v", err), "problem: invalid") {
			t.Errorf("BUY-04/S32 %+v: %v", p, err)
		}
	}
}

// drops says that all of a line of a bill came back.
func (s *Service) drops(t *testing.T, line int) string {
	t.Helper()
	if err := s.db.Write(t.Context(), owner, func(ctx context.Context, tx *db.Tx) error {
		_, err := s.TakeBack(ctx, tx, "sale.sale_return:1", nil, []Unfilled{{fmt.Sprintf("sale.sale_line:%d", line), 1, 0}})
		return err
	}); err != nil {
		return said(err)
	}
	return ""
}

func TestCountBackorders(t *testing.T) {
	s, pool := shelf(t)
	count := func(who db.Actor) (n int64) {
		t.Helper()
		if err := s.db.Read(t.Context(), who, func(ctx context.Context, r db.Reader) (err error) {
			n, err = CountBackorders(ctx, r)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	today := *day(t, pool, 0)
	s.soldOn(t, today, out(1, 1, 3), out(2, 1, 4), picked(out(3, 2, 1), 99, 1))
	equal(t, "BUY-04/S41 of today, and nothing is here", fmt.Sprint(count(owner)), "0")
	s.soldOn(t, *day(t, pool, -1), out(4, 1, 1))
	equal(t, "BUY-04/S41 of yesterday", fmt.Sprint(count(owner), count(branch)), "1 0")
	s.stocked(t, on(in(1, 1, 4, nil), *day(t, pool, -1)), in(2, 2, 1, nil))
	equal(t, "BUY-04/S41 of today with goods for some of it", fmt.Sprint(count(owner)), "3") // yesterday's and the first one take all 4, so nothing is for the second
	run(t, pool, `insert into stock.stock_movement (shop_id, lot_id, status, type, ref, reason, qty_delta) values (1, 2, 'sellable', 'quarantine_in', 'stock.made_up:1', 'x', -1), (1, 2, 'quarantined', 'quarantine_in', 'stock.made_up:1', 'x', 1)`)
	equal(t, "BUY-04/S41 nobody can choose what is kept apart", fmt.Sprint(count(owner)), "2")
}
