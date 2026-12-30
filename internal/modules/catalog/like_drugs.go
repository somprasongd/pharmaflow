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
	var names []string
	for _, name := range []*string{&d.TradeName, d.NameTh, d.GenericName} {
		if name != nil {
			names = append(names, *name)
		}
	}
	failed, err := r.TryWithin(ctx, "2s", func() error {
		own, err := catalogdb.New(r).ListNamesOfDrugs(ctx, r.Actor().Shop)
		if err != nil {
			return err
		}
		all, most := slices.Clone(names), len(names)
		for _, one := range own {
			all = append(all, one.Names...)
		}
		clean, err := s.drugs.CleanNames(ctx, r, all)
		if err != nil {
			return err
		}
		within := ""
		for i, name := range clean[:most] {
			names[i] = name.Clean
			within += drugref.Key(name.Clean) + "\n"
		}
		found := map[string][]catalogapi.LikeDrug{}
		for i, name := range clean[most:] {
			one := own[i/3]
			for _, key := range []string{drugref.Key(name.Clean), drugref.Key(name.Short)} {
				found[key] = append(found[key], catalogapi.LikeDrug{Name: one.TradeName, Ingredient: one.GenericName, StrengthText: one.StrengthText, ProductId: &one.ID, IsTradeName: i%3 > 0})
			}
		}
		central, err := s.drugs.FindNames(ctx, r, within)
		for _, one := range central {
			if len(found[one.Key]) == 0 {
				found[one.Key] = []catalogapi.LikeDrug{{Name: one.Name, Ingredient: one.Ingredient, StrengthText: one.StrengthText, IsTradeName: one.IsTradeName}}
			}
		}
		like = nearest(names, found)
		return err
	})
	if err != nil {
		return nil, err
	} else if failed != nil {
		log.Error(ctx, "the name of a product could not be compared with those of drugs", log.Err(failed))
		return nil, nil
	}
	return &like, nil
}

// nearest gives each drug whose name is in one of these clean names once. Found has the drugs by their drugref.Key.
func nearest(names []string, found map[string][]catalogapi.LikeDrug) []catalogapi.LikeDrug {
	like := []catalogapi.LikeDrug{}
	for _, name := range names {
		for _, part := range drugref.PartsOf(name, func(key string) bool { return len(found[key]) > 0 }) {
			for _, one := range found[part.Key] {
				one.IsEveryday = drugref.IsEveryday(part.Text)
				if at := slices.IndexFunc(like, func(o catalogapi.LikeDrug) bool {
					return o.Name == one.Name && reflect.DeepEqual(o.ProductId, one.ProductId)
				}); at < 0 {
					like = append(like, one)
				} else if like[at].IsEveryday && !one.IsEveryday {
					like[at] = one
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
	return like
}
