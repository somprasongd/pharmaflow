package catalog

import (
	"context"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var (
	errTaken     = problem.New(problem.Conflict, "barcode_taken", "บาร์โค้ดนี้ผูกกับหน่วยอื่นอยู่แล้ว ถ้าผูกผิด ให้ถอดออกจากหน่วยนั้นก่อน")
	errNoBarcode = problem.New(problem.NotFound, "barcode_not_found", "ไม่พบบาร์โค้ดนี้")
)

func (h handlers) AddProductBarcode(ctx context.Context, r catalogapi.AddProductBarcodeRequestObject) (catalogapi.AddProductBarcodeResponseObject, error) {
	added, at, err := h.s.addBarcode(ctx, org.CallerOf(ctx).Actor, r.Id, r.Unit, *r.Body)
	if errors.Is(err, errTaken) { // a problem never says what somebody typed, such as the name of a product
		return catalogapi.AddProductBarcode409JSONResponse{Code: errTaken.Code, Message: errTaken.Message, At: at}, nil
	}
	return catalogapi.AddProductBarcode200JSONResponse(added), err
}

func (h handlers) RemoveProductBarcode(ctx context.Context, r catalogapi.RemoveProductBarcodeRequestObject) (catalogapi.RemoveProductBarcodeResponseObject, error) {
	return catalogapi.RemoveProductBarcode204Response{}, h.s.removeBarcode(ctx, org.CallerOf(ctx).Actor, r.Id, r.Barcode, r.Body.Version)
}

func (h handlers) FindBarcode(ctx context.Context, r catalogapi.FindBarcodeRequestObject) (catalogapi.FindBarcodeResponseObject, error) {
	found, err := h.s.findBarcode(ctx, org.CallerOf(ctx).Actor, r.Params.Code)
	return catalogapi.FindBarcode200JSONResponse(found), err
}

// barcodeIn is what was typed without the spaces that are printed in it. The database knows which numbers are barcodes.
func barcodeIn(ctx context.Context, q *catalogdb.Queries, typed string) (code string, ok bool, err error) {
	code = strings.Join(strings.Fields(typed), "")
	if !utf8.ValidString(code) || strings.Contains(code, "\x00") { // PostgreSQL takes nothing else
		return code, false, nil
	}
	ok, err = q.IsBarcode(ctx, code)
	return code, ok, err
}

// digits is barcodeIn, and what is no barcode is a mistake in the field.
func digits(ctx context.Context, q *catalogdb.Queries, typed, field string) (string, error) {
	code, ok, err := barcodeIn(ctx, q, typed)
	if err != nil {
		return "", err
	} else if !ok {
		return "", problem.Wrong(problem.Field{Name: field, Message: "เลขบาร์โค้ดไม่ถูกต้อง ต้องเป็นตัวเลข 8, 12, 13 หรือ 14 หลัก ยิงหรือพิมพ์ใหม่"})
	}
	return code, nil
}

// FindProductsByBarcode gives the product that has this barcode now, also when nobody confirmed it, and those that were merged into it, which the bills from
// before that name. None: no product has it, or it is no barcode.
func FindProductsByBarcode(ctx context.Context, r db.Reader, typed string) ([]int64, error) {
	return catalogdb.New(r).FindProductsByBarcode(ctx, strings.Join(strings.Fields(typed), ""))
}

// Called is what a product is called and is now, whether somebody confirmed that or not. Of LegalClass and Kind nil is not known, or no drug.
type Called struct {
	Name             string
	Kind, LegalClass *string
	BarcodeOf        *string // only from CalledNow, of what was made from a bill: the drug that had its barcode
}

// CalledByBarcode is that of the products that have these barcodes now, by the barcode as it was given. What is no barcode, or of no product, is not there.
func CalledByBarcode(ctx context.Context, r db.Reader, typed []string) (map[string]Called, error) {
	codes, all := make([]string, len(typed)), map[string]Called{}
	for i, one := range typed {
		codes[i] = strings.Join(strings.Fields(one), "")
	}
	found, err := catalogdb.New(r).ListNamesByBarcode(ctx, codes)
	for _, f := range found {
		all[typed[f.Position-1]] = Called{Name: f.TradeName, Kind: f.Kind, LegalClass: f.LegalClass}
	}
	return all, err
}

// CalledNow is that of these products of the group, by their number.
func CalledNow(ctx context.Context, r db.Reader, products []int64) (map[int64]Called, error) {
	found, err := catalogdb.New(r).ListNamesOf(ctx, products)
	all := make(map[int64]Called, len(found))
	for _, f := range found {
		all[f.ID] = Called{f.TradeName, f.Kind, f.LegalClass, f.BarcodeOf}
	}
	return all, err
}

// addBarcode puts a barcode on a unit. Whoever does it confirms it, also one that was there. With errTaken at says where
// the number is.
func (s *Service) addBarcode(ctx context.Context, who db.Actor, product, unit int64, in catalogapi.ProductBarcodeAdd) (added catalogapi.ProductBarcodeAdded, at *catalogapi.BarcodePlace, err error) {
	err = s.changeUnits(ctx, who, product, in.Version, func(ctx context.Context, q *catalogdb.Queries, all units) (step, error) {
		at = nil // Write may run again
		if _, err := all.find(unit); err != nil && !errors.Is(err, errBaseUnit) {
			return step{}, err
		}
		code, err := digits(ctx, q, in.Barcode, "barcode")
		if err != nil {
			return step{}, err
		}
		// taken refuses the number when it is on another unit. there is empty when nobody has it.
		taken := func() (there catalogdb.FindBarcodeRow, err error) {
			there, err = q.FindBarcode(ctx, catalogdb.FindBarcodeParams{Shop: who.Shop, Code: code})
			if db.NoRow(err) {
				return there, nil
			} else if err == nil && there.UnitID != unit {
				at = &catalogapi.BarcodePlace{ProductId: there.ProductID, TradeName: there.TradeName, Unit: there.Unit}
				return there, errTaken
			}
			return there, err
		}
		there, err := taken()
		if err != nil {
			return step{}, err
		} else if there.ID != 0 {
			added = catalogapi.ProductBarcodeAdded{Id: there.ID, Barcode: there.Barcode}
			if there.IsConfirmed {
				return step{}, nil
			}
			return step{barcodeConfirmed, func() error {
				return q.ConfirmBarcode(ctx, catalogdb.ConfirmBarcodeParams{ID: there.ID, By: who.Staff})
			}, false, ""}, nil
		}
		return step{barcodeAdded, func() error {
			id, err := q.AddBarcode(ctx, catalogdb.AddBarcodeParams{Unit: unit, Barcode: code, By: who.Staff})
			if db.NoRow(err) { // somebody else was first, and has saved it now
				if _, err := taken(); err != nil {
					return err
				}
				return errChanged // and has taken it off again
			}
			added = catalogapi.ProductBarcodeAdded{Id: id, Barcode: code}
			return err
		}, false, ""}, nil
	})
	return added, at, err
}

func (s *Service) removeBarcode(ctx context.Context, who db.Actor, product, barcode int64, version int32) error {
	return s.changeUnits(ctx, who, product, version, func(ctx context.Context, q *catalogdb.Queries, _ units) (step, error) {
		all, err := q.ListBarcodes(ctx, catalogdb.ListBarcodesParams{Shop: who.Shop, Product: product})
		if err != nil {
			return step{}, err
		}
		at := slices.IndexFunc(all, func(b catalogdb.ListBarcodesRow) bool { return b.ID == barcode })
		if at < 0 {
			return step{}, errNoBarcode
		} else if all[at].IsRemoved {
			if slices.ContainsFunc(all, func(b catalogdb.ListBarcodesRow) bool { return !b.IsRemoved && b.Gtin == all[at].Gtin }) { // put on the product again
				return step{}, errNoBarcode
			}
			return step{}, nil
		}
		return step{barcodeRemoved, func() error {
			return q.RemoveBarcodes(ctx, catalogdb.RemoveBarcodesParams{ID: &barcode, By: who.Staff})
		}, false, ""}, nil
	})
}

// findBarcode says what a barcode is on. Everybody who unlocked the device may ask, as with products. It never gives
// something like it instead.
func (s *Service) findBarcode(ctx context.Context, who db.Actor, typed string) (out catalogapi.BarcodeFound, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := catalogdb.New(r)
		code, err := digits(ctx, q, typed, "code")
		if err != nil {
			return err
		}
		row, err := q.FindBarcode(ctx, catalogdb.FindBarcodeParams{Shop: who.Shop, Code: code})
		if db.NoRow(err) {
			return errNoBarcode
		} else if err != nil {
			return err
		}
		now, err := q.Clock(ctx)
		if err != nil {
			return err
		}
		price, err := s.pricesOf(ctx, r, now.Time, false, []Bought{{row.UnitID, 1}})
		if err != nil {
			return err
		}
		states, err := s.retailStates(ctx, r, []int64{row.ProductID})
		if err != nil {
			return err
		}
		sells := len(row.CannotSell) == 0
		out = catalogapi.BarcodeFound{UnitId: row.UnitID, Unit: row.Unit, Factor: row.Factor, IsConfirmed: row.IsConfirmed, CanScan: row.CanScan, CanSell: sells && row.CanScan,
			Product: catalogapi.ProductToSell{Id: row.ProductID, TradeName: row.TradeName, NameTh: row.NameTh, GenericName: row.GenericName, StrengthText: row.StrengthText, Kind: row.Kind,
				LegalClass: row.LegalClass, BaseUnit: row.BaseUnit, StoragePlace: row.StoragePlace, CanSell: sells, CannotSellBecause: reasons(row.CannotSell), IsChecked: row.IsChecked, PictureId: row.PictureFileID, PictureToCheck: row.PictureToCheck, Version: row.Version, Price: new(states[row.ProductID])}}
		out.PriceSatang = price[0].Total
		return nil
	})
	return out, err
}
