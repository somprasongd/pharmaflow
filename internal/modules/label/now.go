package label

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/label/internal/labelapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// InUse is the labels of a product now. Texts: by the code of each, its words by their field. IsToChooseAgain: as a device is told of the product.
type InUse struct {
	Texts           map[string]map[string]string
	Chosen          []Chosen
	IsToChooseAgain bool
}

// Chosen is a label that a pharmacist chose for a product. For: any, adult or child. Of: for whom its own text is, from and below an age in months.
type Chosen struct {
	Code, For, Of string
	IsForSymptom  bool
	From, Below   *int32
}

// childUntil is in months, as in label-choice.ts.
const childUntil = 12 * 12

// IsOtherChosen says whether the usual label for somebody of this age is another one than code, by the rules of choicesOf in label-choice.ts. Nobody knows for
// which symptom a label was printed, or the age when both are nil: when code may be the one that was chosen for that, it is not said.
func (its InUse) IsOtherChosen(code string, years, months *int32) bool {
	isKnown, whom, usual := years != nil || months != nil, "any", ""
	least := *cmp.Or(years, new(int32))*12 + *cmp.Or(months, new(int32))
	most := least
	if months == nil {
		most += 11
	}
	if isKnown && least < childUntil {
		whom = "child"
	} else if isKnown {
		whom = "adult"
	}
	for _, c := range its.Chosen {
		isTheirs := c.For == "any" || c.For == whom
		if c.Code == code && (!isKnown || isTheirs && c.IsForSymptom) {
			return false
		}
		isNever := isKnown && (c.From != nil && most < *c.From || c.Below != nil && least >= *c.Below || whom == "child" && c.Of == "adult" || whom == "adult" && c.Of == "child" && c.Below == nil)
		if isTheirs && !c.IsForSymptom && !isNever && (usual == "" || c.For == whom) {
			usual = c.Code
		}
	}
	return usual != "" && usual != code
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
		used, isOld := made.written(id)
		for _, l := range central {
			if slices.Contains(f.Exact, l.Code) || slices.Contains(f.ToChoose, l.Code) {
				used = append(used, shown(l, false))
			}
		}
		chosen, again := made.of(id, f)
		one.IsToChooseAgain = isOld || len(again) > 0
		for _, l := range used {
			one.Texts[l.Code] = wordsOf(l)
			for _, c := range chosen {
				if c.Code == l.Code {
					one.Chosen = append(one.Chosen, Chosen{c.Code, string(c.Audience), string(l.Audience), c.Symptom != nil, l.MinAgeMonths, l.MaxAgeMonths})
				}
			}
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
