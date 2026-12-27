package stock

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const expiringOnPage = 100

// daysOf is how far the groups that look ahead go.
var daysOf = map[stockapi.ExpiryGroup]int32{stockapi.Within30: 30, stockapi.Within60: 60, stockapi.Within90: 90}

func pageAfter(day string, lot int64) string { return fmt.Sprintf("%s.%d", day, lot) }

// expiring reads one page of the lots of this shop that have something left. It says nothing about costs: some who may see it
// may not see those. A page is named after the last lot before it and the day of that lot, so it also goes on from there when
// that lot is sold out.
func (s *Service) expiring(ctx context.Context, who db.Actor, p stockapi.ListExpiringLotsParams) (out stockapi.ExpiringLotPage, err error) {
	if !p.Group.Valid() {
		return out, problem.Wrong(problem.Field{Name: "group", Message: "ไม่รู้จักกลุ่มนี้"})
	}
	ask := stockdb.ListExpiringParams{Shop: who.Shop, InGroup: string(p.Group), Within: daysOf[p.Group], Most: expiringOnPage + 1}
	if p.Page != nil {
		day, id, _ := strings.Cut(*p.Page, ".")
		after, _ := strconv.ParseInt(id, 10, 64)
		first, err := time.Parse(time.DateOnly, day)
		isDay := err == nil && first.Year() > 0 // PostgreSQL has no year 0
		if after < 1 || pageAfter(day, after) != *p.Page || isDay == (p.Group == stockapi.Unknown) || !isDay && day != "" {
			return out, problem.Wrong(problem.Field{Name: "page", Message: "เปิดหน้านี้ไม่ได้ เริ่มดูใหม่ตั้งแต่หน้าแรก"})
		}
		ask.After, ask.AfterDay = &after, known(day)
	}
	out.Lots = []stockapi.ExpiringLot{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := stockdb.New(r)
		today, err := org.Today(ctx, r)
		if err != nil {
			return err
		}
		ask.Today = today
		c, err := q.CountExpiring(ctx, stockdb.CountExpiringParams{Shop: who.Shop, Today: today, InGroup: ask.InGroup, Within: ask.Within})
		if err != nil {
			return err
		}
		out.AsOf, out.Version = c.AsOf.Time, c.Version
		out.Counts.Expired, out.Counts.Within30, out.Counts.Within60, out.Counts.Within90, out.Counts.Unknown = c.Expired, c.Within30, c.Within60, c.Within90, c.Unknown
		rows, err := q.ListExpiring(ctx, ask)
		if err != nil {
			return err
		}
		if len(rows) > expiringOnPage {
			rows = rows[:expiringOnPage]
			last := rows[expiringOnPage-1]
			out.Next = new(pageAfter(last.Expires, last.ID))
		}
		products := []int64{}
		for _, row := range rows {
			products = append(products, row.ProductID)
		}
		shelf, err := catalog.OnShelf(ctx, r, products)
		if err != nil {
			return err
		}
		for _, row := range rows {
			product, ok := shelf[row.ProductID]
			if !ok { // a lot that is left out would look as if there were none
				return fmt.Errorf("stock: nobody knows product %d of lot %d", row.ProductID, row.ID)
			}
			lot := stockapi.ExpiringLot{Id: row.ID, TradeName: product.TradeName, StrengthText: product.Strength, BaseUnit: product.BaseUnit, StoragePlace: product.Place,
				LotNo: row.LotNo, ExpiresOn: known(row.Expires), IsExpired: row.IsExpired, Sellable: row.Sellable, Quarantined: row.Quarantined, ToDestroy: row.ToDestroy}
			if row.Expires != "" {
				lot.DaysLeft = &row.DaysLeft
			}
			out.Lots = append(out.Lots, lot)
		}
		return nil
	})
	return out, err
}
