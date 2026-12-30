package catalog

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errConfirmed = problem.New(problem.Conflict, "already_confirmed", "มีคนยืนยันสินค้านี้ไปก่อนแล้ว")

func (h handlers) GetTillProduct(ctx context.Context, r catalogapi.GetTillProductRequestObject) (catalogapi.GetTillProductResponseObject, error) {
	found, err := h.s.tillProduct(ctx, org.CallerOf(ctx).Actor, r.Id)
	return catalogapi.GetTillProduct200JSONResponse(found), err
}

func (h handlers) ConfirmTillProduct(ctx context.Context, r catalogapi.ConfirmTillProductRequestObject) (catalogapi.ConfirmTillProductResponseObject, error) {
	return catalogapi.ConfirmTillProduct204Response{}, h.s.confirmTillProduct(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}

func (s *Service) tillProduct(ctx context.Context, who db.Actor, id int64) (out catalogapi.TillProduct, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := catalogdb.New(r)
		row, err := q.ReadTillProduct(ctx, catalogdb.ReadTillProductParams{Shop: who.Shop, Product: id})
		if db.NoRow(err) {
			return errNoProduct
		} else if err != nil {
			return err
		}
		adds, err := q.ListTillAdds(ctx, catalogdb.ListTillAddsParams{Shop: who.Shop, Product: id})
		if err != nil {
			return err
		}
		staff := []int64{}
		if row.LookedBy != nil {
			staff = append(staff, *row.LookedBy)
		}
		for _, a := range adds {
			if a.SaidBy != nil {
				staff = append(staff, *a.SaidBy)
			}
		}
		people, err := org.NamesHere(ctx, r, staff)
		if err != nil {
			return err
		}
		nameOf := func(id *int64) *string {
			if id == nil || people[*id] == "" {
				return nil
			}
			return new(people[*id])
		}
		devices, err := org.DeviceNames(ctx, r)
		if err != nil {
			return err
		}
		shop, err := org.PrintedOf(ctx, r)
		if err != nil {
			return err
		}
		out = catalogapi.TillProduct{Adds: []catalogapi.TillAdd{}, LookedAt: timeOf(row.LookedAt), LookedBy: nameOf(row.LookedBy)}
		for _, a := range adds {
			out.Adds = append(out.Adds, catalogapi.TillAdd{ProductId: a.ProductID, Shop: shop.Name, Device: devices[a.FromDevice], SaidAt: timeOf(a.SaidAt), SaidBy: nameOf(a.SaidBy), Name: a.Name, Unit: a.UnitName, Satang: a.PriceSatang, Barcode: a.Barcode})
		}
		if row.MayConfirm {
			out.ToConfirm = row.Barcode
		}
		if row.Barcode != nil && len(adds) > 0 && adds[0].ProductID == id { // it may have been taken off here since
			at, err := q.FindBarcode(ctx, catalogdb.FindBarcodeParams{Shop: who.Shop, Code: *row.Barcode})
			if err != nil && !db.NoRow(err) {
				return err
			} else if err == nil && at.ProductID != id {
				out.BarcodeAt = &catalogapi.BarcodePlace{ProductId: at.ProductID, TradeName: at.TradeName, Unit: at.Unit}
			}
		}
		return nil
	})
	return out, err
}

// confirmTillProduct says that it is right as it is. Nobody saves over somebody else: who comes second hears of it.
func (s *Service) confirmTillProduct(ctx context.Context, who db.Actor, id int64, in catalogapi.TillProductConfirm) error {
	return s.changeUnits(ctx, who, id, in.Version, func(ctx context.Context, q *catalogdb.Queries, _ units) (step, error) {
		row, err := q.ReadTillProduct(ctx, catalogdb.ReadTillProductParams{Shop: who.Shop, Product: id})
		if db.NoRow(err) {
			return step{}, errNoProduct
		} else if err != nil {
			return step{}, err
		}
		withBarcode := row.MayConfirm && in.Barcode != nil && *in.Barcode == *row.Barcode
		if row.LookedAt.Valid && !withBarcode {
			if *row.LookedBy == who.Staff { // sent again, because the first answer was lost
				return step{}, nil
			}
			return step{}, errConfirmed
		}
		action := productLooked
		if row.LookedAt.Valid {
			action = barcodeConfirmed
		} else if withBarcode {
			action = productRight
		}
		return step{action, func() error {
			if withBarcode {
				if err := q.ConfirmBarcode(ctx, catalogdb.ConfirmBarcodeParams{ID: *row.BarcodeID, By: who.Staff}); err != nil {
					return err
				}
			}
			return q.LookAtTillProduct(ctx, catalogdb.LookAtTillProductParams{Product: id, By: who.Staff})
		}, false}, nil
	})
}

func timeOf(at pgtype.Timestamptz) *time.Time {
	if !at.Valid {
		return nil
	}
	return &at.Time
}
