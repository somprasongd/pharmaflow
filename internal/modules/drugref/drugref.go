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
}

// FindIngredients finds them by ID or by Code. What is not in the register is not in the answer.
func (*Service) FindIngredients(ctx context.Context, r db.Reader, ids []int64, codes []string) ([]Ingredient, error) {
	found, err := drugrefdb.New(r).FindIngredients(ctx, drugrefdb.FindIngredientsParams{Ids: ids, Codes: codes})
	all := make([]Ingredient, 0, len(found))
	for _, i := range found {
		all = append(all, Ingredient{ID: i.ID, Main: i.MainID, Code: i.Code, Name: i.NameEn})
	}
	return all, err
}

// Codes are the short central lists that a product chooses from.
type Codes struct{ DosageForms, StrengthUnits, LegalClasses map[string]bool }

func (*Service) ListCodes(ctx context.Context, r db.Reader) (Codes, error) {
	found, err := drugrefdb.New(r).ListCodes(ctx)
	all := Codes{map[string]bool{}, map[string]bool{}, map[string]bool{}}
	lists := map[string]map[string]bool{"form": all.DosageForms, "unit": all.StrengthUnits, "class": all.LegalClasses}
	for _, c := range found {
		lists[c.List][c.Code] = true
	}
	return all, err
}

// ListLegalClasses gives the codes of the legal classes, the strictest first.
func (*Service) ListLegalClasses(ctx context.Context, r db.Reader) ([]string, error) {
	return drugrefdb.New(r).ListLegalClasses(ctx)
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
