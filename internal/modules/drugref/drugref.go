// Package drugref looks after the central data that comes with the program: drugs and medical
// supplies to copy into the shop's own products, and the drug content. For now it compares new
// content with what the shop's pharmacist decided, and finds the ingredients and codes that other modules point at. The central tables
// are there, those of the shop come later (issue 26).
//
// Nothing here says that a drug is safe. Content that no pharmacist of the shop has checked may be
// used, and the program says that it is not checked (ADR 0037).
package drugref

import (
	"context"
	"slices"
	"time"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref/internal/drugrefdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

type Service struct{}

func New() *Service { return &Service{} }

// Ingredient is one line of the register of ingredients.
type Ingredient struct {
	ID   int64
	Main int64 // the ingredient that this one was merged into, or itself: two with the same Main are the same drug
	Code string
	Name string // in English
	// MergedAt is when this database heard that it was merged. Zero: it was not.
	MergedAt time.Time
}

// FindIngredients finds them by ID or by Code. What is not in the register is not in the answer.
func (*Service) FindIngredients(ctx context.Context, r db.Reader, ids []int64, codes []string) ([]Ingredient, error) {
	found, err := drugrefdb.New(r).FindIngredients(ctx, drugrefdb.FindIngredientsParams{Ids: ids, Codes: codes})
	all := make([]Ingredient, 0, len(found))
	for _, i := range found {
		all = append(all, Ingredient{ID: i.ID, Main: i.MainID, Code: i.Code, Name: i.NameEn, MergedAt: i.MergedAt.Time})
	}
	return all, err
}

// Choice is one code of a short central list.
type Choice struct {
	Code   string
	NameTh *string // nil: the central data has none
}

// Codes are the short central lists that a product chooses from, each in the order to show it.
type Codes struct{ DosageForms, StrengthUnits, LegalClasses []Choice }

func (*Service) ListCodes(ctx context.Context, r db.Reader) (all Codes, err error) {
	found, err := drugrefdb.New(r).ListCodes(ctx)
	lists := map[string]*[]Choice{"form": &all.DosageForms, "unit": &all.StrengthUnits, "class": &all.LegalClasses}
	for _, c := range found {
		*lists[c.List] = append(*lists[c.List], Choice{c.Code, orNil(c.NameTh)})
	}
	return all, err
}

// Has says whether code is in the list.
func Has(list []Choice, code string) bool {
	return slices.ContainsFunc(list, func(c Choice) bool { return c.Code == code })
}

// Found is an ingredient that somebody looked for.
type Found struct {
	Code, Name string
	NameTh     *string
	As         *string // the other name that was found, such as that of a salt. nil: one of the two above
}

// SearchIngredients finds at most most ingredients with typed somewhere in one of their names.
func (*Service) SearchIngredients(ctx context.Context, r db.Reader, typed string, most int32) ([]Found, error) {
	rows, err := drugrefdb.New(r).SearchIngredients(ctx, drugrefdb.SearchIngredientsParams{Typed: typed, Most: most})
	all := make([]Found, 0, len(rows))
	for _, i := range rows {
		all = append(all, Found{Code: i.Code, Name: i.NameEn, NameTh: i.NameTh, As: orNil(i.FoundAs)})
	}
	return all, err
}

func orNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// Condition is where the registration of an item says that it may be sold or used, such as only in hospitals. Nil: it says
// nothing about that.
func (*Service) Condition(ctx context.Context, r db.Reader, item int64) (*string, error) {
	return drugrefdb.New(r).ReadCondition(ctx, item)
}

// IsDrug says whether one of names is the trade name or generic name of a drug in the central data or the name of an
// ingredient, or registrationNo is that of a drug. Capitals, spaces and a strength at the end of either do not matter. A
// vitamin is an ingredient too.
func (*Service) IsDrug(ctx context.Context, r db.Reader, registrationNo *string, names ...string) (bool, error) {
	return drugrefdb.New(r).IsDrug(ctx, drugrefdb.IsDrugParams{RegistrationNo: registrationNo, Names: names})
}
