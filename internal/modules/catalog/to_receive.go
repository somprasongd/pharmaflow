package catalog

import (
	"cmp"
	"context"
	"slices"
	"strconv"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// mostToReceive is how many lines a receipt has.
const mostToReceive = 200

// toReceive is what the page that receives goods shows about products: no price, no barcode and nobody's name.
func (s *Service) toReceive(ctx context.Context, who db.Actor, typed string) (out []catalogapi.ProductToReceive, err error) {
	ids := []int64{}
	for each := range strings.SplitSeq(typed, ",") {
		id, err := strconv.ParseInt(each, 10, 64)
		if err != nil || len(ids) == mostToReceive {
			return nil, problem.Wrong(problem.Field{Name: "ids", Message: "ส่งเลขสินค้าคั่นด้วยจุลภาค ไม่เกิน 200 ตัว"})
		}
		ids = append(ids, id)
	}
	out = []catalogapi.ProductToReceive{}
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		names, err := catalogdb.New(r).ListNamesOf(ctx, ids)
		if err != nil {
			return err
		}
		units, err := UnitsOf(ctx, r, ids)
		if err != nil {
			return err
		}
		slices.SortFunc(units, func(a, b Unit) int { return cmp.Or(cmp.Compare(a.Factor, b.Factor), cmp.Compare(a.ID, b.ID)) })
		for _, p := range names {
			one := catalogapi.ProductToReceive{Id: p.ID, Version: p.Version, TradeName: p.TradeName, StrengthText: p.StrengthText, PictureId: p.PictureFileID, Units: []catalogapi.GoodsReceiptUnit{}}
			for _, u := range units {
				if u.Product == p.ID && !u.IsRetired {
					one.Units = append(one.Units, catalogapi.GoodsReceiptUnit{UnitId: u.ID, UnitName: u.Name, UnitFactor: u.Factor, BaseUnit: u.Base})
				}
			}
			out = append(out, one)
		}
		return nil
	})
	return out, err
}
