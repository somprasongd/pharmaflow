package catalog

import (
	"context"
	"errors"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog/internal/catalogapi"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// mostBottleMl is only there to find a typing mistake. The database has it too.
const mostBottleMl = 5000

// Dextromethorphan and Antihistamines are the ingredients of which the law limits how much one person gets at a time (gate 26, docs/design/04-legal.md section 6),
// by the code in the central data. The terminal has the same ones in packages/rules/src/gates/law.ts, and a test compares the two.
const Dextromethorphan = "ING-00221"

var Antihistamines = []string{"ING-00095", "ING-00155", "ING-00203", "ING-00238", "ING-00242", "ING-00252", "ING-00355", "ING-00605", "ING-00764"}

var limited = append([]string{Dextromethorphan}, Antihistamines...)

// counted is what gate 26 counts a drug with, besides the base unit, which is in gated.
func counted(d catalogapi.ProductDetails) catalogapi.ProductDetails {
	return catalogapi.ProductDetails{DosageForm: d.DosageForm, BottleMl: d.BottleMl}
}

// mayClassify says whether the one who saves may confirm a drug, and keeps it so until the transaction ends.
func mayClassify(ctx context.Context, tx *db.Tx) (bool, error) {
	err := org.LockRights(ctx, tx, org.Classify)
	if errors.Is(err, org.ErrForbidden) {
		return false, nil
	}
	return err == nil, err
}

// mayBeLimited says whether a drug is one that gate 26 counts, or may be one: a dangerous drug, or one without a class, with one of limited in it or
// without anybody knowing all that is in it. Only a pharmacist may say what it is counted with: the form, the bottle, what a unit is called and holds, and a base
// unit that the central data does not know. When somebody else does, it waits.
func (s *Service) mayBeLimited(ctx context.Context, r db.Reader, d catalogapi.ProductDetails) (bool, error) {
	if !isDrug(d) || d.LegalClass != nil && *d.LegalClass != "dangerous" {
		return false, nil
	}
	var codes []string
	for _, i := range d.Ingredients {
		if i.Code != nil {
			codes = append(codes, *i.Code)
		}
	}
	if d.IngredientsKnown != catalogapi.IngredientsComplete || len(codes) < len(d.Ingredients) {
		return true, nil
	}
	found, err := s.drugs.FindIngredients(ctx, r, nil, slices.Concat(codes, limited))
	return slices.ContainsFunc(found, func(its drugref.Ingredient) bool { // by the main one, as one of the two may have been merged into the other
		return slices.Contains(codes, its.Code) && slices.ContainsFunc(found, func(l drugref.Ingredient) bool { return l.Main == its.Main && slices.Contains(limited, l.Code) })
	}), err
}
