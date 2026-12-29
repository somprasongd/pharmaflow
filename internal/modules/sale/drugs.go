package sale

import (
	"context"

	"github.com/somprasongd/pharmaflow/internal/modules/catalog"
	"github.com/somprasongd/pharmaflow/internal/modules/org"
	"github.com/somprasongd/pharmaflow/internal/modules/sale/internal/saleapi"
	"github.com/somprasongd/pharmaflow/internal/platform/db"
)

func (h handlers) GetDrugSet(ctx context.Context, r saleapi.GetDrugSetRequestObject) (saleapi.GetDrugSetResponseObject, error) {
	out, err := h.s.drugs(ctx, org.CallerOf(ctx).Actor, r.Params.Have)
	if err != nil {
		return nil, err
	}
	return saleapi.GetDrugSet200JSONResponse(out), nil
}

// drugs is what the device of who checks drugs with. have: the version that it keeps. The version comes from the data
// itself, so nobody who changes something has to think of it.
func (s *Service) drugs(ctx context.Context, who db.Actor, have *string) (out saleapi.DrugSet, err error) {
	out = saleapi.DrugSet{ShopId: who.Shop, DeviceId: who.Device}
	err = s.inTurn(ctx, who, func(ctx context.Context, r db.Reader) error {
		all, err := catalog.DrugsForDevice(ctx, r)
		if err != nil {
			return err
		}
		out.CentralVersion = all.Central.Version
		data := drugData(all)
		if out.Version, err = printOf(data); err == nil && (have == nil || *have != out.Version) {
			out.Data = &data
		}
		return err
	})
	return out, err
}

func drugData(all catalog.Drugs) saleapi.DrugData {
	data := saleapi.DrugData{Products: []saleapi.ProductDrugs{}, Ingredients: []saleapi.IngredientInSet{}, AllergyTopics: []saleapi.AllergyTopic{}, Conditions: []saleapi.ConditionInSet{}, PatientTopics: []saleapi.PatientTopic{},
		Interactions: saleapi.InteractionsInSet{Rules: []saleapi.InteractionRule{}, Gaps: []saleapi.InteractionGap{}}}
	for _, p := range all.Products {
		data.Products = append(data.Products, saleapi.ProductDrugs{Id: p.ID, IngredientsKnown: saleapi.IngredientsKnown(p.Known), IngredientIds: p.Ingredients, Area: p.Area, IsChecked: p.IsChecked})
	}
	for _, i := range all.Central.Ingredients {
		data.Ingredients = append(data.Ingredients, saleapi.IngredientInSet{Id: i.ID, MergedIds: i.Merged, NameEn: i.Name, NameTh: i.NameTh, OtherNames: i.Others, IsGroup: i.IsGroup, HasSources: i.HasSources})
	}
	for _, t := range all.Central.Topics {
		allergy := saleapi.AllergyTopic{Code: t.Code, NameTh: t.NameTh, Warnings: []saleapi.AllergyWarning{}, NotCoveredIngredientIds: t.NotCovered}
		patient := saleapi.PatientTopic{Code: t.Code, NameTh: t.NameTh, Kind: saleapi.PatientTopicKind(t.Kind), Warnings: []saleapi.PatientWarning{}, NotCoveredIngredientIds: t.NotCovered}
		for _, w := range t.Warnings {
			against := []saleapi.WarnedIngredient{}
			for _, a := range w.Against {
				against = append(against, saleapi.WarnedIngredient{IngredientId: a.Ingredient, Areas: a.Areas, IsNamedInSource: a.IsNamed})
			}
			allergy.Warnings = append(allergy.Warnings, saleapi.AllergyWarning{Code: w.Code, DrugsTh: w.Drugs, Severity: w.Severity, MessageTh: w.Message, AdviceTh: w.Advice, WarnsAgainst: against})
			one := saleapi.PatientWarning{Code: w.Code, DrugsTh: w.Drugs, Severity: w.Severity, MessageTh: w.Message, AdviceTh: w.Advice, WarnsAgainst: against,
				MinAgeMonths: w.MinAge, MaxAgeMonths: w.MaxAge, IsForFertile: w.IsForFertile}
			if w.Trimesters != nil {
				one.Trimesters = &w.Trimesters
			}
			patient.Warnings = append(patient.Warnings, one)
		}
		if t.Kind == "allergy" {
			data.AllergyTopics = append(data.AllergyTopics, allergy)
			continue
		}
		data.PatientTopics = append(data.PatientTopics, patient)
		if kind := saleapi.ConditionInSetKind(t.Kind); kind.Valid() { // what somebody can say to have, and a test of genes
			data.Conditions = append(data.Conditions, saleapi.ConditionInSet{Code: t.Code, NameTh: t.NameTh, Kind: kind})
		}
	}
	for _, i := range all.Central.Interactions {
		rule := saleapi.InteractionRule{Code: i.Code, Severity: i.Severity, EffectTh: i.Effect, ManagementTh: i.Management, Cases: []saleapi.InteractionCase{}}
		for _, c := range i.Cases {
			rule.Cases = append(rule.Cases, saleapi.InteractionCase{Pairs: c.Pairs, AreasA: c.AreasA, AreasB: c.AreasB, AppliesTh: c.Applies, IsNamedInSource: c.IsNamed, Severity: c.Severity, EffectTh: c.Effect, ManagementTh: c.Management})
		}
		data.Interactions.Rules = append(data.Interactions.Rules, rule)
	}
	for _, g := range all.Central.InteractionGaps {
		data.Interactions.Gaps = append(data.Interactions.Gaps, saleapi.InteractionGap{SaidTh: g.Said, IngredientIds: g.Ingredients})
	}
	return data
}
