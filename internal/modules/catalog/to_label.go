package catalog

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// LabelKeys gives for each product that this shop sells and has not suspended a text that is another one whenever what decides its label is, or what is printed with that. Both
// sets that a device keeps have it, so that it never puts the label of one version of a product with the strength of another.
func LabelKeys(ctx context.Context, r db.Reader) (map[int64]string, error) {
	rows, err := catalogdb.New(r).ListLabelKeys(ctx, r.Actor().Shop)
	keys := make(map[int64]string, len(rows))
	for _, p := range rows {
		keys[p.ID] = p.Key
	}
	return keys, err
}

// ToLabel is what decides which label is for a product.
type ToLabel struct {
	ID          int64
	Version     int32
	Kind        *string // nil: nobody said it
	IsKit       bool
	Form, Route *string
	HasNone     bool // the shop said that there is no ingredient in it
	// Ingredients are all that are in it, in the register or not: without a Code. Nil: they are not all known.
	Ingredients []drugref.ItemIngredient
	// Said is all else that may say what is in it and how strong it is: the names, the registration number and the strength in words. Nil: Ingredients say it all.
	Said []*string
}

// WhatToLabel reads a product of the group. One that is not there is refused as in its details.
func (s *Service) WhatToLabel(ctx context.Context, r db.Reader, id int64) (ToLabel, error) {
	all, err := s.ListToLabel(ctx, r, false, id)
	if err != nil {
		return ToLabel{}, err
	} else if len(all) == 0 {
		return ToLabel{}, errNoProduct
	}
	return all[0], nil
}

// Described is a product as its details say it now, in JSON, for who keeps it with words that somebody copied from it.
func (s *Service) Described(ctx context.Context, r db.Reader, id int64) (version int32, details []byte, err error) {
	its, err := s.read(ctx, r, r.Actor().Shop, id)
	if err != nil {
		return 0, nil, err
	}
	// The ingredients are read after the version, so somebody may have saved both in between.
	if now, err := s.read(ctx, r, r.Actor().Shop, id); err != nil {
		return 0, nil, err
	} else if now.version != its.version {
		return s.Described(ctx, r, id)
	}
	details, err = json.Marshal(its.details)
	return its.version, details, err
}

// ListToLabel reads these products of the group, or for no id all of them. onlySold: only what this shop sells and has not suspended. It asks the database as often for one as for thousands.
func (s *Service) ListToLabel(ctx context.Context, r db.Reader, onlySold bool, ids ...int64) ([]ToLabel, error) {
	q := catalogdb.New(r)
	rows, err := q.ListToLabel(ctx, catalogdb.ListToLabelParams{Shop: r.Actor().Shop, OnlySold: onlySold, Products: append([]int64{}, ids...)})
	if err != nil {
		return nil, err
	}
	all, at, whole := make([]ToLabel, 0, len(rows)), map[int64]int{}, []int64{}
	for n, p := range rows {
		all = append(all, ToLabel{ID: p.ID, Version: p.Version, Kind: p.Kind, IsKit: p.IsKit, Form: p.DosageForm, Route: p.Route, HasNone: p.HasIngredient != nil && !*p.HasIngredient,
			Said: []*string{&p.TradeName, p.NameTh, p.GenericName, p.RegistrationNo, p.StrengthText}})
		if at[p.ID] = n; p.HasIngredient != nil && *p.HasIngredient && p.IngredientsComplete {
			whole = append(whole, p.ID)
		}
	}
	items, err := q.ListIngredients(ctx, whole)
	if err != nil {
		return nil, err
	}
	var known []int64
	for _, i := range items {
		if i.IngredientID != nil {
			known = append(known, *i.IngredientID)
		}
	}
	found, err := s.drugs.FindIngredients(ctx, r, known, nil)
	codes := map[int64]string{}
	for _, f := range found {
		codes[f.ID] = f.Code
	}
	for _, i := range items {
		its, one := &all[at[i.ProductID]], drugref.ItemIngredient{Strength: i.Strength, StrengthUnit: i.StrengthUnit, PerAmount: i.PerAmount, PerUnit: i.PerUnit}
		if i.IngredientID != nil {
			one.Code = codes[*i.IngredientID]
		}
		its.Ingredients = append(its.Ingredients, one)
	}
	for n, its := range all {
		if len(its.Ingredients) > 0 && !slices.ContainsFunc(its.Ingredients, func(i drugref.ItemIngredient) bool { return i.Strength == "" }) {
			all[n].Said = nil
		}
	}
	return all, err
}
