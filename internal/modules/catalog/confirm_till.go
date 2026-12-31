package catalog

import (
	"context"
	"slices"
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
	if r.Body.PriceSatang != nil && !org.CallerOf(ctx).May(org.EditPrices) {
		return nil, org.ErrForbidden
	}
	return catalogapi.ConfirmTillProduct204Response{}, h.s.confirmTillProduct(ctx, org.CallerOf(ctx).Actor, r.Id, *r.Body)
}

func (s *Service) tillProduct(ctx context.Context, who db.Actor, id int64) (out catalogapi.TillProduct, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := catalogdb.New(r)
		row, err := q.ReadTillProduct(ctx, catalogdb.ReadTillProductParams{Shop: who.Shop, Staff: who.Staff, Product: id})
		if db.NoRow(err) {
			return errNoProduct
		} else if err != nil {
			return err
		}
		adds, err := q.ListTillAdds(ctx, catalogdb.ListTillAddsParams{Shop: who.Shop, Product: id})
		if err != nil {
			return err
		}
		hasMore := len(adds) > 20 // the query asks for one more
		adds = adds[:min(len(adds), 20)]
		staff := []int64{}
		if row.LookedBy != nil {
			staff = append(staff, *row.LookedBy)
		}
		for _, a := range adds {
			if a.SaidBy != nil {
				staff = append(staff, *a.SaidBy)
			}
			if a.ClassBy != nil {
				staff = append(staff, *a.ClassBy)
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
		out = catalogapi.TillProduct{Adds: []catalogapi.TillAdd{}, LookedAt: timeOf(row.LookedAt), LookedBy: nameOf(row.LookedBy), HasMore: hasMore, MustScan: row.Waits && !row.MayConfirm}
		for _, a := range adds {
			out.Adds = append(out.Adds, catalogapi.TillAdd{ProductId: a.ProductID, Shop: shop.Name, Device: devices[a.FromDevice], SaidAt: timeOf(a.SaidAt), SaidBy: nameOf(a.SaidBy), Name: a.Name, Unit: a.UnitName, Satang: a.PriceSatang, Barcode: a.Barcode, ClassSaid: classSaid(a.ClassSaid, a.ClassAt)})
			if a.ClassSaid != nil {
				out.Adds[len(out.Adds)-1].ClassSaid.SaidBy = nameOf(a.ClassBy)
			}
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
		its, err := s.read(ctx, r, who.Shop, id)
		if err != nil {
			return err
		}
		out.LikeDrugs, out.IsNameCut, err = s.likeDrugs(ctx, r, its.details)
		return err
	})
	return out, err
}

// confirmTillProduct says that it is right as it is. Nobody saves over somebody else: who comes second hears of it. What it
// answers holds for all that was sent: when any of it is not so any more, nothing is saved.
func (s *Service) confirmTillProduct(ctx context.Context, who db.Actor, id int64, in catalogapi.TillProductConfirm) error {
	return s.changeUnits(ctx, who, id, in.Version, func(ctx context.Context, q *catalogdb.Queries, all units) (step, error) {
		row, err := q.ReadTillProduct(ctx, catalogdb.ReadTillProductParams{Shop: who.Shop, Staff: who.Staff, Product: id})
		if db.NoRow(err) {
			return step{}, errNoProduct
		} else if err != nil {
			return step{}, err
		}
		isIts := in.Barcode != nil && row.Barcode != nil && *in.Barcode == *row.Barcode
		withBarcode := isIts && row.MayConfirm
		barcodeOnly := in.Barcode != nil && in.BarcodeOnly
		isPrice, err := tillPriceIs(ctx, q, who.Shop, all, in.PriceSatang, row.PriceAt)
		if err != nil {
			return step{}, err
		}
		isMine := row.LookedAt.Valid && *row.LookedBy == who.Staff
		switch {
		case (isMine || barcodeOnly) && isPrice && (in.Barcode == nil && row.Version == in.Version || isIts && row.IsTheirs && row.Version == in.Version+1):
			return step{}, nil // sent again, because the first answer was lost, and nothing else was saved since
		case row.LookedAt.Valid && !isMine && !barcodeOnly:
			return step{}, errConfirmed
		case row.LookedAt.Valid != barcodeOnly, in.Barcode != nil && !withBarcode, !isPrice:
			return step{}, errChanged
		}
		action, why := productLooked, ""
		if in.PriceSatang == nil && !barcodeOnly {
			why = "ยังไม่ได้ดูราคาขาย"
		}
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
		}, false, why}, nil
	})
}

// tillPriceIs says whether one of the base unit costs that in this shop at a time.
func tillPriceIs(ctx context.Context, q *catalogdb.Queries, shop int64, all units, satang *int64, at pgtype.Timestamptz) (bool, error) {
	if satang == nil {
		return true, nil
	}
	base := all[slices.IndexFunc(all, func(u catalogdb.ListUnitsRow) bool { return u.IsBase })].ID
	rows, err := q.PricesFrom(ctx, catalogdb.PricesFromParams{Shop: shop, Units: []int64{base}, At: at})
	return slices.ContainsFunc(prices(rows).at(at.Time), func(p catalogdb.PricesFromRow) bool {
		return isRetail(p) && *p.PriceSatang == *satang
	}), err
}

// classSaid is the legal class that somebody said at a till, without who. Nil: nobody did.
func classSaid(class *string, at pgtype.Timestamptz) *catalogapi.ClassSaid {
	if class == nil {
		return nil
	}
	return &catalogapi.ClassSaid{LegalClass: *class, SaidAt: timeOf(at)}
}

func timeOf(at pgtype.Timestamptz) *time.Time {
	if !at.Valid {
		return nil
	}
	return &at.Time
}
