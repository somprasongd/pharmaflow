package catalog

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// ToLabel is what decides which label is for a product.
type ToLabel struct {
	Kind        *string // nil: nobody said it
	IsKit       bool
	Form, Route *string
	HasNone     bool // the shop said that there is no ingredient in it
	// Ingredients are all that are in it, in the register or not: without a Code. Nil: they are not all known.
	Ingredients []drugref.ItemIngredient
}

// WhatToLabel reads a product of the group. One that is not there is refused as in its details.
func (s *Service) WhatToLabel(ctx context.Context, r db.Reader, id int64) (ToLabel, error) {
	p, err := s.read(ctx, r, r.Actor().Shop, id)
	if err != nil {
		return ToLabel{}, err
	}
	d := p.details
	its := ToLabel{Kind: d.Kind, IsKit: d.IsKit, Form: d.DosageForm, Route: d.Route, HasNone: d.IngredientsKnown == catalogapi.IngredientsNone}
	if d.IngredientsKnown == catalogapi.IngredientsComplete {
		for _, i := range d.Ingredients {
			its.Ingredients = append(its.Ingredients, drugref.ItemIngredient{Code: orNone(i.Code), Strength: orNone(i.Strength), StrengthUnit: i.StrengthUnit, PerAmount: orNone(i.PerAmount), PerUnit: i.PerUnit})
		}
	}
	return its, nil
}

func orNone(known *string) string {
	if known == nil {
		return ""
	}
	return *known
}
