package catalog

import (
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Drugs is what a device checks drugs with: what is in each product that the shop sells and has not suspended, and the
// central data about that.
type Drugs struct {
	Products []ProductDrugs
	Central  drugref.ForDevice
}

type ProductDrugs struct {
	ID          int64
	Known       string  // none, unknown, partial or complete
	Ingredients []int64 // the main ones, each once
	Area        *string // where it works. Nil: not known, or not one place
	IsChecked   bool    // a pharmacist confirmed what is in it, as it is now
}

func DrugsForDevice(ctx context.Context, r db.Reader) (all Drugs, err error) {
	if all.Central, err = drugref.ReadForDevice(ctx, r); err != nil {
		return all, err
	}
	rows, err := catalogdb.New(r).ListDrugsForDevice(ctx, r.Actor().Shop)
	for _, p := range rows {
		one := ProductDrugs{ID: p.ID, Known: "partial", Ingredients: []int64{}, IsChecked: p.IsChecked}
		switch {
		case p.HasIngredient == nil:
			one.Known = "unknown"
		case !*p.HasIngredient:
			one.Known = "none"
		case !p.HasAny: // it has some, and nobody said which
			one.Known = "unknown"
		case p.IngredientsComplete && p.AllMatched:
			one.Known = "complete"
		}
		for _, id := range p.IngredientIds {
			if main := all.Central.MainOf[id]; !slices.Contains(one.Ingredients, main) {
				one.Ingredients = append(one.Ingredients, main)
			}
		}
		if !p.IsKit {
			one.Area = all.Central.AreaOf(p.DosageForm, p.Route)
		}
		all.Products = append(all.Products, one)
	}
	return all, err
}
