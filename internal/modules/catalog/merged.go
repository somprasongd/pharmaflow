package catalog

import (
	"context"
	"time"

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
	IsNoDrug          bool // by itself, and nothing stops the sale
	At                time.Time
	By                int64
}

// MergedInto gives what is merged into these products, the first that was merged first.
func MergedInto(ctx context.Context, r db.Reader, products []int64) (all []Merged, err error) {
	rows, err := catalogdb.New(r).ListMergedInto(ctx, products)
	for _, m := range rows {
		all = append(all, Merged{m.ID, m.ProductID, m.IntoID, m.Unit, m.Factor, m.TradeName, m.StrengthText, m.NeedsClassifier, m.IsNoDrug, m.CreatedAt.Time, m.CreatedBy})
	}
	return all, err
}
