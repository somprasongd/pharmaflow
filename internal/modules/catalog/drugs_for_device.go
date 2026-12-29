package catalog

import (
	"context"
	"slices"
	"time"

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

// Contents is what is in a product, of some ingredients that were asked for, and what gate 26 counts it with.
type Contents struct {
	Has        map[string]bool // by the code that was asked for, also when it was merged into another one. Only those that it surely has
	IsAllKnown bool            // so it has none of the others
	Count      int             // how many are known, as Ingredients of ProductDrugs has them
	Since      map[string]bool // those of Has that nobody could know at the time that was asked for: they were only merged after it
	Form       *string         // a code of the central data. Nil: not known
	BaseUnit   string          // what the shop calls it
	BottleMl   *int32          // in one of the base unit. Nil: not known
}

// WhatIsIn looks for the ingredients with these codes in products as they are now, for something that happened at a time. One that the register does not have leaves nothing all known.
func WhatIsIn(ctx context.Context, r db.Reader, at time.Time, products []int64, codes ...string) (map[int64]Contents, error) {
	rows, err := catalogdb.New(r).ListContents(ctx, products)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for _, p := range rows {
		ids = append(ids, p.IngredientIds...)
	}
	found, err := drugref.New().FindIngredients(ctx, r, ids, codes)
	if err != nil {
		return nil, err
	}
	its, asked := map[int64]drugref.Ingredient{}, map[string]drugref.Ingredient{}
	for _, i := range found {
		its[i.ID] = i
		if slices.Contains(codes, i.Code) {
			asked[i.Code] = i
		}
	}
	all := make(map[int64]Contents, len(rows))
	for _, p := range rows {
		mains := map[int64]bool{}
		for _, id := range p.IngredientIds {
			mains[its[id].Main] = true
		}
		one := Contents{Has: map[string]bool{}, IsAllKnown: p.IsAllKnown && len(asked) == len(codes), Count: len(mains),
			Since: map[string]bool{}, Form: p.DosageForm, BaseUnit: p.BaseUnit, BottleMl: p.BottleMl}
		for code, of := range asked {
			one.Has[code] = mains[of.Main]
			one.Since[code] = mains[of.Main] && !slices.ContainsFunc(p.IngredientIds, func(id int64) bool {
				return id == of.ID || its[id].Main == of.Main && !its[id].MergedAt.After(at) && !of.MergedAt.After(at)
			})
		}
		all[p.ID] = one
	}
	return all, nil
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
