package stock

import (
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// onShelf gives the made-up products a unit, and the first a strength and a place that shop 2 keeps elsewhere.
const onShelf = `insert into catalog.product_unit (organization_id, product_id, name, factor, is_base) values (1, 1, 'เม็ดสมมติ', 1, true), (1, 2, 'ชิ้นสมมติ', 1, true);
	update catalog.product set strength_text = '1 สมมติ' where id = 1;
	insert into catalog.shop_product (shop_id, product_id, storage_place) values (1, 1, 'A-2'), (2, 1, 'Z-9')`

func shelf(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	s, pool := setup(t)
	if _, err := pool.Exec(t.Context(), onShelf); err != nil {
		t.Fatal(err)
	}
	return s, pool
}

func (s *Service) page(t *testing.T, who db.Actor, group stockapi.ExpiryGroup, page *string) stockapi.ExpiringLotPage {
	t.Helper()
	out, err := s.expiring(t.Context(), who, stockapi.ListExpiringLotsParams{Group: group, Page: page})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// lotsIn is the lots of a group as "id:days left", and how many the server says that every group has: expired, unknown, 30, 60, 90.
func (s *Service) lotsIn(t *testing.T, who db.Actor, group stockapi.ExpiryGroup) string {
	t.Helper()
	out, all := s.page(t, who, group, nil), []string{}
	for _, lot := range out.Lots {
		left := "?"
		if lot.DaysLeft != nil {
			left = fmt.Sprint(*lot.DaysLeft)
		}
		if lot.IsExpired != (group == stockapi.Expired) {
			t.Errorf("STK-04/S3 lot %d of %s says that expired is %t", lot.Id, group, lot.IsExpired)
		}
		all = append(all, fmt.Sprintf("%d:%s", lot.Id, left))
	}
	return fmt.Sprint(strings.Join(all, " "), " of ", out.Counts)
}

func TestExpiringGroups(t *testing.T) {
	s, pool := shelf(t)
	for i, from := range []int{91, 90, 61, 60, 31, 30, 0, -1, -400, 30} { // lots 1 to 10
		s.stocked(t, in(i+1, 1, 1, day(t, pool, from)))
	}
	s.stocked(t, in(11, 1, 1, nil), in(12, 2, 3, day(t, pool, 5)), in(13, 2, 3, nil))
	equal(t, "STK-04/S1 sold out", s.take(t, owner, out(1, 2, 6)), "[{sale.sale_line:1 12 3} {sale.sale_line:1 13 3}]")
	for group, want := range map[stockapi.ExpiryGroup]string{
		stockapi.Expired: "9:-400 8:-1", stockapi.Within30: "7:0 6:30 10:30", stockapi.Within60: "7:0 6:30 10:30 5:31 4:60",
		stockapi.Within90: "7:0 6:30 10:30 5:31 4:60 3:61 2:90", stockapi.Unknown: "11:?",
	} {
		equal(t, "STK-04/S1 STK-04/S2 STK-04/S3 "+string(group), s.lotsIn(t, owner, group), want+" of {2 1 3 5 7}")
		equal(t, "STK-04/S7 another shop, "+string(group), s.lotsIn(t, branch, group), " of {0 0 0 0 0}")
	}
	equal(t, "STK-04/S3 today is sold, yesterday is not", s.take(t, owner, out(2, 1, 1)), "[{sale.sale_line:2 7 1}]")
}

func TestExpiringLot(t *testing.T) {
	s, pool := shelf(t)
	full := in(1, 1, 10, day(t, pool, 3))
	full.LotNo = new("MADE-UP")
	s.stocked(t, full, in(2, 2, 4, nil))
	equal(t, "STK-04/S4", s.move(t, owner, Movement{Ref: "stock.made_up:1", Type: QuarantineIn, Lot: 1, From: Sellable, To: Quarantined, Qty: 10, Reason: "สมมติ"},
		Movement{Ref: "stock.made_up:2", Type: QuarantineIn, Lot: 2, From: Sellable, To: Quarantined, Qty: 1, Reason: "สมมติ"}), "<nil>")
	if _, err := pool.Exec(t.Context(), "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref, reason) values (1, 1, 'quarantined', -4, 'adjust', 'stock.made_up:3', 'x'), (1, 1, 'to_destroy', 4, 'adjust', 'stock.made_up:3', 'x')"); err != nil {
		t.Fatal(err)
	}
	said := func(group stockapi.ExpiryGroup) string {
		lot := s.page(t, owner, group, nil).Lots[0]
		text := func(p *string) string {
			if p == nil {
				return "null"
			}
			return *p
		}
		return fmt.Sprint(lot.TradeName, "|", text(lot.StrengthText), "|", text(lot.LotNo), "|", text(lot.ExpiresOn), "|", lot.BaseUnit, "|", text(lot.StoragePlace), "|", lot.Sellable, "|", lot.Quarantined, "|", lot.ToDestroy)
	}
	equal(t, "STK-04/S4 STK-04/S5 STK-04/S7 the place of this shop", said(stockapi.Within30), "Made-up A|1 สมมติ|MADE-UP|"+*full.Expires+"|เม็ดสมมติ|A-2|0|6|4")
	equal(t, "STK-04/S5 not known", said(stockapi.Unknown), "Made-up B|null|null|null|ชิ้นสมมติ|null|3|1|0")
}

func TestExpiringPages(t *testing.T) {
	s, pool := shelf(t)
	// 250 lots of the same day, and as many whose day is not known.
	if _, err := pool.Exec(t.Context(), `insert into stock.lot (shop_id, product_id, exp_date) select 1, 1, case when n <= 250 then org.today() + 9 end from generate_series(1, 500) n;
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) select 1, n, 'sellable', 1, 'receive', 'purchase.made_up:' || n from generate_series(1, 500) n`); err != nil {
		t.Fatal(err)
	}
	for group, first := range map[stockapi.ExpiryGroup]int64{stockapi.Within30: 1, stockapi.Unknown: 251} {
		want, pages := first, 0
		for next := (*string)(nil); pages == 0 || next != nil; pages++ {
			got := s.page(t, owner, group, next)
			for _, lot := range got.Lots {
				if lot.Id != want {
					t.Fatalf("STK-04/S6 %s: lot %d on page %d, want %d", group, lot.Id, pages+1, want)
				}
				want++
			}
			if next = got.Next; pages == 0 { // the last lot of the page is sold before the next one is asked for
				if _, err := pool.Exec(t.Context(), "insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, $1::bigint, 'sellable', -1, 'sale', 'sale.made_up:' || $1::bigint)", want-1); err != nil {
					t.Fatal(err)
				}
			}
		}
		equal(t, "STK-04/S6 "+string(group), fmt.Sprint(want-first, " lots on ", pages, " pages"), "250 lots on 3 pages")
	}
	before, others := s.page(t, owner, stockapi.Within30, nil), s.page(t, owner, stockapi.Unknown, nil)
	if _, err := pool.Exec(t.Context(), `insert into stock.lot (shop_id, product_id, exp_date) values (1, 1, org.today());
		insert into stock.stock_movement (shop_id, lot_id, status, qty_delta, type, ref) values (1, 250, 'sellable', -1, 'sale', 'sale.made_up:501'), (1, 501, 'sellable', 1, 'receive', 'purchase.made_up:501')`); err != nil {
		t.Fatal(err)
	}
	after := s.page(t, owner, stockapi.Within30, before.Next)
	equal(t, "STK-04/S11 STK-04/S12 one goes and one comes: the counts, the version, that of the next page, and of another group", fmt.Sprint(before.Counts == after.Counts, before.Version == after.Version,
		after.Version == s.page(t, owner, stockapi.Within30, after.Next).Version, others.Version == s.page(t, owner, stockapi.Unknown, nil).Version), "true false true true")
	for _, wrong := range []stockapi.ListExpiringLotsParams{
		{Group: "made-up"}, {Group: stockapi.Within30, Page: new("")}, {Group: stockapi.Within30, Page: new("7")}, {Group: stockapi.Within30, Page: new("2026-02-31.7")},
		{Group: stockapi.Within30, Page: new(".7")}, {Group: stockapi.Unknown, Page: new("2026-12-31.7")}, {Group: stockapi.Unknown, Page: new(".x")},
		{Group: stockapi.Within30, Page: new("0000-01-01.7")}, {Group: stockapi.Within30, Page: new("2026-12-31.+7")}, {Group: stockapi.Within30, Page: new("2026-12-31.07")}, {Group: stockapi.Unknown, Page: new(".-7")}, {Group: stockapi.Unknown, Page: new(".0")},
	} {
		_, err := s.expiring(t.Context(), owner, wrong)
		equal(t, fmt.Sprintf("STK-04/S6 %+v", wrong), said(err), "problem: invalid")
	}
}
