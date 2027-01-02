package customer

import (
	"context"
	"maps"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/somprasongd/pharmaflow/internal/modules/customer/internal/customerapi"
	"github.com/somprasongd/pharmaflow/internal/modules/drugref"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
	"github.com/somprasongd/pharmaflow/internal/platform/problem"
)

// healthReader is HealthOf. Only a test has another one, as nobody can agree yet.
type healthReader func(ctx context.Context, tx *db.Tx, key pgtype.UUID, about ...org.Right) (Health, error)

var rightsFor = map[customerapi.HealthAbout][]org.Right{
	customerapi.AboutAllergies: {org.ViewAllergies}, customerapi.AboutHealth: {org.ViewHealth}, customerapi.AboutBoth: {org.ViewAllergies, org.ViewHealth},
}

// openHealth is a command, as open is: read saves who looked, or nobody sees it.
func (s *Service) openHealth(ctx context.Context, who db.Actor, key pgtype.UUID, about customerapi.HealthAbout, read healthReader) (out customerapi.CustomerHealth, err error) {
	rights, isKnown := rightsFor[about]
	if !isKnown {
		return out, problem.Wrong(problem.Field{Name: "about", Message: "ไม่รู้จักเรื่องนี้"})
	}
	err = s.db.Write(ctx, who, func(ctx context.Context, tx *db.Tx) error {
		if err := org.LockRights(ctx, tx, org.ViewCustomers); err != nil {
			return err
		}
		h, err := read(ctx, tx, key, rights...)
		if err == nil {
			out, err = answerWith(ctx, tx, h)
		}
		return err
	})
	if err != nil {
		return customerapi.CustomerHealth{}, err
	}
	return out, nil
}

// answerWith has nothing but use of what is not Usable. An empty list there would read as if there were none.
func answerWith(ctx context.Context, r db.Reader, h Health) (out customerapi.CustomerHealth, err error) {
	var ids []int64
	for _, d := range slices.Concat(h.Allergies, h.Medicines) {
		if d.Ingredient != nil {
			ids = append(ids, *d.Ingredient)
		}
	}
	ingredients := map[int64]*customerapi.HealthIngredient{}
	if len(ids) > 0 {
		found, err := drugref.New().FindIngredients(ctx, r, ids, nil)
		if err != nil {
			return out, err
		}
		for _, i := range found {
			ingredients[i.ID] = &customerapi.HealthIngredient{Code: i.Code, Name: i.Name}
		}
	}
	nameOf := naming(ctx, r, &err)
	said := func(s *Said) *customerapi.HealthSaid {
		if s == nil {
			return nil
		}
		return &customerapi.HealthSaid{At: s.At, StaffName: nameOf(&s.Staff), ShopId: s.Shop, IsConfirmed: s.IsConfirmed}
	}
	answer := func(a Answer) *customerapi.HealthAnswer {
		return &customerapi.HealthAnswer{Is: customerapi.HealthIs(a.Is), Said: said(a.Said), IsConflict: a.IsConflict}
	}
	drugs := func(all []Drug) *[]customerapi.HealthDrug {
		list := make([]customerapi.HealthDrug, len(all))
		for i, d := range all {
			list[i] = customerapi.HealthDrug{Group: d.Group, Text: d.Text, Said: said(d.Said)}
			if d.Ingredient != nil {
				list[i].Ingredient = ingredients[*d.Ingredient]
			}
		}
		return &list
	}
	if h.AllergiesUse != "" {
		out.Allergies = &customerapi.CustomerAllergies{Use: customerapi.HealthUse(h.AllergiesUse)}
	}
	if h.AllergiesUse == Usable {
		out.Allergies.Answer, out.Allergies.Drugs = answer(h.Allergy), drugs(h.Allergies)
	}
	if h.HealthUse != "" {
		out.Health = &customerapi.CustomerConditions{Use: customerapi.HealthUse(h.HealthUse)}
	}
	if h.HealthUse == Usable {
		conditions := make([]customerapi.HealthCondition, 0, len(h.Conditions))
		for _, topic := range slices.Sorted(maps.Keys(h.Conditions)) {
			conditions = append(conditions, customerapi.HealthCondition{Topic: topic, Answer: *answer(h.Conditions[topic])})
		}
		out.Health.Conditions, out.Health.Medicine, out.Health.Medicines = &conditions, answer(h.Medicine), drugs(h.Medicines)
	}
	return out, err
}
