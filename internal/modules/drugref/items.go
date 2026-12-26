package drugref

import (
	"cmp"
	"context"
	"slices"

	"github.com/somprasongd/pharmaflow/internal/modules/drugref/internal/drugrefdb"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

// Item is one that a shop can copy, as the newest data has it. Nil is not known, and no pharmacist has checked any of it.
type Item struct {
	ID, Revision, Release int64 // Release: the newest there is
	Discontinued          bool
	Kind, TradeName       string // the trade name may be in Thai
	NameTh, GenericName   *string
	StrengthText          *string
	DosageForm, Route     *string
	Manufacturer          *string
	RegistrationNo        *string
	LegalClass            *string // the stricter of the next two
	RegisteredClass       *string
	LabelClass            *string // of the draft of the label for this formula and strength
	Condition             *string // where it may be sold, such as only in hospitals
	IsKit                 bool
	HasIngredient         *bool // true without Ingredients: it has some, and nobody knows which
	IngredientsComplete   bool
	Ingredients           []ItemIngredient
	Units                 []ItemUnit // smallest first. It may have none, or none that is the base
}

// ItemIngredient has its numbers as text, "" when not known.
type ItemIngredient struct {
	Code                  string
	Strength, PerAmount   string
	StrengthUnit, PerUnit *string
}

type ItemUnit struct {
	Name   string
	Factor int32 // how many of the base unit
	IsBase bool
}

// FindItems gives the numbers of the items that are still in use and have every one of words in their names or
// ingredients, or typed as their registration number. It skips so many and gives most at most.
func (*Service) FindItems(ctx context.Context, r db.Reader, typed string, words []string, skip int64, most int32) ([]int64, error) {
	return drugrefdb.New(r).FindItems(ctx, drugrefdb.FindItemsParams{Typed: typed, Words: words, Skip: skip, Most: most})
}

// ListItems reads items in the order of ids. What is not there, or is only the generic of others, is not in the answer.
func (*Service) ListItems(ctx context.Context, r db.Reader, ids []int64) ([]Item, error) {
	q := drugrefdb.New(r)
	rows, err := q.ReadItems(ctx, ids)
	if err != nil {
		return nil, err
	}
	all, revisions := make([]Item, 0, len(rows)), make([]int64, 0, len(rows))
	for _, i := range rows {
		revisions = append(revisions, i.RevisionID)
		class, ofLabel := i.RegisteredClass, orNil(i.LabelClass)
		if class == nil || i.LabelIsStricter {
			class = ofLabel
		}
		all = append(all, Item{ID: i.ID, Revision: i.RevisionID, Release: i.ReleaseID, Discontinued: i.Status != "active", Kind: i.Kind, TradeName: i.TradeName, NameTh: i.NameTh,
			GenericName: i.GenericName, StrengthText: i.StrengthText, DosageForm: i.DosageForm, Route: i.Route, Manufacturer: i.Manufacturer, RegistrationNo: i.RegistrationNo,
			LegalClass: class, RegisteredClass: i.RegisteredClass, LabelClass: ofLabel, Condition: i.ConditionText, IsKit: i.IsKit, HasIngredient: i.HasIngredient, IngredientsComplete: i.IngredientsComplete})
	}
	ingredients, err := q.ListItemIngredients(ctx, revisions)
	if err != nil {
		return nil, err
	}
	for _, x := range ingredients {
		at := slices.Index(revisions, x.ItemRevisionID)
		all[at].Ingredients = append(all[at].Ingredients, ItemIngredient{Code: x.Code, Strength: x.Strength, StrengthUnit: x.StrengthUnit, PerAmount: x.PerAmount, PerUnit: x.PerUnit})
	}
	units, err := q.ListItemUnits(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, u := range units {
		if at := slices.IndexFunc(all, func(i Item) bool { return i.ID == u.ItemID }); at >= 0 {
			all[at].Units = append(all[at].Units, ItemUnit{Name: u.Name, Factor: u.Factor, IsBase: u.IsBase})
		}
	}
	slices.SortFunc(all, func(a, b Item) int { return cmp.Compare(slices.Index(ids, a.ID), slices.Index(ids, b.ID)) })
	return all, nil
}
