package label

import (
	"context"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// InUse is the labels of a product now. Texts: by the code of each, its words by their field. Chosen: those that a pharmacist chose for it, none when nobody did.
type InUse struct {
	Texts  map[string]map[string]string
	Chosen []string
}

// Now says what the labels of these products are now, to compare with what was printed. A product that the shop does not sell now is not in it.
func Now(ctx context.Context, r db.Reader, goods *catalog.Service, products []int64) (map[int64]InUse, error) {
	all, drugs, codes := map[int64]InUse{}, drugref.New(), []string{}
	if len(products) == 0 { // it would be all of them
		return all, nil
	}
	its, err := goods.ListToLabel(ctx, r, true, products...)
	if err != nil {
		return nil, err
	}
	made, err := choicesFor(ctx, r, its...)
	if err != nil {
		return nil, err
	}
	found, err := drugs.MatchLabels(ctx, r, formulasOf(its))
	if err != nil {
		return nil, err
	}
	for _, f := range found {
		codes = append(append(codes, f.Exact...), f.ToChoose...)
	}
	central, err := drugs.Labels(ctx, r, false, codes...)
	for n, f := range found {
		id := its[n].ID
		one := InUse{Texts: map[string]map[string]string{}}
		used, _ := made.written(id)
		for _, l := range central {
			if slices.Contains(f.Exact, l.Code) || slices.Contains(f.ToChoose, l.Code) {
				used = append(used, shown(l, false))
			}
		}
		for _, l := range used {
			one.Texts[l.Code] = wordsOf(l)
		}
		chosen, _ := made.of(id, f)
		for _, c := range chosen {
			one.Chosen = append(one.Chosen, c.Code)
		}
		all[id] = one
	}
	return all, err
}

// wordsOf is what goes on paper, as textsOf in label-choice.ts makes it.
func wordsOf(l labelapi.DrugLabel) map[string]string {
	words := map[string]string{}
	for _, n := range l.Lines {
		field := string(n.Field)
		words[field] = strings.TrimSpace(words[field] + " " + strings.TrimSpace(n.Text))
	}
	return words
}
