package stock

import (
	"context"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockapi"
	"github.com/somprasongd/pharmaflow/internal/modules/stock/internal/stockdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mostBalances is a page of the list of products.
const mostBalances = 50

// balances says how many the shop of who has of each of these products. One that is only somewhere else looks like one that
// never came in.
func (s *Service) balances(ctx context.Context, who db.Actor, typed string) (out stockapi.ProductBalances, err error) {
	ids := []int64{}
	for each := range strings.SplitSeq(typed, ",") {
		id, err := strconv.ParseInt(each, 10, 64)
		if err != nil || len(ids) == mostBalances {
			return out, problem.Wrong(problem.Field{Name: "ids", Message: "ส่งเลขสินค้าคั่นด้วยจุลภาค ไม่เกิน 50 ตัว"})
		}
		ids = append(ids, id)
	}
	out.Balances = []stockapi.ProductBalance{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		rows, err := stockdb.New(r).ListBalances(ctx, stockdb.ListBalancesParams{Shop: who.Shop, Products: ids})
		for _, row := range rows {
			out.Balances = append(out.Balances, stockapi.ProductBalance{ProductId: row.ProductID, WasReceived: row.WasReceived, CanTake: row.CanTake, Expired: row.Expired,
				Quarantined: row.Quarantined, ToDestroy: row.ToDestroy, Backordered: row.Backordered})
		}
		return err
	})
	return out, err
}
