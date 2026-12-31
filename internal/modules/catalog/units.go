package catalog

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/audit"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const (
	mostInUnit = 100_000 // a barcode of 8 digits that was scanned into the wrong field is more
	sameName   = "สินค้านี้มีหน่วยชื่อนี้แล้ว"
)

var (
	errNoUnit   = problem.New(problem.NotFound, "unit_not_found", "ไม่พบหน่วยนี้ในสินค้านี้ หรือเลิกใช้แล้ว")
	errBaseUnit = problem.New(problem.Conflict, "base_unit", "หน่วยฐานแก้ที่ฟอร์มสินค้า และเลิกใช้ไม่ได้")
)

func (h handlers) ListProductUnits(ctx context.Context, r catalogapi.ListProductUnitsRequestObject) (catalogapi.ListProductUnitsResponseObject, error) {
	all, err := h.s.units(ctx, org.CallerOf(ctx).Actor, r.Id)
	return catalogapi.ListProductUnits200JSONResponse(all), err
}

func (h handlers) AddProductUnit(ctx context.Context, r catalogapi.AddProductUnitRequestObject) (catalogapi.AddProductUnitResponseObject, error) {
	id, err := h.s.saveUnit(ctx, org.CallerOf(ctx).Actor, r.Id, 0, *r.Body)
	return catalogapi.AddProductUnit200JSONResponse{Id: id}, err
}

func (h handlers) ChangeProductUnit(ctx context.Context, r catalogapi.ChangeProductUnitRequestObject) (catalogapi.ChangeProductUnitResponseObject, error) {
	if r.Unit == 0 { // which would add one
		return nil, errNoUnit
	}
	id, err := h.s.saveUnit(ctx, org.CallerOf(ctx).Actor, r.Id, r.Unit, *r.Body)
	return catalogapi.ChangeProductUnit200JSONResponse{Id: id}, err
}

func (h handlers) RetireProductUnit(ctx context.Context, r catalogapi.RetireProductUnitRequestObject) (catalogapi.RetireProductUnitResponseObject, error) {
	return catalogapi.RetireProductUnit204Response{}, h.s.retireUnit(ctx, org.CallerOf(ctx).Actor, r.Id, r.Unit, r.Body.Version)
}

func (s *Service) units(ctx context.Context, who db.Actor, product int64) (out catalogapi.ProductUnits, err error) {
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		q := catalogdb.New(r)
		if out.Version, err = q.ProductVersion(ctx, product); db.NoRow(err) {
			return errNoProduct
		} else if err != nil {
			return err
		}
		units, err := q.ListUnits(ctx, product)
		if err != nil {
			return err
		}
		barcodes, err := q.ListBarcodes(ctx, catalogdb.ListBarcodesParams{Shop: who.Shop, Product: product})
		if err != nil {
			return err
		}
		name := namesOf(ctx, r)
		out.Units = []catalogapi.ProductUnit{}
		for _, u := range units {
			one := catalogapi.ProductUnit{Id: u.ID, Name: u.Name, Factor: u.Factor, IsBase: u.IsBase, Barcodes: []catalogapi.ProductBarcode{}}
			for _, b := range barcodes {
				if b.ProductUnitID != u.ID || b.IsRemoved {
					continue
				}
				shown := catalogapi.ProductBarcode{Id: b.ID, Barcode: b.Barcode, CanScan: b.CanScan}
				if b.ConfirmedBy != nil {
					if shown.ConfirmedBy, err = name(b.ConfirmedBy); err != nil {
						return err
					}
					shown.ConfirmedAt = &b.ConfirmedAt.Time
				}
				one.Barcodes = append(one.Barcodes, shown)
			}
			out.Units = append(out.Units, one)
		}
		return nil
	})
	return out, err
}

type units []catalogdb.ListUnitsRow

// find gives a unit in use that is not the base unit.
func (all units) find(id int64) (catalogdb.ListUnitsRow, error) {
	at := slices.IndexFunc(all, func(u catalogdb.ListUnitsRow) bool { return u.ID == id })
	if at < 0 {
		return catalogdb.ListUnitsRow{}, errNoUnit
	} else if all[at].IsBase {
		return catalogdb.ListUnitsRow{}, errBaseUnit
	}
	return all[at], nil
}

// hasName: another unit than this one has the name.
func (all units) hasName(name string, but int64) bool {
	return slices.ContainsFunc(all, func(u catalogdb.ListUnitsRow) bool {
		return u.ID != but && strings.EqualFold(u.Name, name)
	})
}

// step is one change of the units or barcodes of a product. Without save there is nothing to do, as when somebody sends
// again what was saved.
type step struct {
	action string
	save   func() error
	holds  bool   // it says what a unit is called or how many it holds. A pharmacist confirms that with a drug
	why    string // for the trace. "": there is nothing to say
}

// changeUnits locks a product and lets plan look at its units in use. version is the one that the person saw: when it is
// old, what plan refuses may be only because of that.
func (s *Service) changeUnits(ctx context.Context, who db.Actor, product int64, version int32, plan func(context.Context, *catalogdb.Queries, units) (step, error)) error {
	return s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.EditGoods); err != nil {
			return err
		}
		isPharmacist, err := mayClassify(ctx, tx)
		if err != nil {
			return err
		}
		q := catalogdb.New(tx)
		if err := lockProduct(ctx, tx, product); err != nil {
			return err
		}
		now, err := q.ProductVersion(ctx, product)
		if db.NoRow(err) {
			return errNoProduct
		} else if err != nil {
			return err
		}
		all, err := q.ListUnits(ctx, product)
		if err != nil {
			return err
		}
		next, err := plan(ctx, q, all)
		if _, refused := errors.AsType[*problem.Problem](err); err != nil && !refused {
			return err
		} else if err == nil && next.save == nil {
			return nil
		} else if version != now {
			return errChanged
		} else if err != nil {
			return err
		}
		waits := false
		if next.holds && !isPharmacist {
			if its, err := s.read(ctx, tx, who.Shop, product); err != nil {
				return err
			} else if waits, err = s.mayBeLimited(ctx, tx, its.details); err != nil {
				return err
			}
		}
		if err := audit.Do(ctx, tx, next.action, next.why); err != nil {
			return err
		}
		if err := next.save(); err != nil || next.action == productLooked { // that leaves the product as it is, so a bill that comes later is of the same
			return err
		}
		return q.NextVersion(ctx, catalogdb.NextVersionParams{ID: product, Holds: next.holds, MayClassify: isPharmacist, Waits: waits, By: who.Staff})
	})
}

// saveUnit adds a unit, or changes one that is not 0. It gives the number of the unit as it is now: a unit keeps its
// factor for ever, so another factor is another unit.
func (s *Service) saveUnit(ctx context.Context, who db.Actor, product, unit int64, in catalogapi.ProductUnitSave) (id int64, err error) {
	var wrong []problem.Field
	name, ok := org.Detail(&in.Name, 50)
	if !ok || name == nil {
		wrong = append(wrong, problem.Field{Name: "name", Message: "ใส่ชื่อหน่วย เช่น แผง ไม่เกิน 50 ตัวอักษร"})
	}
	if in.Factor < 2 || in.Factor > mostInUnit {
		wrong = append(wrong, problem.Field{Name: "factor", Message: fmt.Sprintf("ใส่จำนวนเต็มของหน่วยฐานที่อยู่ในหน่วยนี้ ตั้งแต่ 2 ถึง %d", mostInUnit)})
	}
	if len(wrong) > 0 {
		return 0, problem.Wrong(wrong...)
	}
	err = s.changeUnits(ctx, who, product, in.Version, func(ctx context.Context, q *catalogdb.Queries, all units) (step, error) {
		// What it would become is there already, also when the first answer was lost.
		if at := slices.IndexFunc(all, func(u catalogdb.ListUnitsRow) bool {
			return u.Name == *name && u.Factor == in.Factor && (unit == 0 || u.ID == unit || u.ReplacesID != nil && *u.ReplacesID == unit)
		}); at >= 0 {
			id = all[at].ID
			return step{}, nil
		}
		var now catalogdb.ListUnitsRow
		if unit != 0 {
			var err error
			if now, err = all.find(unit); err != nil {
				return step{}, err
			}
		}
		if all.hasName(*name, unit) {
			return step{}, problem.Wrong(problem.Field{Name: "name", Message: sameName})
		}
		if unit != 0 && now.Factor != in.Factor {
			if used, err := q.IsMain(ctx, catalogdb.IsMainParams{ID: product, Unit: &unit}); err != nil {
				return step{}, err
			} else if used {
				return step{}, errUnitMerged
			}
		}
		add := catalogdb.AddUnitParams{Product: product, Name: *name, Factor: in.Factor, By: who.Staff}
		if unit == 0 {
			return step{unitAdded, func() (err error) {
				id, err = q.AddUnit(ctx, add)
				return err
			}, true, ""}, nil
		}
		return step{unitChanged, func() (err error) {
			if id = unit; now.Factor == in.Factor {
				return q.RenameUnit(ctx, catalogdb.RenameUnitParams{ID: unit, Name: *name, By: who.Staff})
			}
			if err := q.RetireUnit(ctx, catalogdb.RetireUnitParams{ID: unit, By: who.Staff}); err != nil {
				return err
			}
			add.Replaces = &unit
			if id, err = q.AddUnit(ctx, add); err != nil {
				return err
			}
			return q.MoveBarcodes(ctx, catalogdb.MoveBarcodesParams{OldUnit: unit, NewUnit: id, By: who.Staff})
		}, true, ""}, nil // the name too: with two names swapped, each says what the other held
	})
	return id, err
}

func (s *Service) retireUnit(ctx context.Context, who db.Actor, product, unit int64, version int32) error {
	return s.changeUnits(ctx, who, product, version, func(ctx context.Context, q *catalogdb.Queries, all units) (step, error) {
		if _, err := all.find(unit); errors.Is(err, errNoUnit) { // sent again, never there, or another is in its place
			if was, err := q.WasUnit(ctx, catalogdb.WasUnitParams{Product: product, ID: unit}); err != nil || was {
				return step{}, err
			}
			return step{}, errNoUnit
		} else if err != nil {
			return step{}, err
		} else if used, err := q.IsMain(ctx, catalogdb.IsMainParams{ID: product, Unit: &unit}); err != nil {
			return step{}, err
		} else if used {
			return step{}, errUnitMerged
		}
		return step{unitRetired, func() error {
			if err := q.RemoveBarcodes(ctx, catalogdb.RemoveBarcodesParams{Unit: &unit, By: who.Staff}); err != nil {
				return err
			}
			return q.RetireUnit(ctx, catalogdb.RetireUnitParams{ID: unit, By: who.Staff})
		}, false, ""}, nil
	})
}

// mayRenameBase looks whether another unit has the name that the form gives the base unit.
func mayRenameBase(ctx context.Context, q *catalogdb.Queries, product int64, name string) error {
	all, err := q.ListUnits(ctx, product)
	if err == nil && units(all[1:]).hasName(name, 0) { // the first is the base unit
		return problem.Wrong(problem.Field{Name: "details.baseUnit", Message: sameName})
	}
	return err
}

// unitName tells the units of an item apart: the central data may have a box of 10 and a box of 100.
func unitName(item drugref.Item, u drugref.ItemUnit) string {
	for _, other := range item.Units {
		if other.Factor != u.Factor && strings.EqualFold(other.Name, u.Name) {
			return fmt.Sprintf("%s (%d %s)", u.Name, u.Factor, baseUnitOf(item))
		}
	}
	return u.Name
}

// Unit is one unit of a product, as a document that counts in it needs it.
type Unit struct {
	ID, Product int64
	Name        string
	Factor      int32
	Base        string // what the base unit is called: Factor of it are in this one
	IsRetired   bool
	Replaces    *int64 // the unit with another factor that it came in place of
	NeedsExpiry bool   // somebody has to look when nobody knows when a lot of the product expires
	Main        *Main  // of the product. Nil: it is itself
}

// KeepUnits is UnitsOf for who counts in one. Nobody changes a unit until the transaction ends, so who counts in it and who
// changes it, or merges the product, come one after the other.
func KeepUnits(ctx context.Context, tx *db.Tx, products []int64) ([]Unit, error) {
	if err := catalogdb.New(tx).KeepProducts(ctx, products); err != nil {
		return nil, err
	}
	return UnitsOf(ctx, tx, products)
}

// UnitsOf gives every unit of these products, also those that are retired. A product that is not of the group has none.
func UnitsOf(ctx context.Context, r db.Reader, products []int64) (all []Unit, err error) {
	rows, err := catalogdb.New(r).ListUnitsOf(ctx, products)
	for _, u := range rows {
		one := Unit{ID: u.ID, Product: u.ProductID, Name: u.Name, Factor: u.Factor, Base: u.BaseUnit, IsRetired: u.IsRetired, Replaces: u.ReplacesID, NeedsExpiry: u.NeedsExpiry}
		if u.IntoID != nil {
			one.Main = &Main{*u.IntoID, *u.IntoUnitID, *u.IntoFactor}
		}
		all = append(all, one)
	}
	return all, err
}

// ToAskAbout gives those of products for which who takes them is asked about allergies and the like: a drug or a herbal, or what may be one, as it is now.
func ToAskAbout(ctx context.Context, r db.Reader, products []int64) ([]int64, error) {
	return catalogdb.New(r).ListToAskAbout(ctx, products)
}

// AddedAfter gives those of these products and units that somebody added after a time.
func AddedAfter(ctx context.Context, r db.Reader, products, units []int64, at time.Time) (newProducts, newUnits []int64, err error) {
	rows, err := catalogdb.New(r).AddedAfter(ctx, catalogdb.AddedAfterParams{Products: products, Units: units, At: pgtype.Timestamptz{Time: at, Valid: true}})
	for _, row := range rows {
		if row.Unit > 0 {
			newUnits = append(newUnits, row.Unit)
		} else {
			newProducts = append(newProducts, row.Product)
		}
	}
	return newProducts, newUnits, err
}
