package catalog

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Shelved is what somebody needs to find a product on the shelf and count it. Null: not known.
type Shelved struct {
	TradeName, BaseUnit string
	Strength, Place     *string // Place is where this shop keeps it
}

// OnShelf gives these products by their number. One that is not of the group is left out.
func OnShelf(ctx context.Context, r db.Reader, products []int64) (map[int64]Shelved, error) {
	rows, err := catalogdb.New(r).ListOnShelf(ctx, catalogdb.ListOnShelfParams{Shop: r.Actor().Shop, Products: products})
	all := map[int64]Shelved{}
	for _, p := range rows {
		all[p.ID] = Shelved{TradeName: p.TradeName, BaseUnit: p.BaseUnit, Strength: p.StrengthText, Place: p.StoragePlace}
	}
	return all, err
}
