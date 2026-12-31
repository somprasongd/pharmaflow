package catalog

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogdb"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/log"
)

// likeDrugs finds the drugs whose name is in the names of a product, the nearest first. Nil: they could not be compared,
// which stops nothing else. isCut: as compareNames.
func (s *Service) likeDrugs(ctx context.Context, r db.Reader, d catalogapi.ProductDetails) (drugs *[]catalogapi.LikeDrug, isCut bool, err error) {
	if isDrug(d) {
		return &[]catalogapi.LikeDrug{}, false, nil
	}
	like, cut, err := compareNames(ctx, r, s.drugs, 2*time.Second, [][]*string{{&d.TradeName, d.NameTh, d.GenericName}})
	if like == nil {
		return nil, false, err
	}
	return &like[0], cut[0], nil
}

// mostLetters is how much of one clean name is compared. The names of the central data are shorter.
const mostLetters = 200

var errTooLong = errors.New("catalog: comparing the names took too long")

// compareNames does that for the names of many products at once, in their order. All of it together, here and in the database,
// may take as long as most. In place of a drug of the central data it gives those with that name that the shop has.
// isCut: a name of the product is longer than mostLetters, and only its beginning was compared.
func compareNames(ctx context.Context, r db.Reader, drugs *drugref.Service, most time.Duration, products [][]*string) (like [][]catalogapi.LikeDrug, isCut []bool, err error) {
	end := time.Now().Add(most)
	ask := func(fn func() error) error {
		left := time.Until(end).Milliseconds()
		if left < 1 { // and 0 is no limit
			return errTooLong
		}
		return errors.Join(r.TryWithin(ctx, fmt.Sprintf("%dms", left), fn))
	}
	var all []string
	var whose []int // of the names of the products, which come first in all
	for i, names := range products {
		for _, name := range names {
			if name != nil {
				all, whose = append(all, *name), append(whose, i)
			}
		}
	}
	failed, err := r.Try(ctx, func() (err error) {
		var own []catalogdb.ListNamesOfDrugsRow
		if err := ask(func() error { own, err = catalogdb.New(r).ListNamesOfDrugs(ctx, r.Actor().Shop); return err }); err != nil {
			return err
		}
		for _, one := range own {
			all = append(all, one.Names...)
		}
		var clean []drugref.Cleaned
		if err := ask(func() error { clean, err = drugs.CleanNames(ctx, r, all); return err }); err != nil {
			return err
		}
		names, within := make([][]string, len(products)), strings.Builder{}
		isCut = make([]bool, len(products))
		for i, name := range clean[:len(whose)] {
			if letters := []rune(name.Clean); len(letters) > mostLetters {
				name.Clean, isCut[whose[i]] = string(letters[:mostLetters]), true
			}
			names[whose[i]] = append(names[whose[i]], name.Clean)
			within.WriteString(drugref.Key(name.Clean) + "\n")
		}
		found := map[string][]catalogapi.LikeDrug{}
		for i, name := range clean[len(whose):] {
			one := own[i/3]
			for _, key := range []string{drugref.Key(name.Clean), drugref.Key(name.Short)} {
				found[key] = append(found[key], catalogapi.LikeDrug{Name: one.TradeName, Ingredient: one.GenericName, StrengthText: one.StrengthText, ProductId: &one.ID, IsTradeName: i%3 > 0})
			}
		}
		var central []drugref.Called
		if err := ask(func() error { central, err = drugs.FindNames(ctx, r, within.String()); return err }); err != nil {
			return err
		}
		for _, one := range central {
			if len(found[one.Key]) == 0 {
				found[one.Key] = []catalogapi.LikeDrug{{Name: one.Name, Ingredient: one.Ingredient, StrengthText: one.StrengthText, IsTradeName: one.IsTradeName}}
			}
		}
		like = make([][]catalogapi.LikeDrug, len(products))
		for i := range products {
			if time.Now().After(end) {
				return errTooLong
			}
			like[i] = nearest(names[i], found)
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	} else if failed != nil {
		log.Error(ctx, "the names of products could not be compared with those of drugs", log.Err(failed))
		return nil, nil, nil
	}
	return like, isCut, nil
}

// nearest gives each drug whose name is in one of these clean names once. Found has the drugs by their drugref.Key.
func nearest(names []string, found map[string][]catalogapi.LikeDrug) []catalogapi.LikeDrug {
	like, whole := []catalogapi.LikeDrug{}, strings.Join(names, "\n")
	for _, name := range names {
		for _, part := range drugref.PartsOf(name, func(key string) bool { return len(found[key]) > 0 }) {
			for _, one := range found[part.Key] {
				one.IsEveryday = drugref.IsEveryday(part.Text, whole)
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
