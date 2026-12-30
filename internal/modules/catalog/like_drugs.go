package catalog

import (
	"context"
	"reflect"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// likeDrugs finds the drugs whose name is in the names of a product, the nearest first. Nil: they could not be compared,
// which stops nothing else. In place of a drug of the central data it gives those with that name that the shop has.
func (s *Service) likeDrugs(ctx context.Context, r db.Reader, d catalogapi.ProductDetails) (*[]catalogapi.LikeDrug, error) {
	like := []catalogapi.LikeDrug{}
	if isDrug(d) {
		return &like, nil
	}
	var of [][]drugref.Part // of each name
	texts := []string{}
	for _, name := range []*string{&d.TradeName, d.NameTh, d.GenericName} {
		if name != nil {
			of = append(of, drugref.PartsOf(*name))
			for _, part := range of[len(of)-1] {
				texts = append(texts, part.Text)
			}
		}
	}
	found := map[string][]catalogapi.LikeDrug{}
	failed, err := r.Try(ctx, func() error {
		own, err := catalogdb.New(r).ListDrugsCalled(ctx, catalogdb.ListDrugsCalledParams{Shop: r.Actor().Shop, Texts: texts})
		if err != nil {
			return err
		}
		for _, one := range own {
			found[one.Text] = append(found[one.Text], catalogapi.LikeDrug{Name: one.TradeName, Ingredient: one.GenericName, StrengthText: one.StrengthText, ProductId: &one.ID, IsTradeName: one.IsTradeName})
		}
		central, err := s.drugs.FindNames(ctx, r, texts)
		for _, one := range central {
			if len(found[one.Text]) == 0 {
				found[one.Text] = []catalogapi.LikeDrug{{Name: one.Name, Ingredient: one.Ingredient, StrengthText: one.StrengthText, IsTradeName: one.IsTradeName}}
			}
		}
		return err
	})
	if err != nil {
		return nil, err
	} else if failed != nil {
		log.Error(ctx, "the name of a product could not be compared with those of drugs", log.Err(failed))
		return nil, nil
	}
	for _, parts := range of {
		var taken []drugref.Part
		for _, part := range parts {
			// Inside a longer name another one is there by chance.
			if len(found[part.Text]) == 0 || slices.ContainsFunc(taken, func(t drugref.Part) bool {
				return t.From < part.To && part.From < t.To && (t.From != part.From || t.To != part.To)
			}) {
				continue
			}
			taken = append(taken, part)
			for _, one := range found[part.Text] {
				one.IsEveryday = drugref.IsEveryday(part.Text)
				if !slices.ContainsFunc(like, func(o catalogapi.LikeDrug) bool {
					return o.Name == one.Name && reflect.DeepEqual(o.ProductId, one.ProductId)
				}) {
					like = append(like, one)
				}
			}
		}
	}
	slices.SortStableFunc(like, func(a, b catalogapi.LikeDrug) int {
		if a.IsEveryday == b.IsEveryday {
			return 0
		} else if b.IsEveryday {
			return -1
		}
		return 1
	})
	return &like, nil
}
