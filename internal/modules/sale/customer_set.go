package sale

import (
	"bytes"
	"context"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saledb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Whom a till can find without the server (test/scenarios/CUS-02.md, from S20 on). A till may be stolen, so it has only who was in its shop lately, and only who they are.

const (
	mostCustomers  = 20_000
	customerMonths = 12 // since somebody was here last
)

func (h handlers) GetCustomerSet(ctx context.Context, r saleapi.GetCustomerSetRequestObject) (saleapi.GetCustomerSetResponseObject, error) {
	out, err := h.s.customers(ctx, org.CallerOf(ctx).Actor, r.Params.Have, mostCustomers)
	if err != nil {
		return nil, err
	}
	return saleapi.GetCustomerSet200JSONResponse(out), nil
}

// customers is for the device of who. It has a queue of its own, so that no set to sell with waits for it. have: as for drugs.
func (s *Service) customers(ctx context.Context, who db.Actor, have *string, most int32) (out saleapi.CustomerSet, err error) {
	out = saleapi.CustomerSet{ShopId: who.Shop, DeviceId: who.Device}
	err = s.inTurnOf(ctx, &s.lists, who, func(ctx context.Context, r db.Reader) error {
		point, err := db.PointOf(ctx, r)
		if err != nil {
			return err
		}
		out.ServerTime = point.At
		since := point.At.AddDate(0, -customerMonths, 0)
		rows, err := saledb.New(r).CustomersSince(ctx, saledb.CustomersSinceParams{Shop: who.Shop, Since: pgtype.Timestamptz{Time: since, Valid: true}})
		if err != nil {
			return err
		}
		came := make([]customer.Came, len(rows))
		for i, row := range rows {
			came[i] = customer.Came{Key: row.CustomerKey, At: row.LastAt}
		}
		found, err := customer.ForDevice(ctx, r, came, since, most)
		if err != nil {
			return err
		}
		// Or the version would be another one whenever somebody comes again.
		slices.SortFunc(found, func(a, b customer.InShort) int { return bytes.Compare(a.Key.Bytes[:], b.Key.Bytes[:]) })
		all := make([]saleapi.CustomerInSet, len(found))
		for i, one := range found {
			all[i] = saleapi.CustomerInSet{Key: one.Key.Bytes, Name: one.Name, Phone: one.Phone}
			if len(one.Files) == 0 {
				continue
			}
			files := make([]saleapi.FileInSet, len(one.Files))
			for j, f := range one.Files {
				files[j] = saleapi.FileInSet{Key: f.Key.Bytes, Name: f.Name, Phone: f.Phone}
			}
			all[i].Files = &files
		}
		if out.Version, err = printOf(all); err == nil && (have == nil || *have != out.Version) {
			out.Customers = &all
		}
		return err
	})
	return out, err
}
