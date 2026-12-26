package catalog

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

const mostIngredients = 20

// choices are the lists that the form of a product chooses from.
func (s *Service) choices(ctx context.Context, who db.Actor) (out catalogapi.ProductChoices, err error) {
	var lists drugref.Codes
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		lists, err = s.drugs.ListCodes(ctx, r)
		return err
	})
	show := func(all []drugref.Choice) []catalogapi.ProductChoice {
		shown := []catalogapi.ProductChoice{}
		for _, c := range all {
			shown = append(shown, catalogapi.ProductChoice{Code: c.Code, NameTh: c.NameTh})
		}
		return shown
	}
	out = catalogapi.ProductChoices{DosageForms: show(lists.DosageForms), Routes: []catalogapi.ProductChoice{}, LegalClasses: []catalogapi.ProductChoice{}, StrengthUnits: show(lists.StrengthUnits)}
	for _, c := range show(lists.LegalClasses) {
		if c.Code != unknownClass {
			out.LegalClasses = append(out.LegalClasses, c)
		}
	}
	for _, code := range routes {
		out.Routes = append(out.Routes, catalogapi.ProductChoice{Code: code})
	}
	return out, err
}

func (s *Service) findIngredients(ctx context.Context, who db.Actor, q string) (out catalogapi.IngredientsFound, err error) {
	typed, ok := org.Detail(&q, 100)
	if !ok || typed == nil {
		return out, problem.Wrong(problem.Field{Name: "q", Message: "พิมพ์ชื่อตัวยาบางส่วน ไม่เกิน 100 ตัวอักษร"})
	}
	var found []drugref.Found
	err = s.db.Read(ctx, who, func(ctx context.Context, r db.Reader) error {
		found, err = s.drugs.SearchIngredients(ctx, r, *typed, mostIngredients+1)
		return err
	})
	if out.HasMore = len(found) > mostIngredients; out.HasMore {
		found = found[:mostIngredients]
	}
	out.Ingredients = []catalogapi.IngredientFound{}
	for _, i := range found {
		out.Ingredients = append(out.Ingredients, catalogapi.IngredientFound{Code: i.Code, Name: i.Name, NameTh: i.NameTh, FoundAs: i.As})
	}
	return out, err
}
