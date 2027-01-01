package catalog

import (
	"context"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

var errMerged = problem.New(problem.Conflict, "merged", "สินค้านี้รวมเข้ากับสินค้าอื่นแล้ว จึงแก้ไม่ได้ เปิดสินค้านี้เพื่อดูว่ารวมกับตัวใด แล้วแก้ที่ตัวนั้น")

// Main is what somebody said that a product is the same thing as (catalog.product_merge). It counts as that one, and only bills and lots from before keep its own number.
type Main struct {
	Product, Unit int64 // one base unit of the merged product is as much as one Unit of this one
	Factor        int32 // of Unit
}

// TillProduct is a product from a till as it is now.
type TillProduct struct {
	Product          int64
	Main             *Main // without Unit. Nil: it counts as itself
	MainName, InUnit string
	WasChecked       bool // as in AddedFromTill
	Whys             []TillWhy
}

// FindFromTill gives what in.Device of this shop added, when it is there, with why people look at the next bill that says in of it. Nil: it is not there.
func FindFromTill(ctx context.Context, r db.Reader, in FromTill) (*TillProduct, error) {
	t, err := catalogdb.New(r).FindTillProduct(ctx, catalogdb.FindTillProductParams{Shop: r.Actor().Shop, Device: in.Device, TillID: pgtype.UUID{Bytes: in.ID, Valid: true}})
	if db.NoRow(err) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	its := TillProduct{Product: t.ProductID, WasChecked: t.WasChecked, Whys: in.whysAgain(t)}
	if t.MainID != nil {
		its.Main, its.MainName, its.InUnit = &Main{Product: *t.MainID, Factor: *t.MainFactor}, *t.MainName, *t.MainUnit
	}
	return &its, nil
}

// isOtherDrug: the main one is or may be a drug, and the till sold it as something else. Sold as a drug nothing was left out when that is none.
func isOtherDrug(kind, class *string, said *TillDrug) bool {
	return (kind == nil || *kind == drugKind) && (said == nil || !said.is(kind, class))
}

// CanMake reports whether AddFromTill could make a product of this, but for its barcode. isOfDrug: that is the barcode of a drug, so it would wait for a pharmacist.
func (s *Service) CanMake(ctx context.Context, r db.Reader, in FromTill) (can, isOfDrug bool, err error) {
	whys, err := s.cannotMake(ctx, r, in)
	if err != nil || len(whys) > 0 {
		return false, false, err
	}
	drug, err := in.drugOfBarcode(ctx, catalogdb.New(r), r.Actor().Shop)
	return true, drug != nil, err
}

// Replaced is a product that was merged, as a device that may still have it needs it.
type Replaced struct {
	Product int64
	TillID  *[16]byte // as in ForDevice
	Unit    int64     // these two as in Main
	Factor  int32
}

// lockProduct lets nobody else change or merge a product until the transaction ends, for who changes it. What was merged into another one stays as it was then.
func lockProduct(ctx context.Context, tx *db.Tx, id int64) error {
	if err := catalogdb.New(tx).LockProduct(ctx, id); err != nil {
		return err
	}
	return mayChange(ctx, tx, id)
}

func mayChange(ctx context.Context, r db.Reader, id int64) error {
	isMerged, err := catalogdb.New(r).IsMerged(ctx, id)
	if err == nil && isMerged {
		return errMerged
	}
	return err
}

// WhatToChange is WhatToLabel for who changes the labels of the product.
func (s *Service) WhatToChange(ctx context.Context, tx *db.Tx, id int64) (ToLabel, error) {
	if err := mayChange(ctx, tx, id); err != nil {
		return ToLabel{}, err
	}
	return s.WhatToLabel(ctx, tx, id)
}

// Merged is a product that counts as another one now.
type Merged struct {
	ID, Product, Into int64
	Unit              string // of Into, and one base unit of Product is as much
	Factor            int32  // of Unit
	Name              string
	Strength          *string
	NeedsClassifier   bool // only who may classify drugs splits them
	Waits             bool // by itself, until a pharmacist confirms it
	IsNoDrug          bool // by itself, and nothing stops the sale
	At                time.Time
	By                int64
}

// KeepMerged is MergedInto for who counts in these, as KeepUnits: nobody splits them until the transaction ends. Call it after KeepUnits for the products themselves.
func KeepMerged(ctx context.Context, tx *db.Tx, products []int64) ([]Merged, error) {
	found, err := MergedInto(ctx, tx, products)
	if err != nil || len(found) == 0 {
		return nil, err
	}
	ids := []int64{}
	for _, m := range found {
		ids = append(ids, m.Product)
	}
	if err := catalogdb.New(tx).KeepProducts(ctx, ids); err != nil {
		return nil, err
	}
	now, err := MergedInto(ctx, tx, products) // somebody may just have split one, or merged one that is not locked
	return slices.DeleteFunc(now, func(m Merged) bool { return !slices.Contains(ids, m.Product) }), err
}

// Counted is that a product counts, or counted, as another one.
type Counted struct {
	Product, Into int64
	Factor        int32 // so many base units of Into are one of Product
	Since         time.Time
	Until         *time.Time // nil: it still does
}

// EverMergedInto gives what counts or counted as these products.
func EverMergedInto(ctx context.Context, r db.Reader, products []int64) (all []Counted, err error) {
	rows, err := catalogdb.New(r).ListMergedEver(ctx, products)
	for _, m := range rows {
		one := Counted{Product: m.ProductID, Into: m.IntoID, Factor: m.Factor, Since: m.CreatedAt.Time}
		if m.UndoneAt.Valid {
			one.Until = &m.UndoneAt.Time
		}
		all = append(all, one)
	}
	return all, err
}

// MergedInto gives what is merged into these products, the first that was merged first.
func MergedInto(ctx context.Context, r db.Reader, products []int64) (all []Merged, err error) {
	rows, err := catalogdb.New(r).ListMergedInto(ctx, products)
	for _, m := range rows {
		all = append(all, Merged{m.ID, m.ProductID, m.IntoID, m.Unit, m.Factor, m.TradeName, m.StrengthText, m.NeedsClassifier, m.NeedsPharmacist, m.IsNoDrug, m.CreatedAt.Time, m.CreatedBy})
	}
	return all, err
}
